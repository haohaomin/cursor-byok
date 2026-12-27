//! Channel persistence, atomic model edits and explicit publication selection.
#[path = "support/fixtures.rs"]
mod fixtures;
use cursor_server::{
    alias::{AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    model::{ModelChannelInput, ModelChannelSelection, ModelType},
    store::{CommitSettings, Store},
};
use serde_json::json;

fn input(name: &str, key: &str) -> ModelChannelInput {
    serde_json::from_value(json!({"name":name,"type":"openai","base_url":"https://example.test:8443/coding","api_key":key,"openai_endpoint":"/v1/responses","custom_headers_enabled":true,"custom_headers":{"x-tenant":"synthetic"}})).unwrap()
}

#[tokio::test]
async fn channel_selection_empty_delete_order_and_restart_are_explicit() {
    let (directory, store) = fixtures::temp_store().await;
    let standalone = store
        .create_model(&input("standalone", "standalone-key").model_input("unassigned"))
        .await
        .unwrap();
    let first = store
        .create_model_channel(&input("First", "first-key"))
        .await
        .unwrap();
    let empty = store
        .create_model_channel(&input("Empty", "empty-key"))
        .await
        .unwrap();
    let member = store
        .create_channel_models(&first.id, &[first.config.model_input("member")])
        .await
        .unwrap()
        .remove(0);
    assert_eq!(store.cursor_models().await.unwrap().len(), 2);
    store
        .select_model_channel(&ModelChannelSelection::Channel {
            channel_id: first.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(
        store.cursor_models().await.unwrap()[0].model_hash,
        member.model_hash
    );
    assert!(store
        .select_model_channel(&ModelChannelSelection::Channel {
            channel_id: "missing".into()
        })
        .await
        .is_err());
    assert_eq!(
        store.cursor_models().await.unwrap()[0].model_hash,
        member.model_hash
    );
    store
        .select_model_channel(&ModelChannelSelection::Channel {
            channel_id: empty.id.clone(),
        })
        .await
        .unwrap();
    assert!(store.cursor_models().await.unwrap().is_empty());
    store
        .reorder_model_channels(&[empty.id.clone(), first.id.clone()])
        .await
        .unwrap();
    assert!(store
        .reorder_model_channels(&[empty.id.clone(), empty.id.clone()])
        .await
        .is_err());
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let catalog = reopened.model_channels().await.unwrap();
    assert_eq!(catalog.channels[0].id, empty.id);
    assert_eq!(
        catalog.selection,
        ModelChannelSelection::Channel {
            channel_id: empty.id.clone()
        }
    );
    assert!(reopened.delete_model_channel(&empty.id, &[]).await.unwrap());
    assert_eq!(
        reopened.model_channels().await.unwrap().selection,
        ModelChannelSelection::None
    );
    assert!(reopened.cursor_models().await.unwrap().is_empty());
    reopened
        .select_model_channel(&ModelChannelSelection::All)
        .await
        .unwrap();
    assert_eq!(reopened.cursor_models().await.unwrap().len(), 2);
    assert!(reopened
        .delete_model_channel(&first.id, &[member.model_hash])
        .await
        .unwrap());
    assert_eq!(
        reopened.models().await.unwrap()[0].model_hash,
        standalone.model_hash
    );
}

#[tokio::test]
async fn channel_rotation_cascades_alias_references_and_member_edits_keep_connection() {
    let (_dir, store) = fixtures::temp_store().await;
    let channel = store
        .create_model_channel(&input("First", "old-key"))
        .await
        .unwrap();
    let original = store
        .create_channel_models(&channel.id, &[channel.config.model_input("a")])
        .await
        .unwrap()
        .remove(0);
    let alias = store
        .create_alias(&AliasInput {
            display_name: "Fallback".into(),
            description: String::new(),
            enabled: true,
            sticky: true,
            return_mode: ReturnMode::NewSessions,
            targets: vec![AliasTargetInput {
                id: None,
                source: AliasSource::Api {
                    model_hash: Some(original.model_hash.clone()),
                },
                enabled: true,
            }],
        })
        .await
        .unwrap();
    store
        .set_commit_settings(CommitSettings {
            model_id: original.model_hash.clone(),
            ..CommitSettings::default()
        })
        .await
        .unwrap();
    let mut config = channel.config.clone();
    config.name = "Renamed".into();
    config.api_key = "rotated-key".into();
    let updated = store
        .update_model_channel(&channel.id, &config)
        .await
        .unwrap();
    assert_eq!(updated.id, channel.id);
    assert_ne!(updated.model_hashes[0], original.model_hash);
    assert_eq!(
        store.commit_settings().await.unwrap().model_id,
        updated.model_hashes[0]
    );
    let current_alias = store.alias(&alias.id).await.unwrap().unwrap();
    assert_eq!(
        current_alias.config.targets[0].source,
        AliasSource::Api {
            model_hash: Some(updated.model_hashes[0].clone())
        }
    );
    assert_eq!(
        current_alias.config.targets[0].id,
        alias.config.targets[0].id
    );
    let mut edit = store
        .model(&updated.model_hashes[0])
        .await
        .unwrap()
        .unwrap()
        .to_input();
    edit.api_key = "cannot-override-channel".into();
    edit.base_url = "https://other.test".into();
    edit.reasoning_effort = Some("high".into());
    let saved = store
        .update_model(&updated.model_hashes[0], &edit)
        .await
        .unwrap();
    assert_eq!(saved.api_key, "rotated-key");
    assert_eq!(saved.base_url, config.base_url);
    assert_eq!(saved.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(saved.group_name.as_deref(), Some("Renamed"));
}

#[tokio::test]
async fn channel_edit_collision_rolls_back_every_member_and_channel_metadata() {
    let (_dir, store) = fixtures::temp_store().await;
    let channel = store
        .create_model_channel(&input("First", "old-key"))
        .await
        .unwrap();
    let members = store
        .create_channel_models(
            &channel.id,
            &[
                channel.config.model_input("a"),
                channel.config.model_input("b"),
            ],
        )
        .await
        .unwrap();
    // The first member can be re-keyed before the second hits the collision.
    let commit = store
        .set_commit_settings(CommitSettings {
            model_id: members[0].model_hash.clone(),
            prompt: "Retain my prompt after the rollback".into(),
            ..CommitSettings::default()
        })
        .await
        .unwrap();
    let mut edited = channel.config.clone();
    edited.api_key = "collision-key".into();
    edited.name = "Must roll back".into();
    store.create_model(&edited.model_input("b")).await.unwrap();
    let before_models = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let before_channels = serde_json::to_value(store.model_channels().await.unwrap()).unwrap();
    assert!(store
        .update_model_channel(&channel.id, &edited)
        .await
        .is_err());
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before_models
    );
    assert_eq!(
        serde_json::to_value(store.model_channels().await.unwrap()).unwrap(),
        before_channels
    );
    assert_eq!(store.commit_settings().await.unwrap(), commit);
}

#[tokio::test]
async fn moving_and_creating_models_are_atomic_and_bulk_effort_is_channel_scoped() {
    let (_dir, store) = fixtures::temp_store().await;
    let first = store
        .create_model_channel(&input("First", "first-key"))
        .await
        .unwrap();
    let second = store
        .create_model_channel(&input("Second", "second-key"))
        .await
        .unwrap();
    let members = store
        .create_channel_models(
            &first.id,
            &[first.config.model_input("a"), first.config.model_input("b")],
        )
        .await
        .unwrap();
    let before = serde_json::to_value(store.models().await.unwrap()).unwrap();
    assert!(store
        .create_channel_models(
            &second.id,
            &[
                second.config.model_input("c"),
                second.config.model_input("c")
            ]
        )
        .await
        .is_err());
    assert!(store
        .move_channel_models(
            Some(&second.id),
            &[members[0].model_hash.clone(), "missing".into()]
        )
        .await
        .is_err());
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    let moved = store
        .move_channel_models(Some(&second.id), &[members[0].model_hash.clone()])
        .await
        .unwrap();
    assert_eq!(
        store.model_channel(&first.id).await.unwrap().model_hashes,
        vec![members[1].model_hash.clone()]
    );
    assert_eq!(
        store.model_channel(&second.id).await.unwrap().model_hashes,
        vec![moved[0].model_hash.clone()]
    );
    store
        .set_channel_reasoning(&first.id, Some("high"))
        .await
        .unwrap();
    assert_eq!(
        store
            .model(&members[1].model_hash)
            .await
            .unwrap()
            .unwrap()
            .reasoning_effort
            .as_deref(),
        Some("high")
    );
    assert!(store
        .model(&moved[0].model_hash)
        .await
        .unwrap()
        .unwrap()
        .reasoning_effort
        .is_none());
    assert!(store
        .set_channel_reasoning(&first.id, Some("invalid"))
        .await
        .is_err());
    let detached = store
        .move_channel_models(None, &[moved[0].model_hash.clone()])
        .await
        .unwrap();
    assert_eq!(detached[0].api_key, "second-key");
    assert!(detached[0].group_name.is_none());
    assert!(store
        .model_channel(&second.id)
        .await
        .unwrap()
        .model_hashes
        .is_empty());
    let mut anthropic = input("Anthropic", "anthropic-key");
    anthropic.model_type = ModelType::Anthropic;
    let third = store.create_model_channel(&anthropic).await.unwrap();
    let model = store
        .create_channel_models(&third.id, &[third.config.model_input("claude")])
        .await
        .unwrap()
        .remove(0);
    store
        .set_channel_reasoning(&third.id, Some("max"))
        .await
        .unwrap();
    assert_eq!(
        store
            .model(&model.model_hash)
            .await
            .unwrap()
            .unwrap()
            .anthropic_thinking_effort
            .as_deref(),
        Some("max")
    );
}

#[tokio::test]
async fn previous_schema_upgrade_preserves_models_and_defaults_to_all() {
    use sqlx::{migrate::Migrator, sqlite::SqliteConnectOptions, SqlitePool};
    use std::{borrow::Cow, str::FromStr};
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("upgrade.db").display());
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::from_str(&url)
            .unwrap()
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let all = sqlx::migrate!("./migrations");
    let previous = Migrator {
        migrations: Cow::Owned(all.iter().filter(|m| m.version <= 16).cloned().collect()),
        ..Migrator::DEFAULT
    };
    previous.run(&pool).await.unwrap();
    sqlx::query("INSERT INTO model_configs(model_hash, display_name, group_name, model_type, base_url, api_key, tooltip_data, model_id, created_at_ms, updated_at_ms) VALUES ('existing-id','Existing','Custom label','openai','https://example.test','synthetic','Test','model',123,456)").execute(&pool).await.unwrap();
    pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    let model = store.cursor_models().await.unwrap().remove(0);
    assert_eq!(model.model_hash, "existing-id");
    assert_eq!(model.group_name.as_deref(), Some("Custom label"));
    assert_eq!((model.created_at_ms, model.updated_at_ms), (123, 456));
    let catalog = store.model_channels().await.unwrap();
    assert!(catalog.channels.is_empty());
    assert_eq!(catalog.selection, ModelChannelSelection::All);
    assert!(sqlx::query(
        "INSERT INTO model_channel_members(model_hash,channel_id) VALUES ('existing-id','missing')"
    )
    .execute(store.pool())
    .await
    .is_err());
}

#[tokio::test]
async fn backup_conflict_after_new_channel_and_model_insert_rolls_back_all_writes() {
    use cursor_server::model::{
        model_hash, normalize_model_input, ModelBackup, ModelChannelBackup,
    };
    let (_dir, store) = fixtures::temp_store().await;
    let existing = store
        .create_model(&input("Existing", "old-key").model_input("old"))
        .await
        .unwrap();
    let before = serde_json::to_value(store.export_model_backup().await.unwrap()).unwrap();
    let config = input("Imported", "new-key").normalized().unwrap();
    let new_model = normalize_model_input(&config.model_input("new")).unwrap();
    let new_hash = model_hash(&new_model).unwrap();
    let mut conflict = existing.to_input();
    conflict.tooltip_data = "same identity but changed settings".into();
    let backup = ModelBackup {
        format: "cursor-byok-models".into(),
        version: 2,
        models: vec![new_model, conflict],
        channels: vec![ModelChannelBackup {
            id: format!("channel_{}", uuid::Uuid::new_v4()),
            config,
            model_hashes: vec![new_hash],
        }],
        selection: ModelChannelSelection::None,
    };
    let error = store.import_model_backup(&backup).await.unwrap_err();
    assert!(error
        .to_string()
        .contains("conflicts with an existing model"));
    assert_eq!(
        serde_json::to_value(store.export_model_backup().await.unwrap()).unwrap(),
        before
    );
}

#[tokio::test]
async fn websocket_channel_round_trips_members_backup_and_protocol_validation() {
    let (_directory, store) = fixtures::temp_store().await;
    let mut config = input("WebSocket", "synthetic-key");
    config.base_url = "wss://provider.example.test/prefix/v1".into();
    let channel = store.create_model_channel(&config).await.unwrap();
    let member = store
        .create_channel_models(&channel.id, &[config.model_input("responses-model")])
        .await
        .unwrap()
        .remove(0);
    assert_eq!(
        member.request_url().unwrap(),
        "wss://provider.example.test/prefix/v1/responses"
    );
    let mut invalid = config.clone();
    invalid.openai_endpoint = "/v1/chat/completions".into();
    assert!(store
        .update_model_channel(&channel.id, &invalid)
        .await
        .is_err());
    assert_eq!(
        store
            .model(&member.model_hash)
            .await
            .unwrap()
            .unwrap()
            .request_url()
            .unwrap(),
        member.request_url().unwrap()
    );
    let backup = store.export_model_backup().await.unwrap();
    let (_destination, restored) = fixtures::temp_store().await;
    restored.import_model_backup(&backup).await.unwrap();
    assert_eq!(
        restored.models().await.unwrap()[0].request_url().unwrap(),
        member.request_url().unwrap()
    );
    assert_eq!(
        restored.model_channels().await.unwrap().channels[0]
            .config
            .base_url,
        config.base_url
    );
}
