//! Exercise a real proxy with a disposable Cursor profile. Only the child sees
//! the test HOME and the stand-ins for macOS certificate and process queries.
use super::{CursorHarness, IntegrationState, Store};
use sha1::{Digest, Sha1};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command};

#[tokio::test]
async fn checking_status_leaves_the_open_profile_alone() {
    let Some(home) = std::env::var_os("BYOK_TEST_CURSOR_HOME") else {
        let dir = tempfile::tempdir().unwrap();
        for (name, script) in [
            ("pgrep", "[ -f running ]"),
            ("pkill", "echo unexpected > stopped"),
            (
                "security",
                "read -r fingerprint < trusted && echo \"$fingerprint\"",
            ),
        ] {
            let path = dir.path().join(name);
            fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "local_app::takeover_tests::checking_status_leaves_the_open_profile_alone",
                "--nocapture",
            ])
            .current_dir(dir.path())
            .env_clear()
            .env("PATH", dir.path())
            .env("HOME", dir.path())
            .env("TMPDIR", dir.path())
            .env("BYOK_TEST_CURSOR_HOME", dir.path())
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    let home = Path::new(&home);
    assert_eq!(dirs::home_dir().as_deref(), Some(home));
    assert_eq!(std::env::var_os("PATH").as_deref(), Some(home.as_os_str()));
    assert!(home.join("pkill").is_file());
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let harness = CursorHarness::new(store.clone()).unwrap();
    let address = "127.0.0.1:1".parse().unwrap();
    harness.set_backend_addr(address);
    harness.initialize_ca().await.unwrap();
    let cert = pem::parse(fs::read(".cursor-byok-v3/ca/ca.crt").unwrap()).unwrap();
    fs::write("trusted", format!("{:X}\n", Sha1::digest(cert.contents()))).unwrap();
    let settings = Path::new("Library/Application Support/Cursor/User/settings.json");
    let db = super::cursor_state_db_path().unwrap();
    harness.start_desktop(address).await.unwrap();
    assert!(harness.proxy_port().await.is_none());
    fs::write("running", "").unwrap();
    let status = harness.status().await.unwrap();
    assert!(matches!(status.integration, IntegrationState::Disabled));
    assert!(harness.set_enabled(true).await.is_err());
    assert!(!store.cursor_takeover_enabled().await.unwrap());
    store.set_cursor_takeover_enabled(true).await.unwrap();
    harness.start_desktop(address).await.unwrap();
    assert!(matches!(
        harness.status().await.unwrap().integration,
        IntegrationState::Degraded
    ));
    harness.shutdown().await.unwrap();
    assert!(!settings.exists() && !db.exists() && !Path::new("stopped").exists());
    fs::remove_file("running").unwrap();
    harness.start_desktop(address).await.unwrap();
    assert!(harness.status().await.unwrap().settings_applied);
    harness.shutdown().await.unwrap();
    assert!(store.cursor_takeover_enabled().await.unwrap());
    assert!(!settings.exists());
    assert!(harness.set_enabled(true).await.is_err());
    harness.set_backend_addr(address);
    assert!(harness.set_enabled(true).await.unwrap().settings_applied);

    fs::write("running", "").unwrap();
    let edited = r#"{"http.proxy":"http://manual.invalid","editor.fontSize":18}"#;
    fs::write(settings, edited).unwrap();
    let db = sqlx::SqlitePool::connect_with(sqlx::sqlite::SqliteConnectOptions::new().filename(db))
        .await
        .unwrap();
    sqlx::query("DELETE FROM ItemTable WHERE key LIKE 'cursorAuth/%'")
        .execute(&db)
        .await
        .unwrap();
    let status = harness.status().await.unwrap();
    assert!(matches!(status.integration, IntegrationState::Degraded));
    assert_eq!(fs::read_to_string(settings).unwrap(), edited);
    assert!(!Path::new("stopped").exists());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM ItemTable")
            .fetch_one(&db)
            .await
            .unwrap(),
        0
    );
    fs::remove_file("running").unwrap();
    fs::write(settings, "{").unwrap();
    assert!(matches!(
        harness.status().await.unwrap().integration,
        IntegrationState::Degraded
    ));
    assert!(harness.set_enabled(false).await.is_err());
    assert_eq!(fs::read_to_string(settings).unwrap(), "{");
    assert!(harness.proxy_port().await.is_none());
    assert!(matches!(
        harness.status().await.unwrap().integration,
        IntegrationState::Degraded
    ));
    fs::write(settings, edited).unwrap();
    harness.set_enabled(false).await.unwrap();
    assert!(!store.cursor_takeover_enabled().await.unwrap());
    harness.start_desktop(address).await.unwrap();
    assert!(harness.proxy_port().await.is_none());
    assert!(fs::read_to_string(settings)
        .unwrap()
        .contains("manual.invalid"));
}
