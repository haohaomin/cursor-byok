//! Exercises cleanup against a real WAL database, including its physical files.

use std::{path::Path, time::Duration};

use sqlx::{Connection, SqliteConnection};

use super::*;
use crate::{
    model::{
        CanonicalMessage, ConversationId, NewLlmCall, Origin, ProviderType, Role,
        OPENAI_CHAT_ENDPOINT,
    },
    store::{BlobEdge, BlobId},
};

const LARGE_BYTES: usize = 4 * 1024 * 1024;

async fn fixture(path: &Path) -> Store {
    let store = Store::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    store.set_detailed_logging(true).await.unwrap();
    store
        .create_model(
            &serde_json::from_value(serde_json::json!({
                "display_name": "Preserved model", "type": "openai",
                "base_url": "https://example.invalid/v1", "api_key": "synthetic-test-key",
                "tooltip_data": "test", "model_id": "synthetic-model",
            "openai_endpoint": OPENAI_CHAT_ENDPOINT
            }))
            .unwrap(),
        )
        .await
        .unwrap();
    store
        .start_llm_call(&NewLlmCall {
            alias: None,
            call_id: "call".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            provider_call_index: 0,
            model_hash: "synthetic-model".into(),
            provider_type: ProviderType::OpenAiChat,
            provider_url: "https://example.invalid".into(),
            request_type: ProviderType::OpenAiChat,
            request_url: "https://example.invalid/chat/completions".into(),
            model_id: "synthetic-model".into(),
            display_name: "Synthetic model".into(),
            reasoning_effort: None,
            fast: false,
            message_count: 1,
            tool_count: 0,
            detailed: true,
        })
        .await
        .unwrap();
    store
        .record_llm_request(
            "call",
            &serde_json::json!({}),
            &serde_json::json!({"prompt": "q".repeat(LARGE_BYTES)}),
            true,
        )
        .await
        .unwrap();
    store
        .record_llm_chunk("call", 0, 10, &vec![b'r'; LARGE_BYTES], true)
        .await
        .unwrap();
    store
        .finish_llm_call("call", "completed", Some("stop"), 20, None, None)
        .await
        .unwrap();
    store
        .start_cursor_trace_if_detailed("trace", Some("conversation"), "local_byok", None)
        .await
        .unwrap();
    store
        .append_cursor_trace_artifact(
            "trace",
            "run_sse_chunk",
            "byok_server",
            &vec![b't'; LARGE_BYTES],
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    store.finish_cursor_trace("trace", None).await.unwrap();
    // Put all fixture pages in the main file before measuring. The cleanup itself
    // must shrink both files while the application's connection pool stays open.
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(store.pool())
        .await
        .unwrap();
    store
}

fn file_bytes(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

async fn assert_reclaimed(store: &Store, path: &Path, before: u64) {
    let main = file_bytes(path);
    let wal = file_bytes(&path.with_extension("db-wal"));
    let free: i64 = sqlx::query_scalar("PRAGMA freelist_count")
        .fetch_one(store.pool())
        .await
        .unwrap();
    println!("storage bytes: before={before}, main={main}, wal={wal}, free_pages={free}");
    assert!(main < before / 4, "main database did not shrink");
    assert_eq!(wal, 0, "cleanup left the released data in the WAL file");
    assert_eq!(free, 0);
    assert_eq!(
        sqlx::query_scalar::<_, String>("PRAGMA integrity_check")
            .fetch_one(store.pool())
            .await
            .unwrap(),
        "ok"
    );
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(store.pool())
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn cleanup_preserves_standalone_checkpoint_blobs_linked_to_traces() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    store.set_detailed_logging(true).await.unwrap();
    for scope in [StatisticsStorageScope::Details, StatisticsStorageScope::All] {
        let request = format!("{scope:?}");
        store
            .start_cursor_trace_if_detailed(&request, None, "local_byok", None)
            .await
            .unwrap();
        let mut saved = Vec::new();
        for kind in ["blob_set", "blob_get"] {
            // Root messages, todos and plans have no parent in blob_edges.
            let data = format!("{request}-{kind}").into_bytes();
            let id = store.put_blob(&data, &[]).await.unwrap();
            store
                .link_cursor_trace_artifact(
                    &request,
                    kind,
                    "byok_server",
                    &id,
                    &serde_json::json!({}),
                )
                .await
                .unwrap();
            // An ordinary artifact with identical bytes shares the same storage.
            store
                .append_cursor_trace_artifact(
                    &request,
                    "run_sse_chunk",
                    "byok_server",
                    &data,
                    &serde_json::json!({}),
                )
                .await
                .unwrap();
            saved.push((id, data));
        }
        store.finish_cursor_trace(&request, None).await.unwrap();
        store.clear_statistics(scope).await.unwrap();
        assert!(store
            .cursor_trace_artifacts(&request)
            .await
            .unwrap()
            .is_empty());
        for (id, data) in saved {
            assert_eq!(store.get_blob(&id).await.unwrap(), Some(data));
        }
    }
}

#[tokio::test]
async fn cleanup_preserves_conversation_bytes_reused_by_later_traces() {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("reuse.db").display());
    let store = Store::connect(&url).await.unwrap();
    store.set_detailed_logging(true).await.unwrap();
    store
        .start_cursor_trace_if_detailed("first", None, "local_byok", None)
        .await
        .unwrap();
    // Pasted diagnostic JSON can be cached as user text before the same
    // projection is recorded in an unrelated run.
    let projection = serde_json::json!({
        "checkpoint_root_count": 0, "checkpoint_turn_count": 0,
        "conversation_history_message_count": 0, "trailing_history_message_count": 0,
        "hydrated_message_count": 0, "hydrated_image_count": 0,
        "selected_source": "local_checkpoint"
    });
    let bytes = serde_json::to_vec(&projection).unwrap();
    let id = store.put_blob(&bytes, &[]).await.unwrap();
    store
        .link_cursor_trace_artifact(
            "first",
            "blob_get",
            "byok_server",
            &id,
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    store.finish_cursor_trace("first", None).await.unwrap();
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(store.get_blob(&id).await.unwrap(), Some(bytes.clone()));
    store.pool.close().await;

    let store = Store::connect(&url).await.unwrap();
    store
        .start_cursor_trace_if_detailed("second", None, "local_byok", None)
        .await
        .unwrap();
    store
        .append_cursor_trace_artifact(
            "second",
            "history_projection",
            "byok_server",
            &bytes,
            &projection,
        )
        .await
        .unwrap();
    store.finish_cursor_trace("second", None).await.unwrap();
    store.clear_all_statistics_storage().await.unwrap();
    store.pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(store.get_blob(&id).await.unwrap(), Some(bytes));
}

#[tokio::test]
async fn cleanup_respects_conversation_writes_in_either_order_without_kv_logging() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    store.set_detailed_logging(true).await.unwrap();
    store
        .start_cursor_trace_if_detailed("trace", None, "local_byok", None)
        .await
        .unwrap();
    let before = store.put_blob(b"request", &[]).await.unwrap();
    store
        .append_cursor_trace_request(
            "trace",
            "run_request",
            "cursor_client",
            b"request",
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    for bytes in [b"response".as_slice(), b"disposable", b"response"] {
        store
            .add_cursor_trace_response_chunk("trace", "byok_server", bytes)
            .await
            .unwrap();
    }
    store.finish_cursor_trace("trace", None).await.unwrap();
    store.set_detailed_logging(false).await.unwrap();
    // A failed conversation write must roll back the ownership change too.
    let missing = BlobEdge {
        child: BlobId::digest(b"missing"),
        field_name: "missing".into(),
    };
    assert!(store.put_blob(b"disposable", &[missing]).await.is_err());
    let after = store.put_blob(b"response", &[]).await.unwrap();
    assert_eq!(
        store.cursor_trace_artifacts("trace").await.unwrap().len(),
        4
    );
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(
        store.get_blob(&before).await.unwrap().as_deref(),
        Some(b"request".as_slice())
    );
    assert_eq!(
        store.get_blob(&after).await.unwrap().as_deref(),
        Some(b"response".as_slice())
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blobs")
            .fetch_one(store.pool())
            .await
            .unwrap(),
        2
    );
}

#[tokio::test]
async fn clear_details_reclaims_files_and_preserves_history_and_shared_blobs() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let conversation = ConversationId::new("conversation");
    let history = vec![CanonicalMessage::text(
        "user-1",
        Role::User,
        Origin::User,
        "Keep this conversation.",
    )];
    let checkpoint = store
        .import_checkpoint(&conversation, &history)
        .await
        .unwrap();
    store
        .save_cursor_checkpoint(checkpoint, b"cursor presentation")
        .await
        .unwrap();
    let shared = store.put_blob(b"shared child", &[]).await.unwrap();
    let parent = store
        .put_blob(
            b"parent",
            &[BlobEdge {
                child: shared.clone(),
                field_name: "child".into(),
            }],
        )
        .await
        .unwrap();
    store
        .link_cursor_trace_artifact(
            "trace",
            "shared",
            "byok_server",
            &shared,
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    let call_before = serde_json::to_value(store.llm_call("call").await.unwrap()).unwrap();
    let trace_before = serde_json::to_value(store.cursor_trace("trace").await.unwrap()).unwrap();
    let models_before = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let before = file_bytes(&path);
    assert!(before >= (3 * LARGE_BYTES) as u64);

    let result = store.clear_statistics_storage().await.unwrap();
    assert_eq!((result.call_count, result.trace_count), (1, 1));
    assert!(store.llm_call_request("call").await.unwrap().is_none());
    assert!(store.llm_call_chunks("call").await.unwrap().is_empty());
    assert!(store
        .cursor_trace_artifacts("trace")
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        serde_json::to_value(store.llm_call("call").await.unwrap()).unwrap(),
        call_before
    );
    assert_eq!(
        serde_json::to_value(store.cursor_trace("trace").await.unwrap()).unwrap(),
        trace_before
    );
    assert_eq!(
        store.load_checkpoint_messages(checkpoint).await.unwrap(),
        history
    );
    assert_eq!(
        store.cursor_checkpoint(checkpoint).await.unwrap().unwrap(),
        b"cursor presentation"
    );
    assert_eq!(
        store.get_blob(&shared).await.unwrap().unwrap(),
        b"shared child"
    );
    assert_eq!(store.blob_closure(&[parent]).await.unwrap().len(), 2);
    assert!(store
        .get_blob(&BlobId::digest(&vec![b't'; LARGE_BYTES]))
        .await
        .unwrap()
        .is_none());
    assert!(store.detailed_logging().await.unwrap());
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        models_before
    );
    assert_reclaimed(&store, &path, before).await;

    store.pool.close().await;
    let reopened = Store::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    assert_eq!(
        reopened.load_checkpoint_messages(checkpoint).await.unwrap(),
        history
    );
    assert_eq!(
        reopened
            .cursor_checkpoint(checkpoint)
            .await
            .unwrap()
            .unwrap(),
        b"cursor presentation"
    );
    assert!(reopened.detailed_logging().await.unwrap());
    assert_eq!(
        serde_json::to_value(reopened.models().await.unwrap()).unwrap(),
        models_before
    );
    let mut continued = history.clone();
    continued.push(CanonicalMessage::text(
        "user-2",
        Role::User,
        Origin::User,
        "Continue after cleanup.",
    ));
    let next = reopened
        .import_checkpoint(&conversation, &continued)
        .await
        .unwrap();
    assert_eq!(
        reopened.load_checkpoint_messages(checkpoint).await.unwrap(),
        history
    );
    assert_eq!(
        reopened.load_checkpoint_messages(next).await.unwrap(),
        continued
    );
    reopened.pool.close().await;
}

#[tokio::test]
async fn clear_all_statistics_reclaims_files_and_can_be_repeated() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let before = file_bytes(&path);
    let conversation = ConversationId::new("preserved");
    let models_before = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let history = vec![CanonicalMessage::text(
        "user-1",
        Role::User,
        Origin::User,
        "Keep me.",
    )];
    let checkpoint = store
        .import_checkpoint(&conversation, &history)
        .await
        .unwrap();

    for _ in 0..2 {
        let result = store.clear_all_statistics_storage().await.unwrap();
        assert_eq!((result.call_count, result.trace_count), (0, 0));
        assert_eq!(
            store.load_checkpoint_messages(checkpoint).await.unwrap(),
            history
        );
        assert!(store.detailed_logging().await.unwrap());
        assert_eq!(
            serde_json::to_value(store.models().await.unwrap()).unwrap(),
            models_before
        );
        assert_reclaimed(&store, &path, before).await;
    }
    store.pool.close().await;
}

