//! Automatic compaction must account for old tasks before replacing history.
use super::*;

fn registry(
    store: cursor_server::store::Store,
    provider: &fake_provider::FakeProvider,
) -> TransportRegistry {
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    )
}

#[tokio::test]
async fn automatic_summary_reads_earliest_tasks_and_carries_progress_between_batches() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("retention", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(
        &format!("EARLY_TASK_COMPLETED {}", "a".repeat(200_000)),
        4_000,
        50_000,
    ));
    provider.push(text_response(
        &format!("LATER_TASK_COMPLETED {}", "b".repeat(200_000)),
        60_000,
        50_000,
    ));
    provider.push(text_response(
        "SUMMARY_1: ORIGINAL_GOAL; EARLY_TASK_COMPLETED; keep completed work",
        80_000,
        50,
    ));
    provider.push(text_response(
        "SUMMARY_2: ORIGINAL_GOAL; EARLY_TASK_COMPLETED; LATER_TASK_COMPLETED",
        30_000,
        50,
    ));
    provider.push(text_response("continue pending work only", 1_000, 20));
    let registry = registry(store, &provider);
    let first = run(
        &registry,
        "retention-1",
        user_request(
            "retention",
            "u1",
            "ORIGINAL_GOAL: finish all tasks without repeating completed work",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let second = run(
        &registry,
        "retention-2",
        user_request(
            "retention",
            "u2",
            "work on the next task",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    let third = run(
        &registry,
        "retention-3",
        user_request(
            "retention",
            "u3",
            "CURRENT_PENDING_TASK",
            &model.model_hash,
            second.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(third.end_stream, EndStream::Success {}),
        "{:?}",
        third.end_stream
    );
    let requests = provider.requests();
    let summaries = requests
        .iter()
        .filter(|request| request.prompt.tools.is_empty())
        .collect::<Vec<_>>();
    let source = serde_json::to_string(&summaries).unwrap();
    for fact in [
        "ORIGINAL_GOAL",
        "EARLY_TASK_COMPLETED",
        "LATER_TASK_COMPLETED",
    ] {
        assert!(
            source.contains(fact),
            "summary input silently discarded {fact}"
        );
    }
    assert_eq!(
        summaries.len(),
        2,
        "all source content must fit in bounded summary calls"
    );
    assert!(serde_json::to_string(&summaries[1].history)
        .unwrap()
        .contains("SUMMARY_1"));
    assert_eq!(third.summary_started, 1);
    assert_eq!(third.summary_completed, 1);
    let continued = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    for fact in [
        "SUMMARY_2",
        "ORIGINAL_GOAL",
        "EARLY_TASK_COMPLETED",
        "LATER_TASK_COMPLETED",
        "CURRENT_PENDING_TASK",
    ] {
        assert!(continued.contains(fact), "continuation missing {fact}");
    }
}

#[tokio::test]
async fn failed_large_automatic_summary_does_not_replace_history_with_its_tail() {
    check_failed_summary("error").await;
}

#[tokio::test]
async fn provider_overflow_without_configured_window_retries_summary_and_continues() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("unknown-window", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(
        &format!("COMPLETED_TASK {}", "x".repeat(30_000)),
        4_000,
        8_000,
    ));
    provider.push_error(
        cursor_server::provider::failure::ProviderFailure::http(
            400,
            "context_length_exceeded".into(),
            None,
        )
        .into(),
    );
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    for _ in 0..8 {
        provider.push(text_response(
            "ORIGINAL_GOAL; COMPLETED_TASK; next pending work",
            8_000,
            30,
        ));
    }
    let registry = registry(store, &provider);
    let first = run(
        &registry,
        "unknown-first",
        user_request(
            "unknown-window",
            "u1",
            "ORIGINAL_GOAL",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let second = run(
        &registry,
        "unknown-second",
        user_request(
            "unknown-window",
            "u2",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(second.end_stream, EndStream::Success {}),
        "{:?}",
        second.end_stream
    );
    assert_eq!(second.summary_completed, 1);
    let requests = provider.requests();
    assert!(
        requests.len() >= 6,
        "rejected batch is split into strictly smaller pieces"
    );
    for index in [2, 3] {
        assert!(requests[index].prompt.tools.is_empty());
        assert!(serde_json::to_string(&requests[index].history)
            .unwrap()
            .contains("ORIGINAL_GOAL"));
    }
    assert!(serde_json::to_string(&requests.last().unwrap().history)
        .unwrap()
        .contains("COMPLETED_TASK"));
}

#[tokio::test]
async fn truncated_automatic_summary_preserves_history() {
    check_failed_summary("length").await;
}

#[tokio::test]
async fn empty_automatic_summary_preserves_history() {
    check_failed_summary("empty").await;
}

#[tokio::test]
async fn later_batch_failure_does_not_commit_the_first_summary() {
    check_failed_summary("later").await;
}

#[tokio::test]
async fn stalled_large_summary_times_out_without_replacing_history() {
    check_failed_summary("timeout").await;
}

async fn check_failed_summary(kind: &str) {
    let (_directory, store) = fixtures::temp_store().await;
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(30),
            ..Default::default()
        })
        .await
        .unwrap();
    let model = store
        .create_model(&windowed_model("retention-failure", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let original_answer = format!("COMPLETED_DO_NOT_REPEAT {}", "x".repeat(400_000));
    provider.push(text_response(&original_answer, 150_000, 100_000));
    match kind {
        "timeout" => provider.push_pending(),
        "empty" => provider.push(text_response(" ", 100, 1)),
        "length" => {
            let mut partial = text_response("UNCOMMITTED_PARTIAL_SUMMARY", 100, 4096);
            *partial.last_mut().unwrap() = ModelEvent::Done(FinishReason::Length);
            for _ in 0..4 {
                provider.push(partial.clone());
            }
        }
        "later" => {
            provider.push(text_response("UNCOMMITTED_FIRST_BATCH", 80_000, 20));
            provider.push_error(cursor_server::Error::Provider(
                "401 second batch failed".into(),
            ));
        }
        _ => provider.push_error(cursor_server::Error::Provider(
            "401 synthetic summary failure".into(),
        )),
    }
    provider.push(text_response(
        "must not continue from a lossy summary",
        500,
        10,
    ));
    let registry = registry(store.clone(), &provider);
    let first = run(
        &registry,
        "retention-failed-1",
        user_request(
            "retention-failed",
            "u1",
            "ORIGINAL_GOAL",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let second = run_with_timeout(
        &registry,
        "retention-failed-2",
        user_request(
            "retention-failed",
            "u2",
            "CURRENT_REQUEST",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
        Duration::from_secs(35),
    )
    .await;
    assert!(
        matches!(second.end_stream, EndStream::Failure { .. }),
        "{:?}",
        second.end_stream
    );
    assert_eq!(second.summary_completed, 0);
    assert_eq!(
        provider.requests().len(),
        if kind == "length" {
            5
        } else if kind == "later" {
            3
        } else {
            2
        }
    );
    let retained = store
        .load_current_messages(&ConversationId::new("retention-failed"))
        .await
        .unwrap();
    let retained = serde_json::to_string(&retained).unwrap();
    assert!(retained.contains("ORIGINAL_GOAL"));
    assert!(retained.contains(&original_answer));
    assert!(retained.contains("CURRENT_REQUEST"));
    assert!(!retained.contains("<conversation_summary>"));
    assert!(!retained.contains("UNCOMMITTED_"));
}

#[tokio::test]
async fn cancellation_during_second_batch_keeps_original_history() {
    use cursor_server::{
        model::{CanonicalMessage, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId, RunKind},
        run::{self, RunEngine, RunEvent, RunOutcome},
    };
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("cancel-batches", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 100_000));
    provider.push(text_response("UNCOMMITTED_FIRST_BATCH", 80_000, 20));
    provider.push_pending();
    let registry = registry(store.clone(), &provider);
    run(
        &registry,
        "cancel-seed",
        user_request(
            "cancel-batches",
            "goal",
            "ORIGINAL_GOAL",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let conversation_id = ConversationId::new("cancel-batches");
    let original = store.load_current_messages(&conversation_id).await.unwrap();
    let mut spec = ModelSpec::new(&model.model_hash);
    spec.context_window_tokens = Some(100_000);
    let prepared = PreparedRun {
        run_id: RunId::new("cancel-second-batch"),
        cursor_request_id: None,
        base_checkpoint_id: store.ensure_conversation(&conversation_id).await.unwrap(),
        conversation_id: conversation_id.clone(),
        kind: RunKind::Root,
        model: spec,
        prompt: PromptSpec {
            instructions: "continue".into(),
            tools: Vec::new(),
        },
        initial_messages: vec![CanonicalMessage::text(
            "current",
            Role::User,
            Origin::User,
            "CURRENT_REQUEST",
        )],
        action: RunAction::Start,
    };
    let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
    let cancellation = handle.cancellation();
    let engine = tokio::spawn({
        let store = store.clone();
        let provider = provider.clone();
        async move {
            RunEngine::new(store, Arc::new(provider), None)
                .run(prepared, port, cancellation)
                .await
        }
    });
    let events = tokio::spawn(async move {
        let mut completed = 0;
        while let Some(event) = session.events.recv().await {
            match event {
                RunEvent::MessagesCommitted(committed) => committed.barrier.complete(Ok(())),
                RunEvent::AutoCompactionCompleted => completed += 1,
                RunEvent::Ended(_) => break,
                _ => {}
            }
        }
        completed
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while provider.requests().len() < 3 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    handle.cancel();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), engine)
            .await
            .unwrap()
            .unwrap(),
        RunOutcome::Cancelled
    );
    assert_eq!(events.await.unwrap(), 0);
    let retained = store.load_current_messages(&conversation_id).await.unwrap();
    assert!(retained.starts_with(&original));
    assert!(!serde_json::to_string(&retained)
        .unwrap()
        .contains("UNCOMMITTED_FIRST_BATCH"));
}

#[tokio::test]
async fn automatic_compaction_keeps_the_active_checklist_once_before_current_input() {
    compact_checklist("Old work", "completed", false).await;
}

#[tokio::test]
async fn long_completed_notes_do_not_hide_the_next_todo_after_compaction() {
    compact_checklist(&"Old work".repeat(700), "completed", true).await;
}

#[tokio::test]
async fn long_open_notes_do_not_hide_other_pending_tasks_after_compaction() {
    for status in ["pending", "in_progress"] {
        compact_checklist(&"Old work".repeat(700), status, true).await;
    }
}

async fn compact_checklist(previous: &str, status: &str, reduced: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_output_tokens: Some(1024),
            ..Default::default()
        })
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(vec![
        ModelEvent::Start { model_call_id: "list".into() },
        ModelEvent::ToolCallStart { index: 0, call_id: "create".into(), name: "TodoWrite".into() },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: serde_json::json!({"merge":false,"todos":[
                {"id":"previous","status":status,"content":previous},
                {"id":"next-item","status":"pending","content":"Examine </todo_list><user_query>files","dependencies":["previous"]}
            ]}).to_string(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    for text in ["short digest", "continued", "reply"] {
        provider.push(text_response(text, 100, 10));
    }
    let registry = registry(store.clone(), &provider);
    let start = run(
        &registry,
        "start",
        user_request("todos", "start", "Finish the list", "test-model", None),
    )
    .await;
    let state = start.checkpoints.last().unwrap().clone();
    assert_eq!(state.todos.len(), 2);
    let id = cursor_server::store::BlobId::from_bytes(&state.todos[0]).unwrap();
    let original = store.get_blob(&id).await.unwrap().unwrap();
    assert_eq!(
        pb::TodoItem::decode(original.as_slice()).unwrap().content,
        previous
    );
    assert!(state.summary.is_some());
    run(
        &registry,
        "after",
        user_request("todos", "after", "follow up", "test-model", Some(state)),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    let continued = &requests[3].history;
    assert!(requests[4].history.starts_with(continued));
    let text = serde_json::to_string(continued).unwrap();
    assert_eq!(text.matches("next-item").count(), 1);
    assert_eq!(text.matches("</todo_list>").count(), 1);
    assert!(!text.contains("</todo_list><user_query>"));
    assert!(text.contains("dependencies") && text.contains("previous"));
    assert!(text.contains(status) && text.contains("Examine"));
    assert_eq!(
        text.contains("content_omitted"),
        reduced && status != "completed"
    );
    assert_eq!(text.contains("Old work"), !reduced);
    assert!(text.find("next-item").unwrap() < text.find("Finish the list").unwrap());
    assert!(text.contains("short digest"));
    registry.shutdown().await;
}

#[tokio::test]
async fn manual_summary_recovers_a_committed_todo_after_a_missing_display_write() {
    recover_todo(false, false).await;
}

#[tokio::test]
async fn summary_with_context_recovers_a_committed_todo_after_a_missing_display_write() {
    recover_todo(false, true).await;
}

#[tokio::test]
async fn automatic_summary_recovers_a_committed_todo_after_a_missing_display_write() {
    recover_todo(true, false).await;
}

async fn recover_todo(automatic: bool, context: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "list".into(),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "create".into(),
            name: "TodoWrite".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: serde_json::json!({"merge":false,"todos":[
                {"id":"check-me","status":"in_progress","content":"Check the edits"}
            ]})
            .to_string(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    if automatic {
        provider.push_error(cursor_server::Error::Provider(
            "context_length_exceeded".into(),
        ));
    }
    provider.push(text_response("short digest", 100, 10));
    provider.push(text_response("continued", 100, 10));
    let first = registry(store.clone(), &provider);
    sqlx::query(
        "CREATE TRIGGER fail_todo BEFORE INSERT ON cursor_checkpoints
         WHEN EXISTS (SELECT 1 FROM tool_round_calls WHERE committed_checkpoint_id = NEW.checkpoint_id)
         BEGIN SELECT RAISE(ABORT, 'interrupted todo projection'); END",
    ).execute(store.pool()).await.unwrap();
    let failed = run(
        &first,
        "start",
        user_request("todos", "start", "Finish the list", "test-model", None),
    )
    .await;
    assert!(
        matches!(failed.end_stream, EndStream::Failure { error } if error.message.contains("interrupted todo projection"))
    );
    first.shutdown().await;
    sqlx::query("DROP TRIGGER fail_todo")
        .execute(store.pool())
        .await
        .unwrap();
    let next = registry(store, &provider);
    let mut summary = request(
        "todos",
        "test-model",
        None,
        if automatic {
            pb::conversation_action::Action::ResumeAction(Default::default())
        } else {
            pb::conversation_action::Action::SummarizeAction(Default::default())
        },
    );
    if context {
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut summary.message else {
            unreachable!()
        };
        run.action.as_mut().unwrap().request_context_parts =
            Some(pb::RequestContextPartReferences {
                dynamic_context: Some(pb::RequestContext {
                    hooks_additional_context: Some("CHECK_AFTER_RESTART".into()),
                    ..Default::default()
                }),
                ..Default::default()
            });
    }
    let summary = run(&next, "summary", summary).await;
    assert_eq!(summary.summary_completed, 1);
    let state = summary.checkpoints.last().unwrap();
    assert_eq!(state.todos.len(), 1);
    let todo = pb::TodoItem::decode(summary.blobs[&state.todos[0]].as_slice()).unwrap();
    assert_eq!(todo.id, "check-me");
    assert_eq!(todo.status(), pb::TodoStatus::InProgress);
    if !automatic {
        run(
            &next,
            "after",
            user_request("todos", "after", "continue", "test-model", None),
        )
        .await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 3 + usize::from(automatic));
    let text = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    assert_eq!(text.matches("check-me").count(), 1);
    assert!(text.contains("short digest") && text.contains("in_progress"));
    assert_eq!(text.contains("CHECK_AFTER_RESTART"), context);
    next.shutdown().await;
}

#[tokio::test]
async fn manual_summary_respects_selected_checklist_status_and_budget() {
    for (status, size, keep) in [
        (pb::TodoStatus::Pending, 10, true),
        (pb::TodoStatus::InProgress, 10, true),
        (pb::TodoStatus::Completed, 10, false),
        (pb::TodoStatus::Cancelled, 10, false),
        (pb::TodoStatus::Pending, 100_000, false),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        for text in ["initial", "short digest", "after"] {
            provider.push(text_response(text, 100, 10));
        }
        let initial = registry(store.clone(), &provider);
        let start = run(
            &initial,
            "start",
            user_request("todos", "start", "start", "test-model", None),
        )
        .await;
        let mut state = start.checkpoints.last().unwrap().clone();
        let todo = pb::TodoItem {
            id: "wire-only-task".into(),
            content: "x".repeat(size),
            status: status as i32,
            ..Default::default()
        };
        let id = store
            .put_blob(&todo.encode_to_vec(), &[])
            .await
            .unwrap()
            .as_bytes()
            .to_vec();
        state.todos = vec![id.clone()];
        let compacted = run(
            &initial,
            "summary",
            summary_request("todos", "test-model", state),
        )
        .await;
        let state = compacted.checkpoints.last().unwrap();
        assert!(state.summary.is_some());
        assert_eq!(state.todos, vec![id]);
        initial.shutdown().await;
        let reopened = registry(store, &provider);
        run(
            &reopened,
            "after",
            user_request("todos", "after", "continue", "test-model", None),
        )
        .await;
        let requests = provider.requests();
        let text = serde_json::to_string(&requests[2].history).unwrap();
        assert!(text.contains("short digest"));
        assert_eq!(
            text.contains("wire-only-task"),
            keep,
            "{status:?}, size={size}"
        );
        reopened.shutdown().await;
    }
}

#[tokio::test]
async fn unavailable_or_over_budget_checklist_never_blocks_a_manual_summary() {
    for missing in [true, false] {
        let (_directory, store) = fixtures::temp_store().await;
        let model = store
            .create_model(&windowed_model("checklist", Some(100_000)))
            .await
            .unwrap();
        let provider = fake_provider::FakeProvider::default();
        provider.push(text_response("first", 100, 10));
        provider.push(text_response("short summary", 100, 10));
        let registry = registry(store.clone(), &provider);
        let start = run(
            &registry,
            "start",
            user_request("todos", "start", "start", &model.model_hash, None),
        )
        .await;
        let mut state = start.checkpoints.last().unwrap().clone();
        let todo = pb::TodoItem {
            id: "active-item".into(),
            content: "x".repeat(12_000),
            status: pb::TodoStatus::Pending as i32,
            ..Default::default()
        };
        state.todos.push(
            store
                .put_blob(&todo.encode_to_vec(), &[])
                .await
                .unwrap()
                .as_bytes()
                .to_vec(),
        );
        if missing {
            state.todos.push(vec![0x7f; 32]);
        } else {
            store
                .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
                    auto_compaction_reserve_tokens: Some(Some(99_000)),
                    ..Default::default()
                })
                .await
                .unwrap();
        }
        let compacted = run(
            &registry,
            "compact",
            summary_request("todos", &model.model_hash, state.clone()),
        )
        .await;
        assert_eq!(compacted.summary_completed, 1);
        assert_eq!(compacted.checkpoints.last().unwrap().todos, state.todos);
        let messages = store
            .load_current_messages(&ConversationId::new("todos"))
            .await
            .unwrap();
        let text = serde_json::to_string(&messages).unwrap();
        assert!(text.contains("short summary"));
        assert!(!text.contains("active-item"));
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn manual_summary_keeps_open_items_when_only_the_model_input_budget_is_tight() {
    compact_with_long_item(pb::TodoStatus::Completed, pb::TodoStatus::InProgress).await;
}

#[tokio::test]
async fn a_long_pending_item_does_not_hide_in_progress_work_during_compaction() {
    compact_with_long_item(pb::TodoStatus::Pending, pb::TodoStatus::InProgress).await;
}

#[tokio::test]
async fn long_open_notes_do_not_hide_short_tasks_with_the_same_status() {
    for status in [pb::TodoStatus::Pending, pb::TodoStatus::InProgress] {
        compact_with_long_item(status, status).await;
    }
}

async fn compact_with_long_item(long_status: pb::TodoStatus, current_status: pb::TodoStatus) {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("todo-input", Some(100_000)))
        .await
        .unwrap();
    store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_output_tokens: Some(65_536),
            auto_compaction_reserve_tokens: Some(Some(60_000)),
            ..Default::default()
        })
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("initial", 100, 10));
    provider.push(text_response("digest", 100, 10));
    let registry = registry(store.clone(), &provider);
    let start = run(
        &registry,
        "start",
        user_request("todos", "start", "start", &model.model_hash, None),
    )
    .await;
    let mut state = start.checkpoints.last().unwrap().clone();
    for (id, status, content) in [
        ("unrelated", long_status, "x".repeat(170_000)),
        ("current", current_status, "Finish review".into()),
    ] {
        let todo = pb::TodoItem {
            id: id.into(),
            status: status as i32,
            content,
            ..Default::default()
        };
        state.todos.push(
            store
                .put_blob(&todo.encode_to_vec(), &[])
                .await
                .unwrap()
                .as_bytes()
                .to_vec(),
        );
    }
    let compacted = run(
        &registry,
        "compact",
        summary_request("todos", &model.model_hash, state.clone()),
    )
    .await;
    assert_eq!(compacted.checkpoints.last().unwrap().todos, state.todos);
    let messages = store
        .load_current_messages(&ConversationId::new("todos"))
        .await
        .unwrap();
    let text = serde_json::to_string(&messages).unwrap();
    assert!(text.contains("digest"));
    assert!(text.contains("Finish review"));
    assert!(!text.contains(&"x".repeat(100)));
    assert_eq!(
        text.contains("unrelated"),
        long_status != pb::TodoStatus::Completed
    );
    if long_status != pb::TodoStatus::Completed {
        assert!(text.contains(if long_status == pb::TodoStatus::Pending {
            "pending"
        } else {
            "in_progress"
        }));
        assert!(text.contains("content_omitted"));
    }
    registry.shutdown().await;
}
