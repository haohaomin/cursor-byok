use super::*;

fn notice() -> pb::BackgroundTaskCompletion {
    pb::BackgroundTaskCompletion {
        kind: pb::BackgroundTaskKind::Subagent as i32,
        task_id: "worker".into(),
        tool_call_id: Some("task".into()),
        status: pb::BackgroundTaskStatus::Success as i32,
        reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
        completed_at_ms: Some(200),
        ..Default::default()
    }
}

#[test]
fn progress_messages_and_unidentified_notifications_do_not_finish_workers() {
    for reason in [
        pb::BackgroundTaskCompletionReason::TaskProgress,
        pb::BackgroundTaskCompletionReason::WorkerMessage,
        pb::BackgroundTaskCompletionReason::ProjectSessionMessage,
    ] {
        let mut state = pb::ConversationStateStructure::default();
        let mut completion = notice();
        completion.reason = reason as i32;
        apply(&mut state, &completion, 999).unwrap();
        assert!(state.subagent_runs_by_parent_tool_call_id.is_empty());
    }
    let mut completion = notice();
    completion.tool_call_id = Some("  ".into());
    let mut state = pb::ConversationStateStructure::default();
    apply(&mut state, &completion, 999).unwrap();
    assert!(state.subagent_runs_by_parent_tool_call_id.is_empty());
}

#[test]
fn attention_preserves_status_and_metadata_until_an_explicit_terminal_result() {
    let mut state = pb::ConversationStateStructure::default();
    state.subagent_runs_by_parent_tool_call_id.insert(
        "task".into(),
        pb::SubagentRunState {
            status: pb::SubagentRunStatus::Backgrounded as i32,
            title: Some("Original title".into()),
            transcript_path: Some("/tmp/transcript".into()),
            environment: pb::SubagentExecutionEnvironment::Local as i32,
            ..Default::default()
        },
    );
    let mut completion = notice();
    completion.status = pb::BackgroundTaskStatus::Unspecified as i32;
    completion.reason = pb::BackgroundTaskCompletionReason::WorkerNeedsAttention as i32;
    completion.title = "  ".into();
    completion.detail = Some("  Waiting for approval  ".into());
    apply(&mut state, &completion, 999).unwrap();
    let run = &state.subagent_runs_by_parent_tool_call_id["task"];
    assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
    assert_eq!(run.title.as_deref(), Some("Original title"));
    assert_eq!(run.detail.as_deref(), Some("Waiting for approval"));
    assert_eq!(run.transcript_path.as_deref(), Some("/tmp/transcript"));
    assert_eq!(
        run.environment,
        pb::SubagentExecutionEnvironment::Local as i32
    );
    completion.status = pb::BackgroundTaskStatus::Aborted as i32;
    completion.reason = pb::BackgroundTaskCompletionReason::TaskFinished as i32;
    completion.completed_at_ms = Some(300);
    apply(&mut state, &completion, 999).unwrap();
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["task"].status,
        pb::SubagentRunStatus::Aborted as i32
    );
}

#[test]
fn attention_is_not_a_completion_even_with_a_success_status() {
    let mut state = pb::ConversationStateStructure::default();
    state.subagent_runs_by_parent_tool_call_id.insert(
        "task".into(),
        pb::SubagentRunState {
            status: pb::SubagentRunStatus::Backgrounded as i32,
            ..Default::default()
        },
    );
    let mut attention = notice();
    attention.reason = pb::BackgroundTaskCompletionReason::WorkerNeedsAttention as i32;
    attention.detail = Some("Awaiting approval".into());
    apply(&mut state, &attention, 999).unwrap();
    let run = &state.subagent_runs_by_parent_tool_call_id["task"];
    assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
    assert_eq!(run.detail.as_deref(), Some("Awaiting approval"));
}

