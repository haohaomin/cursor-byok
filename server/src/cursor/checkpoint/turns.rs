//! Projects buffered steps into Cursor Conversation turns.
use prost::Message;

use crate::{
    cursor::{
        checkpoint::PendingSteps, protocol::proto::agent::v1 as pb,
        services::blob_sync::BlobSynchronizer,
    },
    store::{BlobEdge, BlobId, Store},
    Error, Result,
};

use super::CheckpointBuilder;

#[derive(Clone)]
pub(super) struct TurnFrontier {
    pub(super) preceding: Vec<BlobId>,
    pub(super) current_id: Option<BlobId>,
    pub(super) current: pb::AgentConversationTurnStructure,
}

// The desktop checks this suffix against its visible bubbles before continuing.
// Index new turns only. Staging or settling steps can rewrite the same turn blob.
fn record_input(state: &mut pb::ConversationStateStructure, id: &str) -> Result<Option<String>> {
    const LIMIT: usize = 64;
    let recent = &mut state.recent_user_message_ids;
    let older = state
        .recent_user_message_ids_older_turn_count
        .get_or_insert_with(|| state.turns.len().saturating_sub(recent.len()) as u32);
    let id = id.trim();
    if id.is_empty() {
        // An unidentifiable turn breaks the contiguous suffix.
        *older = older
            .checked_add(recent.len() as u32 + 1)
            .ok_or_else(|| Error::Protocol("Too many conversation turns".into()))?;
        recent.clear();
        return Ok(None);
    }
    recent.push(id.to_owned());
    let removed = recent.len().saturating_sub(LIMIT);
    recent.drain(..removed);
    *older = older
        .checked_add(removed as u32)
        .ok_or_else(|| Error::Protocol("Too many conversation turns".into()))?;
    Ok(Some(id.to_owned()))
}

pub(super) const USER_ATTACHMENT: &str = "user_message.attachment";

fn attachment_edges(
    sync: &crate::cursor::services::blob_sync::BlobSynchronizer,
    user: &pb::UserMessage,
) -> Vec<BlobEdge> {
    use pb::{extra_context_entry::DataOrBlobId as Text, selected_image::DataOrBlobId as Image};

    let Some(selected) = &user.selected_context else {
        return Vec::new();
    };
    let images = selected
        .selected_images
        .iter()
        .filter_map(|image| match &image.data_or_blob_id {
            Some(Image::BlobId(raw)) => Some(raw),
            Some(Image::BlobIdWithData(pair)) if pair.data.is_empty() => Some(&pair.blob_id),
            _ => None,
        });
    let entries =
        selected
            .extra_context_entries
            .iter()
            .filter_map(|entry| match &entry.data_or_blob_id {
                Some(Text::BlobId(raw)) => Some(raw),
                _ => None,
            });
    let mut seen = std::collections::HashSet::new();
    images
        .chain(entries)
        .chain(
            selected
                .selected_pull_requests
                .iter()
                .filter_map(|pr| pr.blob_id.as_ref()),
        )
        .chain(
            selected
                .git_pr_diff_selections
                .iter()
                .filter_map(|diff| diff.blob_id.as_ref()),
        )
        .filter(|raw| seen.insert(*raw))
        .filter_map(|raw| BlobId::from_bytes(raw).ok())
        .filter(|id| sync.received(id))
        .map(|child| BlobEdge {
            child,
            field_name: USER_ATTACHMENT.into(),
        })
        .collect()
}

pub(super) async fn create_turn(
    sync: &crate::cursor::services::blob_sync::BlobSynchronizer,
    state: &mut pb::ConversationStateStructure,
    user: &pb::UserMessage,
    mode: i32,
    request_id: &str,
) -> Result<pb::AgentConversationTurnStructure> {
    let mut user = user.clone();
    user.mode = mode;
    let edges = attachment_edges(sync, &user);
    let user_id = sync.persist(&user.encode_to_vec(), &edges).await?;
    Ok(pb::AgentConversationTurnStructure {
        user_message: user_id.as_bytes().to_vec(),
        request_id: Some(request_id.into()),
        user_message_id: record_input(state, &user.message_id)?,
        assistant_text_steps_recorded: Some(true),
        thread_id: user.thread_id,
        ..Default::default()
    })
}

