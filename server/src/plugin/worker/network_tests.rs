//! Exercises clients acquired through the plugin host without external accounts.
use std::net::SocketAddr;

use axum::{extract::ConnectInfo, http::HeaderMap, Json, Router};
use serde_json::{json, Value};

use super::*;
use crate::store::{ProxyMode, ProxySettingsInput, Store};

async fn host() -> (tempfile::TempDir, HostContext) {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("plugin-network.db").display()
    ))
    .await
    .unwrap();
    // Custom proxy mode deterministically bypasses loopback test endpoints.
    store
        .set_proxy_settings(ProxySettingsInput {
            mode: ProxyMode::Custom,
            address: "http://127.0.0.1:9".into(),
            auth_enabled: false,
            username: String::new(),
            password: None,
        })
        .await
        .unwrap();
    let host = HostContext {
        plugin_id: "network-test".into(),
        network_hosts: Arc::new(HashSet::from(["plugin-test.invalid".into()])),
        clients: NetworkClients::new(store),
        invocations: Arc::new(Mutex::new(HashMap::new())),
        streams: Arc::new(Mutex::new(HashMap::new())),
    };
    (directory, host)
}

#[tokio::test]
async fn requests_reuse_connections_but_keep_credentials_per_request() {
    let (_directory, host) = host().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/probe", listener.local_addr().unwrap());
    let app = Router::new().fallback(
        |ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap| async move {
            Json(json!({
                "peer": peer.to_string(),
                "auth": headers.get("authorization").and_then(|h| h.to_str().ok())
            }))
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut peers = Vec::new();
    for auth in [Some("Bearer first"), Some("Bearer second"), None] {
        let mut params = json!({"url": "https://plugin-test.invalid/probe"});
        if let Some(auth) = auth {
            params["headers"] = json!({"Authorization": auth});
        }
        let (builder, _, _) = host.request("network-test", &params).await.unwrap();
        let (client, request) = builder.build_split();
        let mut request = request.unwrap();
        // Isolate only the wire destination after the real host URL validation.
        // Production HTTPS/trust policy is not changed; this tests connection reuse.
        *request.url_mut() = url.parse().unwrap();
        let response: Value = client.execute(request).await.unwrap().json().await.unwrap();
        assert_eq!(response["auth"], json!(auth));
        peers.push(response["peer"].clone());
    }
    server.abort();
    assert_eq!(
        peers[0], peers[1],
        "plugin requests opened separate connections"
    );
    assert_eq!(peers[1], peers[2]);
}

#[tokio::test]
async fn cached_client_does_not_bypass_each_requests_host_permissions() {
    let (_directory, host) = host().await;
    let _ = host
        .request("warm", &json!({"url": "https://plugin-test.invalid/"}))
        .await
        .unwrap();
    for url in [
        "http://plugin-test.invalid/",
        "https://user:password@plugin-test.invalid/",
        "https://forbidden.invalid/",
        "https://plugin-test.invalid.forbidden.invalid/",
    ] {
        assert!(
            host.request("invalid", &json!({"url": url})).await.is_err(),
            "{url}"
        );
    }
}
