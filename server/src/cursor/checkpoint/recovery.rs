//! Restores Conversation Messages and pending Tool state from a checkpoint.
use crate::{
    cursor::{checkpoint::messages, protocol::proto::agent::v1 as pb, tools::runtime::TaskTarget},
    model::{
        project_messages, CanonicalMessage, CheckpointId, ConversationId, MessageContent, Origin,
        RecoveredToolRound, Role,
    },
    store::{BlobId, ToolRoundSnapshot, ToolRoundStatus},
    Error, Result,
};

use super::CheckpointBuilder;
use prost::Message;

fn matches_history(local: &[CanonicalMessage], incoming: &[CanonicalMessage]) -> Result<bool> {
    let local = project_messages(local)?;
    let client = project_messages(incoming)?;
    Ok(local.len() == client.len() && messages::matches_prefix(&local, &client))
}

// User input and runtime injections belong to a new history boundary. Local
// continuation cues and context snapshots can accompany the same interrupted turn.
fn continues_turn(message: &CanonicalMessage) -> bool {
    matches!(message.role, Role::Assistant | Role::Tool)
        || (message.role == Role::User && message.origin == Origin::Prompt)
}

impl CheckpointBuilder {
    /// A selected branch can omit the top-level mode. Native turns retain
    /// the effective mode in their user message, even after switching branches.
    async fn state_mode(&self, state: &pb::ConversationStateStructure) -> Result<Option<i32>> {
        if state.mode.unwrap_or_default() != pb::AgentMode::Unspecified as i32
            || state.turns.is_empty()
        {
            return Ok(state.mode);
        }
        let mode = self.current_turn_user(state).await?.mode;
        if mode == pb::AgentMode::Unspecified as i32 {
            return Err(Error::Protocol(
                "checkpoint has no conversation mode".into(),
            ));
        }
        Ok(Some(mode))
    }

    pub(crate) async fn recover_mode(&mut self) -> Result<Option<i32>> {
        // Normalize before matching local snapshots and anchoring new inputs.
        self.base.mode = self.state_mode(&self.base).await?;
        Ok(self.base.mode)
    }

    pub(crate) async fn saved_mode(&self, id: CheckpointId) -> Result<Option<i32>> {
        let Some(bytes) = self.store.cursor_checkpoint(id).await? else {
            return Ok(None);
        };
        let state = pb::ConversationStateStructure::decode(bytes.as_slice())?;
        self.state_mode(&state).await
    }

    pub(crate) fn imported_state(&self) -> Option<Vec<u8>> {
        (!self.base.root_prompt_messages_json.is_empty()).then(|| self.base.encode_to_vec())
    }

    /// Wire decoding regenerates assistant and tool IDs. Reimporting an
    /// unchanged local snapshot would detach it from its execution history.
    pub(crate) async fn import_history(
        &self,
        conversation: &ConversationId,
        incoming: &mut [CanonicalMessage],
        starts_turn: bool,
    ) -> Result<CheckpointId> {
        // After process exit a new turn discards the pending batch. Keep the
        // committed Task receipts and the client's already displayed narration.
        if starts_turn && self.base.pending_tool_calls.len() == 1 && !self.base.turns.is_empty() {
            if let Some(head) = self.staged_base(conversation, incoming).await? {
                return Ok(head);
            }
        }
        if self.base.pending_tool_calls.is_empty() && !self.base.turns.is_empty() {
            // Protobuf maps may be serialized in different orders.
            if let Some(id) = self
                .store
                .matching_cursor_checkpoint(conversation, self.base.encoded_len(), |bytes| {
                    Ok(pb::ConversationStateStructure::decode(bytes)? == self.base)
                })
                .await?
            {
                return Ok(id);
            }
        }
        // An older branch can arrive without an exact local presentation.
        // Reattach local policy only to the identical context in this conversation.
        for message in incoming.iter_mut().filter(|m| crate::model::is_context(m)) {
            if let Some(saved) = self
                .store
                .message(conversation, &message.message_id)
                .await?
            {
                if let (
                    MessageContent::Parts {
                        parts,
                        subagent_roles,
                    },
                    MessageContent::Parts {
                        parts: original,
                        subagent_roles: roles,
                    },
                ) = (&mut message.content, saved.content)
                {
                    if *parts == original {
                        *subagent_roles = roles;
                    }
                }
            }
        }
        self.store.import_checkpoint(conversation, incoming).await
    }

