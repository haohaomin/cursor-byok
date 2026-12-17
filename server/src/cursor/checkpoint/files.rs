//! Persists full file snapshots independently of bounded tool/model output.
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb, services::blob_sync::BlobSynchronizer,
        tools::tool_call_result::FileChange,
    },
    store::BlobEdge,
    Result,
};

pub(super) async fn record(
    sync: &BlobSynchronizer,
    states: &mut std::collections::HashMap<String, pb::FileStateStructure>,
    change: &FileChange,
) -> Result<Vec<BlobEdge>> {
    // An unavailable Delete snapshot cannot establish a new file baseline.
    // An already tracked file can still retain its original text and be deleted.
    if !change.before_is_known && !states.contains_key(&change.path) {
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
