//! Owns reusable outbound HTTP clients configured from persisted proxy settings.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::sync::RwLock;

use crate::{
    store::{ProxySettingsSecret, Store},
    Error, Result,
};

const LOCAL_NO_PROXY: &str = "localhost,127.0.0.0/8,::1";
const PROXY_CHECK_INTERVAL: Duration = Duration::from_secs(2);

mod attempt;
pub use attempt::ConnectionAttempt;
pub(crate) use attempt::Phase as ConnectionPhase;
mod proxy_fingerprint;
mod websocket;
pub(crate) use websocket::is_websocket_url;

#[cfg(test)]
mod streaming_tests;

#[derive(Clone)]
pub struct NetworkClients {
    store: Store,
    cache: Arc<RwLock<ClientCache>>,
}

/// Equality only. The fingerprint can include proxy credentials.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct ProxyRoute(u64);

#[derive(Default)]
struct ClientCache {
    default: Option<reqwest::Client>,
    cursor: Option<reqwest::Client>,
    // Ordinary and model-group calls retain separate pools. Updating the one
    // global group timeout replaces only its slot; cache size stays bounded.
    plugin: [Option<(Duration, reqwest::Client)>; 2],
    provider: [Option<(Duration, Option<Duration>, reqwest::Client)>; 2],
    websocket: [Option<websocket::CachedClient>; 2],
    proxy_fingerprint: Option<u64>,
    proxy_checked_at: Option<Instant>,
}

