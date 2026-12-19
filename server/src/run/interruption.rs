//! Preserves interrupted output and settles cancelled tools before publishing recovery state.
use tokio_util::sync::CancellationToken;

use super::{CommitBarrier, CommitCause, MessagesCommitted, RunEvent, RunOutcome, RunPort};
use crate::{
    model::{
        CanonicalMessage, CheckpointId, MessageContent, Origin, PreparedRun, Role, RunAction,
        ToolResult, ToolRoundId,
    },
    store::{Store, ToolSettlement},
};

pub const CANCELLED_TOOL_MESSAGE: &str = "Tool execution was cancelled before completion.";

/// Only the two records written by preserve_text may be recovered together.
pub(crate) fn saved_text_pair(
    run: &crate::model::RunId,
    answer: &CanonicalMessage,
    cue: &CanonicalMessage,
) -> bool {
    answer.role == Role::Assistant
        && answer.origin == Origin::Assistant
        && answer
            .message_id
            .starts_with(&format!("{run}:interrupted:"))
        && cue.role == Role::User
        && cue.origin == Origin::Prompt
        && cue.message_id == format!("{}:continue", answer.message_id)
}

pub(super) async fn preserve_text(
    store: &Store,
    prepared: &PreparedRun,
    client: &RunPort,
    checkpoint: CheckpointId,
    attempt_id: &str,
    text: &str,
) -> Result<CheckpointId, RunOutcome> {
    // A partial compaction summary must never become ordinary assistant history.
    if text.is_empty() || prepared.action == RunAction::Compact {
        return Ok(checkpoint);
    }
    let message = CanonicalMessage {
        message_id: format!("{}:interrupted:{attempt_id}", prepared.run_id),
        role: Role::Assistant,
        origin: Origin::Assistant,
        content: MessageContent::Assistant {
            text: text.into(),
            // Incomplete thinking has no validated provider replay/signature state.
            thinking: String::new(),
            tool_round_id: None,
            replay_state: None,
            tool_calls: Vec::new(),
        },
        runtime_event_id: None,
    };
    // Persist the continuation cue as well, so another interrupted retry appends
    // after the same provider-visible prefix instead of replacing a transient tail.
    let continuation = CanonicalMessage::text(
        format!("{}:interrupted:{attempt_id}:continue", prepared.run_id),
        Role::User,
        Origin::Prompt,
        "The previous response was interrupted. Its saved text may be incomplete. Continue from the last completed work; do not repeat completed operations.",
    );
    let mut checkpoint = checkpoint;
    let mut changed = false;
    for message in [message, continuation] {
        let (next, inserted) = store
            .append_message_once(
                &prepared.conversation_id,
                &prepared.run_id,
                checkpoint,
                &message,
            )
            .await
            .map_err(failed)?;
        checkpoint = next;
        changed |= inserted;
    }
    if changed {
        publish(client, checkpoint, 0, CommitCause::Interrupted).await?;
    }
    Ok(checkpoint)
}

pub(super) async fn cancel_tools(
    store: &Store,
    prepared: &PreparedRun,
    client: &RunPort,
    round_id: &ToolRoundId,
    reason: super::CancelReason,
) -> Result<(), RunOutcome> {
    let round = store
        .tool_round(round_id)
        .await
        .map_err(failed)?
        .ok_or_else(|| {
            failed(crate::Error::Store(
                "cancelled tool round disappeared".into(),
            ))
        })?;
    let mut last_commit = None;
    for call in &round.calls {
        if round.completed_call_ids.contains(&call.call_id) {
            continue;
        }
        let result = ToolResult {
            call_id: call.call_id.clone(),
            content: CANCELLED_TOOL_MESSAGE.into(),
            is_error: true,
            image: None,
        };
        let settlement = if reason == super::CancelReason::Interrupted {
            ToolSettlement::Interrupted(&result)
        } else {
            ToolSettlement::Synthetic(&result)
        };
        last_commit = Some(
            store
                .commit_tool_result(
                    &prepared.conversation_id,
                    &prepared.run_id,
                    round_id,
                    settlement,
                )
                .await
                .map_err(failed)?,
        );
    }
    if let Some(commit) = last_commit {
        publish(
            client,
            commit.checkpoint_id,
            commit.tool_round_version,
            CommitCause::ToolRoundCancelled(round_id.clone()),
        )
        .await?;
    }
    Ok(())
}

