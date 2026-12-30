//! Keep the user's message identity and the injection receipt distinct across checkpoints.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::collections::{HashMap, HashSet};

use super::proto::agent::v1 as pb;
use crate::store::BlobId;

impl pb::UserMessage {
    pub(crate) fn replay_thread(&self) -> Option<&str> {
        self.thread_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
    }

    pub(crate) fn replay_fork(&self) -> Option<&str> {
        self.forked_context.as_deref().filter(|s| !s.is_empty())
    }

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

// Trailing history is appended to an existing conversation. Only populated
// entries are imported, and replace_user_info only applies to initial history.
pub(crate) fn trailing_messages(
    history: Option<&pb::ConversationHistory>,
) -> impl Iterator<Item = &pb::ConversationHistoryMessage> {
    history
        .into_iter()
        .flat_map(|h| &h.messages)
        .filter(|m| m.message.is_some())
}

impl pb::UserMessageAction {
    // A bubble can occur both in the unconfirmed list and as the current
    // input. A repeated or acknowledged note can still hold the only
    // bytes referenced by a different bubble in this action.
    pub(crate) fn retain_unconfirmed(
        &mut self,
        accepted: impl Fn(&str) -> bool,
    ) -> Vec<pb::SelectedContext> {
        let current = self.user_message.as_ref().map(|m| &m.message_id);
        let needs_text = self
            .user_message
            .iter()
            .chain(&self.prepend_user_messages)
            .any(|m| m.pending_text_blob().is_some());
        let mut texts = HashMap::new();
        let mut copies = Vec::new();
        let mut seen = HashSet::new();
        self.prepend_user_messages.retain_mut(|message| {
            let id = &message.message_id;
            if id.is_empty() {
                return true;
            }
            if Some(id) != current && !accepted(id) && seen.insert(id.clone()) {
                return true;
            }
            if needs_text && !message.text.is_empty() {
                texts.insert(
                    *BlobId::digest(message.text.as_bytes()).as_bytes(),
                    std::mem::take(&mut message.text),
                );
            }
            copies.extend(message.selected_context.take());
            false
        });
        if !texts.is_empty() {
            for message in self
                .user_message
                .iter_mut()
                .chain(&mut self.prepend_user_messages)
            {
                let Some(text) = message.pending_text_blob().and_then(|id| texts.get(id)) else {
                    continue;
                };
                message.text = text.strip_prefix('\u{feff}').unwrap_or(text).to_owned();
                // Keep the verified ID only for a second, literal BOM.
                if !message.text.starts_with('\u{feff}') {
                    message.text_blob_id = None;
                }
            }
        }
        copies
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
