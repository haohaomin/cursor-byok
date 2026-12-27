use super::*;
use crate::model::{
    ConversationId, ModelSpec, PreparedRun, PromptSpec, RunAction, RunKind, ToolCall, ToolResult,
    ToolRoundAssistant, ToolRoundId,
};
use crate::store::BlobId;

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
    let (conversation, root, run, round) = pending_writes(&old).await;
    // Exercise the previous schema with a real owned edit, not just empty tables.
    let stored = r#"{"path":"file","before":"original","before_is_known":true,"after":"edited"}"#;
    sqlx::query("INSERT INTO cursor_edit_completions (round_id, call_id, request_id, tool_call, user_message, file_change) VALUES ('round', 'committed', 'request', x'010203', x'0405', ?)")
        .bind(stored)
        .execute(old.pool()).await.unwrap();
    let before = old.tool_round(&round).await.unwrap();
    old.pool.close().await;
    let url = format!("sqlite://{}", path.display());
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(store.tool_round(&round).await.unwrap(), before);
    let migrated: String = sqlx::query_scalar("SELECT file_change FROM cursor_tool_completions")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(migrated, stored);
    let change = FileChange {
        path: "file".into(),
        before: Some("original".into()),
        before_is_known: true,
        after: Some("edited".into()),
    };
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
        file_change: Some(&change),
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
    let committed = commit_write(&store, &conversation, &run, &round).await;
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
    let (leading, restored) = store.cursor_tool_details(&result[0]).await.unwrap();
    assert!(leading.is_empty());
    assert_eq!(restored.as_ref(), value.file_change);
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
        .bind(stored).bind(&value.leading_steps).execute(store.pool()).await.unwrap();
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
        (value.leading_steps, Some(change))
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

async fn pending_writes(store: &Store) -> (ConversationId, CheckpointId, RunId, ToolRoundId) {
    let conversation = ConversationId::new("edits");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    let run = RunId::new("edit-run");
    store
        .claim_run(&PreparedRun {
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
    store
        .create_tool_round(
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
    (conversation, root, run, round)
}

async fn commit_write(
    store: &Store,
    conversation: &ConversationId,
    run: &RunId,
    round: &ToolRoundId,
) -> CheckpointId {
    store
        .commit_tool_result(
            conversation,
            run,
            round,
            crate::store::ToolSettlement::Completed(&ToolResult {
                call_id: "committed".into(),
                content: "success".into(),
                is_error: false,
                image: None,
            }),
        )
        .await
        .unwrap()
        .checkpoint_id
}

#[tokio::test]
async fn large_user_messages_are_shared_by_cards_and_survive_cleanup() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let (conversation, _, run, round) = pending_writes(&store).await;
    let user = "long input 中文\0".repeat(512).into_bytes();
    let id = BlobId::digest(&user);
    let value = CursorToolCompletion {
        request_id: "request".into(),
        tool_call: vec![1],
        user_message: user.clone(),
        leading_steps: vec![],
        file_change: None,
        cli_agent_id: None,
    };
    assert!(store
        .save_cursor_tool_completion(&run, "missing", &value)
        .await
        .is_err());
    assert!(store.get_blob(&id).await.unwrap().is_none());
    for call in ["committed", "uncommitted"] {
        store
            .save_cursor_tool_completion(&run, call, &value)
            .await
            .unwrap();
    }
    let bytes: i64 =
        sqlx::query_scalar("SELECT sum(length(user_message)) FROM cursor_tool_completions")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(bytes, 0);
    commit_write(&store, &conversation, &run, &round).await;
    let head = store
        .commit_tool_result(
            &conversation,
            &run,
            &round,
            crate::store::ToolSettlement::Completed(&ToolResult {
                call_id: "uncommitted".into(),
                content: "success".into(),
                is_error: false,
                image: None,
            }),
        )
        .await
        .unwrap()
        .checkpoint_id;
    for scope in [false, true] {
        if scope {
            store.clear_all_statistics_storage().await.unwrap();
        } else {
            store.clear_statistics_storage().await.unwrap();
        }
        assert_eq!(store.get_blob(&id).await.unwrap().as_ref(), Some(&user));
        let cards = store.cursor_tool_completions(head).await.unwrap();
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].user_message, user);
        assert_eq!(
            cards[0].user_message.as_ptr(),
            cards[1].user_message.as_ptr()
        );
    }
    assert!(sqlx::query("DELETE FROM blobs WHERE blob_id = ?")
        .bind(id.as_bytes().as_slice())
        .execute(store.pool())
        .await
        .is_err());
    assert!(
        sqlx::query("UPDATE cursor_tool_completions SET user_message = X'01'")
            .execute(store.pool())
            .await
            .is_err()
    );
    sqlx::query("UPDATE blobs SET data = X'01' WHERE blob_id = ?")
        .bind(id.as_bytes().as_slice())
        .execute(store.pool())
        .await
        .unwrap();
    assert!(store.cursor_tool_completions(head).await.is_err());
}

