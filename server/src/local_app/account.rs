//! Integrates local Cursor account state.
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Connection, Row, SqliteConnection};

use crate::{Error, Result};

const EMAIL: &str = "cursor@ai.com";
const SIGN_UP_TYPE: &str = "Google";
const SUBJECT: &str = "cursor-local-user";
const MEMBERSHIP_TYPE: &str = "ultra";
const SUBSCRIPTION_STATUS: &str = "active";
const BACKUP_FILE_NAME: &str = "cursor-account-backup.json";
const ACCOUNT_KEYS: [&str; 7] = [
    "cursorAuth/accessToken",
    "cursorAuth/refreshToken",
    "cursorAuth/cachedEmail",
    "cursorAuth/cachedSignUpType",
    "cursorAuth/stripeMembershipAuthId",
    "cursorAuth/stripeMembershipType",
    "cursorAuth/stripeSubscriptionStatus",
];

#[derive(Debug, Deserialize, Serialize)]
struct AccountBackup {
    path: PathBuf,
    resolved_path: Option<PathBuf>,
    values: BTreeMap<String, Option<StoredValue>>,
}

#[derive(Debug, Deserialize, Serialize)]
enum StoredValue {
    Null,
    Text(String),
    Blob(Vec<u8>),
    Integer(i64),
    Real(f64),
}

fn read_backup(path: &Path, database: &Path) -> Result<Option<AccountBackup>> {
    let data = match std::fs::read(path) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let backup: AccountBackup = serde_json::from_slice(&data)
        .map_err(|error| Error::Config(format!("parse Cursor account backup: {error}")))?;
    if backup.path != database
        || backup.values.len() != ACCOUNT_KEYS.len()
        || ACCOUNT_KEYS
            .iter()
            .any(|key| !backup.values.contains_key(*key))
    {
        return Err(Error::Config(
            "Cursor account backup does not match this profile".into(),
        ));
    }
    Ok(Some(backup))
}

async fn current_token(connection: &mut SqliteConnection) -> Result<Option<String>> {
    Ok(sqlx::query_scalar::<_, Option<String>>(
        "SELECT CAST(value AS TEXT) FROM ItemTable WHERE key = 'cursorAuth/accessToken'",
    )
    .fetch_optional(connection)
    .await?
    .flatten())
}

async fn snapshot(
    connection: &mut SqliteConnection,
    path: &Path,
    profile: &super::ProfileFile,
) -> Result<AccountBackup> {
    let mut values = BTreeMap::new();
    for key in ACCOUNT_KEYS {
        let row =
            sqlx::query("SELECT value, typeof(value) AS storage_type FROM ItemTable WHERE key = ?")
                .bind(key)
                .fetch_optional(&mut *connection)
                .await?;
        let value = match row {
            None => None,
            Some(row) => Some(match row.try_get::<String, _>("storage_type")?.as_str() {
                "null" => StoredValue::Null,
                "text" => StoredValue::Text(row.try_get("value")?),
                "blob" => StoredValue::Blob(row.try_get("value")?),
                "integer" => StoredValue::Integer(row.try_get("value")?),
                "real" => StoredValue::Real(row.try_get("value")?),
                _ => {
                    return Err(Error::Config(
                        "unsupported Cursor account storage type".into(),
                    ))
                }
            }),
        };
        values.insert(key.into(), value);
    }
    Ok(AccountBackup {
        path: path.to_owned(),
        resolved_path: Some(profile.path.clone()),
        values,
    })
}

pub async fn inject_if_missing() -> Result<()> {
    inject_if_missing_at(&state_db_path()?, &backup_path()?).await
}

pub async fn restore_injected() -> Result<()> {
    restore_injected_at(&state_db_path()?, &backup_path()?).await
}

pub(super) fn backup_path() -> Result<PathBuf> {
    Ok(crate::config::managed_data_path()?.join(BACKUP_FILE_NAME))
}

pub(super) fn state_db_path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| Error::Config("cannot resolve user home directory".into()))?;
    match std::env::consts::OS {
        "macos" => {
            Ok(home.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb"))
        }
        "windows" => Ok(std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
            .join("Cursor/User/globalStorage/state.vscdb")),
        "linux" => Ok(std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join("Cursor/User/globalStorage/state.vscdb")),
        platform => Err(Error::Config(format!(
            "Cursor account injection is unsupported on {platform}"
        ))),
    }
}

