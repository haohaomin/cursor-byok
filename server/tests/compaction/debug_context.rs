//! Debug endpoint/path/session must not depend on the model copying them into its summary.
use super::*;

#[tokio::test]
async fn resume_compaction_keeps_debug_config_outside_the_summary() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("debug-retention", Some(100_000)))
        .await
        .unwrap();
    let config = pb::DebugModeConfig {
        log_path: r"D:\工作区\.cursor\debug-retained.log".into(),
        server_endpoint: "http://127.0.0.1:7784/ingest/retained".into(),
        session_id: "retained-session".into(),
    };
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 1_000));
    provider.push(text_response("first summary batch", 80_000, 20));
    provider.push(text_response(
        "summary deliberately omits debugging coordinates",
        30_000,
        20,
    ));
    provider.push(text_response("continued", 20_000, 20));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "debug-retention-first",
        request(
            "debug-retention",
            &model.model_hash,
            None,
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "debug the failure".into(),
                    message_id: "debug-first".into(),
                    mode: pb::AgentMode::Debug as i32,
                    ..Default::default()
                }),
                request_context: Some(pb::RequestContext {
                    debug_mode_config: Some(config.clone()),
                    ..Default::default()
                }),
                ..Default::default()
            }),
        ),
    )
    .await;
    assert!(matches!(first.end_stream, EndStream::Success {}));
    let resumed = run(
        &registry,
        "debug-retention-resume",
        request(
            "debug-retention",
            &model.model_hash,
            first.checkpoints.last().cloned(),
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        ),
    )
    .await;
    assert!(
        matches!(resumed.end_stream, EndStream::Success {}),
        "{:?}",
        resumed.end_stream
    );
    assert_eq!(resumed.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    let contexts = requests
        .last()
        .unwrap()
        .history
        .iter()
        .filter(|message| message.message_id.starts_with("request-context:"))
        .collect::<Vec<_>>();
    assert_eq!(contexts.len(), 1);
    let ProjectedContent::Parts(parts) = &contexts[0].content else {
        panic!("context parts");
    };
    let [ContentPart::Text { text }] = parts.as_slice() else {
        panic!("context text");
    };
    for expected in [
        &config.log_path,
        &config.server_endpoint,
        &config.session_id,
    ] {
        assert!(
            text.contains(expected),
            "compaction discarded Debug config: {expected}"
        );
    }
    registry.shutdown().await;
}
