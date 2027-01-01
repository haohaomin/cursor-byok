//! Compiles stable Prompt specifications for Cursor modes.
use std::{collections::BTreeMap, path::PathBuf};

use crate::{
    model::{ModelSpec, PromptSpec, ToolDefinition},
    Error, Result,
};

use super::{assets::runtime_expression, CursorPromptSettings, Mode, PromptAssets};

#[derive(Clone)]
pub struct PromptCompiler {
    assets: PromptAssets,
    overrides: CursorPromptSettings,
    compaction_prompts_dir: Option<PathBuf>,
}

impl PromptCompiler {
    pub fn new(assets: PromptAssets) -> Self {
        Self {
            assets,
            overrides: CursorPromptSettings::default(),
            compaction_prompts_dir: None,
        }
    }

    pub fn with_compaction_prompts_dir(assets: PromptAssets, path: PathBuf) -> Self {
        Self {
            assets,
            overrides: CursorPromptSettings::default(),
            compaction_prompts_dir: Some(path),
        }
    }

    pub fn with_overrides(&self, overrides: CursorPromptSettings) -> Result<Self> {
        overrides.validate()?;
        Ok(Self {
            overrides,
            ..self.clone()
        })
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

    pub(crate) fn enable_agent_messages(
        &self,
        prompt: &mut PromptSpec,
        to_parent: bool,
    ) -> Result<()> {
        let mut tool = self.assets.agent_message_tool.clone();
        if to_parent {
            tool.description = "Queue a progress update or blocker for your parent agent. Set agent_id to `parent`. Only your parent can receive these messages. A queued receipt does not mean the parent has read the message. Continue your task and return your final answer normally.".into();
            tool.parameters["properties"]["agent_id"] =
                serde_json::json!({"type":"string","enum":["parent"]});
        }
        append_dynamic_tools(&mut prompt.tools, vec![tool])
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
        let instructions =
            self.overrides
                .instructions(mode, &self.assets.mode(mode).prompt, fake_model_name);
        Ok(PromptSpec {
            instructions,
            tools,
        })
    }

    pub(crate) fn compaction_prompt(&self, model: &ModelSpec, file: &str) -> Result<PromptSpec> {
        let mode = Mode::Compaction;
        let mut prompt = self.prompt_spec(mode, model, &[], false)?;
        if !file.is_empty() && self.overrides.document(mode).is_none() {
            let path =
                crate::config::compaction::selected(self.compaction_prompts_dir.as_deref(), file)?;
            prompt.instructions = crate::config::render_compaction_prompt(
                path.as_deref(),
                &self.assets.mode(mode).prompt,
                model.display_name.as_deref().unwrap_or(&model.model_id),
            )?;
        }
        Ok(prompt)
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
    fn conversation_modes_keep_the_users_language_and_workspace_relative_citations() {
        let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
        let model = ModelSpec::new("test-model");
        for mode in [
            Mode::Agent,
            Mode::Ask,
            Mode::Plan,
            Mode::Debug,
            Mode::Multitask,
            Mode::Subagent,
        ] {
            let prompt = compiler.prompt_spec(mode, &model, &[], false).unwrap();
            let (communication, citing) = prompt.instructions.split_once("<citing_code>").unwrap();
            assert!(
                communication.contains("language of the user's request")
                    && communication.contains("tool results"),
                "{mode:?} lacks guidance for multilingual tool output"
            );
            let (rule, _) = citing.split_once("</citing_code>").unwrap();
            assert!(rule.contains("workspace-relative path"), "{mode:?}");
            assert!(rule.contains("directory components"), "{mode:?}");
            assert!(
                rule.contains("folder display name only if it is unique")
                    && rule.contains("duplicate or unknown"),
                "{mode:?} must not point ambiguous links at the first workspace folder"
            );
            assert!(rule.contains("absolute POSIX path"), "{mode:?}");
            assert!(
                rule.contains("slash or backslash")
                    && rule.contains("leading or trailing whitespace"),
                "{mode:?} must account for folder splitting and trimmed code reference paths"
            );
            assert!(
                rule.contains("Windows") && rule.contains("plain text for literal `%NAME%`"),
                "{mode:?} must avoid links that expand Windows environment variables"
            );
            assert!(rule.contains("startLine:endLine:filepath"), "{mode:?}");
            assert!(
                rule.contains("```12:15:app/components/Todo.tsx"),
                "{mode:?}"
            );
        }
    }

    #[test]
    fn compaction_prompt_override_reloads_without_affecting_other_modes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("compaction.md");
        let assets = PromptAssets::embedded().unwrap();
        let compiler =
            PromptCompiler::with_compaction_prompts_dir(assets, directory.path().to_owned());
        let model = ModelSpec::new("test-model");
        let default_compaction = compiler.compaction_prompt(&model, "compaction.md").unwrap();
        let default_agent = compiler
            .prompt_spec(Mode::Agent, &model, &[], false)
            .unwrap();

        std::fs::write(&path, "custom {{FAKE_MODEL_NAME}} summary").unwrap();
        assert_eq!(
            compiler.compaction_prompt(&model, "").unwrap().instructions,
            default_compaction.instructions,
            "an unselected file must not replace the default"
        );
        let custom_compaction = compiler.compaction_prompt(&model, "compaction.md").unwrap();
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
                .compaction_prompt(&model, "compaction.md")
                .unwrap()
                .instructions,
            default_compaction.instructions
        );
    }
}
