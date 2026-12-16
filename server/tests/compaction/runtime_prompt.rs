//! Both compaction paths must read the same configured preset file at invocation time.
use super::*;
use cursor_server::compaction_presets::CURSOR_PROMPT;

fn custom_prompt(directory: &tempfile::TempDir) -> (std::path::PathBuf, std::path::PathBuf) {
    let root = directory.path().join("prompts");
    std::fs::create_dir_all(&root).unwrap();
    let path = root.join("custom.md");
    (root, path)
}

#[tokio::test]
async fn unusable_runtime_prompt_falls_back_to_cursor_and_reloads_after_correction() {
    let (directory, store) = fixtures::temp_store().await;
    let (root, path) = custom_prompt(&directory);
    std::fs::write(&path, [0xff]).unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            auto_compaction_prompt_file: Some("custom.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("prompt-fallback", Some(200_000)))
        .await
        .unwrap();
    let original = "ORIGINAL_HISTORY".repeat(20_000);
    let provider = fake_provider::FakeProvider::default();
    // Manual compaction seed and fallback summary.
    provider.push(text_response(&original, 1_000, 1_000));
    provider.push(text_response("FALLBACK_MANUAL_SUMMARY", 1_000, 20));
    // Automatic compaction seed, fallback summary, and continued turn.
    provider.push(text_response(&original, 1_000, 1_000));
    provider.push(text_response("FALLBACK_AUTO_SUMMARY", 1_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    // Manual compaction after the file is corrected.
    provider.push(text_response(&original, 1_000, 1_000));
    provider.push(text_response("RECOVERED_SUMMARY", 1_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            root.clone(),
        ),
    );
    let manual_seed = run(
        &registry,
        "prompt-fallback-manual-seed",
        user_request(
            "prompt-fallback-manual",
            "user-1",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let manual = run(
        &registry,
        "prompt-fallback-manual-summary",
        summary_request(
            "prompt-fallback-manual",
            &model.model_hash,
            manual_seed.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert!(
        matches!(manual.end_stream, EndStream::Success {}),
        "{:?}",
        manual.end_stream
    );
    assert_eq!(manual.summary, "FALLBACK_MANUAL_SUMMARY");
    assert_eq!(provider.requests()[1].prompt.instructions, CURSOR_PROMPT);
    assert!(provider.requests()[1].prompt.tools.is_empty());

    let auto_seed = run(
        &registry,
        "prompt-fallback-auto-seed",
        user_request(
            "prompt-fallback-auto",
            "user-2",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let automatic = run(
        &registry,
        "prompt-fallback-auto-continue",
        user_request(
            "prompt-fallback-auto",
            "user-3",
            "continue",
            &model.model_hash,
            auto_seed.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(automatic.end_stream, EndStream::Success {}),
        "{:?}",
        automatic.end_stream
    );
    assert_eq!(automatic.summary_started, 1);
    assert_eq!(automatic.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    let cursor_prompt = CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "prompt-fallback");
    assert!(
        requests[3].prompt.instructions.starts_with(&cursor_prompt),
        "automatic fallback prompt: {}",
        requests[3].prompt.instructions
    );
    assert!(requests[3]
        .prompt
        .instructions
        .contains("Summary length budget:"));
    assert!(!requests[3]
        .prompt
        .instructions
        .contains("FALLBACK_AUTO_SUMMARY"));
    assert!(requests[3].prompt.tools.is_empty());
    assert!(serde_json::to_string(&requests[4].history)
        .unwrap()
        .contains("FALLBACK_AUTO_SUMMARY"));
    let stored = serde_json::to_string(
        &store
            .load_current_messages(&ConversationId::new("prompt-fallback-auto"))
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(stored.contains("FALLBACK_AUTO_SUMMARY"));
    assert!(!stored.contains(&original));

    std::fs::write(&path, "RECOVERED {{FAKE_MODEL_NAME}} instructions").unwrap();
    let recovered_seed = run(
        &registry,
        "prompt-fallback-recovered-seed",
        user_request(
            "prompt-fallback-recovered",
            "user-4",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let recovered = run(
        &registry,
        "prompt-fallback-recovered-summary",
        summary_request(
            "prompt-fallback-recovered",
            &model.model_hash,
            recovered_seed.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert!(
        matches!(recovered.end_stream, EndStream::Success {}),
        "{:?}",
        recovered.end_stream
    );
    assert_eq!(recovered.summary, "RECOVERED_SUMMARY");
    let requests = provider.requests();
    assert_eq!(requests.len(), 7);
    assert_eq!(
        requests[6].prompt.instructions,
        "RECOVERED prompt-fallback instructions"
    );
}

#[tokio::test]
async fn manual_and_automatic_compaction_reload_the_same_prompt_source() {
    let (directory, store) = fixtures::temp_store().await;
    let (root, path) = custom_prompt(&directory);
    std::fs::write(&path, "FIRST {{FAKE_MODEL_NAME}} summary").unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            auto_compaction_prompt_file: Some("custom.md".into()),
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
            root.clone(),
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
async fn selected_prompt_file_applies_to_manual_and_automatic_compaction_after_switch() {
    let (directory, store) = fixtures::temp_store().await;
    let root = directory.path().join("prompts");
    std::fs::create_dir_all(&root).unwrap();
    let opencode_path = root.join("opencode.md");
    std::fs::write(&opencode_path, "OPENCODE_PRESET {{FAKE_MODEL_NAME}}").unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            auto_compaction_prompt_file: Some("opencode.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("preset-model", Some(200_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("manual history", 1_000, 10));
    provider.push(text_response("MANUAL_SUMMARY", 1_000, 10));
    provider.push(text_response(&"x".repeat(280_000), 1_000, 1_000));
    provider.push(text_response("CURSOR_SUMMARY", 2_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            root.clone(),
        ),
    );
    let first = run(
        &registry,
        "preset-manual-first",
        user_request("preset-manual", "user-1", "start", &model.model_hash, None),
    )
    .await;
    let manual = run(
        &registry,
        "preset-manual-summary",
        summary_request(
            "preset-manual",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert_eq!(manual.summary, "MANUAL_SUMMARY");
    assert_eq!(
        provider.requests()[1].prompt.instructions,
        "OPENCODE_PRESET preset-model"
    );

    let first = run(
        &registry,
        "preset-auto-first",
        user_request("preset-auto", "user-2", "start", &model.model_hash, None),
    )
    .await;
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some(String::new()),
            ..Default::default()
        })
        .await
        .unwrap();
    let automatic = run(
        &registry,
        "preset-auto-summary",
        user_request(
            "preset-auto",
            "user-3",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(automatic.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    let cursor_prompt = CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "preset-model");
    assert!(
        requests[3].prompt.instructions.starts_with(&cursor_prompt),
        "automatic prompt should use the built-in Cursor prompt: {}",
        requests[3].prompt.instructions
    );
    assert!(!requests[3].prompt.instructions.contains("OPENCODE_PRESET"));
    assert!(requests[3].prompt.tools.is_empty());
}

#[tokio::test]
async fn unusable_prompt_falls_back_and_commits_queued_messages() {
    use cursor_server::{
        model::{CanonicalMessage, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId, RunKind},
        run::{self, CommandResult, RunEngine, RunEvent, RunOutcome},
    };
    let (directory, store) = fixtures::temp_store().await;
    let (root, path) = custom_prompt(&directory);
    std::fs::write(&path, [0xff]).unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some("custom.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("queued-prompt-fallback", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let original = "ORIGINAL_HISTORY".repeat(30_000);
    provider.push(text_response(&original, 1_000, 1_000));
    // The oversized history is summarized in two bounded batches before the
    // queued turn continues.
    provider.push(text_response("FALLBACK_SUMMARY_BATCH_1", 1_000, 20));
    provider.push(text_response("FALLBACK_SUMMARY_BATCH_2", 1_000, 20));
    provider.push(text_response("CONTINUED", 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    run(
        &registry,
        "queued-prompt-seed",
        user_request(
            "queued-prompt-fallback",
            "seed",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let conversation_id = ConversationId::new("queued-prompt-fallback");
    let mut spec = ModelSpec::new(&model.model_hash);
    spec.context_window_tokens = Some(100_000);
    let prepared = PreparedRun {
        run_id: RunId::new("queued-prompt-fallback-run"),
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
            RunEngine::new(store, Arc::new(provider), Some(root))
                .run(prepared, port, cancellation)
                .await
        }
    });
    let events = tokio::spawn(async move {
        while let Some(event) = session.events.recv().await {
            match event {
                RunEvent::MessagesCommitted(committed) => committed.barrier.complete(Ok(())),
                RunEvent::Ended(_) => break,
                _ => {}
            }
        }
    });
    let outcome = tokio::time::timeout(Duration::from_secs(10), engine)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(outcome, RunOutcome::Completed);
    assert_eq!(insertion.await, CommandResult::Applied);
    events.await.unwrap();
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    for request in &requests[1..3] {
        assert!(request.prompt.tools.is_empty());
        assert!(request.prompt.instructions.starts_with(CURSOR_PROMPT));
    }
    assert_eq!(requests[3].prompt.instructions, "continue");
    let messages = store.load_current_messages(&conversation_id).await.unwrap();
    let retained = serde_json::to_string(&messages).unwrap();
    assert!(retained.contains("FALLBACK_SUMMARY_BATCH_2"));
    assert!(!retained.contains("FALLBACK_SUMMARY_BATCH_1"));
    assert!(retained.contains("ACCEPTED_MESSAGE"));
    assert_eq!(
        messages
            .iter()
            .filter(|message| message.message_id == "queued")
            .count(),
        1
    );
    assert!(!retained.contains(&original));
}

#[tokio::test]
async fn automatic_compaction_uses_file_selected_after_run_started() {
    let (directory, store) = fixtures::temp_store().await;
    let root = directory.path().join("prompts");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("new.md"), "USE_NEW_FILE").unwrap();
    std::fs::write(root.join("old.md"), "USE_OLD_FILE").unwrap();
    let select = |file: &str| cursor_server::store::CompactionSettingsUpdate {
        auto_compaction_prompt_file: Some(file.into()),
        ..Default::default()
    };
    store
        .set_compaction_settings(select("old.md"))
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("switch", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("earlier work", 1000, 1000));
    let release = provider.push_gated_results(vec![Err(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ))]);
    provider.push(text_response("summary", 1000, 10));
    provider.push(text_response("done", 1000, 10));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::with_compaction_prompts_dir(PromptAssets::embedded().unwrap(), root),
    );
    let first = run(
        &registry,
        "first",
        user_request("conv", "u1", "hello", &model.model_hash, None),
    )
    .await;
    let next = user_request(
        "conv",
        "u2",
        "more",
        &model.model_hash,
        first.checkpoints.last().cloned(),
    );
    let change = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while provider.requests().len() < 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        store
            .set_compaction_settings(select("new.md"))
            .await
            .unwrap();
        release.notify_one();
    };
    let (second, ()) = tokio::join!(run(&registry, "second", next), change);
    assert_eq!(second.summary_completed, 1);
    let calls = provider.requests();
    assert!(
        calls[2].prompt.instructions.starts_with("USE_NEW_FILE"),
        "observed {:?}",
        calls[2].prompt.instructions.lines().next()
    );
}