impl CheckpointBuilder {
    pub(super) async fn current_turn_user(
        sync: &BlobSynchronizer,
        state: &pb::ConversationStateStructure,
    ) -> Result<pb::UserMessage> {
        let raw = state
            .turns
            .last()
            .ok_or_else(|| Error::Protocol("checkpoint has no current turn".into()))?;
        let data = sync
            .get(&BlobId::from_bytes(raw)?)
            .await?
            .ok_or_else(|| Error::Protocol("missing current turn".into()))?;
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            return Err(Error::Protocol("checkpoint has no agent turn".into()));
        };
        let data = sync
            .get(&BlobId::from_bytes(&turn.user_message)?)
            .await?
            .ok_or_else(|| Error::Protocol("missing current user message".into()))?;
        Ok(pb::UserMessage::decode(data.as_slice())?)
    }

    pub(super) async fn project_turns(
        &mut self,
        mode: i32,
        presentation: &PendingSteps,
    ) -> Result<Vec<BlobId>> {
        // Finish earlier turns before creating new ones, including after
        // summary-only Runs that could not consume a pending Task.
        self.apply_tool_completions(&presentation.inherited_tasks)
            .await?;
        let mut ids = self.project_steps(mode, presentation).await?;
        // Preserve the previous reply on its original turn. As at startup,
        // each new input gets a turn and only the last owns the next reply.
        for (index, user) in presentation.next_users.iter().enumerate() {
            let current = create_turn(
                &self.sync,
                &mut self.base,
                user,
                user.mode,
                self.sync.request_id(),
            )
            .await?;
            let id = persist_turn(&self.sync, &current).await?;
            if index + 1 == presentation.next_users.len() {
                self.turn = Some(TurnFrontier {
                    preceding: ids.clone(),
                    current_id: Some(id.clone()),
                    current,
                });
            }
            ids.push(id);
        }
        Ok(ids)
    }

    async fn project_steps(
        &mut self,
        mode: i32,
        presentation: &PendingSteps,
    ) -> Result<Vec<BlobId>> {
        self.ensure_turn(mode).await?;
        let Some(turn) = self.turn.as_mut() else {
            return self
                .base
                .turns
                .iter()
                .map(|id| BlobId::from_bytes(id))
                .collect();
        };
        let changed = !presentation.steps.is_empty();
        for (index, step) in presentation.steps.iter().enumerate() {
            let mut encoded = Vec::new();
            step.encode(&mut encoded)?;
            let mut edges = Vec::new();
            if let Some((_, change)) = presentation
                .file_changes
                .iter()
                .find(|(step, _)| *step == index)
            {
                edges = super::files::record(
                    &self.sync,
                    &mut self.base,
                    &mut self.file_baselines,
                    change,
                )
                .await?;
            }
            record_step_index(&mut turn.current, step)?;
            if let Some(pb::conversation_step::Message::ToolCall(call)) = &step.message {
                edges.extend(read_image_edge(call)?);
            }
            let id = self.sync.persist(&encoded, &edges).await?;
            turn.current.steps.push(id.as_bytes().to_vec());
        }
        if changed || turn.current_id.is_none() {
            turn.current_id = Some(persist_turn(&self.sync, &turn.current).await?);
        }
        let mut ids = turn.preceding.clone();
        ids.push(
            turn.current_id
                .clone()
                .ok_or_else(|| Error::Protocol("Cursor current Turn has no BlobID".into()))?,
        );
        Ok(ids)
    }

    async fn ensure_turn(&mut self, mode: i32) -> Result<()> {
        if self.turns_initialized {
            return Ok(());
        }
        self.turns_initialized = true;
        let mut base_ids = self
            .base
            .turns
            .iter()
            .map(|id| BlobId::from_bytes(id))
            .collect::<Result<Vec<_>>>()?;
        // A batch starts one native turn per visible message. Only the
        // last turn receives the shared model response and subsequent tool steps.
        for (index, user) in self.turn_users.iter().enumerate() {
            let current = create_turn(
                &self.sync,
                &mut self.base,
                user,
                mode,
                self.sync.request_id(),
            )
            .await?;
            if index + 1 == self.turn_users.len() {
                self.turn = Some(TurnFrontier {
                    preceding: base_ids,
                    current_id: None,
                    current,
                });
                return Ok(());
            }
            base_ids.push(persist_turn(&self.sync, &current).await?);
        }
        let Some((current_id, preceding)) = base_ids.split_last() else {
            return Ok(());
        };
        let data = self.sync.get(current_id).await?.ok_or_else(|| {
            Error::Protocol(format!(
                "missing current Turn Blob {}",
                current_id.to_base64()
            ))
        })?;
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(current)) =
            wrapper.turn
        else {
            return Err(Error::Protocol(
                "current Cursor Turn is not an agent conversation turn".into(),
            ));
        };
        self.turn = Some(TurnFrontier {
            preceding: preceding.to_vec(),
            current_id: Some(current_id.clone()),
            current,
        });
        Ok(())
    }
}

