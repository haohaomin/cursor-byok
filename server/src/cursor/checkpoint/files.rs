//! Persists full file snapshots independently of bounded tool/model output.
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb, services::blob_sync::BlobSynchronizer,
        tools::tool_call_result::FileChange,
    },
    store::{BlobEdge, BlobId},
    Error, Result,
};

pub(super) async fn record(
    sync: &BlobSynchronizer,
    states: &mut std::collections::HashMap<String, pb::FileStateStructure>,
    unknown: &mut std::collections::HashSet<String>,
    change: &FileChange,
) -> Result<Vec<BlobEdge>> {
    // Once an original is unavailable, later writes cannot reconstruct it.
    // A previously tracked file still retains its valid original baseline.
    if !change.before_is_known && !states.contains_key(&change.path) {
        unknown.insert(change.path.clone());
    }
    if unknown.contains(&change.path) {
        return Ok(Vec::new());
    }
    let mut edges = Vec::new();
    let initial_content = if change.before_is_known {
        persist_content(sync, &change.before, "initial_content", &mut edges).await?
    } else {
        None
    };
    let content = persist_content(sync, &change.after, "content", &mut edges).await?;
    // Entry presence is significant: None is the baseline for a newly created file.
    let state = states
        .entry(change.path.clone())
        .or_insert(pb::FileStateStructure {
            initial_content,
            content: None,
        });
    state.content = content;
    Ok(edges)
}

async fn persist_content(
    sync: &BlobSynchronizer,
    content: &Option<String>,
    field: &str,
    edges: &mut Vec<BlobEdge>,
) -> Result<Option<Vec<u8>>> {
    let Some(content) = content else {
        return Ok(None);
    };
    let id = sync.persist(content.as_bytes(), &[]).await?;
    edges.push(BlobEdge {
        child: id.clone(),
        field_name: format!("file_change.{field}"),
    });
    Ok(Some(id.as_bytes().to_vec()))
}

impl super::CheckpointBuilder {
    /// Delete cards retain the unknown-original fact across wire checkpoints,
    /// compaction, database reopening, and forks without inventing a blob value.
    pub(super) async fn restore_unknown_file_baselines(&mut self) -> Result<()> {
        use prost::Message;
        if self.unknown_file_baselines.is_some() {
            return Ok(());
        }
        let mut unknown = std::collections::HashSet::new();
        for raw in &self.base.turns {
            let bytes = self
                .sync
                .get(&BlobId::from_bytes(raw)?)
                .await?
                .ok_or_else(|| Error::Store("missing file history turn".into()))?;
            let wrapper = pb::ConversationTurnStructure::decode(bytes.as_slice())?;
            let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
                wrapper.turn
            else {
                continue;
            };
            for raw in &turn.steps {
                let bytes = self
                    .sync
                    .get(&BlobId::from_bytes(raw)?)
                    .await?
                    .ok_or_else(|| Error::Store("missing file history step".into()))?;
                let step = pb::ConversationStep::decode(bytes.as_slice())?;
                let Some(pb::conversation_step::Message::ToolCall(pb::ToolCall {
                    tool: Some(pb::tool_call::Tool::DeleteToolCall(delete)),
                    ..
                })) = step.message
                else {
                    continue;
                };
                let Some(pb::delete_result::Result::Success(success)) =
                    delete.result.and_then(|r| r.result)
                else {
                    continue;
                };
                if success.file_size != 0
                    && success.prev_content.is_empty()
                    && !self.base.file_states_v2.contains_key(&success.path)
                {
                    unknown.insert(success.path);
                }
            }
        }
        self.unknown_file_baselines = Some(unknown);
        Ok(())
    }
}
