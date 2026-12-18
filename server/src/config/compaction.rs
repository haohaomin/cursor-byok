//! The managed prompt folder is local to the BYOK host. Only flat names are selectable.
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use crate::{Error, Result};

const TEMPLATES: include_dir::Dir<'_> =
    include_dir::include_dir!("$CARGO_MANIFEST_DIR/prompt/compaction");
const MAX_FILES: usize = 256;

pub(crate) fn directory() -> Result<PathBuf> {
    Ok(super::managed_data_dir()?.join("prompts"))
}

pub(crate) fn validate(name: &str) -> Result<()> {
    if name.is_empty() {
        return Ok(());
    }
    if name.starts_with('.') || !super::valid_path_component(name) {
        return Err(Error::Config(
            "expected a visible compaction prompt file name".into(),
        ));
    }
    Ok(())
}

pub(crate) fn selected(root: Option<&Path>, name: &str) -> Result<Option<PathBuf>> {
    validate(name)?;
    if name.is_empty() {
        return Ok(None);
    }
    let root = root.ok_or_else(|| Error::Config("missing compaction prompt directory".into()))?;
    Ok(Some(root.join(name)))
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

fn check_dir(root: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(root)?;
    if !metadata.is_dir() || is_link(&metadata) {
        return Err(io::Error::other("expected a regular prompt directory"));
    }
    Ok(())
}

pub fn prepared_directory() -> Result<PathBuf> {
    let root = directory()?;
    prepare(&root)?;
    Ok(root)
}

pub(crate) fn prepare(root: &Path) -> Result<()> {
    fs::create_dir_all(root)?;
    check_dir(root)?;
    for template in TEMPLATES.files() {
        let target = root.join(template.path());
        match fs::symlink_metadata(&target) {
            Ok(_) => continue,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        file.write_all(template.contents())?;
        if let Err(error) = file.persist_noclobber(&target) {
            if error.error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error.error.into());
            }
        }
    }
    Ok(())
}

pub(crate) fn list(root: &Path, selected: &str) -> Result<Vec<String>> {
    check_dir(root)?;
    let mut files = std::collections::BTreeSet::new();
    let mut selected_present = false;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if validate(&name).is_err() {
            continue;
        }
        let metadata = entry.metadata()?;
        if metadata.is_file() && !is_link(&metadata) {
            if name == selected {
                selected_present = true;
                continue;
            }
            files.insert(name);
            if files.len() > MAX_FILES {
                files.pop_last();
            }
        }
    }
    // Reserve one of the bounded slots only for a file we actually saw.
    if selected_present {
        if files.len() == MAX_FILES {
            files.pop_last();
        }
        files.insert(selected.to_owned());
    }
    Ok(files.into_iter().collect())
}

fn read(path: &Path) -> io::Result<String> {
    if let Some(parent) = path.parent() {
        check_dir(parent)?;
    }
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io::Error::other("expected a regular prompt file"));
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io::Error::other("expected a regular prompt file"));
    }
    let mut prompt = String::new();
    let limit = crate::cursor::prompting::MAX_PROMPT_DOCUMENT_BYTES;
    file.take(limit as u64 + 1).read_to_string(&mut prompt)?;
    if prompt.len() > limit {
        return Err(io::Error::other(format!(
            "prompt exceeds {limit} UTF-8 bytes"
        )));
    }
    Ok(prompt)
}

pub(super) fn compaction_prompt_override_at(path: &Path) -> Result<Option<String>> {
    match read(path) {
        Ok(prompt) if prompt.trim().is_empty() => Ok(None),
        Ok(prompt) => Ok(Some(prompt)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(Error::Config(format!(
            "cannot read compaction prompt at {}: {error}",
            path.display()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeding_preserves_edits_and_listing_is_sorted_and_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("prompts");
        prepare(&root).unwrap();
        let initial = list(&root, "").unwrap();
        assert_eq!(initial.len(), 11);
        for name in &initial {
            assert!(read(&root.join(name))
                .unwrap()
                .contains("{{FAKE_MODEL_NAME}}"));
        }
        let edited = root.join(&initial[0]);
        fs::write(&edited, "my edits").unwrap();
        prepare(&root).unwrap();
        assert_eq!(read(&edited).unwrap(), "my edits");
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join(".hidden"), "hidden").unwrap();
        #[cfg(unix)]
        fs::write(root.join("aux.md"), "reserved").unwrap();
        fs::write(root.join("我的提示.md"), "user").unwrap();
        let files = list(&root, "").unwrap();
        assert_eq!(files.len(), 12);
        assert!(files.contains(&"我的提示.md".into()));
        for i in 0..=MAX_FILES {
            fs::write(root.join(format!("{i:03}.md")), "summary").unwrap();
        }
        let files = list(&root, "").unwrap();
        assert_eq!(files.len(), MAX_FILES);
        assert_eq!(files[0], "000.md");
        assert_eq!(files.last().unwrap(), "255.md");
    }

    #[test]
    fn full_catalog_preserves_a_valid_selection_and_excludes_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for i in 0..=MAX_FILES {
            fs::write(root.join(format!("{i:03}.md")), "prompt").unwrap();
        }
        fs::create_dir(root.join("folder.md")).unwrap();
        fs::write(root.join(".hidden.md"), "hidden").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("001.md"), root.join("link.md")).unwrap();
        for name in [
            "",
            "001.md",
            "missing.md",
            "folder.md",
            ".hidden.md",
            "link.md",
            "256.md",
        ] {
            let files = list(root, name).unwrap();
            assert_eq!(files.len(), MAX_FILES);
            assert!(files.windows(2).all(|pair| pair[0] < pair[1]));
            assert_eq!(files[1], "001.md");
            assert_eq!(
                files.last().unwrap(),
                if name == "256.md" { name } else { "255.md" }
            );
        }
    }

    #[test]
    fn selected_file_must_be_regular_and_within_the_document_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = selected(Some(dir.path()), "notes.md").unwrap().unwrap();
        assert!(selected(Some(dir.path()), "../notes.md").is_err());
        assert_eq!(selected(Some(dir.path()), "").unwrap(), None);
        let limit = crate::cursor::prompting::MAX_PROMPT_DOCUMENT_BYTES;
        fs::write(&path, "x".repeat(limit)).unwrap();
        assert_eq!(read(&path).unwrap().len(), limit);
        fs::write(&path, "x".repeat(limit + 1)).unwrap();
        assert!(compaction_prompt_override_at(&path).is_err());
        assert!(read(dir.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn linked_prompt_directory_is_never_seeded_or_read() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("prompts");
        let other = dir.path().join("other");
        fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(&other, &root).unwrap();
        assert!(prepare(&root).is_err());
        assert_eq!(fs::read_dir(&other).unwrap().count(), 0);
        fs::write(other.join("sample.md"), "outside").unwrap();
        assert!(list(&root, "").is_err());
        assert!(compaction_prompt_override_at(&root.join("sample.md")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn link_replacement_never_supplies_a_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("prompts");
        fs::create_dir(&root).unwrap();
        let path = root.join("sample.md");
        fs::write(&path, "original").unwrap();
        assert_eq!(list(&root, "").unwrap(), ["sample.md"]);
        fs::rename(&path, dir.path().join("outside")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("outside"), &path).unwrap();
        assert!(list(&root, "").unwrap().is_empty());
        assert!(compaction_prompt_override_at(&path).is_err());
    }
}