async fn pinned_reader(path: &Path) -> SqliteConnection {
    let mut reader = SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::query("BEGIN").execute(&mut reader).await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM llm_calls")
        .fetch_one(&mut reader)
        .await
        .unwrap();
    assert_eq!(count, 1);
    reader
}

async fn wait_for_deletion(store: &Store) {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if store.statistics_storage().await.unwrap().call_count == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("cleanup must commit its deletion before waiting for the reader");
}

#[tokio::test]
async fn active_reader_survives_and_queued_conversation_write_resumes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let before = file_bytes(&path);
    let mut reader = pinned_reader(&path).await;
    let cleanup = tokio::spawn({
        let store = store.clone();
        async move { store.clear_all_statistics_storage().await }
    });
    wait_for_deletion(&store).await;
    let mut writer = tokio::spawn({
        let store = store.clone();
        async move {
            store
                .ensure_conversation(&ConversationId::new("queued-conversation"))
                .await
        }
    });
    assert!(tokio::time::timeout(Duration::from_millis(50), &mut writer)
        .await
        .is_err());
    assert!(!cleanup.is_finished());
    // The existing reader retains its original snapshot. Maintenance must not
    // close its connection or interrupt its statement to force a checkpoint.
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM llm_calls")
            .fetch_one(&mut reader)
            .await
            .unwrap(),
        1
    );
    sqlx::query("COMMIT").execute(&mut reader).await.unwrap();
    cleanup.await.unwrap().unwrap();
    let checkpoint = tokio::time::timeout(Duration::from_secs(3), writer)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(store
        .load_checkpoint_messages(checkpoint)
        .await
        .unwrap()
        .is_empty());
    assert!(file_bytes(&path) < before / 4);
    reader.close().await.unwrap();
    store.pool.close().await;
}

