//! Tests routing changes in child processes without changing the host proxy.
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/proxy.rs"]
mod proxy;
use proxy::{isolated, set_proxy, REFRESH};

use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::{
    extract::ConnectInfo,
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Router,
};
use cursor_server::{
    network::NetworkClients,
    store::{ProxyMode, ProxySettingsInput},
};
use serde_json::{json, Value};

struct Endpoint {
    url: String,
    requests: Arc<AtomicUsize>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn endpoint(label: &'static str) -> Endpoint {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let app = Router::new().fallback(move |ConnectInfo(peer): ConnectInfo<SocketAddr>, uri: Uri, headers: HeaderMap| {
        let count = count.clone();
        async move {
            count.fetch_add(1, Ordering::SeqCst);
            if uri.path() == "/stream" {
                let body = axum::body::Body::from_stream(async_stream::stream! {
                    yield Ok::<_, std::convert::Infallible>(bytes::Bytes::from_static(label.as_bytes()));
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    yield Ok::<_, std::convert::Infallible>(bytes::Bytes::from_static(b"complete"));
                });
                return body.into_response();
            }
            if uri.path() == "/slow" { tokio::time::sleep(Duration::from_millis(500)).await; }
            if uri.path() == "/redirect" {
                return (axum::http::StatusCode::FOUND, [("location", "/target")]).into_response();
            }
            axum::Json(json!({"route":label,"connection":peer.port(),"auth":headers.get("proxy-authorization").and_then(|h| h.to_str().ok())})).into_response()
        }
    });
    let task = tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    Endpoint {
        url,
        requests,
        task,
    }
}

async fn clients(network: &NetworkClients) -> Vec<reqwest::Client> {
    vec![
        network.default_client().await.unwrap(),
        network.cursor_client().await.unwrap(),
        network.plugin_client(None).await.unwrap(),
        network
            .provider_client(Duration::from_secs(3), None)
            .await
            .unwrap(),
    ]
}

async fn routes(network: &NetworkClients, url: &str, expected: &str) -> Vec<Value> {
    let mut responses = Vec::new();
    for client in clients(network).await {
        let body: Value = client
            .get(url)
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            body["route"], expected,
            "cached client used the wrong route"
        );
        responses.push(body);
    }
    responses
}

#[test]
fn plugin_https_connect_uses_the_system_proxy() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    if !isolated("plugin_https_connect_uses_the_system_proxy") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            set_proxy(&format!("http://{}", gateway.local_addr().unwrap()), "");
            let client = NetworkClients::new(store)
                .plugin_client(None)
                .await
                .unwrap();
            let proxy = async {
                let (mut stream, _) = gateway.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    assert!(request.len() < 8192);
                    request.push(stream.read_u8().await.unwrap());
                }
                assert!(request.starts_with(b"CONNECT plugin.invalid:443 HTTP/1.1\r\n"));
                // Reject the tunnel locally without resolving the target or trusting a test CA.
                stream
                    .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                    .await
                    .unwrap();
            };
            let request = client.get("https://plugin.invalid/probe").send();
            let (_, response) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(proxy, request)
            })
            .await
            .unwrap();
            assert!(response.is_err());
        });
}

#[test]
fn a_new_pool_cannot_keep_a_transient_proxy_after_switching_back() {
    if !isolated("a_new_pool_cannot_keep_a_transient_proxy_after_switching_back") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let a = endpoint("A").await;
            let b = endpoint("B").await;
            let direct = endpoint("direct").await;
            let network = NetworkClients::new(store);
            set_proxy(&a.url, "");
            network.default_client().await.unwrap();
            // The first provider request builds a different pool within the
            // refresh interval. Its connector freezes B, not the previous A.
            set_proxy(&b.url, "");
            let transient = network
                .provider_client(Duration::from_secs(3), None)
                .await
                .unwrap();
            set_proxy(&a.url, "");
            let body: Value = transient
                .get(&direct.url)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(body["route"], "B");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "A").await;
            assert_eq!(b.requests.load(Ordering::SeqCst), 1);
        });
}

#[test]
fn all_proxy_changes_only_rebuild_pools_when_a_scheme_uses_it() {
    if !isolated("all_proxy_changes_only_rebuild_pools_when_a_scheme_uses_it") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let network = NetworkClients::new(store);
            let a = endpoint("A").await;
            let b = endpoint("B").await;
            let direct = endpoint("direct").await;
            set_proxy(&a.url, "unused.invalid");
            let initial = routes(&network, &direct.url, "A").await;
            std::env::set_var("ALL_PROXY", &b.url);
            tokio::time::sleep(REFRESH).await;
            assert_eq!(routes(&network, &direct.url, "A").await, initial);

            // A non-empty value can still be rejected by the proxy parser.
            std::env::set_var("HTTP_PROXY", "invalid://unused.invalid");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "B").await;
            std::env::set_var("ALL_PROXY", &a.url);
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "A").await;
        });
}

#[test]
fn shadowed_proxy_settings_keep_connections_until_they_take_effect() {
    if !isolated("shadowed_proxy_settings_keep_connections_until_they_take_effect") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let network = NetworkClients::new(store);
            let a = endpoint("A").await;
            let b = endpoint("B").await;
            let direct = endpoint("direct").await;
            #[cfg(unix)]
            {
                set_proxy(&a.url, "");
                let initial = routes(&network, &direct.url, "A").await;
                // Uppercase wins even when its value is empty.
                std::env::set_var("http_proxy", &b.url);
                std::env::set_var("no_proxy", "*");
                tokio::time::sleep(REFRESH).await;
                assert_eq!(routes(&network, &direct.url, "A").await, initial);
                std::env::remove_var("HTTP_PROXY");
                tokio::time::sleep(REFRESH).await;
                routes(&network, &direct.url, "B").await;
            }

            std::env::set_var("REQUEST_METHOD", "GET");
            set_proxy(&a.url, "");
            tokio::time::sleep(REFRESH).await;
            let initial = routes(&network, &direct.url, "direct").await;
            std::env::set_var("REQUEST_METHOD", "POST");
            set_proxy(&b.url, "");
            tokio::time::sleep(REFRESH).await;
            assert_eq!(routes(&network, &direct.url, "direct").await, initial);
            std::env::remove_var("REQUEST_METHOD");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "B").await;
        });
}

