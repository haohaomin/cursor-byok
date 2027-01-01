//! Isolated, loopback-only editor proxy probes.
use super::{stream_tests::test_ca, *};
use hudsucker::rustls::{pki_types::ServerName, ClientConfig, RootCertStore, ServerConfig};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

fn isolated(name: &str, probe: impl std::future::Future<Output = ()>) {
    const CHILD: &str = "BYOK_EXTENSION_PROXY_TEST";
    if std::env::var(CHILD).as_deref() == Ok(name) {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(10), probe)
                    .await
                    .expect("extension proxy stalled");
            });
        return;
    }
    let module = module_path!().split_once("::").unwrap().1;
    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
    for key in [
        "REQUEST_METHOD",
        "ALL_PROXY",
        "all_proxy",
        "http_proxy",
        "https_proxy",
        "no_proxy",
    ] {
        command.env_remove(key);
    }
    let result = command
        .args(["--exact", &format!("{module}::{name}"), "--nocapture"])
        .env(CHILD, name)
        .env("NO_PROXY", "")
        .env("HTTP_PROXY", "http://127.0.0.1:1")
        .env("HTTPS_PROXY", "http://127.0.0.1:1")
        .output()
        .unwrap();
    assert!(
        result.status.success() && String::from_utf8_lossy(&result.stdout).contains("1 passed"),
        "child failed: {} {}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}

async fn listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.unwrap()
}

async fn takeover() -> (ProxyRuntime, u16, TcpListener) {
    let backend = listener().await;
    let mut runtime = ProxyRuntime::default();
    let (ca, _) = test_ca();
    let (_, port) = runtime
        .start(
            backend.local_addr().unwrap(),
            ca,
            0,
            Arc::new(RwLock::new(TabMode::Direct)),
        )
        .await
        .unwrap();
    (runtime, port, backend)
}

async fn send(port: u16, line: &str, host: &str) -> TcpStream {
    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    client
        .write_all(
            format!(
                "{line} HTTP/1.1\r\nHost: {host}\r\nProxy-Authorization: client-secret\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    client
}

async fn read_head(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        assert!(bytes.len() < 8192);
        bytes.push(stream.read_u8().await.unwrap());
    }
    String::from_utf8(bytes).unwrap()
}

async fn tunnel(port: u16, gateway: &TcpListener) -> (TcpStream, TcpStream) {
    std::env::set_var(
        "HTTPS_PROXY",
        format!("http://test:only@{}", gateway.local_addr().unwrap()),
    );
    let mut client = send(
        port,
        "CONNECT extension.invalid:443",
        "extension.invalid:443",
    )
    .await;
    let (mut upstream, _) = gateway.accept().await.unwrap();
    let request = read_head(&mut upstream).await;
    assert!(request.starts_with("CONNECT extension.invalid:443 HTTP/1.1\r\n"));
    assert!(request.contains("Basic dGVzdDpvbmx5"));
    assert!(!request.contains("client-secret"));
    upstream
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .unwrap();
    assert!(read_head(&mut client).await.starts_with("HTTP/1.1 200"));
    (client, upstream)
}

#[test]
fn extension_connect_uses_system_proxy() {
    isolated("extension_connect_uses_system_proxy", async {
        let (mut runtime, port, backend) = takeover().await;
        let (client, server) = tunnel(port, &listener().await).await;
        // Trust only the origin's one-off certificate, never the takeover CA.
        let origin = rcgen::generate_simple_self_signed(vec!["extension.invalid".into()]).unwrap();
        let mut roots = RootCertStore::empty();
        roots.add(origin.cert.der().clone()).unwrap();
        let provider = Arc::new(aws_lc_rs::default_provider());
        let client_tls = ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let server_tls = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![origin.cert.der().clone()],
                origin.signing_key.serialize_der().try_into().unwrap(),
            )
            .unwrap();
        let (mut client, mut server) = tokio::try_join!(
            tokio_rustls::TlsConnector::from(Arc::new(client_tls))
                .connect(ServerName::try_from("extension.invalid").unwrap(), client),
            tokio_rustls::TlsAcceptor::from(Arc::new(server_tls)).accept(server)
        )
        .unwrap();
        client.write_all(b"ping").await.unwrap();
        let mut bytes = [0; 4];
        server.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"ping");
        server.write_all(b"pong").await.unwrap();
        client.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"pong");
        assert!(
            tokio::time::timeout(Duration::from_millis(50), backend.accept())
                .await
                .is_err()
        );
        runtime.stop().await;
    });
}

