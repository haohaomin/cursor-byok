//! Restores native presentation blobs before publishing a locally recovered checkpoint.
use std::collections::HashSet;

use prost::Message;

use super::{turns::read_image_edge, CheckpointBuilder};
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        services::blob_sync::{BlobReceipt, BlobSynchronizer, MAX_BATCH_BLOBS, MAX_BATCH_BYTES},
    },
    model::CheckpointId,
    store::{BlobId, Store},
    Result,
};

impl CheckpointBuilder {
    /// A retry can arrive with an unrelated wire branch. Replace all of it,
    /// including stable roots, before appending the retried user turn.
    pub(crate) async fn select_input_branch(&mut self, id: CheckpointId) -> Result<()> {
        let state = self
            .store
            .cursor_checkpoint(id)
            .await?
            .map(|bytes| pb::ConversationStateStructure::decode(bytes.as_slice()))
            .transpose()?
            .unwrap_or_default();
        publish_missing(&self.store, &self.sync, Some(&self.base), &state).await?;
        self.base = state;
        self.file_baselines = Default::default();
        self.restore_completed_tools(id).await
    }

    /// Restore only the selected branch. A local ID is not proof that the
    /// current connection ever received the underlying presentation bytes.
    pub(crate) async fn restore_local_presentation(
        &mut self,
        checkpoint_id: CheckpointId,
    ) -> Result<()> {
        super::summary::recover_archives(&self.store, checkpoint_id).await?;
        if let Some((source, bytes)) = self.store.cursor_checkpoint_source(checkpoint_id).await? {
            let state = pb::ConversationStateStructure::decode(bytes.as_slice())?;
            MissingBlobs::new(&self.store, &self.sync, Some(&self.base))
                .presentation(&state)
                .await?;
            self.local_archive_roots = state
                .root_prompt_messages_json
                .iter()
                .skip(1)
                .map(|raw| BlobId::from_bytes(raw))
                .collect::<Result<_>>()?;
            self.base.file_states_v2 = state.file_states_v2;
            self.file_baselines = Default::default();
            self.base.todos = state.todos;
            self.base.plan = state.plan;
            // Never roll a validated staged turn back to its pre-tool ancestor.
            if source == checkpoint_id
                || self.base.pending_tool_calls.is_empty()
                || !super::same_turn(&self.store, &state.turns, &self.base.turns).await?
            {
                self.base.turns = state.turns;
                self.base.recent_user_message_ids = state.recent_user_message_ids;
                self.base.recent_user_message_ids_older_turn_count =
                    state.recent_user_message_ids_older_turn_count;
            }
            self.base.read_paths = state.read_paths;
            self.base.summary = state.summary;
            self.base.summary_archive = state.summary_archive;
            self.base.summary_archives = state.summary_archives;
            self.base.self_summary_count = state.self_summary_count;
            // Restore the tasks belonging to these turns. The notification
            // overlay only preserves finished runs and attention updates.
            for (id, metadata) in state.subagent_states {
                self.base.subagent_states.entry(id).or_insert(metadata);
            }
            for (id, run) in state.subagent_runs_by_parent_tool_call_id {
                self.base
                    .subagent_runs_by_parent_tool_call_id
                    .entry(id)
                    .or_insert(run);
            }
            if state.is_root_project_conversation == Some(true) {
                self.base.is_root_project_conversation = Some(true);
            }
        }
        self.restore_completed_tools(checkpoint_id).await
    }
}

/// The old output worker can finish local writes without sending every Blob.
/// Restore the precise checkpoint it saved, including late child updates.
pub(crate) async fn resume_final(
    store: &Store,
    sync: &BlobSynchronizer,
    supplied: Option<&pb::ConversationStateStructure>,
    id: CheckpointId,
) -> Result<pb::ConversationStateStructure> {
    let (_, bytes) = store
        .cursor_checkpoint_source(id)
        .await?
        .filter(|(source, _)| *source == id)
        .ok_or_else(|| crate::Error::Store(format!("missing final Cursor checkpoint {id}")))?;
    let state = pb::ConversationStateStructure::decode(bytes.as_slice())?;
    publish_missing(store, sync, supplied, &state).await?;
    Ok(state)
}

