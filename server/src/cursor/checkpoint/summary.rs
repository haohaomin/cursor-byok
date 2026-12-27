//! Builds compacted checkpoint summary state.
use prost::Message;

use crate::{
    cursor::{
        checkpoint::{messages, PendingSteps},
        protocol::proto::agent::v1 as pb,
        services::blob_sync::BlobSynchronizer,
    },
    model::{
        estimate_context_tokens, project_messages, CanonicalMessage, CheckpointId, PromptSpec,
    },
    store::{BlobEdge, BlobId, Store},
    Error, Result,
};

use super::CheckpointBuilder;

impl CheckpointBuilder {
    /// A committed tool or answer can outlive its Cursor checkpoint. Complete
    /// this branch before replacement so a second interruption can still
    /// recover the archive, cards and Review from compacted_from.
    pub(crate) async fn complete_summary_source(
        &mut self,
        checkpoint: CheckpointId,
        history: &[CanonicalMessage],
    ) -> Result<()> {
        let published = self.local_archive_roots.len();
        if history.len() <= published {
            return Ok(());
        }
        // A parallel tool round may project to fewer roots than messages.
        let roots = crate::model::project_checkpoint_messages(history)?;
        if roots.len() <= published {
            return Ok(());
        }
        let mut source = self
            .store
            .cursor_checkpoint(checkpoint)
            .await?
            .map(|bytes| pb::ConversationStateStructure::decode(bytes.as_slice()))
            .transpose()?
            .unwrap_or_default();
        if source.root_prompt_messages_json.is_empty() {
            for data in messages::stable_messages(&self.effective_instructions(), &[], &self.model)?
            {
                source
                    .root_prompt_messages_json
                    .push(self.store.put_blob(&data, &[]).await?.as_bytes().to_vec());
            }
        }
        // Keep the published IDs, including the original model's reasoning.
        for root in &roots[published..] {
            let data = messages::stable_message(root, &self.model)?;
            let id = self.store.put_blob(&data, &[]).await?;
            source
                .root_prompt_messages_json
                .push(id.as_bytes().to_vec());
            self.local_archive_roots.push(id);
        }
        drop(roots);
        self.record_derived_state(history).await?;
        source.todos.clone_from(&self.base.todos);
        source.plan.clone_from(&self.base.plan);
        source.turns.clone_from(&self.base.turns);
        source.file_states_v2.clone_from(&self.base.file_states_v2);
        source.read_paths.clone_from(&self.base.read_paths);
        source
            .recent_user_message_ids
            .clone_from(&self.base.recent_user_message_ids);
        source.recent_user_message_ids_older_turn_count =
            self.base.recent_user_message_ids_older_turn_count;
        source
            .subagent_states
            .clone_from(&self.base.subagent_states);
        source
            .subagent_runs_by_parent_tool_call_id
            .clone_from(&self.base.subagent_runs_by_parent_tool_call_id);
        source.pending_tool_calls.clear();
        source.token_details = None;
        super::subagents::save(&self.store, checkpoint, &mut source).await
    }

    pub async fn compacted(
        &mut self,
        messages: &[CanonicalMessage],
        mode: i32,
        summary: &str,
        presentation: &PendingSteps,
    ) -> Result<pb::ConversationStateStructure> {
        // A tool round may already have advanced the stable prefix. Otherwise
        // archive the supplied roots, or deliver the selected local snapshot's
        // dependencies before exposing the archive on a fresh connection.
        let summarized = if let Some(roots) = &self.roots {
            roots.ids.iter().skip(1).cloned().collect()
        } else if self.base.root_prompt_messages_json.is_empty() {
            self.deliver_archive_roots().await?
        } else {
            self.base
                .root_prompt_messages_json
                .iter()
                .skip(1)
                .map(|id| BlobId::from_bytes(id))
                .collect::<Result<_>>()?
        };
        let root_ids = self.replace_roots(messages).await?;
        // Automatic summaries can precede retained inputs. Align from the
        // end so the optional system root never shifts the selected message.
        let summary_message = messages
            .iter()
            .rev()
            .zip(root_ids.iter().rev())
            .find(|(message, _)| message.is_summary())
            .map(|(_, id)| id.clone())
            .ok_or_else(|| Error::Protocol("compaction produced no summary root".into()))?;

        record_archive(
            &self.store,
            Some(&self.sync),
            &mut self.base,
            summary,
            summarized,
            summary_message,
        )
        .await?;
        let turn_ids = self.project_turns(mode, presentation).await?;

        for path in &presentation.read_paths {
            if !self.base.read_paths.contains(path) {
                self.base.read_paths.push(path.clone());
            }
        }
        self.base.root_prompt_messages_json =
            root_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        self.base.turns = turn_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        self.base.pending_tool_calls.clear();
        self.base.mode = Some(mode);
        let projected = project_messages(messages)?;
        let prompt = PromptSpec {
            instructions: self.effective_instructions().into_owned(),
            tools: self.tool_definitions.clone(),
        };
        self.record_context_tokens(Some(estimate_context_tokens(&prompt, &projected)));
        if let Some(details) = self.base.token_details.as_mut() {
            details.breakdown = Some(crate::cursor::services::usage::breakdown(
                details.used_tokens,
                details.max_tokens,
                details.breakdown.as_ref(),
                &prompt.instructions,
                &self.tool_definitions,
                &self.dynamic_tools,
                messages,
            )?);
        }
        Ok(self.base.clone())
    }

