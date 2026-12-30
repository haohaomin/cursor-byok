//! Stores messages waiting across Run lifecycle boundaries.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
};

use crate::{
    cursor::{
        checkpoint::messages,
        protocol::{input_ids, proto::agent::v1 as pb},
    },
    store::BlobId,
    Result,
};

use super::CompiledMessages;

pub(super) type TaskCard = Arc<super::task::CompletedTask>;

#[derive(Clone)]
pub(super) struct PendingBatch {
    pub input: CompiledMessages,
    pub task: Option<TaskCard>,
    pub context: Option<Arc<QueuedContext>>,
}

// Keep just the unconfirmed content needed to recompile a replacement.
// Workspace, mode and approval settings always come from the new request.
pub(super) struct QueuedContext {
    pub notes: Vec<pb::UserMessage>,
    pub history: Option<pb::ConversationHistory>,
}

impl From<CompiledMessages> for PendingBatch {
    fn from(input: CompiledMessages) -> Self {
        Self {
            input,
            task: None,
            context: None,
        }
    }
}

/// A replacement may send an unconfirmed bubble as its current question or
/// as a note on a later question. Keep the explicit question, and keep other
/// inherited inputs as separate turns in delivery order. The previous owner's
/// retry copies stay in the registry until the new initial checkpoint is saved.
pub(super) fn reconcile_user_input(
    pending: &mut Vec<PendingBatch>,
    request: &mut pb::AgentRunRequest,
) -> Vec<String> {
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        request.action.as_mut().and_then(|a| a.action.as_mut())
    else {
        return Vec::new();
    };
    let mut replaced = Vec::new();
    let mut inherited = HashSet::new();
    let current = action.user_message.as_ref().map(|u| u.message_id.clone());
    pending.retain(|queued| {
        let batch = &queued.input;
        if batch.delivery != super::MessageDelivery::BreakMessages {
            return true;
        }
        for user in &batch.turn_users {
            if user.message_id.is_empty() {
                continue;
            }
            if Some(&user.message_id) == current.as_ref() {
                replaced.push(batch.event_id.clone());
                if let Some(context) = &queued.context {
                    context.restore(action);
                }
                return false;
            }
            inherited.insert(user.message_id.clone());
        }
        for message in &batch.messages {
            inherited.extend(input_ids::prepended_ids(&message.message_id));
        }
        true
    });
    action.retain_unconfirmed(|id| inherited.contains(id));
    replaced
}

impl QueuedContext {
    fn restore(&self, action: &mut pb::UserMessageAction) {
        // Only a history that would append a message supersedes the queued one.
        if input_ids::trailing_messages(action.trailing_conversation_history.as_ref())
            .next()
            .is_none()
        {
            action
                .trailing_conversation_history
                .clone_from(&self.history);
        }
        // An explicit edit replaces the corresponding note. Never identify
        // anonymous notes by comparing their text.
        let positions: HashMap<_, _> = self
            .notes
            .iter()
            .enumerate()
            .filter(|(_, note)| !note.message_id.is_empty())
            .map(|(i, note)| (note.message_id.as_str(), i))
            .collect();
        let mut notes = self.notes.clone();
        for note in action.prepend_user_messages.drain(..) {
            if let Some(&i) = positions.get(note.message_id.as_str()) {
                notes[i] = note;
            } else {
                notes.push(note);
            }
        }
        action.prepend_user_messages = notes;
    }
}

// A previous owner may have saved its turns but still be waiting for a KV
// receipt. Only the selected local presentation proves which inputs it owns.
// Keep the messages for commit-time identity checks. Return the Task receipts
// whose native completion is already on this branch.
pub(super) fn reconcile_pending_turns(
    batches: &mut [CompiledMessages],
    state: &pb::ConversationStateStructure,
    model: &str,
) -> Result<Vec<String>> {
    let mut completed = Vec::new();
    if state.turns.is_empty() {
        return Ok(completed);
    }
    let roots: HashSet<_> = state
        .root_prompt_messages_json
        .iter()
        .map(Vec::as_slice)
        .collect();
    for batch in batches.iter_mut().filter(|batch| {
        !batch.turn_users.is_empty() || batch.event_id.starts_with("task-completed:")
    }) {
        let mut saved = HashSet::new();
        for message in &batch.messages {
            let Some(event) = message.runtime_event_id.as_deref() else {
                continue;
            };
            let wire = messages::stable_messages("", std::slice::from_ref(message), model)?;
            if let [root] = wire.as_slice() {
                if roots.contains(BlobId::digest(root).as_bytes().as_slice()) {
                    saved.insert(event);
                }
            }
        }
        if batch.event_id.starts_with("task-completed:") && saved.contains(batch.event_id.as_str())
        {
            completed.push(batch.event_id.clone());
        } else if batch.delivery == super::MessageDelivery::BackgroundCompletion {
            batch
                .turn_users
                .retain(|user| !saved.contains(user.message_id.as_str()));
        } else if saved.contains(batch.event_id.as_str()) {
            batch.turn_users.clear();
        }
    }
    Ok(completed)
}

#[derive(Default)]
pub(super) struct PendingMessages {
    queued: VecDeque<PendingBatch>,
    event_ids: HashSet<String>,
}

impl PendingMessages {
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.queued.is_empty()
    }

    pub fn push(&mut self, messages: PendingBatch) -> bool {
        if !self.event_ids.insert(messages.input.event_id.clone()) {
            return false;
        }
        self.queued.push_back(messages);
        true
    }

    pub fn task(&self, id: &str) -> Option<TaskCard> {
        if !self.event_ids.contains(id) {
            return None;
        }
        self.queued
            .iter()
            .find(|batch| batch.input.event_id == id)?
            .task
            .clone()
    }

    pub(super) fn background_users(
        &self,
        event_ids: &[String],
    ) -> Vec<crate::cursor::protocol::proto::agent::v1::UserMessage> {
        // The pending presentation follows the order of the submitted batch.
        // The commit can omit a notification that was already delivered.
        let mut wanted: HashSet<_> = event_ids.iter().map(String::as_str).collect();
        self.queued
            .iter()
            .map(|batch| &batch.input)
            .filter(|batch| batch.delivery == super::MessageDelivery::BackgroundCompletion)
            .flat_map(|batch| &batch.turn_users)
            .filter(|user| wanted.remove(user.message_id.as_str()))
            .cloned()
            .collect()
    }

    pub fn remove(&mut self, event_id: &str) {
        if self.event_ids.remove(event_id) {
            self.queued.retain(|batch| batch.input.event_id != event_id);
        }
    }

    /// Only interactive messages were waiting for this summary's reply.
    /// Background completions have their own owner and must remain queued.
    pub(super) fn take_deferred_inputs(&mut self) -> Vec<String> {
        let mut ids = Vec::new();
        self.queued.retain(|batch| {
            if batch.input.delivery != super::MessageDelivery::BreakMessages {
                return true;
            }
            let event = &batch.input.event_id;
            self.event_ids.remove(event);
            ids.push(
                event
                    .strip_prefix("inject-context:")
                    .unwrap_or(event)
                    .to_owned(),
            );
            false
        });
        ids
    }

    pub fn drain(&mut self) -> impl Iterator<Item = PendingBatch> + '_ {
        self.event_ids.clear();
        self.queued.drain(..)
    }
}
