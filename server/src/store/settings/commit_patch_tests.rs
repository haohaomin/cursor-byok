use super::{CommitPromptLocale, CommitSettings, CommitSettingsPatch, Store, COMMIT_SETTINGS_KEY};
use crate::model::{ModelConfig, ModelConfigInput};
use serde_json::json;

async fn new_store() -> (tempfile::TempDir, String, Store) {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("commit.db").display());
    let store = Store::connect(&url).await.unwrap();
    (directory, url, store)
}

async fn add_model(store: &Store, name: &str) -> ModelConfig {
    let input: ModelConfigInput = serde_json::from_value(json!({
        "display_name": name,
        "type": "openai",
        "base_url": "https://example.invalid",
        "api_key": "fixture-key",
        "tooltip_data": "Synthetic fixture",
        "model_id": "fixture-model"
    }))
    .unwrap();
    store.create_model(&input).await.unwrap()
}

#[tokio::test]
async fn commit_patch_and_model_rekey_can_both_persist() {
    for rename_first in [true, false] {
        let (_directory, _, store) = new_store().await;
        let model = add_model(&store, "Original").await;
        let mut renamed = model.to_input();
        renamed.display_name = "Edited display label".into();
        store
            .set_commit_settings(CommitSettings {
                model_id: model.model_hash.clone(),
                ..CommitSettings::default()
            })
            .await
            .unwrap();

        let rename = store.update_model(&model.model_hash, &renamed);
        let patch = store.patch_commit_settings(
            CommitSettingsPatch {
                prompt: Some("Fresh custom prompt".into()),
                prompt_locale: Some(CommitPromptLocale::EnUs),
                ..CommitSettingsPatch::default()
            },
            None,
        );
        let result = if rename_first {
            let (renamed, saved) = tokio::join!(rename, patch);
            (renamed.unwrap(), saved.unwrap().unwrap())
        } else {
            let (saved, renamed) = tokio::join!(patch, rename);
            (renamed.unwrap(), saved.unwrap().unwrap())
        };
        let (renamed, saved) = result;
        let stored = store.commit_settings().await.unwrap();
        assert_ne!(renamed.model_hash, model.model_hash);
        assert_eq!(stored.model_id, renamed.model_hash);
        assert_eq!(stored.prompt, "Fresh custom prompt");
        assert_eq!(stored.prompt_locale, CommitPromptLocale::EnUs);
        assert_eq!(
            saved.model_id,
            if rename_first {
                renamed.model_hash
            } else {
                model.model_hash
            }
        );
    }
}

#[tokio::test]
async fn commit_patch_database_write_failure_leaves_the_exact_prior_state_after_reopen() {
    let (_directory, url, store) = new_store().await;
    let model = add_model(&store, "Configured fixture").await;
    let before = store
        .set_commit_settings(CommitSettings {
            model_id: String::new(),
            prompt: "custom before the failed write".into(),
            prompt_locale: CommitPromptLocale::ZhCn,
        })
        .await
        .unwrap();

    sqlx::query(
        "CREATE TRIGGER commit_settings_io_failure
         BEFORE UPDATE ON service_settings WHEN OLD.setting_key = 'commit_settings'
         BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let error = store
        .patch_commit_settings(
            CommitSettingsPatch {
                model_id: Some(model.model_hash),
                prompt: Some("must not persist".into()),
                prompt_locale: Some(CommitPromptLocale::EnUs),
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(error, crate::Error::Database(_)));

    store.pool().close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(reopened.commit_settings().await.unwrap(), before);
}

#[tokio::test]
async fn an_empty_commit_patch_does_not_create_or_touch_the_settings_row() {
    let (_directory, _, store) = new_store().await;
    let saved = store
        .patch_commit_settings(CommitSettingsPatch::default(), None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved, CommitSettings::default());

    let read_row = || {
        sqlx::query_as::<_, (String, i64)>(
            "SELECT value_json, updated_at_ms FROM service_settings WHERE setting_key = ?",
        )
        .bind(COMMIT_SETTINGS_KEY)
        .fetch_optional(store.pool())
    };
    assert!(read_row().await.unwrap().is_none());
    store
        .set_commit_settings(CommitSettings {
            prompt: "preserve the row".into(),
            ..CommitSettings::default()
        })
        .await
        .unwrap();
    sqlx::query("UPDATE service_settings SET updated_at_ms = 1 WHERE setting_key = ?")
        .bind(COMMIT_SETTINGS_KEY)
        .execute(store.pool())
        .await
        .unwrap();
    let before = read_row().await.unwrap().unwrap();
    assert_eq!(before.1, 1);
    store
        .patch_commit_settings(CommitSettingsPatch::default(), None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(read_row().await.unwrap().unwrap(), before);
}
