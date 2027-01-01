use super::*;
use crate::{network::NetworkClients, store::Store};
use std::sync::Arc;

#[tokio::test]
async fn websocket_pool_generation_survives_reuse_but_changes_after_invalidation() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("network.db").display()
    ))
    .await
    .unwrap();
    let clients = NetworkClients::new(store);
    let (_, first) = clients
        .websocket_client(Duration::from_secs(30), None)
        .await
        .unwrap();
    let (_, group) = clients
        .websocket_client(
            Duration::from_secs(30),
            Some(&crate::network::ConnectionAttempt::new(
                Duration::from_secs(5),
            )),
        )
        .await
        .unwrap();
    assert_ne!(first, group);
    let (_, reused) = clients
        .websocket_client(Duration::from_secs(30), None)
        .await
        .unwrap();
    assert_eq!(first, reused);
    clients.invalidate().await;
    let (_, after_change) = clients
        .websocket_client(Duration::from_secs(30), None)
        .await
        .unwrap();
    assert_ne!(first, after_change);
}

// tungstenite's callback requires its concrete HTTP error-response type.
#[allow(clippy::result_large_err)]
async fn echo_socket<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(stream: S) {
    use futures_util::{SinkExt, StreamExt};
    use hudsucker::tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::handshake::server::{Request, Response},
    };
    let mut socket = accept_hdr_async(stream, |request: &Request, response: Response| {
        assert_eq!(request.headers()["authorization"], "Bearer isolated-key");
        assert_eq!(request.uri().path(), "/v1/responses");
        Ok(response)
    })
    .await
    .unwrap();
    let frame = socket.next().await.unwrap().unwrap();
    socket.send(frame).await.unwrap();
}

async fn proxy_round_trip(tls: bool) {
    use crate::store::{ProxyMode, ProxySettingsInput};
    use futures_util::{SinkExt, StreamExt};
    use reqwest_websocket::{Message, RequestBuilderExt};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("proxy.db").display()
    ))
    .await
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    store
        .set_proxy_settings(ProxySettingsInput {
            mode: ProxyMode::Custom,
            address: format!("http://{}", listener.local_addr().unwrap()),
            auth_enabled: true,
            username: "probe".into(),
            password: Some("test".into()),
        })
        .await
        .unwrap();
    let certificate = rcgen::generate_simple_self_signed(vec!["ws-provider.test".into()]).unwrap();
    let root = reqwest::Certificate::from_pem(certificate.cert.pem().as_bytes()).unwrap();
    let server = tokio::spawn(async move {
        let (mut tcp, _) = listener.accept().await.unwrap();
        if tls {
            let mut connect = Vec::new();
            while !connect.ends_with(b"\r\n\r\n") {
                assert!(connect.len() < 8192);
                connect.push(tcp.read_u8().await.unwrap());
            }
            let connect = String::from_utf8(connect).unwrap();
            assert!(
                connect.starts_with("CONNECT ws-provider.test:443 HTTP/1.1\r\n"),
                "{connect}"
            );
            let authorization = connect
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| name.eq_ignore_ascii_case("proxy-authorization"))
                .map(|(_, value)| value.trim());
            assert_eq!(authorization, Some("Basic cHJvYmU6dGVzdA=="));
            tcp.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            use hudsucker::rustls::{crypto::aws_lc_rs, pki_types::PrivateKeyDer, ServerConfig};
            let tls = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(
                    vec![certificate.cert.der().clone()],
                    PrivateKeyDer::try_from(certificate.signing_key.serialize_der()).unwrap(),
                )
                .unwrap();
            let tls = tokio_rustls::TlsAcceptor::from(Arc::new(tls))
                .accept(tcp)
                .await
                .unwrap();
            echo_socket(tls).await;
        } else {
            // The configured HTTP proxy terminates this isolated upgrade itself.
            // An unresolved target hostname ensures a direct connection cannot pass.
            echo_socket(tcp).await;
        }
    });
    let client = if tls {
        crate::network::client_builder(&store)
            .await
            .unwrap()
            .add_root_certificate(root)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
    } else {
        NetworkClients::new(store)
            .websocket_client(Duration::from_secs(5), None)
            .await
            .unwrap()
            .0
    };
    let url = if tls {
        "wss://ws-provider.test/v1/responses"
    } else {
        "ws://ws-provider.test/v1/responses"
    };
    let mut socket = client
        .get(url)
        .bearer_auth("isolated-key")
        .upgrade()
        .send()
        .await
        .unwrap()
        .into_websocket()
        .await
        .unwrap();
    let payload = r#"{"type":"response.create","model":"local-test","input":[]}"#;
    socket.send(Message::Text(payload.into())).await.unwrap();
    assert!(
        matches!(socket.next().await.unwrap().unwrap(), Message::Text(text) if text == payload)
    );
    server.await.unwrap();
}

#[tokio::test]
async fn websocket_uses_configured_http_proxy() {
    tokio::time::timeout(Duration::from_secs(10), proxy_round_trip(false))
        .await
        .unwrap();
}

#[tokio::test]
async fn websocket_uses_authenticated_connect_and_native_tls_without_installing_a_ca() {
    tokio::time::timeout(Duration::from_secs(10), proxy_round_trip(true))
        .await
        .unwrap();
}
