//! Model-group persistence and stale-Run ownership, using real SQLite.
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    alias::{AliasInput, AliasSettings, AliasSource, AliasTargetInput, ReturnMode},
    model::{
        ConversationId, ModelConfigInput, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId,
        RunKind,
    },
    store::Store,
};
use serde_json::json;

fn plugin(id: &str) -> AliasTargetInput {
    AliasTargetInput {
        id: None,
        source: AliasSource::Plugin {
            model_id: format!("plugin:test/provider/{id}"),
        },
        enabled: true,
    }
}

fn input(name: &str) -> AliasInput {
    AliasInput {
        display_name: name.into(),
        description: "model group".into(),
        enabled: true,
        sticky: true,
        return_mode: ReturnMode::NewSessions,
        targets: vec![plugin("primary"), plugin("backup")],
    }
}

fn api_input() -> ModelConfigInput {
    serde_json::from_value(json!({
        "display_name": "API model", "type": "openai", "base_url": "http://127.0.0.1:9",
        "api_key": "isolated-test-key", "tooltip_data": "test", "model_id": "model",
        "openai_endpoint": "/v1/chat/completions"
    }))
    .unwrap()
}

async fn claim(store: &Store, conversation: &str, run: &str) {
    let conversation_id = ConversationId::new(conversation);
    let base_checkpoint_id = store.ensure_conversation(&conversation_id).await.unwrap();
    store
        .claim_run(&PreparedRun {
            run_id: RunId::new(run),
            cursor_request_id: None,
            conversation_id,
            kind: RunKind::Root,
            model: ModelSpec::new("test"),
            prompt: PromptSpec {
                instructions: String::new(),
                tools: vec![],
            },
            initial_messages: vec![],
            action: RunAction::Start,
            base_checkpoint_id,
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn rename_reorder_disable_and_restart_preserve_group_and_target_identity() {
    let (directory, store) = fixtures::temp_store().await;
    let first = store.create_alias(&input("  工作模型  ")).await.unwrap();
    let second = store.create_alias(&input("Second")).await.unwrap();
    assert!(first.id.starts_with("alias:"));
    assert_eq!(first.config.display_name, "工作模型");
    let ids = first
        .config
        .targets
        .iter()
        .map(|t| t.id.clone().unwrap())
        .collect::<Vec<_>>();
    let mut renamed = first.config.clone();
    renamed.display_name = "Renamed".into();
    renamed.targets.reverse();
    renamed.targets[0].enabled = false;
    renamed.enabled = false;
    renamed.return_mode = ReturnMode::Immediate;
    let updated = store.update_alias(&first.id, &renamed).await.unwrap();
    assert_eq!(updated.id, first.id);
    assert_eq!(updated.config.targets[1].id.as_ref(), Some(&ids[0]));
    assert_eq!(updated.created_at_ms, first.created_at_ms);
    store
        .reorder_aliases(&[second.id.clone(), first.id.clone()])
        .await
        .unwrap();
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let aliases = reopened.aliases().await.unwrap();
    assert_eq!(
        aliases.iter().map(|a| &a.id).collect::<Vec<_>>(),
        vec![&second.id, &first.id]
    );
    assert_eq!(aliases[1].config, renamed);
    reopened.delete_alias(&first.id).await.unwrap();
    assert!(reopened.alias(&first.id).await.unwrap().is_none());
    assert_eq!(reopened.aliases().await.unwrap().len(), 1);
}

#[tokio::test]
async fn key_rotation_cascades_and_source_deletion_retains_missing_member() {
    let (_dir, store) = fixtures::temp_store().await;
    let mut api = api_input();
    let source = store.create_model(&api).await.unwrap();
    let mut config = input("With API");
    config.targets.insert(
        0,
        AliasTargetInput {
            id: None,
            source: AliasSource::Api {
                model_hash: Some(source.model_hash.clone()),
            },
            enabled: true,
        },
    );
    let alias = store.create_alias(&config).await.unwrap();
    let target_id = alias.config.targets[0].id.clone();
    api.api_key = "rotated-isolated-key".into();
    let rotated = store.update_model(&source.model_hash, &api).await.unwrap();
    assert_ne!(rotated.model_hash, source.model_hash);
    let current = store.alias(&alias.id).await.unwrap().unwrap();
    assert_eq!(
        current.config.targets[0].source,
        AliasSource::Api {
            model_hash: Some(rotated.model_hash.clone())
        }
    );
    assert_eq!(current.config.targets[0].id, target_id);
    store.delete_model(&rotated.model_hash).await.unwrap();
    let current = store.alias(&alias.id).await.unwrap().unwrap();
    assert_eq!(
        current.config.targets[0].source,
        AliasSource::Api { model_hash: None }
    );
    assert_eq!(current.config.targets.len(), 3);
    assert!(current.config.enabled);
    // Editing the remaining group must allow the existing missing member.
    store
        .update_alias(&alias.id, &current.config)
        .await
        .unwrap();
}

#[tokio::test]
async fn invalid_members_and_failed_reorders_leave_existing_configuration_intact() {
    let (_dir, store) = fixtures::temp_store().await;
    let alias = store.create_alias(&input("Original")).await.unwrap();
    let mut edited = alias.config.clone();
    edited.display_name = "Should roll back".into();
    edited.targets.reverse();
    edited.targets.push(plugin("inserted-before-failure"));
    edited.targets.push(AliasTargetInput {
        id: None,
        source: AliasSource::Api {
            model_hash: Some("0000000000000000".into()),
        },
        enabled: true,
    });
    assert!(store.update_alias(&alias.id, &edited).await.is_err());
    assert_eq!(
        store.alias(&alias.id).await.unwrap().unwrap().config,
        alias.config
    );
    let second = store.create_alias(&input("Second")).await.unwrap();
    for order in [
        vec![second.id.clone()],
        vec![alias.id.clone(), alias.id.clone()],
        vec![second.id.clone(), "missing".into()],
    ] {
        assert!(store.reorder_aliases(&order).await.is_err());
        assert_eq!(store.aliases().await.unwrap()[0].id, alias.id);
    }
    let mut duplicated = alias.config.clone();
    duplicated.targets.push(duplicated.targets[0].clone());
    assert!(store.update_alias(&alias.id, &duplicated).await.is_err());
    let mut stolen = alias.config.clone();
    stolen.targets[0].id = second.config.targets[0].id.clone();
    assert!(store.update_alias(&alias.id, &stolen).await.is_err());
    let mut retargeted = alias.config.clone();
    retargeted.targets[0].source = plugin("new-source").source;
    assert!(store.update_alias(&alias.id, &retargeted).await.is_err());
    let mut missing = input("Invalid");
    missing.targets[0].source = AliasSource::Api { model_hash: None };
    assert!(store.create_alias(&missing).await.is_err());
    assert_eq!(store.aliases().await.unwrap().len(), 2);
}

#[tokio::test]
async fn sqlite_rejects_invalid_member_shapes_and_inconsistent_preference_membership() {
    let (_dir, store) = fixtures::temp_store().await;
    let first = store.create_alias(&input("First")).await.unwrap();
    let second = store.create_alias(&input("Second")).await.unwrap();
    for (source_type, hash, plugin_id, enabled, position) in [
        ("plugin", None, None, 1, 2),
        ("plugin", None, Some(""), 1, 2),
        ("api", None, Some("plugin:x/y/z"), 1, 2),
        ("alias", None, Some("alias:nested"), 1, 2),
        ("api", Some("missing"), None, 1, 2),
        ("plugin", None, Some("plugin:x/y/z"), 2, 2),
        ("plugin", None, Some("plugin:x/y/z"), 1, -1),
        ("plugin", None, Some("plugin:x/y/z"), 1, 0),
        ("plugin", None, Some("plugin:test/provider/primary"), 1, 2),
    ] {
        let result = sqlx::query("INSERT INTO model_alias_targets(target_id, alias_id, sort_order, enabled, source_type, model_hash, plugin_model_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(uuid::Uuid::new_v4().to_string()).bind(&first.id).bind(position).bind(enabled)
            .bind(source_type).bind(hash).bind(plugin_id).execute(store.pool()).await;
        assert!(result.is_err(), "invalid member must be rejected: {source_type}/{hash:?}/{plugin_id:?}/{enabled}/{position}");
    }
    claim(&store, "chat", "run").await;
    let invalid = sqlx::query("INSERT INTO model_alias_preferences(conversation_id, alias_id, target_id, updated_at_ms) VALUES ('chat', ?, ?, 1)")
        .bind(&first.id).bind(second.config.targets[0].id.as_deref().unwrap()).execute(store.pool()).await;
    assert!(
        invalid.is_err(),
        "a target cannot be borrowed from another group"
    );
    let primary = first.config.targets[0].id.as_deref().unwrap();
    assert!(store
        .record_alias_preference("chat", "run", &first.id, primary)
        .await
        .unwrap());
    store.delete_alias(&first.id).await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM model_alias_preferences")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(store.aliases().await.unwrap().len(), 1);
}

#[tokio::test]
async fn stale_run_cannot_replace_preference_and_removed_target_clears_it() {
    let (_dir, store) = fixtures::temp_store().await;
    let alias = store.create_alias(&input("Owned")).await.unwrap();
    let primary = alias.config.targets[0].id.as_deref().unwrap();
    let backup = alias.config.targets[1].id.as_deref().unwrap();
    claim(&store, "chat", "old").await;
    assert!(store
        .record_alias_preference("chat", "old", &alias.id, primary)
        .await
        .unwrap());
    claim(&store, "chat", "new").await;
    assert!(store
        .record_alias_preference("chat", "new", &alias.id, backup)
        .await
        .unwrap());
    assert!(!store
        .record_alias_preference("chat", "old", &alias.id, primary)
        .await
        .unwrap());
    assert!(!store
        .record_alias_preference("not-a-chat", "test", &alias.id, primary)
        .await
        .unwrap());
    assert_eq!(
        store
            .alias_preference("chat", &alias.id)
            .await
            .unwrap()
            .as_deref(),
        Some(backup)
    );
    let mut reordered = alias.config.clone();
    reordered.targets.reverse();
    store.update_alias(&alias.id, &reordered).await.unwrap();
    assert_eq!(
        store
            .alias_preference("chat", &alias.id)
            .await
            .unwrap()
            .as_deref(),
        Some(backup)
    );
    reordered.targets.remove(0);
    store.update_alias(&alias.id, &reordered).await.unwrap();
    assert!(store
        .alias_preference("chat", &alias.id)
        .await
        .unwrap()
        .is_none());
    assert!(!store
        .record_alias_preference("chat", "new", &alias.id, backup)
        .await
        .unwrap());
}

#[tokio::test]
async fn only_enabled_members_of_enabled_group_accept_preferences() {
    let (_dir, store) = fixtures::temp_store().await;
    let alias = store.create_alias(&input("Owned")).await.unwrap();
    let other = store.create_alias(&input("Other")).await.unwrap();
    claim(&store, "chat", "run").await;
    let primary = alias.config.targets[0].id.as_deref().unwrap();
    assert!(!store
        .record_alias_preference("chat", "run", &other.id, primary)
        .await
        .unwrap());
    let mut disabled = alias.config.clone();
    disabled.targets[0].enabled = false;
    store.update_alias(&alias.id, &disabled).await.unwrap();
    assert!(!store
        .record_alias_preference("chat", "run", &alias.id, primary)
        .await
        .unwrap());
    disabled.targets[0].enabled = true;
    disabled.enabled = false;
    store.update_alias(&alias.id, &disabled).await.unwrap();
    assert!(!store
        .record_alias_preference("chat", "run", &alias.id, primary)
        .await
        .unwrap());
}

#[tokio::test]
async fn upgrading_previous_schema_preserves_rows_and_settings_validate_before_write() {
    use sqlx::{migrate::Migrator, sqlite::SqlitePoolOptions};
    use std::borrow::Cow;
    static ALL: Migrator = sqlx::migrate!("./migrations");
    let directory = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        directory.path().join("old.db").display()
    );
    let pool = SqlitePoolOptions::new().connect(&url).await.unwrap();
    Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 14).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO conversations(conversation_id, updated_at_ms) VALUES ('existing', 123)",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    let timestamp: i64 = sqlx::query_scalar(
        "SELECT updated_at_ms FROM conversations WHERE conversation_id = 'existing'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(timestamp, 123);
    assert!(store.aliases().await.unwrap().is_empty());
    let settings = AliasSettings::default();
    assert_eq!(store.alias_settings().await.unwrap(), settings);
    let updated = AliasSettings {
        first_token_timeout_seconds: 15,
        ..settings.clone()
    };
    store.set_alias_settings(&updated).await.unwrap();
    let invalid = AliasSettings {
        rate_limit_seconds: 0,
        ..updated.clone()
    };
    assert!(store.set_alias_settings(&invalid).await.is_err());
    assert_eq!(store.alias_settings().await.unwrap(), updated);
    store.create_alias(&input("After upgrade")).await.unwrap();
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(store.pool())
        .await
        .unwrap()
        .is_empty());
}