    async fn staged_base(
        &self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
    ) -> Result<Option<CheckpointId>> {
        let Some(active) = self
            .store
            .conversation(conversation)
            .await?
            .filter(|c| c.active_run_id.is_some())
        else {
            return Ok(None);
        };
        let head = active.current_checkpoint_id;
        let Some(bytes) = self.store.cursor_checkpoint(head).await? else {
            return Ok(None);
        };
        let mut stable = pb::ConversationStateStructure::decode(bytes.as_slice())?;
        if !stable.pending_tool_calls.is_empty()
            || !super::same_turn(&self.store, &stable.turns, &self.base.turns).await?
        {
            return Ok(None);
        }
        // Staging can append steps to the same native turn and refresh usage.
        // Compare everything else, including branch, policy and subagent IDs.
        stable.turns.clone_from(&self.base.turns);
        stable
            .pending_tool_calls
            .clone_from(&self.base.pending_tool_calls);
        stable.token_details.clone_from(&self.base.token_details);
        if stable != self.base
            || !matches_history(&self.store.load_checkpoint_messages(head).await?, incoming)?
        {
            return Ok(None);
        }
        Ok(Some(head))
    }

    /// A stop may reach Cursor before the checkpoint carrying the partial answer.
    /// A follow-up can still carry the staging checkpoint of the stopped batch.
    pub(crate) async fn recover_stopped_turn(
        &self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
    ) -> Result<Option<CheckpointId>> {
        if self.base.turns.is_empty() {
            return Ok(None);
        }
        let Some((run, head)) = self.store.stopped_head(conversation).await? else {
            return Ok(None);
        };
        match self.base.pending_tool_calls.as_slice() {
            [] => {}
            [raw] => {
                return self
                    .recover_stopped_batch(conversation, incoming, run, head, raw)
                    .await
            }
            _ => return Ok(None),
        }
        let history = self.store.load_checkpoint_messages(head).await?;
        let mut previous = head;
        let mut prefix = history.as_slice();
        while let [earlier @ .., answer, cue] = prefix {
            if !crate::run::interruption::saved_text_pair(&run, answer, cue) {
                break;
            }
            // Each record has its own immutable checkpoint. The client must
            // have received exactly this ancestor, including its native turns.
            for _ in 0..2 {
                let Some(parent) = self.store.checkpoint_parent(previous).await? else {
                    return Ok(None);
                };
                previous = parent;
            }
            prefix = earlier;
            if matches_history(prefix, incoming)? {
                let Some(bytes) = self.store.cursor_checkpoint(previous).await? else {
                    break;
                };
                if pb::ConversationStateStructure::decode(bytes.as_slice())? == self.base {
                    return Ok(Some(head));
                }
                break;
            }
        }
        Ok(None)
    }

    /// Only a fully committed batch at the stopped head can advance new input.
    /// Do not dispatch tools or create results from a new message's receipts.
    async fn recover_stopped_batch(
        &self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
        run: crate::model::RunId,
        head: CheckpointId,
        raw: &str,
    ) -> Result<Option<CheckpointId>> {
        let Ok(mut pending) = messages::decode_pending(raw) else {
            return Ok(None);
        };
        if pending.calls.is_empty() || i64::try_from(pending.started_at_ms).is_err() {
            return Ok(None);
        }
        let Some((last, round)) = self
            .recover_commits(conversation, incoming, &mut pending, Some(&run))
            .await?
        else {
            return Ok(None);
        };
        if !pending.calls.is_empty()
            || last != head
            || round.run_id != run
            || round.status != ToolRoundStatus::Settled
        {
            return Ok(None);
        }
        let Some((source, bytes)) = self.store.cursor_checkpoint_source(head).await? else {
            return Ok(None);
        };
        let local = pb::ConversationStateStructure::decode(bytes.as_slice())?;
        // The cancellation may have committed after losing the transport. In that
        // case the last published turn precedes the narration in the staged turn.
        let same_turn = if source == round.base_checkpoint_id {
            super::same_turn(&self.store, &local.turns, &self.base.turns).await?
        } else {
            super::same_turn(&self.store, &self.base.turns, &local.turns).await?
        };
        Ok(same_turn.then_some(head))
    }