#[test]
fn refresh_keeps_existing_tunnel_until_stop() {
    isolated("refresh_keeps_existing_tunnel_until_stop", async {
        let (mut runtime, port, _backend) = takeover().await;
        let a = listener().await;
        let b = listener().await;
        let (mut first, mut upstream) = tunnel(port, &a).await;
        let (mut second, mut next) = tunnel(port, &b).await;
        first.write_u8(1).await.unwrap();
        second.write_u8(2).await.unwrap();
        assert_eq!(upstream.read_u8().await.unwrap(), 1);
        assert_eq!(next.read_u8().await.unwrap(), 2);
        runtime.stop().await;
        for mut stream in [first, second, upstream, next] {
            assert_eq!(stream.read(&mut [0; 1]).await.unwrap(), 0);
        }
    });
}

#[test]
fn direct_exceptions_and_failed_routes() {
    isolated("direct_exceptions_and_failed_routes", async {
        let (mut runtime, port, _backend) = takeover().await;
        std::env::set_var("HTTPS_PROXY", format!("http://127.0.0.1:{port}"));
        std::env::set_var("NO_PROXY", "bypass.invalid");
        for authority in [
            "localhost:443",
            "127.0.0.2:443",
            "[::1]:443",
            "sub.bypass.invalid:443",
        ] {
            let request = Request::builder()
                .method(Method::CONNECT)
                .uri(authority)
                .body(Body::empty())
                .unwrap();
            assert!(
                matches!(
                    extensions::forward(request, port, &CancellationToken::new()).await,
                    RequestOrResponse::Request(_)
                ),
                "{authority}"
            );
        }
        let mut client = send(port, "CONNECT extension.invalid:443", "extension.invalid").await;
        assert!(read_head(&mut client).await.starts_with("HTTP/1.1 502"));
        let gateway = listener().await;
        std::env::set_var(
            "HTTPS_PROXY",
            format!("http://{}", gateway.local_addr().unwrap()),
        );
        let mut client = send(port, "CONNECT extension.invalid:443", "extension.invalid").await;
        let (mut proxy, _) = gateway.accept().await.unwrap();
        read_head(&mut proxy).await;
        proxy.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"private\"\r\n\r\n").await.unwrap();
        let error = read_head(&mut client).await;
        assert!(error.starts_with("HTTP/1.1 502") && !error.contains("private"));
        drop(gateway);
        let mut client = send(port, "CONNECT extension.invalid:443", "extension.invalid").await;
        assert!(read_head(&mut client).await.starts_with("HTTP/1.1 502"));
        runtime.stop().await;
    });
}

#[test]
fn http_proxy_receives_absolute_uri_and_own_auth() {
    isolated("http_proxy_receives_absolute_uri_and_own_auth", async {
        let (mut runtime, port, _backend) = takeover().await;
        let gateway = listener().await;
        std::env::set_var(
            "HTTP_PROXY",
            format!("http://test:only@{}", gateway.local_addr().unwrap()),
        );
        let mut client = send(
            port,
            "GET http://extension.invalid/path?x=1",
            "extension.invalid",
        )
        .await;
        let (mut server, _) = gateway.accept().await.unwrap();
        let head = read_head(&mut server).await;
        assert!(head.starts_with("GET http://extension.invalid/path?x=1 HTTP/1.1\r\n"));
        assert!(head.contains("Basic dGVzdDpvbmx5") && !head.contains("client-secret"));
        server
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            .await
            .unwrap();
        assert!(read_head(&mut client).await.starts_with("HTTP/1.1 200"));
        let mut bytes = [0; 2];
        client.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"ok");
        drop(client);
        runtime.stop().await;
    });
}

