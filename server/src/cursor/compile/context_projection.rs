//! Keeps Run-level additions consistent across new and live context snapshots.
use crate::{
    cursor::{prompting::Mode, protocol::proto::agent::v1 as pb},
    model::CanonicalMessage,
    Result,
};

/// Run-level inputs needed to project later context snapshots consistently.
#[derive(Clone)]
pub(crate) struct ContextProjection {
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
}

impl ContextProjection {
    pub(super) fn additional(&self, context: &pb::RequestContext, mode: Mode) -> String {
        [
            if mode == Mode::Debug || context.debug_mode_config.is_some() {
                super::context::debug_logging(context.debug_mode_config.as_ref())
            } else {
                String::new()
            },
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
        .join("\n\n")
    }

    pub(crate) fn compile(
        &self,
        event_id: &str,
        context: &pb::RequestContext,
        mode: i32,
    ) -> Result<Option<CanonicalMessage>> {
        let mode = super::prompt_mode(mode, self.subagent_type.as_deref())?;
        // The Run owns the latest committed context. Compilation must not dedupe
        // against a snapshot that can become stale before this event is queued.
        super::break_messages::compile_request_context(
            event_id,
            &self.additional(context, mode),
            context,
            &[],
        )
    }
}