impl NetworkClients {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            cache: Arc::new(RwLock::new(ClientCache::default())),
        }
    }

    pub async fn default_client(&self) -> Result<reqwest::Client> {
        self.refresh_proxy_config().await;
        if let Some(client) = self.cache.read().await.default.clone() {
            return Ok(client);
        }
        let mut cache = self.cache.write().await;
        if let Some(client) = cache.default.clone() {
            return Ok(client);
        }
        let client = cache.builder(&self.store).await?.http1_only().build()?;
        cache.default = Some(client.clone());
        Ok(client)
    }

    pub async fn cursor_client(&self) -> Result<reqwest::Client> {
        self.refresh_proxy_config().await;
        if let Some(client) = self.cache.read().await.cursor.clone() {
            return Ok(client);
        }
        let mut cache = self.cache.write().await;
        if let Some(client) = cache.cursor.clone() {
            return Ok(client);
        }
        let client = cache
            .builder(&self.store)
            .await?
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        cache.cursor = Some(client.clone());
        Ok(client)
    }

    pub async fn plugin_client(
        &self,
        attempt: Option<&ConnectionAttempt>,
    ) -> Result<reqwest::Client> {
        let connect_timeout = attempt.map(|a| a.timeout);
        let cache_slot = usize::from(connect_timeout.is_some());
        let connect_timeout = connect_timeout.unwrap_or(Duration::from_secs(30));
        self.refresh_proxy_config().await;
        let cached = |cache: &ClientCache| {
            let (_, client) = cache.plugin[cache_slot]
                .as_ref()
                .filter(|(timeout, _)| *timeout == connect_timeout)?;
            cache.record_route(attempt);
            Some(client.clone())
        };
        if let Some(client) = cached(&*self.cache.read().await) {
            return Ok(client);
        }
        let mut cache = self.cache.write().await;
        if let Some(client) = cached(&cache) {
            return Ok(client);
        }
        let builder = cache
            .builder(&self.store)
            .await?
            .http1_only()
            .redirect(reqwest::redirect::Policy::none());
        let client = if attempt.is_some() {
            attempt::configure(builder, connect_timeout)
        } else {
            builder.connect_timeout(connect_timeout)
        }
        .build()?;
        cache.record_route(attempt);
        cache.plugin[cache_slot] = Some((connect_timeout, client.clone()));
        Ok(client)
    }

    pub async fn provider_client(
        &self,
        timeout: Duration,
        attempt: Option<&ConnectionAttempt>,
    ) -> Result<reqwest::Client> {
        let connect_timeout = attempt.map(|a| a.timeout);
        let cache_slot = usize::from(connect_timeout.is_some());
        self.refresh_proxy_config().await;
        let cached = |cache: &ClientCache| {
            let (_, _, client) = cache.provider[cache_slot].as_ref().filter(
                |(cached_timeout, cached_connect, _)| {
                    *cached_timeout == timeout && *cached_connect == connect_timeout
                },
            )?;
            cache.record_route(attempt);
            Some(client.clone())
        };
        if let Some(client) = cached(&*self.cache.read().await) {
            return Ok(client);
        }
        let mut cache = self.cache.write().await;
        if let Some(client) = cached(&cache) {
            return Ok(client);
        }
        let mut builder = cache
            .builder(&self.store)
            .await?
            .http1_only()
            .timeout(timeout);
        if let Some(connect_timeout) = connect_timeout {
            builder = attempt::configure(builder, connect_timeout);
        }
        let client = builder.build()?;
        cache.record_route(attempt);
        cache.provider[cache_slot] = Some((timeout, connect_timeout, client.clone()));
        Ok(client)
    }

    pub async fn invalidate(&self) {
        *self.cache.write().await = ClientCache::default();
    }

    #[cfg(test)]
    pub(crate) async fn trust_plugin_test_root(
        &self,
        timeout: Duration,
        root: reqwest::Certificate,
    ) {
        let mut cache = self.cache.write().await;
        let builder = cache
            .builder(&self.store)
            .await
            .unwrap()
            .http1_only()
            .redirect(reqwest::redirect::Policy::none())
            .add_root_certificate(root);
        cache.plugin[1] = Some((
            timeout,
            attempt::configure(builder, timeout).build().unwrap(),
        ));
    }

    pub(crate) async fn proxy_route(&self) -> Option<ProxyRoute> {
        self.refresh_proxy_config().await;
        self.cache.read().await.proxy_fingerprint.map(ProxyRoute)
    }

    async fn refresh_proxy_config(&self) {
        if self
            .cache
            .read()
            .await
            .proxy_checked_at
            .is_some_and(|at| at.elapsed() < PROXY_CHECK_INTERVAL)
        {
            return;
        }
        // Serialize the check with invalidation and client creation. Concurrent
        // callers must not publish an older fingerprint over a newer one.
        let mut cache = self.cache.write().await;
        if cache
            .proxy_checked_at
            .is_some_and(|at| at.elapsed() < PROXY_CHECK_INTERVAL)
        {
            return;
        }
        let fingerprint = match self.store.proxy_settings_secret().await {
            Ok(settings) => proxy_fingerprint::read(&settings),
            Err(_) => None,
        };
        if let Some(fingerprint) = fingerprint {
            cache.apply_proxy(fingerprint);
        } else {
            tracing::warn!("could not read proxy configuration; keeping cached HTTP clients");
        }
        cache.proxy_checked_at = Some(Instant::now());
    }
}

impl ClientCache {
    fn record_route(&self, attempt: Option<&ConnectionAttempt>) {
        if let Some(attempt) = attempt {
            *attempt.route.lock() = self.proxy_fingerprint.map(ProxyRoute);
        }
    }

    fn apply_proxy(&mut self, fingerprint: u64) {
        if self.proxy_fingerprint == Some(fingerprint) {
            return;
        }
        if self.proxy_fingerprint.is_some() {
            tracing::info!("proxy configuration changed; rebuilding cached HTTP clients");
        }
        // Existing request clones keep their connection/stream.
        *self = Self {
            proxy_fingerprint: Some(fingerprint),
            ..Self::default()
        };
    }

    async fn builder(&mut self, store: &Store) -> Result<reqwest::ClientBuilder> {
        // Only reuse is rate limited. A new connector can freeze a different
        // proxy even if the system switches back before the next check.
        let settings = store.proxy_settings_secret().await?;
        if let Some(fingerprint) = proxy_fingerprint::read(&settings) {
            self.apply_proxy(fingerprint);
        } else {
            // Keep working connections until a successful check can replace
            // the pool whose routing is now unknown.
            self.proxy_fingerprint = None;
        }
        self.proxy_checked_at = Some(Instant::now());
        configured_builder(&settings)
    }
}

