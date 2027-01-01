//! Sends one Provider HTTP attempt without applying retry policy.

use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::Result;

use super::CallRecorder;

#[derive(Debug)]
pub(crate) enum Attempt {
    Response(reqwest::Response),
    Cancelled,
}

pub(crate) async fn send_once(
    label: &str,
    request: reqwest::RequestBuilder,
    payload: &Value,
    cancellation: &CancellationToken,
    recorder: Option<&CallRecorder>,
) -> Result<Attempt> {
    let response = tokio::select! {
        _ = cancellation.cancelled() => return Ok(Attempt::Cancelled),
        response = CallRecorder::send(recorder, request.json(payload).send()) => response,
    }?;
    let status = response.status();
    let retry_after = super::failure::retry_after(response.headers());
    if let Some(recorder) = recorder {
        recorder
            .response_headers(status.as_u16(), retry_after)
            .await?;
    }
    if status.is_success() {
        return Ok(Attempt::Response(response));
    }
    let body = tokio::select! {
        _ = cancellation.cancelled() => return Ok(Attempt::Cancelled),
        bytes = response.bytes() => match bytes {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) => format!("could not read upstream error body: {error}"),
        },
    };
    let mut failure = super::failure::ProviderFailure::http(
        status.as_u16(),
        format!("{label} {status}: {body}"),
        retry_after,
    );
    if matches!(status.as_u16(), 400 | 422) {
        if let Some(name) = rejected_tool(payload, &body) {
            failure.tool_hint = format!(" (tool {name})");
        }
    }
    Err(failure.into())
}

// Look up the exact outbound order, after model options and field filtering.
// Only display a name, never the definition, arguments or request body.
fn rejected_tool<'a>(payload: &'a Value, body: &str) -> Option<&'a str> {
    let tools = payload.get("tools")?.as_array()?;
    let error: Value = serde_json::from_str(body).ok()?;
    let error = error.get("error")?;
    if let Some(encoded) = error.as_str() {
        let tool = tools.get(chat_parameter_index(encoded)?)?;
        return safe_tool_name(tool.get("function")?.get("name")?.as_str()?);
    }
    rejected_tool_name(error, |index| {
        let tool = tools.get(index)?;
        tool.get("function").unwrap_or(tool).get("name")?.as_str()
    })
}

// LM Studio Chat serializes a list of validation errors inside the error
// string. Only attribute them when every path names the same function.
fn chat_parameter_index(encoded: &str) -> Option<usize> {
    let issues: Vec<Value> = serde_json::from_str(encoded).ok()?;
    let mut index = None;
    for issue in issues {
        let [number, function, parameters, field, rest @ ..] =
            issue.get("path")?.as_array()?.as_slice()
        else {
            return None;
        };
        let current = usize::try_from(number.as_u64()?).ok()?;
        if issue.get("code")? != "invalid_type"
            || function != "function"
            || parameters != "parameters"
            || !field.is_string()
            || !rest.iter().all(|part| part.is_string() || part.is_u64())
            || index.is_some_and(|previous| previous != current)
        {
            return None;
        }
        index = Some(current);
    }
    index
}

pub(super) fn rejected_tool_name<'a>(
    error: &Value,
    name_at: impl FnOnce(usize) -> Option<&'a str>,
) -> Option<&'a str> {
    let param = error.get("param")?.as_str()?;
    let root = param.strip_prefix("tools")?;
    let index = if let Some(path) = root.strip_prefix('.') {
        path.split('.').next()?
    } else {
        let (index, tail) = root.strip_prefix('[')?.split_once(']')?;
        if !tail.is_empty() && !tail.starts_with('.') {
            return None;
        }
        index
    };
    if !index.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    safe_tool_name(name_at(index.parse().ok()?)?)
}

