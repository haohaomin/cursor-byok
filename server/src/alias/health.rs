//! Source cooldowns; a late attempt cannot overwrite a newer health result.
use super::AliasSettings;
use crate::{
    provider::failure::{failover_kind, FailureKind},
    Error,
};
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(crate) struct AliasHealth(Mutex<HashMap<String, Entry>>);

#[derive(Default)]
struct Entry {
    generation: u64,
    completed_generation: u64,
    until: Option<Instant>,
}

impl AliasHealth {
    pub fn cooling(&self, source: &str) -> bool {
        self.0
            .lock()
            .get(source)
            .and_then(|entry| entry.until)
            .is_some_and(|until| until > Instant::now())
    }

    pub fn begin(&self, source: &str) -> u64 {
        let mut entries = self.0.lock();
        let entry = entries.entry(source.to_owned()).or_default();
        entry.generation += 1;
        entry.generation
    }

    pub fn finish(
        &self,
        source: &str,
        generation: u64,
        error: Option<&Error>,
        settings: &AliasSettings,
    ) {
        let mut entries = self.0.lock();
        let Some(entry) = entries
            .get_mut(source)
            .filter(|entry| generation > entry.completed_generation)
        else {
            return;
        };
        // Only a completed result supersedes earlier observations. Starting
        // an attempt that is later cancelled must not erase an observed 429.
        entry.completed_generation = generation;
        let seconds = error.and_then(|error| match failover_kind(error)? {
            FailureKind::Authorization => Some(settings.authorization_seconds),
            FailureKind::RateLimit => Some(match error {
                Error::Upstream(failure) | Error::ProviderAccount(failure) => failure
                    .retry_after_seconds
                    .unwrap_or(settings.rate_limit_seconds)
                    .clamp(1, 2_592_000),
                _ => settings.rate_limit_seconds,
            }),
            FailureKind::Transient => Some(settings.transient_seconds),
            FailureKind::Request | FailureKind::ContextOverflow | FailureKind::Exhausted => None,
        });
        entry.until = seconds.map(|seconds| Instant::now() + Duration::from_secs(seconds));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn late_error_cannot_cool_a_source_that_has_answered_in_a_newer_attempt() {
        let health = AliasHealth::default();
        let old = health.begin("source");
        let new = health.begin("source");
        let error =
            crate::provider::failure::ProviderFailure::http(429, "rate limited".into(), Some(60))
                .into();
        health.finish("source", new, None, &AliasSettings::default());
        health.finish("source", old, Some(&error), &AliasSettings::default());
        assert!(!health.cooling("source"));
        let newest = health.begin("source");
        health.finish("source", newest, Some(&error), &AliasSettings::default());
        assert!(health.cooling("source"));
    }
}
