//! #373: a failed summary or post-summary call must not wedge later runs.
use super::*;

#[test]
fn end_stream_without_error_text_is_still_a_failure() {
    let success = connect::encode_end_stream();
    let (_, payload) = connect::decode_frames(&success).unwrap().pop().unwrap();
    assert!(matches!(
        serde_json::from_slice::<EndStream>(&payload).unwrap(),
        EndStream::Success {}
    ));

    let failure = connect::encode_error_end_stream(&connect::ConnectStreamError {
        code: connect::ConnectCode::Internal,
        message: String::new(),
        details: vec![],
    })
    .unwrap();
    let (_, payload) = connect::decode_frames(&failure).unwrap().pop().unwrap();
    assert!(matches!(
        serde_json::from_slice::<EndStream>(&payload).unwrap(),
        EndStream::Failure { error } if error.code == "internal" && error.message.is_empty()
    ));
    for invalid in [
        "null",
        "[]",
        r#"{"error":null}"#,
        r#"{"error":{}}"#,
        r#"{"error":{"message":"failed"}}"#,
        r#"{"error":{"code":42}}"#,
        r#"{"error":{"code":"internal","message":42}}"#,
        r#"{"unexpected":true}"#,
    ] {
        assert!(
            serde_json::from_str::<EndStream>(invalid).is_err(),
            "{invalid}"
        );
    }
}

