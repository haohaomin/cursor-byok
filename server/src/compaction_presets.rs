//! Compaction prompt files and built-in defaults.
//!
//! The prompt folder is scanned for regular non-hidden files. An empty selection
//! uses the built-in Cursor original prompt; any other selection names a file in
//! that folder and is read at compaction time. Because BYOK injects the selected
//! text into Cursor's compaction prompt slot, no fixed output filename is needed.

use std::{fs, io::Write, path::Path};

use crate::{Error, Result};

/// An empty selection means the built-in Cursor original prompt.
pub const DEFAULT_PROMPT_FILE: &str = "";
/// Upper bound on the number of prompt file names returned to the UI.
pub const MAX_PROMPT_FILES: usize = 256;
pub const CURSOR_PROMPT: &str = include_str!("../prompt/cursor/compaction/prompt.md");

struct BuiltinPrompt {
    file: &'static str,
    prompt: &'static str,
}

/// Non-Cursor presets seeded into the prompt folder as standalone files.
const BUILTIN_PROMPTS: &[BuiltinPrompt] = &[
    BuiltinPrompt {
        file: "opencode.md",
        prompt: include_str!("../prompt/compaction-presets/opencode/prompt.md"),
    },
    BuiltinPrompt {
        file: "codex.md",
        prompt: include_str!("../prompt/compaction-presets/codex/prompt.md"),
    },
    BuiltinPrompt {
        file: "claude-code.md",
        prompt: include_str!("../prompt/compaction-presets/claude-code/prompt.md"),
    },
    BuiltinPrompt {
        file: "gemini-cli.md",
        prompt: include_str!("../prompt/compaction-presets/gemini-cli/prompt.md"),
    },
    BuiltinPrompt {
        file: "cline.md",
        prompt: include_str!("../prompt/compaction-presets/cline/prompt.md"),
    },
    BuiltinPrompt {
        file: "crush.md",
        prompt: include_str!("../prompt/compaction-presets/crush/prompt.md"),
    },
    BuiltinPrompt {
        file: "aider.md",
        prompt: include_str!("../prompt/compaction-presets/aider/prompt.md"),
    },
    BuiltinPrompt {
        file: "goose.md",
        prompt: include_str!("../prompt/compaction-presets/goose/prompt.md"),
    },
    BuiltinPrompt {
        file: "hermes.md",
        prompt: include_str!("../prompt/compaction-presets/hermes/prompt.md"),
    },
    BuiltinPrompt {
        file: "qwen-code.md",
        prompt: include_str!("../prompt/compaction-presets/qwen-code/prompt.md"),
    },
    BuiltinPrompt {
        file: "dsh.md",
        prompt: include_str!("../prompt/compaction-presets/dsh/prompt.md"),
    },
];

/// Previous `<id>` directory names for migrating the earlier nested layout.
const LEGACY_PRESET_IDS: [&str; 12] = [
    "cursor",
    "opencode",
    "codex",
    "claude-code",
    "gemini-cli",
    "cline",
    "crush",
    "aider",
    "goose",
    "hermes",
    "qwen-code",
    "dsh",
];

/// Validate a selectable file name from the prompt folder. The empty string is
/// valid and selects the built-in Cursor original prompt.
pub fn validate_prompt_file_selection(value: &str) -> Result<String> {
    if value.is_empty() {
        return Ok(String::new());
    }
    if !is_valid_prompt_file_name(value) {
        return Err(Error::Config(format!(
            "invalid compaction prompt file name: {value}"
        )));
    }
    Ok(value.to_string())
}

/// Normalize a selection read from the new storage key. Invalid or unknown
/// values fall back to the built-in Cursor original prompt.
pub fn normalize_stored_prompt_file(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed != value || !is_valid_prompt_file_name(trimmed) {
        return String::new();
    }
    trimmed.to_string()
}

/// Map an old enum-style preset id (`cursor`, `opencode`, ...) to a flat file
/// selection (`""`, `opencode.md`, ...).
pub fn legacy_preset_selection(value: &str) -> String {
    if value == "cursor" {
        return String::new();
    }
    if LEGACY_PRESET_IDS.contains(&value) {
        return format!("{value}.md");
    }
    String::new()
}

