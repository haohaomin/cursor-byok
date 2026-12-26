//! Durable native tool presentation, joined to committed canonical results.
use super::Store;
use crate::{
    model::{CheckpointId, RunId, ToolRoundId},
    Error, Result,
};

#[derive(sqlx::FromRow)]
pub(crate) struct CursorToolCompletion {
    pub request_id: String,
    pub tool_call: Vec<u8>,
    pub user_message: Vec<u8>,
    pub leading_steps: Vec<u8>,
    pub file_change: Option<String>,
    pub cli_agent_id: Option<String>,
}

impl Store {
    /// Persist before forwarding the canonical result. Uncommitted rows are never recovered.
    pub(crate) async fn save_cursor_tool_completion(
        &self,
        run: &RunId,
        call_id: &str,
        value: &CursorToolCompletion,
    ) -> Result<String> {
        let _write = self.writes.lock().await;
        let round = sqlx::query_scalar(
            "INSERT INTO cursor_tool_completions
             (round_id, call_id, request_id, tool_call, user_message, leading_steps, file_change, cli_agent_id)
             SELECT t.round_id, t.call_id, ?, ?, ?, ?, ?, ?
             FROM tool_round_calls t JOIN tool_rounds r USING(round_id)
             JOIN runs u ON u.run_id = r.run_id
             JOIN conversations c ON c.conversation_id = u.conversation_id
             WHERE r.run_id = ? AND t.call_id = ? AND t.status = 'pending'
               AND r.status = 'pending' AND u.status = 'running' AND c.active_run_id = u.run_id RETURNING round_id",
        )
        .bind(&value.request_id)
        .bind(&value.tool_call)
        .bind(&value.user_message)
        .bind(&value.leading_steps)
        .bind(&value.file_change)
        .bind(&value.cli_agent_id)
        .bind(run.as_str())
        .bind(call_id)
        .fetch_optional(&self.pool)
        .await?;
        round.ok_or_else(|| Error::Store("tool presentation has no owned pending call".into()))
    }

    /// A detached Task has already settled its tool round with the running
    /// notice. Only a committed completion message owns its eventual card.
    pub(crate) async fn save_detached_task(
        &self,
        round: &ToolRoundId,
        call_id: &str,
        value: &CursorToolCompletion,
    ) -> Result<()> {
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO cursor_tool_completions
             (round_id, call_id, request_id, tool_call, user_message, leading_steps)
             SELECT t.round_id, t.call_id, ?, ?, ?, X''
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
        .bind(&value.user_message)
        .bind(round.as_str())
        .bind(call_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub(crate) async fn cursor_tool_completions(
        &self,
        checkpoint: CheckpointId,
    ) -> Result<Vec<CursorToolCompletion>> {
        let rows = sqlx::query_as(
            "WITH RECURSIVE lineage(checkpoint_id, parent_checkpoint_id, conversation_id, depth) AS (
                SELECT checkpoint_id, parent_checkpoint_id, conversation_id, 0 FROM conversation_checkpoints WHERE checkpoint_id = ?
                UNION ALL
                SELECT c.checkpoint_id, c.parent_checkpoint_id, c.conversation_id, l.depth + 1
                FROM conversation_checkpoints c JOIN lineage l ON c.checkpoint_id = l.parent_checkpoint_id
             )
             SELECT p.request_id, p.tool_call, p.user_message, p.leading_steps, p.file_change, p.cli_agent_id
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
        Ok(rows)
    }
}

#[cfg(test)]
#[path = "cursor_tool_completions_tests.rs"]
mod tests;