#[tokio::test]
async fn upgrade_keeps_inline_owners_until_cleanup_proves_an_exact_copy() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        dir.path().join("cards.db").display()
    );
    let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
    let all = sqlx::migrate!("./migrations");
    sqlx::migrate::Migrator {
        migrations: std::borrow::Cow::Owned(
            all.iter().filter(|m| m.version <= 32).cloned().collect(),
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
    let (conversation, _, run, round) = pending_writes(&old).await;
    let user = vec![7u8; 4096];
    sqlx::query(
        "INSERT INTO cursor_tool_completions
        (round_id, call_id, request_id, tool_call, user_message, leading_steps)
        VALUES ('round','committed','request',X'01',?,X'')",
    )
    .bind(&user)
    .execute(old.pool())
    .await
    .unwrap();
    let head = commit_write(&old, &conversation, &run, &round).await;
    old.pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    let inline = async || {
        sqlx::query_scalar::<_, i64>("SELECT length(user_message) FROM cursor_tool_completions")
            .fetch_one(store.pool())
            .await
            .unwrap()
    };
    assert_eq!(inline().await, 4096);
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(inline().await, 4096);
    let id = store.put_blob(&user, &[]).await.unwrap();
    sqlx::query("UPDATE blobs SET data=X'00' WHERE blob_id=?")
        .bind(id.as_bytes().as_slice())
        .execute(store.pool())
        .await
        .unwrap();
    store.clear_all_statistics_storage().await.unwrap();
    assert_eq!(inline().await, 4096);
    sqlx::query("UPDATE blobs SET data=? WHERE blob_id=?")
        .bind(&user)
        .bind(id.as_bytes().as_slice())
        .execute(store.pool())
        .await
        .unwrap();
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(inline().await, 0);
    let cards = store.cursor_tool_completions(head).await.unwrap();
    assert_eq!(cards[0].user_message, user);
}

fn edit(change: &FileChange) -> CursorToolCompletion<'_> {
    CursorToolCompletion {
        request_id: "request".into(),
        tool_call: vec![1],
        user_message: vec![2],
        leading_steps: vec![3],
        file_change: Some(change),
        cli_agent_id: None,
    }
}

#[tokio::test]
async fn edit_owns_snapshots_only_when_the_card_is_saved_and_survives_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", dir.path().join("snapshots.db").display());
    let store = Store::connect(&url).await.unwrap();
    let (conversation, _, run, round) = pending_writes(&store).await;
    let before = "旧正文🙂\r\n".repeat(8000);
    let after = "新正文\0\n".repeat(8000);
    let mut tx = store.pool.begin().await.unwrap();
    let id = Store::put_trace_blob_tx(&mut tx, before.as_bytes())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let new_id = BlobId::digest(after.as_bytes());
    let change = FileChange {
        path: "document".into(),
        before: Some(before),
        before_is_known: true,
        after: Some(after),
    };
    let value = edit(&change);
    let trace_only = async || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM trace_only_blobs WHERE blob_id=?")
            .bind(id.as_bytes().as_slice())
            .fetch_one(store.pool())
            .await
            .unwrap()
    };
    assert!(store
        .save_cursor_tool_completion(&RunId::new("other"), "committed", &value)
        .await
        .is_err());
    assert_eq!(trace_only().await, 1);
    assert!(store.get_blob(&new_id).await.unwrap().is_none());
    store
        .save_cursor_tool_completion(&run, "committed", &value)
        .await
        .unwrap();
    assert_eq!(trace_only().await, 0);
    let checkpoint = commit_write(&store, &conversation, &run, &round).await;
    store.clear_statistics_storage().await.unwrap();
    store.clear_all_statistics_storage().await.unwrap();
    store.pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    let cards = store.cursor_tool_completions(checkpoint).await.unwrap();
    assert_eq!(
        store.cursor_tool_details(&cards[0]).await.unwrap(),
        (vec![3], Some(change))
    );
    for query in [
        "UPDATE blobs SET data = X'6162' WHERE blob_id = ?",
        "DELETE FROM blobs WHERE blob_id = ?",
    ] {
        sqlx::query(query)
            .bind(new_id.as_bytes().as_slice())
            .execute(store.pool())
            .await
            .unwrap();
        let cards = store.cursor_tool_completions(checkpoint).await.unwrap();
        assert_eq!(cards.len(), 1);
        assert!(store.cursor_tool_details(&cards[0]).await.is_err());
    }
}

