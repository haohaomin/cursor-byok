//! Restores native completions whose canonical results committed before disconnect.
use super::CheckpointBuilder;
use crate::{
    cursor::{protocol::proto::agent::v1 as pb, tools::tool_call_result::FileChange},
    model::CheckpointId,
    store::{BlobEdge, BlobId},
    Error, Result,
};
use prost::Message;

impl CheckpointBuilder {
    pub(crate) async fn presentation_user(&self, mode: i32) -> Result<pb::UserMessage> {
        if let Some(mut user) = self.turn_user.clone() {
            user.mode = mode;
            return Ok(user);
        }
        let raw = self
            .base
            .turns
            .last()
            .ok_or_else(|| Error::Protocol("edit completion has no current turn".into()))?;
        let data = self
            .sync
            .get(&BlobId::from_bytes(raw)?)
            .await?
            .ok_or_else(|| Error::Store("missing current turn".into()))?;
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            return Err(Error::Protocol("edit completion has no agent turn".into()));
        };
        let data = self
            .sync
            .get(&BlobId::from_bytes(&turn.user_message)?)
            .await?
            .ok_or_else(|| Error::Store("missing current user message".into()))?;
        Ok(pb::UserMessage::decode(data.as_slice())?)
    }

    pub(super) async fn restore_completed_edits(&mut self, checkpoint: CheckpointId) -> Result<()> {
        let completions = self.store.cursor_edit_completions(checkpoint).await?;
        if completions.is_empty() {
            return Ok(());
        }
        self.restore_unknown_file_baselines().await?;
        let mut turns = Vec::new();
        let mut users = Vec::new();
        for raw in &self.base.turns {
            let id = BlobId::from_bytes(raw)?;
            let data = self
                .sync
                .get(&id)
                .await?
                .ok_or_else(|| Error::Store("missing presentation turn".into()))?;
            let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
            users.push(match &wrapper.turn {
                Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) => {
                    let data = self
                        .sync
                        .get(&BlobId::from_bytes(&turn.user_message)?)
                        .await?
                        .ok_or_else(|| Error::Store("missing presentation user message".into()))?;
                    Some(pb::UserMessage::decode(data.as_slice())?)
                }
                _ => None,
            });
            turns.push(wrapper);
        }
        let mut changed = std::collections::HashSet::new();
        for completion in completions {
            let tool = pb::ToolCall::decode(completion.tool_call.as_slice())?;
            let user = pb::UserMessage::decode(completion.user_message.as_slice())?;
            // Protobuf map ordering is not stable across decoding. Match message
            // values instead of hashing a re-encoded user message.
            let existing = users
                .iter()
                .rposition(|prior| prior.as_ref() == Some(&user));
            let index = match existing {
                Some(index) => index,
                None => {
                    let id = self.sync.persist(&user.encode_to_vec(), &[]).await?;
                    users.push(Some(user));
                    turns.push(pb::ConversationTurnStructure {
                        turn: Some(
                            pb::conversation_turn_structure::Turn::AgentConversationTurn(
                                pb::AgentConversationTurnStructure {
                                    user_message: id.as_bytes().to_vec(),
                                    request_id: Some(completion.request_id),
                                    ..Default::default()
                                },
                            ),
                        ),
                    });
                    turns.len() - 1
                }
            };
            let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
                &mut turns[index].turn
            else {
                return Err(Error::Store("completed tool has no agent turn".into()));
            };
            let mut present = false;
            for raw in &turn.steps {
                let data = self
                    .sync
                    .get(&BlobId::from_bytes(raw)?)
                    .await?
                    .ok_or_else(|| Error::Store("missing presentation step".into()))?;
                if matches!(pb::ConversationStep::decode(data.as_slice())?.message,
                    Some(pb::conversation_step::Message::ToolCall(ref prior)) if prior == &tool
                ) {
                    present = true;
                    break;
                }
            }
            if present {
                continue;
            }
            let change: FileChange = serde_json::from_str(&completion.file_change)?;
            let edges = super::files::record(
                &self.sync,
                &mut self.base.file_states_v2,
                self.unknown_file_baselines
                    .as_mut()
                    .expect("file history restored"),
                &change,
            )
            .await?;
            let step = pb::ConversationStep {
                message: Some(pb::conversation_step::Message::ToolCall(tool)),
            };
            let id = self.sync.persist(&step.encode_to_vec(), &edges).await?;
            turn.steps.push(id.as_bytes().to_vec());
            changed.insert(index);
        }
        if changed.is_empty() {
            return Ok(());
        }
        let mut ids = self.base.turns.clone();
        for (index, wrapper) in turns.into_iter().enumerate() {
            if !changed.contains(&index) {
                continue;
            }
            let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
                &wrapper.turn
            else {
                return Err(Error::Store("unsupported presentation turn".into()));
            };
            let mut edges = vec![BlobEdge {
                child: BlobId::from_bytes(&turn.user_message)?,
                field_name: "agent_conversation_turn.user_message".into(),
            }];
            for (index, raw) in turn.steps.iter().enumerate() {
                edges.push(BlobEdge {
                    child: BlobId::from_bytes(raw)?,
                    field_name: format!("agent_conversation_turn.steps[{index}]"),
                });
            }
            let id = self
                .sync
                .persist(&wrapper.encode_to_vec(), &edges)
                .await?
                .as_bytes()
                .to_vec();
            if index == ids.len() {
                ids.push(id);
            } else {
                ids[index] = id;
            }
        }
        self.base.turns = ids;
        Ok(())
    }
}
