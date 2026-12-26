//! Enforces Conversation ownership during concurrent writes.
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use sqlx::{Row, Sqlite, Transaction};

use crate::{Error, Result};

use super::{now_ms, Store};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct BlobId([u8; 32]);

impl BlobId {
    pub fn digest(data: &[u8]) -> Self {
        Self(Sha256::digest(data).into())
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let value: [u8; 32] = bytes.try_into().map_err(|_| {
            Error::Protocol(format!("BlobID must be 32 bytes, got {}", bytes.len()))
        })?;
        Ok(Self(value))
    }

    pub fn from_base64(value: &str) -> Result<Self> {
        let decoded = STANDARD
            .decode(value)
            .map_err(|error| Error::Protocol(format!("invalid BlobID base64: {error}")))?;
        Self::from_bytes(&decoded)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
    pub fn to_base64(&self) -> String {
        STANDARD.encode(self.0)
    }
}

#[derive(Clone, Debug)]
pub struct BlobEdge {
    pub child: BlobId,
    pub field_name: String,
}

impl Store {
    pub async fn put_blob(&self, data: &[u8], edges: &[BlobEdge]) -> Result<BlobId> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let blob_id = Self::put_blob_tx(&mut tx, data).await?;
        for edge in edges {
            sqlx::query(
                "INSERT OR IGNORE INTO blob_edges(parent_blob_id, child_blob_id, field_name) VALUES (?, ?, ?)",
            )
            .bind(blob_id.as_bytes().as_slice())
            .bind(edge.child.as_bytes().as_slice())
            .bind(&edge.field_name)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(blob_id)
    }

    pub(super) async fn put_blob_tx(
        tx: &mut Transaction<'_, Sqlite>,
        data: &[u8],
    ) -> Result<BlobId> {
        let blob_id = BlobId::digest(data);
        if !Self::insert_blob_tx(tx, &blob_id, data).await? {
            // A trace may have stored these bytes before the conversation did.
            sqlx::query("DELETE FROM trace_only_blobs WHERE blob_id = ?")
                .bind(blob_id.as_bytes().as_slice())
                .execute(&mut **tx)
                .await?;
        }
        Ok(blob_id)
    }

    async fn insert_blob_tx(
        tx: &mut Transaction<'_, Sqlite>,
        blob_id: &BlobId,
        data: &[u8],
    ) -> Result<bool> {
        let result = sqlx::query(
            "INSERT INTO blobs(blob_id, data, created_at_ms) VALUES (?, ?, ?)
             ON CONFLICT(blob_id) DO NOTHING",
        )
        .bind(blob_id.as_bytes().as_slice())
        .bind(data)
        .bind(now_ms())
        .execute(&mut **tx)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub(super) async fn put_trace_blob_tx(
        tx: &mut Transaction<'_, Sqlite>,
        data: &[u8],
    ) -> Result<BlobId> {
        let id = BlobId::digest(data);
        if Self::insert_blob_tx(tx, &id, data).await? {
            sqlx::query("INSERT INTO trace_only_blobs(blob_id) VALUES (?)")
                .bind(id.as_bytes().as_slice())
                .execute(&mut **tx)
                .await?;
        }
        Ok(id)
    }

    pub async fn get_blob(&self, blob_id: &BlobId) -> Result<Option<Vec<u8>>> {
        Ok(sqlx::query("SELECT data FROM blobs WHERE blob_id = ?")
            .bind(blob_id.as_bytes().as_slice())
            .fetch_optional(&self.pool)
            .await?
            .map(|row| row.get(0)))
    }

    /// A KV cache hit can be the first conversation use of trace bytes.
    /// Claim them before returning, even if recording is off or cleanup
    /// deletes the trace between the read and the write.
    pub(crate) async fn claim_cached_blob(&self, id: &BlobId) -> Result<Option<Vec<u8>>> {
        let row = sqlx::query_as::<_, (Vec<u8>, bool)>(
            "SELECT data, t.blob_id IS NOT NULL
             FROM blobs b LEFT JOIN trace_only_blobs t USING (blob_id)
             WHERE b.blob_id = ?",
        )
        .bind(id.as_bytes().as_slice())
        .fetch_optional(&self.pool)
        .await?;
        let Some((data, trace_only)) = row else {
            return Ok(None);
        };
        if trace_only {
            self.put_blob(&data, &[]).await?;
        }
        Ok(Some(data))
    }

    pub(crate) async fn blob_children(&self, parent: &BlobId, field: &str) -> Result<Vec<BlobId>> {
        sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT child_blob_id FROM blob_edges WHERE parent_blob_id = ? AND field_name = ?",
        )
        .bind(parent.as_bytes().as_slice())
        .bind(field)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|raw| BlobId::from_bytes(raw))
        .collect()
    }

    pub async fn blob_closure(&self, roots: &[BlobId]) -> Result<Vec<BlobId>> {
        let mut seen = std::collections::HashSet::new();
        let mut stack = roots.to_vec();
        while let Some(id) = stack.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            let rows = sqlx::query("SELECT child_blob_id FROM blob_edges WHERE parent_blob_id = ?")
                .bind(id.as_bytes().as_slice())
                .fetch_all(&self.pool)
                .await?;
            for row in rows {
                stack.push(BlobId::from_bytes(row.get::<Vec<u8>, _>(0).as_slice())?);
            }
        }
        let mut closure: Vec<_> = seen.into_iter().collect();
        closure.sort_by(|left, right| left.as_bytes().cmp(right.as_bytes()));
        Ok(closure)
    }
}
