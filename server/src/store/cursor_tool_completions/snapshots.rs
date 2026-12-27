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
const LARGE_USER_BYTES: usize = 4096;

pub(super) struct Prepared<'a> {
    pub transaction: Option<Transaction<'static, Sqlite>>,
    pub user_message: &'a [u8],
    pub user_message_blob_id: Option<Vec<u8>>,
    pub file_change: Option<String>,
}

pub(super) async fn prepare<'a>(
    store: &Store,
    user: &'a [u8],
    change: Option<&FileChange>,
) -> Result<Prepared<'a>> {
    let mut data = Prepared {
        transaction: None,
        user_message: user,
        user_message_blob_id: None,
        file_change: None,
    };
    if user.len() < LARGE_USER_BYTES && change.is_none() {
        return Ok(data);
    }
    let mut tx = store.pool.begin_with("BEGIN IMMEDIATE").await?;
    if user.len() >= LARGE_USER_BYTES {
        let id = Store::put_blob_tx(&mut tx, user).await?;
        data.user_message = &[];
        data.user_message_blob_id = Some(id.as_bytes().to_vec());
    }
    if let Some(change) = change {
        data.file_change = Some(save(&mut tx, change).await?);
    }
    data.transaction = Some(tx);
    Ok(data)
}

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
    pub(in crate::store) async fn compact_tool_snapshots_tx(
        tx: &mut Transaction<'_, Sqlite>,
    ) -> Result<()> {
        let mut last = 0i64;
        while let Some((row, user, encoded)) = sqlx::query_as::<_, (i64, Vec<u8>, Option<Vec<u8>>)>(
            "SELECT rowid, user_message, CAST(file_change AS BLOB) FROM cursor_tool_completions
             WHERE rowid > ? AND (length(user_message) >= ? OR length(CAST(file_change AS BLOB)) >= 4096)
             ORDER BY rowid LIMIT 1",
        )
        .bind(last)
        .bind(LARGE_USER_BYTES as i64)
        .fetch_optional(&mut **tx)
        .await?
        {
            last = row;
            if user.len() >= LARGE_USER_BYTES {
                if let Some(id) = durable_blob(tx, &user).await? {
                    sqlx::query("UPDATE cursor_tool_completions SET user_message = X'', user_message_blob_id = ? WHERE rowid = ?")
                        .bind(id.as_bytes().as_slice())
                        .bind(row)
                        .execute(&mut **tx)
                        .await?;
                }
            }
            let Some(encoded) = encoded else { continue };
            if encoded.len() < 4096 {
                continue;
            }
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
                if let Some(id) = durable_blob(tx, text.as_bytes()).await? {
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

async fn durable_blob(tx: &mut Transaction<'_, Sqlite>, data: &[u8]) -> Result<Option<BlobId>> {
    let id = BlobId::digest(data);
    let durable = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM blobs b WHERE b.blob_id = ? AND b.data = ?
         AND NOT EXISTS (SELECT 1 FROM trace_only_blobs t WHERE t.blob_id = b.blob_id))",
    )
    .bind(id.as_bytes().as_slice())
    .bind(data)
    .fetch_one(&mut **tx)
    .await?;
    Ok(durable.then_some(id))
}

pub(super) async fn load_blob(store: &Store, id: &BlobId, name: &str) -> Result<Vec<u8>> {
    let data = store
        .get_blob(id)
        .await?
        .ok_or_else(|| Error::Store(format!("missing {name}")))?;
    if BlobId::digest(&data) != *id {
        return Err(Error::Store(format!("{name} content mismatch")));
    }
    Ok(data)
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
            let data = load_blob(store, &id, "edit snapshot").await?;
            String::from_utf8(data)
                .map_err(|_| Error::Store("invalid edit snapshot text".into()))?
        }
    };
    Ok(Some(text))
}
