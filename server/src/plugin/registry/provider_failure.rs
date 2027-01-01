//! Retains structured plugin errors after its account recovery is exhausted.
use crate::{
    plugin::protocol::NetworkStage,
    provider::failure::{retry_after_seconds, FailureKind, ProviderFailure},
    Error,
};
use serde::Deserialize;
use serde_json::Value;

pub(super) fn request_error(value: &Value, message: &str) -> Error {
    let status = value
        .get("httpStatus")
        .and_then(Value::as_u64)
        .filter(|status| (400..=599).contains(status))
        .map(|status| status as u16);
    if status.is_none() {
        if value.get("refusal").and_then(Value::as_bool) == Some(true) {
            return Error::ProviderRefusal(message.into());
        }
        if let Some(stage) = value
            .get("networkError")
            .and_then(|v| NetworkStage::deserialize(v).ok())
        {
            return stage.failure(message);
        }
    }
    crate::provider::failure::stream_error(
        status,
        value.get("streamCode").and_then(Value::as_str),
        value.get("streamType").and_then(Value::as_str),
        message.into(),
        value
            .get("retryAfter")
            .and_then(Value::as_str)
            .and_then(|value| retry_after_seconds(value, std::time::SystemTime::now())),
    )
}

pub(super) fn resource_error(value: &Value, message: &str) -> Error {
    if value.pointer("/patch/state/status").and_then(Value::as_str) == Some("cooling") {
        let remaining = value
            .pointer("/patch/state/retryAtMs")
            .and_then(Value::as_i64)
            .map(|until| until.saturating_sub(super::now_ms()).max(0) as u64 / 1000);
        Error::ProviderAccount(ProviderFailure {
            kind: FailureKind::RateLimit,
            message: message.into(),
            retry_after_seconds: remaining,
            tool_hint: String::new(),
        })
    } else {
        Error::ProviderAccount(ProviderFailure::account(message))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::failure::failover_kind;
    use serde_json::json;

    #[test]
    fn plugin_status_and_resource_state_survive_without_error_text_guessing() {
        let misleading = "upstream timeout with HTTP 503 and 429";
        assert_eq!(
            failover_kind(&request_error(&json!({"httpStatus":400}), misleading)),
            None
        );
        assert_eq!(failover_kind(&request_error(&json!({}), misleading)), None);
        assert_eq!(
            failover_kind(&request_error(&json!({"networkError":"connect"}), "reset")),
            Some(FailureKind::Network)
        );
        assert_eq!(
            failover_kind(&request_error(&json!({"networkError":"response"}), "reset")),
            Some(FailureKind::Transient)
        );
        assert_eq!(
            failover_kind(&request_error(
                &json!({"httpStatus":400,"networkError":"response"}),
                "invalid"
            )),
            None
        );
        assert_eq!(
            failover_kind(&request_error(
                &json!({"httpStatus":503,"networkError":"connect"}),
                "down"
            )),
            Some(FailureKind::Transient)
        );
        let error = request_error(&json!({"httpStatus":429,"retryAfter":"123"}), "busy");
        assert!(
            matches!(error, Error::Upstream(failure) if failure.kind == FailureKind::RateLimit && failure.retry_after_seconds == Some(123))
        );
        let quota = resource_error(&json!({"patch":{"state":{"status":"cooling"}}}), "quota");
        assert_eq!(failover_kind(&quota), Some(FailureKind::RateLimit));
        let auth = resource_error(&json!({"patch":{"state":{"status":"invalid"}}}), "token");
        assert_eq!(failover_kind(&auth), Some(FailureKind::Authorization));
    }
}
