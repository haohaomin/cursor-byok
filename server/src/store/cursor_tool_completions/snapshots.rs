//! Recovery shares full snapshots with Review. Short text costs less than a reference.
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};

use crate::{
    model::FileChange,
    store::{BlobId, Store},
    Error, Result,
};

// A JSON object with a base64-encoded 32-byte ID takes 58 bytes.
const REFERENCE_BYTES: usize = 58;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredChange {
    path: String,
    before: Option<Snapshot>,
    before_is_known: bool,
    after: Option<Snapshot>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Snapshot {
    Text(String),
    Blob { blob_id: String },
}

pub(super) async fn save(tx: &mut Transaction<'_, Sqlite>, change: &FileChange) -> Result<String> {
    let stored = StoredChange {
        path: change.path.clone(),
        before: snapshot(tx, change.before.as_deref()).await?,
        before_is_known: change.before_is_known,
        after: snapshot(tx, change.after.as_deref()).await?,
    };
    Ok(serde_json::to_string(&stored)?)
}

async fn snapshot(
    tx: &mut Transaction<'_, Sqlite>,
    text: Option<&str>,
) -> Result<Option<Snapshot>> {
    let Some(text) = text else { return Ok(None) };
    Ok(Some(if text.len() < REFERENCE_BYTES {
        Snapshot::Text(text.to_owned())
    } else {
        Snapshot::Blob {
            blob_id: Store::put_blob_tx(tx, text.as_bytes()).await?.to_base64(),
        }
    }))
}

impl Store {
    /// Explicit maintenance only. Read one large row at a time, and never
    /// replace a sole surviving copy, even if its digest is present.
    pub(in crate::store) async fn compact_edit_snapshots_tx(
        tx: &mut Transaction<'_, Sqlite>,
    ) -> Result<()> {
        let mut last = 0i64;
        while let Some((row, encoded)) = sqlx::query_as::<_, (i64, Vec<u8>)>(
            "SELECT rowid, CAST(file_change AS BLOB) FROM cursor_tool_completions
             WHERE rowid > ? AND length(CAST(file_change AS BLOB)) >= 4096
             ORDER BY rowid LIMIT 1",
        )
        .bind(last)
        .fetch_optional(&mut **tx)
        .await?
        {
            last = row;
            let Ok(mut change) = serde_json::from_slice::<StoredChange>(&encoded) else {
                continue;
            };
            let mut changed = false;
            for item in [&mut change.before, &mut change.after]
                .into_iter()
                .flatten()
            {
                let Snapshot::Text(text) = item else { continue };
                if text.len() < REFERENCE_BYTES {
                    continue;
                }
                let id = BlobId::digest(text.as_bytes());
                let durable = sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM blobs b WHERE b.blob_id = ? AND b.data = ?
                     AND NOT EXISTS (SELECT 1 FROM trace_only_blobs t WHERE t.blob_id = b.blob_id))",
                )
                .bind(id.as_bytes().as_slice())
                .bind(text.as_bytes())
                .fetch_one(&mut **tx)
                .await?;
                if durable {
                    *item = Snapshot::Blob {
                        blob_id: id.to_base64(),
                    };
                    changed = true;
                }
            }
            if changed {
                sqlx::query("UPDATE cursor_tool_completions SET file_change = ? WHERE rowid = ?")
                    .bind(serde_json::to_string(&change)?)
                    .bind(row)
                    .execute(&mut **tx)
                    .await?;
            }
        }
        Ok(())
    }
}

pub(super) async fn load(store: &Store, encoded: &str) -> Result<FileChange> {
    let stored: StoredChange = serde_json::from_str(encoded)?;
    Ok(FileChange {
        path: stored.path,
        before: restore(store, stored.before).await?,
        before_is_known: stored.before_is_known,
        after: restore(store, stored.after).await?,
    })
}

async fn restore(store: &Store, snapshot: Option<Snapshot>) -> Result<Option<String>> {
    let text = match snapshot {
        None => return Ok(None),
        Some(Snapshot::Text(text)) => text,
        Some(Snapshot::Blob { blob_id }) => {
            let id = BlobId::from_base64(&blob_id)?;
            let data = store
                .get_blob(&id)
                .await?
                .ok_or_else(|| Error::Store("missing edit snapshot".into()))?;
            if BlobId::digest(&data) != id {
                return Err(Error::Store("edit snapshot content mismatch".into()));
            }
            String::from_utf8(data)
                .map_err(|_| Error::Store("invalid edit snapshot text".into()))?
        }
    };
    Ok(Some(text))
}
