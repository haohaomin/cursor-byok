//! Cached plugin metadata must be available before the engine budgets a run.
use super::*;
use crate::{
    model::{ModelRequest, ModelSpec, PromptSpec},
    network::NetworkClients,
    plugin::{asset::RuntimeAsset, installation},
    provider::{Provider, ProviderRouter},
};
use serde_json::json;

async fn metadata_fixture() -> (tempfile::TempDir, Store, PluginRegistry) {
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
    (root, store, plugins)
}

#[tokio::test]
async fn plugin_metadata_limit_is_resolved_before_dispatch_and_preserves_summary_cap() {
    let (_root, store, plugins) = metadata_fixture().await;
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

#[tokio::test]
async fn title_uses_published_api_model_without_waiting_for_plugin_discovery() {
    use crate::{
        cursor::{
            prompting::{PromptAssets, PromptCompiler},
            protocol::proto::agent::v1 as pb,
            transport::TransportRegistry,
        },
        model::{ModelChannelSelection, ModelConfigInput},
        provider::FinishReason,
    };
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use prost::Message;
    use tower::ServiceExt;

    struct Title(tokio::sync::mpsc::UnboundedSender<String>);
    impl Provider for Title {
        fn stream(&self, invocation: ModelInvocation, _: CancellationToken) -> ProviderStream {
            self.0.send(invocation.request.model.model_id).unwrap();
            Box::pin(futures_util::stream::iter([
                Ok(ModelEvent::TextDelta("Example".into())),
                Ok(ModelEvent::Done(FinishReason::Stop)),
            ]))
        }
    }
    let (root, store, plugins) = metadata_fixture().await;
    let (tx, mut calls) = tokio::sync::mpsc::unbounded_channel();
    let registry = TransportRegistry::with_plugins(
        store.clone(),
        Arc::new(Title(tx)),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        Default::default(),
        plugins.clone(),
        root.path().join("rules"),
    );
    let app =
        crate::api::cursor::router(registry.clone(), NetworkClients::new(store.clone())).unwrap();
    let title = || {
        app.clone().oneshot(
            Request::post("/aiserver.v1.AiService/NameAgent")
                .header(
                    header::AUTHORIZATION,
                    crate::local_app::local_cursor_authorization(),
                )
                .header("connect-timeout-ms", "500")
                .body(Body::from(
                    pb::NameAgentRequest {
                        user_message: "test".into(),
                    }
                    .encode_to_vec(),
                ))
                .unwrap(),
        )
    };
    let model: ModelConfigInput = serde_json::from_value(json!({
        "display_name":"Title", "type":"openai", "base_url":"http://127.0.0.1:1",
        "api_key":"test", "tooltip_data":"Title", "model_id":"api-title"
    }))
    .unwrap();
    let configured = store.create_model(&model).await.unwrap();
    let loading = plugins.inner.entries.write().await;
    let response = tokio::time::timeout(Duration::from_secs(2), title())
        .await
        .expect("API title waited for an unrelated plugin")
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(calls.try_recv().unwrap(), configured.model_hash);
    drop(loading);
    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    assert_eq!(title().await.unwrap().status(), StatusCode::OK);
    assert_eq!(calls.try_recv().unwrap(), "plugin:dev.budget/fake/model");
    registry.shutdown().await;
}
