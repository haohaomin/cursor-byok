//! Restores native completions whose canonical results committed before disconnect.
use super::CheckpointBuilder;
use crate::{
    cursor::{protocol::proto::agent::v1 as pb, tools::tool_call_result::FileChange},
    model::CheckpointId,
    store::{BlobId, CursorToolCard},
    Error, Result,
};
use prost::Message;
use std::collections::VecDeque;

struct RecoveryTurn {
    index: usize,
    user: pb::UserMessage,
    turn: pb::AgentConversationTurnStructure,
    changed: bool,
}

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
        self.current_turn_user(&self.base).await
    }

    pub(crate) async fn inherited_task_user(&self, mode: i32) -> Result<pb::UserMessage> {
        if self.base.turns.is_empty() {
            return self.presentation_user(mode).await;
        }
        self.current_turn_user(&self.base).await
    }

    pub(super) async fn restore_completed_tools(&mut self, checkpoint: CheckpointId) -> Result<()> {
        let completions = self.store.cursor_tool_completions(checkpoint).await?;
        self.apply_tool_completions(&completions).await
    }

    pub(super) async fn apply_tool_completions(
        &mut self,
        completions: &[CursorToolCard],
    ) -> Result<()> {
        if completions.is_empty() {
            return Ok(());
        }
        // Look backwards only as far as the oldest owner we need. Earlier
        // imported turns may be available solely on another client.
        let mut turns = VecDeque::<RecoveryTurn>::new();
        let mut unread = self.base.turns.len();
        let mut next = unread;
        for completion in completions {
            let tool = pb::ToolCall::decode(completion.tool_call.as_slice())?;
            let user = pb::UserMessage::decode(completion.user_message.as_slice())?;
            // Protobuf maps may reorder on decode. Match the last equal value.
            let mut found = turns.iter().rposition(|prior| prior.user == user);
            while found.is_none() && unread > 0 {
                unread -= 1;
                if let Some(prior) = self.recovery_turn(unread).await? {
                    found = (prior.user == user).then_some(0);
                    turns.push_front(prior);
                }
            }
            let index = if let Some(index) = found {
                index
            } else {
                let turn = super::turns::create_turn(
                    &self.sync,
                    &mut self.base,
                    &user,
                    user.mode,
                    &completion.request_id,
                )
                .await?;
                turns.push_back(RecoveryTurn {
                    index: next,
                    user,
                    turn,
                    changed: false,
                });
                next += 1;
                turns.len() - 1
            };
            let owner = &mut turns[index];
            let turn = &mut owner.turn;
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
            let (leading_steps, file_change) = self.store.cursor_tool_details(completion).await?;
            let mut leading = leading_steps.as_slice();
            let mut steps = Vec::new();
            while !leading.is_empty() {
                let step = pb::ConversationStep::decode_length_delimited(&mut leading)?;
                steps.push((step.encode_to_vec(), step));
            }
            // A partially acknowledged turn may already contain this narration.
            let ids = steps
                .iter()
                .map(|(bytes, _)| BlobId::digest(bytes).as_bytes().to_vec())
                .collect::<Vec<_>>();
            if !turn.steps.ends_with(&ids) {
                for (bytes, step) in steps {
                    super::turns::record_step_index(turn, &step)?;
                    let id = self.sync.persist(&bytes, &[]).await?;
                    turn.steps.push(id.as_bytes().to_vec());
                }
            }
            let mut edges = if let Some(change) = file_change.as_deref() {
                let change: FileChange = serde_json::from_str(change)?;
                super::files::record(
                    &self.sync,
                    &mut self.base,
                    &mut self.unknown_file_baselines,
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
            super::turns::record_step_index(turn, &step)?;
            super::steps::record_read_path(&mut self.base.read_paths, &tool);
            self.record_subagent(&tool);
            let id = self.sync.persist(&encoded, &edges).await?;
            turn.steps.push(id.as_bytes().to_vec());
            owner.changed = true;
        }
        for owner in turns.into_iter().filter(|owner| owner.changed) {
            let id = super::turns::persist_turn(&self.sync, &owner.turn).await?;
            if owner.index == self.base.turns.len() {
                self.base.turns.push(id.as_bytes().to_vec());
            } else {
                self.base.turns[owner.index] = id.as_bytes().to_vec();
            }
        }
        Ok(())
    }

    async fn recovery_turn(&self, index: usize) -> Result<Option<RecoveryTurn>> {
        let id = BlobId::from_bytes(&self.base.turns[index])?;
        let data = self
            .sync
            .get(&id)
            .await?
            .ok_or_else(|| Error::Store("missing presentation turn".into()))?;
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice())?;
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            return Ok(None);
        };
        let data = self
            .sync
            .get(&BlobId::from_bytes(&turn.user_message)?)
            .await?
            .ok_or_else(|| Error::Store("missing presentation user message".into()))?;
        Ok(Some(RecoveryTurn {
            index,
            user: pb::UserMessage::decode(data.as_slice())?,
            turn,
            changed: false,
        }))
    }
}

#[tokio::test]
async fn recovery_stops_at_the_latest_matching_user_but_requires_the_searched_turns() {
    use crate::{
        cursor::{
            services::{blob_sync::BlobSynchronizer, observability::CursorTraceService},
            transport::{OutputHub, TransportHandle},
        },
        store::Store,
    };
    use tokio_util::sync::CancellationToken;

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let (commands, _receiver) = tokio::sync::mpsc::channel(1);
    let handle = TransportHandle::new(
        "restore".into(),
        commands,
        std::sync::Arc::new(OutputHub::default()),
        CursorTraceService::new(store.clone()).recorder("restore"),
    );
    let mut sync = BlobSynchronizer::new("restore".into(), store.clone(), handle);
    // During handoff a draining worker can read and write local data only.
    let closed = CancellationToken::new();
    closed.cancel();
    sync.defer_sets(closed);
    let mut builder = CheckpointBuilder::new(store.clone(), sync, None, None);
    let completion = |id: &str| CursorToolCard {
        request_id: "restore".into(),
        tool_call: pb::ToolCall {
            tool_call_id: Some(id.into()),
            ..Default::default()
        }
        .encode_to_vec(),
        user_message: pb::UserMessage {
            message_id: id.into(),
            text: "same text".into(),
            ..Default::default()
        }
        .encode_to_vec(),
        round_id: "round".into(),
        call_id: id.into(),
        has_details: false,
    };
    let mut cards = [completion("a"), completion("b")];
    builder.apply_tool_completions(&cards).await.unwrap();
    let [a, b] = builder.base.turns.as_slice() else {
        panic!("missing turns")
    };
    let before = vec![
        BlobId::digest(b"client only").as_bytes().to_vec(),
        a.clone(),
        b.clone(),
    ];
    builder.base.turns = before.clone();
    // No details exist in this store. A redundant fetch would fail.
    cards[0].has_details = true;
    builder.apply_tool_completions(&cards).await.unwrap();
    assert_eq!(builder.base.turns, before, "do not re-add existing cards");
    assert!(matches!(
        builder
            .apply_tool_completions(&[completion("unknown")])
            .await,
        Err(Error::Cancelled)
    ));
    assert_eq!(builder.base.turns, before);
}
