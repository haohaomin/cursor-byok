//! Compaction replaces model history while preserving committed tools and input receipts.
use super::*;
use crate::model::{Origin, Role, ToolRoundId};
use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};

#[tokio::test]
async fn prefix_matching_checks_committed_batches_instead_of_every_notification() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering::Relaxed},
        Arc,
    };

    let reads = Arc::new(AtomicUsize::new(0));
    let count = reads.clone();
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .before_acquire(move |_, _| {
            count.fetch_add(1, Relaxed);
            Box::pin(async { Ok(true) })
        })
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    let store = Store {
        pool,
        writes: Default::default(),
    };
    let conversation = ConversationId::new("notifications");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    let batch: Vec<_> = (0..40)
        .map(|i| {
            CanonicalMessage::text(
                format!("n{i}"),
                Role::User,
                Origin::Runtime,
                format!("task {i}"),
            )
        })
        .collect();
    let child = store
        .import_checkpoint(&conversation, &batch)
        .await
        .unwrap();
    // A shorter sibling shares the first message but not the complete batch.
    let other = [
        batch[0].clone(),
        CanonicalMessage::text("other", Role::User, Origin::Runtime, "another task"),
    ];
    let sibling = store
        .import_checkpoint(&conversation, &other)
        .await
        .unwrap();
    for (base, messages, expected) in [
        (child, &batch[..], (child, 0)),
        (root, &batch[..39], (root, 0)),
        (root, &batch[..], (child, 40)),
        (root, &other[..], (sibling, 2)),
    ] {
        reads.store(0, Relaxed);
        let found = store
            .match_checkpoint_prefix(&conversation, base, messages)
            .await
            .unwrap();
        assert_eq!(found, expected);
        let n = reads.load(Relaxed);
        assert!(n <= 3, "one checkpoint batch took {n} pool checkouts");
    }
    // The same IDs with different content must not advance the branch.
    let mut changed = batch.clone();
    changed[39] = CanonicalMessage::text("n39", Role::User, Origin::Runtime, "changed");
    assert_eq!(
        store
            .match_checkpoint_prefix(&conversation, root, &changed)
            .await
            .unwrap(),
        (root, 0)
    );
    sqlx::query(
        "UPDATE conversation_checkpoints SET state_digest = zeroblob(32) WHERE checkpoint_id = ?",
    )
    .bind(sibling.0)
    .execute(store.pool())
    .await
    .unwrap();
    assert_eq!(
        store
            .match_checkpoint_prefix(&conversation, root, &other)
            .await
            .unwrap(),
        (root, 0)
    );
    // If two complete batches match, follow the earliest commit boundary.
    let first = store
        .import_checkpoint(&conversation, &batch[..1])
        .await
        .unwrap();
    assert_eq!(
        store
            .match_checkpoint_prefix(&conversation, root, &batch)
            .await
            .unwrap(),
        (first, 1)
    );
}

