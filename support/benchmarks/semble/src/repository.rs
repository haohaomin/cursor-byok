//! Deterministic Git checkout management for version-pinned benchmark sources.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use crate::case::Suite;

pub fn resolve_sources(
    suites: &[Suite],
    root: &Path,
    overrides: &HashMap<String, PathBuf>,
) -> Result<HashMap<String, PathBuf>, String> {
    if let Some(unknown) = overrides
        .keys()
        .filter(|name| !suites.iter().any(|suite| suite.name == name.as_str()))
        .min()
    {
        let available = suites
            .iter()
            .map(|suite| suite.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "unknown --source suite {unknown:?}; available suites: {available}"
        ));
    }
    fs::create_dir_all(root)
        .map_err(|error| format!("create source directory {}: {error}", root.display()))?;
    suites
        .iter()
        .map(|suite| {
            let path = overrides
                .get(&suite.name)
                .cloned()
                .unwrap_or_else(|| root.join(&suite.name));
            if overrides.contains_key(&suite.name) {
                verify_checkout(&path, &suite.commit)?;
            } else {
                ensure_checkout(&path, suite)?;
            }
            // Semble reads this worktree; CodeGraph checks out the committed tree.
            require_clean_worktree(&path)?;
            Ok((suite.name.clone(), path))
        })
        .collect()
}

fn require_clean_worktree(path: &Path) -> Result<(), String> {
    let status = Command::new("git")
        .arg("--no-optional-locks")
        .arg("-C")
        .arg(path)
        .args([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ])
        .output()
        .map_err(|error| format!("inspect worktree {}: {error}", path.display()))?;
    if !status.status.success() {
        return Err(format!("cannot inspect worktree {}", path.display()));
    }
    if !status.stdout.is_empty() {
        return Err(format!(
            "benchmark source {} is not clean; use a clean checkout at the pinned commit",
            path.display()
        ));
    }
    Ok(())
}

pub fn prepare_competitor_sources(
    suites: &[Suite],
    sources: &HashMap<String, PathBuf>,
    root: &Path,
) -> Result<HashMap<String, PathBuf>, String> {
    fs::create_dir_all(root).map_err(|error| {
        format!(
            "create competitor source directory {}: {error}",
            root.display()
        )
    })?;
    suites
        .iter()
        .map(|suite| {
            let source = sources
                .get(&suite.name)
                .ok_or_else(|| format!("missing source path for {}", suite.name))?;
            require_full_comparison_source(source)?;
            let target = root.join(&suite.name);
            if target.exists() {
                fs::remove_dir_all(&target).map_err(|error| {
                    format!("reset competitor checkout {}: {error}", target.display())
                })?;
            }
            run(
                Command::new("git")
                    .args(["clone", "--shared", "--no-checkout"])
                    .arg(source)
                    .arg(&target),
                "clone isolated competitor checkout",
            )?;
            run(
                Command::new("git").arg("-C").arg(&target).args([
                    "checkout",
                    "--detach",
                    &suite.commit,
                ]),
                "checkout competitor commit",
            )?;
            Ok((suite.name.clone(), target))
        })
        .collect()
}

// The competitor checks out the full commit, unlike a sparse Semble worktree.
fn require_full_comparison_source(source: &Path) -> Result<(), String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(source)
        .args(["ls-files", "-t", "-z"])
        .output()
        .map_err(|error| format!("inspect comparison source {}: {error}", source.display()))?;
    if !output.status.success() {
        return Err(format!(
            "cannot inspect comparison source {}",
            source.display()
        ));
    }
    if output
        .stdout
        .split(|byte| *byte == 0)
        .any(|record| record.starts_with(b"S "))
    {
        return Err(format!(
            "comparison source {} has skip-worktree entries; use a fully populated checkout or --semble-only",
            source.display()
        ));
    }
    Ok(())
}

fn ensure_checkout(path: &Path, suite: &Suite) -> Result<(), String> {
    let newly_cloned = !path.join(".git").exists();
    if newly_cloned {
        if path.exists() {
            fs::remove_dir_all(path).map_err(|error| {
                format!("remove incomplete checkout {}: {error}", path.display())
            })?;
        }
        run(
            Command::new("git")
                .args(["clone", "--filter=blob:none", "--no-checkout"])
                .arg(&suite.repository)
                .arg(path),
            "clone repository",
        )?;
    }
    if verify_checkout(path, &suite.commit).is_ok() {
        if !newly_cloned {
            // Never re-checkout an existing worktree merely to hydrate an old cache:
            // it may belong to someone with staged, unstaged or untracked work.
            return require_managed_index(path);
        }
        // --no-checkout points HEAD at the default commit without populating files.
    } else {
        run(
            Command::new("git").arg("-C").arg(path).args([
                "fetch",
                "--depth=1",
                "origin",
                &suite.commit,
            ]),
            "fetch pinned commit",
        )?;
    }
    run(
        Command::new("git")
            .arg("-C")
            .arg(path)
            .args(["checkout", "--detach", &suite.commit]),
        "checkout pinned commit",
    )?;
    verify_checkout(path, &suite.commit)
}