#[test]
fn equal_timestamp_can_update_a_terminal_result_but_older_notifications_cannot() {
    let mut state = pb::ConversationStateStructure::default();
    let mut completion = notice();
    apply(&mut state, &completion, 999).unwrap();
    completion.status = pb::BackgroundTaskStatus::Error as i32;
    completion.completed_at_ms = Some(100);
    apply(&mut state, &completion, 999).unwrap();
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["task"].status,
        pb::SubagentRunStatus::Success as i32
    );
    completion.completed_at_ms = Some(200);
    apply(&mut state, &completion, 999).unwrap();
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["task"].status,
        pb::SubagentRunStatus::Error as i32
    );
}

#[tokio::test]
async fn worker_waiting_for_a_write_cannot_erase_a_newly_committed_summary() {
    use crate::model::{CanonicalMessage, RunId};
    use std::time::Duration;

    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", dir.path().join("race.db").display());
    let reader = Store::connect(&url).await.unwrap();
    let writer = Store::connect(&url).await.unwrap();
    let conversation = ConversationId::new("history");
    let root = reader.ensure_conversation(&conversation).await.unwrap();
    sqlx::query("UPDATE conversations SET active_run_id='summary' WHERE conversation_id='history'")
        .execute(reader.pool())
        .await
        .unwrap();
    let mut finished = notice();
    finished.record_only = true;
    let mut request = pb::AgentRunRequest {
        conversation_id: Some("history".into()),
        action: Some(pb::ConversationAction {
            action: Some(
                pb::conversation_action::Action::BackgroundTaskCompletionAction(
                    pb::BackgroundTaskCompletionAction {
                        completions: vec![finished],
                        ..Default::default()
                    },
                ),
            ),
            ..Default::default()
        }),
        ..Default::default()
    };
    // Hold only this connection's write queue. A second writer publishes a
    // replacement after any optimistic reads but before the notification write.
    let guard = reader.writes.lock().await;
    let mut pending = std::pin::pin!(record(&reader, "notice", &mut request));
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut pending)
            .await
            .is_err()
    );
    let id = writer
        .replace_checkpoint(
            &conversation,
            &RunId::new("summary"),
            root,
            &[CanonicalMessage::summary("digest", "retained summary")],
        )
        .await
        .unwrap();
    drop(guard);
    tokio::time::timeout(Duration::from_secs(5), pending)
        .await
        .unwrap()
        .unwrap();
    let bytes = reader.cursor_checkpoint(id).await.unwrap().unwrap();
    let state = pb::ConversationStateStructure::decode(bytes.as_slice()).unwrap();
    assert_eq!(state.summary_archives.len(), 1);
    assert_eq!(state.self_summary_count, 1);
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["task"].status,
        pb::SubagentRunStatus::Success as i32
    );
    assert!(reader.cursor_checkpoint(root).await.unwrap().is_none());
}

#[tokio::test]
async fn malformed_record_only_batch_rolls_back_all_status_changes() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut malformed = notice();
    malformed.record_only = true;
    malformed.status = 999;
    let mut valid = notice();
    valid.record_only = true;
    let mut request = pb::AgentRunRequest {
        conversation_id: Some("invalid-batch".into()),
        action: Some(pb::ConversationAction {
            action: Some(
                pb::conversation_action::Action::BackgroundTaskCompletionAction(
                    pb::BackgroundTaskCompletionAction {
                        completions: vec![valid, malformed],
                        ..Default::default()
                    },
                ),
            ),
            ..Default::default()
        }),
        ..Default::default()
    };
    assert!(record(&store, "request", &mut request).await.is_err());
    let counts: (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM conversations), (SELECT count(*) FROM cursor_checkpoints),
                (SELECT count(*) FROM cursor_subagent_runs), (SELECT count(*) FROM cursor_worker_tasks)"
    ).fetch_one(store.pool()).await.unwrap();
    assert_eq!(counts, (0, 0, 0, 0));
}

fn active_child() -> pb::ConversationStateStructure {
    let mut state = pb::ConversationStateStructure::default();
    state.subagent_runs_by_parent_tool_call_id.insert(
        "task".into(),
        pb::SubagentRunState {
            parent_tool_call_id: "task".into(),
            subagent_id: Some("current".into()),
            status: pb::SubagentRunStatus::Backgrounded as i32,
            ..Default::default()
        },
    );
    state
}

