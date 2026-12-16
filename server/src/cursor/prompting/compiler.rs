//! Compiles stable Prompt specifications for Cursor modes.
use std::{collections::BTreeMap, path::PathBuf};

use crate::{
    compaction_presets::DEFAULT_PROMPT_FILE,
    model::{ModelSpec, PromptSpec, ToolDefinition},
    Error, Result,
};

use super::{assets::runtime_expression, CursorPromptSettings, Mode, PromptAssets};

#[derive(Clone)]
pub struct PromptCompiler {
    assets: PromptAssets,
    overrides: CursorPromptSettings,
    compaction_prompts_dir: Option<PathBuf>,
    compaction_prompt_file: String,
}

impl PromptCompiler {
    pub fn new(assets: PromptAssets) -> Self {
        Self {
            assets,
            overrides: CursorPromptSettings::default(),
            compaction_prompts_dir: None,
            compaction_prompt_file: DEFAULT_PROMPT_FILE.to_string(),
        }
    }

    pub fn with_compaction_prompts_dir(assets: PromptAssets, path: PathBuf) -> Self {
        Self {
            compaction_prompts_dir: Some(path),
            ..Self::new(assets)
        }
    }

    pub fn with_overrides(&self, overrides: CursorPromptSettings) -> Result<Self> {
        overrides.validate()?;
        Ok(Self {
            overrides,
            ..self.clone()
        })
    }

    pub fn with_compaction_prompt_file(mut self, file: String) -> Self {
        self.compaction_prompt_file = file;
        self
    }

    pub(crate) fn compaction_prompts_dir(&self) -> Option<PathBuf> {
        self.compaction_prompts_dir.clone()
    }

    pub fn runtime_message(&self, mode: Mode, values: &BTreeMap<&str, String>) -> Result<String> {
        render(&self.assets.mode(mode).runtime, values)
    }

    pub(crate) fn enable_project_messages(&self, prompt: &mut PromptSpec) -> Result<()> {
        append_dynamic_tools(
            &mut prompt.tools,
            vec![self.assets.project_message_tool.clone()],
        )
    }

    pub fn prompt_spec(
        &self,
        mode: Mode,
        model: &ModelSpec,
        dynamic_tools: &[ToolDefinition],
        suppress_subagent_progress: bool,
    ) -> Result<PromptSpec> {
        let mut tools = self.tools(mode, suppress_subagent_progress);
        let mut dynamic_tools = dynamic_tools.to_vec();
        dynamic_tools.sort_by(|left, right| left.name.cmp(&right.name));
        append_dynamic_tools(&mut tools, dynamic_tools)?;
        if !model.supports_image_generation {
            tools.retain(|tool| tool.name != "GenerateImage");
        }
        let fake_model_name = model
            .display_name
            .as_deref()
            .unwrap_or(model.model_id.as_str());
        // Only read the selected prompt file when this snapshot does not replace it.
        let instructions = if mode == Mode::Compaction && self.overrides.document(mode).is_none() {
            crate::compaction_presets::render_prompt(
                &self.compaction_prompt_file,
                self.compaction_prompts_dir.as_deref(),
                fake_model_name,
            )
        } else {
            self.overrides
                .instructions(mode, &self.assets.mode(mode).prompt, fake_model_name)
        };
        Ok(PromptSpec {
            instructions,
            tools,
        })
    }

    fn tools(&self, mode: Mode, suppress_subagent_progress: bool) -> Vec<ToolDefinition> {
        let mut tools = self.assets.mode(mode).tools.clone();
        if mode == Mode::Subagent && suppress_subagent_progress {
            tools.retain(|tool| tool.name != "UpdateCurrentStep");
        }
        tools
    }
}

fn render(template: &str, values: &BTreeMap<&str, String>) -> Result<String> {
    let expression = runtime_expression();
    let mut output = String::with_capacity(template.len());
    let mut cursor = 0;
    for capture in expression.captures_iter(template) {
        let token = capture.get(0).expect("runtime template token");
        let name = &capture[1];
        let value = values
            .get(name)
            .ok_or_else(|| Error::Protocol(format!("runtime template value is missing: {name}")))?;
        output.push_str(&template[cursor..token.start()]);
        output.push_str(value);
        cursor = token.end();
    }
    output.push_str(&template[cursor..]);
    Ok(output.trim().to_string())
}

fn append_dynamic_tools(
    tools: &mut Vec<ToolDefinition>,
    additions: Vec<ToolDefinition>,
) -> Result<()> {
    for tool in additions {
        if tools.iter().any(|existing| existing.name == tool.name) {
            return Err(Error::Protocol(format!(
                "dynamic MCP tool conflicts with a mode tool: {}",
                tool.name
            )));
        }
        tools.push(tool);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compaction_prompt_override_reloads_without_affecting_other_modes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("custom.md");
        let assets = PromptAssets::embedded().unwrap();
        let compiler =
            PromptCompiler::with_compaction_prompts_dir(assets, directory.path().to_path_buf())
                .with_compaction_prompt_file("custom.md".into());
        let model = ModelSpec::new("test-model");
        let default_compaction = compiler
            .prompt_spec(Mode::Compaction, &model, &[], false)
            .unwrap();
        let default_agent = compiler
            .prompt_spec(Mode::Agent, &model, &[], false)
            .unwrap();
        assert_eq!(
            default_compaction.instructions,
            crate::compaction_presets::CURSOR_PROMPT.replace("{{FAKE_MODEL_NAME}}", "test-model")
        );

        std::fs::write(&path, "custom {{FAKE_MODEL_NAME}} summary").unwrap();
        let custom_compaction = compiler
            .prompt_spec(Mode::Compaction, &model, &[], false)
            .unwrap();
        assert_eq!(custom_compaction.instructions, "custom test-model summary");
        assert_eq!(
            compiler
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            default_agent.instructions
        );

        std::fs::write(&path, " \n").unwrap();
        assert_eq!(
            compiler
                .prompt_spec(Mode::Compaction, &model, &[], false)
                .unwrap()
                .instructions,
            default_compaction.instructions
        );
        std::fs::write(&path, [0xff]).unwrap();
        assert_eq!(
            compiler
                .prompt_spec(Mode::Compaction, &model, &[], false)
                .unwrap()
                .instructions,
            default_compaction.instructions
        );
    }

    #[test]
    fn selected_compaction_file_loads_its_content() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(
            root.join("opencode.md"),
            "OPENCODE {{FAKE_MODEL_NAME}} summary",
        )
        .unwrap();
        let assets = PromptAssets::embedded().unwrap();
        let base = PromptCompiler::new(assets.clone());
        let compiler = PromptCompiler::with_compaction_prompts_dir(assets, root.to_path_buf())
            .with_compaction_prompt_file("opencode.md".into());
        let model = ModelSpec::new("test-model");
        let prompt = compiler
            .prompt_spec(Mode::Compaction, &model, &[], false)
            .unwrap()
            .instructions;
        assert_eq!(prompt, "OPENCODE test-model summary");
        // Other modes stay on the Cursor mode assets.
        assert_eq!(
            compiler
                .prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions,
            base.prompt_spec(Mode::Agent, &model, &[], false)
                .unwrap()
                .instructions
        );
    }
}