#[test]
fn http_keep_alive_refreshes_routes_without_cutting_an_active_stream() {
    isolated(
        "http_keep_alive_refreshes_routes_without_cutting_an_active_stream",
        async {
            let (mut runtime, port, _backend) = takeover().await;
            let a = listener().await;
            let b = listener().await;
            std::env::set_var("HTTP_PROXY", format!("http://{}", a.local_addr().unwrap()));
            let mut events = send(
                port,
                "GET http://extension.invalid/events",
                "extension.invalid",
            )
            .await;
            let (mut stream, _) = a.accept().await.unwrap();
            assert!(read_head(&mut stream)
                .await
                .starts_with("GET http://extension.invalid/events "));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 30\r\n\r\ndata: a\n\n").await.unwrap();
            assert!(read_head(&mut events).await.starts_with("HTTP/1.1 200"));
            let mut chunk = [0; 9];
            events.read_exact(&mut chunk).await.unwrap();
            assert_eq!(&chunk, b"data: a\n\n");

            let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            for (route, id) in [(&a, b'a'), (&b, b'b')] {
                std::env::set_var(
                    "HTTP_PROXY",
                    format!("http://{}", route.local_addr().unwrap()),
                );
                client.write_all(b"POST http://extension.invalid/mcp?q=1 HTTP/1.1\r\nHost: extension.invalid\r\nContent-Length: 2\r\n\r\n{}").await.unwrap();
                let (mut upstream, _) = route.accept().await.unwrap();
                assert!(read_head(&mut upstream)
                    .await
                    .starts_with("POST http://extension.invalid/mcp?q=1 HTTP/1.1"));
                let mut body = [0; 2];
                upstream.read_exact(&mut body).await.unwrap();
                assert_eq!(&body, b"{}");
                upstream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n")
                    .await
                    .unwrap();
                upstream.write_u8(id).await.unwrap();
                assert!(read_head(&mut client).await.starts_with("HTTP/1.1 200"));
                assert_eq!(client.read_u8().await.unwrap(), id);
            }
            stream.write_all(b"data: b\n\n").await.unwrap();
            events.read_exact(&mut chunk).await.unwrap();
            assert_eq!(&chunk, b"data: b\n\n");
            runtime.stop().await;
            assert_eq!(stream.read(&mut [0; 1]).await.unwrap(), 0);
            assert_eq!(events.read(&mut [0; 1]).await.unwrap(), 0);
        },
    );
}

#[test]
fn socks5h_forwards_domain_and_http_default_port() {
    isolated("socks5h_forwards_domain_and_http_default_port", async {
        let (mut runtime, port, _backend) = takeover().await;
        let gateway = listener().await;
        std::env::set_var(
            "HTTP_PROXY",
            format!("socks5h://{}", gateway.local_addr().unwrap()),
        );
        let mut client = send(
            port,
            "GET http://extension.invalid/path?x=1",
            "extension.invalid",
        )
        .await;
        let (mut server, _) = gateway.accept().await.unwrap();
        assert_eq!(server.read_u8().await.unwrap(), 5);
        let count = server.read_u8().await.unwrap();
        let mut methods = vec![0; count as usize];
        server.read_exact(&mut methods).await.unwrap();
        assert!(methods.contains(&0));
        server.write_all(&[5, 0]).await.unwrap();
        let mut command = [0; 5];
        server.read_exact(&mut command).await.unwrap();
        assert_eq!(command, [5, 1, 0, 3, 17]);
        let mut host = [0; 17];
        server.read_exact(&mut host).await.unwrap();
        assert_eq!(&host, b"extension.invalid");
        assert_eq!(server.read_u16().await.unwrap(), 80);
        server
            .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 80])
            .await
            .unwrap();
        let head = read_head(&mut server).await;
        assert!(head.starts_with("GET /path?x=1 HTTP/1.1\r\n"));
        assert!(!head.to_ascii_lowercase().contains("proxy-authorization"));
        server
            .write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
            .await
            .unwrap();
        assert!(read_head(&mut client).await.starts_with("HTTP/1.1 204"));
        drop(client);
        runtime.stop().await;
    });
}

#[test]
fn http_upgrade_keeps_bidirectional_stream() {
    isolated("http_upgrade_keeps_bidirectional_stream", async {
        let (mut runtime, port, _backend) = takeover().await;
        let gateway = listener().await;
        std::env::set_var(
            "HTTP_PROXY",
            format!("http://{}", gateway.local_addr().unwrap()),
        );
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        client.write_all(b"GET http://extension.invalid/ws HTTP/1.1\r\nHost: extension.invalid\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n").await.unwrap();
        let (mut server, _) = gateway.accept().await.unwrap();
        assert!(read_head(&mut server)
            .await
            .to_lowercase()
            .contains("upgrade: websocket"));
        server.write_all(b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n").await.unwrap();
        assert!(read_head(&mut client).await.starts_with("HTTP/1.1 101"));
        client.write_u8(1).await.unwrap();
        assert_eq!(server.read_u8().await.unwrap(), 1);
        server.write_u8(2).await.unwrap();
        assert_eq!(client.read_u8().await.unwrap(), 2);
        runtime.stop().await;
    });
}
