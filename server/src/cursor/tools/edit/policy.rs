//! File operations available to the current Cursor run.
use super::plan::PlanEdits;
use crate::cursor::protocol::proto::agent::v1 as pb;

#[derive(Clone, Debug, Default)]
pub enum EditPolicy {
    #[default]
    Normal,
    Ask,
    Plan(PlanEdits),
}

impl EditPolicy {
    pub(crate) fn new(mode: i32, env: Option<&pb::RequestContextEnv>) -> Self {
        match pb::AgentMode::try_from(mode) {
            Ok(pb::AgentMode::Ask) => Self::Ask,
            Ok(pb::AgentMode::Plan) => Self::Plan(PlanEdits::new(env)),
            _ => Self::Normal,
        }
    }

    pub(crate) fn validate(&self, path: &str) -> Result<(), String> {
        match self {
            Self::Normal => Ok(()),
            Self::Ask => Err("Ask mode is read-only. Do not edit files.".into()),
            Self::Plan(plan) => plan.validate(path),
        }
    }

    pub(crate) fn delete_denial(&self) -> Option<&'static str> {
        match self {
            Self::Normal => None,
            Self::Ask => Some("Ask mode is read-only. Do not delete files."),
            Self::Plan(_) => Some("Plan mode does not allow file deletion."),
        }
    }
}
