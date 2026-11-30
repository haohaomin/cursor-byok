//! The real Google discovery module must not replace stored models on failure.
use super::{auth_retry_tests::stop_workers, *};
use serde_json::json;

async fn fixture(mode: &str) -> (tempfile::TempDir, PluginRegistry) {
    let (root, registry, entry, executable, record) = auth_retry_tests::fixture().await;
    // Reuse the isolated runtime and copied Google modules, with synthetic HTTP only.
    std::fs::write(
        &entry.entry,
        r#"
import { defineProviderPlugin } from "cursor-byok:plugin";
import { antigravityModels } from "./google/models.ts";
export default defineProviderPlugin({
  providers: [{
    id: "catalog", displayName: "Catalog", providerType: "test", resourceType: "account",
    invoke: async () => ({ status: "completed" }),
    models: { list: (input, context) => antigravityModels.list(input, {
      ...context, network: {
        fetch: async (_url, init) => {
          if (init.headers.authorization !== "Bearer prepared-access") throw new Error("unprepared token");
          const mode = input.resource.privateData.mode;
          return { status: mode === "failure" ? 503 : 200, headers: {},
            body: mode === "malformed" ? "invalid JSON" : JSON.stringify({ models:
              mode === "empty" ? {} : { retained: { maxOutputTokens: 1234 }, added: {} }
            }) };
        },
        stream: () => { throw new Error("unexpected inference"); },
      },
    }) },
  }],
  resources: [{
    type: "account", displayName: "Account", present: () => ({ displayName: "Synthetic" }),
    prepare: async (resource) => ({ privateData: { ...resource.privateData, accessToken: "prepared-access" } }),
  }],
});
"#,
    )
    .unwrap();
    let entry = registry
        .inner
        .catalog
        .entries(&executable)
        .await
        .pop()
        .unwrap();
    *registry.inner.entries.write().await = Some(vec![entry]);
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "account",
            vec![ResourceDraft {
                key: record.key,
                private_data: json!({ "accessToken": "old-access", "mode": mode }),
                state: None,
            }],
        )
        .await
        .unwrap();
    let mut models = ["retained", "removed"]
        .map(|id| StoredModel::from_definition(&json!({"id":id,"displayName":id})).unwrap());
    models[0].enabled = false;
    registry
        .inner
        .state
        .replace_models("dev.refresh", "catalog", &models)
        .await
        .unwrap();
    (root, registry)
}

async fn stored_models(registry: &PluginRegistry) -> serde_json::Value {
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(registry.inner.root.join("data")).unwrap());
    serde_json::to_value(reopened.models("dev.refresh", "catalog").await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_failed_empty_or_malformed_discovery_preserves_persisted_catalog() {
    for mode in ["failure", "empty", "malformed"] {
        let (_root, registry) = fixture(mode).await;
        let before = stored_models(&registry).await;
        let result = registry.sync_models("dev.refresh", "catalog").await;
        let after = stored_models(&registry).await;
        stop_workers(&registry).await;
        assert!(result.is_err(), "{mode} must report a sync error");
        assert_eq!(after, before, "{mode} replaced the saved catalog");
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_successful_discovery_replaces_catalog_and_preserves_disabled_models() {
    let (_root, registry) = fixture("success").await;
    let result = registry.sync_models("dev.refresh", "catalog").await;
    let models = stored_models(&registry).await;
    stop_workers(&registry).await;
    assert_eq!(result.unwrap(), 2);
    let models = models.as_array().unwrap();
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["id"], "retained");
    assert_eq!(models[0]["enabled"], false);
    assert_eq!(models[0]["max_output_tokens"], 1234);
    assert_eq!(models[1]["id"], "added");
    assert_eq!(models[1]["enabled"], true);
}
