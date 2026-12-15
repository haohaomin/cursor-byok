//! Compaction prompt files and built-in defaults.
//!
//! The prompt folder is scanned for regular non-hidden files. An empty selection
//! uses the built-in Cursor original prompt; any other selection names a file in
//! that folder and is read at compaction time. Because BYOK injects the selected
//! text into Cursor's compaction prompt slot, no fixed output filename is needed.

use std::path::{Path, PathBuf};

use crate::{Error, Result};

/// An empty selection means the built-in Cursor original prompt.
pub const DEFAULT_PROMPT_FILE: &str = "";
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
pub fn list_prompt_files(root: &Path) -> Result<Vec<String>> {
    let entries = match std::fs::read_dir(root) {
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
        match entry.metadata() {
            Ok(metadata) if metadata.is_file() => files.push(name),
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
    Ok(files)
}

/// Resolve the selected prompt file. Built-in Cursor is used when the selection
/// is empty, the folder is unavailable, or the selected file is missing/blank.
/// An unreadable file returns an error carrying its path.
pub fn render_prompt(
    file_name: &str,
    prompts_root: Option<&Path>,
    model_name: &str,
) -> Result<String> {
    if file_name.is_empty() || !is_valid_prompt_file_name(file_name) {
        return Ok(CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", model_name));
    }
    let Some(root) = prompts_root else {
        return Ok(CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", model_name));
    };
    let path = root.join(file_name);
    crate::config::render_compaction_prompt(Some(&path), CURSOR_PROMPT, model_name)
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
        if !path.exists() {
            std::fs::write(&path, builtin.prompt).map_err(|error| {
                Error::Config(format!(
                    "cannot write compaction prompt at {}: {error}",
                    path.display()
                ))
            })?;
        }
    }
    Ok(())
}

/// Copy a non-empty legacy prompt to the target path when the target does not
/// exist. Returns whether a file was copied. The source is retained.
pub fn migrate_legacy_prompt(legacy: &Path, target: &Path) -> Result<bool> {
    let prompt = match std::fs::read_to_string(legacy) {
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
    if target.exists() {
        return Ok(false);
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            Error::Config(format!(
                "cannot create compaction prompts folder at {}: {error}",
                parent.display()
            ))
        })?;
    }
    std::fs::write(target, prompt).map_err(|error| {
        Error::Config(format!(
            "cannot write migrated compaction prompt at {}: {error}",
            target.display()
        ))
    })?;
    Ok(true)
}

/// Path helper for callers that want to open a specific prompt file.
pub fn prompt_path(root: &Path, file_name: &str) -> PathBuf {
    root.join(file_name)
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
            render_prompt(DEFAULT_PROMPT_FILE, Some(root), model).unwrap(),
            CURSOR_PROMPT
        );
        std::fs::write(root.join("custom.md"), "CUSTOM {{FAKE_MODEL_NAME}}").unwrap();
        let prompt = render_prompt("custom.md", Some(root), model).unwrap();
        assert_eq!(prompt, format!("CUSTOM {model}"));
        assert_eq!(prompt.matches("{{FAKE_MODEL_NAME}}").count(), 1);
        let prompt = render_prompt("opencode.md", None, "Display Model").unwrap();
        assert_eq!(prompt, CURSOR_PROMPT);
    }

    #[test]
    fn selected_user_file_loads_and_blank_or_missing_falls_back_to_cursor() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let path = root.join("my-prompt.md");
        assert_eq!(
            render_prompt("my-prompt.md", Some(root), "Model").unwrap(),
            CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model")
        );
        std::fs::write(&path, "CUSTOM {{FAKE_MODEL_NAME}}").unwrap();
        assert_eq!(
            render_prompt("my-prompt.md", Some(root), "Model").unwrap(),
            "CUSTOM Model"
        );
        std::fs::write(&path, " \n\t").unwrap();
        assert_eq!(
            render_prompt("my-prompt.md", Some(root), "Model").unwrap(),
            CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model")
        );
        std::fs::write(&path, [0xff]).unwrap();
        let error = render_prompt("my-prompt.md", Some(root), "Model").unwrap_err();
        assert!(error.to_string().contains(&path.display().to_string()));
    }

    #[test]
    fn default_selection_ignores_legacy_compaction_file() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(root.join("compaction.md"), "LEGACY_OPENCODE_PROMPT").unwrap();
        assert_eq!(
            render_prompt(DEFAULT_PROMPT_FILE, Some(root), "Model").unwrap(),
            CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "Model")
        );
        assert_eq!(
            render_prompt("compaction.md", Some(root), "Model").unwrap(),
            "LEGACY_OPENCODE_PROMPT"
        );
    }

    #[test]
    fn list_scans_regular_visible_files_and_ignores_directories_and_hidden() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        assert!(list_prompt_files(root).unwrap().is_empty());
        std::fs::create_dir(root.join("subdir")).unwrap();
        std::fs::write(root.join("b.md"), "b").unwrap();
        std::fs::write(root.join("a.txt"), "a").unwrap();
        std::fs::write(root.join(".hidden.md"), "hidden").unwrap();
        std::fs::write(root.join("A.md"), "upper").unwrap();
        assert_eq!(
            list_prompt_files(root).unwrap(),
            vec!["A.md", "a.txt", "b.md"]
        );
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
