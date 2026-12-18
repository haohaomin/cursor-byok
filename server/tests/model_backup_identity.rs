use std::{borrow::Cow, str::FromStr};

use cursor_server::{model::ModelChannelSelection, store::Store};
use sqlx::{migrate::Migrator, sqlite::SqliteConnectOptions, SqlitePool};
use tempfile::TempDir;

const LEGACY_HASH: &str = "baba1234";

async fn upgraded() -> (TempDir, String, Store) {
    let dir = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", dir.path().join("old.sqlite").display());
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::from_str(&url)
            .unwrap()
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: Cow::Owned(all.iter().take(3).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO provider_endpoints(provider_id, name, provider_type, base_url, api_key, custom_headers_json, extra_params_json, created_at_ms, updated_at_ms) VALUES (1, 'Old provider', 'openai', 'https://legacy-fixture.invalid', 'synthetic-only', ?, ?, 1, 2)")
        .bind(r#"{"X-Fixture":"synthetic"}"#)
        .bind(r#"{"temperature":0.4}"#)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO provider_models(model_hash, provider_id, model_id, display_name, endpoint_type, sort_order, context_window_tokens, max_output_tokens, reasoning_enabled, reasoning_effort, created_at_ms, updated_at_ms) VALUES (?, 1, 'fixture-model', 'Legacy fixture model', 'openai-responses', 7, 65536, 2183, 1, 'high', 3, 4)")
        .bind(LEGACY_HASH)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO llm_calls(call_id, run_id, conversation_id, provider_call_index, model_hash, provider_type, provider_url, request_type, request_url, model_id, display_name, status, created_at_ms, input_tokens, message_count, tool_count, detailed) VALUES ('old-fixture-call', 'synthetic-run', 'synthetic-conversation', 0, ?, 'openai_responses', 'https://legacy-fixture.invalid', 'responses', 'https://legacy-fixture.invalid/v1/responses', 'fixture-model', 'Legacy recorded label', 'completed', 5, 364, 0, 0, 0)")
        .bind(LEGACY_HASH)
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    (dir, url, store)
}

#[tokio::test]
async fn importing_unchanged_backup_skips_the_upgraded_standalone_without_rekeying_it() {
    let (_dir, url, store) = upgraded().await;
    let old = store.model(LEGACY_HASH).await.unwrap().unwrap();
    let mut modern = old.to_input();
    modern.display_name = "Another current model".into();
    modern.model_id = "current-fixture-model".into();
    let modern = store.create_model(&modern).await.unwrap();
    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    let backup = store.export_model_backup().await.unwrap();
    assert_eq!(backup.models.len(), 2);
    assert_eq!(store.import_model_backup(&backup).await.unwrap(), 0);
    drop(store);

    let store = Store::connect(&url).await.unwrap();
    let preserved = store.model(LEGACY_HASH).await.unwrap().unwrap();
    assert_eq!(preserved.to_input(), old.to_input());
    assert_eq!(preserved.created_at_ms, old.created_at_ms);
    assert_eq!(preserved.updated_at_ms, old.updated_at_ms);
    let historical: (String, i64, String) = sqlx::query_as(
        "SELECT model_hash, input_tokens, display_name FROM llm_calls WHERE call_id = 'old-fixture-call'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(
        historical,
        (LEGACY_HASH.into(), 364, "Legacy recorded label".into())
    );
    let hashes: Vec<_> = store
        .models()
        .await
        .unwrap()
        .into_iter()
        .map(|m| m.model_hash)
        .collect();
    assert!(hashes.contains(&modern.model_hash));
    assert_eq!(hashes.len(), 2);
    assert_eq!(
        store.model_channels().await.unwrap().selection,
        ModelChannelSelection::None
    );
    assert_eq!(store.import_model_backup(&backup).await.unwrap(), 0);

    let fresh_dir = tempfile::tempdir().unwrap();
    let fresh = Store::connect(&format!(
        "sqlite://{}",
        fresh_dir.path().join("new.sqlite").display()
    ))
    .await
    .unwrap();
    assert_eq!(fresh.import_model_backup(&backup).await.unwrap(), 2);
    assert!(fresh.model(LEGACY_HASH).await.unwrap().is_none());
    assert_eq!(fresh.models().await.unwrap().len(), 2);
    assert_eq!(fresh.import_model_backup(&backup).await.unwrap(), 0);
    assert_eq!(
        fresh.model_channels().await.unwrap().selection,
        ModelChannelSelection::None
    );
}

#[tokio::test]
async fn same_identity_with_different_settings_is_not_merged_and_current_conflict_still_rolls_back()
{
    let (_dir, _url, store) = upgraded().await;
    let unchanged = store.export_model_backup().await.unwrap();
    let mut changed = unchanged.clone();
    // The current key doesn't include reasoning effort.
    changed.models[0].reasoning_effort = Some("medium".into());
    assert_eq!(store.import_model_backup(&changed).await.unwrap(), 1);
    let models = store.models().await.unwrap();
    let old = models.iter().find(|m| m.model_hash == LEGACY_HASH).unwrap();
    let new = models.iter().find(|m| m.model_hash != LEGACY_HASH).unwrap();
    assert_eq!(old.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(new.reasoning_effort.as_deref(), Some("medium"));

    let mut conflicting = unchanged;
    let mut new_first = old.to_input();
    new_first.model_id = "must-not-be-partially-imported".into();
    conflicting.models.insert(0, new_first);
    conflicting.selection = ModelChannelSelection::None;
    assert!(store.import_model_backup(&conflicting).await.is_err());
    assert_eq!(store.models().await.unwrap().len(), 2);
    assert_eq!(
        store.model_channels().await.unwrap().selection,
        ModelChannelSelection::All
    );
}
