//! Integrates local application settings and restores values changed by takeover.
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, Result};

const NO_PROXY_KEY: &str = "http.noProxy";
const BACKUP_FILE_NAME: &str = "cursor-settings-backup.json";
const KEYS: [&str; 5] = [
    "http.proxy",
    "http.proxyKerberosServicePrincipal",
    "http.proxySupport",
    "cursor.general.disableHttp2",
    "http.experimental.systemCertificatesV2",
];

#[derive(Debug, Deserialize, Serialize)]
struct SettingsBackup {
    existed: bool,
    path: PathBuf,
    settings: BTreeMap<String, Value>,
    proxy_urls: Vec<String>,
}

fn path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| Error::Config("cannot resolve user home directory".into()))?;
    match std::env::consts::OS {
        "macos" => Ok(home.join("Library/Application Support/Cursor/User/settings.json")),
        "windows" => Ok(std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
            .join("Cursor/User/settings.json")),
        "linux" => Ok(std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join("Cursor/User/settings.json")),
        platform => Err(Error::Config(format!(
            "Cursor settings are unsupported on {platform}"
        ))),
    }
}

fn backup_path() -> Result<PathBuf> {
    Ok(crate::config::managed_data_dir()?.join(BACKUP_FILE_NAME))
}

fn read_at(settings_path: &Path) -> Result<BTreeMap<String, Value>> {
    let data = match fs::read_to_string(settings_path) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(error.into()),
    };
    if data.trim().is_empty() {
        return Ok(BTreeMap::new());
    }
    json5::from_str(&data)
        .map_err(|error| Error::Config(format!("parse Cursor settings JSONC: {error}")))
}

fn read() -> Result<BTreeMap<String, Value>> {
    read_at(&path()?)
}

fn write_at(settings_path: &Path, settings: &BTreeMap<String, Value>) -> Result<()> {
    if let Some(parent) = settings_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let data = serde_json::to_vec_pretty(settings)?;
    super::write_private_file(settings_path, &[data.as_slice(), b"\n"].concat())
}

fn read_backup(backup_path: &Path, settings_path: &Path) -> Result<Option<SettingsBackup>> {
    let data = match fs::read(backup_path) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let backup: SettingsBackup = serde_json::from_slice(&data)
        .map_err(|error| Error::Config(format!("parse Cursor settings backup: {error}")))?;
    if backup.path != settings_path
        || backup
            .settings
            .keys()
            .any(|key| !KEYS.contains(&key.as_str()) && key != NO_PROXY_KEY)
    {
        return Err(Error::Config(
            "Cursor settings backup does not match this profile".into(),
        ));
    }
    Ok(Some(backup))
}

fn applied_value(key: &str, value: Option<&Value>, proxy_urls: &[String]) -> bool {
    match key {
        "http.proxy" | "http.proxyKerberosServicePrincipal" => value
            .and_then(Value::as_str)
            .is_some_and(|url| proxy_urls.iter().any(|applied| applied == url)),
        "http.proxySupport" => value == Some(&Value::String("on".into())),
        "cursor.general.disableHttp2" | "http.experimental.systemCertificatesV2" => {
            value == Some(&Value::Bool(true))
        }
        NO_PROXY_KEY => value.is_none(),
        _ => false,
    }
}

