//! Projects buffered steps into Cursor Conversation turns.
use prost::Message;

use crate::{
    cursor::{checkpoint::PendingSteps, protocol::proto::agent::v1 as pb},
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

impl CheckpointBuilder {
    pub(super) async fn project_turns(
        &mut self,
        mode: i32,
        presentation: &PendingSteps,
    ) -> Result<Vec<BlobId>> {
        let mut ids = self.project_steps(mode, presentation).await?;
        // A new message joined an active Run. Commit the preceding steps to
        // their original turn before letting the next reply own a new turn.
        if let Some(user) = &presentation.next_user {
            let current = self.create_turn(user, mode).await?;
            let id = persist_turn(&self.sync, &current).await?;
            self.turn = Some(TurnFrontier {
                preceding: ids.clone(),
                current_id: Some(id.clone()),
                current,
            });
            ids.push(id);
        }
        Ok(ids)
    }

    async fn create_turn(
        &self,
        user: &pb::UserMessage,
        mode: i32,
    ) -> Result<pb::AgentConversationTurnStructure> {
        let mut user = user.clone();
        user.mode = mode;
        let user_id = self.sync.persist(&user.encode_to_vec(), &[]).await?;
        Ok(pb::AgentConversationTurnStructure {
            user_message: user_id.as_bytes().to_vec(),
            request_id: Some(self.sync.request_id().into()),
            ..Default::default()
        })
    }

    async fn project_steps(
        &mut self,
        mode: i32,
        presentation: &PendingSteps,
    ) -> Result<Vec<BlobId>> {
        if !presentation.file_changes.is_empty() {
            self.restore_unknown_file_baselines().await?;
        }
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
                    &mut self.base.file_states_v2,
                    self.unknown_file_baselines
                        .as_mut()
                        .expect("file history restored"),
                    change,
                )
                .await?;
            }
            if let Some(pb::conversation_step::Message::ToolCall(call)) = &step.message {
                record_tool_index(&mut turn.current, call)?;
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
            let current = self.create_turn(user, mode).await?;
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

async fn persist_turn(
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

// Cursor groups placeholder cards before fetching the individual step blobs.
pub(super) fn record_tool_index(
    turn: &mut pb::AgentConversationTurnStructure,
    call: &pb::ToolCall,
) -> Result<()> {
    use pb::tool_call::Tool;
    let step_index = u32::try_from(turn.steps.len())
        .map_err(|_| Error::Protocol("Too many conversation steps".into()))?;
    match &call.tool {
        Some(Tool::SendMessageToolCall(_)) => turn.send_message_step_indices.push(step_index),
        Some(Tool::TaskToolCall(task)) => {
            let Some(id) = call.tool_call_id.as_ref().filter(|id| !id.is_empty()) else {
                return Ok(());
            };
            let backgrounded = matches!(
                task.result.as_ref().and_then(|result| result.result.as_ref()),
                Some(pb::task_result::Result::Success(success)) if success.is_background
            );
            turn.subagent_dispatch_steps.push(pb::SubagentDispatchStep {
                step_index,
                tool_call_id: id.clone(),
                tool: pb::SubagentDispatchTool::Task as i32,
                backgrounded,
            });
        }
        _ => {}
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
