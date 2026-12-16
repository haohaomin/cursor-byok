//! Verifies persisted settings are normalized at both storage boundaries.
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::store::{CompactionSettings, Store, DEFAULT_AUTO_COMPACTION_TIMEOUT_SECS};

#[tokio::test]
async fn compaction_reserve_persists_independently_and_resets_without_rewriting_other_keys() {
    use cursor_server::store::CompactionSettingsUpdate;
    let (directory, store) = fixtures::temp_store().await;
    for tokens in [1, 1_000_000, 150_000] {
        let saved = store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_reserve_tokens: Some(Some(tokens)),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(saved.auto_compaction_reserve_tokens, Some(tokens));
    }
    let (timeout, output) = tokio::join!(
        store.set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(600),
            ..Default::default()
        }),
        store.set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_output_tokens: Some(24_000),
            ..Default::default()
        })
    );
    timeout.unwrap();
    output.unwrap();
    let before = store.compaction_settings().await.unwrap();
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(store.compaction_settings().await.unwrap(), before);
    assert_eq!(
        before,
        CompactionSettings {
            auto_compaction_reserve_tokens: Some(150_000),
            auto_compaction_timeout_secs: 600,
            auto_compaction_output_tokens: 24_000,
            auto_compaction_prompt_file: String::new(),
        }
    );
    let other_rows = sqlx::query_as::<_, (String, String, i64)>("SELECT setting_key, value_json, updated_at_ms FROM service_settings WHERE setting_key != 'run_compaction_reserve_tokens' ORDER BY setting_key").fetch_all(store.pool()).await.unwrap();
    for invalid in [0, 1_000_001, u64::MAX] {
        assert!(store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_timeout_secs: Some(900),
                auto_compaction_output_tokens: Some(8192),
                auto_compaction_reserve_tokens: Some(Some(invalid)),
                ..Default::default()
            })
            .await
            .is_err());
        assert_eq!(store.compaction_settings().await.unwrap(), before);
    }
    let reset = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(None),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(
        reset,
        CompactionSettings {
            auto_compaction_reserve_tokens: None,
            ..before
        }
    );
    let after_rows = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT setting_key, value_json, updated_at_ms FROM service_settings ORDER BY setting_key",
    )
    .fetch_all(store.pool())
    .await
    .unwrap();
    assert_eq!(after_rows, other_rows);
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(reopened.compaction_settings().await.unwrap(), reset);
}

#[tokio::test]
async fn compaction_prompt_file_persists_independently_and_invalid_storage_falls_back() {
    use cursor_server::store::CompactionSettingsUpdate;
    let (directory, store) = fixtures::temp_store().await;
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_prompt_file,
        ""
    );
    let saved = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some("my-prompt.md".into()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(saved.auto_compaction_prompt_file, "my-prompt.md");
    let timeout = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(600),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(timeout.auto_compaction_prompt_file, "my-prompt.md");
    let row = sqlx::query_as::<_, (String, String)>(
        "SELECT setting_key, value_json FROM service_settings WHERE setting_key = 'run_compaction_prompt_file'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(
        row,
        (
            "run_compaction_prompt_file".into(),
            "\"my-prompt.md\"".into()
        )
    );
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_prompt_file,
        "my-prompt.md"
    );
    for invalid in ["\"../escape.md\"", "\"a/b.md\"", "\"\"", "1", "null"] {
        sqlx::query("UPDATE service_settings SET value_json = ? WHERE setting_key = 'run_compaction_prompt_file'")
            .bind(invalid)
            .execute(store.pool())
            .await
            .unwrap();
        assert_eq!(
            store
                .compaction_settings()
                .await
                .unwrap()
                .auto_compaction_prompt_file,
            "",
            "stored value {invalid}"
        );
    }
    sqlx::query("DELETE FROM service_settings WHERE setting_key = 'run_compaction_prompt_file'")
        .execute(store.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('run_compaction_prompt_preset', '\"opencode\"', 0)")
        .execute(store.pool())
        .await
        .unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_prompt_file,
        "opencode.md"
    );
    let restored = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some(String::new()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(restored.auto_compaction_prompt_file, "");
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_prompt_file,
        "",
        "explicit reset must override the legacy key"
    );
    assert!(store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_prompt_file: Some("../escape.md".into()),
            ..Default::default()
        })
        .await
        .is_err());
}