pub(super) fn read_image_edge(call: &pb::ToolCall) -> Result<Option<BlobEdge>> {
    let Some(pb::tool_call::Tool::ReadToolCall(read)) = &call.tool else {
        return Ok(None);
    };
    let Some(pb::read_tool_result::Result::Success(success)) =
        read.result.as_ref().and_then(|r| r.result.as_ref())
    else {
        return Ok(None);
    };
    let Some(pb::read_tool_success::Output::DataBlobId(raw)) = &success.output else {
        return Ok(None);
    };
    Ok(Some(BlobEdge {
        child: BlobId::from_bytes(raw)?,
        field_name: "conversation_step.read_tool_data".into(),
    }))
}

pub(super) async fn persist_turn(
    sync: &crate::cursor::services::blob_sync::BlobSynchronizer,
    turn: &pb::AgentConversationTurnStructure,
) -> Result<BlobId> {
    let wrapper = pb::ConversationTurnStructure {
        turn: Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn.clone())),
    };
    let mut edges = Vec::with_capacity(turn.steps.len() + 1);
    edges.push(BlobEdge {
        child: BlobId::from_bytes(&turn.user_message)?,
        field_name: "agent_conversation_turn.user_message".into(),
    });
    for (index, raw_id) in turn.steps.iter().enumerate() {
        edges.push(BlobEdge {
            child: BlobId::from_bytes(raw_id)?,
            field_name: format!("agent_conversation_turn.steps[{index}]"),
        });
    }
    sync.persist(&wrapper.encode_to_vec(), &edges).await
}

// Cursor needs the last text step for previews even when a tool ends the turn.
pub(super) fn record_step_index(
    turn: &mut pb::AgentConversationTurnStructure,
    step: &pb::ConversationStep,
) -> Result<()> {
    use pb::conversation_step::Message;
    use pb::tool_call::Tool;
    let step_index = u32::try_from(turn.steps.len())
        .map_err(|_| Error::Protocol("Too many conversation steps".into()))?;
    let call = match &step.message {
        Some(Message::AssistantMessage(_)) => {
            turn.assistant_text_step_indices.push(step_index);
            return Ok(());
        }
        Some(Message::ToolCall(call)) => call,
        _ => return Ok(()),
    };
    let (tool, backgrounded) = match &call.tool {
        Some(Tool::SendMessageToolCall(_)) => {
            turn.send_message_step_indices.push(step_index);
            return Ok(());
        }
        Some(Tool::TaskToolCall(task)) => (
            pb::SubagentDispatchTool::Task,
            matches!(
                task.result.as_ref().and_then(|result| result.result.as_ref()),
                Some(pb::task_result::Result::Success(success)) if success.is_background
            ),
        ),
        Some(Tool::SendToAgentToolCall(send)) => (
            pb::SubagentDispatchTool::SendToAgent,
            matches!(
                send.result
                    .as_ref()
                    .and_then(|result| result.result.as_ref()),
                Some(pb::send_to_agent_result::Result::Success(_))
            ),
        ),
        _ => return Ok(()),
    };
    if let Some(id) = call.tool_call_id.as_ref().filter(|id| !id.is_empty()) {
        turn.subagent_dispatch_steps.push(pb::SubagentDispatchStep {
            step_index,
            tool_call_id: id.clone(),
            tool: tool as i32,
            backgrounded,
        });
    }
    Ok(())
}

