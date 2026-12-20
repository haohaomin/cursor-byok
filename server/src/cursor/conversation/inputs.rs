//! Keeps accepted input identities and delivery presentation across internal Runs.
use crate::{
    cursor::{
        compile::RuntimeAction,
        protocol::{events, input_ids, proto::agent::v1 as pb},
        transport::TransportHandle,
    },
    model::{CanonicalMessage, Origin, Role},
};
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Default)]
pub(crate) struct Inputs(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    seen: HashSet<String>,
    injected_users: HashSet<String>,
    pending: HashMap<String, PendingInput>,
    saved: SavedInputs,
}

// Rebuilt for the selected checkpoint, independently of receipts still in flight.
#[derive(Default)]
struct SavedInputs {
    steers: HashSet<String>,
    users: HashSet<String>,
    injections: HashSet<String>,
    injected_users: HashSet<String>,
}

pub(crate) struct PendingInput {
    pub user_message: Option<pb::UserMessage>,
    pub acknowledgements: Vec<String>,
}

impl Inputs {
    pub fn restore(&self, messages: &[CanonicalMessage], archived: &[(String, String)]) {
        let mut saved = SavedInputs::default();
        let current = messages
            .iter()
            .filter(|m| m.role == Role::User && m.origin == Origin::Runtime)
            .filter_map(|m| Some((m.message_id.as_str(), m.runtime_event_id.as_deref()?)));
        let previous = archived
            .iter()
            .map(|(id, event)| (id.as_str(), event.as_str()));
        for (message_id, event) in current.chain(previous) {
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
        self.0.lock().saved = saved;
    }
    pub fn has_steer(&self, event: &str) -> bool {
        self.0.lock().saved.steers.contains(event)
    }

    pub fn save_steer(&self, event: &str) {
        self.0.lock().saved.steers.insert(event.to_owned());
    }

    pub fn saved_user(&self, id: &str) -> bool {
        let state = self.0.lock();
        state.saved.users.contains(id) || state.saved.injected_users.contains(id)
    }
    pub fn saved_injection(&self, id: &str, user_id: Option<&str>) -> bool {
        let state = self.0.lock();
        state.saved.injections.contains(id)
            || user_id.is_some_and(|user| state.saved.users.contains(user))
    }

    pub fn contains(&self, id: &str) -> bool {
        self.0.lock().seen.contains(id)
    }
    pub fn contains_user(&self, message_id: &str) -> bool {
        let state = self.0.lock();
        state.injected_users.contains(message_id)
            || state.seen.contains(&format!("user-message:{message_id}"))
    }
    pub fn mark_seen(&self, id: String) -> bool {
        self.0.lock().seen.insert(id)
    }
    // An input still in the ordered inbox and one already queued for the
    // output owner share a single receipt, even when stop separates retries.
    pub fn reject_unaccepted(
        &self,
        handle: &TransportHandle,
        action: RuntimeAction,
        initial: &[pb::UserMessage],
    ) {
        let id = match action {
            RuntimeAction::Steer(_) => return,
            RuntimeAction::Inject(action, _) => {
                if action.injection_id.is_empty()
                    || self.saved_injection(&action.injection_id, None)
                {
                    return;
                }
                action.injection_id
            }
            RuntimeAction::UserMessage(action, _) => {
                let Some(user) = action.user_message else {
                    return;
                };
                let id = user.message_id;
                if id.is_empty()
                    || self.contains_user(&id)
                    || self.saved_user(&id)
                    || initial.iter().any(|input| input.message_id == id)
                {
                    return;
                }
                format!("user-message:{id}")
            }
        };
        if self.mark_seen(id.clone()) {
            let _ = handle.emit(&events::context_injection_rejected(
                id,
                "The target Run ended before accepting this input; submit it in a new turn".into(),
            ));
        }
    }

    pub fn queue(&self, id: String, user_message: Option<pb::UserMessage>) {
        let mut state = self.0.lock();
        state.seen.insert(id.clone());
        if let Some(user) = &user_message {
            if id != format!("user-message:{}", user.message_id) {
                state.injected_users.insert(user.message_id.clone());
            }
        }
        state.pending.insert(
            id.clone(),
            PendingInput {
                user_message,
                acknowledgements: vec![id],
            },
        );
    }
    // An explicit claim of an ordinary input shares its commit, but the
    // client still waits for the claim's own delivery notification.
    pub fn attach_acknowledgement(&self, original: &str, id: String) -> bool {
        let mut state = self.0.lock();
        let Some(pending) = state.pending.get_mut(original) else {
            return false;
        };
        pending.acknowledgements.push(id.clone());
        state.seen.insert(id);
        true
    }
    pub fn has_pending(&self) -> bool {
        !self.0.lock().pending.is_empty()
    }
    pub fn take(&self, id: &str) -> Option<PendingInput> {
        self.0.lock().pending.remove(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(id: &str) -> CanonicalMessage {
        let mut message = CanonicalMessage::text(id, Role::User, Origin::Runtime, "same text");
        message.runtime_event_id = input_ids::runtime_event_id(id);
        message
    }

    #[test]
    fn restored_steering_belongs_only_to_the_selected_branch() {
        let inputs = Inputs::default();
        let event = "task-steer:call";
        inputs.save_steer(event);
        assert!(inputs.has_steer(event));
        let id = format!("runtime:{event}");
        inputs.restore(&[saved(&id)], &[]);
        assert!(inputs.has_steer(event));
        inputs.restore(&[], &[(id, event.into())]);
        assert!(inputs.has_steer(event));
        assert!(!inputs.contains(event));
        inputs.restore(&[], &[]);
        assert!(!inputs.has_steer(event));
    }

    #[test]
    fn selected_branch_replaces_saved_receipts_without_losing_pending_input() {
        let inputs = Inputs::default();
        inputs.queue("awaiting".into(), None);
        let user = "user:甲:1";
        let injection = "claim:乙:2";
        inputs.restore(&[saved(&input_ids::injected_user(user, injection))], &[]);
        assert!(inputs.saved_user(user));
        assert!(inputs.saved_injection(injection, None));
        assert!(!inputs.saved_user(injection));
        assert!(!inputs.saved_injection(user, None));
        inputs.restore(&[saved("runtime:cursor:user:other:input:digest")], &[]);
        assert!(!inputs.saved_user(user));
        assert!(!inputs.saved_injection(injection, None));
        assert!(inputs.saved_user("other:input"));
        assert!(inputs.saved_injection("new-claim", Some("other:input")));
        assert!(inputs.take("awaiting").is_some());
    }

    #[test]
    fn system_claim_and_tool_ids_do_not_reserve_ordinary_users() {
        let inputs = Inputs::default();
        let mut tool = saved("runtime:user-message:call");
        tool.role = Role::Tool;
        tool.origin = Origin::Tool;
        inputs.restore(&[tool, saved("runtime:inject-context:notice")], &[]);
        assert!(inputs.saved_injection("notice", None));
        assert!(!inputs.saved_user("notice"));
        assert!(!inputs.saved_user("call"));
        assert!(!inputs.saved_injection("different", Some("call")));
    }
}
