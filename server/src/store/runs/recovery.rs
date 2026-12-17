//! Preserve child launches across an interrupted parent's ownership transfer.
use crate::{
    model::{
        message_additions, CheckpointId, ConversationId, PreparedRun, RunAction, RunId, ToolResult,
        ToolRoundId,
    },
    store::{Store, ToolRoundSnapshot, ToolSettlement},
    Error, Result,
};

pub(super) const STARTED_SUBAGENT: &str = "SELECT DISTINCT conversation_id FROM runs
             WHERE parent_run_id = ?1 AND parent_tool_call_id = ?2 AND run_kind = 'subagent'
               AND (SELECT COUNT(*) FROM tool_rounds t JOIN tool_round_calls a USING(round_id)
                    WHERE t.run_id = ?1 AND a.call_id = ?2) = 1
             LIMIT 2";

pub(super) struct TaskRecovery {
    pub(super) head: CheckpointId,
    pub(super) ids: Vec<String>,
    late: Vec<ToolResult>,
}

fn changed_task() -> Error {
    Error::Store("pending Task changed during Resume".into())
}

impl Store {
    /// The child can arrive after the parent stream closes. Only the current
    /// owner or its interrupted head can establish the link, never an older turn.
    pub(crate) async fn fork_source(
        &self,
        request: &str,
        call: &str,
        child: &str,
    ) -> Result<Option<ToolRoundId>> {
        let rounds: Vec<String> = sqlx::query_scalar(
            "SELECT t.round_id FROM runs r
             JOIN conversations c ON c.conversation_id = r.conversation_id
             JOIN tool_rounds t ON t.run_id = r.run_id
             JOIN tool_round_calls a ON a.round_id = t.round_id
             WHERE r.cursor_request_id = ? AND r.conversation_id != ? AND a.call_id = ?
               AND a.name = 'Task' COLLATE NOCASE
               AND c.current_checkpoint_id = r.head_checkpoint_id
               AND ((c.active_run_id = r.run_id AND r.status = 'running' AND a.status IN ('pending', 'unfinished'))
                 OR (c.active_run_id IS NULL AND r.status IN ('cancelled', 'failed') AND a.status = 'unfinished'))
             LIMIT 2",
        )
        .bind(request)
        .bind(child)
        .bind(call)
        .fetch_all(&self.pool)
        .await?;
        Ok(match rounds.as_slice() {
            [id] => Some(ToolRoundId::new(id)),
            _ => None,
        })
    }

    /// Parent links identify calls within a run. A reused call ID or more
    /// than one child conversation cannot identify a particular launch.
    pub(in crate::store) async fn started_subagent_tx(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        parent: &RunId,
        call: &str,
    ) -> Result<Option<ConversationId>> {
        let children: Vec<String> = sqlx::query_scalar(STARTED_SUBAGENT)
            .bind(parent.as_str())
            .bind(call)
            .fetch_all(&mut **tx)
            .await?;
        Ok(match children.as_slice() {
            [id] => Some(ConversationId::new(id)),
            _ => None,
        })
    }

