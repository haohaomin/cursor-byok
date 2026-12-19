//! Projects only the running custom subagent's role into append-only context.
use crate::cursor::protocol::proto::agent::v1 as pb;

use super::context::{neutralize_prompt_body, xml};
use crate::model::SubagentRole;

pub(super) fn snapshot(context: &pb::RequestContext) -> Vec<SubagentRole> {
    context
        .custom_subagents
        .iter()
        .map(|agent| SubagentRole {
            name: agent.name.clone(),
            description: agent.description.clone(),
            prompt: agent.prompt.clone(),
            model: agent.model.clone(),
            force_default_model: agent.force_default_model,
            readonly: agent.permission_mode() == pb::CustomSubagentPermissionMode::Readonly,
        })
        .collect()
}

/// A partial directory may add restrictions, but only a replacement can revoke them.
pub(super) fn resolve(
    context: &mut pb::RequestContext,
    previous: &[SubagentRole],
    selected: Option<&str>,
) {
    use pb::CustomSubagentPermissionMode::Readonly;
    if context.custom_subagents_info_complete == Some(false) {
        for saved in previous {
            if let Some(current) = context
                .custom_subagents
                .iter_mut()
                .find(|role| role.name == saved.name)
            {
                if saved.readonly {
                    current.permission_mode = Readonly as i32;
                }
            } else {
                context.custom_subagents.push(pb::CustomSubagent {
                    name: saved.name.clone(),
                    description: saved.description.clone(),
                    prompt: saved.prompt.clone(),
                    model: saved.model.clone(),
                    force_default_model: saved.force_default_model,
                    permission_mode: if saved.readonly { Readonly as i32 } else { 0 },
                    ..Default::default()
                });
            }
        }
    }
    // Only the selected child may retain its prompt. Parent Task dispatch
    // needs names and permissions, never the body of an unselected role.
    for agent in &mut context.custom_subagents {
        if agent.name.is_empty() || Some(agent.name.as_str()) != selected {
            agent.prompt.clear();
        }
    }
}

// State is explicit even when no role is selected: omission cannot revoke
// instructions that remain in append-only history.
const INACTIVE: &str = "<custom_subagent active=\"false\">\nNo custom subagent role is active. Previous custom subagent instructions no longer apply.\n</custom_subagent>";

pub(super) fn instructions(selected: Option<&str>, context: &pb::RequestContext) -> String {
    let Some(agent) = selected.filter(|name| !name.is_empty()).and_then(|name| {
        context
            .custom_subagents
            .iter()
            .find(|agent| agent.name == name)
    }) else {
        return INACTIVE.to_owned();
    };
    let mut instructions = if agent.prompt.trim().is_empty() {
        INACTIVE.to_owned()
    } else {
        format!(
            "<custom_subagent active=\"true\" name=\"{}\">\nApply the following instructions for your current subagent role, replacing any previous custom subagent instructions.\n{}\n\n{}\n</custom_subagent>",
            xml(&agent.name),
            neutralize_prompt_body(&agent.description),
            neutralize_prompt_body(&agent.prompt),
        )
    };
    // Role permissions can change independently of the prompt body. Keep
    // them in the current snapshot, including roles without a custom prompt.
    if agent.permission_mode() == pb::CustomSubagentPermissionMode::Readonly {
        instructions.push_str("\nThis role is read-only. Do not create, modify or delete files, including via shell commands or other tools.");
    }
    instructions
}