// Staging and settlement can append steps to the same user turn. Neither
// may change the original input or any of the preceding turns.
pub(crate) async fn same_turn(
    store: &Store,
    source: &[Vec<u8>],
    copied: &[Vec<u8>],
) -> Result<bool> {
    let (Some((a, earlier)), Some((b, previous))) = (source.split_last(), copied.split_last())
    else {
        return Ok(false);
    };
    if earlier != previous {
        return Ok(false);
    }
    if a == b {
        return Ok(true);
    }
    let (Some(original), Some(current)) = (turn(store, a).await?, turn(store, b).await?) else {
        return Ok(false);
    };
    Ok(original.request_id == current.request_id
        && original.user_message == current.user_message
        && current.steps.starts_with(&original.steps))
}

pub(super) async fn stored_turn_mode(store: &Store, raw: &[u8]) -> Result<Option<i32>> {
    let Some(turn) = turn(store, raw).await? else {
        return Ok(None);
    };
    let Ok(id) = BlobId::from_bytes(&turn.user_message) else {
        return Ok(None);
    };
    let Some(bytes) = store.get_blob(&id).await? else {
        return Ok(None);
    };
    Ok(pb::UserMessage::decode(bytes.as_slice())
        .ok()
        .map(|user| user.mode())
        .filter(|mode| *mode != pb::AgentMode::Unspecified)
        .map(|mode| mode as i32))
}

async fn turn(store: &Store, raw: &[u8]) -> Result<Option<pb::AgentConversationTurnStructure>> {
    let Ok(id) = BlobId::from_bytes(raw) else {
        return Ok(None);
    };
    let Some(bytes) = store.get_blob(&id).await? else {
        return Ok(None);
    };
    let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
        pb::ConversationTurnStructure::decode(bytes.as_slice())
            .ok()
            .and_then(|value| value.turn)
    else {
        return Ok(None);
    };
    Ok(Some(turn))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_message_dispatch_marks_only_success_as_backgrounded() {
        use pb::send_to_agent_result::Result as Outcome;
        for (result, backgrounded) in [
            (None, false),
            (Some(Outcome::Error(Default::default())), false),
            (Some(Outcome::Success(Default::default())), true),
        ] {
            let mut turn = pb::AgentConversationTurnStructure {
                steps: vec![vec![1]],
                ..Default::default()
            };
            let call = pb::ToolCall {
                tool_call_id: Some("send".into()),
                tool: Some(pb::tool_call::Tool::SendToAgentToolCall(
                    pb::SendToAgentToolCall {
                        result: Some(pb::SendToAgentResult { result }),
                        ..Default::default()
                    },
                )),
                ..Default::default()
            };
            record_step_index(
                &mut turn,
                &pb::ConversationStep {
                    message: Some(pb::conversation_step::Message::ToolCall(call)),
                },
            )
            .unwrap();
            assert!(turn.send_message_step_indices.is_empty());
            assert_eq!(
                turn.subagent_dispatch_steps,
                [pb::SubagentDispatchStep {
                    step_index: 1,
                    tool_call_id: "send".into(),
                    tool: pb::SubagentDispatchTool::SendToAgent as i32,
                    backgrounded
                }]
            );
        }
    }

    #[test]
    fn newest_inputs_keep_the_native_window_without_scanning_imported_turns() {
        let mut state = pb::ConversationStateStructure {
            turns: vec![vec![1]; 7],
            ..Default::default()
        };
        for i in 0..66 {
            record_input(&mut state, &format!(" m{i} ")).unwrap();
        }
        assert_eq!(state.recent_user_message_ids_older_turn_count, Some(9));
        assert_eq!(
            state.recent_user_message_ids,
            (2..66).map(|i| format!("m{i}")).collect::<Vec<_>>()
        );
        assert_eq!(record_input(&mut state, " ").unwrap(), None);
        record_input(&mut state, "next").unwrap();
        assert_eq!(state.recent_user_message_ids_older_turn_count, Some(74));
        assert_eq!(state.recent_user_message_ids, ["next"]);
    }
}
