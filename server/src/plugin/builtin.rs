//! Pre-installs bundled built-in plugins into the user's installed directory.
use std::path::Path;

use super::definition::write_if_changed;
use crate::Result;

/// 随二进制打包的内置插件文件;发布构建没有源码目录,靠这里预装。
const CODEX_AUTH: &[(&str, &str)] = &[
    (
        "plugin.json",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/plugin.json"
        )),
    ),
    (
        "main.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/main.ts"
        )),
    ),
    (
        "provider.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/provider.ts"
        )),
    ),
    (
        "models.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/models.ts"
        )),
    ),
    (
        "oauth.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/oauth.ts"
        )),
    ),
    (
        "resources.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/resources.ts"
        )),
    ),
    (
        "credentials.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/credentials.ts"
        )),
    ),
    (
        "assets/codex.svg",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/codex-auth/assets/codex.svg"
        )),
    ),
];

const GROK_AUTH: &[(&str, &str)] = &[
    (
        "plugin.json",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/plugin.json"
        )),
    ),
    (
        "main.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/main.ts"
        )),
    ),
    (
        "provider.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/provider.ts"
        )),
    ),
    (
        "models.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/models.ts"
        )),
    ),
    (
        "oauth.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/oauth.ts"
        )),
    ),
    (
        "resources.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/resources.ts"
        )),
    ),
    (
        "assets/grok.svg",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/grok-auth/assets/grok.svg"
        )),
    ),
];

pub(super) const ANTIGRAVITY_AUTH: &[(&str, &str)] = &[
    (
        "plugin.json",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/plugin.json"
        )),
    ),
    (
        "main.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/main.ts"
        )),
    ),
    (
        "provider.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/provider.ts"
        )),
    ),
    (
        "tool_schema.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/tool_schema.ts"
        )),
    ),
    (
        "models.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/models.ts"
        )),
    ),
    (
        "oauth.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/oauth.ts"
        )),
    ),
    (
        "google_oauth.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/google_oauth.ts"
        )),
    ),
    (
        "resources.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/resources.ts"
        )),
    ),
    (
        "quota_retry.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/quota_retry.ts"
        )),
    ),
    (
        "quota.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/quota.ts"
        )),
    ),
    (
        "credentials.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/credentials.ts"
        )),
    ),
    (
        "assets/antigravity.svg",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/antigravity-auth/assets/antigravity.svg"
        )),
    ),
];

const COPILOT_AUTH: &[(&str, &str)] = &[
    (
        "plugin.json",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/plugin.json"
        )),
    ),
    (
        "main.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/main.ts"
        )),
    ),
    (
        "constants.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/constants.ts"
        )),
    ),
    (
        "provider.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/provider.ts"
        )),
    ),
    (
        "models.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/models.ts"
        )),
    ),
    (
        "oauth.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/oauth.ts"
        )),
    ),
    (
        "resources.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/resources.ts"
        )),
    ),
    (
        "token.ts",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/token.ts"
        )),
    ),
    (
        "assets/copilot.svg",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/plugins/build-in/copilot-auth/assets/copilot.svg"
        )),
    ),
];

pub(super) const CODEBUDDY_AUTH: &[(&str, &str)] = &[
    (
        "assets/codebuddy.svg",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/assets/codebuddy.svg"),
    ),
    (
        "checkin.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/checkin.ts"),
    ),
    (
        "constants.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/constants.ts"),
    ),
    (
        "credentials.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/credentials.ts"),
    ),
    (
        "http.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/http.ts"),
    ),
    (
        "import.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/import.ts"),
    ),
    (
        "main.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/main.ts"),
    ),
    (
        "models.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/models.ts"),
    ),
    (
        "oauth.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/oauth.ts"),
    ),
    (
        "parsing.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/parsing.ts"),
    ),
    (
        "plugin.json",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/plugin.json"),
    ),
    (
        "profile.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/profile.ts"),
    ),
    (
        "provider.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/provider.ts"),
    ),
    (
        "quota.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/quota.ts"),
    ),
    (
        "resources.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/resources.ts"),
    ),
    (
        "types.ts",
        include_str!("../../plugins/build-in/codebuddy-cn-auth/types.ts"),
    ),
];

