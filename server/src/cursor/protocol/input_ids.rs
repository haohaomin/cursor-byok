//! Keep the user's message identity and the injection receipt distinct across checkpoints.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::collections::HashSet;

use super::proto::agent::v1 as pb;

impl pb::UserMessageAction {
    // A bubble can occur both in the unconfirmed list and as the current
    // input. Discard repeated references before asking Cursor for their text.
    pub(crate) fn retain_unconfirmed(&mut self, accepted: impl Fn(&str) -> bool) {
        let current = self
            .user_message
            .as_ref()
            .map(|user| user.message_id.as_str());
        let mut seen = HashSet::new();
        self.prepend_user_messages.retain(|message| {
            let id = &message.message_id;
            id.is_empty()
                || (Some(id.as_str()) != current && !accepted(id) && seen.insert(id.clone()))
        });
    }
}

const INJECTED_USER: &str = "runtime:injected-user:";

// Either opaque id can contain colons. Only the first needs encoding.
pub(crate) fn injected_user(message_id: &str, injection_id: &str) -> String {
    format!(
        "{INJECTED_USER}{}:{injection_id}",
        URL_SAFE_NO_PAD.encode(message_id)
    )
}

pub(crate) fn runtime_event_id(wire_id: &str) -> Option<String> {
    if let Some(pair) = wire_id.strip_prefix(INJECTED_USER) {
        let (_, injection) = pair.split_once(':')?;
        return Some(format!("inject-context:{injection}"));
    }
    wire_id.strip_prefix("runtime:").map(str::to_owned)
}

pub(crate) fn injected_user_id(wire_id: &str) -> Option<String> {
    let (encoded, _) = wire_id.strip_prefix(INJECTED_USER)?.split_once(':')?;
    String::from_utf8(URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()
}
