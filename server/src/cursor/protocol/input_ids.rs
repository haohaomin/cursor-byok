//! Keep the user's message identity and the injection receipt distinct across checkpoints.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::collections::HashMap;

use super::proto::agent::v1 as pb;
use crate::store::BlobId;

impl pb::UserMessage {
    // Compare inline and referenced UTF-8 as decoded by Cursor. A hydrated
    // Blob may still begin with a second, literal U+FEFF. Its original byte
    // address distinguishes that case from an inline edit with a stale ID.
    pub(crate) fn replay_text(&self) -> &str {
        let Some(decoded) = self.text.strip_prefix('\u{feff}') else {
            return &self.text;
        };
        if self.text_blob_id.as_deref().is_some_and(|id| {
            BlobId::digest(format!("\u{feff}{}", self.text).as_bytes()).as_bytes() == id
        }) {
            return &self.text;
        }
        decoded
    }
}

impl pb::UserMessageAction {
    // A bubble can occur both in the unconfirmed list and as the current
    // input. Return duplicate attachments separately. They may contain the
    // only copy of bytes the retained message references.
    pub(crate) fn retain_unconfirmed(
        &mut self,
        accepted: impl Fn(&str) -> bool,
    ) -> HashMap<String, Vec<pb::SelectedContext>> {
        let mut copies = HashMap::<_, Vec<_>>::new();
        let mut seen = HashMap::<String, usize>::new();
        let mut notes = Vec::with_capacity(self.prepend_user_messages.len());
        for message in self.prepend_user_messages.drain(..) {
            let id = &message.message_id;
            if !id.is_empty() {
                let owner = if let Some(current) =
                    self.user_message.as_mut().filter(|m| m.message_id == *id)
                {
                    Some(current)
                } else if accepted(id) {
                    continue;
                } else {
                    seen.get(id).map(|&index| &mut notes[index])
                };
                if let Some(owner) = owner {
                    supply_text(owner, message.text);
                    if let Some(selected) = message.selected_context {
                        copies.entry(message.message_id).or_default().push(selected);
                    }
                    continue;
                }
                seen.insert(id.clone(), notes.len());
            }
            notes.push(message);
        }
        self.prepend_user_messages = notes;
        copies
    }
}

// The current message or first note owns its position and attachments. A
// repeated ID can be an earlier edit, so only reuse bytes the owner requested.
fn supply_text(owner: &mut pb::UserMessage, text: String) {
    let Some(id) = owner.pending_text_blob() else {
        return;
    };
    if !text.is_empty() && BlobId::digest(text.as_bytes()).as_bytes() == id {
        owner.text = match text.strip_prefix('\u{feff}') {
            Some(decoded) => decoded.to_owned(),
            None => text,
        };
        // Keep the verified ID only when a literal second BOM still needs
        // to be distinguished from an undecoded inline value.
        if !owner.text.starts_with('\u{feff}') {
            owner.text_blob_id = None;
        }
    }
}

const INJECTED_USER: &str = "runtime:injected-user:";
const WITH_PREPENDS: &str = "runtime:with-prepends:";

// Prepended bubbles belong to one runtime message. They have no turn or
// receipt of their own. Keep their opaque IDs on that message across reloads.
pub(crate) fn user_message_id(event: &str, prepended: &[&str]) -> String {
    if prepended.is_empty() {
        return format!("runtime:{event}");
    }
    let ids = prepended
        .iter()
        .map(|id| URL_SAFE_NO_PAD.encode(id))
        .collect::<Vec<_>>()
        .join(".");
    format!("{WITH_PREPENDS}{ids}:{event}")
}

pub(crate) fn prepended_ids(wire_id: &str) -> impl Iterator<Item = String> + '_ {
    wire_id
        .strip_prefix(WITH_PREPENDS)
        .and_then(|pair| pair.split_once(':'))
        .into_iter()
        .flat_map(|(ids, _)| ids.split('.'))
        .filter_map(|id| String::from_utf8(URL_SAFE_NO_PAD.decode(id).ok()?).ok())
        .filter(|id| !id.is_empty())
}

// Either opaque id can contain colons. Only the first needs encoding.
pub(crate) fn injected_user(message_id: &str, injection_id: &str) -> String {
    format!(
        "{INJECTED_USER}{}:{injection_id}",
        URL_SAFE_NO_PAD.encode(message_id)
    )
}

pub(crate) fn runtime_event_id(wire_id: &str) -> Option<String> {
    if let Some(pair) = wire_id.strip_prefix(WITH_PREPENDS) {
        let (_, event) = pair.split_once(':')?;
        return Some(event.to_owned());
    }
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