#[test]
fn system_proxy_changes_refresh_all_client_roles() {
    if !isolated("system_proxy_changes_refresh_all_client_roles") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let a = endpoint("A").await;
            let b = endpoint("B").await;
            let direct = endpoint("direct").await;
            set_proxy(&a.url, "");
            let network = NetworkClients::new(store);
            let initial = routes(&network, &direct.url, "A").await;
            tokio::time::sleep(REFRESH).await;
            assert_eq!(
                routes(&network, &direct.url, "A").await,
                initial,
                "unchanged routing must reuse connections"
            );

            let mut streams = Vec::new();
            for client in [
                network.default_client().await.unwrap(),
                network.plugin_client(None).await.unwrap(),
            ] {
                let mut stream = client
                    .get(format!("{}/stream", direct.url))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(stream.chunk().await.unwrap().unwrap(), "A");
                streams.push(stream);
            }
            set_proxy(&b.url, "");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "B").await;
            for mut stream in streams {
                assert_eq!(
                    stream.chunk().await.unwrap().unwrap(),
                    "complete",
                    "cache refresh must not cancel an in-flight response"
                );
                assert!(stream.chunk().await.unwrap().is_none());
            }

            set_proxy(&b.url, "127.0.0.1");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "direct").await;
            set_proxy(&a.url, "");
            tokio::time::sleep(REFRESH).await;
            routes(&network, &direct.url, "A").await;

            let dead = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_url = format!("http://{}", dead.local_addr().unwrap());
            drop(dead);
            set_proxy(&dead_url, "");
            tokio::time::sleep(REFRESH).await;
            let direct_count = direct.requests.load(Ordering::SeqCst);
            for client in clients(&network).await {
                assert!(client
                    .get(&direct.url)
                    .timeout(Duration::from_secs(2))
                    .send()
                    .await
                    .is_err());
            }
            assert_eq!(
                direct.requests.load(Ordering::SeqCst),
                direct_count,
                "an enabled dead proxy must not silently fall back to direct access"
            );

            set_proxy(&b.url, "");
            tokio::time::sleep(REFRESH).await;
            let redirect = format!("{}/redirect", direct.url);
            assert_eq!(
                network
                    .cursor_client()
                    .await
                    .unwrap()
                    .get(&redirect)
                    .send()
                    .await
                    .unwrap()
                    .status(),
                302
            );
            assert_eq!(
                network
                    .plugin_client(None)
                    .await
                    .unwrap()
                    .get(&redirect)
                    .send()
                    .await
                    .unwrap()
                    .status(),
                302
            );
            assert_eq!(
                network
                    .default_client()
                    .await
                    .unwrap()
                    .get(&redirect)
                    .send()
                    .await
                    .unwrap()
                    .status(),
                200
            );
            let error = network
                .provider_client(Duration::from_millis(50), None)
                .await
                .unwrap()
                .get(format!("{}/slow", direct.url))
                .send()
                .await
                .unwrap_err();
            assert!(error.is_timeout());
        });
}

#[test]
fn custom_proxy_refresh_preserves_auth_and_ignores_system_changes() {
    if !isolated("custom_proxy_refresh_preserves_auth_and_ignores_system_changes") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (_directory, store) = fixtures::temp_store().await;
            let a = endpoint("A").await;
            let b = endpoint("B").await;
            let custom = |address: &str, password: &str| ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: address.into(),
                auth_enabled: true,
                username: "test-user".into(),
                password: Some(password.into()),
            };
            store
                .set_proxy_settings(custom(&a.url, "first"))
                .await
                .unwrap();
            set_proxy(&a.url, "");
            let network = NetworkClients::new(store.clone());
            let target = "http://proxy-test.invalid/probe";
            let first = routes(&network, target, "A").await;
            assert!(first.iter().all(|response| response["auth"]
                .as_str()
                .is_some_and(|value| value.starts_with("Basic "))));

            set_proxy(&b.url, "*");
            tokio::time::sleep(REFRESH).await;
            assert_eq!(routes(&network, target, "A").await, first);

            store
                .set_proxy_settings(custom(&a.url, "second"))
                .await
                .unwrap();
            tokio::time::sleep(REFRESH).await;
            let updated = routes(&network, target, "A").await;
            assert!(updated
                .iter()
                .zip(&first)
                .all(|(after, before)| after["auth"] != before["auth"]));
            store
                .set_proxy_settings(custom(&b.url, "second"))
                .await
                .unwrap();
            tokio::time::sleep(REFRESH).await;
            routes(&network, target, "B").await;

            // The settings API calls invalidate after saving: this must remain immediate.
            store
                .set_proxy_settings(custom(&a.url, "third"))
                .await
                .unwrap();
            network.invalidate().await;
            let before_error = routes(&network, target, "A").await;
            store.pool().close().await;
            tokio::time::sleep(REFRESH).await;
            assert_eq!(
                routes(&network, target, "A").await,
                before_error,
                "a settings read failure must preserve working cached clients"
            );
        });
}
