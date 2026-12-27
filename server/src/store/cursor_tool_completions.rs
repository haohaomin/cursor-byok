//! Durable native tool presentation, joined to committed canonical results.
mod snapshots;

use std::collections::{hash_map::Entry, HashMap};

use bytes::Bytes;

use super::{BlobId, Store};
use crate::{
    model::{CheckpointId, FileChange, RunId, ToolRoundId},
    Error, Result,
};

pub(crate) struct CursorToolCompletion<'a> {
    pub request_id: String,
    pub tool_call: Vec<u8>,
    pub user_message: Vec<u8>,
    pub leading_steps: Vec<u8>,
    pub file_change: Option<&'a FileChange>,
    pub cli_agent_id: Option<String>,
}

/// The saved step and owner suffice to recognize a card already in a turn.
/// Full file snapshots and narration are needed only when recreating it.
#[derive(sqlx::FromRow)]
pub(crate) struct CursorToolCard {
    #[sqlx(try_from = "String")]
    pub round_id: ToolRoundId,
    pub call_id: String,
    pub request_id: String,
    pub tool_call: Vec<u8>,
    #[sqlx(try_from = "Vec<u8>")]
    pub user_message: Bytes,
    pub has_details: bool,
}

#[derive(sqlx::FromRow)]
struct StoredCard {
    #[sqlx(flatten)]
    card: CursorToolCard,
    user_message_blob_id: Option<Vec<u8>>,
}

impl Store {
    /// Persist before forwarding the canonical result. Uncommitted rows are never recovered.
    pub(crate) async fn save_cursor_tool_completion(
        &self,
        run: &RunId,
        call_id: &str,
        value: &CursorToolCompletion<'_>,
    ) -> Result<String> {
        let _write = self.writes.lock().await;
        // A rejected or superseded call must leave neither snapshots nor a card.
        let mut data = snapshots::prepare(self, &value.user_message, value.file_change).await?;
        let insert = sqlx::query_scalar(
            "INSERT INTO cursor_tool_completions
             (round_id, call_id, request_id, tool_call, user_message, user_message_blob_id, leading_steps, file_change, cli_agent_id)
             SELECT t.round_id, t.call_id, ?, ?, ?, ?, ?, ?, ?
             FROM tool_round_calls t JOIN tool_rounds r USING(round_id)
             JOIN runs u ON u.run_id = r.run_id
             JOIN conversations c ON c.conversation_id = u.conversation_id
             WHERE r.run_id = ? AND t.call_id = ? AND t.status = 'pending'
               AND r.status = 'pending' AND u.status = 'running' AND c.active_run_id = u.run_id RETURNING round_id",
        )
        .bind(&value.request_id)
        .bind(&value.tool_call)
        .bind(data.user_message)
        .bind(data.user_message_blob_id)
        .bind(&value.leading_steps)
        .bind(data.file_change)
        .bind(&value.cli_agent_id)
        .bind(run.as_str())
        .bind(call_id);
        let round = match &mut data.transaction {
            Some(tx) => insert.fetch_optional(&mut **tx).await?,
            None => insert.fetch_optional(&self.pool).await?,
        }
        .ok_or_else(|| Error::Store("tool presentation has no owned pending call".into()))?;
        if let Some(tx) = data.transaction {
            tx.commit().await?;
        }
        Ok(round)
    }

    /// A detached Task has already settled its tool round with the running
    /// notice. Only a committed completion message owns its eventual card.
    pub(crate) async fn save_detached_task(&self, value: &CursorToolCard) -> Result<()> {
        let _write = self.writes.lock().await;
        let data = snapshots::prepare(self, &value.user_message, None).await?;
        let insert = sqlx::query(
            "INSERT INTO cursor_tool_completions
             (round_id, call_id, request_id, tool_call, user_message, user_message_blob_id, leading_steps)
             SELECT t.round_id, t.call_id, ?, ?, ?, ?, X''
             FROM tool_round_calls t JOIN tool_rounds r USING(round_id)
             JOIN runs u USING(run_id)
             JOIN messages m ON m.conversation_id = u.conversation_id
               AND m.message_id = 'runtime:task-completed:' || t.round_id || ':' || t.call_id
             WHERE t.round_id = ? AND t.call_id = ? AND t.status = 'completed'
               AND t.name = 'Task' COLLATE NOCASE
             ON CONFLICT(round_id, call_id) DO NOTHING",
        )
        .bind(&value.request_id)
        .bind(&value.tool_call)
        .bind(data.user_message)
        .bind(data.user_message_blob_id)
        .bind(value.round_id.as_str())
        .bind(&value.call_id);
        if let Some(mut tx) = data.transaction {
            if insert.execute(&mut *tx).await?.rows_affected() == 1 {
                tx.commit().await?;
            } else {
                tx.rollback().await?;
            }
        } else {
            insert.execute(&self.pool).await?;
        }
        Ok(())
    }