async fn publish(
    client: &RunPort,
    checkpoint_id: CheckpointId,
    tool_round_version: u64,
    cause: CommitCause,
) -> Result<(), RunOutcome> {
    let (barrier, ready) = CommitBarrier::before_continue();
    super::engine::emit(
        client,
        RunEvent::MessagesCommitted(MessagesCommitted {
            checkpoint_id,
            tool_round_version,
            cause,
            barrier,
        }),
    )
    .await
    .map_err(|_| super::engine::client_failure())?;
    // The run is already cancelled: allow its final recovery checkpoint to be
    // acknowledged. Transport shutdown or worker failure still closes the barrier.
    super::engine::wait_for_state_ready(ready, &CancellationToken::new()).await
}

fn failed(error: crate::Error) -> RunOutcome {
    RunOutcome::Failed(error.into())
}

#[cfg(test)]
async fn staged_call(name: &str) -> (Store, PreparedRun, ToolRoundId) {
    use crate::{
        model::{
            ConversationId, ModelSpec, PromptSpec, RunId, RunKind, ToolCall, ToolRoundAssistant,
        },
        store::CursorToolCompletion,
    };
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation_id = ConversationId::new("cancel");
    let base = store.ensure_conversation(&conversation_id).await.unwrap();
    let prepared = PreparedRun {
        run_id: RunId::new("active"),
        cursor_request_id: None,
        conversation_id,
        kind: RunKind::Root,
        model: ModelSpec::new("test"),
        prompt: PromptSpec {
            instructions: String::new(),
            tools: vec![],
        },
        initial_messages: vec![],
        action: RunAction::Start,
        base_checkpoint_id: base,
    };
    store.claim_run(&prepared).await.unwrap();
    let round = ToolRoundId::new("round");
    store
        .create_tool_round(
            &round,
            &prepared.run_id,
            base,
            &ToolRoundAssistant {
                text: String::new(),
                thinking: String::new(),
                model_call_id: "model".into(),
                replay_state: None,
            },
            &[ToolCall {
                index: 0,
                call_id: "read".into(),
                model_call_id: "model".into(),
                name: name.into(),
                arguments_text: "{}".into(),
                arguments: serde_json::json!({}),
                argument_error: None,
            }],
            Some(123),
        )
        .await
        .unwrap();
    store
        .save_cursor_tool_completion(
            &prepared.run_id,
            "read",
            &CursorToolCompletion {
                request_id: "request".into(),
                tool_call: vec![1],
                user_message: vec![2],
                leading_steps: Vec::new(),
                file_change: None,
                cli_agent_id: None,
            },
        )
        .await
        .unwrap();
    (store, prepared, round)
}