const PLUGINS: &[(&str, &[(&str, &str)])] = &[
    ("codex-auth", CODEX_AUTH),
    ("grok-auth", GROK_AUTH),
    ("antigravity-auth", ANTIGRAVITY_AUTH),
    ("copilot-auth", COPILOT_AUTH),
    ("codebuddy-cn-auth", CODEBUDDY_AUTH),
];

pub(super) fn is_reserved_plugin(id: &str) -> bool {
    PLUGINS.iter().any(|(directory, files)| {
        *directory == id
            || files
                .iter()
                .find(|(name, _)| *name == "plugin.json")
                .and_then(|(_, text)| serde_json::from_str::<serde_json::Value>(text).ok())
                .and_then(|manifest| manifest["id"].as_str().map(str::to_owned))
                .is_some_and(|builtin_id| builtin_id == id)
    })
}

/// 把内置插件预装到 installed 目录。manifest 的 version 是缓存键:
/// 版本一致时零写盘;版本变化时整目录同步并清理旧版本残留文件。
pub(super) fn install(installed: &Path) -> Result<()> {
    for (name, files) in PLUGINS {
        let directory = installed.join(name);
        if disk_version(&directory) == Some(embedded_version(files)?) {
            continue;
        }
        write_plugin(&directory, files)?;
    }
    Ok(())
}

fn embedded_version(files: &[(&str, &str)]) -> Result<String> {
    let manifest = files
        .iter()
        .find(|(name, _)| *name == "plugin.json")
        .map(|(_, content)| *content)
        .expect("built-in plugin bundles plugin.json");
    let value: serde_json::Value = serde_json::from_str(manifest)?;
    value
        .get("version")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| crate::Error::Config("built-in plugin manifest requires version".into()))
}

