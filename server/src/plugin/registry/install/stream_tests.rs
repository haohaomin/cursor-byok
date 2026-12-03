use super::tests::{fixture, install, name};
use super::*;
use crate::plugin::user_install::tests::plugin;
use futures_util::StreamExt;
use serde_json::json;

async fn held_model_stream(registry: &PluginRegistry) -> (ProviderStream, CancellationToken) {
    use crate::model::{ModelRequest, ModelSpec, NewLlmCall, PromptSpec, ProviderType};
    registry
        .inner
        .state
        .replace_models(
            "dev.install",
            "test",
            &[StoredModel::from_definition(&json!({"id":"model","displayName":"model"})).unwrap()],
        )
        .await
        .unwrap();
    let recorder = CallRecorder::start(
        registry.inner.store.clone(),
        NewLlmCall {
            alias: None,
            call_id: "install-stream".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            provider_call_index: 0,
            model_hash: "test".into(),
            provider_type: ProviderType::OpenAiChat,
            provider_url: "plugin://dev.install/test".into(),
            request_type: ProviderType::OpenAiChat,
            request_url: "plugin://dev.install/test".into(),
            model_id: "model".into(),
            display_name: "model".into(),
            reasoning_effort: None,
            fast: false,
            message_count: 0,
            tool_count: 0,
            detailed: false,
        },
    )
    .await
    .unwrap();
    let cancellation = CancellationToken::new();
    let stream = registry.stream_model(
        ModelInvocation {
            require_explicit_completion: false,
            call_state: Default::default(),
            call_id: "install-stream".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            prompt_cache_enabled: true,
            provider_call_index: 0,
            request: ModelRequest {
                prompt: PromptSpec {
                    instructions: "test".into(),
                    tools: vec![],
                },
                model: ModelSpec::new("plugin:dev.install/test/model"),
                history: vec![],
            },
        },
        cancellation.clone(),
        recorder,
    );
    (stream, cancellation)
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn active_model_stream_blocks_replacement_before_and_after_first_content() {
    let (_root, registry, source) = fixture().await;
    let path = source.join("main.ts");
    let code = std::fs::read_to_string(&path).unwrap().replace("async invoke() { return", "async invoke(input, output, context) { output.emit({type:'text-delta',text:'held'}); await new Promise(resolve => context.signal.addEventListener('abort',resolve)); return");
    std::fs::write(path, code).unwrap();
    install(&registry, &source, false).await;
    let (mut stream, cancellation) = held_model_stream(&registry).await;
    assert!(matches!(
        stream.next().await.unwrap().unwrap(),
        ModelEvent::Start { .. }
    ));
    plugin(&source, "dev.install", "Replacement");
    assert!(
        matches!(
            install(&registry, &source, true).await,
            InstallPluginResponse::Busy
        ),
        "a paused stream must retain its loaded code even before invoking the worker"
    );
    assert!(
        matches!(stream.next().await.unwrap().unwrap(), ModelEvent::TextDelta(text) if text == "held")
    );
    assert!(
        matches!(
            install(&registry, &source, true).await,
            InstallPluginResponse::Busy
        ),
        "streaming content must prevent replacing its worker"
    );
    cancellation.cancel();
    drop(stream);
    assert!(matches!(
        install(&registry, &source, true).await,
        InstallPluginResponse::Installed { replaced: true, .. }
    ));
    assert_eq!(name(&registry).await, "Replacement");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn reset_does_not_wait_for_a_paused_model_stream() {
    let (_root, registry, source) = fixture().await;
    install(&registry, &source, false).await;
    let (mut stream, _) = held_model_stream(&registry).await;
    assert!(matches!(
        stream.next().await.unwrap().unwrap(),
        ModelEvent::Start { .. }
    ));
    tokio::time::timeout(Duration::from_secs(3), registry.reset())
        .await
        .unwrap()
        .unwrap();
    assert!(!registry.inner.root.exists());
    // The cancelled stream still holds the previous generation, but new work is free.
    assert!(registry.inner.model_streams.read().try_write().is_ok());
    assert!(matches!(stream.next().await, Some(Err(Error::Cancelled))));
    drop(stream);
}
