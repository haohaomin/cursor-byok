//! Structured upstream failures; response text is never routing policy.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    Authorization,
    RateLimit,
    Transient,
    Request,
    ContextOverflow,
    Exhausted,
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ProviderFailure {
    pub kind: FailureKind,
    pub message: String,
    pub retry_after_seconds: Option<u64>,
}

impl ProviderFailure {
    pub fn is_retryable(&self) -> bool {
        matches!(self.kind, FailureKind::Transient | FailureKind::RateLimit)
    }

    pub fn account(message: impl Into<String>) -> Self {
        Self {
            kind: FailureKind::Authorization,
            message: message.into(),
            retry_after_seconds: None,
        }
    }

    pub fn http(status: u16, message: String, retry_after_seconds: Option<u64>) -> Self {
        let kind = match status {
            401 | 403 => FailureKind::Authorization,
            429 => FailureKind::RateLimit,
            408 | 425 | 500..=599 => FailureKind::Transient,
            _ => FailureKind::Request,
        };
        Self {
            kind,
            message,
            retry_after_seconds,
        }
    }

    pub fn transient(message: impl Into<String>) -> Self {
        Self {
            kind: FailureKind::Transient,
            message: message.into(),
            retry_after_seconds: None,
        }
    }
}

/// Only for plain provider errors without structured status. Inspect the
/// header, never the response body. This controls retry hints, not failover.
pub(crate) fn rejected_request(message: &str) -> bool {
    let head = message.split_once(": ").map_or(message, |(head, _)| head);
    head.split_whitespace().any(|token| {
        let status = token.trim_matches(['(', ')', '（', '）']);
        status.len() == 3
            && status.starts_with('4')
            && status.bytes().all(|byte| byte.is_ascii_digit())
            && !matches!(status, "408" | "425" | "429")
    })
}

/// Native adapters and the plugin host use identical routing rules. A null
/// or provider-specific code must not hide a recognized error type.
pub(crate) fn stream_error(
    status: Option<u16>,
    code: Option<&str>,
    category: Option<&str>,
    message: String,
    retry_after_seconds: Option<u64>,
) -> crate::Error {
    use FailureKind::*;
    let kind = [code, category]
        .into_iter()
        .flatten()
        .find_map(|field| match field {
            "rate_limit_error"
            | "rate_limit_exceeded"
            | "insufficient_quota"
            | "usage_limit_reached"
            | "quota_exceeded" => Some(RateLimit),
            "overloaded_error" | "server_error" | "api_error" => Some(Transient),
            "authentication_error" | "permission_error" => Some(Authorization),
            "context_length_exceeded"
            | "model_context_window_exceeded"
            | "model_max_prompt_tokens_exceeded" => Some(ContextOverflow),
            "invalid_request_error" | "invalid_prompt" => Some(Request),
            _ => None,
        });
    // Keep the overflow signal without adding raw response data to the
    // message. A conflicting transport status still owns retry and routing.
    if let Some(status) = status {
        let mut failure = ProviderFailure::http(status, message, retry_after_seconds);
        if matches!(status, 400 | 413 | 422) && kind == Some(ContextOverflow) {
            failure.kind = ContextOverflow;
        }
        return failure.into();
    }
    match kind {
        Some(kind) => ProviderFailure {
            kind,
            message,
            retry_after_seconds,
        }
        .into(),
        None => crate::Error::Provider(message),
    }
}

/// Retry-After accepts either delta seconds or an HTTP date. Invalid values do
/// not influence routing; cooldown policy applies its own upper/lower bounds.
pub(crate) fn retry_after_seconds(value: &str, now: std::time::SystemTime) -> Option<u64> {
    let value = value.trim();
    if let Ok(seconds) = value.parse() {
        return Some(seconds);
    }
    let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
    let now: chrono::DateTime<chrono::Utc> = now.into();
    let remaining = date.signed_duration_since(now).to_std().unwrap_or_default();
    // A whole-second delay must not end before the advertised instant.
    Some(remaining.as_secs() + u64::from(remaining.subsec_nanos() != 0))
}

pub(crate) fn failover_kind(error: &crate::Error) -> Option<FailureKind> {
    match error {
        crate::Error::Upstream(failure)
            if !matches!(
                failure.kind,
                FailureKind::Request | FailureKind::ContextOverflow | FailureKind::Exhausted
            ) =>
        {
            Some(failure.kind)
        }
        crate::Error::ProviderAccount(failure) => Some(failure.kind),
        crate::Error::Http(error)
            if error.is_timeout() || error.is_connect() || error.is_body() =>
        {
            Some(FailureKind::Transient)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_seconds_to_an_absolute_retry_date_never_expire_early() {
        use std::time::{Duration, SystemTime};
        let date = "Wed, 21 Oct 2015 07:28:00 GMT";
        let target = SystemTime::UNIX_EPOCH + Duration::from_secs(1_445_412_480);
        for (remaining, expected) in [
            (Duration::from_nanos(1), 1),
            (Duration::from_millis(59_250), 60),
            (Duration::from_secs(60), 60),
            (Duration::ZERO, 0),
        ] {
            assert_eq!(
                retry_after_seconds(date, target - remaining),
                Some(expected),
                "remaining time: {remaining:?}"
            );
        }
        assert_eq!(
            retry_after_seconds(date, target + Duration::from_nanos(1)),
            Some(0)
        );
    }

    #[test]
    fn retry_after_preserves_delta_and_http_date_without_parsing_error_text() {
        let now = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_445_412_420);
        assert_eq!(retry_after_seconds("120", now), Some(120));
        assert_eq!(
            retry_after_seconds("Wed, 21 Oct 2015 07:28:00 GMT", now),
            Some(60)
        );
        assert_eq!(
            retry_after_seconds("Wed, 21 Oct 2015 07:26:00 GMT", now),
            Some(0)
        );
        assert_eq!(retry_after_seconds("try again in 503 seconds", now), None);
    }
}