fn is_valid_prompt_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name.trim() == name
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0'])
        && name != "."
        && name != ".."
}

/// Scan the prompt folder for selectable regular files. Missing folders yield
/// an empty list; unreadable folders return an error with the folder path.
/// Symbolic links and other non-regular entries are never offered.
pub fn list_prompt_files(root: &Path, selected: &str) -> Result<Vec<String>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(Error::Config(format!(
                "cannot read compaction prompts folder at {}: {error}",
                root.display()
            )))
        }
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| {
            Error::Config(format!(
                "cannot read compaction prompts folder at {}: {error}",
                root.display()
            ))
        })?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !is_valid_prompt_file_name(&name) {
            continue;
        }
        match entry.file_type() {
            Ok(file_type) if file_type.is_file() => files.push(name),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(Error::Config(format!(
                    "cannot inspect compaction prompt at {}: {error}",
                    entry.path().display()
                )))
            }
        }
    }
    files.sort_by_key(|name| name.to_lowercase());
    if files.len() > MAX_PROMPT_FILES {
        tracing::warn!(
            directory = %root.display(),
            limit = MAX_PROMPT_FILES,
            "compaction prompts folder has more files than the listed limit"
        );
        // A selected file may move past the limit as new files are added.
        if let Some(offset) = files[MAX_PROMPT_FILES..]
            .iter()
            .position(|name| name == selected)
        {
            files.swap(MAX_PROMPT_FILES - 1, MAX_PROMPT_FILES + offset);
        }
        files.truncate(MAX_PROMPT_FILES);
    }
    Ok(files)
}

/// Resolve the selected prompt file. Any unusable selection (empty, invalid,
/// missing, blank, unreadable, invalid UTF-8, symlink, or resolving outside the
/// prompt folder) falls back to the built-in Cursor original prompt.
pub fn render_prompt(file_name: &str, prompts_root: Option<&Path>, model_name: &str) -> String {
    let selected = selected_prompt_text(file_name, prompts_root);
    selected
        .unwrap_or_else(|| CURSOR_PROMPT.to_string())
        .replace("{{FAKE_MODEL_NAME}}", model_name)
}

fn selected_prompt_text(file_name: &str, prompts_root: Option<&Path>) -> Option<String> {
    if file_name.is_empty() {
        return None;
    }
    if !is_valid_prompt_file_name(file_name) {
        tracing::warn!(
            file_name,
            "invalid compaction prompt file name; falling back to built-in Cursor prompt"
        );
        return None;
    }
    let Some(root) = prompts_root else {
        tracing::warn!(
            file_name,
            "compaction prompts folder is unavailable; falling back to built-in Cursor prompt"
        );
        return None;
    };
    let path = root.join(file_name);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            tracing::warn!(path = %path.display(), "selected compaction prompt file is missing; falling back to built-in Cursor prompt");
            return None;
        }
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "cannot inspect selected compaction prompt file; falling back to built-in Cursor prompt");
            return None;
        }
    };
    if metadata.file_type().is_symlink() {
        tracing::warn!(path = %path.display(), "selected compaction prompt file is a symbolic link; falling back to built-in Cursor prompt");
        return None;
    }
    if !metadata.is_file() {
        tracing::warn!(path = %path.display(), "selected compaction prompt is not a regular file; falling back to built-in Cursor prompt");
        return None;
    }
    let canonical_root = match root.canonicalize() {
        Ok(root) => root,
        Err(error) => {
            tracing::warn!(path = %root.display(), %error, "cannot resolve compaction prompts folder; falling back to built-in Cursor prompt");
            return None;
        }
    };
    let canonical_path = match path.canonicalize() {
        Ok(path) => path,
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "cannot resolve selected compaction prompt file; falling back to built-in Cursor prompt");
            return None;
        }
    };
    if !canonical_path.starts_with(&canonical_root) {
        tracing::warn!(path = %path.display(), resolved = %canonical_path.display(), "selected compaction prompt resolves outside the prompts folder; falling back to built-in Cursor prompt");
        return None;
    }
    match fs::read_to_string(&canonical_path) {
        Ok(prompt) if prompt.trim().is_empty() => None,
        Ok(prompt) => Some(prompt),
        Err(error) => {
            tracing::warn!(path = %path.display(), %error, "cannot read selected compaction prompt file; falling back to built-in Cursor prompt");
            None
        }
    }
}

