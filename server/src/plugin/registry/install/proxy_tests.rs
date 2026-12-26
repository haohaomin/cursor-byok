use super::tests::{fixture, install};
use crate::store::{ProxyMode, ProxySettingsInput};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_network_failures_returned_by_the_provider_follow_the_proxy() {
    check_proxy_change("return requestError(error);").await;
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn plugin_group_network_failures_thrown_by_the_worker_follow_the_proxy() {
    check_proxy_change("throw error;").await;
}

async fn check_proxy_change(on_error: &str) {
    let (_root, registry, source) = fixture().await;
    let manifest = source.join("plugin.json");
    let mut config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    config["permissions"] = json!({"network":["proxy-test.invalid"]});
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
      await context.network.fetch("https://proxy-test.invalid/api");
      return { status: "completed" };
    } catch (error) {
      ON_ERROR
    }
  }
}] });
"#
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
    let proxy = |address| ProxySettingsInput {
        mode: ProxyMode::Custom,
        address: format!("http://{address}"),
        auth_enabled: false,
        username: String::new(),
        password: None,
    };
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let new = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    control
        .set_proxy_settings(proxy(closed.local_addr().unwrap()))
        .await
        .unwrap();
    drop(closed);
    let check = async |id: &str| {
        control
            .test_model(&group.id, id)
            .await
            .unwrap_err()
            .to_string()
    };
    let first = check("first").await;
    assert!(first.contains("error sending request"), "{first}");
    assert!(check("again").await.contains("cooling down"));
    control
        .set_proxy_settings(proxy(new.local_addr().unwrap()))
        .await
        .unwrap();
    let accept = async {
        let (mut socket, _) = new.accept().await.unwrap();
        let mut data = Vec::new();
        BufReader::new((&mut socket).take(512))
            .read_until(b'\n', &mut data)
            .await
            .unwrap();
        assert!(data.starts_with(b"CONNECT proxy-test.invalid:443 "));
    };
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
