//! Integrates local application settings and restores values changed by takeover.
mod document;

use document::Document;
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
    resolved_path: Option<PathBuf>,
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

pub(super) fn backup_path() -> Result<PathBuf> {
    Ok(crate::config::managed_data_path()?.join(BACKUP_FILE_NAME))
}

#[cfg(test)]
fn read_at(settings_path: &Path) -> Result<BTreeMap<String, Value>> {
    Ok(Document::read(settings_path)?.values)
}

#[cfg(test)]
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
    let document = Document::read(settings_path)?;
    let mut settings = document.values.clone();
    let mut backup = read_backup(backup_path, settings_path)?.unwrap_or_else(|| SettingsBackup {
        existed: document.existed(),
        path: settings_path.to_owned(),
        resolved_path: Some(document.target.path.clone()),
        settings: BTreeMap::new(),
        proxy_urls: Vec::new(),
    });
    document
        .target
        .check_target(backup.resolved_path.as_deref())?;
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
    document.save(settings_path, &settings, false)
}

pub fn write_proxy_settings(proxy_url: &str) -> Result<()> {
    write_proxy_settings_at(&path()?, &backup_path()?, proxy_url)
}

fn clear_proxy_settings_at(settings_path: &Path, backup_path: &Path) -> Result<()> {
    let Some(backup) = read_backup(backup_path, settings_path)? else {
        return Ok(());
    };
    let document = Document::read(settings_path)?;
    document
        .target
        .check_target(backup.resolved_path.as_deref())?;
    if !document.existed() {
        fs::remove_file(backup_path)?;
        return Ok(());
    }
    let mut settings = document.values.clone();
    for key in KEYS.into_iter().chain([NO_PROXY_KEY]) {
        if applied_value(key, settings.get(key), &backup.proxy_urls) {
            settings.remove(key);
            if let Some(value) = backup.settings.get(key) {
                settings.insert(key.into(), value.clone());
            }
        }
    }
    document.save(settings_path, &settings, !backup.existed)?;
    fs::remove_file(backup_path)?;
    Ok(())
}

pub fn clear_proxy_settings() -> Result<()> {
    clear_proxy_settings_at(&path()?, &backup_path()?)
}

