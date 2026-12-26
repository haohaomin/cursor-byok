//! Source cooldowns; a late attempt cannot overwrite a newer health result.
use super::AliasSettings;
use crate::{
    network::ProxyRoute,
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
    failed_route: Option<ProxyRoute>,
}

impl AliasHealth {
    pub fn cooling(&self, source: &str, route: Option<ProxyRoute>) -> bool {
        self.0
            .lock()
            .get(source)
            .filter(|entry| {
                entry
                    .failed_route
                    .zip(route)
                    .is_none_or(|(old, new)| old == new)
            })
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
        route: Option<ProxyRoute>,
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
        // Only a failure to connect belongs to the old route. An upstream
        // response, including Retry-After, still applies after a proxy switch.
        entry.failed_route = match error {
            Some(Error::Http(error)) if error.is_connect() => route,
            _ => None,
        };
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
        health.finish("source", new, None, None, &AliasSettings::default());
        health.finish("source", old, None, Some(&error), &AliasSettings::default());
        assert!(!health.cooling("source", None));
        let newest = health.begin("source");
        health.finish(
            "source",
            newest,
            None,
            Some(&error),
            &AliasSettings::default(),
        );
        assert!(health.cooling("source", None));
    }
}
