use super::*;
use crate::model::{
    ConversationId, ModelSpec, PreparedRun, PromptSpec, RunAction, RunKind, ToolCall, ToolResult,
    ToolRoundAssistant, ToolRoundId,
};

#[tokio::test]
async fn upgrade_preserves_edits_and_only_recovers_committed_tools_on_the_selected_branch() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("edits.db");
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true)
                .foreign_keys(true),
        )
        .await
        .unwrap();
    let all = sqlx::migrate!("./migrations");
    sqlx::migrate::Migrator {
        migrations: std::borrow::Cow::Owned(
            all.iter().filter(|m| m.version <= 21).cloned().collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    let old = Store {
        pool,
        writes: Default::default(),
    };
    let conversation = ConversationId::new("edits");
    let root = old.ensure_conversation(&conversation).await.unwrap();
    let run = RunId::new("edit-run");
    old.claim_run(&PreparedRun {
        run_id: run.clone(),
        cursor_request_id: None,
        conversation_id: conversation.clone(),
        kind: RunKind::Root,
        model: ModelSpec::new("model"),
        prompt: PromptSpec {
            instructions: String::new(),
            tools: vec![],
        },
        initial_messages: vec![],
        action: RunAction::Start,
        base_checkpoint_id: root,
    })
    .await
    .unwrap();
    let round = ToolRoundId::new("round");
    let calls: Vec<_> = ["committed", "uncommitted"]
        .into_iter()
        .enumerate()
        .map(|(index, call_id)| ToolCall {
            index,
            call_id: call_id.into(),
            model_call_id: "model".into(),
            name: "Write".into(),
            arguments_text: "{}".into(),
            arguments: serde_json::json!({}),
            argument_error: None,
        })
        .collect();
    old.create_tool_round(
        &round,
        &run,
        root,
        &ToolRoundAssistant {
            text: String::new(),
            thinking: String::new(),
            model_call_id: "model".into(),
            replay_state: None,
        },
        &calls,
        Some(123),
    )
    .await
    .unwrap();
    // Exercise the previous schema with a real owned edit, not just empty tables.
    sqlx::query("INSERT INTO cursor_edit_completions (round_id, call_id, request_id, tool_call, user_message, file_change) VALUES ('round', 'committed', 'request', x'010203', x'0405', 'full file snapshots')")
        .execute(old.pool()).await.unwrap();
    let before = old.tool_round(&round).await.unwrap();
    old.pool.close().await;
    let url = format!("sqlite://{}", path.display());
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(store.tool_round(&round).await.unwrap(), before);
    let value = CursorToolCompletion {
        request_id: "request".into(),
        tool_call: vec![1, 2, 3],
        user_message: vec![4, 5],
        leading_steps: vec![6, 7],
        file_change: None,
        cli_agent_id: None,
    };
    store
        .save_cursor_tool_completion(&run, "uncommitted", &value)
        .await
        .unwrap();
    let value = CursorToolCompletion {
        file_change: Some("full file snapshots".into()),
        ..value
    };
    assert!(store
        .cursor_tool_completions(root)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .save_cursor_tool_completion(&run, "committed", &value)
        .await
        .is_err());
    assert!(store
        .save_cursor_tool_completion(&RunId::new("unowned"), "committed", &value)
        .await
        .is_err());
    let committed = store
        .commit_tool_result(
            &conversation,
            &run,
            &round,
            crate::store::ToolSettlement::Completed(&ToolResult {
                call_id: "committed".into(),
                content: "success".into(),
                is_error: false,
                image: None,
            }),
        )
        .await
        .unwrap()
        .checkpoint_id;
    let messages = store.load_checkpoint_messages(committed).await.unwrap();
    let branch = store
        .import_checkpoint(
            &conversation,
            &[crate::model::CanonicalMessage::text(
                "other",
                crate::model::Role::User,
                crate::model::Origin::User,
                "different branch",
            )],
        )
        .await
        .unwrap();
    assert!(store
        .cursor_tool_completions(branch)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .cursor_tool_completions(root)
        .await
        .unwrap()
        .is_empty());
    let result = store.cursor_tool_completions(committed).await.unwrap();
    assert_eq!(result.len(), 1);
    let (leading, change) = store.cursor_tool_details(&result[0]).await.unwrap();
    assert!(leading.is_empty());
    assert_eq!(change, value.file_change);
    assert_eq!(result[0].tool_call, value.tool_call);
    assert_eq!(result[0].user_message, value.user_message);

    // Inspecting an already visible card must not materialize its snapshots.
    // Bad snapshot bytes still have to fail when the edit itself needs recovery.
    sqlx::query("UPDATE cursor_tool_completions SET file_change = CAST(X'FF' AS TEXT) WHERE call_id = 'committed'")
        .execute(store.pool()).await.unwrap();
    let cards = store.cursor_tool_completions(committed).await.unwrap();
    assert_eq!(cards[0].tool_call, value.tool_call);
    assert!(store.cursor_tool_details(&cards[0]).await.is_err());
    sqlx::query("UPDATE cursor_tool_completions SET file_change = ?, leading_steps = ? WHERE call_id = 'committed'")
        .bind(&value.file_change).bind(&value.leading_steps).execute(store.pool()).await.unwrap();
    assert!(sqlx::query("INSERT INTO cursor_tool_completions (round_id, call_id, request_id, tool_call, user_message, leading_steps, file_change) VALUES ('missing', 'missing', 'request', x'01', x'02', x'', '{}')").execute(store.pool()).await.is_err());
    assert!(
        sqlx::query("UPDATE cursor_tool_completions SET request_id = ''")
            .execute(store.pool())
            .await
            .is_err()
    );
    assert!(
        sqlx::query("UPDATE cursor_tool_completions SET leading_steps = NULL")
            .execute(store.pool())
            .await
            .is_err()
    );
    store.pool.close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(
        reopened.load_checkpoint_messages(committed).await.unwrap(),
        messages
    );
    let cards = reopened.cursor_tool_completions(committed).await.unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(
        reopened.cursor_tool_details(&cards[0]).await.unwrap(),
        (value.leading_steps, value.file_change)
    );
    sqlx::query("DELETE FROM tool_round_calls WHERE round_id = ? AND call_id = 'uncommitted'")
        .bind(round.as_str())
        .execute(reopened.pool())
        .await
        .unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cursor_tool_completions")
        .fetch_one(reopened.pool())
        .await
        .unwrap();
    assert_eq!(
        count, 1,
        "call deletion removes its uncommitted presentation"
    );
}
