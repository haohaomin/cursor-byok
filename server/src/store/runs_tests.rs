use std::borrow::Cow;

use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};

use super::{recovery::STARTED_SUBAGENT, *};

#[tokio::test]
async fn parent_task_index_preserves_links_and_rejects_ambiguous_launches() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: Cow::Owned(all.iter().filter(|m| m.version <= 24).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(
        "INSERT INTO conversations(conversation_id,updated_at_ms) VALUES ('p',1),('a',1),('b',1);
         INSERT INTO conversation_checkpoints(checkpoint_id,conversation_id,state_digest,created_at_ms)
         VALUES (1,'p',zeroblob(32),1),(2,'a',zeroblob(32),1),(3,'b',zeroblob(32),1);
         INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,
                          parent_run_id,parent_tool_call_id,status,created_at_ms,updated_at_ms)
         VALUES ('p','p',1,1,'root',NULL,NULL,'running',1,1),
                ('a1','a',2,2,'subagent','p','task','completed',2,3),
                ('a2','a',2,2,'subagent','p','task','running',4,5);
         INSERT INTO tool_rounds(round_id,run_id,base_checkpoint_id,assistant_json,status,created_at_ms,updated_at_ms)
         VALUES ('first','p',1,'{}','pending',1,1), ('second','p',1,'{}','pending',2,2);
         INSERT INTO tool_round_calls(round_id,call_index,call_id,model_call_id,name,arguments_json,status)
         VALUES ('first',0,'task','model','Task','{}','pending');",
    )
    .execute(&pool)
    .await
    .unwrap();
    all.run(&pool).await.unwrap();
    let plan = sqlx::query(&format!("EXPLAIN QUERY PLAN {STARTED_SUBAGENT}"))
        .bind("p")
        .bind("task")
        .fetch_all(&pool)
        .await
        .unwrap();
    let details: Vec<_> = plan.iter().map(|r| r.get::<&str, _>(3)).collect();
    assert!(
        details
            .iter()
            .any(|s| s.contains("SEARCH runs") && s.contains("runs_parent_task")),
        "{details:?}"
    );

    let mut tx = pool.begin().await.unwrap();
    let parent = RunId::new("p");
    assert_eq!(
        Store::started_subagent_tx(&mut tx, &parent, "task")
            .await
            .unwrap(),
        Some(ConversationId::new("a"))
    );
    sqlx::query(
        "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,
                          parent_run_id,parent_tool_call_id,status,created_at_ms,updated_at_ms)
         VALUES ('b','b',3,3,'subagent','p','task','running',6,6)",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        Store::started_subagent_tx(&mut tx, &parent, "task")
            .await
            .unwrap(),
        None
    );
    sqlx::query("UPDATE runs SET parent_tool_call_id='other' WHERE run_id='b'")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(
        Store::started_subagent_tx(&mut tx, &parent, "task")
            .await
            .unwrap(),
        Some(ConversationId::new("a"))
    );
    sqlx::query(
        "INSERT INTO tool_round_calls(round_id,call_index,call_id,model_call_id,name,arguments_json,status)
         VALUES ('second',0,'task','another','Task','{}','pending')",
    )
    .execute(&mut *tx).await.unwrap();
    assert_eq!(
        Store::started_subagent_tx(&mut tx, &parent, "task")
            .await
            .unwrap(),
        None
    );
}
