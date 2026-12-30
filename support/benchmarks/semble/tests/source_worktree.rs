//! The benchmark must compare the pinned source, not edits in a local checkout.
use std::{fs, path::Path, process::Command};

fn git(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "-c",
            "commit.gpgSign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn check_source(change: &str, override_source: bool) {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path();
    let managed = root.join("managed");
    let source = if override_source {
        root.join("input")
    } else {
        managed.join("fixture")
    };
    fs::create_dir_all(&source).unwrap();
    git(&source, &["init", "-q", "--template="]);
    let tracked = source.join("file.rs");
    fs::write(&tracked, "fn original() {}\n").unwrap();
    // Compare the exact bytes of both checkouts regardless of core.autocrlf.
    fs::write(source.join(".gitattributes"), "file.rs text eol=lf\n").unwrap();
    fs::write(source.join(".gitignore"), "local-cache/\n").unwrap();
    git(&source, &["add", ".gitattributes", ".gitignore", "file.rs"]);
    git(&source, &["commit", "-qm", "fixture"]);
    let commit = git(&source, &["rev-parse", "HEAD"]);
    git(&source, &["config", "status.showUntrackedFiles", "no"]);

    match change {
        "staged" | "unstaged" => {
            fs::write(&tracked, "fn edited() {}\n").unwrap();
            if change == "staged" {
                git(&source, &["add", "file.rs"]);
            }
        }
        "untracked" => fs::write(source.join("extra.rs"), "fn added() {}\n").unwrap(),
        "ignored" => {
            fs::create_dir(source.join("local-cache")).unwrap();
            fs::write(source.join("local-cache/cached.rs"), "fn cached() {}\n").unwrap();
        }
        "clean" => {}
        _ => unreachable!(),
    }
    let before = git(&source, &["status", "--porcelain=v1", "-uall"]);
    let cases = root.join("cases");
    fs::create_dir(&cases).unwrap();
    let suite = serde_json::json!({
        "name":"fixture", "repository": source, "commit":commit,
        "queries":[{ "id":"q", "query":"original function", "literal_query":"fn original",
                     "symbol_query":"original", "expected":[{"path":"file.rs","line":1}]}]
    });
    fs::write(cases.join("fixture.json"), suite.to_string()).unwrap();
    let competitor = root.join("competitor");
    // Stop clean controls after both sources are ready, before looking up any model.
    let cache = root.join("not-a-directory");
    fs::write(&cache, []).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_semble-benchmark"));
    cmd.arg("--cases-dir")
        .arg(cases)
        .arg("--sources-dir")
        .arg(managed)
        .arg("--codegraph-sources-dir")
        .arg(&competitor)
        .arg("--cache-dir")
        .arg(cache);
    if override_source {
        cmd.arg("--source")
            .arg(format!("fixture={}", source.display()));
    }
    let output = cmd.output().unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    if matches!(change, "clean" | "ignored") {
        assert!(stderr.contains("create cache directory"), "{stderr}");
        assert_eq!(
            fs::read(competitor.join("fixture/file.rs")).unwrap(),
            fs::read(&tracked).unwrap()
        );
    } else {
        assert!(stderr.contains("not clean"), "{change}: {stderr}");
        assert!(!competitor.exists());
    }
    assert_eq!(git(&source, &["status", "--porcelain=v1", "-uall"]), before);
    assert_eq!(git(&source, &["rev-parse", "HEAD"]), commit);
}

#[test]
fn explicit_source_rejects_staged_unstaged_and_untracked_edits_but_accepts_ignored_files() {
    for change in ["clean", "ignored", "unstaged", "staged", "untracked"] {
        check_source(change, true);
    }
}

#[test]
fn existing_managed_checkout_cannot_supply_locally_modified_inputs_either() {
    check_source("clean", false);
    check_source("unstaged", false);
}
