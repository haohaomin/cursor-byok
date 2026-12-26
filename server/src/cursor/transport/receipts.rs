//! Ordinary actions register a pending bubble in Cursor, even on retransmission.
use std::collections::HashSet;

use super::TransportHandle;
use crate::cursor::protocol::{events, proto::agent::v1 as pb};
use crate::Result;

#[derive(Default)]
pub(super) struct UserReceipts {
    // A retry can precede the original Run's first durable checkpoint.
    saved: HashSet<String>,
    waiting: HashSet<String>,
    confirmed: HashSet<String>,
}

impl UserReceipts {
    pub(super) fn end_turn(&mut self) {
        // The client processes unconfirmed messages again after TurnEnded.
        self.confirmed.clear();
    }

    fn confirm(&mut self, handle: &TransportHandle, user: &pb::UserMessage) -> Result<()> {
        if self.confirmed.insert(user.message_id.clone()) {
            handle.emit(&events::user_message_appended(user.clone()))?;
        }
        Ok(())
    }
}

impl TransportHandle {
    // The checkpoint worker sends UserMessageAppended after the local save
    // and before waiting for client blob replies. Publish both facts together.
    pub(crate) fn announce_saved(&self, event: &pb::AgentServerMessage) -> Result<()> {
        let Some(pb::agent_server_message::Message::InteractionUpdate(update)) = &event.message
        else {
            return self.emit(event);
        };
        let Some(pb::interaction_update::Message::UserMessageAppended(appended)) = &update.message
        else {
            return self.emit(event);
        };
        let mut receipts = self.receipts.lock();
        self.emit(event)?;
        if let Some(user) = &appended.user_message {
            receipts.waiting.remove(&user.message_id);
            receipts.saved.insert(user.message_id.clone());
        }
        Ok(())
    }

    // Initial Run inputs normally have no UserMessageAppended notification.
    pub(crate) fn initial_user_saved(&self, user: &pb::UserMessage) -> Result<()> {
        let mut receipts = self.receipts.lock();
        receipts.saved.insert(user.message_id.clone());
        if receipts.waiting.remove(&user.message_id) {
            receipts.confirm(self, user)?;
        }
        Ok(())
    }

    // This input belongs to the selected checkpoint on a prior connection.
    pub(crate) fn replay_saved_user(&self, user: &pb::UserMessage) -> Result<()> {
        let mut receipts = self.receipts.lock();
        receipts.saved.insert(user.message_id.clone());
        receipts.waiting.remove(&user.message_id);
        receipts.confirm(self, user)
    }

    pub(crate) fn replay_user(&self, user: &pb::UserMessage) -> Result<()> {
        let mut receipts = self.receipts.lock();
        if receipts.saved.contains(&user.message_id) {
            return receipts.confirm(self, user);
        }
        receipts.waiting.insert(user.message_id.clone());
        Ok(())
    }
}
