//! Recovery shares full snapshots with Review. Short text costs less than a reference.
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};

use crate::{
    model::FileChange,
    store::{BlobId, Store},
    Error, Result,
};

#[derive(Serialize, Deserialize)]
struct StoredChange {
    path: String,
    before: Option<Snapshot>,
    before_is_known: bool,
    after: Option<Snapshot>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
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
    // The JSON object plus a base64-encoded 32-byte ID takes 58 bytes.
    Ok(Some(if text.len() < 58 {
        Snapshot::Text(text.to_owned())
    } else {
        Snapshot::Blob {
            blob_id: Store::put_blob_tx(tx, text.as_bytes()).await?.to_base64(),
        }
    }))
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