#[tokio::test]
async fn resume_cannot_overwrite_a_task_result_committed_during_preparation() {
    let (store, active, id) = staged_call("Task").await;
    let round = store.tool_round(&id).await.unwrap().unwrap();
    let mut resume = active.clone();
    resume.run_id = crate::model::RunId::new("replacement");
    resume.action = RunAction::Resume {
        pending_tool_round: Some(crate::model::RecoveredToolRound {
            assistant: round.assistant,
            calls: round.calls,
            started_at_ms: round.created_at_ms,
            source_round: Some(id.clone()),
        }),
    };
    let commit = store
        .commit_tool_result(
            &active.conversation_id,
            &active.run_id,
            &id,
            ToolSettlement::Completed(&ToolResult {
                call_id: "read".into(),
                content: "real client result".into(),
                is_error: false,
                image: None,
            }),
        )
        .await
        .unwrap();
    let error = store.claim_run(&resume).await.unwrap_err();
    assert!(error.to_string().contains("pending Task changed"));
    let conversation = store
        .conversation(&active.conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(conversation.active_run_id, Some(active.run_id));
    assert_eq!(conversation.current_checkpoint_id, commit.checkpoint_id);
    let messages = store
        .load_checkpoint_messages(commit.checkpoint_id)
        .await
        .unwrap();
    assert!(
        matches!(&messages.last().unwrap().content, MessageContent::ToolResult(result)
        if !result.is_error && result.content == "real client result")
    );
}

#[tokio::test]
async fn real_error_matching_the_cancellation_message_is_not_retried() {
    let (store, prepared, round) = staged_call("Read").await;
    let commit = store
        .commit_tool_result(
            &prepared.conversation_id,
            &prepared.run_id,
            &round,
            ToolSettlement::Completed(&ToolResult {
                call_id: "read".into(),
                content: CANCELLED_TOOL_MESSAGE.into(),
                is_error: true,
                image: None,
            }),
        )
        .await
        .unwrap();
    assert_eq!(
        store
            .committed_tool_calls(&prepared.conversation_id, 123, None)
            .await
            .unwrap(),
        [(round, "read".into(), commit.checkpoint_id)]
    );
}

#[tokio::test]
async fn cancelled_call_never_restores_a_staged_success_card() {
    check_cancelled_call(super::CancelReason::UserStop).await;
}

#[tokio::test]
async fn unfinished_call_remains_eligible_for_resume_after_disconnect() {
    check_cancelled_call(super::CancelReason::Interrupted).await;
}

#[cfg(test)]
async fn check_cancelled_call(reason: super::CancelReason) {
    // The adapter staged the native card before the corresponding ToolResult command.
    let (store, prepared, round) = staged_call("Read").await;
    let (port, mut session, _handle) = super::channel(prepared.run_id.clone(), 1);
    let (outcome, checkpoint) = tokio::join!(
        cancel_tools(&store, &prepared, &port, &round, reason),
        async {
            let Some(RunEvent::MessagesCommitted(state)) = session.events.recv().await else {
                panic!("missing cancellation checkpoint");
            };
            state.barrier.complete(Ok(()));
            state.checkpoint_id
        }
    );
    outcome.unwrap();
    let recovered = store
        .committed_tool_calls(&prepared.conversation_id, 123, None)
        .await
        .unwrap();
    match reason {
        super::CancelReason::UserStop => {
            assert_eq!(recovered, [(round, "read".into(), checkpoint)])
        }
        super::CancelReason::Interrupted => assert!(recovered.is_empty()),
    }
    let messages = store.load_checkpoint_messages(checkpoint).await.unwrap();
    assert!(
        matches!(&messages.last().unwrap().content, MessageContent::ToolResult(result)
        if result.is_error && result.content == CANCELLED_TOOL_MESSAGE)
    );
    assert!(store
        .cursor_tool_completions(checkpoint)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn child_claim_committed_before_interruption_write_prevents_relaunch() {
    let (store, prepared, round) = staged_call("Task").await;
    // A child can finish claiming the Task while the parent is waiting for
    // the writer. No earlier read of the pool can observe that claim.
    let writer = store.writes.lock().await;
    let (port, mut session, _handle) = super::channel(prepared.run_id.clone(), 1);
    let cancel = cancel_tools(
        &store,
        &prepared,
        &port,
        &round,
        super::CancelReason::Interrupted,
    );
    tokio::pin!(cancel);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), &mut cancel)
            .await
            .is_err()
    );
    register_child(&store).await;
    drop(writer);
    let (outcome, checkpoint) = tokio::join!(cancel, async {
        let Some(RunEvent::MessagesCommitted(state)) = session.events.recv().await else {
            panic!("missing cancellation checkpoint")
        };
        state.barrier.complete(Ok(()));
        state.checkpoint_id
    });
    outcome.unwrap();
    assert_eq!(
        store
            .committed_tool_calls(&prepared.conversation_id, 123, None)
            .await
            .unwrap(),
        [(round.clone(), "read".into(), checkpoint)]
    );
    let messages = store.load_checkpoint_messages(checkpoint).await.unwrap();
    assert!(
        matches!(&messages.last().unwrap().content, MessageContent::ToolResult(result)
        if result.is_error && result.content.contains("Subagent ID: child"))
    );
    assert!(store
        .cursor_tool_completions(checkpoint)
        .await
        .unwrap()
        .is_empty());
}

#[cfg(test)]
async fn register_child(store: &Store) {
    sqlx::raw_sql(
        "INSERT INTO conversations(conversation_id,updated_at_ms) VALUES ('child',1);
         INSERT INTO conversation_checkpoints(conversation_id,state_digest,created_at_ms)
         VALUES ('child',zeroblob(32),1);
         INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,
                          parent_run_id,parent_tool_call_id,status,created_at_ms,updated_at_ms)
         SELECT 'child-run','child',checkpoint_id,checkpoint_id,'subagent','active','read','running',1,1
         FROM conversation_checkpoints WHERE conversation_id='child';",
    )
    .execute(store.pool()).await.unwrap();
}

#[cfg(test)]
async fn staged_takeover() -> (Store, PreparedRun, ToolRoundId) {
    let (store, mut resume, id) = staged_call("Task").await;
    register_child(&store).await;
    let round = store.tool_round(&id).await.unwrap().unwrap();
    resume.run_id = crate::model::RunId::new("replacement");
    resume.action = RunAction::Resume {
        pending_tool_round: Some(crate::model::RecoveredToolRound {
            assistant: round.assistant,
            calls: round.calls,
            started_at_ms: round.created_at_ms,
            source_round: Some(id.clone()),
        }),
    };
    (store, resume, id)
}