#[tokio::test]
async fn busy_reader_reports_partial_cleanup_and_retry_reclaims_space() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let before = file_bytes(&path);
    let reader = pinned_reader(&path).await;

    let error = store.clear_all_statistics_storage().await.unwrap_err();
    assert!(
        error.to_string().contains("records were cleared"),
        "{error}"
    );
    assert!(
        error
            .to_string()
            .contains("readers prevented WAL truncation"),
        "{error}"
    );
    assert_eq!(store.statistics_storage().await.unwrap().call_count, 0);
    // A busy checkpoint must release the application write coordinator and must
    // not poison the connection pool, even while that external reader remains.
    tokio::time::timeout(
        Duration::from_secs(3),
        store.ensure_conversation(&ConversationId::new("after-busy")),
    )
    .await
    .unwrap()
    .unwrap();
    reader.close().await.unwrap();
    store.clear_all_statistics_storage().await.unwrap();
    assert_reclaimed(&store, &path, before).await;
    store.pool.close().await;
}

#[tokio::test]
async fn disconnect_after_deletion_does_not_abandon_wal_reclamation() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let before = file_bytes(&path);
    let reader = pinned_reader(&path).await;
    let caller = tokio::spawn({
        let store = store.clone();
        async move { store.clear_all_statistics_storage().await }
    });
    wait_for_deletion(&store).await;
    assert!(!caller.is_finished());
    caller.abort();
    assert!(caller.await.unwrap_err().is_cancelled());
    // A later application write waits behind the still-running cleanup. Its
    // acquisition proves that the detached cleanup has released the coordinator.
    reader.close().await.unwrap();
    let _write = tokio::time::timeout(Duration::from_secs(3), store.writes.lock())
        .await
        .unwrap();
    assert_reclaimed(&store, &path, before).await;
    drop(_write);
    store.set_detailed_logging(false).await.unwrap();
    store.pool.close().await;
}

