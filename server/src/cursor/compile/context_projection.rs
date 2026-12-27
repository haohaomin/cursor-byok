//! Keeps Run-level additions consistent across new and live context snapshots.
use crate::{
    cursor::{prompting::Mode, protocol::proto::agent::v1 as pb},
    model::{CanonicalMessage, ContentPart::Text, MessageContent, Origin, Role},
    Result,
};

/// Run-level inputs needed to project later context snapshots consistently.
#[derive(Clone)]
pub(crate) struct ContextProjection {
    pub local_rules_dir: Option<std::path::PathBuf>,
    pub subagent_models: String,
    pub subagent_type: Option<String>,
    pub project_root: bool,
}

impl super::CursorRunContext {
    pub(crate) fn update_roles(&mut self, context: &mut pb::RequestContext) {
        super::subagents::resolve(
            context,
            &self.exec.subagent_roles,
            self.context_projection.subagent_type.as_deref(),
        );
        self.exec.subagent_roles = super::subagents::snapshot(context).into();
    }

    pub(crate) fn live_context(
        &mut self,
        event_id: &str,
        snapshot: Option<&pb::RequestContext>,
        mode: i32,
    ) -> Result<Option<CanonicalMessage>> {
        let projection = &self.context_projection;
        let mode = super::prompt_mode(mode, projection.subagent_type.as_deref())?;
        let mut omitted;
        let turn = match snapshot {
            Some(context) => projection.for_turn(context, mode),
            None => {
                let Some(previous) = self.queued_context.as_deref() else {
                    return Ok(None);
                };
                omitted = pb::RequestContext {
                    custom_subagents_info_complete: Some(false),
                    ..Default::default()
                };
                super::subagents::resolve(
                    &mut omitted,
                    &self.exec.subagent_roles,
                    projection.subagent_type.as_deref(),
                );
                let mut turn = projection.for_turn(&omitted, mode);
                if !turn.inherit_workspace(previous) {
                    return Ok(None);
                }
                turn
            }
        };
        // The Run deduplicates against the committed history. Later inputs can
        // arrive before that commit, so track the last queued context as well.
        let message = turn.compile(event_id, &[])?;
        if let Some(message) = &message {
            self.queued_context = Some(message.clone().into());
        }
        Ok(message)
    }
}

impl ContextProjection {
    pub(super) fn for_turn<'a>(
        &'a self,
        context: &'a pb::RequestContext,
        mode: Mode,
    ) -> TurnContext<'a> {
        let policy = [
            self.subagent_models.clone(),
            super::subagents::instructions(self.subagent_type.as_deref(), context),
            if self.project_root {
                crate::cursor::projects::MESSAGE_INSTRUCTIONS.into()
            } else {
                String::new()
            },
        ]
        .into_iter()
        .filter(|section| !section.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
        TurnContext {
            local_rules_dir: self.local_rules_dir.as_deref(),
            context,
            mode,
            policy,
            inherited: None,
            debug: None,
        }
    }
}

/// Workspace snapshots and Run settings change independently. Keep their
/// boundary in checkpoint text parts, never infer it by parsing user text.
pub(super) struct TurnContext<'a> {
    context: &'a pb::RequestContext,
    mode: Mode,
    policy: String,
    local_rules_dir: Option<&'a std::path::Path>,
    inherited: Option<&'a [crate::model::ContentPart]>,
    debug: Option<&'a str>,
}

impl<'a> TurnContext<'a> {
    pub(super) fn inherit_workspace(&mut self, previous: &'a CanonicalMessage) -> bool {
        if let MessageContent::Parts { parts, .. } = &previous.content {
            if let [workspace @ .., Text { text: logging }, Text { .. }] = parts.as_slice() {
                if workspace.len() % 2 == 1 && workspace.iter().all(|p| matches!(p, Text { .. })) {
                    self.inherited = Some(workspace);
                    if self.mode == Mode::Debug && !logging.is_empty() {
                        self.debug = Some(logging);
                    }
                    return true;
                }
            }
        }
        false
    }

    pub(super) fn compile(
        &self,
        event_id: &str,
        history: &[CanonicalMessage],
    ) -> Result<Option<CanonicalMessage>> {
        let mut parts = match self.inherited {
            Some(saved) => saved.to_vec(),
            None => super::break_messages::workspace_text(self.context, history)?
                .into_iter()
                .map(|text| Text { text })
                .collect(),
        };
        let mut policy = String::new();
        if let Some(directory) = self.local_rules_dir {
            let globals = parts
                .iter()
                .skip(1)
                .step_by(2)
                .filter_map(|part| match part {
                    Text { text } => Some(text.as_str()),
                    _ => None,
                });
            policy.push_str("\n\n");
            policy.push_str(&super::context::local_rules(directory, globals));
        }
        if !self.policy.is_empty() {
            policy.push_str("\n\n");
            policy.push_str(&self.policy);
        }
        // Logging coordinates only survive a continuation of the same Debug
        // session. Leaving the mode must retire them even without a snapshot.
        let logging = match self.debug {
            Some(previous) => previous.to_owned(),
            None if self.mode == Mode::Debug || self.context.debug_mode_config.is_some() => {
                format!(
                    "\n\n{}",
                    super::context::debug_logging(self.context.debug_mode_config.as_ref())
                )
            }
            None => String::new(),
        };
        parts.push(Text { text: logging });
        parts.push(Text { text: policy });
        let message = CanonicalMessage {
            message_id: format!("request-context:{event_id}"),
            role: Role::User,
            origin: Origin::Prompt,
            content: MessageContent::Parts {
                parts,
                subagent_roles: super::subagents::snapshot(self.context),
            },
            runtime_event_id: None,
        };
        Ok(should_project_request_context(history, &message).then_some(message))
    }
}

#[cfg(test)]
pub(super) fn compile_request_context(
    event_id: &str,
    policy: &str,
    context: &pb::RequestContext,
    history: &[CanonicalMessage],
) -> Result<Option<CanonicalMessage>> {
    TurnContext {
        context,
        mode: Mode::Agent,
        local_rules_dir: None,
        policy: policy.into(),
        inherited: None,
        debug: None,
    }
    .compile(event_id, history)
}

fn should_project_request_context(
    history: &[CanonicalMessage],
    current: &CanonicalMessage,
) -> bool {
    history
        .iter()
        .rev()
        .find(|message| crate::model::is_context(message))
        .is_none_or(|previous| previous.content != current.content)
}
