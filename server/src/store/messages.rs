//! Persists canonical Messages and enforces event idempotency.
use std::collections::{HashMap, HashSet};

use sqlx::{Row, Sqlite, Transaction};

use crate::{
    model::{CanonicalMessage, ConversationId},
    Error, Result,
};

use super::{now_ms, Store};

pub(crate) fn trailing_history_prefix(input_id: &str) -> String {
    format!(
        "{}{}:",
        crate::model::TRAILING_HISTORY,
        super::BlobId::digest(input_id.as_bytes()).to_base64()
    )
}

impl Store {
    /// Admission needs only IDs, even when a client repeats a whole batch.
    pub(crate) async fn recorded_runtime_events(
        &self,
        conversation: &ConversationId,
        events: &[&str],
    ) -> Result<HashSet<String>> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT e.value FROM json_each(?) e WHERE EXISTS (
                 SELECT 1 FROM messages WHERE conversation_id = ? AND message_id = 'runtime:' || e.value
             )",
        )
        .bind(serde_json::to_string(events)?)
        .bind(conversation.as_str())
        .fetch_all(&self.pool)
        .await?;
        Ok(ids.into_iter().collect())
    }

    /// Preparation may race with delivery of an earlier queued notification.
    /// Reuse the exact stored body and timestamp in that case.
    pub(crate) async fn runtime_messages(
        &self,
        conversation: &ConversationId,
        events: &[&str],
    ) -> Result<HashMap<String, CanonicalMessage>> {
        let rows = sqlx::query_as::<_, (String, String)>(
            "SELECT e.value, m.payload_json FROM json_each(?) e
             CROSS JOIN messages m ON m.conversation_id = ? AND m.message_id = 'runtime:' || e.value",
        )
        .bind(serde_json::to_string(events)?)
        .bind(conversation.as_str())
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, body)| Ok((id, serde_json::from_str(&body)?)))
            .collect()
    }

    pub async fn message(
        &self,
        conversation_id: &ConversationId,
        message_id: &str,
    ) -> Result<Option<CanonicalMessage>> {
        let payload: Option<String> = sqlx::query_scalar(
            "SELECT payload_json FROM messages WHERE conversation_id = ? AND message_id = ?",
        )
        .bind(conversation_id.as_str())
        .bind(message_id)
        .fetch_optional(&self.pool)
        .await?;
        payload
            .map(|payload| serde_json::from_str(&payload).map_err(Into::into))
            .transpose()
    }

    /// Follow only this branch through compaction boundaries. Delivery needs
    /// event identities, never the archived payloads or model history.
    pub(crate) async fn archived_runtime_events(
        &self,
        checkpoint: crate::model::CheckpointId,
    ) -> Result<Vec<(String, String)>> {
        self.runtime_event_ids(checkpoint, false).await
    }

    pub(crate) async fn branch_runtime_events(
        &self,
        checkpoint: crate::model::CheckpointId,
    ) -> Result<Vec<(String, String)>> {
        self.runtime_event_ids(checkpoint, true).await
    }

    async fn runtime_event_ids(
        &self,
        checkpoint: crate::model::CheckpointId,
        include_current: bool,
    ) -> Result<Vec<(String, String)>> {
        Ok(sqlx::query_as(
            "WITH RECURSIVE lineage(id, included) AS (
                 SELECT ?, ?
                 UNION ALL
                 SELECT COALESCE(c.compacted_from_checkpoint_id, c.parent_checkpoint_id),
                        l.included OR c.compacted_from_checkpoint_id IS NOT NULL
                 FROM lineage l JOIN conversation_checkpoints c ON c.checkpoint_id = l.id
                 WHERE c.parent_checkpoint_id IS NOT NULL
             )
             SELECT m.message_id, m.runtime_event_id
             FROM lineage l CROSS JOIN checkpoint_messages cm ON cm.checkpoint_id = l.id
             JOIN messages m ON m.conversation_id = cm.conversation_id AND m.message_id = cm.message_id
             WHERE l.included AND m.origin = 'runtime' AND m.role = 'user'
               AND m.runtime_event_id IS NOT NULL",
        )
        .bind(checkpoint.0)
        .bind(include_current)
        .fetch_all(&self.pool)
        .await?)
    }

    pub(crate) async fn put_message_tx(
        tx: &mut Transaction<'_, Sqlite>,
        conversation_id: &ConversationId,
        message: &CanonicalMessage,
    ) -> Result<()> {
        let payload = serde_json::to_string(message)?;
        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO messages
             (conversation_id, message_id, role, origin, payload_json, runtime_event_id, created_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(conversation_id.as_str())
        .bind(&message.message_id)
        .bind(role_name(&message.role))
        .bind(origin_name(&message.origin))
        .bind(&payload)
        .bind(&message.runtime_event_id)
        .bind(now_ms())
        .execute(&mut **tx)
        .await?
        .rows_affected()
            == 1;
        if inserted {
            return Ok(());
        }

        let existing: Option<String> = sqlx::query_scalar(
            "SELECT payload_json FROM messages
             WHERE conversation_id = ? AND (message_id = ? OR runtime_event_id = ?)",
        )
        .bind(conversation_id.as_str())
        .bind(&message.message_id)
        .bind(&message.runtime_event_id)
        .fetch_optional(&mut **tx)
        .await?;
        match existing {
            Some(existing) if existing == payload => Ok(()),
            Some(_) => Err(Error::Store(format!(
                "message id or runtime event reused with different content: {}",
                message.message_id
            ))),
            None => Err(Error::Store(format!(
                "message insert was ignored without an existing object: {}",
                message.message_id
            ))),
        }
    }

    pub(crate) async fn load_checkpoint_messages_tx(
        tx: &mut Transaction<'_, Sqlite>,
        checkpoint_id: i64,
    ) -> Result<Vec<CanonicalMessage>> {
        let rows = sqlx::query(
            "WITH RECURSIVE lineage(checkpoint_id, parent_checkpoint_id, depth) AS (
                 SELECT checkpoint_id, parent_checkpoint_id, 0
                 FROM conversation_checkpoints WHERE checkpoint_id = ?
                 UNION ALL
                 SELECT r.checkpoint_id, r.parent_checkpoint_id, lineage.depth + 1
                 FROM conversation_checkpoints r
                 JOIN lineage ON r.checkpoint_id = lineage.parent_checkpoint_id
             )
             SELECT m.payload_json
             FROM lineage
             JOIN checkpoint_messages rm ON rm.checkpoint_id = lineage.checkpoint_id
             JOIN messages m
               ON m.conversation_id = rm.conversation_id AND m.message_id = rm.message_id
             ORDER BY lineage.depth DESC, rm.ordinal ASC",
        )
        .bind(checkpoint_id)
        .fetch_all(&mut **tx)
        .await?;
        rows.into_iter()
            .map(|row| serde_json::from_str(row.get::<&str, _>(0)).map_err(Into::into))
            .collect()
    }
}

fn role_name(role: &crate::model::Role) -> &'static str {
    match role {
        crate::model::Role::System => "system",
        crate::model::Role::User => "user",
        crate::model::Role::Assistant => "assistant",
        crate::model::Role::Tool => "tool",
    }
}

fn origin_name(origin: &crate::model::Origin) -> &'static str {
    match origin {
        crate::model::Origin::Prompt => "prompt",
        crate::model::Origin::User => "user",
        crate::model::Origin::Runtime => "runtime",
        crate::model::Origin::Assistant => "assistant",
        crate::model::Origin::Tool => "tool",
    }
}