#[tokio::test]
async fn failed_deletion_rolls_back_both_payload_types_and_keeps_store_usable() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    sqlx::query(
        "CREATE TRIGGER reject_trace_cleanup BEFORE DELETE ON cursor_run_trace_artifacts
                 BEGIN SELECT RAISE(ABORT, 'injected cleanup failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let error = store.clear_statistics_storage().await.unwrap_err();
    assert!(error.to_string().contains("injected cleanup failure"));
    assert!(!error.to_string().contains("records were cleared"));
    assert!(store.llm_call_request("call").await.unwrap().is_some());
    assert_eq!(store.llm_call_chunks("call").await.unwrap().len(), 1);
    assert_eq!(
        store.cursor_trace_artifacts("trace").await.unwrap().len(),
        1
    );
    store
        .ensure_conversation(&ConversationId::new("after-rollback"))
        .await
        .unwrap();
    sqlx::query("DROP TRIGGER reject_trace_cleanup")
        .execute(store.pool())
        .await
        .unwrap();
    let before = file_bytes(&path);
    store.clear_statistics_storage().await.unwrap();
    assert_reclaimed(&store, &path, before).await;
    store.pool.close().await;
}

#[tokio::test]
async fn tool_output_is_stored_once_and_cleanup_only_reclaims_verified_duplicates() {
    use crate::model::{RunId, ToolCall, ToolResult, ToolRoundAssistant, ToolRoundId};
    use crate::store::ToolSettlement;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("tools.db");
    let url = format!("sqlite://{}", path.display());
    let store = Store::connect(&url).await.unwrap();
    let conversation = ConversationId::new("large-read");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    let run = RunId::new("run");
    sqlx::query("INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
        VALUES ('run','large-read',?,?,'root','running',1,2)")
        .bind(root.0).bind(root.0).execute(store.pool()).await.unwrap();
    sqlx::query("UPDATE conversations SET active_run_id='run' WHERE conversation_id='large-read'")
        .execute(store.pool())
        .await
        .unwrap();
    let round = ToolRoundId::new("round");
    let call = ToolCall {
        index: 0,
        call_id: "read".into(),
        model_call_id: "model".into(),
        name: "Read".into(),
        arguments_text: "{}".into(),
        arguments: serde_json::json!({}),
        argument_error: None,
    };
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
            &[call],
            None,
        )
        .await
        .unwrap();
    let result = ToolResult {
        call_id: "read".into(),
        content: "第一行\nsecond line\r\n".repeat(8192),
        is_error: false,
        image: None,
    };
    let checkpoint = store
        .commit_tool_result(
            &conversation,
            &run,
            &round,
            ToolSettlement::Completed(&result),
        )
        .await
        .unwrap()
        .checkpoint_id;
    let history = store.load_checkpoint_messages(checkpoint).await.unwrap();
    let crate::model::MessageContent::ToolResult(tool) = &history.last().unwrap().content else {
        panic!("missing tool result")
    };
    assert_eq!(tool.content, result.content);
    let duplicate = async || {
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT result_content FROM tool_round_calls WHERE call_id='read'",
        )
        .fetch_one(store.pool())
        .await
        .unwrap()
    };
    assert!(
        duplicate().await.is_none(),
        "new settlements duplicated the checkpoint result"
    );

    for scope in [StatisticsStorageScope::Details, StatisticsStorageScope::All] {
        for content in ["different", result.content.as_str()] {
            sqlx::query("UPDATE tool_round_calls SET result_content=? WHERE call_id='read'")
                .bind(content)
                .execute(store.pool())
                .await
                .unwrap();
            store.clear_statistics(scope).await.unwrap();
            assert_eq!(
                duplicate().await.as_deref(),
                (content == "different").then_some(content),
                "{scope:?}"
            );
        }
    }
    store.pool.close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(
        reopened.load_checkpoint_messages(checkpoint).await.unwrap(),
        history
    );
}

