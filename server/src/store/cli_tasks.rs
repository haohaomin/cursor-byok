//! Only committed background receipts on the selected branch authorize Await.
use super::Store;
use crate::Result;

#[derive(sqlx::FromRow)]
pub(crate) struct CliTask {
    pub round_id: String,
    pub call_id: String,
    pub finished: bool,
    pub has_report: bool,
    pub answer: Option<String>,
}

impl Store {
    // A child can connect after its parent request has already ended. The
    // transport carries no round ID, so never guess between matching receipts.
    pub(crate) async fn cli_parent_round(
        &self,
        request: &str,
        call: &str,
        agent: &str,
    ) -> Result<Option<String>> {
        let mut rows = sqlx::query_scalar(
            "SELECT p.round_id FROM cursor_tool_completions p
             JOIN tool_round_calls t USING(round_id, call_id)
             WHERE p.request_id = ? AND p.call_id = ? AND p.cli_agent_id = ?
               AND t.status = 'completed' AND t.result_is_error = 0 LIMIT 2",
        )
        .bind(request)
        .bind(call)
        .bind(agent)
        .fetch_all(&self.pool)
        .await?;
        Ok(if rows.len() == 1 { rows.pop() } else { None })
    }

    pub(crate) async fn finish_cli_task(
        &self,
        round: &str,
        call: &str,
        agent: &str,
        answer: Option<&str>,
    ) -> Result<()> {
        let _write = self.writes.lock().await;
        sqlx::query(
            "UPDATE cursor_tool_completions SET cli_finished = 1, cli_answer = ?
             WHERE round_id = ? AND call_id = ? AND cli_agent_id = ? AND cli_finished = 0",
        )
        .bind(answer)
        .bind(round)
        .bind(call)
        .bind(agent)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub(crate) async fn cli_task(
        &self,
        conversation: &str,
        agent: &str,
    ) -> Result<Option<CliTask>> {
        let row = sqlx::query_as(
            "WITH RECURSIVE lineage(id, depth) AS (
                SELECT current_checkpoint_id, 0 FROM conversations WHERE conversation_id = ?
                UNION ALL
                SELECT COALESCE(c.compacted_from_checkpoint_id, c.parent_checkpoint_id), l.depth + 1
                FROM conversation_checkpoints c JOIN lineage l ON c.checkpoint_id = l.id
                WHERE c.parent_checkpoint_id IS NOT NULL
             ), receipts AS (
                SELECT p.round_id, p.call_id, p.cli_finished, l.depth, t.completion_seq,
                       json_type(t.arguments_json, '$.resume') = 'text' AND
                       trim(json_extract(t.arguments_json, '$.resume'), ?) = p.cli_agent_id AS resumed
                FROM lineage l CROSS JOIN tool_round_calls t ON t.committed_checkpoint_id = l.id
                JOIN cursor_tool_completions p USING(round_id, call_id)
                WHERE t.status = 'completed' AND t.result_is_error = 0 AND p.cli_agent_id = ?
             ), latest AS (
                SELECT round_id, call_id, resumed FROM receipts ORDER BY depth, completion_seq DESC LIMIT 1
             )
             SELECT p.round_id, p.call_id, p.cli_finished AS finished, p.cli_answer AS answer,
                    EXISTS(SELECT 1 FROM cursor_cli_reports q
                           WHERE q.round_id = l.round_id AND q.call_id = l.call_id) AS has_report
             FROM latest l JOIN cursor_tool_completions p USING(round_id, call_id)
             -- Only a resume can supersede an earlier, already finished turn.
             WHERE NOT EXISTS (
                SELECT 1 FROM receipts r WHERE (r.round_id, r.call_id) <> (l.round_id, l.call_id)
                  AND (r.cli_finished = 0 OR l.resumed IS NOT 1)
             )",
        )
        .bind(conversation)
        .bind(crate::model::TOOL_WHITESPACE)
        .bind(agent)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::{
            CanonicalMessage, ConversationId, Origin, Role, RunId, ToolCall, ToolResult,
            ToolRoundAssistant, ToolRoundId,
        },
        store::{CursorToolCompletion, ToolSettlement},
    };

