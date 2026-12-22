//! CLI coverage for explicit benchmark checkout selection.

use std::{fs, path::Path, process::Command};

const BENCHMARK: &str = env!("CARGO_BIN_EXE_semble-benchmark");

fn run_fixture(root: &Path, overrides: &[&str]) -> std::process::Output {
    let cases = root.join("cases");
    fs::create_dir_all(&cases).unwrap();
    let suite = serde_json::json!({
        "name": "tiny", "repository": root.join("absent-local-repository"), "commit": "0".repeat(40),
        "queries": [{"id":"q", "query":"find x", "literal_query":"fn x", "symbol_query":"x",
                     "expected":[{"path":"lib.rs","line":1}]}]
    });
    fs::write(cases.join("tiny.json"), suite.to_string()).unwrap();
    let mut command = Command::new(BENCHMARK);
    command
        .current_dir(root)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args([
            "--semble-only",
            "--cases-dir",
            "cases",
            "--sources-dir",
            "managed",
        ]);
    for source in overrides {
        command.args(["--source", source]);
    }
    command.output().unwrap()
}

#[test]
fn unknown_source_fails_before_managed_checkout_or_known_override() {
    for sources in [&["tniy=unused"][..], &["tiny=absent", "tniy=unused"]] {
        let dir = tempfile::tempdir().unwrap();
        let output = run_fixture(dir.path(), sources);
        let error = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success());
        assert!(
            error.contains("unknown --source suite") && error.contains("tniy"),
            "{error}"
        );
        assert!(error.contains("tiny"), "{error}");
        assert!(!dir.path().join("managed").exists());
    }
}

#[test]
fn valid_name_still_verifies_its_explicit_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let output = run_fixture(dir.path(), &["tiny=absent"]);
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success());
    assert!(
        error.contains("absent is not a readable Git checkout"),
        "{error}"
    );
}
