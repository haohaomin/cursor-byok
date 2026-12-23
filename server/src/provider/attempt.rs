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
        response = request.json(payload).send() => response,
    }?;
    if let Some(recorder) = recorder {
        recorder
            .response_headers(response.status().as_u16())
            .await?;
    }
    if response.status().is_success() {
        return Ok(Attempt::Response(response));
    }
    let status = response.status();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| super::failure::retry_after_seconds(value, std::time::SystemTime::now()));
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
    rejected_tool_name(error.get("error")?, |index| {
        let tool = tools.get(index)?;
        tool.get("function").unwrap_or(tool).get("name")?.as_str()
    })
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
    let name = name_at(index.parse().ok()?)?;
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