#[tokio::test]
async fn conversation_storage_reclaims_branches_but_keeps_shared_trace_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("storage.db");
    let store = fixture(&path).await;
    let conversation = ConversationId::new("conversation");
    for id in ["first", "second"] {
        let message = CanonicalMessage::text(id, Role::User, Origin::User, id);
        let branch = store
            .import_checkpoint(&conversation, &[message])
            .await
            .unwrap();
        store.save_cursor_checkpoint(branch, b"view").await.unwrap();
    }
    for id in ["conversation", "metadata-only"] {
        store
            .update_conversation_metadata(&id.into(), Some(id), false, &[])
            .await
            .unwrap();
    }
    let shared = store.put_blob(b"trace and history", &[]).await.unwrap();
    store
        .link_cursor_trace_artifact(
            "trace",
            "shared",
            "byok_server",
            &shared,
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    let parent = store
        .put_blob(
            &vec![1; LARGE_BYTES],
            &[BlobEdge {
                child: shared.clone(),
                field_name: "child".into(),
            }],
        )
        .await
        .unwrap();
    sqlx::query("INSERT INTO generated_images(conversation_id,mime_type,data) VALUES('conversation','image/png',X'0102')").execute(store.pool()).await.unwrap();
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(store.pool())
        .await
        .unwrap();
    let before = file_bytes(&path);
    let preview = store.conversation_storage().await.unwrap();
    assert_eq!(
        (preview.conversation_count, preview.checkpoint_count),
        (1, 3)
    );
    let messages: i64 =
        sqlx::query_scalar("SELECT SUM(length(CAST(payload_json AS BLOB))) FROM messages")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(preview.content_bytes, messages + 8 + 2 + LARGE_BYTES as i64);
    assert!(store.clear_conversations(preview).await.unwrap());
    assert!(file_bytes(&path) + LARGE_BYTES as u64 / 2 < before);
    assert!(store.conversation(&conversation).await.unwrap().is_none());
    assert!(store
        .conversation_metadata(&conversation)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .conversation_metadata(&"metadata-only".into())
        .await
        .unwrap()
        .is_some());
    assert!(store.get_blob(&parent).await.unwrap().is_none());
    assert_eq!(
        store.get_blob(&shared).await.unwrap().unwrap(),
        b"trace and history"
    );
    assert_eq!(
        store.cursor_trace_artifacts("trace").await.unwrap().len(),
        2
    );
    assert!(store.llm_call("call").await.unwrap().is_some());
    assert_eq!(store.models().await.unwrap().len(), 1);
    assert_eq!(store.conversation_storage().await.unwrap().content_bytes, 0);
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(store.pool())
        .await
        .unwrap()
        .is_empty());
    store.clear_statistics_storage().await.unwrap();
    assert!(store.get_blob(&shared).await.unwrap().is_none());
}

