//! Persists full file snapshots independently of bounded tool/model output.
use std::collections::HashSet;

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
    base: &mut pb::ConversationStateStructure,
    unknown: &mut Option<HashSet<String>>,
    change: &FileChange,
) -> Result<Vec<BlobEdge>> {
    // A tracked path already has a definitive baseline, including None for
    // a newly created file. Only untracked paths need the old Delete cards.
    if !base.file_states_v2.contains_key(&change.path) {
        let unknown = match unknown {
            Some(paths) => paths,
            None => unknown.insert(unknown_originals(sync, base).await?),
        };
        if !change.before_is_known {
            unknown.insert(change.path.clone());
        }
        if unknown.contains(&change.path) {
            return Ok(Vec::new());
        }
    }
    let mut edges = Vec::new();
    let initial_content = if change.before_is_known {
        persist_content(sync, &change.before, "initial_content", &mut edges).await?
    } else {
        None
    };
    let content = persist_content(sync, &change.after, "content", &mut edges).await?;
    // Entry presence is significant: None is the baseline for a newly created file.
    let state = base
        .file_states_v2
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

/// Delete cards retain the unknown-original fact across wire checkpoints,
/// compaction, database reopening, and forks without inventing a blob value.
async fn unknown_originals(
    sync: &BlobSynchronizer,
    base: &pb::ConversationStateStructure,
) -> Result<HashSet<String>> {
    use futures_util::{stream, StreamExt, TryStreamExt};
    // Only membership matters. Limit both outstanding reads and the number
    // of turns whose step references are retained at a time.
    const WINDOW: usize = 8;
    let mut unknown = HashSet::new();
    for batch in base.turns.chunks(WINDOW) {
        let mut turns = stream::iter(batch.iter().cloned())
            .map(|raw| history_blob::<pb::ConversationTurnStructure>(sync, raw, "turn"))
            .buffer_unordered(WINDOW);
        let mut ids = HashSet::new();
        while let Some(wrapper) = turns.try_next().await? {
            if let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
                wrapper.turn
            {
                ids.extend(turn.steps);
            }
        }
        let mut steps = stream::iter(ids)
            .map(|raw| history_blob::<pb::ConversationStep>(sync, raw, "step"))
            .buffer_unordered(WINDOW);
        while let Some(step) = steps.try_next().await? {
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
                && !base.file_states_v2.contains_key(&success.path)
            {
                unknown.insert(success.path);
            }
        }
    }
    Ok(unknown)
}

async fn history_blob<T: prost::Message + Default>(
    sync: &BlobSynchronizer,
    raw: Vec<u8>,
    kind: &str,
) -> Result<T> {
    let bytes = sync
        .get(&BlobId::from_bytes(&raw)?)
        .await?
        .ok_or_else(|| Error::Store(format!("missing file history {kind}")))?;
    Ok(T::decode(bytes.as_slice())?)
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
