use super::*;
use serde_json::json;

pub(crate) fn plugin(directory: &Path, id: &str, name: &str) {
    fs::create_dir_all(directory).unwrap();
    fs::write(directory.join("plugin.json"), json!({"apiVersion":2,"id":id,"name":name,"version":"0.1.0","entry":"main.ts","icon":"icon.svg"}).to_string()).unwrap();
    fs::write(
        directory.join("icon.svg"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    )
    .unwrap();
    fs::write(directory.join("main.ts"), format!(r#"import {{ defineProviderPlugin }} from "cursor-byok:plugin";
export default defineProviderPlugin({{ providers: [{{ id: "test", displayName: "{name}", providerType: "openai", async invoke() {{ return {{status:"completed"}}; }} }}] }});
"#)).unwrap();
}
fn deno() -> PathBuf {
    std::env::var_os("DENO_TEST_EXECUTABLE")
        .expect("set DENO_TEST_EXECUTABLE")
        .into()
}
async fn pending(root: &Path, source: &Path, replace: bool) -> PendingInstall {
    let loader = PluginDefinitionLoader::for_test(&root.join("sdk")).unwrap();
    match prepare(
        &root.join("installed"),
        &loader,
        "99.0.0",
        source,
        &deno(),
        replace.then_some("dev.install"),
    )
    .await
    .unwrap()
    {
        PrepareOutcome::Pending(pending) => pending,
        _ => panic!("expected prepared snapshot"),
    }
}
fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let a = root.join("a");
    let b = root.join("b");
    plugin(&a, "dev.install", "A");
    plugin(&b, "dev.install", "B");
    (dir, root, a, b)
}
fn installed_name(root: &Path) -> String {
    read_manifest(&root.join("installed/dev.install"))
        .unwrap()
        .name
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn interleaved_preparations_commit_only_their_own_validated_copy() {
    let (_dir, root, a, b) = fixture();
    let first = pending(&root, &a, false).await;
    let second = pending(&root, &b, false).await;
    first.commit().unwrap();
    assert_eq!(installed_name(&root), "A");
    assert!(
        second.commit().is_err(),
        "another install needs replacement confirmation"
    );
    assert_eq!(installed_name(&root), "A");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn cancelling_one_preparation_keeps_the_other_snapshot() {
    let (_dir, root, a, b) = fixture();
    let first = pending(&root, &a, false).await;
    let second = pending(&root, &b, false).await;
    drop(first);
    second.commit().unwrap();
    assert_eq!(installed_name(&root), "B");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn invalid_replacement_and_failed_commit_keep_the_installed_plugin() {
    let (_dir, root, a, b) = fixture();
    pending(&root, &a, false).await.commit().unwrap();
    let loader = PluginDefinitionLoader::for_test(&root.join("sdk")).unwrap();
    fs::write(b.join("main.ts"), "throw new Error('invalid replacement')").unwrap();
    assert!(prepare(
        &root.join("installed"),
        &loader,
        "99.0.0",
        &b,
        &deno(),
        Some("dev.install")
    )
    .await
    .is_err());
    assert_eq!(installed_name(&root), "A");
    plugin(&b, "dev.install", "B");
    let replacement = pending(&root, &b, true).await;
    fs::remove_dir_all(replacement.staging.path()).unwrap();
    assert!(replacement.commit().is_err());
    assert_eq!(installed_name(&root), "A");
    assert_eq!(fs::read_dir(root.join("installed")).unwrap().count(), 1);
}

#[tokio::test]
async fn rejects_builtin_ids_and_old_plugin_api_before_evaluation() {
    let (_dir, root, a, _) = fixture();
    let loader = PluginDefinitionLoader::for_test(&root.join("sdk")).unwrap();
    for id in ["codex-auth", "dev.cursorbyok.examples.codex-auth"] {
        plugin(&a, id, "Builtin");
        let result = prepare(
            &root.join("installed"),
            &loader,
            "99.0.0",
            &a,
            Path::new("not-executed"),
            Some(id),
        )
        .await;
        assert!(matches!(result,Err(Error::Config(message)) if message.contains("built in")));
    }
    plugin(&a, "dev.install", "Old");
    let manifest = a.join("plugin.json");
    let mut value: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    value["apiVersion"] = json!(1);
    fs::write(manifest, value.to_string()).unwrap();
    assert!(prepare(
        &root.join("installed"),
        &loader,
        "99.0.0",
        &a,
        Path::new("not-executed"),
        None
    )
    .await
    .is_err());
}

#[test]
fn snapshot_bounds_file_bytes_and_empty_directories() {
    let (_dir, root, a, _) = fixture();
    fs::File::create(a.join("large"))
        .unwrap()
        .set_len(32 * 1024 * 1024 + 1)
        .unwrap();
    let target = tempfile::tempdir_in(&root).unwrap();
    assert!(copy::snapshot(&a, target.path()).is_err());
    fs::remove_file(a.join("large")).unwrap();
    for i in 0..513 {
        fs::create_dir(a.join(format!("dir-{i}"))).unwrap();
    }
    let target = tempfile::tempdir_in(&root).unwrap();
    assert!(copy::snapshot(&a, target.path()).is_err());
}

#[cfg(unix)]
#[test]
fn snapshot_flattens_internal_links_but_rejects_escape_and_cycles() {
    use std::os::unix::fs::symlink;
    let (_dir, root, a, _) = fixture();
    symlink(a.join("main.ts"), a.join("linked.ts")).unwrap();
    let target = tempfile::tempdir_in(&root).unwrap();
    copy::snapshot(&a, target.path()).unwrap();
    assert!(!fs::symlink_metadata(target.path().join("linked.ts"))
        .unwrap()
        .file_type()
        .is_symlink());
    symlink(&root, a.join("escape")).unwrap();
    assert!(copy::snapshot(&a, tempfile::tempdir_in(&root).unwrap().path()).is_err());
    fs::remove_file(a.join("escape")).unwrap();
    symlink(&a, a.join("cycle")).unwrap();
    assert!(copy::snapshot(&a, tempfile::tempdir_in(&root).unwrap().path()).is_err());
    fs::remove_file(a.join("cycle")).unwrap();
    fs::remove_file(a.join("plugin.json")).unwrap();
    symlink(root.join("b/plugin.json"), a.join("plugin.json")).unwrap();
    assert!(read_manifest(&a).is_err());
}
