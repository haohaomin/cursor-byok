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
        if let Some(bytes) = self.store.cursor_checkpoint(checkpoint_id).await? {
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
            self.base.turns = state.turns;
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
    let missing = MissingBlobs::new(store, sync, supplied);
    missing.presentation(state).await?;
    for raw in &state.root_prompt_messages_json {
        missing.publish(raw).await?;
    }
    Ok(())
}

struct MissingBlobs<'a> {
    store: &'a Store,
    sync: &'a BlobSynchronizer,
    known: HashSet<&'a [u8]>,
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
        Self { store, sync, known }
    }

    async fn publish(&self, raw: &[u8]) -> Result<()> {
        if !raw.is_empty() && !self.known.contains(raw) {
            self.sync
                .publish_if_stored(&BlobId::from_bytes(raw)?)
                .await?;
        }
        Ok(())
    }

    async fn presentation(&self, state: &pb::ConversationStateStructure) -> Result<()> {
        for raw in files(state)
            .chain(&state.todos)
            .chain(&state.plan)
            .chain(&state.summary)
        {
            self.publish(raw).await?;
        }
        for raw in &state.turns {
            if !self.known.contains(raw.as_slice()) {
                self.publish_turn(&BlobId::from_bytes(raw)?).await?;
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
                    self.publish(child).await?;
                }
                self.sync.ensure_set(&id, &bytes).await?;
            }
        }
        Ok(())
    }

    // Follow only references visible to Cursor. Storage edges also retain
    // intermediate file snapshots that are not part of the selected Review.
    async fn publish_turn(&self, id: &BlobId) -> Result<()> {
        use pb::conversation_turn_structure::Turn;
        let Some(bytes) = self.store.get_blob(id).await? else {
            // An imported checkpoint can contain IDs owned only by Cursor.
            return Ok(());
        };
        match pb::ConversationTurnStructure::decode(bytes.as_slice())?.turn {
            Some(Turn::AgentConversationTurn(turn)) => {
                self.sync
                    .publish_if_stored(&BlobId::from_bytes(&turn.user_message)?)
                    .await?;
                for raw in &turn.steps {
                    self.publish_step(&BlobId::from_bytes(raw)?).await?;
                }
            }
            Some(Turn::ShellConversationTurn(turn)) => {
                for raw in [turn.shell_command, turn.shell_output] {
                    if !raw.is_empty() {
                        self.sync
                            .publish_if_stored(&BlobId::from_bytes(&raw)?)
                            .await?;
                    }
                }
            }
            None => {}
        }
        self.sync.ensure_set(id, &bytes).await
    }

    async fn publish_step(&self, id: &BlobId) -> Result<()> {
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
        self.sync.ensure_set(id, &bytes).await
    }
}