pub async fn client_builder(store: &Store) -> Result<reqwest::ClientBuilder> {
    // Providers and ordinary fetches keep their existing HTTP/1.1 transport.
    Ok(configured_builder(&store.proxy_settings_secret().await?)?.http1_only())
}

fn configured_builder(settings: &ProxySettingsSecret) -> Result<reqwest::ClientBuilder> {
    // Use the platform TLS stack for compatibility with provider gateways that
    // only offer legacy TLS 1.2 cipher suites unsupported by rustls.
    let mut builder = reqwest::Client::builder().use_native_tls();
    if settings.mode.is_custom() {
        builder = builder.proxy(custom_proxy(settings)?);
    }
    Ok(builder)
}

pub async fn client(store: &Store) -> Result<reqwest::Client> {
    Ok(client_builder(store).await?.build()?)
}

pub async fn blocking_client_builder(store: &Store) -> Result<reqwest::blocking::ClientBuilder> {
    let settings = store.proxy_settings_secret().await?;
    let mut builder = reqwest::blocking::Client::builder()
        .use_native_tls()
        .http1_only();
    if settings.mode.is_custom() {
        builder = builder.proxy(custom_proxy(&settings)?);
    }
    Ok(builder)
}

fn custom_proxy(settings: &ProxySettingsSecret) -> Result<reqwest::Proxy> {
    let mut proxy = reqwest::Proxy::all(&settings.address)?
        .no_proxy(reqwest::NoProxy::from_string(LOCAL_NO_PROXY));
    if settings.auth_enabled {
        proxy = proxy.basic_auth(&settings.username, &settings.password);
    }
    Ok(proxy)
}

pub fn reject_self_proxy(address: &str, local_proxy_port: u16) -> Result<()> {
    if local_proxy_port == 0 {
        return Ok(());
    }
    let url = url::Url::parse(address)
        .map_err(|error| Error::Config(format!("invalid proxy address: {error}")))?;
    if url.port_or_known_default() == Some(local_proxy_port) && url_host_is_loopback(&url) {
        return Err(Error::Config(
            "proxy address cannot point to the Cursor BYOK local proxy".into(),
        ));
    }
    Ok(())
}

