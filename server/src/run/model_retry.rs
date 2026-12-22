//! Defines retry policy for one logical model call.

use std::time::Duration;

use super::{ModelCycleFailure, RunFailure};

pub(super) const MAX_MODEL_RETRIES: u32 = 8;
const MODEL_RETRY_DELAY: Duration = Duration::from_secs(5);
const MAX_MODEL_RETRY_DELAY: Duration = Duration::from_secs(60);

pub(super) fn retry_delay(failure: &ModelCycleFailure, retries: u32) -> Option<Duration> {
    if !failure.retryable || retries >= MAX_MODEL_RETRIES {
        return None;
    }
    let suggested = match &failure.failure {
        RunFailure::Upstream(upstream) => upstream.retry_after_seconds.unwrap_or(0),
        _ => 0,
    };
    let delay = MODEL_RETRY_DELAY.max(Duration::from_secs(suggested));
    // End an automatic retry rather than shortening a provider's minimum wait.
    (delay <= MAX_MODEL_RETRY_DELAY).then_some(delay)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::failure::ProviderFailure;

    fn failure(retryable: bool) -> ModelCycleFailure {
        ModelCycleFailure {
            failure: RunFailure::Provider("failed".into()),
            partial_text: String::new(),
            partial_reasoning: String::new(),
            usage: None,
            retryable,
            finish_reason: None,
        }
    }

    #[test]
    fn permits_eight_retries_after_the_initial_attempt() {
        let retryable = failure(true);
        for retries in 0..MAX_MODEL_RETRIES {
            assert_eq!(retry_delay(&retryable, retries), Some(MODEL_RETRY_DELAY));
        }
        assert_eq!(retry_delay(&retryable, MAX_MODEL_RETRIES), None);
    }

    fn upstream(status: u16, retry_after_seconds: Option<u64>) -> ModelCycleFailure {
        let error = ProviderFailure::http(status, "busy".into(), retry_after_seconds);
        let retryable = error.is_retryable();
        ModelCycleFailure {
            failure: RunFailure::Upstream(error),
            ..failure(retryable)
        }
    }

    #[test]
    fn structured_retry_after_is_a_minimum_not_a_replacement_for_the_default() {
        for status in [429, 503] {
            for seconds in [None, Some(0), Some(3)] {
                assert_eq!(
                    retry_delay(&upstream(status, seconds), 0),
                    Some(MODEL_RETRY_DELAY)
                );
            }
            assert_eq!(
                retry_delay(&upstream(status, Some(25)), 0),
                Some(Duration::from_secs(25))
            );
            assert_eq!(
                retry_delay(&upstream(status, Some(60)), 0),
                Some(MAX_MODEL_RETRY_DELAY)
            );
        }
    }

    #[test]
    fn long_retry_after_ends_automatic_retries_instead_of_reducing_the_wait() {
        assert_eq!(retry_delay(&upstream(429, Some(61)), 0), None);
        assert_eq!(retry_delay(&upstream(503, Some(u64::MAX)), 0), None);
    }

    #[test]
    fn terminal_failures_never_retry() {
        assert_eq!(retry_delay(&failure(false), 0), None);
        assert_eq!(retry_delay(&upstream(400, Some(25)), 0), None);
    }
}
