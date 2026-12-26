//! Converts between canonical Messages and Cursor checkpoint message data.

use crate::{
    cursor::{protocol::proto::agent::v1 as pb, services::blob_sync::BlobSynchronizer},
    model::{
        CanonicalMessage, ContentPart, ConversationId, MessageContent, Origin, ProjectedMessage,
        Role,
    },
    store::Store,
    Error, Result,
};

mod decode;
mod encode;
mod history;

pub(crate) use history::{import, import_trailing, replaces_user_info};

pub use decode::{decode, decode_pending};
pub(super) use encode::{stable_message, stable_projection};
pub use encode::{stable_messages, staged_final, staged_tool_round};

const REPLAY_ENVELOPE_PREFIX: &str = "cursor-byok:v1:";

/// Decode a selected snapshot without importing it or changing the active run.
pub async fn hydrate(
    store: &Store,
    sync: &BlobSynchronizer,
    conversation: &ConversationId,
    state: &pb::ConversationStateStructure,
) -> Result<Vec<CanonicalMessage>> {
    let messages =
        super::reads::ordered(&state.root_prompt_messages_json, |ordinal, id| async move {
            let Some(data) = sync.get(&id).await? else {
                return Err(Error::Protocol(format!(
                    "missing message Blob {}",
                    id.to_base64()
                )));
            };
            let mut message = decode(&data, format!("cursor-root:{}:{ordinal}", id.to_base64()))?;
            // A client root may name a history entry, never arbitrary local Blobs.
            // Only the identical tool result in this conversation owns its images.
            if message.role == Role::Tool && message.message_id.starts_with("cursor-history:") {
                let invalid = || Error::Protocol("unmatched inline history tool result".into());
                let saved = store
                    .message(conversation, &message.message_id)
                    .await?
                    .ok_or_else(invalid)?;
                if stable_messages("", std::slice::from_ref(&saved), "")? != [data] {
                    return Err(invalid());
                }
                message = saved;
            }
            Ok(message)
        })
        .await?;
    history::validate_tool_pairs(&messages)?;
    validate_prompt_root(&messages)?;
    Ok(messages)
}

fn validate_prompt_root(messages: &[CanonicalMessage]) -> Result<()> {
    let Some(prompt) = messages.first() else {
        return Ok(());
    };
    let is_prompt = |message: &CanonicalMessage| {
        message.role == Role::System && message.origin == Origin::Prompt
    };
    let count = messages.iter().filter(|message| is_prompt(message)).count();
    if count != 1 {
        return Err(Error::Protocol(format!(
            "Cursor history contains {count} system prompt roots"
        )));
    }
    // Checkpoint projection replaces slot zero when the system prompt changes.
    if !is_prompt(prompt) {
        return Err(Error::Protocol(
            "Cursor history must start with the system prompt".into(),
        ));
    }
    let MessageContent::Parts { parts, .. } = &prompt.content else {
        return Err(Error::Protocol(
            "Cursor system prompt root is not textual content".into(),
        ));
    };
    let [ContentPart::Text { .. }] = parts.as_slice() else {
        return Err(Error::Protocol(
            "Cursor system prompt root is not one text part".into(),
        ));
    };
    Ok(())
}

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