#[tokio::test]
async fn conversation_storage_rechecks_preview_and_rolls_back_the_whole_reset() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation = ConversationId::new("keep");
    let message = CanonicalMessage::text("id", Role::User, Origin::User, "keep");
    let checkpoint = store
        .import_checkpoint(&conversation, std::slice::from_ref(&message))
        .await
        .unwrap();
    let old = store.conversation_storage().await.unwrap();
    let id = store.put_blob(b"aaa", &[]).await.unwrap();
    assert!(!store.clear_conversations(old).await.unwrap());
    let old = store.conversation_storage().await.unwrap();
    store
        .update_conversation_metadata(&conversation, Some("new"), false, &[])
        .await
        .unwrap();
    assert!(!store.clear_conversations(old).await.unwrap());
    let mut forged = store.conversation_storage().await.unwrap();
    forged.content_bytes += 1;
    assert!(!store.clear_conversations(forged).await.unwrap());
    sqlx::query("CREATE TRIGGER fail BEFORE DELETE ON blobs BEGIN SELECT RAISE(ABORT,'expected cleanup failure'); END")
        .execute(store.pool()).await.unwrap();
    let original = store.conversation_storage().await.unwrap();
    assert!(store.clear_conversations(original.clone()).await.is_err());
    assert_eq!(
        store.load_checkpoint_messages(checkpoint).await.unwrap(),
        vec![message]
    );
    assert!(store
        .conversation_metadata(&conversation)
        .await
        .unwrap()
        .is_some());
    assert!(store.get_blob(&id).await.unwrap().is_some());
    sqlx::query("DROP TRIGGER fail")
        .execute(store.pool())
        .await
        .unwrap();
    assert!(!store.clear_conversations(original).await.unwrap());
    assert!(store
        .clear_conversations(store.conversation_storage().await.unwrap())
        .await
        .unwrap());
}