    pub(crate) async fn recoverable_task_round(
        &self,
        conversation: &ConversationId,
        started_at_ms: u64,
    ) -> Result<Option<ToolRoundSnapshot>> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT t.round_id FROM conversations c
             JOIN runs r ON r.conversation_id = c.conversation_id
             JOIN tool_rounds t ON t.run_id = r.run_id
             WHERE c.conversation_id = ? AND t.created_at_ms = ?
               AND c.current_checkpoint_id = r.head_checkpoint_id
               AND ((r.run_id = c.active_run_id AND r.status = 'running')
                 OR (c.active_run_id IS NULL AND r.status IN ('cancelled', 'failed')))
               AND EXISTS (SELECT 1 FROM tool_round_calls a WHERE a.round_id = t.round_id
                 AND a.name = 'Task' COLLATE NOCASE AND a.status IN ('pending', 'unfinished'))
             LIMIT 2",
        )
        .bind(conversation.as_str())
        .bind(
            i64::try_from(started_at_ms)
                .map_err(|_| Error::Protocol("invalid tool timestamp".into()))?,
        )
        .fetch_all(&self.pool)
        .await?;
        match ids.as_slice() {
            [id] => self.tool_round(&ToolRoundId::new(id)).await,
            _ => Ok(None),
        }
    }

    /// Recheck ownership in the takeover transaction. A competing settlement
    /// after preparation must not be overwritten by a stale Resume.
    pub(super) async fn recover_started_tasks(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        prepared: &PreparedRun,
    ) -> Result<TaskRecovery> {
        let mut recovery = TaskRecovery {
            head: prepared.base_checkpoint_id,
            ids: Vec::new(),
            late: Vec::new(),
        };
        let RunAction::Resume {
            pending_tool_round: Some(pending),
        } = &prepared.action
        else {
            return Ok(recovery);
        };
        let Some(round) = &pending.source_round else {
            return Ok(recovery);
        };
        // The interrupted call can already be durable while finish_run still
        // waits for the last Cursor checkpoint. Inspect the calls and the
        // current owner in one snapshot, not just the run's terminal flag.
        let rows: Vec<(String, String, bool, bool)> = sqlx::query_as(
            "SELECT r.run_id, a.call_id, a.status='unfinished',
                    (r.run_id = c.active_run_id AND r.head_checkpoint_id = ? AND a.status = 'pending')
             FROM tool_rounds t JOIN runs r USING(run_id)
             JOIN conversations c USING(conversation_id) JOIN tool_round_calls a USING(round_id)
             WHERE t.round_id = ? AND r.conversation_id = ? AND c.current_checkpoint_id = r.head_checkpoint_id
               AND a.status IN ('pending', 'unfinished')
               AND ((r.run_id = c.active_run_id AND r.status = 'running')
                 OR (c.active_run_id IS NULL AND r.status IN ('cancelled', 'failed')))",
        )
        .bind(prepared.base_checkpoint_id.0)
        .bind(round.as_str())
        .bind(prepared.conversation_id.as_str())
        .fetch_all(&mut **tx)
        .await?;
        let parent = RunId::new(rows.first().ok_or_else(changed_task)?.0.clone());
        let in_place = rows.iter().all(|(_, _, _, pending)| *pending);
        if !in_place && !rows.iter().any(|(_, _, interrupted, _)| *interrupted) {
            return Err(changed_task());
        }
        let outstanding: std::collections::HashSet<_> =
            rows.iter().map(|(_, id, _, _)| id.as_str()).collect();
        if outstanding.len() != pending.calls.len()
            || pending
                .calls
                .iter()
                .any(|call| !outstanding.contains(call.call_id.as_str()))
        {
            return Err(changed_task());
        }
        for call in pending
            .calls
            .iter()
            .filter(|call| call.name.eq_ignore_ascii_case("Task"))
        {
            let Some(child) = Self::started_subagent_tx(tx, &parent, &call.call_id).await? else {
                continue;
            };
            let reply = ToolResult::lost_task_reply(&call.call_id, &child);
            if in_place {
                recovery.head = Self::commit_tool_result_tx(
                    tx,
                    &prepared.conversation_id,
                    &parent,
                    round,
                    ToolSettlement::Synthetic(&reply),
                )
                .await?
                .checkpoint_id;
                recovery.ids.push(call.call_id.clone());
            } else {
                recovery.late.push(reply);
            }
        }
        Ok(recovery)
    }
}

impl TaskRecovery {
    /// The old interruption is immutable. Commit proof of a late launch on
    /// the replacement, in the transaction that moves the conversation head.
    pub(super) async fn settle_late_children(
        &mut self,
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        prepared: &PreparedRun,
    ) -> Result<Option<CheckpointId>> {
        if self.late.is_empty() {
            return Ok(None);
        }
        let RunAction::Resume {
            pending_tool_round: Some(pending),
        } = &prepared.action
        else {
            return Err(changed_task());
        };
        if !prepared.initial_messages.is_empty() {
            let history = Store::load_checkpoint_messages_tx(tx, self.head.0).await?;
            let additions = message_additions(history, &prepared.initial_messages)?;
            if !additions.is_empty() {
                self.head = Store::append_checkpoint_tx(
                    tx,
                    &prepared.conversation_id,
                    &prepared.run_id,
                    self.head,
                    &additions,
                )
                .await?;
            }
        }
        let base = self.head;
        let round = ToolRoundId::resume(&prepared.run_id);
        Store::create_tool_round_tx(
            tx,
            &round,
            &prepared.run_id,
            base,
            &pending.assistant,
            &pending.calls,
            Some(pending.started_at_ms),
        )
        .await?;
        for reply in &self.late {
            self.head = Store::commit_tool_result_tx(
                tx,
                &prepared.conversation_id,
                &prepared.run_id,
                &round,
                ToolSettlement::Synthetic(reply),
            )
            .await?
            .checkpoint_id;
            self.ids.push(reply.call_id.clone());
        }
        Ok(Some(base))
    }
}
