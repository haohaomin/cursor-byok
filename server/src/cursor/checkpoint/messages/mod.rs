//! Converts between canonical Messages and Cursor checkpoint message data.

use crate::model::ProjectedMessage;

mod decode;
mod encode;
mod history;

pub(super) use history::validate_tool_pairs;
pub(crate) use history::{import, import_trailing, replaces_user_info};

pub use decode::{decode, decode_pending};
pub(super) use encode::stable_message;
pub use encode::{stable_messages, staged_final, staged_tool_round};

const REPLAY_ENVELOPE_PREFIX: &str = "cursor-byok:v1:";

// Import regenerates assistant and tool IDs. Runtime inputs and request
// contexts keep their IDs even when two branches have identical text.
pub(crate) fn matches_prefix(local: &[ProjectedMessage], incoming: &[ProjectedMessage]) -> bool {
    local.len() >= incoming.len()
        && local.iter().zip(incoming).all(|(saved, client)| {
            let preserves_id = client.message_id.starts_with("runtime:")
                || client.message_id.starts_with("request-context:");
            saved.role == client.role
                && saved.content == client.content
                && (!preserves_id || saved.message_id == client.message_id)
        })
}

#[cfg(test)]
mod tests;
