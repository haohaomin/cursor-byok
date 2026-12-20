//! Restores native presentation blobs before publishing a locally recovered checkpoint.
use std::collections::HashSet;

use prost::Message;

use super::{turns::read_image_edge, CheckpointBuilder};
use crate::{
    cursor::{protocol::proto::agent::v1 as pb, services::blob_sync::BlobSynchronizer},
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
    missing.flush().await
}

struct MissingBlobs<'a> {
    store: &'a Store,
    sync: &'a BlobSynchronizer,
    known: HashSet<&'a [u8]>,
    pending: Vec<(BlobId, Vec<u8>)>,
}

fn files(state: &pb::ConversationStateStructure) -> impl Iterator<Item = &Vec<u8>> {
    state
        .file_states_v2
        .values()
        .flat_map(|file| file.initial_content.iter().chain(&file.content))
}

impl<'a> MissingBlobs<'a> {
    fn new(
        store: &'a Store,
        sync: &'a BlobSynchronizer,
        supplied: Option<&'a pb::ConversationStateStructure>,
    ) -> Self {
        let known = supplied
            .into_iter()
            .flat_map(|state| {
                files(state)
                    .chain(&state.todos)
                    .chain(&state.turns)
                    .chain(&state.root_prompt_messages_json)
                    .chain(&state.plan)
                    .chain(&state.summary)
                    .chain(&state.summary_archive)
                    .chain(&state.summary_archives)
            })
            .map(Vec::as_slice)
            .collect();
        Self {
            store,
            sync,
            known,
            pending: Vec::new(),
        }
    }

    async fn queue_stored(&mut self, raw: &[u8]) -> Result<()> {
        if !raw.is_empty() && !self.known.contains(raw) {
            let id = BlobId::from_bytes(raw)?;
            if let Some(bytes) = self.store.get_blob(&id).await? {
                self.queue(id, bytes).await?;
            }
        }
        Ok(())
    }

    // Bound both round trips and buffered payloads. A large single blob travels alone.
    async fn queue(&mut self, id: BlobId, bytes: Vec<u8>) -> Result<()> {
        if self.pending.iter().any(|(prior, _)| *prior == id) {
            return Ok(());
        }
        let size = self
            .pending
            .iter()
            .map(|(_, data)| data.len())
            .sum::<usize>();
        if self.pending.len() == 8 || size + bytes.len() > 4 * 1024 * 1024 {
            self.flush().await?;
        }
        self.pending.push((id, bytes));
        Ok(())
    }

    async fn flush(&mut self) -> Result<()> {
        self.sync.publish_batch(&self.pending).await?;
        self.pending.clear();
        Ok(())
    }

    async fn presentation(&mut self, state: &pb::ConversationStateStructure) -> Result<()> {
        // Review may be cancelled at either file snapshot. Wait for its
        // receipt before sending the next version or any dependent card.
        for raw in files(state) {
            if !raw.is_empty() && !self.known.contains(raw.as_slice()) {
                self.sync
                    .publish_if_stored(&BlobId::from_bytes(raw)?)
                    .await?;
            }
        }
        for raw in state.todos.iter().chain(&state.plan).chain(&state.summary) {
            self.queue_stored(raw).await?;
        }
        for raw in &state.turns {
            if !self.known.contains(raw.as_slice()) {
                self.queue_turn(BlobId::from_bytes(raw)?).await?;
            }
        }
        let legacy = state
            .summary_archive
            .as_ref()
            .filter(|id| !state.summary_archives.contains(id));
        for raw in state.summary_archives.iter().chain(legacy) {
            if self.known.contains(raw.as_slice()) {
                continue;
            }
            let id = BlobId::from_bytes(raw)?;
            if let Some(bytes) = self.store.get_blob(&id).await? {
                let archive = pb::ConversationSummaryArchive::decode(bytes.as_slice())?;
                for child in archive
                    .summarized_messages
                    .iter()
                    .chain([&archive.summary_message])
                {
                    self.queue_stored(child).await?;
                }
                self.flush().await?;
                self.queue(id, bytes).await?;
            }
        }
        self.flush().await
    }

    // Follow only references visible to Cursor. Storage edges also retain
    // intermediate file snapshots that are not part of the selected Review.
    async fn queue_turn(&mut self, id: BlobId) -> Result<()> {
        use pb::conversation_turn_structure::Turn;
        let Some(bytes) = self.store.get_blob(&id).await? else {
            // An imported checkpoint can contain IDs owned only by Cursor.
            return Ok(());
        };
        match pb::ConversationTurnStructure::decode(bytes.as_slice())?.turn {
            Some(Turn::AgentConversationTurn(turn)) => {
                self.queue_stored(&turn.user_message).await?;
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
        // Wait for this turn's children. Its own receipt can share the next
        // batch with independent steps or archive messages.
        self.flush().await?;
        self.queue(id, bytes).await
    }

    async fn publish_step(&mut self, id: &BlobId) -> Result<()> {
        let Some(bytes) = self.store.get_blob(id).await? else {
            return Ok(());
        };
        if let Some(pb::conversation_step::Message::ToolCall(call)) =
            pb::ConversationStep::decode(bytes.as_slice())?.message
        {
            if let Some(image) = read_image_edge(&call)? {
                self.sync.publish_if_stored(&image.child).await?;
            }
        }
        self.queue(id.clone(), bytes).await
    }
}