#[tokio::test]
async fn compaction_links_survive_upgrade_and_follow_only_the_selected_branch() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: std::borrow::Cow::Owned(
            all.iter().filter(|m| m.version <= 25).cloned().collect(),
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
    let conversation = ConversationId::new("c");
    let run = RunId::new("run");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    let previous = CanonicalMessage::text("old", Role::User, Origin::User, "before");
    let old = store
        .import_checkpoint(&conversation, std::slice::from_ref(&previous))
        .await
        .unwrap();
    sqlx::query("INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
        VALUES ('run','c',?,?,'root','running',1,2)")
        .bind(root.0).bind(old.0).execute(store.pool()).await.unwrap();
    sqlx::query("UPDATE conversations SET active_run_id='run', current_checkpoint_id=? WHERE conversation_id='c'")
        .bind(old.0).execute(store.pool()).await.unwrap();
    sqlx::query("INSERT INTO tool_rounds(round_id,run_id,base_checkpoint_id,assistant_json,status,created_at_ms,updated_at_ms)
        VALUES ('batch','run',?,'{}','settled',15,16)")
        .bind(root.0).execute(store.pool()).await.unwrap();
    sqlx::query("INSERT INTO tool_round_calls(round_id,call_index,call_id,model_call_id,name,arguments_json,status,committed_checkpoint_id)
        VALUES ('batch',0,'write','m','Write','{}','completed',?)")
        .bind(old.0).execute(store.pool()).await.unwrap();
    all.run(store.pool()).await.unwrap();
    assert_eq!(
        store.load_current_messages(&conversation).await.unwrap(),
        [previous]
    );
    let count: i64 = sqlx::query_scalar(
        "SELECT count(compacted_from_checkpoint_id) FROM conversation_checkpoints",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(count, 0);
    let mut source = old;
    let mut unpublished = Vec::new();
    for id in ["first", "second"] {
        let digest = CanonicalMessage::text(id, Role::User, Origin::Runtime, id);
        let before = source;
        source = store
            .replace_checkpoint(&conversation, &run, source, std::slice::from_ref(&digest))
            .await
            .unwrap();
        unpublished.push((source, before));
        assert_eq!(
            store.unpublished_compactions(source).await.unwrap(),
            unpublished
        );
        assert_eq!(
            store.load_current_messages(&conversation).await.unwrap(),
            [digest]
        );
        assert_eq!(
            store
                .committed_tool_calls(&conversation, 15, None)
                .await
                .unwrap(),
            [(ToolRoundId::new("batch"), "write".into(), old)]
        );
    }
    // The link must never introduce cycles or point at a missing checkpoint.
    for target in [source.0, -1] {
        assert!(sqlx::query("UPDATE conversation_checkpoints SET compacted_from_checkpoint_id=? WHERE checkpoint_id=?")
            .bind(target).bind(source.0).execute(store.pool()).await.is_err());
    }
    sqlx::query("UPDATE conversations SET current_checkpoint_id=? WHERE conversation_id='c'")
        .bind(root.0)
        .execute(store.pool())
        .await
        .unwrap();
    let sibling = CanonicalMessage::text("sibling", Role::User, Origin::Runtime, "another branch");
    store
        .replace_checkpoint(&conversation, &run, root, &[sibling])
        .await
        .unwrap();
    assert!(store
        .committed_tool_calls(&conversation, 15, None)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn failed_compaction_rolls_back_the_link_and_new_messages() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation = ConversationId::new("c");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    sqlx::query("UPDATE conversations SET active_run_id='active' WHERE conversation_id='c'")
        .execute(store.pool())
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_summary BEFORE UPDATE OF current_checkpoint_id ON conversations
        BEGIN SELECT RAISE(ABORT, 'head rejected'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let message = CanonicalMessage::text("digest", Role::User, Origin::Runtime, "summary");
    let error = store
        .replace_checkpoint(&conversation, &RunId::new("active"), root, &[message])
        .await
        .unwrap_err();
    assert!(error.to_string().contains("head rejected"), "{error}");
    assert_eq!(
        store
            .conversation(&conversation)
            .await
            .unwrap()
            .unwrap()
            .current_checkpoint_id,
        root
    );
    assert!(store
        .message(&conversation, "digest")
        .await
        .unwrap()
        .is_none());
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM conversation_checkpoints")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(rows, 1);
}

#[tokio::test]
async fn matching_snapshot_uses_only_explicit_states_on_the_active_branch() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation = ConversationId::new("snapshots");
    let root = store.ensure_conversation(&conversation).await.unwrap();
    let mut children = Vec::new();
    for name in ["left", "side"] {
        let message = CanonicalMessage::text(name, Role::User, Origin::User, name);
        let child = store
            .import_checkpoint(&conversation, &[message])
            .await
            .unwrap();
        store
            .save_cursor_checkpoint(child, name.as_bytes())
            .await
            .unwrap();
        children.push(child);
    }
    let selected = children[0];
    sqlx::query("UPDATE conversations SET current_checkpoint_id=?,active_run_id='run' WHERE conversation_id='snapshots'")
        .bind(selected.0).execute(store.pool()).await.unwrap();
    let run = RunId::new("run");
    let summary = CanonicalMessage::text("digest", Role::User, Origin::Runtime, "summary");
    let compacted = store
        .replace_checkpoint(&conversation, &run, selected, &[summary])
        .await
        .unwrap();
    assert_eq!(
        store.checkpoint_parent(compacted).await.unwrap(),
        Some(root)
    );
    store
        .save_cursor_checkpoint(compacted, b"next")
        .await
        .unwrap();
    store
        .insert_missing_cursor_checkpoint(compacted, b"late")
        .await
        .unwrap();
    assert_eq!(
        store.cursor_checkpoint(compacted).await.unwrap().as_deref(),
        Some(b"next".as_slice())
    );
    let hook = CanonicalMessage::text("hook", Role::User, Origin::Prompt, "new session");
    let inherited = store
        .append_checkpoint(&conversation, &run, compacted, &[hook])
        .await
        .unwrap();
    assert_ne!(inherited, compacted);
    assert!(store
        .unpublished_compactions(inherited)
        .await
        .unwrap()
        .is_empty());
    for (wire, expected) in [
        ("side", None),
        ("next", Some(compacted)),
        ("left", Some(selected)),
    ] {
        let found = store
            .matching_cursor_checkpoint(&conversation, wire.len(), |state| {
                Ok(state == wire.as_bytes())
            })
            .await
            .unwrap();
        assert_eq!(found, expected);
    }
}

#[tokio::test]
async fn archived_runtime_events_follow_only_compacted_sources_of_the_selected_branch() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let conversation = ConversationId::new("events");
    store.ensure_conversation(&conversation).await.unwrap();
    let run = RunId::new("run");
    let user = |id: &str| {
        let mut m = CanonicalMessage::text(id, Role::User, Origin::Runtime, "same");
        m.runtime_event_id = Some(format!("user-message:{id}"));
        m
    };
    let other = store
        .import_checkpoint(&conversation, &[user("side")])
        .await
        .unwrap();
    let start = store
        .import_checkpoint(&conversation, &[user("first")])
        .await
        .unwrap();
    sqlx::query("UPDATE conversations SET current_checkpoint_id=?,active_run_id='run' WHERE conversation_id='events'")
        .bind(start.0).execute(store.pool()).await.unwrap();
    let first = store
        .replace_checkpoint(
            &conversation,
            &run,
            start,
            &[CanonicalMessage::summary("one", "short")],
        )
        .await
        .unwrap();
    let next = store
        .append_checkpoint(&conversation, &run, first, &[user("second")])
        .await
        .unwrap();
    let second = store
        .replace_checkpoint(
            &conversation,
            &run,
            next,
            &[CanonicalMessage::summary("two", "new")],
        )
        .await
        .unwrap();
    let current = store
        .append_checkpoint(&conversation, &run, second, &[user("current")])
        .await
        .unwrap();
    assert!(store
        .archived_runtime_events(other)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .archived_runtime_events(start)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        store.archived_runtime_events(next).await.unwrap(),
        [("first".into(), "user-message:first".into())]
    );
    let mut ids = store.archived_runtime_events(current).await.unwrap();
    ids.sort();
    assert_eq!(
        ids,
        [
            ("first".into(), "user-message:first".into()),
            ("runtime:summary:one".into(), "summary:one".into()),
            ("second".into(), "user-message:second".into())
        ]
    );
}
