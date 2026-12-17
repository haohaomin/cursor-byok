//! Durable native tool presentation, joined to committed canonical results.
use super::Store;
use crate::{
    model::{CheckpointId, RunId},
    Error, Result,
};

pub(crate) struct CursorEditCompletion {
    pub request_id: String,
    pub tool_call: Vec<u8>,
    pub user_message: Vec<u8>,
    pub file_change: String,
}

impl Store {
    /// Persist before forwarding the canonical result. Uncommitted rows are never recovered.
    pub(crate) async fn save_cursor_edit_completion(
        &self,
        run: &RunId,
        call_id: &str,
        value: &CursorEditCompletion,
    ) -> Result<()> {
        let _write = self.writes.lock().await;
        let count = sqlx::query(
            "INSERT INTO cursor_edit_completions
             (round_id, call_id, request_id, tool_call, user_message, file_change)
             SELECT t.round_id, t.call_id, ?, ?, ?, ?
             FROM tool_round_calls t JOIN tool_rounds r USING(round_id)
             JOIN runs u ON u.run_id = r.run_id
             JOIN conversations c ON c.conversation_id = u.conversation_id
             WHERE r.run_id = ? AND t.call_id = ? AND t.status = 'pending'
               AND r.status = 'pending' AND u.status = 'running' AND c.active_run_id = u.run_id",
        )
        .bind(&value.request_id)
        .bind(&value.tool_call)
        .bind(&value.user_message)
        .bind(&value.file_change)
        .bind(run.as_str())
        .bind(call_id)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if count != 1 {
            return Err(Error::Store(
                "tool presentation has no owned pending call".into(),
            ));
        }
        Ok(())
    }

    pub(crate) async fn cursor_edit_completions(
        &self,
        checkpoint: CheckpointId,
    ) -> Result<Vec<CursorEditCompletion>> {
        let rows: Vec<(String, Vec<u8>, Vec<u8>, String)> = sqlx::query_as(
            "WITH RECURSIVE lineage(checkpoint_id, parent_checkpoint_id, depth) AS (
                SELECT checkpoint_id, parent_checkpoint_id, 0 FROM conversation_checkpoints WHERE checkpoint_id = ?
                UNION ALL
                SELECT c.checkpoint_id, c.parent_checkpoint_id, l.depth + 1
                FROM conversation_checkpoints c JOIN lineage l ON c.checkpoint_id = l.parent_checkpoint_id
             )
             SELECT p.request_id, p.tool_call, p.user_message, p.file_change
             FROM lineage l JOIN tool_round_calls t ON t.committed_checkpoint_id = l.checkpoint_id
             JOIN cursor_edit_completions p ON p.round_id = t.round_id AND p.call_id = t.call_id
             WHERE t.status = 'completed' ORDER BY l.depth DESC, t.completion_seq"
        ).bind(checkpoint.0).fetch_all(&self.pool).await?;
        Ok(rows
            .into_iter()
            .map(
                |(request_id, tool_call, user_message, file_change)| CursorEditCompletion {
                    request_id,
                    tool_call,
                    user_message,
                    file_change,
                },
            )
            .collect())
    }
}

#[cfg(test)]
#[path = "cursor_edit_completions_tests.rs"]
mod tests;