pub fn settings_match(proxy_url: &str) -> Result<bool> {
    let settings = Document::read(&path()?)?.values;
    Ok(
        settings.get(KEYS[0]) == Some(&Value::String(proxy_url.into()))
            && settings.get(KEYS[1]) == Some(&Value::String(proxy_url.into()))
            && settings.get(KEYS[2]) == Some(&Value::String("on".into()))
            && settings.get(KEYS[3]) == Some(&Value::Bool(true))
            && settings.get(KEYS[4]) == Some(&Value::Bool(true))
            && !settings.contains_key(NO_PROXY_KEY),
    )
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

    #[cfg(unix)]
    #[test]
    fn linked_settings_survive_takeover_and_retry_after_target_returns() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let target = dir.path().join("shared.json");
        let backup = dir.path().join("backup.json");
        let original = fixture(&target);
        std::os::unix::fs::symlink("shared.json", &path).unwrap();
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        assert!(path.is_symlink());
        assert!(is_managed_settings(&read_at(&target).unwrap()));
        let pending = fs::read(&backup).unwrap();
        let saved = dir.path().join("saved.json");
        fs::rename(&target, &saved).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        assert!(path.is_symlink());
        fs::rename(&saved, &target).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert!(path.is_symlink());
        assert_eq!(read_at(&target).unwrap(), original);
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[test]
    fn restore_waits_for_a_linked_profile_directory_to_return() {
        let dir = tempfile::tempdir().unwrap();
        let user = dir.path().join("User");
        let original = dir.path().join("original");
        let offline = dir.path().join("offline");
        let backup = dir.path().join("backup.json");
        let path = user.join("settings.json");
        let expected = fixture(&original.join("settings.json"));
        std::os::unix::fs::symlink(&original, &user).unwrap();
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let pending = fs::read(&backup).unwrap();
        fs::rename(&original, &offline).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        assert!(!original.exists());
        fs::rename(&offline, &original).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert!(user.is_symlink());
        assert_eq!(read_at(&path).unwrap(), expected);
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[test]
    fn settings_restore_does_not_replace_or_remove_a_new_link() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let target = dir.path().join("shared.json");
        let original = dir.path().join("original.json");
        let backup = dir.path().join("backup.json");
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let pending = fs::read(&backup).unwrap();
        let applied = fs::read(&path).unwrap();
        fs::rename(&path, &original).unwrap();
        fs::write(&target, &applied).unwrap();
        std::os::unix::fs::symlink("shared.json", &path).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert!(write_proxy_settings_at(&path, &backup, "http://127.0.0.1:9876").is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        assert!(path.is_symlink());
        assert_eq!(fs::read(&target).unwrap(), applied);
        fs::remove_file(&path).unwrap();
        fs::rename(&original, &path).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert!(!path.exists());
        assert!(!backup.exists());
    }

    #[cfg(unix)]
    #[test]
    fn settings_restore_can_retry_after_a_path_lookup_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        let saved = dir.path().join("saved.json");
        let original = fixture(&path);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let pending = fs::read(&backup).unwrap();
        fs::rename(&path, &saved).unwrap();
        std::os::unix::fs::symlink("settings.json", &path).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        fs::rename(&saved, &path).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(read_at(&path).unwrap(), original);
        assert!(!backup.exists());
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn switching_profiles_cannot_redirect_a_pending_settings_restore() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("profile");
        let path = link.join("User/settings.json");
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        let backup = dir.path().join("backup.json");
        let original = fixture(&first.join("User/settings.json"));
        fs::create_dir_all(second.join("User")).unwrap();
        crate::local_app::select_profile(&link, &first);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let pending = fs::read(&backup).unwrap();
        let applied = fs::read(&path).unwrap();
        crate::local_app::select_profile(&link, &second);
        fs::write(&path, &applied).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert!(write_proxy_settings_at(&path, &backup, "http://127.0.0.1:9876").is_err());
        assert_eq!(fs::read(&path).unwrap(), applied);
        fs::remove_file(&path).unwrap();
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert!(!path.exists());
        assert_eq!(fs::read(&backup).unwrap(), pending);
        crate::local_app::select_profile(&link, &first);
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(read_at(&path).unwrap(), original);
        assert!(!backup.exists());
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn replacing_a_regular_directory_with_a_link_cannot_redirect_restore() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let root = dir.path().canonicalize().unwrap();
        #[cfg(windows)]
        let root = dir.path();
        let user = root.join("User");
        let original = root.join("original");
        let second = root.join("second");
        let path = user.join("settings.json");
        let backup = root.join("backup.json");
        let expected = fixture(&path);
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        fs::rename(&user, &original).unwrap();
        fs::create_dir(&second).unwrap();
        crate::local_app::select_profile(&user, &second);
        assert!(clear_proxy_settings_at(&path, &backup).is_err());
        assert!(backup.exists());
        #[cfg(unix)]
        fs::remove_file(&user).unwrap();
        #[cfg(windows)]
        fs::remove_dir(&user).unwrap();
        fs::rename(&original, &user).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(read_at(&path).unwrap(), expected);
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
    fn clearing_does_not_delete_a_users_empty_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let replacement = "\u{feff}{\r\n}\r\n";
        fs::write(&path, replacement).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), replacement);
        assert!(!backup.exists());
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

    #[test]
    fn takeover_keeps_jsonc_comments_and_unrelated_values_verbatim() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        let custom = concat!(
            "    // 中文注释，字符串里的逗号和括号不是语法\r\n",
            "    \"z\": [ \"}, //\", 2.00, {\"http.proxy\":\"nested\"} ],\r\n",
            "    \"a\": true, /* retain */\r\n"
        );
        let original =
            format!("{{\r\n{custom}    \"http.proxy\": \"http://old.invalid\", // proxy\r\n}}\r\n");
        fs::write(&path, &original).unwrap();
        for port in [4321, 9876] {
            write_proxy_settings_at(&path, &backup, &format!("http://127.0.0.1:{port}")).unwrap();
            let text = fs::read_to_string(&path).unwrap();
            assert!(text.contains(custom) && text.contains("// proxy\r\n"));
            assert!(!fs::read_to_string(&backup).unwrap().contains("nested"));
        }
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }

    #[test]
    fn clearing_after_a_user_replaces_the_document_does_not_reformat_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").unwrap();
        let edited = "{\n // mine\n \"http.proxy\": \"http://mine.invalid\", \"a\": 12.3450,\n}\n";
        fs::write(&path, edited).unwrap();
        clear_proxy_settings_at(&path, &backup).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), edited);
    }

    #[test]
    fn ambiguous_managed_keys_are_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        let original = r#"{"http.proxy":"first","http\u002eproxy":"second"}"#;
        fs::write(&path, original).unwrap();
        assert!(write_proxy_settings_at(&path, &backup, "http://127.0.0.1:4321").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert!(!backup.exists());
    }

    #[test]
    fn no_proxy_restores_in_any_position_and_keeps_the_users_comments() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let backup = dir.path().join("backup.json");
        for index in 0..=3 {
            for trailing in ["", ","] {
                let mut fields = vec![
                    r#""one": [2,3]"#,
                    r#""http.proxy":"http://old.invalid""#,
                    r#""two": {"nested":"a,b"}"#,
                ];
                fields.insert(index, r#""http.noProxy": ["foo","中文"]"#);
                let original = format!(
                    "{{\n  {}{} // end\n}}",
                    fields.join(" /* , */,\n  "),
                    trailing
                );
                fs::write(&path, &original).unwrap();
                let expected = read_at(&path).unwrap();
                write_proxy_settings_at(&path, &backup, "http://127.0.0.1:5100").unwrap();
                let applied = read_at(&path).unwrap();
                assert!(!applied.contains_key(NO_PROXY_KEY));
                assert!(is_managed_settings(&applied));
                clear_proxy_settings_at(&path, &backup).unwrap();
                assert_eq!(read_at(&path).unwrap(), expected);
                let actual = fs::read_to_string(&path).unwrap();
                assert_eq!(actual.matches("/* , */").count(), 3, "{actual}");
                assert!(actual.contains("// end"));
            }
        }
    }
}
