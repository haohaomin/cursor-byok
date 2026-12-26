//! Stores messages waiting across Run lifecycle boundaries.

use std::collections::{HashSet, VecDeque};

use super::CompiledMessages;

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
