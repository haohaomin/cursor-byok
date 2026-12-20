//! Local-only CLI checks for the exact-checkout contract.
use std::{fs, path::Path, process::Command};

fn git(dir: &Path, args: &[&str]) -> String {
    let result = Command::new("git")
        .current_dir(dir)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout).unwrap().trim().into()
}

#[test]
fn source_must_be_a_worktree_root_not_just_somewhere_git_finds_the_pinned_head() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    git(root, &["init", "-q", "repo"]);
    let repo = root.join("repo");
    fs::create_dir(repo.join("subdir")).unwrap();
    fs::write(repo.join("source.rs"), "fn source() {}\n").unwrap();
    git(&repo, &["add", "source.rs"]);
    git(&repo, &["commit", "-qm", "fixture"]);
    let head = git(&repo, &["rev-parse", "HEAD"]);
    git(
        root,
        &["clone", "-q", "--local", "--bare", "repo", "bare.git"],
    );
    git(
        &repo,
        &["worktree", "add", "-q", "--detach", "../linked", &head],
    );
    fs::create_dir(root.join("cases")).unwrap();
    let suite = serde_json::json!({
        "name":"fixture","commit":head,"repository":"absent-local-only",
        "queries":[{"id":"q","query":"source","literal_query":"fn source","symbol_query":"source",
                    "expected":[{"path":"source.rs","line":1}]}]
    });
    fs::write(root.join("cases/q.json"), suite.to_string()).unwrap();
    // Stop accepted sources before any model or vendor work.
    fs::write(root.join("cache-is-a-file"), "fixture").unwrap();
    for (source, is_root) in [
        ("repo/subdir", false),
        ("bare.git", false),
        ("repo", true),
        ("linked", true),
    ] {
        let result = Command::new(env!("CARGO_BIN_EXE_semble-benchmark"))
            .current_dir(root)
            .env("GIT_ALLOW_PROTOCOL", "file")
            .args([
                "--cases-dir",
                "cases",
                "--source",
                &format!("fixture={source}"),
                "--semble-only",
                "--cache-dir",
                "cache-is-a-file",
            ])
            .output()
            .unwrap();
        assert!(!result.status.success());
        let error = String::from_utf8_lossy(&result.stderr);
        if is_root {
            assert!(
                error.contains("create cache directory"),
                "{source}: {error}"
            );
        } else {
            assert!(
                error.contains("worktree root") && error.contains(source),
                "{source}: {error}"
            );
        }
    }
}
