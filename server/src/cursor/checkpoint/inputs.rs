//! Input identities committed on the selected checkpoint branch.
use std::collections::HashSet;

use crate::{
    cursor::protocol::{input_ids, proto::agent::v1 as pb},
    model::{CanonicalMessage, ConversationId, Origin, Role},
    store::Store,
    Result,
};

// Rebuilt for the selected checkpoint, independently of receipts still in flight.
#[derive(Default)]
pub(crate) struct SavedInputs {
    pub(crate) steers: HashSet<String>,
    pub(crate) users: HashSet<String>,
    pub(crate) injections: HashSet<String>,
    injected_users: HashSet<String>,
    prepended: HashSet<String>,
}

impl SavedInputs {
    // Before asking for a note's text, check the same branch that will
    // receive this input. A retry owns its original base, even on a new head.
    pub(crate) async fn before_input(
        store: &Store,
        conversation: &ConversationId,
        user: &str,
        state: Option<&pb::ConversationStateStructure>,
        history: &[CanonicalMessage],
    ) -> Result<Self> {
        let anchor = if user.is_empty() {
            None
        } else {
            store
                .input_anchor(conversation, &format!("cursor:user:{user}"))
                .await?
        };
        let checkpoint = if let Some(anchor) = anchor {
            Some(anchor.base)
        } else if let Some(state) = state.filter(|_| !history.is_empty()) {
            if !history.iter().any(CanonicalMessage::is_summary) {
                return Ok(Self::from_history(history, &[]));
            }
            super::recovery::stored_checkpoint(store, conversation, state).await?
        } else {
            store
                .conversation(conversation)
                .await?
                .map(|c| c.current_checkpoint_id)
        };
        let mut saved = match checkpoint {
            Some(id) => Self::from_history(&[], &store.branch_runtime_events(id).await?),
            None => Self::from_history(history, &[]),
        };
        if user.is_empty() && history.is_empty() {
            // Without a client snapshot an idless child can be retrying any
            // input on the local branch. Keep its notes until the instruction
            // identifies its original base. Only standalone IDs are certain.
            for id in saved.prepended.drain() {
                saved.users.remove(&id);
                saved.injected_users.remove(&id);
            }
        }
        Ok(saved)
    }

    pub(crate) fn from_history(
        messages: &[CanonicalMessage],
        archived: &[(String, String)],
    ) -> Self {
        let mut saved = Self::default();
        let current = messages
            .iter()
            .filter(|m| m.role == Role::User && m.origin == Origin::Runtime)
            .filter_map(|m| Some((m.message_id.as_str(), m.runtime_event_id.as_deref()?)));
        let previous = archived
            .iter()
            .map(|(id, event)| (id.as_str(), event.as_str()));
        for (message_id, event) in current.chain(previous) {
            saved.record_prepended(message_id);
            if event.starts_with("task-steer:") {
                saved.steers.insert(event.to_owned());
            } else if let Some(id) = event.strip_prefix("user-message:") {
                saved.users.insert(id.to_owned());
            } else if let Some(id) = event.strip_prefix("inject-context:") {
                saved.injections.insert(id.to_owned());
                if let Some(user) = input_ids::injected_user_id(message_id) {
                    saved.injected_users.insert(user);
                }
            } else if let Some((id, _digest)) = event
                .strip_prefix("cursor:user:")
                .and_then(|value| value.rsplit_once(':'))
            {
                saved.users.insert(id.to_owned());
            }
        }
        saved
    }

    pub(crate) fn has_user(&self, id: &str) -> bool {
        self.users.contains(id) || self.injected_users.contains(id)
    }

    pub(crate) fn record_prepended(&mut self, message_id: &str) {
        self.prepended.extend(input_ids::prepended_ids(message_id));
    }

    // A note must never acknowledge a standalone user message.
    pub(crate) fn has_bubble(&self, id: &str) -> bool {
        self.prepended.contains(id) || self.has_user(id)
    }
}