#[tokio::test]
async fn compaction_reserve_write_or_reset_failure_rolls_back_the_entire_patch() {
    use cursor_server::store::CompactionSettingsUpdate;
    let (_directory, store) = fixtures::temp_store().await;
    let before = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(600),
            auto_compaction_output_tokens: Some(8192),
            auto_compaction_reserve_tokens: Some(Some(150_000)),
            ..Default::default()
        })
        .await
        .unwrap();
    sqlx::query("CREATE TRIGGER reject_reserve_update BEFORE UPDATE ON service_settings WHEN NEW.setting_key = 'run_compaction_reserve_tokens' BEGIN SELECT RAISE(ABORT, 'synthetic reserve failure'); END").execute(store.pool()).await.unwrap();
    sqlx::query("CREATE TRIGGER reject_reserve_delete BEFORE DELETE ON service_settings WHEN OLD.setting_key = 'run_compaction_reserve_tokens' BEGIN SELECT RAISE(ABORT, 'synthetic reserve failure'); END").execute(store.pool()).await.unwrap();
    for reserve in [Some(200_000), None] {
        assert!(store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_timeout_secs: Some(900),
                auto_compaction_output_tokens: Some(24_000),
                auto_compaction_reserve_tokens: Some(reserve),
                ..Default::default()
            })
            .await
            .is_err());
        assert_eq!(store.compaction_settings().await.unwrap(), before);
    }
}

#[tokio::test]
async fn compaction_settings_default_clamp_and_round_trip() {
    let (_directory, store): (_, Store) = fixtures::temp_store().await;

    assert_eq!(
        store.compaction_settings().await.unwrap(),
        CompactionSettings {
            auto_compaction_timeout_secs: DEFAULT_AUTO_COMPACTION_TIMEOUT_SECS,
            ..Default::default()
        }
    );

    let minimum = store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(1),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(minimum.auto_compaction_timeout_secs, 30);

    let maximum = store
        .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(9_999),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(maximum.auto_compaction_timeout_secs, 3_600);
    assert_eq!(store.compaction_settings().await.unwrap(), maximum);

    sqlx::query(
        "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
    )
    .bind("run_compaction")
    .bind(r#"{"auto_compaction_timeout_secs":0}"#)
    .bind(0_i64)
    .execute(store.pool())
    .await
    .unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_timeout_secs,
        30
    );

    sqlx::query("UPDATE service_settings SET value_json = ? WHERE setting_key = ?")
        .bind(r#"{"auto_compaction_timeout_secs":7201}"#)
        .bind("run_compaction")
        .execute(store.pool())
        .await
        .unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_timeout_secs,
        3_600
    );
}

#[tokio::test]
async fn compaction_output_is_independent_normalized_and_atomic() {
    use cursor_server::store::CompactionSettingsUpdate;
    let (_directory, store) = fixtures::temp_store().await;
    store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(600),
            ..Default::default()
        })
        .await
        .unwrap();
    for (requested, expected) in [(1, 1024), (999_999, 65_536), (24_000, 24_000)] {
        let saved = store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_output_tokens: Some(requested),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(saved.auto_compaction_timeout_secs, 600);
        assert_eq!(saved.auto_compaction_output_tokens, expected);
        assert_eq!(store.compaction_settings().await.unwrap(), saved);
    }
    let (first, second) = tokio::join!(
        store.set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(900),
            ..Default::default()
        }),
        store.set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_output_tokens: Some(32_768),
            ..Default::default()
        })
    );
    first.unwrap();
    second.unwrap();
    assert_eq!(
        store.compaction_settings().await.unwrap(),
        CompactionSettings {
            auto_compaction_timeout_secs: 900,
            auto_compaction_output_tokens: 32_768,
            ..Default::default()
        }
    );
    // A setting row only owns its own value, including when edited outside the UI.
    sqlx::query("UPDATE service_settings SET value_json = '0' WHERE setting_key = 'run_compaction_output_tokens'").execute(store.pool()).await.unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_output_tokens,
        1024
    );
    sqlx::query("UPDATE service_settings SET value_json = '999999' WHERE setting_key = 'run_compaction_output_tokens'").execute(store.pool()).await.unwrap();
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_output_tokens,
        65_536
    );
    // If either write fails, the pair is rolled back, including the timeout row.
    sqlx::query("CREATE TRIGGER reject_output BEFORE UPDATE ON service_settings WHEN NEW.setting_key = 'run_compaction_output_tokens' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END").execute(store.pool()).await.unwrap();
    assert!(store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_timeout_secs: Some(1200),
            auto_compaction_output_tokens: Some(8192),
            ..Default::default()
        })
        .await
        .is_err());
    assert_eq!(
        store
            .compaction_settings()
            .await
            .unwrap()
            .auto_compaction_timeout_secs,
        900
    );
}