/// A full local checkpoint can also refer to unchanged roots and archived
/// messages. Compare with what arrived over the wire, before server selection.
pub(crate) async fn publish_missing(
    store: &Store,
    sync: &BlobSynchronizer,
    supplied: Option<&pb::ConversationStateStructure>,
    state: &pb::ConversationStateStructure,
) -> Result<()> {
    let mut missing = MissingBlobs::new(store, sync, supplied);
    missing.presentation(state).await?;
    for raw in &state.root_prompt_messages_json {
        missing.queue_stored(raw).await?;
    }
    missing.publish_ready().await
}

struct MissingBlobs<'a> {
    store: &'a Store,
    sync: &'a BlobSynchronizer,
    known: HashSet<&'a [u8]>,
    ready: Vec<(BlobId, Vec<u8>)>,
    parents: Vec<(BlobId, Vec<u8>)>,
    complete: bool,
}

impl<'a> MissingBlobs<'a> {
    fn new(
        store: &'a Store,
        sync: &'a BlobSynchronizer,
        supplied: Option<&'a pb::ConversationStateStructure>,
    ) -> Self {
        let known = supplied
            .into_iter()
            .flat_map(pb::ConversationStateStructure::blob_references)
            .collect();
        Self {
            store,
            sync,
            known,
            ready: Vec::new(),
            parents: Vec::new(),
            complete: true,
        }
    }

    async fn queue_stored(&mut self, raw: &[u8]) -> Result<()> {
        if !raw.is_empty() && !self.known.contains(raw) {
            let id = BlobId::from_bytes(raw)?;
            // Archives and active roots can name the same message. Check
            // before fetching the payload, including within the current batch.
            if self.queued(&id) || self.sync.client_has(&id) {
                return Ok(());
            }
            if let Some(bytes) = self.store.claim_cached_blob(&id).await? {
                self.queue(id, bytes, false).await?;
            } else {
                self.complete = false;
            }
        }
        Ok(())
    }

    fn queued(&self, id: &BlobId) -> bool {
        self.ready
            .iter()
            .chain(&self.parents)
            .any(|(prior, _)| prior == id)
    }

    // Reserve space for the next batch's parents in the same byte budget.
    // A single oversized payload travels alone.
    async fn queue(&mut self, id: BlobId, bytes: Vec<u8>, after_children: bool) -> Result<()> {
        if self.queued(&id) {
            return Ok(());
        }
        while !self.ready.is_empty() {
            let buffered: usize = self
                .ready
                .iter()
                .chain(&self.parents)
                .map(|(_, data)| data.len())
                .sum();
            if self.ready.len() < MAX_BATCH_BLOBS
                && self.parents.len() < MAX_BATCH_BLOBS
                && buffered + bytes.len() <= MAX_BATCH_BYTES
            {
                break;
            }
            self.publish_ready().await?;
        }
        if after_children && !self.ready.is_empty() {
            self.parents.push((id, bytes));
        } else {
            self.ready.push((id, bytes));
        }
        Ok(())
    }

    // A turn or archive only references its own children. Their receipts
    // release the parent to travel with the next independent children.
    async fn publish_ready(&mut self) -> Result<()> {
        self.sync.publish_batch(&self.ready).await?;
        self.ready.clear();
        std::mem::swap(&mut self.ready, &mut self.parents);
        Ok(())
    }