fn new_registry(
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

fn rejected_after_text(text: &str) -> Vec<Result<ModelEvent, cursor_server::Error>> {
    vec![
        Ok(ModelEvent::Start {
            model_call_id: "synthetic-failed-call".into(),
        }),
        Ok(ModelEvent::TextStart),
        Ok(ModelEvent::TextDelta(text.into())),
        Err(cursor_server::Error::Provider(
            "OpenAI Responses 401 Unauthorized: synthetic failure".into(),
        )),
    ]
}

#[tokio::test]
async fn failed_manual_summary_preserves_history_and_can_be_retried() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("summary-retry", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("remembered answer", 4000, 20));
    provider.push_results(rejected_after_text("UNCOMMITTED_SUMMARY"));
    provider.push(text_response("complete durable summary", 3000, 20));
    provider.push(text_response("continued normally", 600, 10));
    let registry = new_registry(store.clone(), &provider);
    let first = run(
        &registry,
        "summary-initial",
        user_request(
            "summary-retry",
            "first-user",
            "remember alpha",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let before = store
        .load_current_messages(&ConversationId::new("summary-retry"))
        .await
        .unwrap();
    let state = first.checkpoints.last().unwrap().clone();
    let failed = run(
        &registry,
        "summary-failure",
        summary_request("summary-retry", &model.model_hash, state.clone()),
    )
    .await;
    assert!(
        matches!(&failed.end_stream, EndStream::Failure { error }
            if !error.code.is_empty() && error.message.contains("401")),
        "{:?}",
        failed.end_stream
    );
    assert_eq!(failed.summary_started, 1);
    assert_eq!(failed.summary_completed, 0);
    let retained = store
        .load_current_messages(&ConversationId::new("summary-retry"))
        .await
        .unwrap();
    // Cursor checkpoint hydration assigns root IDs to assistant messages. Compare
    // persisted content to the original, then compare exact projected identities
    // against the request that actually entered the failed summary lifecycle.
    assert_eq!(
        retained
            .iter()
            .map(|message| (
                &message.role,
                &message.origin,
                &message.content,
                &message.runtime_event_id
            ))
            .collect::<Vec<_>>(),
        before
            .iter()
            .map(|message| (
                &message.role,
                &message.origin,
                &message.content,
                &message.runtime_event_id
            ))
            .collect::<Vec<_>>()
    );
    let projected = cursor_server::model::project_messages(&retained).unwrap();
    assert_eq!(provider.requests()[1].history[..projected.len()], projected);

    let compacted = run(
        &registry,
        "summary-retry-run",
        summary_request("summary-retry", &model.model_hash, state),
    )
    .await;
    assert!(
        matches!(compacted.end_stream, EndStream::Success {}),
        "{:?}",
        compacted.end_stream
    );
    assert_eq!(compacted.summary_completed, 1);
    assert_eq!(compacted.summary, "complete durable summary");
    assert_eq!(compacted.checkpoints.last().unwrap().self_summary_count, 1);
    let after = run(
        &registry,
        "summary-followup",
        user_request(
            "summary-retry",
            "next-user",
            "continue",
            &model.model_hash,
            compacted.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(after.end_stream, EndStream::Success {}),
        "{:?}",
        after.end_stream
    );
    assert_eq!(after.turn_ended, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    assert_eq!(
        requests[1], requests[2],
        "retry sees the exact same history and instructions"
    );
    assert!(!serde_json::to_string(&requests[3].history)
        .unwrap()
        .contains("UNCOMMITTED_SUMMARY"));
    assert!(serde_json::to_string(&requests[3].history)
        .unwrap()
        .contains("complete durable summary"));
}

#[tokio::test]
async fn post_auto_compaction_failure_resumes_from_persisted_checkpoint() {
    check_post_compaction_failure(true).await;
}

#[tokio::test]
async fn immediate_post_compaction_failure_publishes_checkpoint_before_resume() {
    check_post_compaction_failure(false).await;
}

async fn check_post_compaction_failure(partial_progress: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("auto-summary-resume", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    // Keep preflight below budget: this test exercises provider-refusal recovery.
    provider.push(text_response(&"h".repeat(2_000), 500, 20));
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    provider.push(text_response("durable automatic summary", 90_000, 20));
    if partial_progress {
        provider.push_results(rejected_after_text("saved post-summary progress"));
    } else {
        provider.push_error(cursor_server::Error::Provider(
            "401 immediate failure".into(),
        ));
    }
    provider.push(text_response("continued after recovery", 500, 10));
    let registry = new_registry(store.clone(), &provider);
    let first = run(
        &registry,
        "auto-initial",
        user_request(
            "auto-recovery",
            "first-user",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let failed = run(
        &registry,
        "auto-failure",
        user_request(
            "auto-recovery",
            "current-user",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(failed.summary_started, 1);
    assert_eq!(failed.summary_completed, 1);
    assert!(
        matches!(&failed.end_stream, EndStream::Failure { error }
            if !error.code.is_empty() && error.message.contains("401")),
        "{:?}",
        failed.end_stream
    );
    let state = failed.checkpoints.last().unwrap().clone();
    assert_eq!(state.self_summary_count, 1);
    let archive_id = state.summary_archive.as_ref().unwrap();
    let archive =
        pb::ConversationSummaryArchive::decode(failed.blobs[archive_id].as_slice()).unwrap();
    let summary_root: serde_json::Value =
        serde_json::from_slice(&failed.blobs[&archive.summary_message]).unwrap();
    assert!(summary_root["id"]
        .as_str()
        .unwrap()
        .starts_with("runtime:summary:auto:"));
    assert!(summary_root["content"]
        .to_string()
        .contains("durable automatic summary"));
    assert!(
        failed.compacted_before_summary_completed,
        "automatic compaction must publish its checkpoint before reporting completion"
    );
    let stored = store
        .load_current_messages(&ConversationId::new("auto-recovery"))
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_string(&stored)
            .unwrap()
            .contains("saved post-summary progress"),
        partial_progress
    );
    assert!(!serde_json::to_string(&stored)
        .unwrap()
        .contains("UNCOMMITTED_AUTO_SUMMARY"));
    // New transport/conversation registries must recover from SQLite and the
    // emitted Cursor checkpoint, without relying on the old runtime owners.
    let restarted = new_registry(store, &provider);
    let resumed = run(
        &restarted,
        "auto-resume",
        request(
            "auto-recovery",
            &model.model_hash,
            Some(state),
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        ),
    )
    .await;
    assert!(
        matches!(resumed.end_stream, EndStream::Success {}),
        "{:?}",
        resumed.end_stream
    );
    assert_eq!(resumed.summary_started, 0);
    assert_eq!(resumed.turn_ended, 1);
    assert_eq!(resumed.checkpoints.last().unwrap().self_summary_count, 1);
    let requests = provider.requests();
    assert_eq!(
        requests.len(),
        5,
        "recovery must not summarize again or replay the failed request"
    );
    assert!(requests[4].history.starts_with(&requests[3].history));
    assert_eq!(requests[4].prompt, requests[3].prompt);
    assert_eq!(
        requests[4]
            .history
            .iter()
            .filter(|message| message.message_id.starts_with("request-context:"))
            .count(),
        1
    );
    let recovered = serde_json::to_string(&requests[4].history).unwrap();
    assert_eq!(
        recovered.contains("saved post-summary progress"),
        partial_progress
    );
    assert!(recovered.contains("durable automatic summary"));
    assert!(!recovered.contains(&"h".repeat(2_000)));
}

#[tokio::test]
async fn compaction_shares_retries_across_batches_and_resets_on_resume() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("mixed-retries", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let original = "ORIGINAL_ANSWER".repeat(28_000);
    provider.push(text_response(&original, 150_000, 100_000));
    let mut truncated = text_response("PARTIAL_SUMMARY", 100, 16_384);
    *truncated.last_mut().unwrap() = ModelEvent::Done(FinishReason::Length);
    // No batch reaches three retries. Only the cumulative budget can stop
    // the seventh rejection before consuming the response queued for resume.
    for _ in 0..3 {
        provider.push_error(cursor_server::Error::Provider(
            "context_length_exceeded".into(),
        ));
        provider.push(truncated.clone());
        provider.push(text_response("INTERMEDIATE_SUMMARY", 100, 20));
    }
    provider.push(truncated.clone());
    provider.push(truncated);
    for _ in 0..16 {
        provider.push(text_response("DURABLE_SUMMARY", 100, 20));
    }
    let registry = new_registry(store.clone(), &provider);
    let first = run(
        &registry,
        "mixed-first",
        user_request("mixed", "u1", "ORIGINAL_GOAL", &model.model_hash, None),
    )
    .await;
    let failed = run(
        &registry,
        "mixed-second",
        user_request(
            "mixed",
            "u2",
            "CURRENT_REQUEST",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(matches!(failed.end_stream, EndStream::Failure { .. }));
    assert_eq!((failed.summary_started, failed.summary_completed), (1, 0));
    assert_eq!(provider.requests().len(), 1 + 10);
    let retained = serde_json::to_string(
        &store
            .load_current_messages(&ConversationId::new("mixed"))
            .await
            .unwrap(),
    )
    .unwrap();
    for expected in ["ORIGINAL_GOAL", &original, "CURRENT_REQUEST"] {
        assert_eq!(retained.matches(expected).count(), 1);
    }
    assert!(!retained.contains("PARTIAL_SUMMARY") && !retained.contains("INTERMEDIATE_SUMMARY"));

    let resumed = run(
        &registry,
        "mixed-resume",
        request(
            "mixed",
            &model.model_hash,
            failed.checkpoints.last().cloned(),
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
    let calls = provider.requests();
    assert!(calls[11].prompt.tools.is_empty() && calls[12].prompt.tools.is_empty());
    assert!(!calls.last().unwrap().prompt.tools.is_empty());
}

#[tokio::test]
async fn overflow_uses_the_claimed_output_cap_until_the_next_run() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("cap-snapshot", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let registry = new_registry(store.clone(), &provider);
    let set_cap = |cap| {
        store.set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_output_tokens: Some(cap),
            ..Default::default()
        })
    };
    set_cap(4096).await.unwrap();
    provider.push(text_response("first response", 500, 10));
    let first = run(
        &registry,
        "caps-1",
        user_request("caps", "u1", "start", &model.model_hash, None),
    )
    .await;
    let overflow = || cursor_server::Error::Provider("context_length_exceeded".into());
    let release = provider.push_gated_results(vec![Err(overflow())]);
    provider.push(text_response("first summary", 200, 20));
    provider.push(text_response("first continuation", 500, 10));
    let change = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while provider.requests().len() < 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        set_cap(2048).await.unwrap();
        release.notify_one();
    };
    let request = user_request(
        "caps",
        "u2",
        "continue",
        &model.model_hash,
        first.checkpoints.last().cloned(),
    );
    let (second, ()) = tokio::join!(run(&registry, "caps-2", request), change);
    assert_eq!(second.summary_completed, 1);
    provider.push_error(overflow());
    provider.push(text_response("second summary", 200, 20));
    provider.push(text_response("second continuation", 500, 10));
    let third = run(
        &registry,
        "caps-3",
        user_request(
            "caps",
            "u3",
            "again",
            &model.model_hash,
            second.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(third.summary_completed, 1);
    let caps = provider
        .requests()
        .iter()
        .filter(|request| request.prompt.tools.is_empty())
        .map(|request| request.model.max_output_tokens)
        .collect::<Vec<_>>();
    assert_eq!(caps, [Some(4096), Some(2048)]);
}

#[tokio::test]
async fn missing_cursor_summary_after_commit_recovers_the_archive_and_prior_turns() {
    check_unpublished_summary(false).await;
}

#[tokio::test]
async fn worker_notification_cannot_replace_an_unpublished_summary_with_a_card_only() {
    check_unpublished_summary(true).await;
}

async fn check_unpublished_summary(notify: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("commit-gap", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("before the commit", 100, 20));
    provider.push(text_response("saved digest", 100, 20));
    provider.push(text_response("after restart", 100, 20));
    let registry = new_registry(store.clone(), &provider);
    let initial = run(
        &registry,
        "before",
        user_request("gap", "initial", "inspect this", &model.model_hash, None),
    )
    .await;
    let source = initial.checkpoints.last().unwrap();
    // Fail only the native projection, after the model's replacement is durable.
    sqlx::query(
        "CREATE TRIGGER fail_projection BEFORE INSERT ON cursor_checkpoints
         WHEN (SELECT compacted_from_checkpoint_id FROM conversation_checkpoints
               WHERE checkpoint_id = NEW.checkpoint_id) IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'projection interrupted'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let failed = run(
        &registry,
        "summarize",
        summary_request("gap", &model.model_hash, source.clone()),
    )
    .await;
    assert!(matches!(failed.end_stream, EndStream::Failure { .. }));
    registry.shutdown().await;
    sqlx::query("DROP TRIGGER fail_projection")
        .execute(store.pool())
        .await
        .unwrap();

    let restarted = new_registry(store, &provider);
    if notify {
        let notice = request(
            "gap",
            &model.model_hash,
            None,
            pb::conversation_action::Action::BackgroundTaskCompletionAction(
                pb::BackgroundTaskCompletionAction {
                    completions: vec![pb::BackgroundTaskCompletion {
                        task_id: "child".into(),
                        tool_call_id: Some("task".into()),
                        kind: pb::BackgroundTaskKind::Subagent as i32,
                        status: pb::BackgroundTaskStatus::Success as i32,
                        reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
                        record_only: true,
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            ),
        );
        let idle = run(&restarted, "worker", notice).await;
        let snapshot = idle.checkpoints.last().unwrap();
        assert_eq!(
            snapshot.subagent_runs_by_parent_tool_call_id["task"].status(),
            pb::SubagentRunStatus::Success
        );
        assert_eq!(snapshot.self_summary_count, 1);
        assert!(snapshot.turns.starts_with(&source.turns));
        assert_eq!(provider.requests().len(), 2);
    }
    let after = run(
        &restarted,
        "after",
        user_request("gap", "later", "continue", &model.model_hash, None),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let history = serde_json::to_string(&requests[2].history).unwrap();
    assert!(history.contains("saved digest") && !history.contains("before the commit"));
    let state = after.checkpoints.last().unwrap();
    assert!(state.turns.starts_with(&source.turns));
    assert_eq!(state.self_summary_count, 1);
    assert_eq!(state.summary_archives.len(), 1);
    let archive =
        pb::ConversationSummaryArchive::decode(after.blobs[&state.summary_archives[0]].as_slice())
            .unwrap();
    assert_eq!(archive.summary, "saved digest");
    assert_eq!(
        archive.summarized_messages,
        source.root_prompt_messages_json[1..]
    );
    assert!(state
        .root_prompt_messages_json
        .contains(&archive.summary_message));
    assert!(archive
        .summarized_messages
        .iter()
        .all(|id| after.blobs.contains_key(id)));
    restarted.shutdown().await;
}

#[tokio::test]
async fn compacted_plan_is_available_to_both_existing_and_fresh_clients() {
    for supplied in [true, false] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        for text in ["first reply", "summary without the plan", "continued"] {
            provider.push(text_response(text, 100, 10));
        }
        let registry = new_registry(store.clone(), &provider);
        let start = run(
            &registry,
            "start",
            user_request("plan", "start", "draft", "test-model", None),
        )
        .await;
        let mut state = start.checkpoints.last().unwrap().clone();
        let bytes = pb::ConversationPlan {
            plan: "draft plan".into(),
        }
        .encode_to_vec();
        let plan = store
            .put_blob(&bytes, &[])
            .await
            .unwrap()
            .as_bytes()
            .to_vec();
        state.plan = Some(plan.clone());
        let compacted = run(
            &registry,
            "summary",
            summary_request("plan", "test-model", state),
        )
        .await;
        let compacted = compacted.checkpoints.last().unwrap();
        assert!(compacted.summary.is_some());
        assert_eq!(compacted.plan.as_ref(), Some(&plan));
        registry.shutdown().await;
        let reopened = new_registry(store, &provider);
        let after = run(
            &reopened,
            "after",
            user_request(
                "plan",
                "after",
                "continue",
                "test-model",
                supplied.then(|| compacted.clone()),
            ),
        )
        .await;
        assert_eq!(
            after.checkpoints.last().unwrap().plan.as_ref(),
            Some(&plan),
            "supplied={supplied}"
        );
        assert_eq!(after.blobs.get(&plan), (!supplied).then_some(&bytes));
        reopened.shutdown().await;
    }
}