#[tokio::test]
async fn takeover_commits_the_launched_child_before_starting_another_round() {
    let (store, resume, id) = staged_takeover().await;
    // Nothing from the engine has run. A fresh reader must already see the
    // result on the active branch even if the process exits at this boundary.
    let claimed = store.claim_run(&resume).await.unwrap();
    let head = claimed.head_checkpoint_id;
    assert_eq!(
        store
            .committed_tool_calls(&resume.conversation_id, 123, None)
            .await
            .unwrap(),
        [(id, "read".into(), head)]
    );
    let messages = store.load_checkpoint_messages(head).await.unwrap();
    assert!(
        matches!(&messages.last().unwrap().content, MessageContent::ToolResult(result)
        if result.is_error && result.content.contains("Subagent ID: child"))
    );
    assert!(store
        .cursor_tool_completions(head)
        .await
        .unwrap()
        .is_empty());
    let saved = store
        .conversation(&resume.conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.current_checkpoint_id, head);
    assert_eq!(saved.active_run_id, Some(resume.run_id));
}

#[tokio::test]
async fn failed_takeover_rolls_back_the_child_result_and_old_owner_together() {
    let (store, resume, id) = staged_takeover().await;
    sqlx::query(
        "CREATE TRIGGER reject_takeover BEFORE INSERT ON runs WHEN NEW.run_id='replacement'
        BEGIN SELECT RAISE(ABORT, 'reject takeover'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let error = store.claim_run(&resume).await.unwrap_err();
    assert!(error.to_string().contains("reject takeover"));
    let saved = store
        .conversation(&resume.conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.current_checkpoint_id, resume.base_checkpoint_id);
    assert_eq!(saved.active_run_id.unwrap().as_str(), "active");
    assert!(store
        .tool_round(&id)
        .await
        .unwrap()
        .unwrap()
        .completed_call_ids
        .is_empty());
    sqlx::query("DROP TRIGGER reject_takeover")
        .execute(store.pool())
        .await
        .unwrap();
    store.claim_run(&resume).await.unwrap();
    assert_eq!(
        store
            .committed_tool_calls(&resume.conversation_id, 123, None)
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn fork_claim_during_disconnect_cleanup_does_not_lose_the_child() {
    let (store, active, id) = staged_call("Task").await;
    sqlx::query("UPDATE runs SET cursor_request_id='parent' WHERE run_id='active'")
        .execute(store.pool())
        .await
        .unwrap();
    let round = store.tool_round(&id).await.unwrap().unwrap();
    let interrupted = ToolResult {
        call_id: "read".into(),
        content: CANCELLED_TOOL_MESSAGE.into(),
        is_error: true,
        image: None,
    };
    let previous = store
        .commit_tool_result(
            &active.conversation_id,
            &active.run_id,
            &id,
            ToolSettlement::Interrupted(&interrupted),
        )
        .await
        .unwrap()
        .checkpoint_id;
    // The final cancellation checkpoint is waiting for its publication barrier.
    // finish_run has not cleared the active owner yet.
    assert_eq!(
        store.fork_source("parent", "read", "child").await.unwrap(),
        Some(id.clone())
    );
    register_child(&store).await;
    let source = store
        .recoverable_task_round(&active.conversation_id, 123)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(source.round_id, id);
    let mut resume = active.clone();
    resume.run_id = crate::model::RunId::new("replacement");
    resume.action = RunAction::Resume {
        pending_tool_round: Some(crate::model::RecoveredToolRound {
            assistant: round.assistant,
            calls: round.calls,
            started_at_ms: round.created_at_ms,
            source_round: Some(id),
        }),
    };
    let recovered = store.claim_run(&resume).await.unwrap();
    assert_eq!(recovered.recovered_task_ids, ["read"]);
    let new = store
        .load_checkpoint_messages(recovered.head_checkpoint_id)
        .await
        .unwrap();
    let old = store.load_checkpoint_messages(previous).await.unwrap();
    assert!(
        matches!(&old.last().unwrap().content, MessageContent::ToolResult(result)
        if result.is_error && result.content == CANCELLED_TOOL_MESSAGE)
    );
    assert!(
        matches!(&new.last().unwrap().content, MessageContent::ToolResult(result)
        if result.is_error && result.content.contains("Subagent ID: child"))
    );
    assert!(store
        .fork_source("parent", "read", "child")
        .await
        .unwrap()
        .is_none());
}