fn require_managed_index(path: &Path) -> Result<(), String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(["rev-parse", "--git-path", "index"])
        .output()
        .map_err(|error| format!("locate index in {}: {error}", path.display()))?;
    if !output.status.success() {
        return Err(format!("cannot locate index in {}", path.display()));
    }
    let bytes = output.stdout.strip_suffix(b"\n").unwrap_or(&output.stdout);
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    #[cfg(unix)]
    let index = {
        use std::os::unix::ffi::OsStrExt;
        Path::new(std::ffi::OsStr::from_bytes(bytes))
    };
    #[cfg(not(unix))]
    let index = Path::new(
        std::str::from_utf8(bytes)
            .map_err(|error| format!("read index path for {}: {error}", path.display()))?,
    );
    if !path.join(index).is_file() {
        return Err(format!(
            "checkout {} has no Git index; use a fresh --sources-dir; existing files were not changed",
            path.display()
        ));
    }
    Ok(())
}

fn verify_checkout(path: &Path, expected: &str) -> Result<(), String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(path)
        .args([
            "rev-parse",
            "--is-inside-work-tree",
            "--show-prefix",
            "HEAD",
        ])
        .output()
        .map_err(|error| format!("inspect checkout {}: {error}", path.display()))?;
    if !output.status.success() {
        return Err(format!("{} is not a readable Git checkout", path.display()));
    }
    let metadata = String::from_utf8_lossy(&output.stdout);
    let mut lines = metadata.lines();
    // Git also resolves HEAD inside a nested directory or a bare repository.
    if lines.next() != Some("true") || lines.next() != Some("") {
        return Err(format!("{} is not a Git worktree root", path.display()));
    }
    let actual = lines.next().unwrap_or_default();
    if actual != expected {
        return Err(format!(
            "checkout {} is at {actual}, expected {expected}",
            path.display()
        ));
    }
    Ok(())
}

fn run(command: &mut Command, action: &str) -> Result<(), String> {
    let status = command
        .status()
        .map_err(|error| format!("{action}: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{action} failed with {status}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(dir)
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

    fn local_suite(root: &Path) -> Suite {
        let origin = root.join("fixture-origin");
        fs::create_dir(&origin).unwrap();
        git(&origin, &["init", "-q", "--template="]);
        // The cloned fixture must have the same bytes under Windows core.autocrlf.
        fs::write(origin.join(".gitattributes"), "marker.rs text eol=lf\n").unwrap();
        fs::write(origin.join("marker.rs"), b"pub fn fixture_marker() {}\n").unwrap();
        git(&origin, &["add", ".gitattributes", "marker.rs"]);
        git(&origin, &["commit", "-qm", "fixture"]);
        Suite {
            name: "fixture".into(),
            repository: origin.to_str().unwrap().into(),
            commit: git(&origin, &["rev-parse", "HEAD"]),
            queries: Vec::new(),
        }
    }

    #[test]
    fn managed_clone_materializes_pinned_remote_head_without_touching_existing_edits() {
        let root = tempfile::tempdir().unwrap();
        let suite = local_suite(root.path());
        let checkout = root.path().join("managed");
        ensure_checkout(&checkout, &suite).unwrap();
        assert_eq!(
            fs::read(checkout.join("marker.rs")).unwrap(),
            b"pub fn fixture_marker() {}\n"
        );
        git(&checkout, &["checkout", "-qb", "fixture-local-work"]);
        git(&checkout, &["config", "fixture.marker", "preserved"]);
        fs::write(checkout.join("marker.rs"), b"staged change").unwrap();
        git(&checkout, &["add", "marker.rs"]);
        fs::write(checkout.join("marker.rs"), b"unstaged change").unwrap();
        fs::write(checkout.join("local-note"), b"untracked change").unwrap();
        ensure_checkout(&checkout, &suite).unwrap();
        assert_eq!(
            git(&checkout, &["symbolic-ref", "--short", "HEAD"]),
            "fixture-local-work"
        );
        assert_eq!(git(&checkout, &["config", "fixture.marker"]), "preserved");
        assert_eq!(git(&checkout, &["show", ":marker.rs"]), "staged change");
        assert_eq!(
            fs::read(checkout.join("marker.rs")).unwrap(),
            b"unstaged change"
        );
        assert_eq!(
            fs::read(checkout.join("local-note")).unwrap(),
            b"untracked change"
        );
    }

    #[test]
    fn a_preexisting_unpopulated_checkout_is_reported_and_left_untouched() {
        let root = tempfile::tempdir().unwrap();
        let suite = local_suite(root.path());
        git(
            root.path(),
            &[
                "clone",
                "--quiet",
                "--no-checkout",
                &suite.repository,
                "existing",
            ],
        );
        let existing = root.path().join("existing");
        fs::write(existing.join("local-note"), b"keep me").unwrap();
        let head = git(&existing, &["symbolic-ref", "HEAD"]);
        let err = ensure_checkout(&existing, &suite).unwrap_err();
        assert!(err.contains("--sources-dir"), "{err}");
        assert_eq!(git(&existing, &["symbolic-ref", "HEAD"]), head);
        assert!(!existing.join(".git/index").exists());
        assert!(!existing.join("marker.rs").exists());
        assert_eq!(fs::read(existing.join("local-note")).unwrap(), b"keep me");
    }
}
