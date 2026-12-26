//! Input identities committed on the selected checkpoint branch.
use std::collections::HashSet;

use crate::{
    cursor::protocol::input_ids,
    model::{CanonicalMessage, Origin, Role},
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