    async fn presentation(&mut self, state: &pb::ConversationStateStructure) -> Result<()> {
        // Different files are independent. A cancelled or rejected Review
        // must not release the next version or any dependent cards.
        for file in state.file_states_v2.values() {
            if let Some(raw) = &file.initial_content {
                self.queue_stored(raw).await?;
            }
        }
        self.publish_ready().await?;
        for file in state.file_states_v2.values() {
            if let Some(raw) = &file.content {
                self.queue_stored(raw).await?;
            }
        }
        self.publish_ready().await?;
        for raw in state.todos.iter().chain(&state.plan).chain(&state.summary) {
            self.queue_stored(raw).await?;
        }
        let mut recovered = Vec::new();
        for raw in &state.turns {
            if self.known.contains(raw.as_slice()) {
                continue;
            }
            let id = BlobId::from_bytes(raw)?;
            if !self.sync.recovered(&id, BlobReceipt::Turn) {
                self.queue_turn(id.clone()).await?;
                recovered.push((id, BlobReceipt::Turn));
            }
        }
        self.publish_ready().await?;
        let legacy = state
            .summary_archive
            .as_ref()
            .filter(|id| !state.summary_archives.contains(id));
        for raw in state.summary_archives.iter().chain(legacy) {
            if self.known.contains(raw.as_slice()) {
                continue;
            }
            let id = BlobId::from_bytes(raw)?;
            if self.sync.recovered(&id, BlobReceipt::Archive) {
                continue;
            }
            if let Some(bytes) = self.store.get_blob(&id).await? {
                let archive = pb::ConversationSummaryArchive::decode(bytes.as_slice())?;
                for child in archive
                    .summarized_messages
                    .iter()
                    .chain([&archive.summary_message])
                {
                    self.queue_stored(child).await?;
                }
                self.queue(id.clone(), bytes, true).await?;
                recovered.push((id, BlobReceipt::Archive));
            }
        }
        // A failed batch or a missing child must leave recovery retryable.
        self.flush().await?;
        if self.complete {
            self.sync.remember_recovered(recovered);
        }
        Ok(())
    }

    async fn flush(&mut self) -> Result<()> {
        while !self.ready.is_empty() {
            self.publish_ready().await?;
        }
        Ok(())
    }

    async fn queue_user(&mut self, raw: &[u8]) -> Result<()> {
        if raw.is_empty() {
            return Ok(());
        }
        let user = BlobId::from_bytes(raw)?;
        // A prefetched message proves nothing about its attachments. Follow
        // only verified edges and deduplicate each payload in queue_stored.
        let attachments = self
            .store
            .blob_children(&user, super::turns::USER_ATTACHMENT)
            .await?;
        if !attachments.is_empty() {
            for child in attachments {
                self.queue_stored(child.as_bytes()).await?;
            }
            self.flush().await?;
        }
        self.queue_stored(raw).await
    }

    // Follow only references visible to Cursor. Storage edges also retain
    // intermediate file snapshots that are not part of the selected Review.
    async fn queue_turn(&mut self, id: BlobId) -> Result<()> {
        use pb::conversation_turn_structure::Turn;
        let Some(bytes) = self.store.get_blob(&id).await? else {
            // An imported checkpoint can contain IDs owned only by Cursor.
            self.complete = false;
            return Ok(());
        };
        match pb::ConversationTurnStructure::decode(bytes.as_slice())?.turn {
            Some(Turn::AgentConversationTurn(turn)) => {
                self.queue_user(&turn.user_message).await?;
                for raw in &turn.steps {
                    self.publish_step(&BlobId::from_bytes(raw)?).await?;
                }
            }
            Some(Turn::ShellConversationTurn(turn)) => {
                for raw in [turn.shell_command, turn.shell_output] {
                    self.queue_stored(&raw).await?;
                }
            }
            None => {}
        }
        self.queue(id, bytes, true).await
    }

    async fn publish_step(&mut self, id: &BlobId) -> Result<()> {
        let Some(bytes) = self.store.get_blob(id).await? else {
            self.complete = false;
            return Ok(());
        };
        if let Some(pb::conversation_step::Message::ToolCall(call)) =
            pb::ConversationStep::decode(bytes.as_slice())?.message
        {
            if let Some(image) = read_image_edge(&call)? {
                self.complete &= self.sync.publish_if_stored(&image.child).await?;
            }
        }
        self.queue(id.clone(), bytes, false).await
    }
}
