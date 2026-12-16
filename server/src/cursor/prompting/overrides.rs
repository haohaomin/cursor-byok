//! User-authored Cursor system prompt documents, captured once per Run.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::Mode;
use crate::{Error, Result};

pub const MAX_PROMPT_DOCUMENT_BYTES: usize = 65_536;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CursorPromptSettings {
    pub enabled: bool,
    pub common_prefix: String,
    /// Absent means default; an explicitly empty document removes the instructions.
    pub modes: BTreeMap<Mode, String>,
}

impl CursorPromptSettings {
    pub fn validate(&self) -> Result<()> {
        for text in std::iter::once(&self.common_prefix).chain(self.modes.values()) {
            if text.len() > MAX_PROMPT_DOCUMENT_BYTES {
                return Err(Error::Config(format!(
                    "Cursor prompt document exceeds {MAX_PROMPT_DOCUMENT_BYTES} UTF-8 bytes"
                )));
            }
        }
        Ok(())
    }

    pub fn document(&self, mode: Mode) -> Option<&str> {
        self.enabled
            .then(|| self.modes.get(&mode).map(String::as_str))
            .flatten()
    }

    pub(super) fn instructions(&self, mode: Mode, default: &str, model_name: &str) -> String {
        let prompt = self.document(mode).unwrap_or(default);
        let instructions =
            if self.enabled && mode != Mode::Compaction && !self.common_prefix.is_empty() {
                format!("{}\n\n{prompt}", self.common_prefix)
            } else {
                prompt.to_owned()
            };
        instructions.replace("{{FAKE_MODEL_NAME}}", model_name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursor::prompting::{PromptAssets, PromptCompiler};
    use crate::model::ModelSpec;

    #[test]
    fn all_seven_modes_replace_only_system_text_and_keep_runtime_and_tools() {
        let assets = PromptAssets::embedded().unwrap();
        let base = PromptCompiler::new(assets.clone());
        let settings = CursorPromptSettings {
            enabled: true,
            common_prefix: "共同 {{FAKE_MODEL_NAME}}".into(),
            modes: Mode::ALL
                .into_iter()
                .map(|mode| (mode, format!("{mode:?} {{{{FAKE_MODEL_NAME}}}}")))
                .collect(),
        };
        let custom = base.with_overrides(settings.clone()).unwrap();
        let model = ModelSpec::new("my-model");
        for mode in Mode::ALL {
            let expected = if mode == Mode::Compaction {
                settings.modes[&mode].clone()
            } else {
                format!("共同 my-model\n\n{}", settings.modes[&mode])
            };
            let prompt = custom.prompt_spec(mode, &model, &[], false).unwrap();
            assert_eq!(
                prompt.instructions,
                expected.replace("{{FAKE_MODEL_NAME}}", "my-model")
            );
            assert_eq!(
                prompt.tools,
                base.prompt_spec(mode, &model, &[], false).unwrap().tools
            );
            let values: BTreeMap<&str, String> = [
                "OPEN_FILES",
                "SELECTED_CONTEXT",
                "ACTION_CONTEXT",
                "TIMESTAMP",
                "USER_QUERY",
                "DEBUG_SERVER_ENDPOINT",
                "DEBUG_LOG_PATH",
                "DEBUG_SESSION_ID",
            ]
            .into_iter()
            .map(|key| (key, format!("{key}-value")))
            .collect();
            assert_eq!(
                custom.runtime_message(mode, &values).unwrap(),
                base.runtime_message(mode, &values).unwrap()
            );
        }
    }

    #[test]
    fn absent_empty_disabled_and_restored_documents_remain_distinct() {
        let base = PromptCompiler::new(PromptAssets::embedded().unwrap());
        let model = ModelSpec::new("model");
        let original = base
            .prompt_spec(Mode::Agent, &model, &[], false)
            .unwrap()
            .instructions;
        let mut settings = CursorPromptSettings {
            enabled: true,
            ..Default::default()
        };
        assert_eq!(
            base.with_overrides(settings.clone())
                .unwrap()
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            original
        );
        settings.modes.insert(Mode::Agent, String::new());
        assert_eq!(
            base.with_overrides(settings.clone())
                .unwrap()
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            ""
        );
        settings.enabled = false;
        assert_eq!(
            base.with_overrides(settings.clone())
                .unwrap()
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            original
        );
        settings.enabled = true;
        settings.modes.remove(&Mode::Agent);
        assert_eq!(
            base.with_overrides(settings)
                .unwrap()
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            original
        );
    }

    #[test]
    fn compaction_override_has_priority_and_placeholders_are_not_recursive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("custom.md");
        std::fs::write(&path, "FILE {{FAKE_MODEL_NAME}}").unwrap();
        let base = PromptCompiler::with_compaction_prompts_dir(
            PromptAssets::embedded().unwrap(),
            dir.path().to_path_buf(),
        )
        .with_compaction_prompt_file("custom.md".into());
        let model = ModelSpec::new("literal {{FAKE_MODEL_NAME}}");
        assert_eq!(
            base.prompt_spec(Mode::Compaction, &model, &[], false)
                .unwrap()
                .instructions,
            "FILE literal {{FAKE_MODEL_NAME}}"
        );
        std::fs::write(&path, [0xff]).unwrap();
        let custom = base
            .with_overrides(CursorPromptSettings {
                enabled: true,
                common_prefix: "not-for-summary".into(),
                modes: [(Mode::Compaction, "CUSTOM {{FAKE_MODEL_NAME}}".into())].into(),
            })
            .unwrap();
        assert_eq!(
            custom
                .prompt_spec(Mode::Compaction, &model, &[], false)
                .unwrap()
                .instructions,
            "CUSTOM literal {{FAKE_MODEL_NAME}}"
        );
        assert_eq!(
            base.prompt_spec(Mode::Compaction, &model, &[], false)
                .unwrap()
                .instructions,
            crate::compaction_presets::CURSOR_PROMPT
                .replace("{{FAKE_MODEL_NAME}}", "literal {{FAKE_MODEL_NAME}}")
        );
    }
}
