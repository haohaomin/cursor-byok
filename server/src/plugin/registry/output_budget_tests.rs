//! Cached plugin metadata must be available before the engine budgets a run.
use super::*;
use crate::{
    model::{ModelRequest, ModelSpec, PromptSpec},
    network::NetworkClients,
    plugin::{asset::RuntimeAsset, installation},
    provider::{Provider, ProviderRouter},
};
use serde_json::json;

#[tokio::test]
async fn plugin_metadata_limit_is_resolved_before_dispatch_and_preserves_summary_cap() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        root.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let plugins = PluginRegistry::for_test(store.clone(), root.path()).unwrap();
    // No worker or account is needed to read already cached model metadata.
    let runtime = root.path().join("runtime");
    let executable = installation::runtime_executable(&runtime, RuntimeAsset::current().unwrap());
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, "metadata-only fixture; never executed").unwrap();
    std::fs::write(executable.parent().unwrap().join(".ready"), "fixture").unwrap();
    plugins.inner.runtime.initialize(store.clone());
    *plugins.inner.entries.write().await = Some(vec![PluginEntry {
        directory: root.path().into(),
        entry: root.path().join("main.ts"),
        manifest: serde_json::from_value(json!({
            "apiVersion":2, "id":"dev.budget", "name":"Budget fixture",
            "version":"0.1.0", "entry":"main.ts", "icon":"icon.svg"
        }))
        .unwrap(),
        definition: serde_json::from_value(json!({"providers":[{
            "id":"fake", "displayName":"Fixture", "providerType":"openai-chat", "hasModels":true
        }]}))
        .unwrap(),
        icon: String::new(),
    }]);
    plugins
        .inner
        .state
        .replace_models(
            "dev.budget",
            "fake",
            &[StoredModel::from_definition(&json!({
                "id":"model", "displayName":"Budget model", "maxOutputTokens":60_000
            }))
            .unwrap()],
        )
        .await
        .unwrap();
    let router = ProviderRouter::new(
        store.clone(),
        plugins,
        NetworkClients::new(store),
        Duration::from_secs(1),
        Duration::from_secs(1),
    );
    let model = router
        .resolve_model(
            ModelSpec::new("plugin:dev.budget/fake/model"),
            "conversation",
            &Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(model.max_output_tokens, Some(60_000));
    assert!(!model.inherit_model_options);

    for cap in [60_000, 512] {
        let mut request = model.clone();
        request.max_output_tokens = Some(cap);
        let resolved = router
            .resolve_model(request, "conversation", &Default::default())
            .await
            .unwrap();
        let wire = wire::llm_request(&ModelInvocation {
            require_explicit_completion: false,
            call_state: Default::default(),
            call_id: "call".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            prompt_cache_enabled: false,
            provider_call_index: 0,
            request: ModelRequest {
                model: resolved,
                prompt: PromptSpec {
                    instructions: String::new(),
                    tools: Vec::new(),
                },
                history: Vec::new(),
            },
        })
        .unwrap();
        assert_eq!(wire["maxOutputTokens"], cap);
    }
}
