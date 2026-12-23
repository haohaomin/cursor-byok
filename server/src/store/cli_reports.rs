//! Reports use the exact background receipt, never an address supplied by a model.
use super::Store;
use crate::{
    model::{CheckpointId, ConversationId, RunId, RuntimeEvent},
    Result,
};

impl Store {
    pub(crate) async fn queue_cli_report(
        &self,
        round: &str,
        call: &str,
        agent: &str,
        sender: &RunId,
        event: &RuntimeEvent,
    ) -> Result<bool> {
        let _write = self.writes.lock().await;
        let parent: Option<String> = sqlx::query_scalar(
            "SELECT r.conversation_id FROM tool_rounds t JOIN runs r USING(run_id)
             WHERE t.round_id = ?",
        )
        .bind(round)
        .fetch_optional(&self.pool)
        .await?;
        let Some(parent) = parent else {
            return Ok(false);
        };
        if !self
            .cli_task(&parent, agent)
            .await?
            .is_some_and(|task| task.round_id == round && task.call_id == call && !task.finished)
        {
            return Ok(false);
        }
        // A replaced generation can no longer write, even if the same agent
        // and provider call IDs are reused by the replacement.
        let saved = sqlx::query(
            "INSERT INTO cursor_cli_reports(conversation_id, round_id, call_id, event_id, body)
             SELECT ?, ?, ?, ?, ? FROM conversations c JOIN runs r ON r.run_id = c.active_run_id
             WHERE c.conversation_id = ? AND r.run_id = ? AND r.status = 'running'
             AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ? AND runtime_event_id = ?)
             ON CONFLICT(event_id) DO NOTHING",
        )
        .bind(&parent)
        .bind(round)
        .bind(call)
        .bind(&event.event_id)
        .bind(&event.text)
        .bind(agent)
        .bind(sender.as_str())
        .bind(&parent)
        .bind(&event.event_id)
        .execute(&self.pool)
        .await?;
        Ok(saved.rows_affected() == 1)
    }

    // Move all waiting reports in send order in one transaction. A failure to
    // append leaves the queue intact. A different branch cannot consume it.
    pub(crate) async fn receive_cli_reports(
        &self,
        conversation: &ConversationId,
        run: &RunId,
        head: CheckpointId,
    ) -> Result<Option<(CheckpointId, String)>> {
        let pending: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM cursor_cli_reports WHERE conversation_id = ?)",
        )
        .bind(conversation.as_str())
        .fetch_one(&self.pool)
        .await?;
        if !pending {
            return Ok(None);
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "WITH RECURSIVE lineage(id) AS (
                 SELECT ?
                 UNION ALL
                 SELECT COALESCE(c.compacted_from_checkpoint_id, c.parent_checkpoint_id)
                 FROM conversation_checkpoints c JOIN lineage l ON c.checkpoint_id = l.id
                 WHERE c.parent_checkpoint_id IS NOT NULL
             )
             SELECT q.sequence, q.event_id, q.body FROM cursor_cli_reports q
             JOIN tool_round_calls t USING(round_id, call_id)
             WHERE q.conversation_id = ? AND t.committed_checkpoint_id IN (SELECT id FROM lineage)
             ORDER BY q.sequence",
        )
        .bind(head.0)
        .bind(conversation.as_str())
        .fetch_all(&mut *tx)
        .await?;
        let Some((_, last, _)) = rows.last() else {
            tx.rollback().await?;
            return Ok(None);
        };
        let last = last.clone();
        let mut additions = Vec::with_capacity(rows.len());
        for (sequence, event_id, text) in rows {
            additions.push(RuntimeEvent { event_id, text }.into_message());
            sqlx::query("DELETE FROM cursor_cli_reports WHERE sequence = ?")
                .bind(sequence)
                .execute(&mut *tx)
                .await?;
        }
        let next = Self::append_checkpoint_tx(&mut tx, conversation, run, head, &additions).await?;
        tx.commit().await?;
        Ok(Some((next, last)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CanonicalMessage, Origin, Role};
    use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};

    #[tokio::test]
    async fn reports_survive_upgrade_restart_and_failed_delivery_on_the_original_branch() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("reports.db");
        std::fs::File::create(&file).unwrap();
        let url = format!("sqlite://{}", file.display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        let all = sqlx::migrate!("./migrations");
        Migrator {
            migrations: std::borrow::Cow::Owned(
                all.iter().filter(|m| m.version <= 28).cloned().collect(),
            ),
            ..Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        let store = Store {
            pool,
            writes: Default::default(),
        };
        let parent = ConversationId::new("parent");
        let run = RunId::new("p");
        let child = RunId::new("w");
        let root = store.ensure_conversation(&parent).await.unwrap();
        store
            .ensure_conversation(&ConversationId::new("worker"))
            .await
            .unwrap();
        let head = store
            .import_checkpoint(
                &parent,
                &[CanonicalMessage::text(
                    "m",
                    Role::User,
                    Origin::User,
                    "start",
                )],
            )
            .await
            .unwrap();
        sqlx::query(
            "UPDATE conversations SET current_checkpoint_id=? WHERE conversation_id='parent'",
        )
        .bind(head.0)
        .execute(store.pool())
        .await
        .unwrap();
        sqlx::raw_sql(
            "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
             SELECT substr(conversation_id,1,1),conversation_id,current_checkpoint_id,current_checkpoint_id,'root','running',1,2 FROM conversations;
             UPDATE conversations SET active_run_id=substr(conversation_id,1,1);
             INSERT INTO tool_rounds(round_id,run_id,base_checkpoint_id,assistant_json,status,created_at_ms,updated_at_ms)
             SELECT 'round',run_id,base_checkpoint_id,'{}','settled',1,2 FROM runs WHERE run_id='p';
             INSERT INTO tool_round_calls(round_id,call_index,call_id,model_call_id,name,arguments_json,status,result_is_error,committed_checkpoint_id)
             SELECT round_id,0,'task','model','Task','{}','completed',0,base_checkpoint_id FROM tool_rounds;
             INSERT INTO cursor_tool_completions(round_id,call_id,request_id,tool_call,user_message,leading_steps,cli_agent_id)
             VALUES ('round','task','request',x'01',x'02',x'','worker');"
        ).execute(store.pool()).await.unwrap();
        store.pool.close().await;
        let store = Store::connect(&url).await.unwrap();
        let pending = async |db: &Store| {
            db.cli_task("parent", "worker")
                .await
                .unwrap()
                .unwrap()
                .has_report
        };
        assert!(!pending(&store).await);
        let event = |n| RuntimeEvent {
            event_id: format!("cli-report:{n}"),
            text: format!("report {n}"),
        };
        for (round, call, agent, sender) in [
            ("other", "task", "worker", &child),
            ("round", "another", "worker", &child),
            ("round", "task", "other", &child),
            ("round", "task", "worker", &run),
        ] {
            assert!(!store
                .queue_cli_report(round, call, agent, sender, &event(0))
                .await
                .unwrap());
        }
        for n in [1, 2] {
            assert!(store
                .queue_cli_report("round", "task", "worker", &child, &event(n))
                .await
                .unwrap());
            assert!(!store
                .queue_cli_report("round", "task", "worker", &child, &event(n))
                .await
                .unwrap());
        }
        assert!(pending(&store).await);
        store.pool.close().await;
        let store = Store::connect(&url).await.unwrap();
        assert!(store
            .receive_cli_reports(&parent, &run, root)
            .await
            .unwrap()
            .is_none());
        assert!(store
            .receive_cli_reports(&parent, &child, head)
            .await
            .is_err());
        assert!(pending(&store).await);
        let summary = CanonicalMessage::summary("one", "compact");
        let compact = store
            .replace_checkpoint(&parent, &run, head, std::slice::from_ref(&summary))
            .await
            .unwrap();
        let (next, last) = store
            .receive_cli_reports(&parent, &run, compact)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(last, "cli-report:2");
        assert_eq!(
            store.load_checkpoint_messages(next).await.unwrap(),
            [summary, event(1).into_message(), event(2).into_message()]
        );
        assert!(!pending(&store).await);
        assert!(!store
            .queue_cli_report("round", "task", "worker", &child, &event(1))
            .await
            .unwrap());
        assert!(store
            .receive_cli_reports(&parent, &run, next)
            .await
            .unwrap()
            .is_none());
        store
            .finish_cli_task("round", "task", "worker", Some("done"))
            .await
            .unwrap();
        assert!(!store
            .queue_cli_report("round", "task", "worker", &child, &event(3))
            .await
            .unwrap());
    }
}