async fn inject_if_missing_at(path: &Path, backup_path: &Path) -> Result<()> {
    let profile = super::profile_file(path)?;
    // Reject profile switches before opening or creating another database.
    if let Some(backup) = read_backup(backup_path, path)? {
        profile.check_target(backup.resolved_path.as_deref())?;
    }
    if profile.entry.is_none() {
        if let Some(parent) = profile.path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
    }
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(&profile.path)
        .create_if_missing(profile.entry.is_none());
    let mut connection = SqliteConnection::connect_with(&options).await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)",
    )
    .execute(&mut connection)
    .await?;

    // The pending restore may have changed while waiting for the writer lock.
    let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
    let backup = read_backup(backup_path, path)?;
    if let Some(backup) = &backup {
        profile.check_target(backup.resolved_path.as_deref())?;
    }
    let token = local_token()?;
    let current = current_token(&mut transaction).await?;
    if current
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty() && value != token)
    {
        if backup.is_some() {
            std::fs::remove_file(backup_path)?;
        }
        transaction.commit().await?;
        return Ok(());
    }
    if current.as_deref() != Some(token.as_str()) {
        // A missing/empty token starts a new takeover after an explicit logout.
        let backup = snapshot(&mut transaction, path, &profile).await?;
        super::write_private_file(backup_path, &serde_json::to_vec(&backup)?)?;
    }
    // A local account without a backup predates this takeover. Its original
    // state is unknown; do not invent a backup of already injected values.

    let values = [
        ("cursorAuth/accessToken", token.as_str()),
        ("cursorAuth/refreshToken", token.as_str()),
        ("cursorAuth/cachedEmail", EMAIL),
        ("cursorAuth/cachedSignUpType", SIGN_UP_TYPE),
        ("cursorAuth/stripeMembershipAuthId", SUBJECT),
        ("cursorAuth/stripeMembershipType", MEMBERSHIP_TYPE),
        ("cursorAuth/stripeSubscriptionStatus", SUBSCRIPTION_STATUS),
    ];
    for (key, value) in values {
        sqlx::query("INSERT OR REPLACE INTO ItemTable(key, value) VALUES(?, ?)")
            .bind(key)
            .bind(value)
            .execute(&mut *transaction)
            .await?;
    }
    transaction.commit().await?;
    tracing::info!(
        email = EMAIL,
        subject = SUBJECT,
        "injected local Cursor account"
    );
    Ok(())
}

async fn restore_injected_at(path: &Path, backup_path: &Path) -> Result<()> {
    let Some(backup) = read_backup(backup_path, path)? else {
        return Ok(());
    };
    let profile = super::profile_file(path)?;
    profile.check_target(backup.resolved_path.as_deref())?;
    if profile.entry.is_none() {
        std::fs::remove_file(backup_path)?;
        return Ok(());
    }
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(profile.path);
    let mut connection = SqliteConnection::connect_with(&options).await?;
    let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
    if !current_token(&mut transaction)
        .await?
        .as_deref()
        .is_some_and(is_local_cursor_token)
    {
        // Preserve both a new official login and an intentional logout.
        std::fs::remove_file(backup_path)?;
        transaction.commit().await?;
        return Ok(());
    }
    for (key, value) in backup.values {
        match value {
            Some(value) => {
                let query =
                    sqlx::query("INSERT OR REPLACE INTO ItemTable(key, value) VALUES(?, ?)")
                        .bind(key);
                let query = match value {
                    StoredValue::Null => query.bind(Option::<String>::None),
                    StoredValue::Text(value) => query.bind(value),
                    StoredValue::Blob(value) => query.bind(value),
                    StoredValue::Integer(value) => query.bind(value),
                    StoredValue::Real(value) => query.bind(value),
                };
                query.execute(&mut *transaction).await?;
            }
            None => {
                sqlx::query("DELETE FROM ItemTable WHERE key = ?")
                    .bind(key)
                    .execute(&mut *transaction)
                    .await?;
            }
        }
    }
    transaction.commit().await?;
    std::fs::remove_file(backup_path)?;
    Ok(())
}

pub(crate) fn is_local_cursor_authorization(authorization: &str) -> bool {
    authorization
        .strip_prefix("Bearer ")
        .is_some_and(is_local_cursor_token)
}

fn is_local_cursor_token(token: &str) -> bool {
    local_token().is_ok_and(|local| local == token)
}

