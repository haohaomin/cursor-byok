//! Identify prompt limits without interpreting rejected input as a diagnostic.
use serde_json::Value;

pub(super) fn is_code(value: &str) -> bool {
    value.eq_ignore_ascii_case("context_length_exceeded")
        || value.eq_ignore_ascii_case("model_context_window_exceeded")
        || value.eq_ignore_ascii_case("model_max_prompt_tokens_exceeded")
}

pub(crate) fn is_context_overflow(message: &str) -> bool {
    // Native HTTP errors and plugin HTTP errors can prefix the JSON with
    // a transport label. Only inspect diagnostic fields, never the envelope.
    let Some(start) = message.find('{') else {
        return description(message);
    };
    let Ok(body) = serde_json::from_str::<Value>(&message[start..]) else {
        return description(&message[..start]);
    };
    diagnostic(&body)
        || body.get("error").is_some_and(diagnostic)
        || body.get("detail").is_some_and(|detail| match detail {
            Value::Array(errors) => errors.iter().any(diagnostic),
            _ => diagnostic(detail),
        })
}

fn diagnostic(value: &Value) -> bool {
    value.as_str().is_some_and(description)
        || ["code", "type"]
            .iter()
            .any(|key| value.get(key).and_then(Value::as_str).is_some_and(is_code))
        || ["message", "msg"].iter().any(|key| {
            value
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(description)
        })
}

fn description(message: &str) -> bool {
    let lowered = message.to_ascii_lowercase();
    // Some gateways put the entire validation report, including a copy
    // of the rejected prompt, in the message field.
    let mut text = lowered.as_str();
    if text.contains("validation error") {
        for marker in ["input_value=", "'input':", "\"input\":"] {
            if let Some((diagnostic, _)) = text.split_once(marker) {
                text = diagnostic;
            }
        }
    }
    text.contains("prompt is too long")
        || text.contains("context window exceeded")
        || text
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(is_code)
        || (text.contains("maximum context length") && text.contains("token"))
}
