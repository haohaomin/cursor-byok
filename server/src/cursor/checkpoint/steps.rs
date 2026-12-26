//! Buffers Conversation steps that have not yet been persisted.
use std::time::Duration;

use crate::cursor::{
    protocol::proto::agent::v1 as pb,
    tools::tool_call_result::{FileChange, ToolCompletion},
};

#[derive(Default)]
pub struct PendingSteps {
    pub(super) inherited_tasks: Vec<crate::store::CursorToolCompletion>,
    pub(super) announcements: Vec<pb::AgentServerMessage>,
    pub(super) next_users: Vec<pb::UserMessage>,
    pub steps: Vec<pb::ConversationStep>,
    pub read_paths: Vec<String>,
    pub(crate) file_changes: Vec<(usize, FileChange)>,
}

#[derive(Default)]
pub struct StepBuffer {
    inherited_tasks: Vec<crate::store::CursorToolCompletion>,
    announcements: Vec<pb::AgentServerMessage>,
    next_users: Vec<pb::UserMessage>,
    steps: Vec<pb::ConversationStep>,
    read_paths: Vec<String>,
    text: String,
    thinking: String,
    file_changes: Vec<(usize, FileChange)>,
}

pub(super) fn record_read_path(paths: &mut Vec<String>, call: &pb::ToolCall) {
    let Some(pb::tool_call::Tool::ReadToolCall(read)) = &call.tool else {
        return;
    };
    if !matches!(
        read.result
            .as_ref()
            .and_then(|result| result.result.as_ref()),
        Some(pb::read_tool_result::Result::Success(_))
    ) {
        return;
    }
    if let Some(path) = read.args.as_ref().map(|args| &args.path) {
        if !path.is_empty() && !paths.contains(path) {
            paths.push(path.clone());
        }
    }
}

impl StepBuffer {
    pub fn text_delta(&mut self, delta: &str) {
        self.text.push_str(delta);
    }

    pub fn finish_text(&mut self) {
        if self.text.is_empty() {
            return;
        }
        self.steps.push(pb::ConversationStep {
            message: Some(pb::conversation_step::Message::AssistantMessage(
                pb::AssistantMessage {
                    text: std::mem::take(&mut self.text),
                },
            )),
        });
    }

    pub fn thinking_delta(&mut self, delta: &str) {
        self.thinking.push_str(delta);
    }

    pub fn finish_thinking(&mut self, duration: Duration) {
        if self.thinking.is_empty() {
            return;
        }
        self.steps.push(pb::ConversationStep {
            message: Some(pb::conversation_step::Message::ThinkingMessage(
                pb::ThinkingMessage {
                    text: std::mem::take(&mut self.thinking),
                    duration_ms: duration.as_millis().min(u32::MAX as u128) as u32,
                },
            )),
        });
    }

    pub(crate) fn inherit_task(&mut self, task: crate::store::CursorToolCompletion) {
        self.inherited_tasks.push(task);
    }

    pub fn tool_completed(&mut self, completion: &ToolCompletion) {
        if let Some(change) = &completion.file_change {
            self.file_changes.push((self.steps.len(), change.clone()));
        }
        record_read_path(&mut self.read_paths, completion.tool_call());
        self.steps.push(pb::ConversationStep {
            message: Some(pb::conversation_step::Message::ToolCall(
                completion.tool_call().clone(),
            )),
        });
    }

    pub fn finish_model_attempt(&mut self) {
        self.finish_text();
        self.finish_thinking(Duration::ZERO);
    }

    pub fn discard_model_output(&mut self) {
        self.text.clear();
        self.thinking.clear();
        for (index, _) in &mut self.file_changes {
            *index = self.steps[..*index]
                .iter()
                .filter(|step| {
                    matches!(
                        step.message,
                        Some(pb::conversation_step::Message::ToolCall(_))
                    )
                })
                .count();
        }
        self.steps.retain(|step| {
            !matches!(
                step.message,
                Some(
                    pb::conversation_step::Message::AssistantMessage(_)
                        | pb::conversation_step::Message::ThinkingMessage(_)
                )
            )
        });
    }

    pub(crate) fn announce_after_save(&mut self, event: pb::AgentServerMessage) {
        self.announcements.push(event);
    }

    pub(crate) fn start_next_turn(&mut self, user: pb::UserMessage) {
        self.finish_model_attempt();
        self.next_users.push(user);
    }

    pub fn take(&mut self) -> PendingSteps {
        PendingSteps {
            inherited_tasks: std::mem::take(&mut self.inherited_tasks),
            announcements: std::mem::take(&mut self.announcements),
            next_users: std::mem::take(&mut self.next_users),
            steps: std::mem::take(&mut self.steps),
            read_paths: std::mem::take(&mut self.read_paths),
            file_changes: std::mem::take(&mut self.file_changes),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discarded_narration_keeps_file_snapshots_attached_to_their_tools() {
        let mut buffer = StepBuffer::default();
        for index in 0..2 {
            buffer.text_delta("interrupted narration");
            buffer.finish_text();
            buffer.file_changes.push((
                buffer.steps.len(),
                FileChange {
                    path: format!("file-{index}"),
                    before: None,
                    before_is_known: true,
                    after: Some("new".into()),
                },
            ));
            buffer.steps.push(pb::ConversationStep {
                message: Some(pb::conversation_step::Message::ToolCall(pb::ToolCall {
                    tool_call_id: Some(format!("edit-{index}")),
                    ..Default::default()
                })),
            });
        }
        buffer.discard_model_output();
        let pending = buffer.take();
        assert_eq!(pending.steps.len(), 2);
        for (index, change) in pending.file_changes {
            let Some(pb::conversation_step::Message::ToolCall(tool)) =
                &pending.steps[index].message
            else {
                panic!("tool")
            };
            assert_eq!(change.path, format!("file-{index}"));
            assert_eq!(
                tool.tool_call_id.as_deref(),
                Some(format!("edit-{index}").as_str())
            );
        }
        assert!(buffer.take().file_changes.is_empty());
    }

    #[test]
    fn failed_attempt_output_is_retained_for_the_next_checkpoint() {
        let mut buffer = StepBuffer::default();
        buffer.text_delta("partial answer");
        buffer.thinking_delta("partial reasoning");

        buffer.finish_model_attempt();

        let steps = buffer.take().steps;
        assert_eq!(steps.len(), 2);
        assert!(matches!(
            &steps[0].message,
            Some(pb::conversation_step::Message::AssistantMessage(message))
                if message.text == "partial answer"
        ));
        assert!(matches!(
            &steps[1].message,
            Some(pb::conversation_step::Message::ThinkingMessage(message))
                if message.text == "partial reasoning"
        ));
    }

    #[test]
    fn interrupted_model_output_is_not_persisted_as_checkpoint_steps() {
        let mut buffer = StepBuffer::default();
        buffer.text_delta("partial answer");
        buffer.finish_text();
        buffer.thinking_delta("partial reasoning");
        buffer.finish_thinking(Duration::from_millis(25));

        buffer.discard_model_output();

        assert!(buffer.take().steps.is_empty());
    }
}
