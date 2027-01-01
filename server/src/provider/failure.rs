//! Structured upstream failures; response text is never routing policy.
use serde::{Deserialize, Serialize};

mod overflow;
pub(crate) use overflow::is_context_overflow;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    Authorization,
    RateLimit,
    Network,
    Transient,
    Request,
    ContextOverflow,
    Exhausted,
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}{tool_hint}")]
pub struct ProviderFailure {
    pub kind: FailureKind,
    pub message: String,
    pub retry_after_seconds: Option<u64>,
    // Keep names out of the message used to detect context overflow.
    pub(crate) tool_hint: String,
}

impl ProviderFailure {
    pub fn is_retryable(&self) -> bool {
        matches!(
            self.kind,
            FailureKind::Network | FailureKind::Transient | FailureKind::RateLimit
        )
    }

    pub fn account(message: impl Into<String>) -> Self {
        Self {
            kind: FailureKind::Authorization,
            message: message.into(),
            retry_after_seconds: None,
            tool_hint: String::new(),
        }
    }

    pub fn http(status: u16, message: String, retry_after_seconds: Option<u64>) -> Self {
        let kind = match status {
            401 | 403 => FailureKind::Authorization,
            429 => FailureKind::RateLimit,
            408 | 425 | 500..=599 => FailureKind::Transient,
            400 | 413 | 422 if is_context_overflow(&message) => FailureKind::ContextOverflow,
            _ => FailureKind::Request,
        };
        Self {
            kind,
            message,
            retry_after_seconds,
            tool_hint: String::new(),
        }
    }

    pub(crate) fn network(message: impl Into<String>) -> Self {
        Self {
            kind: FailureKind::Network,
            ..Self::transient(message)
        }
    }

    pub(crate) fn timeout(
        attempt: Option<&crate::network::ConnectionAttempt>,
        message: impl Into<String>,
    ) -> Self {
        use crate::network::ConnectionPhase;
        match attempt.map(|a| a.phase()).unwrap_or_default() {
            ConnectionPhase::Connecting => Self::network(message),
            ConnectionPhase::Rejected {
                status,
                retry_after,
            } => Self::http(
                status,
                format!("HTTP {status}: {}", message.into()),
                retry_after,
            ),
            ConnectionPhase::Waiting => Self::transient(message),
        }
    }

    pub fn transient(message: impl Into<String>) -> Self {
        Self {
            kind: FailureKind::Transient,
            message: message.into(),
            retry_after_seconds: None,
            tool_hint: String::new(),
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
    // A filtered Chat choice can arrive as a structured error inside a
    // successful HTTP stream. Retrying the same input cannot complete it.
    if status.is_none() && code == Some("content_filter") {
        return crate::Error::ProviderRefusal(message);
    }
    let kind = [code, category]
        .into_iter()
        .flatten()
        .find_map(|field| match field {
            "rate_limit"
            | "rate_limit_error"
            | "rate_limit_exceeded"
            | "insufficient_quota"
            | "usage_limit_reached"
            | "quota_exceeded" => Some(RateLimit),
            "overloaded_error" | "server_error" | "api_error" => Some(Transient),
            "authentication_error" | "permission_error" => Some(Authorization),
            code if overflow::is_code(code) => Some(ContextOverflow),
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
    let kind = match kind {
        Some(Request) if is_context_overflow(&message) => Some(ContextOverflow),
        other => other,
    };
    match kind {
        Some(kind) => ProviderFailure {
            kind,
            message,
            retry_after_seconds,
            tool_hint: String::new(),
        }
        .into(),
        None => crate::Error::Provider(message),
    }
}

pub(crate) fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| retry_after_seconds(value, std::time::SystemTime::now()))
}

/// Retry-After accepts either delta seconds or an HTTP date. Invalid values do
/// not influence routing; retry and cooldown policies apply their own bounds.
pub(crate) fn retry_after_seconds(value: &str, now: std::time::SystemTime) -> Option<u64> {
    let value = value.trim();
    if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
        // An oversized delay is still a delay, not a missing header that permits an early retry.
        return Some(value.parse().unwrap_or(u64::MAX));
    }
    let duration = if let Ok(date) = httpdate::parse_http_date(value) {
        date.duration_since(now).unwrap_or_default()
    } else {
        // Keep accepting the RFC 2822 spellings already tolerated by the native adapters.
        let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
        let now: chrono::DateTime<chrono::Utc> = now.into();
        date.signed_duration_since(now).to_std().unwrap_or_default()
    };
    Some(
        duration
            .as_secs()
            .saturating_add(u64::from(duration.subsec_nanos() != 0)),
    )
}

// reqwest wraps a dropped HTTP response as Request before the headers and
// Decode during the body. A parser or decompressor failure alone is neither.
fn interrupted_response(error: &reqwest::Error) -> bool {
    use std::{error::Error, io::ErrorKind};
    let mut source = error.source();
    while let Some(cause) = source {
        if let Some(http) = cause.downcast_ref::<hudsucker::hyper::Error>() {
            return http.is_incomplete_message()
                || http
                    .source()
                    .and_then(|e| e.downcast_ref::<std::io::Error>())
                    .is_some_and(|e| {
                        matches!(
                            e.kind(),
                            ErrorKind::UnexpectedEof
                                | ErrorKind::ConnectionReset
                                | ErrorKind::ConnectionAborted
                                | ErrorKind::BrokenPipe
                        )
                    });
        }
        source = cause.source();
    }
    false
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
        crate::Error::Http(error) if error.is_connect() => Some(FailureKind::Network),
        crate::Error::Http(error)
            if error.is_timeout() || error.is_body() || interrupted_response(error) =>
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
        // Windows SystemTime represents multiples of 100 ns. Subtracting
        // only 1 ns there would test the deadline itself twice.
        let tick = Duration::from_nanos(if cfg!(windows) { 100 } else { 1 });
        for (remaining, expected) in [
            (tick, 1),
            (Duration::from_secs(1) + tick, 2),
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
        assert_eq!(retry_after_seconds(date, target + tick), Some(0));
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

    #[test]
    fn retry_after_accepts_legacy_http_date_spellings() {
        use std::time::Duration;
        let now = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(784_111_717);
        assert_eq!(
            retry_after_seconds("Sunday, 06-Nov-94 08:49:37 GMT", now),
            Some(60)
        );
        assert_eq!(
            retry_after_seconds("Sun Nov  6 08:49:37 1994", now),
            Some(60)
        );
    }

    #[test]
    fn retry_after_never_treats_an_oversized_delay_as_absent() {
        let now = std::time::SystemTime::UNIX_EPOCH;
        assert_eq!(retry_after_seconds(" 0 ", now), Some(0));
        assert_eq!(
            retry_after_seconds("184467440737095516160", now),
            Some(u64::MAX)
        );
        assert_eq!(retry_after_seconds("+120", now), None);
        assert_eq!(retry_after_seconds("", now), None);
    }

    #[test]
    fn retry_after_date_never_rounds_down_the_minimum_wait() {
        use std::time::Duration;
        let now = std::time::SystemTime::UNIX_EPOCH + Duration::from_millis(1_445_412_420_250);
        assert_eq!(
            retry_after_seconds("Wed, 21 Oct 2015 07:28:00 GMT", now),
            Some(60)
        );
        assert_eq!(
            retry_after_seconds("Wed, 21 Oct 2015 07:27:00 GMT", now),
            Some(0)
        );
    }
}
