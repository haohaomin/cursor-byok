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
            auto_compaction_prompt_file: String::new(),
            auto_compaction_reserve_tokens: Some(150_000),
            auto_compaction_timeout_secs: 600,
            auto_compaction_output_tokens: 24_000
        }
    );
    let other_rows = sqlx::query_as::<_, (String, String, i64)>("SELECT setting_key, value_json, updated_at_ms FROM service_settings WHERE setting_key != 'run_compaction_reserve_tokens' ORDER BY setting_key").fetch_all(store.pool()).await.unwrap();
    for invalid in [0, 1_000_001, u64::MAX] {
        assert!(store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_prompt_file: None,
                auto_compaction_timeout_secs: Some(900),
                auto_compaction_output_tokens: Some(8192),
                auto_compaction_reserve_tokens: Some(Some(invalid)),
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
            auto_compaction_prompt_file: String::new(),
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
async fn compaction_reserve_write_or_reset_failure_rolls_back_the_entire_patch() {
    use cursor_server::store::CompactionSettingsUpdate;
    let (_directory, store) = fixtures::temp_store().await;
    let before = store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_prompt_file: None,
            auto_compaction_timeout_secs: Some(600),
            auto_compaction_output_tokens: Some(8192),
            auto_compaction_reserve_tokens: Some(Some(150_000)),
        })
        .await
        .unwrap();
    sqlx::query("CREATE TRIGGER reject_reserve_update BEFORE UPDATE ON service_settings WHEN NEW.setting_key = 'run_compaction_reserve_tokens' BEGIN SELECT RAISE(ABORT, 'synthetic reserve failure'); END").execute(store.pool()).await.unwrap();
    sqlx::query("CREATE TRIGGER reject_reserve_delete BEFORE DELETE ON service_settings WHEN OLD.setting_key = 'run_compaction_reserve_tokens' BEGIN SELECT RAISE(ABORT, 'synthetic reserve failure'); END").execute(store.pool()).await.unwrap();
    for reserve in [Some(200_000), None] {
        assert!(store
            .set_compaction_settings(CompactionSettingsUpdate {
                auto_compaction_prompt_file: None,
                auto_compaction_timeout_secs: Some(900),
                auto_compaction_output_tokens: Some(24_000),
                auto_compaction_reserve_tokens: Some(reserve),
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

#[tokio::test]
async fn update_notice_is_claimed_once_and_survives_reopening_the_store() {
    let (directory, store) = fixtures::temp_store().await;
    let (first, second) = tokio::join!(
        store.claim_update_notice("1.2.66"),
        store.claim_update_notice("1.2.66")
    );
    assert_ne!(first.unwrap(), second.unwrap());
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert!(!store.claim_update_notice("1.2.66").await.unwrap());
    assert!(store.claim_update_notice("1.2.67").await.unwrap());
    assert!(!store.claim_update_notice("1.2.67").await.unwrap());
    assert!(store.claim_update_notice("").await.is_err());
    assert!(!store.claim_update_notice("1.2.67").await.unwrap());
}

#[tokio::test]
async fn desktop_theme_persists_across_reopens_without_changing_other_settings() {
    use cursor_server::store::ThemePreference;
    let (directory, store) = fixtures::temp_store().await;
    assert_eq!(
        store.theme_preference().await.unwrap(),
        ThemePreference::System
    );
    let other_rows = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT setting_key, value_json, updated_at_ms FROM service_settings ORDER BY setting_key",
    )
    .fetch_all(store.pool())
    .await
    .unwrap();
    for theme in [
        ThemePreference::DefaultLight,
        ThemePreference::DefaultDark,
        ThemePreference::System,
    ] {
        assert_eq!(store.set_theme_preference(theme).await.unwrap(), theme);
        let reopened = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        assert_eq!(reopened.theme_preference().await.unwrap(), theme);
        reopened.pool().close().await;
    }
    let after_rows = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT setting_key, value_json, updated_at_ms FROM service_settings WHERE setting_key != 'desktop_theme' ORDER BY setting_key"
    ).fetch_all(store.pool()).await.unwrap();
    assert_eq!(other_rows, after_rows);
}
