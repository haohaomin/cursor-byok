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
            auto_compaction_prompt_file: Some("compaction.md".into()),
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
        PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            directory.path().to_owned(),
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
            auto_compaction_prompt_file: Some("compaction.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let mut input = windowed_model("actual-model", Some(200_000));
    input.display_name = "Displayed Model".into();
    input.system_prompt = cursor_server::model::SystemPromptConfig {
        enabled: true,
        text: "MODEL_SUPPLEMENT".into(),
        ..Default::default()
    };
    let model = store.create_model(&input).await.unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("manual history", 1_000, 10));
    provider.push(text_response("MANUAL_SUMMARY", 1_000, 10));
    provider.push(text_response(&"x".repeat(280_000), 1_000, 1_000));
    provider.push(text_response("AUTOMATIC_SUMMARY", 2_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            directory.path().to_owned(),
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
    for request in &requests {
        let instructions = request.model.instructions(&request.prompt.instructions);
        assert_eq!(
            instructions.matches("MODEL_SUPPLEMENT").count(),
            1,
            "both summary modes and the next foreground call compose once"
        );
        assert!(instructions.ends_with("\n\nMODEL_SUPPLEMENT"));
    }
    for output in [&manual, &automatic] {
        let root = output
            .checkpoints
            .last()
            .unwrap()
            .root_prompt_messages_json
            .first()
            .unwrap();
        let message: serde_json::Value = serde_json::from_slice(
            &store
                .get_blob(&cursor_server::store::BlobId::from_bytes(root).unwrap())
                .await
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        let instructions = message["content"][0]["text"].as_str().unwrap();
        assert_eq!(instructions.matches("MODEL_SUPPLEMENT").count(), 1);
        assert!(
            !instructions.contains("Displayed Model summary"),
            "summary instructions must not replace the normal checkpoint prompt"
        );
    }
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        "EDITED {{FAKE_MODEL_NAME}} summary"
    );
}

#[tokio::test]
async fn unreadable_prompt_commits_already_accepted_messages_before_ending() {
    use cursor_server::{
        model::{CanonicalMessage, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId, RunKind},
        run::{self, CommandResult, CommitCause, RunEngine, RunEvent, RunOutcome},
    };
    let (directory, store) = fixtures::temp_store().await;
    let path = directory.path().join("compaction.md");
    std::fs::write(&path, [0xff]).unwrap();
    let model = store
        .create_model(&windowed_model("queued-prompt-error", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let original = "ORIGINAL_HISTORY".repeat(30_000);
    provider.push(text_response(&original, 1_000, 1_000));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    run(
        &registry,
        "queued-prompt-seed",
        user_request(
            "queued-prompt-error",
            "seed",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let conversation_id = ConversationId::new("queued-prompt-error");
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some("compaction.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let mut spec = ModelSpec::new(&model.model_hash);
    spec.context_window_tokens = Some(100_000);
    let prepared = PreparedRun {
        run_id: RunId::new("queued-prompt-failure"),
        cursor_request_id: None,
        base_checkpoint_id: store.ensure_conversation(&conversation_id).await.unwrap(),
        conversation_id: conversation_id.clone(),
        kind: RunKind::Root,
        model: spec,
        prompt: PromptSpec {
            instructions: "continue".into(),
            tools: Vec::new(),
        },
        initial_messages: Vec::new(),
        action: RunAction::Start,
    };
    let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
    let mut queued =
        CanonicalMessage::text("queued", Role::User, Origin::Runtime, "ACCEPTED_MESSAGE");
    queued.runtime_event_id = Some("queued-event".into());
    let insertion = handle.insert_messages("queued-event".into(), vec![queued]);
    tokio::pin!(insertion);
    assert!(
        futures_util::poll!(&mut insertion).is_pending(),
        "command is queued before compaction setup"
    );
    let cancellation = handle.cancellation();
    let engine = tokio::spawn({
        let store = store.clone();
        let provider = provider.clone();
        async move {
            RunEngine::new(
                store,
                Arc::new(provider),
                Some(path.parent().unwrap().to_owned()),
            )
            .run(prepared, port, cancellation)
            .await
        }
    });
    let late_handle = handle.clone();
    let events = tokio::spawn(async move {
        while let Some(event) = session.events.recv().await {
            match event {
                RunEvent::MessagesCommitted(committed) => {
                    if matches!(committed.cause, CommitCause::RuntimeEvent { .. }) {
                        assert_eq!(
                            late_handle.insert_messages("late".into(), Vec::new()).await,
                            CommandResult::RunClosing,
                            "failure finalization must stop admitting more messages"
                        );
                    }
                    committed.barrier.complete(Ok(()));
                }
                RunEvent::Ended(_) => break,
                _ => {}
            }
        }
    });
    let outcome = tokio::time::timeout(Duration::from_secs(10), engine)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(outcome, RunOutcome::Failed(_)));
    assert_eq!(insertion.await, CommandResult::Applied);
    events.await.unwrap();
    assert_eq!(
        provider.requests().len(),
        1,
        "configuration failure must not call the model"
    );
    let messages = store.load_current_messages(&conversation_id).await.unwrap();
    let retained = serde_json::to_string(&messages).unwrap();
    assert!(retained.contains(&original));
    assert_eq!(
        messages
            .iter()
            .filter(|message| message.message_id == "queued")
            .count(),
        1
    );
    assert!(!retained.contains("<conversation_summary>"));
}

#[tokio::test]
async fn switching_prompt_files_keeps_inflight_settings_and_resets_to_builtin() {
    switch_prompt_file(true).await;
}

#[tokio::test]
async fn switching_prompt_before_automatic_compaction_affects_that_summary() {
    switch_prompt_file(false).await;
}

async fn switch_prompt_file(during_summary: bool) {
    let (directory, store) = fixtures::temp_store().await;
    for (file, text) in [
        ("compaction.md", "UNSELECTED"),
        ("one.md", "FIRST_FILE"),
        ("two.md", "SECOND_FILE"),
    ] {
        std::fs::write(directory.path().join(file), text).unwrap();
    }
    let select = |file: &str| {
        store.set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some(file.into()),
            ..Default::default()
        })
    };
    select("one.md").await.unwrap();
    let model = store
        .create_model(&windowed_model("prompt-files", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("answer", 100, 10));
    let overflow = cursor_server::Error::Provider("context_length_exceeded".into());
    let summary = text_response("automatic summary", 100, 10);
    let (ready, at_request) = if during_summary {
        provider.push_error(overflow);
        (provider.push_gated(summary), 3)
    } else {
        let ready = provider.push_gated_results(vec![Err(overflow)]);
        provider.push(summary);
        (ready, 2)
    };
    for answer in ["continued", "manual summary", "builtin summary"] {
        provider.push(text_response(answer, 100, 10));
    }
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            directory.path().to_owned(),
        ),
    );
    let seed = run(
        &registry,
        "files-1",
        user_request("files", "u1", "seed", &model.model_hash, None),
    )
    .await;
    let request = user_request(
        "files",
        "u2",
        "continue",
        &model.model_hash,
        seed.checkpoints.last().cloned(),
    );
    let switch = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while provider.requests().len() < at_request {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        select("two.md").await.unwrap();
        ready.notify_one();
    };
    let (automatic, ()) = tokio::join!(run(&registry, "files-2", request), switch);
    assert_eq!(automatic.summary_completed, 1);
    let manual = run(
        &registry,
        "files-3",
        summary_request(
            "files",
            &model.model_hash,
            automatic.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert_eq!(manual.summary_completed, 1);
    select("").await.unwrap();
    let reset = run(
        &registry,
        "files-4",
        summary_request(
            "files",
            &model.model_hash,
            manual.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert_eq!(reset.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 6);
    let expected_file = if during_summary {
        "FIRST_FILE"
    } else {
        "SECOND_FILE"
    };
    assert!(requests[2]
        .prompt
        .instructions
        .starts_with(&format!("{expected_file}\n\n")));
    assert_eq!(requests[4].prompt.instructions, "SECOND_FILE");
    let expected = PromptCompiler::new(PromptAssets::embedded().unwrap())
        .prompt_spec(
            cursor_server::cursor::prompting::Mode::Compaction,
            &requests[5].model,
            &[],
            false,
        )
        .unwrap();
    assert_eq!(requests[5].prompt.instructions, expected.instructions);
    assert!(requests
        .iter()
        .all(|r| !r.prompt.instructions.contains("UNSELECTED")));
}
