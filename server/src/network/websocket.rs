//! Reuse configured proxy/TLS clients; invalidate socket identities with the pool.
use crate::Result;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

pub(crate) fn is_websocket_url(value: &str) -> bool {
    url::Url::parse(value).is_ok_and(|url| matches!(url.scheme(), "ws" | "wss"))
}

#[derive(Clone)]
pub(super) struct CachedClient {
    timeout: Duration,
    connect_timeout: Option<Duration>,
    client: reqwest::Client,
    generation: u64,
}

impl super::NetworkClients {
    /// Trust an ephemeral test CA in this instance only; retain proxy and TLS verification.
    #[cfg(test)]
    pub(crate) async fn trust_websocket_test_root(
        &self,
        timeout: Duration,
        connect_timeout: Option<Duration>,
        certificate: reqwest::Certificate,
    ) {
        self.refresh_proxy_config().await;
        let mut cache = self.cache.write().await;
        let mut builder = cache
            .builder(&self.store)
            .await
            .unwrap()
            .http1_only()
            .add_root_certificate(certificate)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout);
        if let Some(timeout) = connect_timeout {
            builder = super::attempt::configure(builder, timeout);
        }
        cache.websocket[usize::from(connect_timeout.is_some())] = Some(CachedClient {
            timeout,
            connect_timeout,
            client: builder.build().unwrap(),
            generation: NEXT_GENERATION.fetch_add(1, Ordering::Relaxed),
        });
    }

    pub(crate) async fn websocket_client(
        &self,
        timeout: Duration,
        attempt: Option<&super::ConnectionAttempt>,
    ) -> Result<(reqwest::Client, u64)> {
        let connect_timeout = attempt.map(|a| a.timeout);
        let slot = usize::from(connect_timeout.is_some());
        self.refresh_proxy_config().await;
        let mut cache = self.cache.write().await;
        if let Some(cached) = &cache.websocket[slot] {
            if cached.timeout == timeout && cached.connect_timeout == connect_timeout {
                cache.record_route(attempt);
                return Ok((cached.client.clone(), cached.generation));
            }
        }
        // Redirects must not carry custom credential headers to another host.
        let mut builder = cache
            .builder(&self.store)
            .await?
            .http1_only()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout);
        if let Some(timeout) = connect_timeout {
            builder = super::attempt::configure(builder, timeout);
        }
        let client = builder.build()?;
        let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        cache.record_route(attempt);
        cache.websocket[slot] = Some(CachedClient {
            timeout,
            connect_timeout,
            client: client.clone(),
            generation,
        });
        Ok((client, generation))
    }
}

#[cfg(test)]
mod tests;