#[tokio::test]
async fn conversation_storage_only_reclaims_interrupted_runs_after_exclusive_reopen() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("interrupted.db");
    let url = format!("sqlite://{}", path.display());
    let owner = fixture(&path).await;
    let id = ConversationId::new("conversation");
    let head = owner.ensure_conversation(&id).await.unwrap();
    sqlx::query(
        "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,
                          run_kind,status,created_at_ms,updated_at_ms)
         VALUES ('run','conversation',?,?,'root','running',1,2)",
    )
    .bind(head.0)
    .bind(head.0)
    .execute(owner.pool())
    .await
    .unwrap();
    sqlx::raw_sql(
        "UPDATE conversations SET active_run_id='run';
         UPDATE llm_calls SET status='running', finished_at_ms=NULL, duration_ms=NULL;",
    )
    .execute(owner.pool())
    .await
    .unwrap();
    let original = owner.conversation(&id).await.unwrap();
    let concurrent = Store::connect(&url).await.unwrap();
    for store in [&owner, &concurrent] {
        let preview = store.conversation_storage().await.unwrap();
        assert!(!store.clear_conversations(preview).await.unwrap());
        assert_eq!(store.conversation(&id).await.unwrap(), original);
    }
    concurrent.pool.close().await;
    // Even recycling every pool connection during a long provider call
    // must not let a second instance classify the live owner as interrupted.
    let serving = owner.keep_database_open().await.unwrap();
    owner.pool.close().await;
    let concurrent = Store::connect(&url).await.unwrap();
    let preview = concurrent.conversation_storage().await.unwrap();
    assert!(!concurrent.clear_conversations(preview).await.unwrap());
    concurrent.pool.close().await;
    serving.close().await.unwrap();

    let store = Store::connect(&url).await.unwrap();
    let preview = store.conversation_storage().await.unwrap();
    assert_eq!(store.conversation(&id).await.unwrap(), original);
    let status = async || {
        sqlx::query_scalar::<_, String>("SELECT status FROM llm_calls WHERE call_id='call'")
            .fetch_one(store.pool())
            .await
            .unwrap()
    };
    assert_eq!(status().await, "running");
    sqlx::query("CREATE TRIGGER reject_reset BEFORE DELETE ON runs BEGIN SELECT RAISE(ABORT,'stop reset'); END")
        .execute(store.pool()).await.unwrap();
    // The schema write invalidates the first preview. A fresh confirmation
    // reaches the failing DELETE and must roll back the call status as well.
    assert!(!store.clear_conversations(preview).await.unwrap());
    let preview = store.conversation_storage().await.unwrap();
    assert!(store.clear_conversations(preview).await.is_err());
    assert_eq!(status().await, "running");
    assert_eq!(store.conversation(&id).await.unwrap(), original);
    sqlx::query("DROP TRIGGER reject_reset")
        .execute(store.pool())
        .await
        .unwrap();
    let preview = store.conversation_storage().await.unwrap();
    assert!(store.clear_conversations(preview).await.unwrap());
    assert_eq!(status().await, "cancelled");
    assert!(store.conversation(&id).await.unwrap().is_none());
    assert!(store.llm_call_request("call").await.unwrap().is_some());
}

#[tokio::test]
async fn conversation_storage_rechecks_run_progress_and_shared_cache_owners() {
    let directory = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}/shared.db?cache=shared",
        directory.path().display()
    );
    let store = Store::connect(&url).await.unwrap();
    let id = ConversationId::new("shared");
    let head = store.ensure_conversation(&id).await.unwrap();
    sqlx::query(
        "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,
                          run_kind,status,created_at_ms,updated_at_ms)
         VALUES ('active','shared',?,?,'root','running',1,2)",
    )
    .bind(head.0)
    .bind(head.0)
    .execute(store.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE conversations SET active_run_id='active'")
        .execute(store.pool())
        .await
        .unwrap();
    let other = Store::connect(&url).await.unwrap();
    let preview = other.conversation_storage().await.unwrap();
    assert!(!other.clear_conversations(preview).await.unwrap());
    other.pool.close().await;
    store.pool.close().await;

    let restarted = Store::connect(&url).await.unwrap();
    let preview = restarted.conversation_storage().await.unwrap();
    let other = Store::connect(&url).await.unwrap();
    other.begin_provider_call(&"active".into()).await.unwrap();
    assert!(!restarted.clear_conversations(preview).await.unwrap());
    let fresh = restarted.conversation_storage().await.unwrap();
    assert!(!restarted.clear_conversations(fresh).await.unwrap());
    assert!(other.conversation(&id).await.unwrap().is_some());
}

