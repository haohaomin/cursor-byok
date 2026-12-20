//! Deduplicates Cursor inputs against their Conversation base.
use crate::{
    model::{CanonicalMessage, CheckpointId, ConversationId},
    Result,
};

use super::{now_ms, Store};

async fn lookup<'a>(
    db: impl sqlx::SqliteExecutor<'a>,
    conversation_id: &ConversationId,
    input_id: &str,
) -> Result<Option<CheckpointId>> {
    Ok(sqlx::query_scalar::<_, i64>(
        "SELECT base_checkpoint_id FROM input_anchors
         WHERE conversation_id = ? AND input_id = ?",
    )
    .bind(conversation_id.as_str())
    .bind(input_id)
    .fetch_optional(db)
    .await?
    .map(CheckpointId))
}

impl Store {
    pub(crate) async fn input_anchor(
        &self,
        conversation_id: &ConversationId,
        input_id: &str,
    ) -> Result<Option<CheckpointId>> {
        lookup(&self.pool, conversation_id, input_id).await
    }

    pub(crate) async fn anchor_input(
        &self,
        conversation_id: &ConversationId,
        input_id: &str,
        base_checkpoint_id: CheckpointId,
        imported_state: Option<&[u8]>,
        extended_history: Option<(&[CanonicalMessage], usize)>,
    ) -> Result<(CheckpointId, bool)> {
        // Hash the immutable prefix and its additions before taking the write lock.
        let extension = match extended_history {
            Some((full, start)) if start < full.len() => {
                Some((&full[start..], super::checkpoints::message_digest(full)?))
            }
            _ => None,
        };
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        // A concurrent request may have won while we were decoding history.
        if let Some(anchored) = lookup(&mut *tx, conversation_id, input_id).await? {
            tx.commit().await?;
            return Ok((anchored, true));
        }
        // An imported canonical checkpoint may have no local presentation.
        // Save its wire state before the new user turn, never over an existing one.
        if let Some(state) = imported_state {
            sqlx::query(
                "INSERT INTO cursor_checkpoints(checkpoint_id, state) VALUES (?, ?)
                 ON CONFLICT(checkpoint_id) DO NOTHING",
            )
            .bind(base_checkpoint_id.0)
            .bind(state)
            .execute(&mut *tx)
            .await?;
        }
        // Keep the wire snapshot on its original parent. The trailing history
        // is an inert child on this branch, not a new turn or an executed tool.
        let anchored = match extension {
            None => base_checkpoint_id,
            Some((additions, digest)) => {
                Self::insert_checkpoint_tx(
                    &mut tx,
                    conversation_id,
                    base_checkpoint_id,
                    additions,
                    digest,
                )
                .await?
            }
        };
        sqlx::query(
            "INSERT INTO input_anchors
             (conversation_id, input_id, base_checkpoint_id, created_at_ms)
             VALUES (?, ?, ?, ?)",
        )
        .bind(conversation_id.as_str())
        .bind(input_id)
        .bind(anchored.0)
        .bind(now_ms())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((anchored, false))
    }

    /// A retry is anchored before the original input. Its first role snapshot
    /// can belong to the committed input itself, not to that earlier checkpoint.
    pub(crate) async fn input_context(
        &self,
        conversation: &ConversationId,
        base: CheckpointId,
        selected: CheckpointId,
        input_id: &str,
    ) -> Result<Option<crate::model::CanonicalMessage>> {
        // Follow the execution predecessor through summaries. Prefer the
        // selected version, then the first commit for a retry with no version.
        let events = sqlx::query_scalar::<_, String>(
            "WITH RECURSIVE lineage(id) AS (
                 SELECT ?
                 UNION ALL
                 SELECT COALESCE(c.compacted_from_checkpoint_id, c.parent_checkpoint_id)
                 FROM lineage l JOIN conversation_checkpoints c ON c.checkpoint_id = l.id
                 WHERE c.checkpoint_id != ? AND c.parent_checkpoint_id IS NOT NULL
             )
             SELECT m.runtime_event_id
             FROM conversation_checkpoints c
             JOIN checkpoint_messages cm ON cm.checkpoint_id = c.checkpoint_id
             JOIN messages m ON m.conversation_id = c.conversation_id AND m.message_id = cm.message_id
             WHERE c.conversation_id = ? AND c.parent_checkpoint_id = ?
               AND m.runtime_event_id IS NOT NULL AND m.role = 'user' AND m.origin = 'runtime'
             ORDER BY c.checkpoint_id IN (SELECT id FROM lineage) DESC, c.checkpoint_id",
        )
        .bind(selected.0)
        .bind(base.0)
        .bind(conversation.as_str())
        .bind(base.0)
        .fetch_all(&self.pool)
        .await?;
        let Some(event) = events.into_iter().find(|id| {
            id.rsplit_once(':')
                .is_some_and(|(owner, _)| owner == input_id)
        }) else {
            return Ok(None);
        };
        self.message(conversation, &format!("request-context:{event}"))
            .await
    }
}