fn safe_tool_name(name: &str) -> Option<&str> {
    (!name.is_empty()
        && name.len() <= 128
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    .then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Error;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn server(response: &'static [u8]) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            let _ = socket.read(&mut request).await;
            socket.write_all(response).await.unwrap();
        });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn rejected_tool_index_names_only_the_sent_tool_without_changing_retry_policy() {
        let url = server(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n{\"error\":{\"param\":\"tools.1\",\"message\":\"Invalid input\"}}").await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let request = serde_json::json!({"tools":[
            {"type":"function","name":"Other"},
            {"type":"function","name":"context_length_exceeded","description":"private"}
        ]});
        let error = send_once(
            "test",
            client.post(&url),
            &request,
            &CancellationToken::new(),
            None,
        )
        .await
        .unwrap_err();
        let Error::Upstream(failure) = error else {
            panic!("{error}")
        };
        assert!(failure.to_string().contains("context_length_exceeded"));
        assert!(!failure.to_string().contains("private"));
        assert!(!failure.to_string().contains("Other"));
        assert!(!failure.message.contains("context_length_exceeded"));
        assert!(!failure.is_retryable());
    }

    #[test]
    fn chat_validation_errors_name_only_one_unambiguous_sent_function() {
        use serde_json::json;
        let request = json!({"tools":[
            {"type":"function","function":{"name":"Other"}},
            {"type":"function","function":{"name":"mcp_probe_z","description":"private"}},
            {"type":"function","function":{"name":"bad\nname"}},
            {"type":"function","name":"Flat"}
        ]});
        let lookup = |issues: Value| {
            rejected_tool(&request, &json!({"error":issues.to_string()}).to_string())
        };
        let issue = |path: Value| json!({"code":"invalid_type","path":path,"message":"Required"});
        let missing = issue(json!([1, "function", "parameters", "properties"]));
        let required = issue(json!([1, "function", "parameters", "required", 0]));
        assert_eq!(lookup(json!([missing])), Some("mcp_probe_z"));
        assert_eq!(lookup(json!([missing, required])), Some("mcp_probe_z"));
        let other = issue(json!([0, "function", "parameters", "properties"]));
        assert_eq!(lookup(json!([missing, other])), None);
        for path in [
            json!([1, "message", "parameters", "properties"]),
            json!([1, "function", "arguments", "properties"]),
            json!(["1", "function", "parameters", "properties"]),
            json!([1, "function"]),
            json!([1, "function", "parameters", null]),
            json!([1, "function", "parameters", "required", -1]),
            json!([2, "function", "parameters", "properties"]),
            json!([3, "function", "parameters", "properties"]),
            json!([4, "function", "parameters", "properties"]),
        ] {
            let invalid = issue(path);
            assert_eq!(lookup(json!([invalid])), None, "{invalid}");
        }
        assert_eq!(lookup(json!([])), None);
        assert_eq!(lookup(json!([missing, {}])), None);
        assert_eq!(rejected_tool(&request, r#"{"error":"not JSON"}"#), None);
    }

    #[test]
    fn tool_hint_requires_an_exact_index_and_a_safe_function_name() {
        let request = serde_json::json!({"tools":[
            {"function":{"name":"Read"}},
            {"name":"Bad\nname"}
        ]});
        let lookup = |param: &str| {
            rejected_tool(
                &request,
                &serde_json::json!({"error":{"param":param}}).to_string(),
            )
        };
        assert_eq!(lookup("tools[0].function.parameters"), Some("Read"));
        assert_eq!(lookup("tools.0.parameters"), Some("Read"));
        for param in [
            "messages.0",
            "tools.1",
            "tools.2",
            "tools.+0",
            "tools.0x",
            "tools[0]x",
        ] {
            assert_eq!(lookup(param), None);
        }
        assert_eq!(rejected_tool(&request, "tools.0"), None);
    }

    #[tokio::test]
    async fn non_success_status_is_one_failed_attempt() {
        let url =
            server(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\n\r\ndown").await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = send_once(
            "test",
            client.post(&url),
            &Value::Null,
            &CancellationToken::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            matches!(error, Error::Upstream(failure) if failure.kind == super::super::failure::FailureKind::Transient && failure.message.contains("503") && failure.message.contains("down"))
        );
    }

    #[tokio::test]
    async fn response_body_transport_failure_is_one_failed_attempt() {
        let url =
            server(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 100\r\n\r\nshort").await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = send_once(
            "test",
            client.post(&url),
            &Value::Null,
            &CancellationToken::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            matches!(error, Error::Upstream(failure) if failure.kind == super::super::failure::FailureKind::Transient)
        );
    }

    async fn failed_response(response: &'static [u8]) -> Error {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        match client.get(server(response).await).send().await {
            Ok(response) => response.bytes().await.unwrap_err().into(),
            Err(error) => error.into(),
        }
    }

    #[tokio::test]
    async fn disconnected_response_before_headers_is_transient() {
        use crate::provider::failure::{failover_kind, FailureKind};
        for wire in [b"".as_slice(), b"HTTP/1.1 2"] {
            let error = failed_response(wire).await;
            assert_eq!(
                failover_kind(&error),
                Some(FailureKind::Transient),
                "{error:?}"
            );
        }
    }

    #[tokio::test]
    async fn interrupted_response_body_is_transient() {
        use crate::provider::failure::{failover_kind, FailureKind};
        for wire in [
            b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n: ping\n\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9\r\n: ping\n\n",
        ] {
            let error = failed_response(wire).await;
            assert_eq!(
                failover_kind(&error),
                Some(FailureKind::Transient),
                "{error:?}"
            );
        }
    }

    #[tokio::test]
    async fn malformed_headers_and_encoding_are_not_disconnects() {
        for wire in [
            b"invalid header\r\n\r\n".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 4\r\n\r\njunk",
        ] {
            let error = failed_response(wire).await;
            assert_eq!(
                crate::provider::failure::failover_kind(&error),
                None,
                "{error:?}"
            );
        }
    }

    #[tokio::test]
    async fn request_transport_failure_is_one_failed_attempt() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let url = format!("http://{address}");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = send_once(
            "test",
            client.post(&url),
            &Value::Null,
            &CancellationToken::new(),
            None,
        )
        .await
        .unwrap_err();
        assert!(matches!(error, Error::Http(_)), "{error:?}");
    }
}