fn disk_version(directory: &Path) -> Option<String> {
    let manifest = std::fs::read_to_string(directory.join("plugin.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&manifest).ok()?;
    Some(value.get("version")?.as_str()?.to_owned())
}

fn write_plugin(directory: &Path, files: &[(&str, &str)]) -> Result<()> {
    for (relative, content) in files {
        let path = directory.join(relative);
        let parent = path.parent().expect("plugin file path has a parent");
        std::fs::create_dir_all(parent)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
        }
        write_if_changed(&path, content)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    prune_unknown_files(directory, directory, files)?;
    Ok(())
}

/// 删除插件目录中不在嵌入清单里的文件与空目录(旧版本残留)。
fn prune_unknown_files(root: &Path, directory: &Path, files: &[(&str, &str)]) -> Result<()> {
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            prune_unknown_files(root, &path, files)?;
            if std::fs::read_dir(&path)?.next().is_none() {
                std::fs::remove_dir(&path)?;
            }
            continue;
        }
        let known = files
            .iter()
            .any(|(relative, _)| root.join(relative) == path);
        if !known {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires DENO_TEST_EXECUTABLE"]
    async fn installed_bundles_load_without_the_source_tree_after_install_and_upgrade() {
        let executable = std::path::PathBuf::from(
            std::env::var_os("DENO_TEST_EXECUTABLE").expect("set DENO_TEST_EXECUTABLE"),
        );
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().canonicalize().unwrap();
        // Read only installed/, like release builds, and use the actual standalone
        // host version so a desktop-only minimum cannot silently hide a bundle.
        let catalog = super::super::catalog::PluginCatalog::for_test_version(
            root.clone(),
            env!("CARGO_PKG_VERSION"),
        );
        for upgrade in [false, true] {
            if upgrade {
                let google = root.join("installed/antigravity-auth");
                let path = google.join("plugin.json");
                let mut manifest: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                manifest["version"] = serde_json::json!("0.0.1");
                std::fs::write(path, manifest.to_string()).unwrap();
                std::fs::remove_file(google.join("quota_retry.ts")).unwrap();
                std::fs::remove_file(google.join("quota.ts")).unwrap();
                std::fs::remove_file(google.join("tool_schema.ts")).unwrap();
                // Reproduce the pre-publication CodeBuddy bundle already on disk.
                let path = root.join("installed/codebuddy-cn-auth/plugin.json");
                let mut manifest: serde_json::Value =
                    serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                manifest["version"] = serde_json::json!("0.1.0");
                manifest["minAppVersion"] = serde_json::json!("1.2.49");
                manifest
                    .as_object_mut()
                    .unwrap()
                    .remove("requiredCapabilities");
                std::fs::write(path, manifest.to_string()).unwrap();
            }
            catalog.prepare().unwrap();
            let entries = catalog.entries(&executable).await;
            assert_eq!(
                entries.len(),
                PLUGINS.len(),
                "all bundled module graphs must load; upgrade={upgrade}; loaded={:?}",
                entries
                    .iter()
                    .map(|entry| &entry.manifest.id)
                    .collect::<Vec<_>>()
            );
            assert!(
                entries
                    .iter()
                    .any(|entry| entry.manifest.id == "dev.cursorbyok.plugins.codebuddy-cn-auth"),
                "CodeBuddy must load independently of the bundle table length"
            );
            assert!(entries
                .iter()
                .all(|entry| entry.directory.starts_with(root.join("installed"))));
        }
    }

    fn embedded_main() -> &'static str {
        CODEX_AUTH
            .iter()
            .find(|(name, _)| *name == "main.ts")
            .unwrap()
            .1
    }

    #[test]
    fn installed_provider_and_quota_modules_refresh_from_previous_bundle_versions() {
        let root = tempfile::tempdir().unwrap();
        let previous = [
            ("antigravity-auth", "0.1.18", "models.ts"),
            ("antigravity-auth", "0.1.18", "provider.ts"),
            ("antigravity-auth", "0.1.18", "quota.ts"),
            ("antigravity-auth", "0.1.18", "tool_schema.ts"),
            ("antigravity-auth", "0.1.18", "resources.ts"),
            ("antigravity-auth", "0.1.18", "quota_retry.ts"),
            ("codebuddy-cn-auth", "0.1.1", "resources.ts"),
            ("codex-auth", "0.1.15", "resources.ts"),
            ("codex-auth", "0.1.15", "provider.ts"),
            ("copilot-auth", "0.1.1", "resources.ts"),
            ("copilot-auth", "0.1.1", "provider.ts"),
            ("grok-auth", "0.1.9", "resources.ts"),
        ];
        for (plugin, version, module) in previous {
            let dir = root.path().join(plugin);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("plugin.json"),
                serde_json::json!({"version":version}).to_string(),
            )
            .unwrap();
            std::fs::write(dir.join(module), "// previous bundle").unwrap();
        }
        install(root.path()).unwrap();
        let stale: Vec<_> = previous
            .into_iter()
            .filter(|(plugin, _, module)| {
                let files = PLUGINS.iter().find(|(name, _)| name == plugin).unwrap().1;
                let expected = files.iter().find(|(name, _)| name == module).unwrap().1;
                std::fs::read_to_string(root.path().join(plugin).join(module)).unwrap() != expected
            })
            .collect();
        assert!(
            stale.is_empty(),
            "installed modules did not refresh: {stale:?}"
        );
    }

    #[test]
    fn install_is_version_gated_and_syncs_on_version_change() {
        let root = tempfile::tempdir().unwrap();
        let plugin = root.path().join("codex-auth");

        install(root.path()).unwrap();
        assert_eq!(
            std::fs::read_to_string(plugin.join("main.ts")).unwrap(),
            embedded_main()
        );
        assert!(root
            .path()
            .join("antigravity-auth/assets/antigravity.svg")
            .is_file());

        // 版本一致:本地改动与额外文件保持原样,不发生任何写盘。
        std::fs::write(plugin.join("main.ts"), "edited").unwrap();
        std::fs::write(plugin.join("stale.ts"), "extra").unwrap();
        install(root.path()).unwrap();
        assert_eq!(
            std::fs::read_to_string(plugin.join("main.ts")).unwrap(),
            "edited"
        );
        assert!(plugin.join("stale.ts").exists());

        // 版本变化:整目录同步回嵌入内容并清理残留。
        let manifest = std::fs::read_to_string(plugin.join("plugin.json")).unwrap();
        let mut value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        value["version"] = serde_json::Value::String("0.0.1".into());
        std::fs::write(plugin.join("plugin.json"), value.to_string()).unwrap();
        install(root.path()).unwrap();
        assert_eq!(
            std::fs::read_to_string(plugin.join("main.ts")).unwrap(),
            embedded_main()
        );
        assert!(!plugin.join("stale.ts").exists());
    }
}
