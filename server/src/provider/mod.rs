//! Defines the provider interface and exports provider implementations.
mod anthropic;
mod attempt;
mod event;
pub mod failure;
mod normalize;
mod openai_chat;
pub(crate) mod openai_responses;
mod output_limit;
mod recorder;
mod request_template;
mod router;

use std::pin::Pin;

use futures_util::{future::BoxFuture, Stream};
use tokio_util::sync::CancellationToken;

use crate::{
    model::{ModelInvocation, ModelSpec},
    Result,
};

pub(crate) use anthropic::merge_usage as merge_anthropic_usage;
pub use anthropic::AnthropicProvider;
pub use event::*;
pub use openai_chat::OpenAiChatProvider;
pub use openai_responses::OpenAiResponsesProvider;
pub use recorder::CallRecorder;
pub(crate) use recorder::CancelOnDrop;
pub(crate) use router::custom_headers;

pub(crate) fn native_usage(
    kind: crate::model::ProviderType,
    value: &serde_json::Value,
) -> crate::model::Usage {
    match kind {
        crate::model::ProviderType::OpenAiChat => openai_chat::openai_usage(value),
        crate::model::ProviderType::OpenAiResponses => openai_responses::responses_usage(value),
        crate::model::ProviderType::Anthropic => anthropic::anthropic_usage(value),
        crate::model::ProviderType::Plugin => {
            unreachable!("plugin calls have no native HTTP protocol")
        }
    }
}
pub use router::{build as build_provider, ProviderRouter};

pub type ProviderStream = Pin<Box<dyn Stream<Item = Result<ModelEvent>> + Send>>;

pub trait Provider: Send + Sync {
    /// Resolve configured/default options before the run estimates its input.
    /// Providers with no routing configuration already receive a complete spec.
    fn resolve_model<'a>(
        &'a self,
        model: ModelSpec,
        _conversation_id: &'a str,
        _run: &'a crate::model::ModelRunState,
    ) -> BoxFuture<'a, Result<ModelSpec>> {
        Box::pin(async move { Ok(model) })
    }

    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream;
}

fn map_sse_error(
    label: &str,
    error: eventsource_stream::EventStreamError<crate::Error>,
) -> crate::Error {
    match error {
        eventsource_stream::EventStreamError::Transport(error) => error,
        eventsource_stream::EventStreamError::Utf8(error) => {
            crate::Error::Provider(format!("{label} SSE UTF-8 error: {error}"))
        }
        eventsource_stream::EventStreamError::Parser(error) => {
            crate::Error::Provider(format!("{label} SSE parse error: {error}"))
        }
    }
}

// Empty SSE messages and pings carry no delta. Keep other named events
// intact so an empty error or completion still fails JSON decoding.
fn openai_event_data(event: &eventsource_stream::Event) -> Option<&str> {
    let data = event.data.trim_matches([' ', '\t', '\r', '\n']);
    match event.event.as_str() {
        "message" | "ping" if data.is_empty() => None,
        "message" => Some(data),
        _ => Some(&event.data),
    }
}

// A delta may omit an identity field or send a null placeholder. Other
// non-string values must not silently inherit an earlier call's identity.
fn openai_tool_identity<'a>(
    field: &str,
    value: Option<&'a serde_json::Value>,
) -> Result<Option<&'a str>> {
    match value {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(text)) => Ok(Some(text)),
        Some(_) => Err(crate::Error::Provider(format!(
            "OpenAI tool {field} must be a string"
        ))),
    }
}

// A missing field can leave earlier fragments intact. A malformed one must
// never turn a call into {} or silently authorize a previous snapshot.
fn openai_tool_arguments(value: Option<&serde_json::Value>) -> Result<Option<&str>> {
    match value {
        None => Ok(None),
        Some(serde_json::Value::String(text)) => Ok(Some(text)),
        Some(_) => Err(crate::Error::Provider(
            "OpenAI tool arguments must be a JSON string".into(),
        )),
    }
}

fn provider_event_error(
    label: &str,
    value: &serde_json::Value,
    sent_tools: &[crate::model::ToolDefinition],
) -> Option<crate::Error> {
    let kind = value.get("type").and_then(serde_json::Value::as_str);
    let error = value.get("error").filter(|e| !e.is_null()).or_else(|| {
        kind.filter(|name| name.starts_with("response."))?;
        value.pointer("/response/error").filter(|e| !e.is_null())
    });
    if !matches!(kind, Some("error" | "response.failed")) && error.is_none() {
        return None;
    }
    let message = value
        .get("message")
        .and_then(serde_json::Value::as_str)
        .or_else(|| error?.get("message")?.as_str())
        .or_else(|| error?.as_str())
        .unwrap_or("provider returned an error event without a message");

    let code = error
        .and_then(|e| e.get("code"))
        .and_then(serde_json::Value::as_str)
        .or_else(|| value.get("code").and_then(serde_json::Value::as_str));
    let category = error
        .and_then(|e| e.get("type"))
        .and_then(serde_json::Value::as_str);
    let status = value
        .get("status")
        .and_then(serde_json::Value::as_u64)
        .filter(|s| (400..=599).contains(s))
        .map(|s| s as u16);
    let mut result = failure::stream_error(
        status,
        code,
        category,
        format!("{label} error: {message}"),
        None,
    );
    // Tool names are only for display. Never feed them back into retry or
    // context-overflow classification.
    if let crate::Error::Upstream(failure) = &mut result {
        if failure.kind == failure::FailureKind::Request && matches!(status, None | Some(400 | 422))
        {
            if let Some(name) = attempt::rejected_tool_name(error.unwrap_or(value), |index| {
                sent_tools.get(index).map(|tool| tool.name.as_str())
            }) {
                failure.tool_hint = format!(" (tool {name})");
            }
        }
    }
    Some(result)
}

