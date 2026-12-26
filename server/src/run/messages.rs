//! Commits runtime messages once and acknowledges their delivery result.

use tokio_util::sync::CancellationToken;

use crate::{
    model::{is_context, message_additions, CanonicalMessage, CheckpointId, PreparedRun},
    store::Store,
};

use super::{
    engine::{client_failure, emit, wait_for_state_ready},
    CommandResult, CommitBarrier, CommitCause, MessageBatch, MessagesCommitted, RunCommand,
    RunEvent, RunFailure, RunOutcome, RunPort,
};

#[cfg(test)]
#[path = "messages_tests.rs"]
mod tests;

pub(super) async fn append_batches(
    store: &Store,
    prepared: &PreparedRun,
    client: &mut RunPort,
    cancellation: &CancellationToken,
    mut checkpoint: CheckpointId,
    batches: Vec<MessageBatch>,
) -> Result<(CheckpointId, bool), RunOutcome> {
    let mut inserted_any = false;
    for batch in batches {
        if !has_event_identity(&batch.event_id, &batch.messages) {
            return Err(RunOutcome::Failed(RunFailure::Protocol(
                "runtime message has no event identity".into(),
            )));
        }
        let (next, inserted) = append(store, prepared, checkpoint, &batch.messages)
            .await
            .map_err(|error| RunOutcome::Failed(error.into()))?;
        checkpoint = next;
        let batch_inserted = !inserted.is_empty();
        inserted_any |= batch_inserted;
        // A single commit must not expose checkpoints containing only some
        // of its visible turns. Acknowledge the whole batch after publication.
        let event_ids: Vec<_> = inserted
            .into_iter()
            .filter_map(|message| message.runtime_event_id)
            .collect();
        if !event_ids.is_empty() {
            publish(client, cancellation, checkpoint, event_ids).await?;
        }
        let _ = batch.result.send(if batch_inserted {
            CommandResult::Applied
        } else {
            CommandResult::Duplicate
        });
    }
    Ok((checkpoint, inserted_any))
}

pub(super) async fn receive_reports(
    store: &Store,
    prepared: &PreparedRun,
    client: &mut RunPort,
    cancellation: &CancellationToken,
    checkpoint: CheckpointId,
) -> Result<Option<CheckpointId>, RunOutcome> {
    let reports = store
        .receive_cli_reports(&prepared.conversation_id, &prepared.run_id, checkpoint)
        .await
        .map_err(|error| RunOutcome::Failed(error.into()))?;
    let Some((next, last)) = reports else {
        return Ok(None);
    };
    // All reports in the batch share one checkpoint. No client injection receipts.
    publish(client, cancellation, next, vec![last]).await?;
    Ok(Some(next))
}

async fn publish(
    client: &mut RunPort,
    cancellation: &CancellationToken,
    checkpoint: CheckpointId,
    event_ids: Vec<String>,
) -> Result<(), RunOutcome> {
    let (barrier, ready) = CommitBarrier::before_continue();
    emit(
        client,
        RunEvent::MessagesCommitted(MessagesCommitted {
            checkpoint_id: checkpoint,
            tool_round_version: 0,
            cause: CommitCause::RuntimeEvents(event_ids),
            barrier,
        }),
    )
    .await
    .map_err(|_| client_failure())?;
    wait_for_state_ready(ready, cancellation).await?;
    Ok(())
}

fn has_event_identity(event_id: &str, messages: &[CanonicalMessage]) -> bool {
    // Imported history can only precede the runtime event that owns it.
    // It never emits its own commit barrier or delivery acknowledgement.
    let mut unowned = messages
        .iter()
        .filter(|m| m.runtime_event_id.is_none() && !is_context(m));
    let Some(first) = unowned.next() else {
        return true;
    };
    if messages.last().and_then(|m| m.runtime_event_id.as_deref()) != Some(event_id) {
        return false;
    }
    let prefix = crate::store::trailing_history_prefix(event_id);
    first.message_id.starts_with(&prefix) && unowned.all(|m| m.message_id.starts_with(&prefix))
}

pub(super) fn drain_accepted(client: &mut RunPort) -> Result<Vec<MessageBatch>, RunOutcome> {
    let mut messages = Vec::new();
    loop {
        match client.commands.try_recv() {
            Ok(RunCommand::InsertMessages(batch) | RunCommand::BreakMessages(batch)) => {
                messages.push(batch);
            }
            Ok(RunCommand::Cancel(_)) => return Err(RunOutcome::Cancelled),
            Ok(RunCommand::ToolResult(_)) => {}
            Err(tokio::sync::mpsc::error::TryRecvError::Empty) => return Ok(messages),
            Err(tokio::sync::mpsc::error::TryRecvError::Disconnected) => {
                return Err(client_failure())
            }
        }
    }
}

/// Applies the same commit-time dedupe to live delivery and queued Run startup.
pub(super) async fn append(
    store: &Store,
    prepared: &PreparedRun,
    checkpoint: CheckpointId,
    messages: &[CanonicalMessage],
) -> crate::Result<(CheckpointId, Vec<CanonicalMessage>)> {
    let history = store.load_checkpoint_messages(checkpoint).await?;
    let additions = message_additions(history, messages)?;
    if additions.is_empty() {
        return Ok((checkpoint, additions));
    }
    let next = store
        .append_checkpoint(
            &prepared.conversation_id,
            &prepared.run_id,
            checkpoint,
            &additions,
        )
        .await?;
    Ok((next, additions))
}