/// Create the prompt folder and seed missing built-in preset files. Existing
/// files are never overwritten. Older nested presets and the legacy
/// `prompts/compaction.md` are copied to flat files when the target is absent.
pub fn ensure_prompt_folder(root: &Path) -> Result<()> {
    std::fs::create_dir_all(root).map_err(|error| {
        Error::Config(format!(
            "cannot create compaction prompts folder at {}: {error}",
            root.display()
        ))
    })?;
    let old_root = root.join("compaction-presets");
    for id in LEGACY_PRESET_IDS {
        let source = old_root.join(id).join("prompt.md");
        let target = root.join(format!("{id}.md"));
        if let Err(error) = migrate_legacy_prompt(&source, &target) {
            tracing::warn!(
                %error,
                source = %source.display(),
                target = %target.display(),
                "failed to migrate previous compaction preset file"
            );
        }
    }
    let legacy = root.join("compaction.md");
    let target = root.join("opencode.md");
    if let Err(error) = migrate_legacy_prompt(&legacy, &target) {
        tracing::warn!(
            %error,
            legacy = %legacy.display(),
            target = %target.display(),
            "failed to migrate legacy compaction prompt"
        );
    }
    for builtin in BUILTIN_PROMPTS {
        let path = root.join(builtin.file);
        write_new_file(&path, builtin.prompt)?;
    }
    Ok(())
}

/// Copy a non-empty legacy prompt to the target path when the target does not
/// exist. Returns whether a file was copied. The source is retained.
pub fn migrate_legacy_prompt(legacy: &Path, target: &Path) -> Result<bool> {
    if target.exists() {
        return Ok(false);
    }
    let prompt = match fs::read_to_string(legacy) {
        Ok(prompt) if prompt.trim().is_empty() => return Ok(false),
        Ok(prompt) => prompt,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => {
            return Err(Error::Config(format!(
                "cannot read legacy compaction prompt at {}: {error}",
                legacy.display()
            )))
        }
    };
    write_new_file(target, &prompt)
}

