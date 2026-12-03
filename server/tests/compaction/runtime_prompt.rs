//! Both compaction paths must read the same configured file at invocation time.
use super::*;

#[tokio::test]
async fn unreadable_runtime_prompt_preserves_history_and_recovers_after_correction() {
    let (directory, store) = fixtures::temp_store().await;
    let path = directory.path().join("compaction.md");
    std::fs::write(&path, "initial custom summary").unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            ..Default::default()
        })
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("prompt-errors", Some(200_000)))
        .await
        .unwrap();
    let original = "ORIGINAL_HISTORY".repeat(20_000);
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&original, 1_000, 1_000));
    provider.push(text_response("RECOVERED_SUMMARY", 2_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompt_path(
            PromptAssets::embedded().unwrap(),
            path.clone(),
        ),
    );
    let first = run(
        &registry,
        "prompt-errors-first",
        user_request("prompt-errors", "user-1", "start", &model.model_hash, None),
    )
    .await;
    std::fs::write(&path, [0xff]).unwrap();
    let failed_manual = run(
        &registry,
        "prompt-errors-manual",
        summary_request(
            "prompt-errors",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert!(
        matches!(failed_manual.end_stream, EndStream::Failure { error } if error.message.contains(&path.display().to_string()))
    );
    let failed_auto = run(
        &registry,
        "prompt-errors-auto",
        user_request(
            "prompt-errors",
            "user-2",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(failed_auto.end_stream, EndStream::Failure { error } if error.message.contains(&path.display().to_string()))
    );
    assert_eq!(failed_auto.summary_completed, 0);
    assert_eq!(
        provider.requests().len(),
        1,
        "invalid file must not silently send the default prompt"
    );
    assert!(serde_json::to_string(
        &store
            .load_current_messages(&ConversationId::new("prompt-errors"))
            .await
            .unwrap()
    )
    .unwrap()
    .contains(&original));
    std::fs::write(&path, "RECOVERED {{FAKE_MODEL_NAME}} instructions").unwrap();
    let recovered = run(
        &registry,
        "prompt-errors-recover",
        request(
            "prompt-errors",
            &model.model_hash,
            None,
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        ),
    )
    .await;
    assert!(matches!(recovered.end_stream, EndStream::Success {}));
    assert_eq!(recovered.summary_completed, 1);
    assert_eq!(provider.requests().len(), 3);
    assert!(provider.requests()[1]
        .prompt
        .instructions
        .starts_with("RECOVERED prompt-errors instructions\n\n"));
}

#[tokio::test]
async fn manual_and_automatic_compaction_reload_the_same_prompt_source() {
    let (directory, store) = fixtures::temp_store().await;
    let path = directory.path().join("compaction.md");
    std::fs::write(&path, "FIRST {{FAKE_MODEL_NAME}} summary").unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            ..Default::default()
        })
        .await
        .unwrap();
    let mut input = windowed_model("actual-model", Some(200_000));
    input.display_name = "Displayed Model".into();
    let model = store.create_model(&input).await.unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("manual history", 1_000, 10));
    provider.push(text_response("MANUAL_SUMMARY", 1_000, 10));
    provider.push(text_response(&"x".repeat(280_000), 1_000, 1_000));
    provider.push(text_response("AUTOMATIC_SUMMARY", 2_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompt_path(
            PromptAssets::embedded().unwrap(),
            path.clone(),
        ),
    );
    let first = run(
        &registry,
        "prompt-manual-first",
        user_request("prompt-manual", "user-1", "start", &model.model_hash, None),
    )
    .await;
    let manual = run(
        &registry,
        "prompt-manual-summary",
        summary_request(
            "prompt-manual",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert_eq!(manual.summary, "MANUAL_SUMMARY");
    assert_eq!(
        provider.requests()[1].prompt.instructions,
        "FIRST Displayed Model summary"
    );

    let first = run(
        &registry,
        "prompt-auto-first",
        user_request("prompt-auto", "user-2", "start", &model.model_hash, None),
    )
    .await;
    std::fs::write(&path, "EDITED {{FAKE_MODEL_NAME}} summary").unwrap();
    let automatic = run(
        &registry,
        "prompt-auto-summary",
        user_request(
            "prompt-auto",
            "user-3",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(automatic.summary_started, 1);
    assert_eq!(automatic.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    assert!(
        requests[3]
            .prompt
            .instructions
            .starts_with("EDITED Displayed Model summary\n\n"),
        "automatic prompt: {}",
        requests[3].prompt.instructions
    );
    assert!(!requests[3]
        .prompt
        .instructions
        .contains("{{FAKE_MODEL_NAME}}"));
    assert!(requests[3].prompt.tools.is_empty());
    assert!(serde_json::to_string(&requests[4].history)
        .unwrap()
        .contains("AUTOMATIC_SUMMARY"));
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        "EDITED {{FAKE_MODEL_NAME}} summary"
    );
}
