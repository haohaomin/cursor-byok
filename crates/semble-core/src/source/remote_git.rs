//! Restricted HTTPS Git acquisition for explicitly requested remote repositories.

use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use sha2::{Digest, Sha256};
use url::Url;

use crate::{Error, Result};

pub struct RemoteRepository {
    pub path: PathBuf,
    pub identity: String,
}

impl RemoteRepository {
    pub fn acquire(url: &str, cache_root: &Path) -> Result<Self> {
        let parsed = Url::parse(url).map_err(|_| Error::UnsupportedUrl(url.to_owned()))?;
        if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
            return Err(Error::UnsupportedUrl(url.to_owned()));
        }
        let key = hex::encode(Sha256::digest(url.as_bytes()));
        let repos = cache_root.join("repos");
        std::fs::create_dir_all(&repos).map_err(|error| Error::io(&repos, error))?;
        let path = repos.join(key);
        if !path.join(".git").is_dir() {
            let temporary = tempfile::Builder::new()
                .prefix(".clone-")
                .tempdir_in(&repos)
                .map_err(|error| Error::io(&repos, error))?;
            let result = Command::new("git")
                .args(["clone", "--depth", "1", "--", url])
                .arg(temporary.path())
                .stdin(Stdio::null())
                .output()
                .map_err(|error| Error::Git(error.to_string()))?;
            if !result.status.success() {
                return Err(Error::Git(
                    String::from_utf8_lossy(&result.stderr).trim().to_owned(),
                ));
            }
            publish_checkout(temporary, &path)?;
        }
        let output = Command::new("git")
            .args(["-C"])
            .arg(&path)
            .args(["rev-parse", "HEAD"])
            .stdin(Stdio::null())
            .output()
            .map_err(|error| Error::Git(error.to_string()))?;
        if !output.status.success() {
            return Err(Error::Git(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ));
        }
        let revision = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok(Self {
            path,
            identity: format!("{url}@{revision}"),
        })
    }
}

fn publish_checkout(staging: tempfile::TempDir, path: &Path) -> Result<()> {
    match std::fs::rename(staging.path(), path) {
        Ok(()) => {
            // The directory has moved; do not attempt cleanup at its former name.
            let _ = staging.keep();
            Ok(())
        }
        Err(_) if path.join(".git").is_dir() => {
            // Another caller published first. Discard only our own clone; acquire
            // reads the winning checkout's HEAD before returning its identity.
            let temporary = staging.path().to_owned();
            staging.close().map_err(|error| Error::io(temporary, error))
        }
        Err(error) => Err(Error::io(path, error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_clone_publication_keeps_the_winner_and_cleans_the_other_checkout() {
        let root = tempfile::tempdir().unwrap();
        let staged = |marker: &str| {
            let dir = tempfile::tempdir_in(root.path()).unwrap();
            std::fs::create_dir(dir.path().join(".git")).unwrap();
            std::fs::write(dir.path().join("source.rs"), marker).unwrap();
            dir
        };
        let target = root.path().join("cached");
        let first = staged("first");
        let second = staged("second");
        let second_path = second.path().to_owned();
        publish_checkout(first, &target).unwrap();
        publish_checkout(second, &target).unwrap();
        assert!(!second_path.exists());
        assert_eq!(
            std::fs::read_to_string(target.join("source.rs")).unwrap(),
            "first"
        );

        // Only a competing checkout is reusable; an unrelated nonempty destination
        // still returns the original publication error, without deleting its contents.
        let blocked = root.path().join("blocked");
        std::fs::create_dir(&blocked).unwrap();
        std::fs::write(blocked.join("marker"), "preserve").unwrap();
        let third = staged("third");
        let third_path = third.path().to_owned();
        assert!(publish_checkout(third, &blocked).is_err());
        assert!(!third_path.exists());
        assert_eq!(
            std::fs::read_to_string(blocked.join("marker")).unwrap(),
            "preserve"
        );
    }

    #[test]
    fn remote_sources_reject_non_http_urls_before_git_runs() {
        let directory = tempfile::tempdir().unwrap();
        assert!(matches!(
            RemoteRepository::acquire("file:///tmp/repository", directory.path()),
            Err(Error::UnsupportedUrl(_))
        ));
        assert!(matches!(
            RemoteRepository::acquire("git@github.com:owner/repo.git", directory.path()),
            Err(Error::UnsupportedUrl(_))
        ));
    }
}