/// Atomically create `target` only when it does not already exist. The content
/// is written to a hidden temporary file in the same folder and linked into
/// place, so concurrent preparation cannot overwrite a file and an interrupted
/// write never leaves a partial prompt behind. Returns whether it was created.
fn write_new_file(target: &Path, content: &str) -> Result<bool> {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| {
        Error::Config(format!(
            "cannot create compaction prompts folder at {}: {error}",
            parent.display()
        ))
    })?;
    let mut temporary = tempfile::Builder::new()
        .prefix(".compaction-prompt-")
        .tempfile_in(parent)
        .map_err(|error| {
            Error::Config(format!(
                "cannot create temporary compaction prompt in {}: {error}",
                parent.display()
            ))
        })?;
    temporary
        .write_all(content.as_bytes())
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|error| {
            Error::Config(format!(
                "cannot write compaction prompt at {}: {error}",
                target.display()
            ))
        })?;
    match temporary.persist_noclobber(target) {
        Ok(_) => Ok(true),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(Error::Config(format!(
            "cannot write compaction prompt at {}: {}",
            target.display(),
            error.error
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_prompt_files_are_unique_valid_and_nonempty() {
        let mut names = std::collections::BTreeSet::new();
        for builtin in BUILTIN_PROMPTS {
            assert!(names.insert(builtin.file), "duplicate {}", builtin.file);
            assert!(is_valid_prompt_file_name(builtin.file));
            assert!(!builtin.prompt.trim().is_empty());
        }
        assert!(!CURSOR_PROMPT.trim().is_empty());
        assert_eq!(validate_prompt_file_selection("").unwrap(), "");
        assert_eq!(
            validate_prompt_file_selection("custom-prompt.md").unwrap(),
            "custom-prompt.md"
        );
        for invalid in ["../x.md", "a/b.md", "a\\b.md", ".hidden", " x.md", "x.md "] {
            assert!(
                validate_prompt_file_selection(invalid).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn stored_and_legacy_selections_are_mapped_safely() {
        assert_eq!(normalize_stored_prompt_file("my-prompt.md"), "my-prompt.md");
        assert_eq!(normalize_stored_prompt_file(""), "");
        assert_eq!(normalize_stored_prompt_file("../escape"), "");
        assert_eq!(legacy_preset_selection("cursor"), "");
        assert_eq!(legacy_preset_selection("opencode"), "opencode.md");
        assert_eq!(legacy_preset_selection("claude-code"), "claude-code.md");
        assert_eq!(legacy_preset_selection("unknown"), "");
    }

    #[test]
    fn render_replaces_model_placeholder_without_recursion() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let model = "literal {{FAKE_MODEL_NAME}}";
        assert_eq!(
            render_prompt(DEFAULT_PROMPT_FILE, Some(root), model),
            CURSOR_PROMPT
        );
        std::fs::write(root.join("custom.md"), "CUSTOM {{FAKE_MODEL_NAME}}").unwrap();
        let prompt = render_prompt("custom.md", Some(root), model);
        assert_eq!(prompt, format!("CUSTOM {model}"));
        assert_eq!(prompt.matches("{{FAKE_MODEL_NAME}}").count(), 1);
        let prompt = render_prompt("opencode.md", None, "Display Model");
        assert_eq!(prompt, CURSOR_PROMPT);
    }

    #[test]
    fn selected_user_file_loads_and_unusable_files_fall_back_to_cursor() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let path = root.join("my-prompt.md");
        let cursor = CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model");
        assert_eq!(render_prompt("my-prompt.md", Some(root), "Model"), cursor);
        std::fs::write(&path, "CUSTOM {{FAKE_MODEL_NAME}}").unwrap();
        assert_eq!(
            render_prompt("my-prompt.md", Some(root), "Model"),
            "CUSTOM Model"
        );
        std::fs::write(&path, " \n\t").unwrap();
        assert_eq!(render_prompt("my-prompt.md", Some(root), "Model"), cursor);
        std::fs::write(&path, [0xff]).unwrap();
        assert_eq!(render_prompt("my-prompt.md", Some(root), "Model"), cursor);
        std::fs::write(&path, "CUSTOM {{FAKE_MODEL_NAME}}").unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!(render_prompt("my-prompt.md", Some(root), "Model"), cursor);
        assert_eq!(render_prompt("../escape.md", Some(root), "Model"), cursor);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_neither_listed_nor_rendered() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("prompts");
        let outside = directory.path().join("outside.md");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(&outside, "OUTSIDE_SECRET").unwrap();
        std::fs::write(root.join("inside.md"), "INSIDE").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("escape.md")).unwrap();
        std::os::unix::fs::symlink(root.join("inside.md"), root.join("alias.md")).unwrap();
        assert_eq!(list_prompt_files(&root, "").unwrap(), vec!["inside.md"]);
        let cursor = CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model");
        assert_eq!(render_prompt("escape.md", Some(&root), "Model"), cursor);
        assert_eq!(render_prompt("alias.md", Some(&root), "Model"), cursor);
        assert_eq!(render_prompt("inside.md", Some(&root), "Model"), "INSIDE");
    }

    #[test]
    fn default_selection_ignores_legacy_compaction_file() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(root.join("compaction.md"), "LEGACY_OPENCODE_PROMPT").unwrap();
        assert_eq!(
            render_prompt(DEFAULT_PROMPT_FILE, Some(root), "Model"),
            CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model")
        );
        assert_eq!(
            render_prompt("compaction.md", Some(root), "Model"),
            "LEGACY_OPENCODE_PROMPT"
        );
    }

    #[test]
    fn list_scans_regular_visible_files_and_ignores_directories_and_hidden() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        assert!(list_prompt_files(root, "").unwrap().is_empty());
        std::fs::create_dir(root.join("subdir")).unwrap();
        std::fs::write(root.join("b.md"), "b").unwrap();
        std::fs::write(root.join("a.txt"), "a").unwrap();
        std::fs::write(root.join(".hidden.md"), "hidden").unwrap();
        std::fs::write(root.join("A.md"), "upper").unwrap();
        assert_eq!(
            list_prompt_files(root, "").unwrap(),
            vec!["A.md", "a.txt", "b.md"]
        );
    }

    #[test]
    fn list_bounds_the_number_of_returned_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        for index in 0..(MAX_PROMPT_FILES + 3) {
            std::fs::write(root.join(format!("prompt-{index:04}.md")), "x").unwrap();
        }
        let files = list_prompt_files(root, "").unwrap();
        assert_eq!(files.len(), MAX_PROMPT_FILES);
        assert_eq!(files[0], "prompt-0000.md");
        let selected = format!("prompt-{:04}.md", MAX_PROMPT_FILES + 2);
        let pinned = list_prompt_files(root, &selected).unwrap();
        assert_eq!(pinned.len(), MAX_PROMPT_FILES);
        assert_eq!(pinned.last(), Some(&selected));
        assert_eq!(list_prompt_files(root, "deleted.md").unwrap(), files);
    }

    #[test]
    fn ensure_seeds_once_without_overwriting_and_migrates_old_layout() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let old_opencode = root.join("compaction-presets/opencode/prompt.md");
        std::fs::create_dir_all(old_opencode.parent().unwrap()).unwrap();
        std::fs::write(&old_opencode, "OLD_NESTED_OPENCODE").unwrap();
        let old_aider = root.join("compaction-presets/aider/prompt.md");
        std::fs::create_dir_all(old_aider.parent().unwrap()).unwrap();
        std::fs::write(&old_aider, "OLD_NESTED_AIDER").unwrap();

        ensure_prompt_folder(root).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("opencode.md")).unwrap(),
            "OLD_NESTED_OPENCODE"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("aider.md")).unwrap(),
            "OLD_NESTED_AIDER"
        );
        let hermes = root.join("hermes.md");
        assert_eq!(
            std::fs::read_to_string(&hermes).unwrap(),
            BUILTIN_PROMPTS
                .iter()
                .find(|p| p.file == "hermes.md")
                .unwrap()
                .prompt
        );
        std::fs::write(&hermes, "EDITED").unwrap();
        ensure_prompt_folder(root).unwrap();
        assert_eq!(std::fs::read_to_string(&hermes).unwrap(), "EDITED");
        assert_eq!(
            std::fs::read_to_string(&old_opencode).unwrap(),
            "OLD_NESTED_OPENCODE"
        );
    }

    #[test]
    fn legacy_compaction_file_migrates_to_opencode_file_once() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let legacy = root.join("compaction.md");
        std::fs::write(&legacy, "  \n").unwrap();
        assert!(!migrate_legacy_prompt(&legacy, &root.join("opencode.md")).unwrap());
        std::fs::write(&legacy, "LEGACY_PROMPT").unwrap();
        assert!(migrate_legacy_prompt(&legacy, &root.join("opencode.md")).unwrap());
        let target = root.join("opencode.md");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "LEGACY_PROMPT");
        std::fs::write(&legacy, "CHANGED").unwrap();
        assert!(!migrate_legacy_prompt(&legacy, &target).unwrap());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "LEGACY_PROMPT");
        assert_eq!(std::fs::read_to_string(&legacy).unwrap(), "CHANGED");
    }

    #[test]
    fn write_new_file_is_atomic_and_never_replaces_existing_target() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let target = root.join("existing.md");
        assert!(write_new_file(&target, "FIRST").unwrap());
        assert!(!write_new_file(&target, "SECOND").unwrap());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "FIRST");
        let entries = std::fs::read_dir(root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(entries, vec!["existing.md"]);
    }

    #[test]
    fn legacy_prompt_invalid_utf8_reports_path_without_overwriting() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let legacy = root.join("compaction.md");
        std::fs::write(&legacy, [0xff]).unwrap();
        let error = migrate_legacy_prompt(&legacy, &root.join("opencode.md")).unwrap_err();
        assert!(error.to_string().contains(&legacy.display().to_string()));
        assert!(!root.join("opencode.md").exists());
    }
}
