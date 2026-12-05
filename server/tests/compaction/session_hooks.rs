//! Session hooks must survive compaction even when the summary omits them.
use super::*;

#[tokio::test]
async fn resume_compaction_keeps_session_hooks_outside_the_summary() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("session-retention", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 1_000));
    provider.push(text_response("first summary batch", 80_000, 20));
    provider.push(text_response(
        "summary deliberately omits hooks",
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
        "session-retention-first",
        request(
            "session-retention",
            &model.model_hash,
            None,
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "inspect the workspace".into(),
                    message_id: "session-first".into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                request_context: Some(pb::RequestContext {
                    hooks_additional_context: Some("SESSION_RETAINED".into()),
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
        "session-retention-resume",
        request(
            "session-retention",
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
    assert!(
        parts.iter().any(|part| matches!(
            part,
            ContentPart::Text { text } if text.contains("SESSION_RETAINED")
        )),
        "compaction discarded the session hook"
    );
    registry.shutdown().await;
}