pub(crate) fn url_host_is_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => {
            host.trim_end_matches('.').eq_ignore_ascii_case("localhost")
        }
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;
    use crate::store::ProxyMode;

    fn custom_settings(address: String) -> ProxySettingsSecret {
        ProxySettingsSecret {
            mode: ProxyMode::Custom,
            address,
            auth_enabled: false,
            username: String::new(),
            password: String::new(),
        }
    }

    #[test]
    fn rejects_only_own_loopback_proxy_port() {
        for address in [
            "http://localhost:15721",
            "http://localhost.:15721",
            "http://127.0.0.2:15721",
            "http://[::1]:15721",
        ] {
            assert!(reject_self_proxy(address, 15721).is_err(), "{address}");
        }
        assert!(reject_self_proxy("http://127.0.0.1:7890", 15721).is_ok());
        assert!(reject_self_proxy("http://192.168.1.2:15721", 15721).is_ok());
        assert!(reject_self_proxy("http://127.0.0.1:15721", 0).is_ok());
    }

    #[tokio::test]
    async fn each_attempt_keeps_the_route_of_its_new_or_reused_client() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let clients = NetworkClients::new(store.clone());
        let timeout = Duration::from_secs(5);
        let mut attempts = Vec::new();
        for port in [8001, 8002] {
            store
                .set_proxy_settings(crate::store::ProxySettingsInput {
                    mode: ProxyMode::Custom,
                    address: format!("http://127.0.0.1:{port}"),
                    auth_enabled: false,
                    username: String::new(),
                    password: None,
                })
                .await
                .unwrap();
            clients.invalidate().await;
            let route = clients.proxy_route().await.unwrap();
            for _ in 0..2 {
                let api = ConnectionAttempt::new(timeout);
                let plugin = ConnectionAttempt::new(timeout);
                let socket = ConnectionAttempt::new(timeout);
                clients.provider_client(timeout, Some(&api)).await.unwrap();
                clients.plugin_client(Some(&plugin)).await.unwrap();
                clients
                    .websocket_client(timeout, Some(&socket))
                    .await
                    .unwrap();
                attempts.push((route, [api, plugin, socket]));
            }
        }
        assert!(attempts[0].0 != attempts[2].0);
        for (route, clients) in attempts {
            assert!(clients.iter().all(|attempt| attempt.route() == Some(route)));
        }
    }

    #[tokio::test]
    async fn alternating_group_and_direct_calls_keep_both_connection_pools() {
        use axum::{extract::ConnectInfo, routing::get, Router};
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        // Bypass the machine's proxy for the local peer: a proxy may close its
        // upstream connection even when our cached client correctly reuses it.
        store
            .set_proxy_settings(crate::store::ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: "http://127.0.0.1:9".into(),
                auth_enabled: false,
                username: String::new(),
                password: None,
            })
            .await
            .unwrap();
        let clients = NetworkClients::new(store);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let app =
            Router::new().route(
                "/",
                get(
                    |ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>| async move {
                        peer.to_string()
                    },
                ),
            );
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });
        for plugin in [false, true] {
            let mut peers = Vec::new();
            for _ in 0..2 {
                let group = ConnectionAttempt::new(Duration::from_secs(10));
                for attempt in [None, Some(&group)] {
                    let client = if plugin {
                        clients.plugin_client(attempt).await.unwrap()
                    } else {
                        clients
                            .provider_client(Duration::from_secs(30), attempt)
                            .await
                            .unwrap()
                    };
                    peers.push(client.get(&url).send().await.unwrap().text().await.unwrap());
                }
            }
            assert_eq!(
                peers[0], peers[2],
                "ordinary calls lost their connection pool; plugin={plugin}"
            );
            assert_eq!(
                peers[1], peers[3],
                "model-group calls lost their connection pool; plugin={plugin}"
            );
        }
        server.abort();
    }

    #[tokio::test]
    async fn model_group_connect_timeout_applies_to_api_and_plugin_tls() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let network = NetworkClients::new(store);
        let attempt = ConnectionAttempt::new(Duration::from_millis(50));
        for client in [
            network
                .provider_client(Duration::from_secs(5), Some(&attempt))
                .await
                .unwrap(),
            network.plugin_client(Some(&attempt)).await.unwrap(),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let peer = tokio::spawn(async move {
                let (_socket, _) = listener.accept().await.unwrap();
                std::future::pending::<()>().await;
            });
            let result = tokio::time::timeout(
                Duration::from_secs(1),
                client.get(format!("https://{address}/model")).send(),
            )
            .await;
            peer.abort();
            let error = result
                .expect("connection timeout must stop the stalled TLS handshake")
                .unwrap_err();
            assert!(error.is_timeout(), "{error:?}");
        }
    }

    #[tokio::test]
    async fn custom_proxy_bypasses_loopback_destinations() {
        let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_address = proxy_listener.local_addr().unwrap();
        let target_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_address = target_listener.local_addr().unwrap();
        let target = tokio::spawn(async move {
            let (mut socket, _) = target_listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            let _ = socket.read(&mut request).await.unwrap();
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await
                .unwrap();
        });
        let settings = custom_settings(format!("http://{proxy_address}"));
        let client = reqwest::Client::builder()
            .proxy(custom_proxy(&settings).unwrap())
            .build()
            .unwrap();

        let body = client
            .get(format!("http://{target_address}"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();

        assert_eq!(body, "ok");
        target.await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(50), proxy_listener.accept())
                .await
                .is_err(),
            "loopback destination unexpectedly reached the configured proxy"
        );
    }
}