#[cfg(test)]
fn is_managed_settings(settings: &BTreeMap<String, Value>) -> bool {
    settings.get(KEYS[2]) == Some(&Value::String("on".into()))
        && settings.get(KEYS[3]) == Some(&Value::Bool(true))
        && settings.get(KEYS[4]) == Some(&Value::Bool(true))
        && settings
            .get(KEYS[0])
            .and_then(Value::as_str)
            .and_then(|value| value.parse::<reqwest::Url>().ok())
            .and_then(|url| url.host_str().map(str::to_owned))
            .is_some_and(|host| matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1"))
}

fn write_proxy_settings_at(
    settings_path: &Path,
    backup_path: &Path,
    proxy_url: &str,
) -> Result<()> {
    let mut settings = read_at(settings_path)?;
    let mut backup = read_backup(backup_path, settings_path)?.unwrap_or_else(|| SettingsBackup {
        existed: settings_path.exists(),
        path: settings_path.to_owned(),
        settings: BTreeMap::new(),
        proxy_urls: Vec::new(),
    });
    for key in KEYS.into_iter().chain([NO_PROXY_KEY]) {
        // A later user edit becomes the value to restore if takeover is reapplied.
        if backup.proxy_urls.is_empty()
            || !applied_value(key, settings.get(key), &backup.proxy_urls)
        {
            backup.settings.remove(key);
            if let Some(value) = settings.get(key) {
                backup.settings.insert(key.into(), value.clone());
            }
        }
    }
    if !backup.proxy_urls.iter().any(|url| url == proxy_url) {
        backup.proxy_urls.push(proxy_url.into());
    }
    // Keep previously applied URLs until restoration so a failed port change is recoverable.
    super::write_private_file(backup_path, &serde_json::to_vec(&backup)?)?;
    settings.remove(NO_PROXY_KEY);
    settings.insert(KEYS[0].into(), Value::String(proxy_url.into()));
    settings.insert(KEYS[1].into(), Value::String(proxy_url.into()));
    settings.insert(KEYS[2].into(), Value::String("on".into()));
    settings.insert(KEYS[3].into(), Value::Bool(true));
    settings.insert(KEYS[4].into(), Value::Bool(true));
    write_at(settings_path, &settings)
}

pub fn write_proxy_settings(proxy_url: &str) -> Result<()> {
    write_proxy_settings_at(&path()?, &backup_path()?, proxy_url)
}

fn clear_proxy_settings_at(settings_path: &Path, backup_path: &Path) -> Result<()> {
    let Some(backup) = read_backup(backup_path, settings_path)? else {
        return Ok(());
    };
    if !settings_path.exists() {
        fs::remove_file(backup_path)?;
        return Ok(());
    }
    let mut settings = read_at(settings_path)?;
    for key in KEYS.into_iter().chain([NO_PROXY_KEY]) {
        if applied_value(key, settings.get(key), &backup.proxy_urls) {
            settings.remove(key);
            if let Some(value) = backup.settings.get(key) {
                settings.insert(key.into(), value.clone());
            }
        }
    }
    if settings.is_empty() && !backup.existed {
        fs::remove_file(settings_path)?;
    } else {
        write_at(settings_path, &settings)?;
    }
    fs::remove_file(backup_path)?;
    Ok(())
}

pub fn clear_proxy_settings() -> Result<()> {
    clear_proxy_settings_at(&path()?, &backup_path()?)
}

pub fn settings_match(proxy_url: &str) -> Result<bool> {
    let settings = read()?;
    Ok(
        settings.get(KEYS[0]) == Some(&Value::String(proxy_url.into()))
            && settings.get(KEYS[1]) == Some(&Value::String(proxy_url.into()))
            && settings.get(KEYS[2]) == Some(&Value::String("on".into()))
            && settings.get(KEYS[3]) == Some(&Value::Bool(true))
            && settings.get(KEYS[4]) == Some(&Value::Bool(true))
            && !settings.contains_key(NO_PROXY_KEY),
    )
}

pub fn clear_stale_managed_settings() -> Result<()> {
    clear_proxy_settings()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(path: &Path) -> BTreeMap<String, Value> {
        let mut settings = BTreeMap::new();
        settings.insert(
            "http.proxy".into(),
            Value::String("http://user-proxy:8080".into()),
        );
        settings.insert(
            "http.noProxy".into(),
            Value::String("localhost,127.0.0.1".into()),
        );
        settings.insert("editor.fontSize".into(), Value::from(14));
        write_at(path, &settings).unwrap();
        settings
    }

    #[test]
    fn takeover_restores_original_settings_and_no_proxy() {
        let directory = tempfile::tempdir().unwrap();
        let settings_path = directory.path().join("settings.json");
        let backup_path = directory.path().join("backup.json");
        let original = fixture(&settings_path);

        write_proxy_settings_at(&settings_path, &backup_path, "http://127.0.0.1:4321").unwrap();
        assert!(is_managed_settings(&read_at(&settings_path).unwrap()));
        write_proxy_settings_at(&settings_path, &backup_path, "http://127.0.0.1:9876").unwrap();
        let mut edited_during_takeover = read_at(&settings_path).unwrap();
        edited_during_takeover.insert("editor.fontSize".into(), Value::from(18));
        write_at(&settings_path, &edited_during_takeover).unwrap();
        clear_proxy_settings_at(&settings_path, &backup_path).unwrap();

        let mut expected = original;
        expected.insert("editor.fontSize".into(), Value::from(18));
        assert_eq!(read_at(&settings_path).unwrap(), expected);
        assert!(!backup_path.exists());
    }

    #[test]
    fn repeated_clear_preserves_restored_user_proxy() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        let original = fixture(&path);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(read_at(&path).unwrap(), original);
    }

    #[test]
    fn clear_preserves_proxy_edited_during_takeover() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        fixture(&path);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let mut settings = read_at(&path).unwrap();
        settings.insert(
            KEYS[0].into(),
            Value::String("http://new-user-proxy:9999".into()),
        );
        settings.insert(NO_PROXY_KEY.into(), Value::String("example.invalid".into()));
        write_at(&path, &settings).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        let actual = read_at(&path).unwrap();
        assert_eq!(actual.get(KEYS[0]), settings.get(KEYS[0]));
        assert_eq!(actual.get(NO_PROXY_KEY), settings.get(NO_PROXY_KEY));
    }

    #[test]
    fn corrupt_backup_blocks_settings_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        let original = fixture(&path);
        fs::write(&backup, b"invalid").unwrap();
        assert!(write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").is_err());
        assert_eq!(read_at(&path).unwrap(), original);
    }

    #[test]
    fn clear_preserves_existing_empty_settings_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        write_at(&path, &BTreeMap::new()).unwrap();
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert!(path.exists());
        assert!(read_at(&path).unwrap().is_empty());
    }

    #[test]
    fn reapplying_takeover_restores_latest_user_edits() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        fixture(&path);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let mut edited = read_at(&path).unwrap();
        edited.insert(
            KEYS[0].into(),
            Value::String("http://new-user-proxy:9999".into()),
        );
        edited.insert(NO_PROXY_KEY.into(), Value::String("example.invalid".into()));
        write_at(&path, &edited).unwrap();
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:9876").unwrap();
        let saved = read_backup(&backup, &path).unwrap().unwrap();
        assert!(!saved.settings.contains_key("editor.fontSize"));
        clear_proxy_settings_at(&path, &backup).unwrap();
        let actual = read_at(&path).unwrap();
        assert_eq!(actual.get(KEYS[0]), edited.get(KEYS[0]));
        assert_eq!(actual.get(NO_PROXY_KEY), edited.get(NO_PROXY_KEY));
    }

    #[test]
    fn unowned_settings_and_wrong_profile_are_untouched() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        let original = fixture(&path);
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(read_at(&path).unwrap(), original);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let other = directory.path().join("other-settings.json");
        fixture(&other);
        assert!(clear_proxy_settings_at(&other, &backup).is_err());
        assert!(write_proxy_settings_at(&other, &backup, "http://127.0.0.1:9876").is_err());
        assert_eq!(read_at(&other).unwrap(), original);
    }

    #[test]
    fn newly_created_settings_keep_user_additions_on_clear() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let backup = directory.path().join("backup.json");
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let mut edited = read_at(&path).unwrap();
        edited.insert("editor.fontSize".into(), Value::from(18));
        write_at(&path, &edited).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(
            read_at(&path).unwrap(),
            BTreeMap::from([("editor.fontSize".into(), Value::from(18))])
        );
    }

    #[test]
    fn takeover_without_settings_removes_created_file_on_clear() {
        let directory = tempfile::tempdir().unwrap();
        let settings_path = directory.path().join("settings.json");
        let backup_path = directory.path().join("backup.json");

        write_proxy_settings_at(&settings_path, &backup_path, "http://127.0.0.1:4321").unwrap();
        clear_proxy_settings_at(&settings_path, &backup_path).unwrap();

        assert!(!settings_path.exists());
        assert!(!backup_path.exists());
    }
}