    pub(crate) async fn cursor_tool_completions(
        &self,
        checkpoint: CheckpointId,
    ) -> Result<Vec<CursorToolCard>> {
        let rows = sqlx::query_as::<_, StoredCard>(
            "WITH RECURSIVE lineage(checkpoint_id, parent_checkpoint_id, conversation_id, depth) AS (
                SELECT checkpoint_id, parent_checkpoint_id, conversation_id, 0 FROM conversation_checkpoints WHERE checkpoint_id = ?
                UNION ALL
                SELECT c.checkpoint_id, c.parent_checkpoint_id, c.conversation_id, l.depth + 1
                FROM conversation_checkpoints c JOIN lineage l ON c.checkpoint_id = l.parent_checkpoint_id
             )
             SELECT p.round_id, p.call_id, p.request_id, p.tool_call, p.user_message, p.user_message_blob_id,
                    p.file_change IS NOT NULL OR length(p.leading_steps) > 0 AS has_details
             -- Keep lineage outermost so SQLite looks up this branch by
             -- checkpoint instead of scanning calls across all conversations.
             FROM lineage l CROSS JOIN tool_round_calls t ON t.committed_checkpoint_id = l.checkpoint_id
             JOIN cursor_tool_completions p ON p.round_id = t.round_id AND p.call_id = t.call_id
             -- The running notice can be shared by branches that never saw the result.
             LEFT JOIN messages late ON t.name = 'Task' COLLATE NOCASE
               AND late.conversation_id = l.conversation_id
               AND late.message_id = 'runtime:task-completed:' || t.round_id || ':' || t.call_id
             WHERE t.status = 'completed' AND (late.message_id IS NULL OR late.message_id IN (
                 SELECT cm.message_id FROM lineage a CROSS JOIN checkpoint_messages cm
                 ON cm.checkpoint_id = a.checkpoint_id WHERE cm.message_id GLOB 'runtime:task-completed:*'
             )) ORDER BY l.depth DESC, t.completion_seq"
        ).bind(checkpoint.0).fetch_all(&self.pool).await?;
        // Do not materialize a separate copy per card in the SQLite result.
        let mut users = HashMap::<BlobId, Bytes>::new();
        let mut cards = Vec::with_capacity(rows.len());
        for StoredCard {
            mut card,
            user_message_blob_id,
        } in rows
        {
            if let Some(raw) = user_message_blob_id {
                let id = BlobId::from_bytes(&raw)?;
                card.user_message = match users.entry(id) {
                    Entry::Occupied(entry) => entry.get().clone(),
                    Entry::Vacant(entry) => {
                        let data =
                            snapshots::load_blob(self, entry.key(), "tool user message").await?;
                        entry.insert(Bytes::from(data)).clone()
                    }
                };
            }
            cards.push(card);
        }
        Ok(cards)
    }

    pub(crate) async fn cursor_tool_details(
        &self,
        card: &CursorToolCard,
    ) -> Result<(Vec<u8>, Option<FileChange>)> {
        if !card.has_details {
            return Ok((Vec::new(), None));
        }
        let (steps, encoded): (Vec<u8>, Option<String>) = sqlx::query_as(
            "SELECT leading_steps, file_change FROM cursor_tool_completions
             WHERE round_id = ? AND call_id = ?",
        )
        .bind(card.round_id.as_str())
        .bind(&card.call_id)
        .fetch_one(&self.pool)
        .await?;
        let change = match encoded {
            Some(encoded) => Some(snapshots::load(self, &encoded).await?),
            None => None,
        };
        Ok((steps, change))
    }
}

#[cfg(test)]
#[path = "cursor_tool_completions_tests.rs"]
mod tests;