#[tokio::test]
async fn conversation_storage_seals_only_interrupted_local_traces_on_reset() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("traces.db");
    let url = format!("sqlite://{}", path.display());
    let store = fixture(&path).await;
    let id = ConversationId::new("conversation");
    let head = store.ensure_conversation(&id).await.unwrap();
    for (request, conversation, route) in [
        ("interrupted", "conversation", "local_byok"),
        ("elsewhere", "other", "local_byok"),
        ("official", "conversation", "cursor_official"),
    ] {
        store
            .start_cursor_trace_if_detailed(request, Some(conversation), route, None)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO runs(run_id,cursor_request_id,conversation_id,base_checkpoint_id,
                             head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
             VALUES (?,?,'conversation',?,?,'root','cancelled',1,2)",
        )
        .bind(request)
        .bind(request)
        .bind(head.0)
        .bind(head.0)
        .execute(store.pool())
        .await
        .unwrap();
    }
    store
        .append_cursor_trace_request(
            "interrupted",
            "bidi_request",
            "cursor_client",
            b"old",
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    store.pool.close().await;

    let store = Store::connect(&url).await.unwrap();
    let preview = store.conversation_storage().await.unwrap();
    assert!(store.cursor_trace_is_open("interrupted").await.unwrap());
    assert!(store.clear_conversations(preview).await.unwrap());
    assert!(!store
        .start_cursor_trace_if_detailed("interrupted", Some("conversation"), "local_byok", None)
        .await
        .unwrap());
    store
        .append_cursor_trace_request(
            "interrupted",
            "bidi_request",
            "cursor_client",
            b"new",
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    let artifacts = store.cursor_trace_artifacts("interrupted").await.unwrap();
    assert_eq!(artifacts.len(), 1);
    assert_eq!(artifacts[0].data, b"old");
    let trace = store.cursor_trace("interrupted").await.unwrap().unwrap();
    assert_eq!(trace.status, "error");
    assert!(trace.finished_at_ms.is_some());
    assert_eq!(
        store.cursor_trace("trace").await.unwrap().unwrap().status,
        "completed"
    );
    for other in ["elsewhere", "official"] {
        assert!(store.cursor_trace_is_open(other).await.unwrap());
    }
}

#[tokio::test]
async fn conversation_storage_upgrades_cleanup_indexes_without_rewriting_history() {
    use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};
    let dir = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        dir.path().join("upgrade.db").display()
    );
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: std::borrow::Cow::Owned(
            all.iter().filter(|m| m.version <= 33).cloned().collect(),
        ),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::raw_sql("INSERT INTO conversations(conversation_id,current_checkpoint_id,updated_at_ms) VALUES('existing',1,0);
        INSERT INTO conversation_checkpoints(checkpoint_id,conversation_id,state_digest,created_at_ms) VALUES(1,'existing',zeroblob(32),0);")
        .execute(&pool).await.unwrap();
    pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(
        store
            .conversation(&"existing".into())
            .await
            .unwrap()
            .unwrap()
            .current_checkpoint_id
            .0,
        1
    );
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND name IN ('checkpoint_parent','checkpoint_compaction_source','trace_artifact_blob')").fetch_one(store.pool()).await.unwrap(),3);
    store.pool.close().await;
}

#[tokio::test]
async fn conversation_storage_rejects_another_instances_same_size_writes() {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}/shared.db", directory.path().display());
    let store = Store::connect(&url).await.unwrap();
    let other = Store::connect(&url).await.unwrap();
    let id = ConversationId::new("keep");
    store.ensure_conversation(&id).await.unwrap();
    other
        .update_conversation_metadata(&id, Some("old"), false, &[])
        .await
        .unwrap();
    sqlx::query("INSERT INTO cursor_worker_tasks(conversation_id,task_key,finished) VALUES('keep','task',0)").execute(other.pool()).await.unwrap();
    let preview = store.conversation_storage().await.unwrap();
    other
        .update_conversation_metadata(&id, Some("new"), false, &[])
        .await
        .unwrap();
    assert!(!store.clear_conversations(preview).await.unwrap());
    let preview = store.conversation_storage().await.unwrap();
    sqlx::query("UPDATE cursor_worker_tasks SET finished=1 WHERE task_key='task'")
        .execute(other.pool())
        .await
        .unwrap();
    assert!(!store.clear_conversations(preview).await.unwrap());
    assert!(store.conversation(&id).await.unwrap().is_some());
    assert!(store
        .clear_conversations(store.conversation_storage().await.unwrap())
        .await
        .unwrap());
}

#[tokio::test]
async fn conversation_storage_keeps_another_instances_open_trace_link() {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}/other.db", directory.path().display());
    let owner = Store::connect(&url).await.unwrap();
    owner.set_detailed_logging(true).await.unwrap();
    let head = owner.ensure_conversation(&"keep".into()).await.unwrap();
    assert!(owner
        .start_cursor_trace_if_detailed("request", Some("keep"), "local_byok", None)
        .await
        .unwrap());
    sqlx::query(
        "INSERT INTO runs(run_id,cursor_request_id,conversation_id,base_checkpoint_id,
                         head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
         VALUES ('run','request','keep',?,?,'root','completed',1,2)",
    )
    .bind(head.0)
    .bind(head.0)
    .execute(owner.pool())
    .await
    .unwrap();
    let other = Store::connect(&url).await.unwrap();
    let preview = other.conversation_storage().await.unwrap();
    assert!(!other.clear_conversations(preview).await.unwrap());
    assert!(owner.cursor_trace_is_open("request").await.unwrap());
    assert!(owner.conversation(&"keep".into()).await.unwrap().is_some());
    owner.finish_cursor_trace("request", None).await.unwrap();
    let preview = other.conversation_storage().await.unwrap();
    assert!(other.clear_conversations(preview).await.unwrap());
}