pub(super) fn local_token() -> Result<String> {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({
        "sub": SUBJECT,
        "email": EMAIL,
        "type": "session",
        "iss": "cursor-client",
        "scope": "openid profile email",
        "exp": 4070908800_u64
    }))?);
    Ok(format!("{header}.{payload}.{SUBJECT}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_cursor_identity_cannot_authorize_official_images() {
        let store = crate::store::Store::connect("sqlite::memory:")
            .await
            .unwrap();
        let proxy = crate::api::cursor::proxy::CursorProxy::cursor(
            crate::network::NetworkClients::new(store),
        );
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", local_token().unwrap())
                .parse()
                .unwrap(),
        );
        assert!(
            crate::cursor::services::image_generation::OfficialImages::from_request(
                proxy,
                &headers,
                crate::store::ImageGenerationSettings {
                    enabled: true,
                    ..Default::default()
                }
            )
            .is_none()
        );
    }

    #[tokio::test]
    async fn existing_official_account_and_unrelated_blobs_survive_repeated_injection() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
            .execute(&mut connection)
            .await
            .unwrap();
        let values: Vec<(&str, Vec<u8>)> = vec![
            ("cursorAuth/accessToken", b"official-test-token".to_vec()),
            ("cursorAuth/refreshToken", b"official-refresh".to_vec()),
            ("cursorAuth/cachedEmail", b"test@example.invalid".to_vec()),
            ("cursorAuth/stripeMembershipType", b"pro".to_vec()),
            ("workbench.test", vec![0, 255, 128, 42]),
        ];
        for (key, value) in &values {
            sqlx::query("INSERT INTO ItemTable (key, value) VALUES (?, ?)")
                .bind(key)
                .bind(value)
                .execute(&mut connection)
                .await
                .unwrap();
        }
        // Keep another SQLite connection open, as a running client would.
        // This does not simulate Cursor's own caches or Windows file locking.
        for _ in 0..2 {
            inject_if_missing_at(&path, &directory.path().join("backup.json"))
                .await
                .unwrap();
        }
        let actual: Vec<(String, Vec<u8>)> =
            sqlx::query_as("SELECT key, value FROM ItemTable ORDER BY key")
                .fetch_all(&mut connection)
                .await
                .unwrap();
        let mut expected: Vec<(String, Vec<u8>)> = values
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect();
        expected.sort_by(|left, right| left.0.cmp(&right.0));
        assert_eq!(actual, expected);
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut connection)
            .await
            .unwrap();
        assert_eq!(integrity, "ok");
    }

    #[tokio::test]
    async fn reinjection_repairs_local_membership_cache() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        inject_if_missing_at(&path, &directory.path().join("backup.json"))
            .await
            .unwrap();

        let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
            .await
            .unwrap();
        sqlx::query("UPDATE ItemTable SET value = 'free' WHERE key = ?")
            .bind("cursorAuth/stripeMembershipType")
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("DELETE FROM ItemTable WHERE key = ?")
            .bind("cursorAuth/stripeMembershipAuthId")
            .execute(&mut connection)
            .await
            .unwrap();
        drop(connection);

        inject_if_missing_at(&path, &directory.path().join("backup.json"))
            .await
            .unwrap();

        let mut connection = SqliteConnection::connect(&format!("sqlite:{}", path.display()))
            .await
            .unwrap();
        let membership_type: String =
            sqlx::query_scalar("SELECT CAST(value AS TEXT) FROM ItemTable WHERE key = ?")
                .bind("cursorAuth/stripeMembershipType")
                .fetch_one(&mut connection)
                .await
                .unwrap();
        let membership_auth_id: String =
            sqlx::query_scalar("SELECT CAST(value AS TEXT) FROM ItemTable WHERE key = ?")
                .bind("cursorAuth/stripeMembershipAuthId")
                .fetch_one(&mut connection)
                .await
                .unwrap();

        assert_eq!(membership_type, MEMBERSHIP_TYPE);
        assert_eq!(membership_auth_id, SUBJECT);
    }

    #[tokio::test]
    async fn restore_preserves_sqlite_types_and_unrelated_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let backup = directory.path().join("backup.json");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB);
            INSERT INTO ItemTable VALUES ('cursorAuth/cachedEmail', 'original@example.invalid');
            INSERT INTO ItemTable VALUES ('cursorAuth/refreshToken', X'00FF');
            INSERT INTO ItemTable VALUES ('cursorAuth/cachedSignUpType', NULL);
            INSERT INTO ItemTable VALUES ('cursorAuth/stripeMembershipAuthId', 42);
            INSERT INTO ItemTable VALUES ('cursorAuth/stripeSubscriptionStatus', 1.5);
            INSERT INTO ItemTable VALUES ('unrelated', X'CAFE');",
        )
        .execute(&mut connection)
        .await
        .unwrap();
        let snapshot_sql = "SELECT key, typeof(value), quote(value) FROM ItemTable ORDER BY key";
        let expected: Vec<(String, String, String)> = sqlx::query_as(snapshot_sql)
            .fetch_all(&mut connection)
            .await
            .unwrap();
        inject_if_missing_at(&path, &backup).await.unwrap();
        inject_if_missing_at(&path, &backup).await.unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        let actual: Vec<(String, String, String)> = sqlx::query_as(snapshot_sql)
            .fetch_all(&mut connection)
            .await
            .unwrap();
        assert_eq!(actual, expected);
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn account_restore_waits_for_a_linked_database_to_return() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.vscdb");
        let target = dir.path().join("shared.vscdb");
        let saved = dir.path().join("saved.vscdb");
        let backup = dir.path().join("backup.json");
        std::fs::File::create(&target).unwrap();
        std::os::unix::fs::symlink("shared.vscdb", &path).unwrap();
        inject_if_missing_at(&path, &backup).await.unwrap();
        let pending = std::fs::read(&backup).unwrap();
        std::fs::rename(&target, &saved).unwrap();
        assert!(restore_injected_at(&path, &backup).await.is_err());
        assert_eq!(std::fs::read(&backup).unwrap(), pending);
        assert!(!target.exists());
        std::fs::rename(&saved, &target).unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(path.is_symlink());
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&target);
        let mut db = SqliteConnection::connect_with(&options).await.unwrap();
        assert!(current_token(&mut db).await.unwrap().is_none());
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_link_cannot_redirect_a_pending_account_restore() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.vscdb");
        let original = dir.path().join("original.vscdb");
        let other = dir.path().join("other.vscdb");
        let backup = dir.path().join("backup.json");
        inject_if_missing_at(&path, &backup).await.unwrap();
        let pending = fs::read(&backup).unwrap();
        fs::rename(&path, &original).unwrap();
        fs::copy(&original, &other).unwrap();
        let applied = fs::read(&other).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(restore_injected_at(&path, &backup).await.is_err());
        assert!(inject_if_missing_at(&path, &backup).await.is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        assert_eq!(fs::read(&other).unwrap(), applied);
        fs::remove_file(&path).unwrap();
        fs::rename(&original, &path).unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn account_restore_can_retry_after_a_path_lookup_error() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.vscdb");
        let backup = dir.path().join("backup.json");
        let saved = dir.path().join("saved.vscdb");
        inject_if_missing_at(&path, &backup).await.unwrap();
        let pending = fs::read(&backup).unwrap();
        fs::rename(&path, &saved).unwrap();
        std::os::unix::fs::symlink("state.vscdb", &path).unwrap();
        assert!(restore_injected_at(&path, &backup).await.is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        fs::rename(&saved, &path).unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
        let mut db = SqliteConnection::connect_with(&options).await.unwrap();
        assert!(current_token(&mut db).await.unwrap().is_none());
        assert!(!backup.exists());
    }

    #[tokio::test]
    #[cfg(any(unix, windows))]
    async fn switching_profiles_cannot_redirect_a_pending_account_restore() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("profile");
        let path = link.join("User/globalStorage/state.vscdb");
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        let backup = dir.path().join("backup.json");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        crate::local_app::select_profile(&link, &first);
        inject_if_missing_at(&path, &backup).await.unwrap();
        let pending = fs::read(&backup).unwrap();
        crate::local_app::select_profile(&link, &second);
        assert!(restore_injected_at(&path, &backup).await.is_err());
        assert!(inject_if_missing_at(&path, &backup).await.is_err());
        assert!(!path.exists());
        inject_if_missing_at(&path, &dir.path().join("second.json"))
            .await
            .unwrap();
        let other = fs::read(&path).unwrap();
        assert!(restore_injected_at(&path, &backup).await.is_err());
        assert!(inject_if_missing_at(&path, &backup).await.is_err());
        assert_eq!(fs::read(&path).unwrap(), other);
        assert_eq!(fs::read(&backup).unwrap(), pending);
        crate::local_app::select_profile(&link, &first);
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(!backup.exists());
    }

    #[tokio::test]
    async fn restore_does_not_undo_logout_or_new_official_login() {
        for token in [None, Some(""), Some("official-new-token")] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("state.vscdb");
            let backup = directory.path().join("backup.json");
            inject_if_missing_at(&path, &backup).await.unwrap();
            let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
            let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
            if let Some(token) = token {
                sqlx::query("UPDATE ItemTable SET value = ? WHERE key = 'cursorAuth/accessToken'")
                    .bind(token)
                    .execute(&mut connection)
                    .await
                    .unwrap();
            } else {
                sqlx::query("DELETE FROM ItemTable WHERE key = 'cursorAuth/accessToken'")
                    .execute(&mut connection)
                    .await
                    .unwrap();
            }
            sqlx::query("UPDATE ItemTable SET value = 'changed@example.invalid' WHERE key = 'cursorAuth/cachedEmail'")
                .execute(&mut connection).await.unwrap();
            restore_injected_at(&path, &backup).await.unwrap();
            let email: String = sqlx::query_scalar(
                "SELECT value FROM ItemTable WHERE key = 'cursorAuth/cachedEmail'",
            )
            .fetch_one(&mut connection)
            .await
            .unwrap();
            assert_eq!(email, "changed@example.invalid");
            assert!(!backup.exists());
        }
    }

    #[tokio::test]
    async fn concurrent_official_login_wins_before_injection_or_restore() {
        for restoring in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("state.vscdb");
            let backup = directory.path().join("backup.json");
            inject_if_missing_at(&path, &backup).await.unwrap();
            let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
            let mut client = SqliteConnection::connect_with(&options).await.unwrap();
            let mut login = client.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let operation = async {
                if restoring {
                    restore_injected_at(&path, &backup).await
                } else {
                    inject_if_missing_at(&path, &backup).await
                }
            };
            tokio::pin!(operation);
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(50), &mut operation)
                    .await
                    .is_err()
            );
            sqlx::query("UPDATE ItemTable SET value = 'official-login' WHERE key = 'cursorAuth/accessToken'")
                .execute(&mut *login).await.unwrap();
            login.commit().await.unwrap();
            operation.await.unwrap();
            assert_eq!(
                current_token(&mut client).await.unwrap().as_deref(),
                Some("official-login")
            );
            assert!(!backup.exists());
        }
    }

    #[tokio::test]
    async fn failed_account_write_rolls_back_and_can_retry() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let backup = directory.path().join("backup.json");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::raw_sql("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB);
            CREATE TRIGGER reject_email BEFORE INSERT ON ItemTable WHEN NEW.key = 'cursorAuth/cachedEmail'
            BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;")
            .execute(&mut connection).await.unwrap();
        assert!(inject_if_missing_at(&path, &backup).await.is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ItemTable")
            .fetch_one(&mut connection)
            .await
            .unwrap();
        assert_eq!(count, 0);
        restore_injected_at(&path, &backup).await.unwrap();
        sqlx::query("DROP TRIGGER reject_email")
            .execute(&mut connection)
            .await
            .unwrap();
        inject_if_missing_at(&path, &backup).await.unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(current_token(&mut connection).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn invalid_or_wrong_profile_backup_cannot_modify_account() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let backup = directory.path().join("backup.json");
        inject_if_missing_at(&path, &backup).await.unwrap();
        let saved = std::fs::read(&backup).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        std::fs::write(&backup, b"invalid").unwrap();
        assert!(inject_if_missing_at(&path, &backup).await.is_err());
        assert!(restore_injected_at(&path, &backup).await.is_err());
        std::fs::write(&backup, &saved).unwrap();
        assert!(
            restore_injected_at(&directory.path().join("other.vscdb"), &backup)
                .await
                .is_err()
        );
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        assert_eq!(
            current_token(&mut connection).await.unwrap(),
            Some(local_token().unwrap())
        );
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(current_token(&mut connection).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn preexisting_local_account_without_backup_is_not_erased() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let backup = directory.path().join("backup.json");
        inject_if_missing_at(&path, &backup).await.unwrap();
        std::fs::remove_file(&backup).unwrap();
        inject_if_missing_at(&path, &backup).await.unwrap();
        restore_injected_at(&path, &backup).await.unwrap();
        assert!(!backup.exists());
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        assert_eq!(
            current_token(&mut connection).await.unwrap(),
            Some(local_token().unwrap())
        );
    }

    #[test]
    fn recognizes_only_the_injected_cursor_token() {
        let token = local_token().unwrap();
        assert!(is_local_cursor_token(&token));
        assert!(is_local_cursor_authorization(&format!("Bearer {token}")));
        assert!(!is_local_cursor_authorization(&token));
        assert!(!is_local_cursor_authorization(
            "Bearer official-cursor-token"
        ));
        assert!(!is_local_cursor_token("official-cursor-token"));
        assert!(!is_local_cursor_token(""));
    }
}
