//! Google discovery, persistence, and model tests through the embedded Deno modules.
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
import { antigravityProvider } from "./google/provider.ts";
import { prepareAccount } from "./google/credentials.ts";
let rotations = 0;
let discoveries = 0;
const concurrent = Promise.withResolvers();
const catalog = {
  "gemini-3.1-pro-high": { maxOutputTokens: 16384 },
  "claude-opus-4-6-thinking": { maxOutputTokens: 8192 },
};
export default defineProviderPlugin({
  providers: [{
    id: "catalog", displayName: "Catalog", providerType: "test", resourceType: "account",
    invoke: (input, output, context) => antigravityProvider.invoke(input, output, {
      ...context, network: {
        fetch: async (url) => {
          if (!url.endsWith(":loadCodeAssist")) throw new Error("unexpected metadata request");
          return { status: 200, headers: {}, body: JSON.stringify({ cloudaicompanionProject: "project" }) };
        },
        stream: async (_url, init) => {
          const { project, model, request } = JSON.parse(init.body);
          if (model === "model") {
            const frames = JSON.parse(input.request.instructions);
            return {
              status: 200, headers: {},
              lines: (async function* () {
                for (const frame of frames) {
                  yield "data: " + JSON.stringify(frame);
                  yield "";
                }
                yield "data: [DONE]";
                yield "";
              })(),
            };
          }
          const limit = request.generationConfig.maxOutputTokens;
          const valid = project === "project" && model === input.model.id &&
            limit === catalog[model]?.maxOutputTokens;
          const text = model + "/" + limit;
          const response = { candidates: [{ content: { parts: [{ text }] } }],
            usageMetadata: { candidatesTokenCount: 7, thoughtsTokenCount: 3, totalTokenCount: 41 } };
          return {
            status: valid ? 200 : 400, headers: {},
            lines: (async function* () {
              if (!valid) { yield "INVALID_ARGUMENT"; return; }
              yield 'data: {"response":{"usageMetadata":{"promptTokenCount":31,"cachedContentTokenCount":11}}}';
              yield "";
              yield "data: " + JSON.stringify({ response });
              yield "";
              yield 'data: {"response":{"candidates":[{"finishReason":"STOP"}],"usageMetadata":{}}}';
            })(),
          };
        },
      },
    }),
    models: { list: (input, context) => antigravityModels.list(input, {
      ...context, network: {
        fetch: async (_url, init) => {
          const data = input.resource.privateData;
          if (data.displayName?.startsWith("auth-")) {
            discoveries++;
            const parallel = data.displayName === "auth-parallel";
            if (parallel && data.accessToken === "old-access") {
              if (discoveries === 2) concurrent.resolve();
              await concurrent.promise;
            }
            if (data.accessToken === "old-access" || data.displayName === "auth-rejected") {
              return { status: 401, headers: {}, body: "private-error-body" };
            }
            if (init.headers.authorization !== "Bearer new-access" || (!parallel && discoveries !== 2) ||
                rotations !== 1 || data.refreshToken !== "new-refresh") throw new Error("wrong rotation");
            return { status: 200, headers: {}, body: JSON.stringify({ models: {
              "gemini-3.8-flash": { displayName: "Gemini 3.8 Flash", maxOutputTokens: 32768 },
            } }) };
          }
          if (init.headers.authorization !== "Bearer prepared-access") throw new Error("unprepared token");
          const mode = input.resource.privateData.mode;
          return { status: mode === "failure" ? 503 : 200, headers: {},
            body: mode === "malformed" ? "invalid JSON" : JSON.stringify({ models:
              mode === "inference" ? catalog : mode === "empty" ? {} : { retained: { maxOutputTokens: 1234 }, added: {} }
            }) };
        },
        stream: () => { throw new Error("unexpected inference"); },
      },
    }) },
  }],
  resources: [{
    type: "account", displayName: "Account", present: () => ({ displayName: "Synthetic" }),
    prepare: async (resource, rejected, context) => {
      if (!resource.privateData.displayName?.startsWith("auth-")) {
        return { privateData: { ...resource.privateData, accessToken: "prepared-access" } };
      }
      return prepareAccount(resource, rejected, { ...context, network: {
        fetch: async () => ({
          status: 200, headers: {}, body: JSON.stringify({
            access_token: ++rotations === 1 ? "new-access" : "unexpected-rotation",
            refresh_token: "new-refresh", expires_in: 3600,
          }),
        }),
      } });
    },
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
                private_data: json!({
                    "accessToken": "old-access", "mode": mode, "displayName": mode,
                    "refreshToken": "old-refresh", "expiresAtMs": 4_000_000_000_000_i64,
                }),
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

async fn google_cycle(
    registry: &PluginRegistry,
    id: &str,
    frames: serde_json::Value,
) -> Result<crate::run::ModelCycleResult, Box<crate::run::ModelCycleFailure>> {
    let cancellation = CancellationToken::new();
    let stream = auth_retry_tests::model_stream_on_provider(
        registry,
        "catalog",
        &frames.to_string(),
        cancellation.clone(),
        Default::default(),
        id,
    )
    .await;
    let (sender, _receiver) = tokio::sync::mpsc::channel(32);
    crate::run::consume_model_cycle(stream, &sender, &cancellation, &Default::default()).await
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_errors_and_refusals_never_dispatch_pending_tools() {
    let (_root, registry) = fixture("inference").await;
    let pending = json!({"response":{"candidates":[{"content":{"parts":[
        {"functionCall":{"name":"Read","args":{"path":"test.txt"}}}
    ]}}]}});
    let refusal = google_cycle(
        &registry,
        "refusal",
        json!([pending,
            {"response":{"candidates":[{"finishReason":"SAFETY"}],"usageMetadata":{"totalTokenCount":9}}}
        ]),
    )
    .await;
    let error = google_cycle(
        &registry,
        "error",
        json!([pending,
            {"error":{"code":400,"status":"INVALID_ARGUMENT","message":"bad tool schema: rate limit retry after 86400s"}}
        ]),
    )
    .await;
    let next = google_cycle(
        &registry,
        "after-validation",
        json!([{"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}]),
    )
    .await;
    stop_workers(&registry).await;
    let refusal = refusal.unwrap_err();
    assert!(
        matches!(refusal.failure, crate::run::RunFailure::ProviderRefusal(_)),
        "{refusal:?}"
    );
    assert!(!refusal.retryable);
    assert_eq!(refusal.usage.unwrap().total_tokens, Some(9));
    let error = error.unwrap_err();
    assert!(
        format!("{:?}", error.failure).contains("bad tool schema"),
        "{error:?}"
    );
    assert!(!error.retryable);
    assert_eq!(next.unwrap().text, "ok");
    let records = registry
        .inner
        .state
        .resources("dev.refresh", "account")
        .await
        .unwrap();
    assert!(records[0].state.is_ready(now_ms()));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_parallel_tool_ids_and_signed_parts_survive_pending_checkpoint() {
    use crate::{
        cursor::checkpoint::messages::{decode_pending, staged_tool_round},
        model::ToolRoundAssistant,
    };
    let (_root, registry) = fixture("inference").await;
    let frames = json!([{"response":{"candidates":[{"content":{"parts":[
        {"text":"先读"},
        {"functionCall":{"id":"native-a","name":"Read","args":{"path":"a"}},"thoughtSignature":"first"},
        {"functionCall":{"id":"native-b","name":"Read","args":{"path":"b"}}}
    ]},"finishReason":"STOP"}]}}]);
    let cycle = google_cycle(&registry, "parallel", frames).await;
    stop_workers(&registry).await;
    let cycle = cycle.unwrap();
    let assistant = ToolRoundAssistant {
        model_call_id: cycle.model_call_id,
        text: cycle.text,
        thinking: cycle.reasoning,
        replay_state: cycle.replay_state,
    };
    let pending = staged_tool_round(
        &assistant,
        &cycle.calls,
        "gemini",
        &["Read".into()],
        &Default::default(),
        42,
    )
    .unwrap();
    let restored = decode_pending(&pending).unwrap();
    assert_eq!(restored.calls.len(), 2);
    assert_eq!(restored.calls[0].call_id, "native-a");
    assert_eq!(restored.calls[1].call_id, "native-b");
    assert_eq!(restored.assistant.text, "先读");
    let replay = restored.assistant.replay_state.unwrap();
    assert_eq!(replay.provider_kind, "antigravity");
    assert_eq!(
        replay.value["parts"],
        json!([
            {"offset":2,"index":0,"id":"native-a","thoughtSignature":"first"},
            {"offset":2,"index":1,"id":"native-b"}
        ])
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_catalog_retries_one_rejected_token_and_preserves_the_rotation_on_failure() {
    for mode in ["auth-rotated", "auth-rejected"] {
        let (_root, registry) = fixture(mode).await;
        let before = stored_models(&registry).await;
        let result = registry.sync_models("dev.refresh", "catalog").await;
        stop_workers(&registry).await;
        let after = stored_models(&registry).await;
        let reopened = PluginStateStore::new(
            PluginDataStore::for_test(registry.inner.root.join("data")).unwrap(),
        );
        let records = reopened.resources("dev.refresh", "account").await.unwrap();
        assert_eq!(
            records[0].private_data["accessToken"], "new-access",
            "{result:?}"
        );
        assert_eq!(records[0].private_data["refreshToken"], "new-refresh");
        if mode == "auth-rotated" {
            assert_eq!(result.unwrap(), 1);
            assert_eq!(after[0]["id"], "gemini-3.8-flash");
            assert_eq!(after[0]["max_output_tokens"], 32768);
        } else {
            let error = result.unwrap_err().to_string();
            assert!(error.contains("401") && !error.contains("private-error-body"));
            assert_eq!(after, before);
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn concurrent_google_syncs_refresh_the_same_rejected_credential_only_once() {
    let (_root, registry) = fixture("auth-parallel").await;
    let results = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(
            registry.sync_models("dev.refresh", "catalog"),
            registry.sync_models("dev.refresh", "catalog"),
        )
    })
    .await;
    stop_workers(&registry).await;
    let (first, second) = results.unwrap();
    assert_eq!(first.unwrap(), 1);
    assert_eq!(second.unwrap(), 1);
    assert_eq!(stored_models(&registry).await[0]["id"], "gemini-3.8-flash");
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

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_model_test_uses_the_discovered_id_limit_and_account_project() {
    use crate::{control::ControlService, provider::ProviderRouter};

    let (_root, registry) = fixture("inference").await;
    let store = registry.inner.store.clone();
    let clients = registry.inner.clients.clone();
    let provider = ProviderRouter::new(
        store.clone(),
        registry.clone(),
        clients.clone(),
        Duration::from_secs(5),
        Duration::from_secs(5),
    );
    let service = ControlService::new(
        store,
        Arc::new(provider),
        registry.inner.runtime.clone(),
        registry.clone(),
        clients,
    )
    .unwrap();
    assert_eq!(
        service
            .plugin_sync_models("dev.refresh", "catalog")
            .await
            .unwrap(),
        2
    );
    for (id, limit) in [
        ("gemini-3.1-pro-high", 16_384),
        ("claude-opus-4-6-thinking", 8192),
    ] {
        let hash = format!("plugin:dev.refresh/catalog/{id}");
        let response = service.test_model(&hash, id).await.unwrap();
        assert_eq!(response.output, format!("{id}/{limit}"));
        assert_eq!(response.output_tokens, 7);
        assert!(!response.tokens_estimated);
        let accounts = registry
            .inner
            .state
            .resources("dev.refresh", "account")
            .await
            .unwrap();
        assert_eq!(accounts[0].private_data["projectId"], "project");
        assert_eq!(accounts[0].private_data["mode"], "inference");
    }
    stop_workers(&registry).await;
    let calls = registry.inner.store.llm_calls(10).await.unwrap();
    assert_eq!(calls.len(), 2);
    for call in calls {
        assert_eq!(call.input_tokens, Some(31));
        assert_eq!(call.cache_read_tokens, Some(11));
        assert_eq!(call.output_tokens, Some(7));
        assert_eq!(call.reasoning_tokens, Some(3));
        assert_eq!(call.total_tokens, Some(41));
    }
}
