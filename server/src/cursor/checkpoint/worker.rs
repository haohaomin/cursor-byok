//! Serializes checkpoint jobs and completes commit barriers.
use tokio::sync::{mpsc, oneshot};
use tokio_util::{sync::CancellationToken, task::AbortOnDropHandle};

use crate::{
    cursor::{
        checkpoint::PendingSteps, protocol::proto::agent::v1 as pb, transport::TransportHandle,
    },
    model::{CheckpointId, ToolRoundId},
    store::Store,
    Error, Result,
};

use super::CheckpointBuilder;

// The final answer is durable before Cursor acknowledges its Blobs. A
// follow-up can replace the output owner during that exchange.
#[derive(Clone, Default)]
pub(crate) struct TurnHandoff(std::sync::Arc<parking_lot::Mutex<Option<CheckpointId>>>);

impl TurnHandoff {
    pub(crate) fn take(&self) -> Option<CheckpointId> {
        self.0.lock().take()
    }
}

pub(crate) struct CheckpointJob {
    pub kind: CheckpointKind,
    pub presentation: PendingSteps,
    pub context_tokens: Option<u64>,
    pub ready: Option<oneshot::Sender<std::result::Result<(), String>>>,
}

pub(crate) enum CheckpointKind {
    ModelSystemPrompt(Option<crate::model::SystemPromptConfig>),
    AnswerBeforeInput(CheckpointId),
    Settled(CheckpointId),
    ToolStarted {
        round_id: ToolRoundId,
        stable_checkpoint_id: CheckpointId,
    },
    ToolSettled(CheckpointId),
    Final {
        checkpoint_id: CheckpointId,
        committed: TurnHandoff,
        result: oneshot::Sender<Result<FinalCheckpoints>>,
    },
    CompactionContext {
        max_tokens: u64,
        reply: oneshot::Sender<Option<String>>,
    },
    Compaction {
        checkpoint_id: CheckpointId,
        summary: String,
        committed: Option<TurnHandoff>,
        result: oneshot::Sender<Result<pb::ConversationStateStructure>>,
    },
}

pub(crate) struct FinalCheckpoints {
    pub staged: pb::ConversationStateStructure,
    pub settled: pb::ConversationStateStructure,
}

pub(crate) struct CheckpointWorker {
    pub jobs: mpsc::Sender<CheckpointJob>,
    pub failures: mpsc::Receiver<Error>,
    task: AbortOnDropHandle<()>,
    superseded: CancellationToken,
}

