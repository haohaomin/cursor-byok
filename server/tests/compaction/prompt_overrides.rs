//! The editor's summary document reaches manual compaction without becoming the root.
use super::*;
use cursor_server::cursor::prompting::CursorPromptSettings;

#[tokio::test]
async fn manual_compaction_uses_the_editor_document_and_preserves_normal_root() {
    let (_dir, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("summary-model", Some(200_000)))
        .await
        .unwrap();
    let settings:CursorPromptSettings=serde_json::from_value(serde_json::json!({"enabled":true,"common_prefix":"COMMON","modes":{"agent":"AGENT","compaction":"CUSTOM {{FAKE_MODEL_NAME}} SUMMARY"}})).unwrap();
    store.set_cursor_prompt_settings(settings).await.unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("history", 100, 10));
    provider.push(text_response("SUMMARY", 100, 10));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "override-seed",
        user_request("override", "user-1", "start", &model.model_hash, None),
    )
    .await;
    let summary = run(
        &registry,
        "override-summary",
        summary_request(
            "override",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert!(matches!(summary.end_stream, EndStream::Success {}));
    assert_eq!(
        provider.requests()[1].prompt.instructions,
        "CUSTOM summary-model SUMMARY"
    );
    assert_eq!(
        provider.requests()[0].prompt.instructions,
        "COMMON\n\nAGENT"
    );
    let root = summary
        .checkpoints
        .last()
        .unwrap()
        .root_prompt_messages_json
        .first()
        .unwrap();
    let value: serde_json::Value = serde_json::from_slice(
        &store
            .get_blob(&cursor_server::store::BlobId::from_bytes(root).unwrap())
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(value["content"][0]["text"], "COMMON\n\nAGENT");
    registry.shutdown().await;
}
