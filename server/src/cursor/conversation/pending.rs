//! Stores messages waiting across Run lifecycle boundaries.

use std::collections::{HashSet, VecDeque};

use crate::{
    cursor::{checkpoint::messages, protocol::proto::agent::v1 as pb},
    store::BlobId,
    Result,
};

use super::CompiledMessages;

// A previous owner may have saved its turns but still be waiting for a KV
// receipt. Only the selected local presentation proves which inputs it owns.
// Keep the messages themselves for normal commit-time identity checks.
pub(super) fn reconcile_pending_turns(
    batches: &mut [CompiledMessages],
    state: &pb::ConversationStateStructure,
    model: &str,
) -> Result<()> {
    if state.turns.is_empty() {
        return Ok(());
    }
    let roots: HashSet<_> = state
        .root_prompt_messages_json
        .iter()
        .map(Vec::as_slice)
        .collect();
    for batch in batches
        .iter_mut()
        .filter(|batch| !batch.turn_users.is_empty())
    {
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
        if batch.delivery == super::MessageDelivery::BackgroundCompletion {
            batch
                .turn_users
                .retain(|user| !saved.contains(user.message_id.as_str()));
        } else if saved.contains(batch.event_id.as_str()) {
            batch.turn_users.clear();
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct PendingMessages {
    queued: VecDeque<CompiledMessages>,
    event_ids: HashSet<String>,
}

impl PendingMessages {
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.queued.is_empty()
    }

    pub fn push(&mut self, messages: CompiledMessages) -> bool {
        if !self.event_ids.insert(messages.event_id.clone()) {
            return false;
        }
        self.queued.push_back(messages);
        true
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
            .filter(|batch| batch.delivery == super::MessageDelivery::BackgroundCompletion)
            .flat_map(|batch| &batch.turn_users)
            .filter(|user| wanted.remove(user.message_id.as_str()))
            .cloned()
            .collect()
    }

    pub fn remove(&mut self, event_id: &str) {
        if self.event_ids.remove(event_id) {
            self.queued.retain(|batch| batch.event_id != event_id);
        }
    }

    pub fn drain(&mut self) -> impl Iterator<Item = CompiledMessages> + '_ {
        self.event_ids.clear();
        self.queued.drain(..)
    }
}