impl CheckpointWorker {
    pub fn spawn(
        store: Store,
        mut builder: CheckpointBuilder,
        handle: TransportHandle,
        mut mode: i32,
        superseded: CancellationToken,
    ) -> Self {
        let (jobs, mut receiver) = mpsc::channel::<CheckpointJob>(32);
        let (failures, failure_receiver) = mpsc::channel(1);
        let superseded = superseded.child_token();
        builder.sync.defer_sets(superseded.clone());
        let task = tokio::spawn(async move {
            let mut saved_answer = None;
            while let Some(job) = receiver.recv().await {
                let previous = saved_answer.take();
                builder.record_context_tokens(job.context_tokens);
                let presentation = job.presentation;
                // This job owns the accepted turn. A later queued input must
                // not change an earlier checkpoint still waiting on blob writes.
                if let Some(user) = presentation.next_users.last() {
                    mode = user.mode;
                }
                let ready = job.ready;
                let result = match job.kind {
                    CheckpointKind::ModelSystemPrompt(config) => {
                        builder.set_system_prompt(config);
                        Ok(())
                    }
                    CheckpointKind::Settled(checkpoint_id)
                    | CheckpointKind::ToolSettled(checkpoint_id) => {
                        publish_settled(
                            &store,
                            &mut builder,
                            &handle,
                            mode,
                            checkpoint_id,
                            &presentation,
                        )
                        .await
                    }
                    CheckpointKind::ToolStarted {
                        round_id,
                        stable_checkpoint_id,
                    } => {
                        publish_started(
                            &store,
                            &mut builder,
                            &handle,
                            mode,
                            round_id,
                            stable_checkpoint_id,
                            &presentation,
                        )
                        .await
                    }
                    CheckpointKind::AnswerBeforeInput(checkpoint_id) => {
                        // Save the reply locally. Its blobs travel with the next
                        // committed input, so the client cannot delay that write.
                        build_final(
                            &store,
                            &mut builder,
                            mode,
                            checkpoint_id,
                            &presentation,
                            previous,
                        )
                        .await
                        .map(|answer| saved_answer = Some((checkpoint_id, answer)))
                    }
                    CheckpointKind::Final {
                        checkpoint_id,
                        committed,
                        result,
                    } => {
                        let checkpoints = async {
                            let answer = build_final(
                                &store,
                                &mut builder,
                                mode,
                                checkpoint_id,
                                &presentation,
                                previous,
                            )
                            .await?;
                            *committed.0.lock() = Some(checkpoint_id);
                            builder.sync.publish_deferred().await?;
                            Ok(answer)
                        }
                        .await;
                        let _ = result.send(checkpoints);
                        Ok(())
                    }
                    CheckpointKind::CompactionContext { max_tokens, reply } => {
                        // Read the checklist after all earlier committed changes, including
                        // the initial projection of a resumed conversation.
                        let context = builder.compaction_context(max_tokens).await.unwrap_or_else(|error| {
                            tracing::warn!(%error, "omitting unavailable checklist from summary");
                            None
                        });
                        let _ = reply.send(context);
                        Ok(())
                    }
                    CheckpointKind::Compaction {
                        checkpoint_id,
                        summary,
                        committed,
                        result,
                    } => {
                        let checkpoint = async {
                            let messages = store.load_checkpoint_messages(checkpoint_id).await?;
                            let mut state = builder
                                .compacted(&messages, mode, &summary, &presentation)
                                .await?;
                            super::subagents::save(&store, checkpoint_id, &mut state).await?;
                            if let Some(committed) = committed {
                                *committed.0.lock() = Some(checkpoint_id);
                            }
                            builder.sync.publish_deferred().await?;
                            Ok(state)
                        }
                        .await;
                        let _ = result.send(checkpoint);
                        Ok(())
                    }
                };

                if let Err(error) = result {
                    if let Some(ready) = ready {
                        let _ = ready.send(Err(error.to_string()));
                    }
                    tracing::error!(%error, "failed to build or publish Cursor checkpoint");
                    let _ = failures.send(error).await;
                    break;
                }
                if let Some(ready) = ready {
                    let _ = ready.send(Ok(()));
                }
            }
        });
        Self {
            jobs,
            failures: failure_receiver,
            task: AbortOnDropHandle::new(task),
            superseded,
        }
    }

    /// Finish local projections already accepted from the core, including
    /// queued jobs. No further client acknowledgements can be required.
    pub async fn drain(self) -> Result<()> {
        self.superseded.cancel();
        drop(self.jobs);
        self.task
            .await
            .map_err(|error| Error::Store(format!("checkpoint worker stopped: {error}")))
    }
}

async fn publish_settled(
    store: &Store,
    builder: &mut CheckpointBuilder,
    handle: &TransportHandle,
    mode: i32,
    checkpoint_id: CheckpointId,
    presentation: &PendingSteps,
) -> Result<()> {
    let messages = store.load_checkpoint_messages(checkpoint_id).await?;
    let mut checkpoint = builder.settled(&messages, mode, presentation).await?;
    super::subagents::save(store, checkpoint_id, &mut checkpoint).await?;
    publish_turns(builder, handle, &checkpoint, presentation).await
}

async fn publish_started(
    store: &Store,
    builder: &mut CheckpointBuilder,
    handle: &TransportHandle,
    mode: i32,
    round_id: ToolRoundId,
    stable_checkpoint_id: CheckpointId,
    presentation: &PendingSteps,
) -> Result<()> {
    let round = store
        .tool_round(&round_id)
        .await?
        .ok_or_else(|| Error::Store(format!("checkpoint tool round not found: {round_id}")))?;
    let messages = store.load_checkpoint_messages(stable_checkpoint_id).await?;
    let mut checkpoint = builder
        .staged_tool_round(
            &messages,
            mode,
            &round.assistant,
            &round.calls,
            round.created_at_ms,
            presentation,
        )
        .await?;
    if round_id == ToolRoundId::resume(&round.run_id) {
        // The resumed turn already contains the original narration. Keep it
        // locally if the result commits before its next presentation is saved.
        // Only the wire checkpoint carries the still-dispatchable batch.
        let pending = std::mem::take(&mut checkpoint.pending_tool_calls);
        super::subagents::save(store, stable_checkpoint_id, &mut checkpoint).await?;
        checkpoint.pending_tool_calls = pending;
    } else {
        super::subagents::refresh(store, stable_checkpoint_id, &mut checkpoint).await?;
    }
    publish_turns(builder, handle, &checkpoint, presentation).await
}

