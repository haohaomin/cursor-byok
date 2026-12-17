use super::*;
use crate::model::{
    ConversationId, ModelSpec, PreparedRun, PromptSpec, RunAction, RunKind, ToolCall, ToolResult,
    ToolRoundAssistant, ToolRoundId,
};

#[tokio::test]
async fn upgrade_preserves_calls_and_only_recovers_committed_edits_on_the_selected_branch() {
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
            all.iter().filter(|m| m.version <= 17).cloned().collect(),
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
    let before = old.tool_round(&round).await.unwrap();
    old.pool.close().await;
    let url = format!("sqlite://{}", path.display());
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(store.tool_round(&round).await.unwrap(), before);
    let value = CursorEditCompletion {
        request_id: "request".into(),
        tool_call: vec![1, 2, 3],
        user_message: vec![4, 5],
        file_change: "full file snapshots".into(),
    };
    for id in ["committed", "uncommitted"] {
        store
            .save_cursor_edit_completion(&run, id, &value)
            .await
            .unwrap();
    }
    assert!(store
        .cursor_edit_completions(root)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .save_cursor_edit_completion(&run, "committed", &value)
        .await
        .is_err());
    assert!(store
        .save_cursor_edit_completion(&RunId::new("unowned"), "committed", &value)
        .await
        .is_err());
    let committed = store
        .commit_tool_result(
            &conversation,
            &run,
            &round,
            &ToolResult {
                call_id: "committed".into(),
                content: "success".into(),
                is_error: false,
                image: None,
            },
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
        .cursor_edit_completions(branch)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .cursor_edit_completions(root)
        .await
        .unwrap()
        .is_empty());
    let result = store.cursor_edit_completions(committed).await.unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].file_change, value.file_change);
    assert_eq!(result[0].tool_call, value.tool_call);
    assert_eq!(result[0].user_message, value.user_message);
    assert!(sqlx::query("INSERT INTO cursor_edit_completions (round_id, call_id, request_id, tool_call, user_message, file_change) VALUES ('missing', 'missing', 'request', x'01', x'02', '{}')").execute(store.pool()).await.is_err());
    assert!(
        sqlx::query("UPDATE cursor_edit_completions SET request_id = ''")
            .execute(store.pool())
            .await
            .is_err()
    );
    assert!(
        sqlx::query("UPDATE cursor_edit_completions SET file_change = NULL")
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
    assert_eq!(
        reopened
            .cursor_edit_completions(committed)
            .await
            .unwrap()
            .len(),
        1
    );
    sqlx::query("DELETE FROM tool_round_calls WHERE round_id = ? AND call_id = 'uncommitted'")
        .bind(round.as_str())
        .execute(reopened.pool())
        .await
        .unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cursor_edit_completions")
        .fetch_one(reopened.pool())
        .await
        .unwrap();
    assert_eq!(
        count, 1,
        "call deletion removes its uncommitted presentation"
    );
}