#[tokio::test]
async fn recovery_distinguishes_missing_empty_unknown_and_literal_reference_text() {
    let (store, _) = Store::counting_checkouts().await;
    let large = "a".repeat(256);
    let literal = r#"{"blob_id":"literal"}"#;
    for (before, known, after) in [
        (None, true, Some("")),
        (Some(""), true, None),
        (Some(""), false, None),
        (Some(literal), true, Some(large.as_str())),
        (Some(large.as_str()), true, Some(large.as_str())),
    ] {
        let change = FileChange {
            path: "file".into(),
            before: before.map(str::to_owned),
            before_is_known: known,
            after: after.map(str::to_owned),
        };
        let mut tx = store.pool.begin().await.unwrap();
        let encoded = snapshots::save(&mut tx, &change).await.unwrap();
        tx.commit().await.unwrap();
        assert!(!encoded.contains(&large));
        assert_eq!(snapshots::load(&store, &encoded).await.unwrap(), change);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blobs")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn cleanup_reclaims_only_exact_copies_of_durable_edit_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", dir.path().join("cleanup.db").display());
    let store = Store::connect(&url).await.unwrap();
    let (conversation, _, run, round) = pending_writes(&store).await;
    let before = "original\0\r\n".repeat(1000);
    let after = "中🙂\r\n".repeat(1000);
    let change = FileChange {
        path: "file".into(),
        before: Some(before.clone()),
        before_is_known: true,
        after: Some(after.clone()),
    };
    let inline = serde_json::json!({
        "path": "file", "before": before, "before_is_known": true, "after": after,
    })
    .to_string();
    store
        .save_cursor_tool_completion(&run, "committed", &edit(&change))
        .await
        .unwrap();
    let checkpoint = commit_write(&store, &conversation, &run, &round).await;
    let card = store
        .cursor_tool_completions(checkpoint)
        .await
        .unwrap()
        .remove(0);
    let overwrite = async |value: &str| {
        sqlx::query(
            "UPDATE cursor_tool_completions SET file_change = ? WHERE call_id = 'committed'",
        )
        .bind(value)
        .execute(store.pool())
        .await
        .unwrap();
    };
    let persisted = async || {
        sqlx::query_scalar::<_, String>(
            "SELECT file_change FROM cursor_tool_completions WHERE call_id='committed'",
        )
        .fetch_one(store.pool())
        .await
        .unwrap()
    };

    let id = BlobId::digest(after.as_bytes());
    for defect in ["corrupt", "missing"] {
        let query = match defect {
            "corrupt" => "UPDATE blobs SET data=X'6162' WHERE blob_id=?",
            _ => "DELETE FROM blobs WHERE blob_id=?",
        };
        sqlx::query(query)
            .bind(id.as_bytes().as_slice())
            .execute(store.pool())
            .await
            .unwrap();
        overwrite(&inline).await;
        store.clear_statistics_storage().await.unwrap();
        let saved: serde_json::Value = serde_json::from_str(&persisted().await).unwrap();
        assert_eq!(
            saved["before"]["blob_id"],
            BlobId::digest(before.as_bytes()).to_base64()
        );
        assert_eq!(saved["after"], after);
        assert_eq!(
            store.cursor_tool_details(&card).await.unwrap().1.as_ref(),
            Some(&change)
        );
    }

    store.put_blob(after.as_bytes(), &[]).await.unwrap();
    let malformed = inline.trim_end_matches('}');
    overwrite(malformed).await;
    store.clear_all_statistics_storage().await.unwrap();
    assert_eq!(persisted().await, malformed);
    overwrite(&inline).await;
    sqlx::query("CREATE TRIGGER reject_edit BEFORE UPDATE ON cursor_tool_completions BEGIN SELECT RAISE(ABORT, 'edit failed'); END")
        .execute(store.pool()).await.unwrap();
    assert!(store.clear_statistics_storage().await.is_err());
    assert_eq!(persisted().await, inline);
    sqlx::query("DROP TRIGGER reject_edit")
        .execute(store.pool())
        .await
        .unwrap();
    store.clear_all_statistics_storage().await.unwrap();
    let compacted = persisted().await;
    assert!(compacted.len() < 512);
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(persisted().await, compacted);
    store.pool.close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(
        reopened.cursor_tool_details(&card).await.unwrap().1,
        Some(change)
    );
}