async fn publish_turns(
    builder: &mut CheckpointBuilder,
    handle: &TransportHandle,
    checkpoint: &pb::ConversationStateStructure,
    presentation: &PendingSteps,
) -> Result<()> {
    // The client may disconnect on the very first notification. The local
    // state must already own every turn, including the preceding answer.
    for event in &presentation.announcements {
        if builder.sync.superseded() {
            break;
        }
        handle.announce_saved(event)?;
    }
    builder.sync.publish_deferred().await?;
    if builder.sync.superseded() {
        return Ok(());
    }
    builder.publish(handle, checkpoint).await
}

async fn build_final(
    store: &Store,
    builder: &mut CheckpointBuilder,
    mode: i32,
    checkpoint_id: CheckpointId,
    presentation: &PendingSteps,
    previous: Option<(CheckpointId, FinalCheckpoints)>,
) -> Result<FinalCheckpoints> {
    // A duplicate input produces no new checkpoint. Reuse the saved reply
    // instead of trying to stage it again against a shorter prefix.
    if let Some((_, answer)) = previous.filter(|(id, _)| *id == checkpoint_id) {
        return Ok(answer);
    }
    let messages = store.load_checkpoint_messages(checkpoint_id).await?;
    let (assistant, stable) = messages
        .split_last()
        .ok_or_else(|| Error::Store("final checkpoint contains no assistant".into()))?;
    let started_at_ms = crate::cursor::tools::runtime::now_ms();
    let mut staged = builder
        .staged_final(stable, mode, assistant, started_at_ms, presentation)
        .await?;
    let mut settled = builder
        .settled(&messages, mode, &PendingSteps::default())
        .await?;
    super::subagents::save(store, checkpoint_id, &mut settled).await?;
    super::subagents::preserve_recorded(&mut staged, &settled);
    Ok(FinalCheckpoints { staged, settled })
}

#[tokio::test]
async fn handoff_drains_queued_local_writes_without_publishing_to_the_old_connection() {
    use crate::{
        cursor::{
            services::{blob_sync::BlobSynchronizer, observability::CursorTraceService},
            transport::OutputHub,
        },
        model::{CanonicalMessage, ConversationId, Origin, Role},
    };
    use prost::Message;
    use std::time::Duration;

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation = ConversationId::new("handoff");
    let first = store.ensure_conversation(&conversation).await.unwrap();
    let second = store
        .import_checkpoint(
            &conversation,
            &[CanonicalMessage::text(
                "user",
                Role::User,
                Origin::User,
                "hello",
            )],
        )
        .await
        .unwrap();
    let (commands, _receiver) = mpsc::channel(1);
    let handle = TransportHandle::new(
        "old".into(),
        commands,
        std::sync::Arc::new(OutputHub::default()),
        CursorTraceService::new(store.clone()).recorder("old"),
    );
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("old".into(), store.clone(), handle.clone());
    let builder = CheckpointBuilder::new(store.clone(), sync, None);
    let blocked = store.writes.lock().await;
    let worker = CheckpointWorker::spawn(
        store.clone(),
        builder,
        handle,
        pb::AgentMode::Agent as i32,
        CancellationToken::new(),
    );
    for id in [first, second] {
        worker
            .jobs
            .send(CheckpointJob {
                kind: CheckpointKind::Settled(id),
                presentation: PendingSteps::default(),
                context_tokens: None,
                ready: None,
            })
            .await
            .unwrap();
    }
    let mut draining = std::pin::pin!(worker.drain());
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut draining)
            .await
            .is_err()
    );
    drop(blocked);
    tokio::time::timeout(Duration::from_secs(5), draining)
        .await
        .unwrap()
        .unwrap();
    for id in [first, second] {
        let bytes = store
            .cursor_checkpoint(id)
            .await
            .unwrap()
            .expect("lost queued checkpoint");
        let state = pb::ConversationStateStructure::decode(bytes.as_slice()).unwrap();
        assert_eq!(state.mode, Some(pb::AgentMode::Agent as i32));
    }
    assert!(output.try_recv().is_err());
}
