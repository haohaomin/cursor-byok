use super::{DesktopSettings, DesktopSettingsPatch, Store, DESKTOP_SETTINGS_KEY};

async fn new_store() -> (tempfile::TempDir, String, Store) {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("desktop.db").display());
    let store = Store::connect(&url).await.unwrap();
    (directory, url, store)
}

#[tokio::test]
async fn desktop_patch_concurrent_independent_stores_merge_without_losing_a_flag() {
    let (_directory, url, native) = new_store().await;
    let app = Store::connect(&url).await.unwrap();
    let dock = DesktopSettingsPatch {
        show_dock_icon: Some(false),
        ..Default::default()
    };
    let startup = DesktopSettingsPatch {
        silent_start: Some(true),
        ..Default::default()
    };
    let (dock, startup) = tokio::join!(
        native.patch_desktop_settings(dock),
        app.patch_desktop_settings(startup),
    );
    assert!(!dock.unwrap().show_dock_icon);
    assert!(startup.unwrap().silent_start);
    let final_value = DesktopSettings {
        silent_start: true,
        show_dock_icon: false,
    };
    assert_eq!(native.desktop_settings().await.unwrap(), final_value);
    assert_eq!(app.desktop_settings().await.unwrap(), final_value);
    native.pool().close().await;
    app.pool().close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(reopened.desktop_settings().await.unwrap(), final_value);
}

#[tokio::test]
async fn desktop_patch_empty_does_not_write_and_a_storage_error_leaves_both_flags_intact() {
    let (_directory, url, store) = new_store().await;
    assert_eq!(
        store
            .patch_desktop_settings(DesktopSettingsPatch::default())
            .await
            .unwrap(),
        DesktopSettings::default()
    );
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM service_settings WHERE setting_key = ?")
            .bind(DESKTOP_SETTINGS_KEY)
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(count, 0);
    let before = DesktopSettings {
        silent_start: true,
        show_dock_icon: false,
    };
    store.set_desktop_settings(before).await.unwrap();
    sqlx::query(
        "CREATE TRIGGER fixture_desktop_write_failure BEFORE UPDATE ON service_settings
         WHEN OLD.setting_key = 'desktop_lifecycle'
         BEGIN SELECT RAISE(ABORT, 'synthetic desktop write failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    // A no-op on an existing row must not touch it either: this trigger would fail it.
    assert_eq!(
        store
            .patch_desktop_settings(DesktopSettingsPatch::default())
            .await
            .unwrap(),
        before
    );
    let err = store
        .patch_desktop_settings(DesktopSettingsPatch {
            silent_start: Some(false),
            show_dock_icon: Some(true),
        })
        .await
        .unwrap_err();
    assert!(matches!(err, crate::Error::Database(_)));
    store.pool().close().await;
    let reopened = Store::connect(&url).await.unwrap();
    assert_eq!(reopened.desktop_settings().await.unwrap(), before);
}
