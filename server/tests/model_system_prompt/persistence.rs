use cursor_server::{
    model::{ModelConfigInput, SystemPromptConfig, SystemPromptPosition},
    store::Store,
};
use serde_json::json;

fn input() -> ModelConfigInput {
    serde_json::from_value(json!({
        "display_name":"prompt test", "type":"openai", "base_url":"https://example.invalid/v1",
        "api_key":"isolated", "tooltip_data":"test", "model_id":"test-model",
        "system_prompt_enabled":true, "system_prompt":"  中文 instruction\n", "system_prompt_position":"before"
    })).unwrap()
}

#[tokio::test]
async fn create_update_backup_and_reopen_preserve_configuration_and_model_identity() {
    let (directory, store) = super::fixtures::temp_store().await;
    let created = store.create_model(&input()).await.unwrap();
    assert_eq!(created.system_prompt.text, "中文 instruction");
    let mut backup: ModelConfigInput =
        serde_json::from_value(serde_json::to_value(&created).unwrap()).unwrap();
    assert_eq!(backup.system_prompt, created.system_prompt);
    backup.system_prompt.enabled = false;
    backup.system_prompt.position = SystemPromptPosition::After;
    let updated = store
        .update_model(&created.model_hash, &backup)
        .await
        .unwrap();
    assert_eq!(updated.model_hash, created.model_hash);
    assert_eq!(updated.created_at_ms, created.created_at_ms);
    assert_eq!(updated.system_prompt, backup.system_prompt);
    let (_other_directory, other) = super::fixtures::temp_store().await;
    assert_eq!(
        other.create_model(&backup).await.unwrap().system_prompt,
        backup.system_prompt
    );
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        reopened
            .model(&created.model_hash)
            .await
            .unwrap()
            .unwrap()
            .system_prompt,
        backup.system_prompt
    );
}

#[tokio::test]
async fn invalid_prompts_fail_before_batch_write_and_sql_constraints_reject_invalid_rows() {
    let (_directory, store) = super::fixtures::temp_store().await;
    let mut invalid = input();
    invalid.display_name = "invalid".into();
    invalid.system_prompt.text = "中".repeat(10923);
    assert!(store
        .create_models(&[input(), invalid.clone()])
        .await
        .is_err());
    assert!(store.models().await.unwrap().is_empty());
    let saved = store.create_model(&input()).await.unwrap();
    assert!(store
        .update_model(&saved.model_hash, &invalid)
        .await
        .is_err());
    assert_eq!(
        store
            .model(&saved.model_hash)
            .await
            .unwrap()
            .unwrap()
            .system_prompt,
        saved.system_prompt
    );
    for (column, value) in [
        ("system_prompt_enabled", "2"),
        ("system_prompt_position", "'replace'"),
        ("system_prompt", "hex(zeroblob(16385))"),
    ] {
        assert!(
            sqlx::query(&format!("UPDATE model_configs SET {column} = {value}"))
                .execute(store.pool())
                .await
                .is_err()
        );
    }
    let mut json = serde_json::to_value(input()).unwrap();
    json["system_prompt_position"] = json!("replace");
    assert!(serde_json::from_value::<ModelConfigInput>(json).is_err());
}

#[tokio::test]
async fn previous_schema_upgrade_preserves_existing_model_and_defaults_to_disabled() {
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
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 15).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO model_configs(model_hash, display_name, model_type, base_url, api_key, tooltip_data, model_id, created_at_ms, updated_at_ms) VALUES ('existing', 'Existing model', 'openai', 'https://example.invalid', 'isolated', 'test', 'original', 123, 456)").execute(&pool).await.unwrap();
    pool.close().await;
    let store = Store::connect(&url).await.unwrap();
    let model = store.model("existing").await.unwrap().unwrap();
    assert_eq!(model.system_prompt, SystemPromptConfig::default());
    assert_eq!((model.created_at_ms, model.updated_at_ms), (123, 456));
    assert_eq!(model.model_id, "original");
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(store.pool())
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn disabled_configuration_is_a_snapshot_and_cannot_be_reenabled_mid_run() {
    let (_directory, store) = super::fixtures::temp_store().await;
    let mut input = input();
    input.system_prompt.enabled = false;
    let configured = store.create_model(&input).await.unwrap();
    let mut current = cursor_server::model::ModelSpec::new(&configured.model_hash);
    configured.configure(&mut current);
    input.system_prompt.enabled = true;
    let changed = store
        .update_model(&configured.model_hash, &input)
        .await
        .unwrap();
    changed.configure(&mut current);
    assert_eq!(current.instructions("builtin"), "builtin");
    let mut next = cursor_server::model::ModelSpec::new(&configured.model_hash);
    changed.configure(&mut next);
    assert_eq!(next.instructions("builtin"), "中文 instruction\n\nbuiltin");
    let mut title = cursor_server::model::ModelSpec::new(&configured.model_hash);
    title.inherit_model_options = false;
    changed.configure(&mut title);
    assert_eq!(
        title.instructions("dedicated title instructions"),
        "dedicated title instructions"
    );
}