    #[tokio::test]
    async fn upgrade_and_resume_keep_results_on_the_acknowledging_branch() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let all = sqlx::migrate!("./migrations");
        sqlx::migrate::Migrator {
            migrations: std::borrow::Cow::Owned(
                all.iter().filter(|m| m.version <= 26).cloned().collect(),
            ),
            ..sqlx::migrate::Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        let store = Store {
            pool,
            writes: Default::default(),
        };
        let conversation = ConversationId::new("parent");
        let root = store.ensure_conversation(&conversation).await.unwrap();
        let run = RunId::new("run");
        sqlx::query("INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
            VALUES ('run','parent',?,?,'root','running',1,2)")
            .bind(root.0).bind(root.0).execute(store.pool()).await.unwrap();
        sqlx::query("UPDATE conversations SET active_run_id='run' WHERE conversation_id='parent'")
            .execute(store.pool())
            .await
            .unwrap();

        let mut head = root;
        for id in ["old", "first", "second", "overlap"] {
            let round = ToolRoundId::new(id);
            let args = if id == "second" {
                serde_json::json!({"resume":"agent"})
            } else {
                serde_json::json!({})
            };
            store
                .create_tool_round(
                    &round,
                    &run,
                    head,
                    &ToolRoundAssistant {
                        text: String::new(),
                        thinking: String::new(),
                        model_call_id: id.into(),
                        replay_state: None,
                    },
                    &[ToolCall {
                        index: 0,
                        call_id: "call".into(),
                        model_call_id: id.into(),
                        name: "Task".into(),
                        arguments_text: args.to_string(),
                        arguments: args,
                        argument_error: None,
                    }],
                    Some(12),
                )
                .await
                .unwrap();
            if id == "old" {
                sqlx::query("INSERT INTO cursor_tool_completions(round_id,call_id,request_id,tool_call,user_message,leading_steps)
                    VALUES ('old','call','request',x'01',x'02',x'')")
                    .execute(store.pool()).await.unwrap();
                all.run(store.pool()).await.unwrap();
            } else {
                let stored = store
                    .save_cursor_tool_completion(
                        &run,
                        "call",
                        &CursorToolCompletion {
                            request_id: "request".into(),
                            tool_call: vec![3],
                            user_message: vec![4],
                            leading_steps: vec![],
                            file_change: None,
                            cli_agent_id: Some("agent".into()),
                        },
                    )
                    .await
                    .unwrap();
                assert_eq!(stored, id);
                if id == "first" {
                    store
                        .finish_cli_task(id, "call", "agent", Some("first answer"))
                        .await
                        .unwrap();
                    assert!(store.cli_task("parent", "agent").await.unwrap().is_none());
                }
            }
            head = store
                .commit_tool_result(
                    &conversation,
                    &run,
                    &round,
                    ToolSettlement::Completed(&ToolResult {
                        call_id: "call".into(),
                        content: "receipt".into(),
                        is_error: false,
                        image: None,
                    }),
                )
                .await
                .unwrap()
                .checkpoint_id;
            if id == "old" {
                let cards = store.cursor_tool_completions(head).await.unwrap();
                assert_eq!(cards[0].tool_call, [1]);
                let agent: Option<String> = sqlx::query_scalar(
                    "SELECT cli_agent_id FROM cursor_tool_completions WHERE round_id = 'old' AND call_id = 'call'",
                ).fetch_one(store.pool()).await.unwrap();
                assert!(agent.is_none());
                assert!(!cards[0].has_details);
                assert!(store.cli_task("parent", "agent").await.unwrap().is_none());
            } else if id == "first" {
                assert_eq!(
                    store
                        .cli_parent_round("request", "call", "agent")
                        .await
                        .unwrap()
                        .as_deref(),
                    Some("first")
                );
                assert!(store
                    .cli_parent_round("request", "call", "other")
                    .await
                    .unwrap()
                    .is_none());
                store
                    .finish_cli_task(id, "call", "agent", None)
                    .await
                    .unwrap();
                let summary =
                    CanonicalMessage::text("summary", Role::User, Origin::Runtime, "summary");
                head = store
                    .replace_checkpoint(&conversation, &run, head, &[summary])
                    .await
                    .unwrap();
                assert_eq!(
                    store
                        .cli_task("parent", "agent")
                        .await
                        .unwrap()
                        .unwrap()
                        .answer
                        .as_deref(),
                    Some("first answer")
                );
                assert!(store.cli_task("other", "agent").await.unwrap().is_none());
                assert!(store.cli_task("parent", "other").await.unwrap().is_none());
            } else if id == "second" {
                assert!(store
                    .cli_parent_round("request", "call", "agent")
                    .await
                    .unwrap()
                    .is_none());
                store
                    .finish_cli_task(id, "call", "other", Some("wrong"))
                    .await
                    .unwrap();
                let next = store.cli_task("parent", "agent").await.unwrap().unwrap();
                assert_eq!(next.round_id, "second");
                assert!(!next.finished && next.answer.is_none());
                // Canonical history retains the provider's exact untrimmed arguments.
                for (resume, found) in [
                    ("other", false),
                    ("ag ent", false),
                    (" \t\u{feff}agent\u{3000}\n", true),
                ] {
                    sqlx::query(
                        "UPDATE tool_round_calls SET arguments_json=? WHERE round_id='second'",
                    )
                    .bind(serde_json::json!({"resume": resume}).to_string())
                    .execute(store.pool())
                    .await
                    .unwrap();
                    assert_eq!(
                        store.cli_task("parent", "agent").await.unwrap().is_some(),
                        found,
                        "{resume:?}"
                    );
                }
                store
                    .finish_cli_task(id, "call", "agent", None)
                    .await
                    .unwrap();
                let stopped = store.cli_task("parent", "agent").await.unwrap().unwrap();
                assert!(stopped.finished && stopped.answer.is_none());
            } else {
                assert!(store.cli_task("parent", "agent").await.unwrap().is_none());
            }
            sqlx::query(
                "UPDATE conversations SET current_checkpoint_id=? WHERE conversation_id='parent'",
            )
            .bind(root.0)
            .execute(store.pool())
            .await
            .unwrap();
            assert!(store.cli_task("parent", "agent").await.unwrap().is_none());
            sqlx::query(
                "UPDATE conversations SET current_checkpoint_id=? WHERE conversation_id='parent'",
            )
            .bind(head.0)
            .execute(store.pool())
            .await
            .unwrap();
        }
    }
}