    /// Cursor can disconnect after receiving a tool card but before acknowledging
    /// the settled checkpoint. Only advance through that exact batch on this branch.
    pub(crate) async fn recover_pending(
        &mut self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
        pending: &mut RecoveredToolRound,
    ) -> Result<Option<CheckpointId>> {
        if pending.calls.is_empty() {
            return self
                .recover_final(conversation, incoming, pending)
                .await
                .map(Some);
        }
        let last = self
            .recover_commits(conversation, incoming, pending, None)
            .await?;
        let mut recovered = last.as_ref().map(|(checkpoint, _)| *checkpoint);
        // A crash can leave a pending round, or the child can start after disconnect.
        // Match the entire batch before using any local evidence of a launch.
        if pending.calls.iter().any(|call| {
            call.name.eq_ignore_ascii_case("Task")
                && TaskTarget::from_call(call) == TaskTarget::Fork
        }) {
            if let Some(round) = self
                .store
                .recoverable_task_round(conversation, pending.started_at_ms)
                .await?
            {
                // A matched batch may already have had its committed siblings removed.
                if last
                    .as_ref()
                    .is_some_and(|(_, previous)| previous.round_id == round.round_id)
                    || self
                        .matches_recovery_round(&round, pending, recovered, incoming)
                        .await?
                {
                    pending.source_round = Some(round.round_id);
                    recovered.get_or_insert(round.base_checkpoint_id);
                }
            }
        }
        if let Some(checkpoint) = recovered {
            if pending.calls.is_empty() {
                let checkpoint = self.recover_continuation(conversation, checkpoint).await?;
                return Ok(Some(checkpoint));
            }
            self.restore_completed_tools(checkpoint).await?;
        }
        Ok(recovered)
    }

    /// One staged batch can settle across successive transports. Consume
    /// only exact matches on this branch and return the last matched owner.
    async fn recover_commits(
        &self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
        pending: &mut RecoveredToolRound,
        stopped_run: Option<&crate::model::RunId>,
    ) -> Result<Option<(CheckpointId, ToolRoundSnapshot)>> {
        let commits = self
            .store
            .committed_tool_calls(conversation, pending.started_at_ms, stopped_run)
            .await?;
        let mut last = None;
        for batch in commits.chunk_by(|a, b| a.0 == b.0) {
            let id = &batch[0].0;
            let Some(round) = self.store.tool_round(id).await? else {
                continue;
            };
            let previous = last.as_ref().map(|(checkpoint, _)| *checkpoint);
            if !self
                .matches_recovery_round(&round, pending, previous, incoming)
                .await?
            {
                continue;
            }
            for (_, call_id, _) in batch {
                pending.remove_committed(call_id);
            }
            last = Some((batch[batch.len() - 1].2, round));
            if pending.calls.is_empty() {
                break;
            }
        }
        Ok(last)
    }

    async fn matches_recovery_round(
        &self,
        round: &ToolRoundSnapshot,
        pending: &RecoveredToolRound,
        previous: Option<CheckpointId>,
        incoming: &[CanonicalMessage],
    ) -> Result<bool> {
        if !round.matches_pending(pending) {
            return Ok(false);
        }
        let mut base = round.base_checkpoint_id;
        loop {
            let matched = match previous {
                Some(previous) => base == previous,
                None => {
                    matches_history(&self.store.load_checkpoint_messages(base).await?, incoming)?
                }
            };
            if matched {
                return Ok(true);
            }
            if round.round_id != crate::model::ToolRoundId::resume(&round.run_id) {
                return Ok(false);
            }
            let Some(parent) = self.store.resume_context_parent(base, pending).await? else {
                return Ok(false);
            };
            base = parent;
        }
    }

