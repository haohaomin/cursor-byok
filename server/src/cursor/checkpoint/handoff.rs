//! Selects a queued input's branch before adding the new turn.
use crate::{
    cursor::{checkpoint::messages, protocol::proto::agent::v1 as pb},
    model::{project_checkpoint_messages, CheckpointId, ConversationId},
    store::{BlobId, Store},
    Result,
};
use prost::Message;

impl super::CheckpointBuilder {
    pub(crate) async fn inherit_pending(
        &mut self,
        conversation: &ConversationId,
        proposed: CheckpointId,
    ) -> Result<CheckpointId> {
        let (base, state) =
            pending_base_checkpoint(&self.store, conversation, proposed, Some(&self.base)).await?;
        if let Some(state) = state {
            super::publish_missing(&self.store, &self.sync, Some(&self.base), &state).await?;
            self.base = state;
            self.file_baselines = Default::default();
        }
        Ok(base)
    }

    pub(crate) fn presentation(&self) -> &pb::ConversationStateStructure {
        &self.base
    }
}

async fn pending_base_checkpoint(
    store: &Store,
    conversation_id: &ConversationId,
    prepared: CheckpointId,
    incoming_state: Option<&pb::ConversationStateStructure>,
) -> Result<(CheckpointId, Option<pb::ConversationStateStructure>)> {
    let current = store.ensure_conversation(conversation_id).await?;
    let state = store
        .cursor_checkpoint(current)
        .await?
        .map(|bytes| pb::ConversationStateStructure::decode(bytes.as_slice()))
        .transpose()?;
    // The canonical history of a checkpoint is immutable. The presentation
    // above can still have changed while this notification was queued.
    if prepared == current {
        return Ok((current, state));
    }
    let incoming = project_checkpoint_messages(&store.load_checkpoint_messages(prepared).await?)?;
    let local = project_checkpoint_messages(&store.load_checkpoint_messages(current).await?)?;
    if messages::matches_prefix(&local, &incoming) {
        return Ok((current, state));
    }
    if let (Some(incoming), Some(latest)) = (incoming_state, state.as_ref()) {
        let roots = incoming
            .root_prompt_messages_json
            .get(1..)
            .unwrap_or_default();
        // Compaction deliberately replaces a prefix. Its archived roots prove
        // whether a late notification refers to that replaced history.
        for archive_id in &latest.summary_archives {
            if let Some(bytes) = store.get_blob(&BlobId::from_bytes(archive_id)?).await? {
                let archive = pb::ConversationSummaryArchive::decode(bytes.as_slice())?;
                if archived_prefix(store, &archive.summarized_messages, roots).await? {
                    return Ok((current, state));
                }
            }
        }
    }
    Ok((prepared, None))
}

// Different encoders can serialize one root differently. Compare the full
// objects, including message IDs and provider metadata, never just the text.
async fn archived_prefix(
    store: &Store,
    archived: &[Vec<u8>],
    incoming: &[Vec<u8>],
) -> Result<bool> {
    if incoming.is_empty() || incoming.len() > archived.len() {
        return Ok(false);
    }
    for (saved, supplied) in archived.iter().zip(incoming) {
        if saved == supplied {
            continue;
        }
        let Some(old) = store.get_blob(&BlobId::from_bytes(saved)?).await? else {
            return Ok(false);
        };
        let Some(new) = store.get_blob(&BlobId::from_bytes(supplied)?).await? else {
            return Ok(false);
        };
        type Object = serde_json::Map<String, serde_json::Value>;
        let (Ok(old), Ok(new)) = (
            serde_json::from_slice::<Object>(&old),
            serde_json::from_slice::<Object>(&new),
        ) else {
            return Ok(false);
        };
        if old != new {
            return Ok(false);
        }
    }
    Ok(true)
}

#[tokio::test]
async fn pending_batch_on_the_current_checkpoint_only_reads_the_head_and_cursor_state() {
    let (store, checkouts) = Store::counting_checkouts().await;
    let parent = ConversationId::new("parent");
    let head = store.ensure_conversation(&parent).await.unwrap();
    let state = pb::ConversationStateStructure {
        turns: vec![vec![9; 32]],
        ..Default::default()
    };
    store
        .save_cursor_checkpoint(head, &state.encode_to_vec())
        .await
        .unwrap();
    let before = checkouts();
    let base = pending_base_checkpoint(&store, &parent, head, None)
        .await
        .unwrap();
    assert_eq!(base, (head, Some(state)));
    assert_eq!(checkouts() - before, 2);
}
