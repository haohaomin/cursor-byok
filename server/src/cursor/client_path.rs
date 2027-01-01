//! Compare client paths without resolving them on the server.
use std::borrow::Cow;
use typed_path::{Utf8WindowsPath, Utf8WindowsPrefix};

use super::protocol::proto::agent::v1 as pb;

pub(super) fn windows_absolute(path: &str) -> bool {
    let path = Utf8WindowsPath::new(path);
    path.is_absolute()
        && matches!(
            path.components().prefix_kind(),
            Some(Utf8WindowsPrefix::Disk(_) | Utf8WindowsPrefix::UNC(..))
        )
}

// Backslashes in an absolute POSIX path are part of the name, even
// when the BYOK service runs on Windows and the workspace is in WSL.
pub(super) fn separators(path: &str) -> &'static [char] {
    if path.starts_with('/') && !windows_absolute(path) {
        &['/']
    } else {
        &['/', '\\']
    }
}

pub(super) fn file_name(path: &str) -> &str {
    let separators = separators(path);
    path.trim_end_matches(separators)
        .rsplit(separators)
        .next()
        .unwrap_or_default()
}

/// A comparison key only. Send the original spelling to the client.
pub(super) fn windows_key(path: &str) -> Option<String> {
    if !windows_absolute(path) {
        return None;
    }
    // Directory and file names can be case-sensitive. Keep dot components
    // and repeated separators intact, even when the drive letter changes.
    let mut key = path.replace('\\', "/");
    if key.as_bytes().get(1) == Some(&b':') {
        key[..1].make_ascii_uppercase();
    }
    Some(key)
}

pub(super) fn same(a: &str, b: &str) -> bool {
    a == b || windows_key(a).is_some_and(|key| windows_key(b).as_ref() == Some(&key))
}

pub(super) fn comparison_key(path: &str) -> Cow<'_, str> {
    windows_key(path).map_or(Cow::Borrowed(path), Cow::Owned)
}

/// The path shown in the IDE listing and its distinct workspace display name.
pub(super) fn ide_paths(file: &pb::invocation_context::ide_state::File) -> (&str, Option<&str>) {
    let relative = file.relative_path.as_deref();
    if file.path.trim().is_empty() {
        return (relative.unwrap_or_default(), None);
    }
    let name = relative.filter(|r| !r.trim().is_empty() && !same(r, &file.path));
    (&file.path, name)
}

// Only the accompanying absolute path establishes the host syntax of a
// relative name. Preserve workspace display names and POSIX backslashes.
pub(super) fn relative_key(path: &str, relative: &str) -> Option<String> {
    if !path.trim().is_empty() && !windows_absolute(path) {
        return None;
    }
    windows_key(relative)
        .or_else(|| {
            (!path.trim().is_empty() && relative.contains('\\'))
                .then(|| relative.replace('\\', "/"))
        })
        .filter(|key| key != relative)
}

/// Only compare structured paths. A path in source text, a terminal log or
/// a prompt is content, even if it looks exactly like an attached filename.
pub(super) fn selection_key(source: &pb::SelectedContext) -> Cow<'_, pb::SelectedContext> {
    let mut key = Cow::Borrowed(source);
    let changed = |path: &str| windows_key(path).filter(|value| value != path);
    let relative = |path: &str, name: &Option<String>| relative_key(path, name.as_deref()?);
    for (i, image) in source.selected_images.iter().enumerate() {
        if image.data_or_blob_id.is_none() {
            if let Some(path) = changed(&image.path) {
                key.to_mut().selected_images[i].path = path;
            }
        }
    }
    for (i, video) in source.selected_videos.iter().enumerate() {
        if video.data_or_blob_id.is_none() {
            if let Some(path) = changed(&video.path) {
                key.to_mut().selected_videos[i].path = path;
            }
        }
    }
    for (i, file) in source.files.iter().enumerate() {
        if let Some(path) = changed(&file.path) {
            key.to_mut().files[i].path = path;
        }
        if let Some(name) = relative(&file.path, &file.relative_path) {
            key.to_mut().files[i].relative_path = Some(name);
        }
    }
    for (i, code) in source.code_selections.iter().enumerate() {
        if let Some(path) = changed(&code.path) {
            key.to_mut().code_selections[i].path = path;
        }
        if let Some(name) = relative(&code.path, &code.relative_path) {
            key.to_mut().code_selections[i].relative_path = Some(name);
        }
    }
    for (i, folder) in source.folders.iter().enumerate() {
        if let Some(path) = changed(&folder.path) {
            key.to_mut().folders[i].path = path;
        }
        if let Some(name) = relative(&folder.path, &folder.relative_path) {
            key.to_mut().folders[i].relative_path = Some(name);
        }
        if let Some(path) = folder
            .directory_tree
            .as_ref()
            .and_then(|root| changed(&root.abs_path))
        {
            if let Some(root) = &mut key.to_mut().folders[i].directory_tree {
                root.abs_path = path;
            }
        }
    }
    for (i, terminal) in source.terminals.iter().enumerate() {
        if let Some(path) = terminal.path.as_deref().and_then(changed) {
            key.to_mut().terminals[i].path = Some(path);
        }
    }
    for (i, terminal) in source.terminal_selections.iter().enumerate() {
        if let Some(path) = terminal.path.as_deref().and_then(changed) {
            key.to_mut().terminal_selections[i].path = Some(path);
        }
    }
    for (i, skill) in source.selected_skills.iter().enumerate() {
        let mut normalized = skill.without_empty_restrictions();
        if let Some(path) = changed(&skill.full_path) {
            normalized.to_mut().full_path = path;
        }
        for j in 0..normalized.scoped_to.len() {
            if let Some(path) = changed(&normalized.scoped_to[j]) {
                normalized.to_mut().scoped_to[j] = path;
            }
        }
        if let Cow::Owned(skill) = normalized {
            key.to_mut().selected_skills[i] = skill;
        }
    }
    for (i, selection) in source.cursor_rules.iter().enumerate() {
        let Some(rule) = &selection.rule else {
            continue;
        };
        let mut normalized = rule.without_empty_restrictions();
        if let Some(path) = changed(&rule.full_path) {
            normalized.to_mut().full_path = path;
        }
        for j in 0..normalized.scoped_to.len() {
            if let Some(path) = changed(&normalized.scoped_to[j]) {
                normalized.to_mut().scoped_to[j] = path;
            }
        }
        if let Cow::Owned(rule) = normalized {
            key.to_mut().cursor_rules[i].rule = Some(rule);
        }
    }
    key
}
