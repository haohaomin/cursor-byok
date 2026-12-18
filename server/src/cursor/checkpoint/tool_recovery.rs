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
    pub(crate) fn set_presentation_user(&mut self, user: pb::UserMessage) {
        self.turn_users.clear();
        self.turn_users.push(user);
    }

    pub(crate) fn has_presentation_turn(&self) -> bool {
        !self.turn_users.is_empty() || !self.base.turns.is_empty()
    }

    pub(crate) async fn presentation_user(&self, mode: i32) -> Result<pb::UserMessage> {
        if let Some(mut user) = self.turn_users.last().cloned() {
            user.mode = mode;
            return Ok(user);
        }
        let raw = self
            .base
            .turns
            .last()
            .ok_or_else(|| Error::Protocol("tool completion has no current turn".into()))?;
        let data = self
            .sync
            .get(&BlobId::from_bytes(raw)?)
            .await?
            .ok_or_else(|| Error::Store("missing current turn".into()))?;
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            return Err(Error::Protocol("tool completion has no agent turn".into()));
        };
        let data = self
            .sync
            .get(&BlobId::from_bytes(&turn.user_message)?)
            .await?
            .ok_or_else(|| Error::Store("missing current user message".into()))?;
        Ok(pb::UserMessage::decode(data.as_slice())?)
    }

    pub(super) async fn restore_completed_tools(&mut self, checkpoint: CheckpointId) -> Result<()> {
        let completions = self.store.cursor_tool_completions(checkpoint).await?;
        if completions.is_empty() {
            return Ok(());
        }
        if completions.iter().any(|c| c.file_change.is_some()) {
            self.restore_unknown_file_baselines().await?;
        }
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
            let step = pb::ConversationStep {
                message: Some(pb::conversation_step::Message::ToolCall(tool.clone())),
            };
            let encoded = step.encode_to_vec();
            let step_id = BlobId::digest(&encoded);
            if turn
                .steps
                .iter()
                .any(|id| id.as_slice() == step_id.as_bytes())
            {
                continue;
            }
            // Protobuf maps may re-encode differently. Compare decoded values
            // only when the exact step hash isn't already in the turn.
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
            let mut leading = completion.leading_steps.as_slice();
            let mut steps = Vec::new();
            while !leading.is_empty() {
                let step = pb::ConversationStep::decode_length_delimited(&mut leading)?;
                steps.push(step.encode_to_vec());
            }
            // A partially acknowledged turn may already contain this narration.
            let ids = steps
                .iter()
                .map(|bytes| BlobId::digest(bytes).as_bytes().to_vec())
                .collect::<Vec<_>>();
            if !turn.steps.ends_with(&ids) {
                for bytes in steps {
                    let id = self.sync.persist(&bytes, &[]).await?;
                    turn.steps.push(id.as_bytes().to_vec());
                }
            }
            let mut edges = if let Some(change) = completion.file_change {
                let change: FileChange = serde_json::from_str(&change)?;
                super::files::record(
                    &self.sync,
                    &mut self.base.file_states_v2,
                    self.unknown_file_baselines
                        .as_mut()
                        .expect("file history restored"),
                    &change,
                )
                .await?
            } else {
                Vec::new()
            };
            if let Some(edge) = super::turns::read_image_edge(&tool)? {
                // A replacement transport may not have received the original image.
                self.sync.publish_stored(&edge.child).await?;
                edges.push(edge);
            }
            super::turns::record_tool_index(turn, &tool)?;
            super::steps::record_read_path(&mut self.base.read_paths, &tool);
            self.record_background_subagent(&tool);
            let id = self.sync.persist(&encoded, &edges).await?;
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
