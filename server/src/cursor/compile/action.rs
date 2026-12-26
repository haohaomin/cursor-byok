//! Classifies Cursor actions and selects their message delivery behavior.

use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{CanonicalMessage, RunId},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MessageDelivery {
    Ignore,
    InsertMessages,
    /// Needs a model follow-up, so it cannot be consumed by a summary-only Run.
    BackgroundCompletion,
    BreakMessages,
}

impl MessageDelivery {
    pub(crate) fn needs_follow_up(self) -> bool {
        matches!(self, Self::BreakMessages | Self::BackgroundCompletion)
    }
}

#[derive(Clone, Debug)]
pub struct CompiledMessages {
    pub event_id: String,
    pub target_run_id: Option<RunId>,
    pub messages: Vec<CanonicalMessage>,
    pub delivery: MessageDelivery,
    /// Native turns travel with the accepted batch, including during Run handoff.
    pub turn_users: Vec<pb::UserMessage>,
}

impl CompiledMessages {
    pub fn ignored(event_id: impl Into<String>) -> Self {
        Self {
            event_id: event_id.into(),
            target_run_id: None,
            messages: Vec::new(),
            delivery: MessageDelivery::Ignore,
            turn_users: Vec::new(),
        }
    }
}

pub fn delivery(action: &pb::conversation_action::Action) -> MessageDelivery {
    use pb::conversation_action::Action;
    match action {
        Action::BackgroundTaskCompletionAction(_) => MessageDelivery::BackgroundCompletion,
        Action::AsyncAskQuestionCompletionAction(_)
        | Action::SubscriptionNotificationAction(_)
        | Action::GoalContinuationAction(_) => MessageDelivery::InsertMessages,
        Action::UserMessageAction(_) | Action::InjectContextAction(_) => {
            MessageDelivery::BreakMessages
        }
        // Foreground handoff markers do not add a user or model message.
        Action::BackgroundShellAction(_)
        | Action::BackgroundSubagentAction(_)
        | Action::CancelAction(_)
        | Action::CancelSubagentAction(_)
        | Action::ResumeAction(_)
        | Action::SummarizeAction(_)
        | Action::ShellCommandAction(_)
        | Action::StartPlanAction(_)
        | Action::ExecutePlanAction(_) => MessageDelivery::Ignore,
    }
}

/// Both native summary actions and the user command create summary-only Runs.
pub(crate) fn is_compaction(action: &pb::conversation_action::Action) -> bool {
    match action {
        pb::conversation_action::Action::SummarizeAction(_) => true,
        pb::conversation_action::Action::UserMessageAction(action) => action
            .user_message
            .as_ref()
            .is_some_and(|user| user.is_direct_user_input() && user.text.trim() == "/summarize"),
        _ => false,
    }
}