#[test]
fn reused_call_does_not_inherit_another_childs_result_or_question() {
    for reason in [
        pb::BackgroundTaskCompletionReason::TaskFinished,
        pb::BackgroundTaskCompletionReason::WorkerNeedsAttention,
    ] {
        let mut previous = pb::ConversationStateStructure::default();
        let mut event = notice();
        event.reason = reason as i32;
        apply(&mut previous, &event, 999).unwrap();
        let mut state = active_child();
        preserve_recorded(&mut state, &previous);
        assert_eq!(state, active_child());
    }
}

#[test]
fn reused_call_rejects_late_notifications_for_a_different_child() {
    let mut state = active_child();
    let mut event = notice();
    event.subagent_id = Some("former".into());
    event.completed_at_ms = Some(300);
    apply(&mut state, &event, 999).unwrap();
    assert_eq!(state, active_child());
    event.subagent_id = Some("current".into());
    event.completed_at_ms = Some(200);
    apply(&mut state, &event, 999).unwrap();
    let run = &state.subagent_runs_by_parent_tool_call_id["task"];
    assert_eq!(run.status(), pb::SubagentRunStatus::Success);
    assert_eq!(run.completed_timestamp_ms, Some(200));
}

#[test]
fn cloud_reference_and_local_agent_key_identify_the_same_child() {
    let mut state = active_child();
    state.subagent_states.insert(
        "current".into(),
        pb::SubagentPersistedState {
            cloud_subagent: Some(pb::CloudSubagentReference {
                bc_id: "worker".into(),
                transcript_path: Some("/fixture/transcript".into()),
            }),
            ..Default::default()
        },
    );
    let mut running = state.clone();
    apply(&mut state, &notice(), 999).unwrap();
    preserve_recorded(&mut running, &state);
    let run = &running.subagent_runs_by_parent_tool_call_id["task"];
    assert_eq!(run.status(), pb::SubagentRunStatus::Success);
    assert_eq!(run.transcript_path.as_deref(), Some("/fixture/transcript"));
}

#[tokio::test]
async fn cli_foreground_task_remembers_model_without_creating_a_background_run() {
    use crate::cursor::{
        checkpoint::CheckpointBuilder,
        services::{blob_sync::BlobSynchronizer, observability::CursorTraceService},
        transport::{OutputHub, RunClient, TransportHandle},
    };
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let trace = CursorTraceService::new(store.clone());
    for is_cli in [true, false] {
        let handle = TransportHandle::new(
            "task".into(),
            tokio::sync::mpsc::channel(1).0,
            std::sync::Arc::new(OutputHub::default()),
            trace.recorder("task"),
        );
        handle
            .bind_append(
                None,
                None,
                Some(RunClient {
                    is_cli,
                    images: None,
                }),
            )
            .unwrap();
        let sync = BlobSynchronizer::new("task".into(), store.clone(), handle);
        let mut checkpoint = CheckpointBuilder::new(store.clone(), sync, None, None);
        for model in ["search", "writer"] {
            let receipt = pb::ToolCall {
                tool_call_id: Some("call".into()),
                tool: Some(pb::tool_call::Tool::TaskToolCall(pb::TaskToolCall {
                    args: Some(pb::TaskArgs {
                        model: Some(model.into()),
                        ..Default::default()
                    }),
                    result: Some(pb::TaskResult {
                        result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                            agent_id: Some("child".into()),
                            ..Default::default()
                        })),
                    }),
                    ..Default::default()
                })),
                ..Default::default()
            };
            checkpoint.record_subagent(&receipt);
            let state =
                pb::ConversationStateStructure::decode(checkpoint.base.encode_to_vec().as_slice())
                    .unwrap();
            assert!(state.subagent_runs_by_parent_tool_call_id.is_empty());
            assert_eq!(
                state
                    .subagent_states
                    .get("child")
                    .and_then(|s| s.model_id.as_deref()),
                is_cli.then_some(model)
            );
        }
    }
}
