//! Commits worker notification ordering and card state in the same transaction.
use std::collections::HashMap;

#[cfg(test)]
#[path = "cursor_worker_tasks_tests.rs"]
mod tests;

use super::{cursor_checkpoints::update_checkpoint_tx, CursorCheckpointUpdate, Store};
use crate::{
    model::{CheckpointId, ConversationId},
    Result,
};

pub(crate) enum WorkerWrite {
    Committed(Option<Vec<u8>>),
    Recover(CheckpointId),
}

#[derive(Default, sqlx::FromRow)]
pub(crate) struct WorkerTask {
    pub finished: bool,
    pub latest_question_ms: Option<i64>,
}

impl Store {
    /// Return the effective state of the tasks in this batch. A notification
    /// without a parent tool call can affect delivery without owning a card.
    pub(crate) async fn record_worker_notifications(
        &self,
        conversation: &ConversationId,
        tasks: &mut HashMap<String, WorkerTask>,
        has_cards: bool,
        update: impl FnOnce(Option<&[u8]>, &[(String, Vec<u8>)]) -> Result<CursorCheckpointUpdate>,
    ) -> Result<WorkerWrite> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let id = Self::ensure_conversation_tx(&mut tx, conversation).await?;
        // Check the head we actually locked. A summary can commit while a
        // notification is queued. Release the writer before rebuilding blobs.
        if has_cards
            && !Self::unpublished_compactions_on(&mut *tx, id)
                .await?
                .is_empty()
        {
            tx.rollback().await?;
            return Ok(WorkerWrite::Recover(id));
        }
        for (key, task) in tasks {
            *task = sqlx::query_as(
                "INSERT INTO cursor_worker_tasks(conversation_id, task_key, finished, latest_question_ms)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(conversation_id, task_key) DO UPDATE SET
                    finished = MAX(finished, excluded.finished),
                    latest_question_ms = CASE
                        WHEN latest_question_ms IS NULL OR excluded.latest_question_ms > latest_question_ms
                        THEN excluded.latest_question_ms ELSE latest_question_ms END
                 RETURNING finished, latest_question_ms",
            )
            .bind(conversation.as_str())
            .bind(key)
            .bind(task.finished)
            .bind(task.latest_question_ms)
            .fetch_one(&mut *tx)
            .await?;
        }
        let state = if has_cards {
            Some(update_checkpoint_tx(&mut tx, id, update).await?)
        } else {
            None
        };
        tx.commit().await?;
        Ok(WorkerWrite::Committed(state))
    }
}