fn merge_extra_params(body: &mut serde_json::Value, extra: &serde_json::Value) -> Result<()> {
    let extra = extra
        .as_object()
        .ok_or_else(|| crate::Error::Config("model extra params must be an object".into()))?;
    let body = body
        .as_object_mut()
        .ok_or_else(|| crate::Error::Provider("provider request body must be an object".into()))?;
    for (name, value) in extra {
        if matches!(
            name.as_str(),
            "model"
                | "stream"
                | "messages"
                | "input"
                | "tools"
                | "system"
                | "instructions"
                | "prompt_cache_key"
        ) {
            return Err(crate::Error::Config(format!(
                "model extra params cannot replace {name}"
            )));
        }
        body.insert(name.clone(), value.clone());
    }
    Ok(())
}

fn apply_body_allowlist(
    body: &mut serde_json::Value,
    allowed: Option<&std::collections::HashSet<String>>,
) -> Result<()> {
    let Some(allowed) = allowed else {
        return Ok(());
    };
    body.as_object_mut()
        .ok_or_else(|| crate::Error::Provider("provider request body must be an object".into()))?
        .retain(|name, _| allowed.contains(name));
    Ok(())
}

fn apply_openai_prompt_cache_key(
    body: &mut serde_json::Value,
    model_id: &str,
    cache_key: Option<&str>,
) -> Result<()> {
    if !model_id.to_ascii_lowercase().contains("gpt") {
        return Ok(());
    }
    let Some(cache_key) = cache_key else {
        return Ok(());
    };
    body.as_object_mut()
        .ok_or_else(|| crate::Error::Provider("provider request body must be an object".into()))?
        .insert(
            "prompt_cache_key".into(),
            serde_json::Value::String(cache_key.into()),
        );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_transport_errors_are_not_relabelled_as_parse_errors() {
        let error = map_sse_error(
            "test provider",
            eventsource_stream::EventStreamError::Transport(crate::Error::Provider(
                "connection closed".into(),
            )),
        );

        let crate::Error::Provider(message) = error else {
            panic!("transport error category must be preserved");
        };
        assert_eq!(message, "connection closed");
    }

    #[test]
    fn provider_error_events_extract_flat_and_nested_messages() {
        assert_provider_error(
            "OpenAI Responses",
            serde_json::json!({
                "type": "error",
                "message": "Internal error during token generation"
            }),
            "OpenAI Responses error: Internal error during token generation",
        );
        assert_provider_error(
            "OpenAI Chat",
            serde_json::json!({
                "error": {"message": "quota exceeded", "type": "server_error"}
            }),
            "OpenAI Chat error: quota exceeded",
        );
        assert_provider_error(
            "Anthropic",
            serde_json::json!({
                "type": "error",
                "error": {"type": "overloaded_error", "message": "Overloaded"}
            }),
            "Anthropic error: Overloaded",
        );
        assert_provider_error(
            "OpenAI Responses",
            serde_json::json!({
                "type": "response.failed",
                "response": {"error": {"message": "generation failed"}}
            }),
            "OpenAI Responses error: generation failed",
        );
    }

    #[test]
    fn successful_provider_events_are_not_errors() {
        assert!(provider_event_error(
            "OpenAI Responses",
            &serde_json::json!({"type": "response.completed", "error": null, "response": {"error": null}}),
            &[],
        )
        .is_none());
        assert!(provider_event_error(
            "OpenAI Chat",
            &serde_json::json!({"response":{"error":"custom metadata"}}),
            &[],
        )
        .is_none());
    }

    fn assert_provider_error(label: &str, value: serde_json::Value, expected: &str) {
        let message = match provider_event_error(label, &value, &[]) {
            Some(crate::Error::Provider(message)) => message,
            Some(crate::Error::Upstream(failure)) => failure.message,
            error => panic!("expected provider error, got {error:?}"),
        };
        assert_eq!(message, expected);
    }

    #[test]
    fn stream_failover_uses_structured_error_codes_only() {
        for (code, expected) in [
            ("overloaded_error", Some(failure::FailureKind::Transient)),
            ("rate_limit_exceeded", Some(failure::FailureKind::RateLimit)),
            ("invalid_request_error", None),
            ("unknown", None),
        ] {
            let error = provider_event_error("upstream", &serde_json::json!({"error":{"type":code,"message":"503 timeout rate_limit_exceeded"}}), &[]).unwrap();
            assert_eq!(failure::failover_kind(&error), expected, "{code}");
        }
    }
}
