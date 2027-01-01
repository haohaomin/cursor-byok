//! Explicit reset of all local BYOK history. Blobs can be shared across
//! branches and conversations, so only a whole-history reset can purge them.
use super::Store;
use crate::{store::writer::HistoryPreview, Error, Result};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqliteConnection};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConversationStorage {
    pub conversation_count: i64,
    pub checkpoint_count: i64,
    pub content_bytes: i64,
    last_checkpoint: i64,
    ticket: String,
}

impl ConversationStorage {
    async fn read(db: &mut SqliteConnection, ticket: String) -> Result<Self> {
        // Count payload bytes, not allocated pages. In particular a shared
        // trace artifact is retained and must not inflate the estimate.
        let (conversation_count, checkpoint_count, last_checkpoint, content_bytes) =
            sqlx::query_as(
                "SELECT (SELECT COUNT(*) FROM conversations),
                    (SELECT COUNT(*) FROM conversation_checkpoints),
                    (SELECT COALESCE(MAX(checkpoint_id),0) FROM conversation_checkpoints),
                    (SELECT COALESCE(SUM(length(CAST(payload_json AS BLOB))),0) FROM messages)
                  + (SELECT COALESCE(SUM(length(state)),0) FROM cursor_checkpoints)
                  + (SELECT COALESCE(SUM(length(data)),0) FROM generated_images)
                  + (SELECT COALESCE(SUM(length(data)),0) FROM blobs
                     WHERE blob_id NOT IN (SELECT blob_id FROM cursor_run_trace_artifacts))",
            )
            .fetch_one(db)
            .await?;
        Ok(Self {
            conversation_count,
            checkpoint_count,
            last_checkpoint,
            content_bytes,
            ticket,
        })
    }
}

impl Store {
    pub(crate) async fn conversation_storage(&self) -> Result<ConversationStorage> {
        let mut write = self.writes.lock().await;
        let ticket = uuid::Uuid::new_v4();
        let mut db = SqliteConnection::connect_with(&self.pool.connect_options()).await?;
        let data_version = sqlx::query_scalar("PRAGMA main.data_version")
            .fetch_one(&mut db)
            .await?;
        let preview = ConversationStorage::read(&mut db, ticket.to_string()).await?;
        if preview.conversation_count > 0 {
            *write = Some(HistoryPreview {
                ticket,
                data_version,
                db,
            });
        }
        Ok(preview)
    }

    pub(crate) async fn clear_conversations(&self, preview: ConversationStorage) -> Result<bool> {
        let Some((_write, mut pending)) =
            self.writes.confirm_history_cleanup(&preview.ticket).await
        else {
            return Ok(false);
        };
        let mut tx = pending.db.begin_with("BEGIN IMMEDIATE").await?;
        // Other processes do not share our write coordinator. Even a change
        // to a worker flag or a same-size rename invalidates the preview.
        let version: i64 = sqlx::query_scalar("PRAGMA main.data_version")
            .fetch_one(&mut *tx)
            .await?;
        if version != pending.data_version
            || self.writes.interrupted.busy(&mut tx).await?
            || ConversationStorage::read(&mut tx, preview.ticket.clone()).await? != preview
            || !self.writes.interrupted.finish_traces(&mut tx).await?
        {
            tx.rollback().await?;
            return Ok(false);
        }

        // Metadata can also arrive without a local run. Only remove metadata
        // belonging to the conversations that were actually previewed.
        // Tool cards, pending reports, images and worker state cascade.
        for statement in [
            // A crash gives us no trustworthy end time. Keep the call and
            // its timing data, but don't leave an ownerless call running.
            "UPDATE llm_calls SET status='cancelled' WHERE status='running'
             AND (run_id, conversation_id) IN
                 (SELECT run_id, conversation_id FROM runs WHERE status='running')",
            "DELETE FROM conversation_metadata WHERE conversation_id IN (SELECT conversation_id FROM conversations)",
            "DELETE FROM tool_round_calls",
            "DELETE FROM tool_rounds",
            "DELETE FROM runs",
            "DELETE FROM input_anchors",
            "DELETE FROM checkpoint_messages",
            "DELETE FROM messages",
            "DELETE FROM conversation_checkpoints",
            "DELETE FROM conversations",
            "DELETE FROM blob_edges",
            "DELETE FROM blobs WHERE blob_id NOT IN (SELECT blob_id FROM cursor_run_trace_artifacts)",
            "INSERT OR IGNORE INTO trace_only_blobs(blob_id) SELECT blob_id FROM blobs",
        ] {
            sqlx::query(statement).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        self.reclaim_storage_space().await.map_err(|error| {
            Error::Store(format!(
                "conversation history was cleared, but disk space reclamation did not finish: {error}"
            ))
        })?;
        Ok(true)
    }
}
