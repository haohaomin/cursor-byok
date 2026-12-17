//! Deduplicates Cursor inputs against their Conversation base.
use crate::{
    model::{CheckpointId, ConversationId},
    Result,
};

use super::{now_ms, Store};

impl Store {
    pub(crate) async fn anchor_input(
        &self,
        conversation_id: &ConversationId,
        input_id: &str,
        base_checkpoint_id: CheckpointId,
        imported_state: Option<&[u8]>,
    ) -> Result<(CheckpointId, bool)> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let inserted = sqlx::query(
            "INSERT INTO input_anchors
             (conversation_id, input_id, base_checkpoint_id, created_at_ms)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(conversation_id, input_id) DO NOTHING",
        )
        .bind(conversation_id.as_str())
        .bind(input_id)
        .bind(base_checkpoint_id.0)
        .bind(now_ms())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        // An imported canonical checkpoint may have no local presentation.
        // Save its wire state before the new user turn, never over an existing one.
        if let (1, Some(state)) = (inserted, imported_state) {
            sqlx::query(
                "INSERT INTO cursor_checkpoints(checkpoint_id, state) VALUES (?, ?)
                 ON CONFLICT(checkpoint_id) DO NOTHING",
            )
            .bind(base_checkpoint_id.0)
            .bind(state)
            .execute(&mut *tx)
            .await?;
        }
        let anchored = sqlx::query_scalar::<_, i64>(
            "SELECT base_checkpoint_id FROM input_anchors
             WHERE conversation_id = ? AND input_id = ?",
        )
        .bind(conversation_id.as_str())
        .bind(input_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((CheckpointId(anchored), inserted == 0))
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