    async fn deliver_archive_roots(&mut self) -> Result<Vec<BlobId>> {
        let ids = std::mem::take(&mut self.local_archive_roots);
        // The archive references every root in order. The roots themselves
        // are independent JSON messages and may be acknowledged out of order.
        self.sync.publish_archive_roots(&ids).await?;
        Ok(ids)
    }
}

/// Rebuild a replacement whose model history committed before the native
/// checkpoint. No client IO or model call is needed. A concurrent full
/// projection takes precedence over this reconstruction.
pub(super) async fn recover_archives(store: &Store, checkpoint: CheckpointId) -> Result<()> {
    for (id, source) in store.unpublished_compactions(checkpoint).await? {
        let mut state = store
            .cursor_checkpoint(source)
            .await?
            .map(|bytes| pb::ConversationStateStructure::decode(bytes.as_slice()))
            .transpose()?
            .unwrap_or_default();
        let messages = store.load_checkpoint_messages(id).await?;
        let (index, summary) = messages
            .iter()
            .enumerate()
            .find_map(|(i, message)| message.summary_text().map(|text| (i, text)))
            .ok_or_else(|| Error::Store("replacement checkpoint has no valid summary".into()))?;
        let summarized = state
            .root_prompt_messages_json
            .iter()
            .skip(1)
            .map(|raw| BlobId::from_bytes(raw))
            .collect::<Result<_>>()?;
        let mut roots = Vec::new();
        for data in messages::stable_messages("", &messages, "")? {
            roots.push(store.put_blob(&data, &[]).await?);
        }
        let summary_message = roots
            .get(index)
            .cloned()
            .ok_or_else(|| Error::Store("missing committed summary root".into()))?;
        record_archive(
            store,
            None,
            &mut state,
            summary,
            summarized,
            summary_message,
        )
        .await?;
        // Keep the selected branch's system root. Without one the next Run
        // must project the history using its own instructions.
        if !state.root_prompt_messages_json.is_empty() {
            state.root_prompt_messages_json.truncate(1);
            state
                .root_prompt_messages_json
                .extend(roots.iter().map(|root| root.as_bytes().to_vec()));
        }
        state.pending_tool_calls.clear();
        state.token_details = None;
        store
            .insert_missing_cursor_checkpoint(id, &state.encode_to_vec())
            .await?;
    }
    Ok(())
}

async fn record_archive(
    store: &Store,
    sync: Option<&BlobSynchronizer>,
    state: &mut pb::ConversationStateStructure,
    summary: &str,
    summarized: Vec<BlobId>,
    summary_message: BlobId,
) -> Result<()> {
    let digest = pb::ConversationSummary {
        summary: summary.into(),
    }
    .encode_to_vec();
    let summary_id = match sync {
        Some(sync) => sync.persist(&digest, &[]).await?,
        None => store.put_blob(&digest, &[]).await?,
    };
    let archive = pb::ConversationSummaryArchive {
        summarized_messages: summarized.iter().map(|id| id.as_bytes().to_vec()).collect(),
        summary: summary.into(),
        window_tail: 0,
        summary_message: summary_message.as_bytes().to_vec(),
    };
    let mut edges = summarized
        .iter()
        .enumerate()
        .map(|(index, child)| BlobEdge {
            child: child.clone(),
            field_name: format!("summarized_messages[{index}]"),
        })
        .collect::<Vec<_>>();
    edges.push(BlobEdge {
        child: summary_message,
        field_name: "summary_message".into(),
    });
    let data = archive.encode_to_vec();
    let archive_id = match sync {
        Some(sync) => sync.persist(&data, &edges).await?,
        None => store.put_blob(&data, &edges).await?,
    };
    state.summary = Some(summary_id.as_bytes().to_vec());
    state.summary_archive = Some(archive_id.as_bytes().to_vec());
    if !state
        .summary_archives
        .contains(&archive_id.as_bytes().to_vec())
    {
        state.summary_archives.push(archive_id.as_bytes().to_vec());
    }
    state.self_summary_count = state.self_summary_count.saturating_add(1);
    Ok(())
}
