//! A dual benchmark needs the same source tree in both worktrees.
use std::{fs, path::Path, process::Command};

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
        ])
        .current_dir(dir)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

fn run(root: &Path, target: &str, single: bool) -> String {
    let mut command = Command::new(env!("CARGO_BIN_EXE_semble-benchmark"));
    command
        .current_dir(root)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args([
            "--cases-dir",
            "cases",
            "--source",
            "tiny=repo",
            "--sources-dir",
            "unused-sources",
            "--codegraph-sources-dir",
            target,
            "--cache-dir",
            "blocked-cache",
        ]);
    if single {
        command.arg("--semble-only");
    }
    let output = command.output().unwrap();
    assert!(!output.status.success());
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn dual_benchmark_rejects_skipped_files_before_preparing_a_full_competitor_checkout() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    git(root, &["init", "-q", "repo"]);
    let repo = root.join("repo");
    for d in ["kept", "other"] {
        fs::create_dir(repo.join(d)).unwrap();
        fs::write(repo.join(d).join("lib.rs"), format!("fn {d}() {{}}\n")).unwrap();
    }
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "fixture"]);
    let head = git(&repo, &["rev-parse", "HEAD"]);
    fs::create_dir(root.join("cases")).unwrap();
    let suite = serde_json::json!({
        "name":"tiny","commit":head,"repository":"local-only",
        "queries":[{"id":"q","query":"kept","literal_query":"fn kept","symbol_query":"kept",
                    "expected":[{"path":"kept/lib.rs","line":1}]}]
    });
    fs::write(root.join("cases/tiny.json"), suite.to_string()).unwrap();
    // Stop actual CLI after its source preparation, before any model access.
    fs::write(root.join("blocked-cache"), "fixture").unwrap();
    git(&repo, &["sparse-checkout", "init", "--cone"]);
    git(&repo, &["sparse-checkout", "set", "kept"]);
    assert_eq!(git(&repo, &["status", "--porcelain"]), "");
    assert!(!repo.join("other/lib.rs").exists());
    assert!(run(root, "skip-single", true).contains("create cache directory"));

    let partial = run(root, "partial", false);
    let competitor_has_other = root.join("partial/tiny/other/lib.rs").exists();
    assert!(
        partial.contains("skip-worktree") && !competitor_has_other,
        "Semble has other/lib.rs=false; competitor has other/lib.rs={competitor_has_other}; {partial}"
    );

    // A sparse configuration that actually materializes every file is fine.
    git(&repo, &["sparse-checkout", "set", "kept", "other"]);
    assert!(repo.join("other/lib.rs").is_file());
    let full = run(root, "full", false);
    assert!(full.contains("create cache directory"), "{full}");
    assert!(root.join("full/tiny/other/lib.rs").is_file());
}
