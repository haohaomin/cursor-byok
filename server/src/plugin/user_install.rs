//! Validates an owned plugin snapshot, then replaces only its installed files.
use super::{catalog::load_plugin, definition::PluginDefinitionLoader, manifest::PluginManifest};
use crate::{Error, Result};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tempfile::TempDir;
mod copy;
#[cfg(test)]
pub(crate) mod tests;

pub(super) enum PrepareOutcome {
    Exists { id: String, name: String },
    Pending(PendingInstall),
}

pub(super) struct PendingInstall {
    pub id: String,
    pub name: String,
    pub replaced: bool,
    staging: TempDir,
    destination: PathBuf,
    replace: bool,
}

pub(super) async fn prepare(
    installed: &Path,
    loader: &PluginDefinitionLoader,
    app_version: &str,
    source: &Path,
    executable: &Path,
    replacement_id: Option<&str>,
) -> Result<PrepareOutcome> {
    let source = source.canonicalize()?;
    if !source.is_dir() {
        return Err(Error::Config("plugin source must be a directory".into()));
    }
    fs::create_dir_all(installed)?;
    let installed = installed.canonicalize()?;
    if source.starts_with(&installed) || installed.starts_with(&source) {
        return Err(Error::Config(
            "plugin source must be outside the installed directory".into(),
        ));
    }
    let manifest = read_manifest(&source)?;
    if super::builtin::is_reserved_plugin(&manifest.id) {
        return Err(Error::Config(format!(
            "plugin '{}' is built in and cannot be replaced",
            manifest.id
        )));
    }
    if replacement_id.is_some_and(|expected| expected != manifest.id) {
        return Err(Error::Config(
            "plugin identity changed since replacement was confirmed".into(),
        ));
    }
    let replace = replacement_id.is_some();
    let destination = installed.join(&manifest.id);
    let replaced = destination_exists(&destination)?;
    // Do not create a second copy shadowed by a manually installed directory.
    for entry in fs::read_dir(&installed)? {
        let entry = entry?;
        if entry.path() == destination || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if entry.file_type()?.is_dir()
            && read_manifest(&entry.path()).is_ok_and(|old| old.id == manifest.id)
        {
            return Err(Error::Config(format!(
                "plugin '{}' already exists in another directory: {}",
                manifest.id,
                entry.path().display()
            )));
        }
    }
    if replaced && !replace {
        return Ok(PrepareOutcome::Exists {
            id: manifest.id,
            name: read_manifest(&destination)?.name,
        });
    }
    let staging = tempfile::Builder::new()
        .prefix(".installing-")
        .tempdir_in(&installed)?;
    copy::snapshot(&source, staging.path())?;
    let entry = load_plugin(staging.path(), loader, executable, app_version).await?;
    if entry.manifest.id != manifest.id {
        return Err(Error::Config(
            "plugin identity changed while copying; choose the directory again".into(),
        ));
    }
    Ok(PrepareOutcome::Pending(PendingInstall {
        id: entry.manifest.id,
        name: entry.manifest.name,
        replaced,
        staging,
        destination,
        replace,
    }))
}

fn read_manifest(directory: &Path) -> Result<PluginManifest> {
    const LIMIT: u64 = 64 * 1024;
    let path = directory.join("plugin.json").canonicalize()?;
    if !path.starts_with(directory) {
        return Err(Error::Config(
            "plugin manifest escapes its directory".into(),
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::Config("plugin manifest exceeds 64 KiB".into()));
    }
    let manifest: PluginManifest = serde_json::from_slice(&bytes)?;
    manifest.validate(directory)?;
    Ok(manifest)
}

fn destination_exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => Ok(true),
        Ok(_) => Err(Error::Config(
            "installed plugin path must be a regular directory".into(),
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

impl PendingInstall {
    // The registry holds the lifecycle writer through this commit and cache invalidation.
    pub(super) fn commit(self) -> Result<()> {
        let exists = destination_exists(&self.destination)?;
        if exists && !self.replace {
            return Err(Error::Config(
                "plugin was installed by another request; confirm replacement first".into(),
            ));
        }
        let parent = self.destination.parent().expect("installed plugin parent");
        let backup = tempfile::Builder::new()
            .prefix(".replacing-")
            .tempdir_in(parent)?;
        let previous = backup.path().join("previous");
        if exists {
            fs::rename(&self.destination, &previous)?;
        }
        if let Err(error) = fs::rename(self.staging.path(), &self.destination) {
            if exists {
                if let Err(restore) = fs::rename(&previous, &self.destination) {
                    let retained = backup.keep();
                    return Err(Error::Config(format!("plugin installation failed: {error}; restoration failed: {restore}; previous plugin retained at {}", retained.display())));
                }
            }
            return Err(error.into());
        }
        Ok(())
    }
}
