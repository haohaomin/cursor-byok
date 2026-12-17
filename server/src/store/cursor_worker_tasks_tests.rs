use std::borrow::Cow;

use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};

use super::*;

#[tokio::test]
async fn worker_task_upgrade_preserves_existing_cards_and_enforces_constraints() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: Cow::Owned(all.iter().filter(|m| m.version <= 23).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO conversations(conversation_id,updated_at_ms) VALUES ('parent',123)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO cursor_subagent_runs(conversation_id,parent_tool_call_id,state)
         VALUES ('parent','shared',?)",
    )
    .bind(b"original".as_slice())
    .execute(&pool)
    .await
    .unwrap();
    all.run(&pool).await.unwrap();
    let snapshot: (Vec<u8>, i64) = sqlx::query_as(
        "SELECT state,(SELECT COUNT(*) FROM cursor_worker_tasks)
        FROM cursor_subagent_runs WHERE conversation_id='parent' AND parent_tool_call_id='shared'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(snapshot, (b"original".to_vec(), 0));
    let insert = |id: &'static str, flag: i32, time: Option<i64>| {
        sqlx::query(
            "INSERT INTO cursor_worker_tasks(conversation_id,task_key,finished,latest_question_ms)
             VALUES ('parent',?,?,?)",
        )
        .bind(id)
        .bind(flag)
        .bind(time)
        .execute(&pool)
    };
    assert!(insert("", 0, None).await.is_err());
    assert!(insert("invalid", 2, None).await.is_err());
    assert!(insert("invalid", 0, Some(-1)).await.is_err());
    insert("worker", 0, None).await.unwrap();
    assert!(insert("worker", 1, Some(10)).await.is_err());
    sqlx::query("DELETE FROM conversations WHERE conversation_id='parent'")
        .execute(&pool)
        .await
        .unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cursor_worker_tasks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

async fn record(
    store: &Store,
    conversation: &str,
    finished: bool,
    time: Option<i64>,
) -> WorkerTask {
    let mut tasks = HashMap::from([(
        "shared".to_string(),
        WorkerTask {
            finished,
            latest_question_ms: time,
        },
    )]);
    let state = store
        .record_worker_notifications(
            &ConversationId::new(conversation),
            &mut tasks,
            false,
            |_, _| panic!("no card was requested"),
        )
        .await
        .unwrap();
    assert!(matches!(state, WorkerWrite::Committed(None)));
    tasks.remove("shared").unwrap()
}

#[tokio::test]
async fn concurrent_completion_and_question_keep_both_facts_within_their_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", dir.path().join("worker.db").display());
    let first = Store::connect(&url).await.unwrap();
    let second = Store::connect(&url).await.unwrap();
    tokio::join!(
        record(&first, "a", false, Some(300)),
        record(&second, "a", true, None)
    );
    first.pool.close().await;
    second.pool.close().await;
    let reopened = Store::connect(&url).await.unwrap();
    let effective = record(&reopened, "a", false, Some(200)).await;
    assert!(effective.finished);
    assert_eq!(effective.latest_question_ms, Some(300));
    let other = record(&reopened, "b", false, None).await;
    assert!(!other.finished);
    assert_eq!(other.latest_question_ms, None);
    let newer = record(&reopened, "b", false, Some(500)).await;
    assert_eq!(newer.latest_question_ms, Some(500));
}

#[tokio::test]
async fn rejected_card_write_cannot_retire_the_workers_question() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    record(&store, "a", false, Some(300)).await;
    let mut tasks = HashMap::from([(
        "shared".to_string(),
        WorkerTask {
            finished: true,
            latest_question_ms: Some(500),
        },
    )]);
    let result = store
        .record_worker_notifications(&ConversationId::new("a"), &mut tasks, true, |_, _| {
            Ok(CursorCheckpointUpdate {
                state: b"not committed".to_vec(),
                subagent_runs: vec![("".into(), vec![])],
            })
        })
        .await;
    assert!(result.is_err());
    let task = record(&store, "a", false, None).await;
    assert!(!task.finished);
    assert_eq!(task.latest_question_ms, Some(300));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cursor_checkpoints")
        .fetch_one(&store.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
