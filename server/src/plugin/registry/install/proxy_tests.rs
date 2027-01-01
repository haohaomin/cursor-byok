use super::tests::{fixture, install};
use crate::store::{ProxyMode, ProxySettingsInput};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

const FETCH: &str = r#"fetch("https://proxy-test.invalid/api")"#;

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_network_failures_returned_by_the_provider_follow_the_proxy() {
    check_proxy_change(FETCH, "return requestError(error);", false).await;
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_network_failures_thrown_by_the_worker_follow_the_proxy() {
    check_proxy_change(FETCH, "throw error;", false).await;
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_first_response_deadline_during_connect_follows_the_proxy() {
    for request in [
        FETCH,
        r#"stream("https://proxy-test.invalid/api", { body: "{}" })"#,
        r#"stream("wss://proxy-test.invalid/api", { body: "{}" })"#,
    ] {
        check_proxy_change(request, "throw error;", true).await;
    }
}

async fn accept_connect(listener: &TcpListener) -> TcpStream {
    let (mut socket, _) = listener.accept().await.unwrap();
    let mut data = Vec::new();
    BufReader::new((&mut socket).take(512))
        .read_until(b'\n', &mut data)
        .await
        .unwrap();
    assert!(data.starts_with(b"CONNECT proxy-test.invalid:443 "));
    socket
}

async fn network_group(
    request: &str,
    on_error: &str,
    stall: bool,
) -> (
    tempfile::TempDir,
    super::PluginRegistry,
    crate::control::ControlService,
    String,
) {
    let (_root, registry, source) = fixture().await;
    let manifest = source.join("plugin.json");
    let mut config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    config["permissions"] = json!({"network":["proxy-test.invalid", "127.0.0.1"]});
    std::fs::write(manifest, config.to_string()).unwrap();
    std::fs::write(
        source.join("main.ts"),
        r#"
import { defineProviderPlugin } from "cursor-byok:plugin";
import { requestError } from "cursor-byok:provider";
export default defineProviderPlugin({ providers: [{
  id: "test", displayName: "Network", providerType: "openai",
  models: { async list() { return [{ id: "model", displayName: "Test" }]; } },
  async invoke(input, output, context) {
    try {
      const response = await context.network.REQUEST;
      if (response.lines) for await (const line of response.lines) {}
      return { status: "completed" };
    } catch (error) {
      ON_ERROR
    }
  }
}] });
"#
        .replace("REQUEST", request)
        .replace("ON_ERROR", on_error),
    )
    .unwrap();
    install(&registry, &source, false).await;
    registry.sync_models("dev.install", "test").await.unwrap();
    let store = &registry.inner.store;
    let input = serde_json::from_value(json!({
        "display_name": "network",
        "enabled": true,
        "targets": [{
            "source": {"type": "plugin", "model_id": "plugin:dev.install/test/model"},
            "enabled": true
        }]
    }))
    .unwrap();
    let group = store.create_alias(&input).await.unwrap();
    if stall {
        store
            .set_alias_settings(&crate::alias::AliasSettings {
                first_token_timeout_seconds: 2,
                ..Default::default()
            })
            .await
            .unwrap();
    }
    let clients = registry.inner.clients.clone();
    let router = crate::provider::ProviderRouter::new(
        store.clone(),
        registry.clone(),
        clients.clone(),
        Duration::from_secs(5),
        Duration::from_secs(5),
    );
    let control = crate::control::ControlService::new(
        store.clone(),
        Arc::new(router),
        registry.inner.runtime.clone(),
        registry.clone(),
        clients,
    )
    .unwrap();
    (_root, registry, control, group.id)
}

fn proxy(address: std::net::SocketAddr) -> ProxySettingsInput {
    ProxySettingsInput {
        mode: ProxyMode::Custom,
        address: format!("http://{address}"),
        auth_enabled: false,
        username: String::new(),
        password: None,
    }
}

async fn check_proxy_change(request: &str, on_error: &str, stall: bool) {
    let (_root, registry, control, group) = network_group(request, on_error, stall).await;
    let old = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let new = TcpListener::bind("127.0.0.1:0").await.unwrap();
    control
        .set_proxy_settings(proxy(old.local_addr().unwrap()))
        .await
        .unwrap();
    let check = async |id: &str| {
        control
            .test_model(&group, id)
            .await
            .unwrap_err()
            .to_string()
    };
    if stall {
        let (first, _socket) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(check("first"), accept_connect(&old))
        })
        .await
        .expect("original proxy did not receive CONNECT");
        assert!(
            first.contains("first response timed out"),
            "{request}: {first}"
        );
    } else {
        drop(old);
        let first = check("first").await;
        assert!(first.contains("error sending request"), "{first}");
    }
    assert!(check("again").await.contains("cooling down"));
    control
        .set_proxy_settings(proxy(new.local_addr().unwrap()))
        .await
        .unwrap();
    let accept = async { drop(accept_connect(&new).await) };
    let result = tokio::time::timeout(Duration::from_secs(4), async {
        tokio::join!(check("changed"), accept)
    })
    .await;
    registry.reset().await.unwrap();
    assert!(!result
        .expect("new proxy did not receive CONNECT")
        .0
        .contains("cooling down"));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_keeps_cooldown_after_headers_or_body_are_interrupted() {
    use hudsucker::rustls::{crypto::aws_lc_rs, pki_types::PrivateKeyDer, ServerConfig};
    use tokio::io::AsyncWriteExt;
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    let tls = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.cert.der().clone()],
            PrivateKeyDer::try_from(cert.signing_key.serialize_der()).unwrap(),
        )
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(tls));
    for on_error in ["throw error;", "return requestError(error);"] {
        for body in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let request = format!(r#"stream("https://{address}/api")"#);
            let (_root, registry, control, group) = network_group(&request, on_error, false).await;
            control
                .set_proxy_settings(proxy("127.0.0.1:9".parse().unwrap()))
                .await
                .unwrap();
            registry
                .inner
                .clients
                .trust_plugin_test_root(
                    Duration::from_secs(
                        crate::alias::AliasSettings::default().connect_timeout_seconds,
                    ),
                    reqwest::Certificate::from_pem(cert.cert.pem().as_bytes()).unwrap(),
                )
                .await;
            let peer = async {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = acceptor.accept(socket).await.unwrap();
                let mut lines = BufReader::new(&mut socket).lines();
                while !lines.next_line().await.unwrap().unwrap().is_empty() {}
                if body {
                    socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n: ping\n\n")
                        .await
                        .unwrap();
                }
                socket.shutdown().await.unwrap();
            };
            let (result, ()) = tokio::time::timeout(Duration::from_secs(8), async {
                tokio::join!(control.test_model(&group, "first"), peer)
            })
            .await
            .unwrap();
            let error = result.unwrap_err().to_string();
            assert!(
                error.contains(if body {
                    "decoding response body"
                } else {
                    "sending request"
                }),
                "{error}"
            );
            drop(listener);
            for id in ["same", "changed"] {
                if id == "changed" {
                    control
                        .set_proxy_settings(proxy("127.0.0.1:10".parse().unwrap()))
                        .await
                        .unwrap();
                }
                let error = control
                    .test_model(&group, id)
                    .await
                    .unwrap_err()
                    .to_string();
                assert!(
                    error.contains("cooling down"),
                    "{on_error} body={body} {id}: {error}"
                );
            }
            registry.reset().await.unwrap();
        }
    }
}