    async fn recover_continuation(
        &mut self,
        conversation: &ConversationId,
        checkpoint: CheckpointId,
    ) -> Result<CheckpointId> {
        let head = self
            .store
            .conversation(conversation)
            .await?
            .map_or(checkpoint, |local| local.current_checkpoint_id);
        let mut selected = checkpoint;
        if head != checkpoint {
            let base = self.store.load_checkpoint_messages(checkpoint).await?;
            let history = self.store.load_checkpoint_messages(head).await?;
            if history
                .strip_prefix(base.as_slice())
                .is_some_and(|tail| tail.iter().all(continues_turn))
            {
                selected = head;
            } else if history.iter().any(CanonicalMessage::is_summary) {
                // committed_tool_calls already proved this batch belongs to the
                // current branch. A summary replaces its roots. Only follow it
                // within the same user turn, and publish the new roots as well.
                if let Some(bytes) = self.store.cursor_checkpoint(head).await? {
                    let state = pb::ConversationStateStructure::decode(bytes.as_slice())?;
                    if super::same_turn(&self.store, &self.base.turns, &state.turns).await? {
                        self.select_input_branch(head).await?;
                        return Ok(head);
                    }
                }
            }
        }
        self.restore_local_presentation(selected).await?;
        Ok(selected)
    }

    async fn recover_final(
        &mut self,
        conversation: &ConversationId,
        incoming: &[CanonicalMessage],
        pending: &RecoveredToolRound,
    ) -> Result<CheckpointId> {
        let mismatch = || {
            Error::Protocol("pending assistant does not match the committed final answer".into())
        };
        let head = self
            .store
            .conversation(conversation)
            .await?
            .ok_or_else(mismatch)?
            .current_checkpoint_id;
        let history = self.store.load_checkpoint_messages(head).await?;
        // The staged answer can precede other saved responses from this same
        // turn when Cursor resends its original checkpoint on another reconnect.
        for (index, answer) in history.iter().enumerate().rev() {
            if !continues_turn(answer) {
                break;
            }
            let MessageContent::Assistant {
                text,
                thinking,
                replay_state,
                tool_calls,
                ..
            } = &answer.content
            else {
                continue;
            };
            if tool_calls.is_empty()
                && *text == pending.assistant.text
                && *thinking == pending.assistant.thinking
                && *replay_state == pending.assistant.replay_state
                && matches_history(&history[..index], incoming)?
            {
                self.restore_local_presentation(head).await?;
                return Ok(head);
            }
        }
        Err(mismatch())
    }

    pub async fn hydrate_messages(
        &self,
        conversation: &ConversationId,
        state: Option<&pb::ConversationStateStructure>,
    ) -> Result<Vec<CanonicalMessage>> {
        let mut messages = Vec::new();
        let Some(state) = state else {
            return Ok(messages);
        };
        for (ordinal, raw_id) in state.root_prompt_messages_json.iter().enumerate() {
            let id = BlobId::from_bytes(raw_id)?;
            let Some(data) = self.sync.get(&id).await? else {
                return Err(Error::Protocol(format!(
                    "missing message Blob {}",
                    id.to_base64()
                )));
            };
            let mut message =
                messages::decode(&data, format!("cursor-root:{}:{ordinal}", id.to_base64()))?;
            // A client root may name a history entry, never arbitrary local Blobs.
            // Only the identical tool result in this conversation owns its images.
            if message.role == Role::Tool && message.message_id.starts_with("cursor-history:") {
                let invalid = || Error::Protocol("unmatched inline history tool result".into());
                let saved = self
                    .store
                    .message(conversation, &message.message_id)
                    .await?
                    .ok_or_else(invalid)?;
                if messages::stable_messages("", std::slice::from_ref(&saved), "")? != [data] {
                    return Err(invalid());
                }
                message = saved;
            }
            messages.push(message);
        }
        Ok(messages)
    }
}
