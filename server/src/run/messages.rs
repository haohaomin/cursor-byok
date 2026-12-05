//! Commits runtime messages once and acknowledges their delivery result.

use tokio_util::sync::CancellationToken;

use crate::{
    model::{CanonicalMessage, CheckpointId, Origin, PreparedRun, Role},
    store::Store,
    Error,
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
        if batch
            .messages
            .iter()
            .any(|message| message.runtime_event_id.is_none() && !is_context(message))
        {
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
        // Context and user messages are already durable together. Publish their
        // checkpoint before acknowledging delivery or calling the model again.
        for event_id in inserted
            .iter()
            .filter_map(|message| message.runtime_event_id.clone())
        {
            let (barrier, ready) = CommitBarrier::before_continue();
            emit(
                client,
                RunEvent::MessagesCommitted(MessagesCommitted {
                    checkpoint_id: checkpoint,
                    tool_round_version: 0,
                    cause: CommitCause::RuntimeEvent { event_id },
                    barrier,
                }),
            )
            .await
            .map_err(|_| client_failure())?;
            wait_for_state_ready(ready, cancellation).await?;
        }
        let _ = batch.result.send(if batch_inserted {
            CommandResult::Applied
        } else {
            CommandResult::Duplicate
        });
    }
    Ok((checkpoint, inserted_any))
}

pub(super) fn drain_accepted(client: &mut RunPort) -> Result<Vec<MessageBatch>, RunOutcome> {
    let mut messages = Vec::new();
    loop {
        match client.commands.try_recv() {
            Ok(RunCommand::InsertMessages(batch) | RunCommand::BreakMessages(batch)) => {
                messages.push(batch);
            }
            Ok(RunCommand::Cancel) => return Err(RunOutcome::Cancelled),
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
    let additions = additions(history, messages)?;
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

fn is_context(message: &CanonicalMessage) -> bool {
    message.message_id.starts_with("request-context:")
        && message.origin == Origin::Prompt
        && message.role == Role::User
}

fn additions(
    mut history: Vec<CanonicalMessage>,
    messages: &[CanonicalMessage],
) -> crate::Result<Vec<CanonicalMessage>> {
    let mut additions = Vec::new();
    for message in messages {
        if let Some(existing) = history.iter().find(|previous| {
            previous.message_id == message.message_id
                || message.runtime_event_id.is_some()
                    && previous.runtime_event_id == message.runtime_event_id
        }) {
            if existing != message {
                return Err(Error::Store(format!(
                    "message id or runtime event reused with different content: {}",
                    message.message_id
                )));
            }
            continue;
        }
        if is_context(message) {
            let owner = message
                .message_id
                .strip_prefix("request-context:")
                .expect("context prefix");
            // If this context was originally identical and omitted, a delayed
            // replay of its user event must not resurrect it after a newer one.
            if history
                .iter()
                .any(|previous| previous.runtime_event_id.as_deref() == Some(owner))
                || history
                    .iter()
                    .rev()
                    .find(|previous| is_context(previous))
                    .is_some_and(|previous| previous.content == message.content)
            {
                continue;
            }
        }
        history.push(message.clone());
        additions.push(message.clone());
    }
    Ok(additions)
}
