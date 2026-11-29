//! Copies a bounded tree, flattening only links within the selected root.
use crate::{Error, Result};
use std::{
    collections::HashSet,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};
const MAX_ENTRIES: usize = 512;
const MAX_BYTES: u64 = 32 * 1024 * 1024;

pub(super) fn snapshot(source: &Path, destination: &Path) -> Result<()> {
    let mut copy = Copy {
        root: source,
        active: HashSet::new(),
        entries: 0,
        bytes: 0,
    };
    copy.directory(source, destination)
}
struct Copy<'a> {
    root: &'a Path,
    active: HashSet<PathBuf>,
    entries: usize,
    bytes: u64,
}
impl Copy<'_> {
    fn directory(&mut self, source: &Path, destination: &Path) -> Result<()> {
        if !self.active.insert(source.to_path_buf()) {
            return Err(Error::Config(
                "plugin contains a directory link cycle".into(),
            ));
        }
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            self.entries += 1;
            if self.entries > MAX_ENTRIES {
                return Err(Error::Config(
                    "plugin exceeds 512 files and directories".into(),
                ));
            }
            let resolved = entry.path().canonicalize()?;
            if !resolved.starts_with(self.root) {
                return Err(Error::Config(format!(
                    "plugin file escapes its directory: {}",
                    entry.path().display()
                )));
            }
            let target = destination.join(entry.file_name());
            let metadata = fs::metadata(&resolved)?;
            if metadata.is_dir() {
                fs::create_dir(&target)?;
                restrict(&target, true)?;
                self.directory(&resolved, &target)?;
            } else if metadata.is_file() {
                let input = fs::File::open(&resolved)?;
                let mut output = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                restrict(&target, false)?;
                self.bytes += io::copy(&mut input.take(MAX_BYTES - self.bytes + 1), &mut output)?;
                if self.bytes > MAX_BYTES {
                    return Err(Error::Config("plugin exceeds 32 MiB".into()));
                }
            } else {
                return Err(Error::Config(
                    "plugin contains an unsupported file type".into(),
                ));
            }
        }
        self.active.remove(source);
        Ok(())
    }
}
fn restrict(path: &Path, directory: bool) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            path,
            fs::Permissions::from_mode(if directory { 0o700 } else { 0o600 }),
        )?;
    }
    #[cfg(not(unix))]
    let _ = (path, directory);
    Ok(())
}
