//! Binds a provider usage measurement to the exact reusable request prefix.
use sha2::{Digest, Sha256};

use super::{ModelSpec, ProjectedMessage, PromptSpec};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ContextUsageAnchor {
    pub context_input_tokens: u64,
    pub message_count: usize,
    pub request_digest: [u8; 32],
}

pub(crate) fn context_usage_digest(
    prompt: &PromptSpec,
    model: &ModelSpec,
    history: &[ProjectedMessage],
) -> crate::Result<[u8; 32]> {
    // Cursor may assign new local message IDs when hydrating a checkpoint.
    // Roles and contents are provider-visible; those local identities are not.
    let messages = history
        .iter()
        .map(|message| (&message.role, &message.content))
        .collect::<Vec<_>>();
    Ok(Sha256::digest(serde_json::to_vec(&(prompt, model, messages))?).into())
}

/// Group IDs are stable while their serving models change. A provider's token
/// count is reusable only with the same resolved source and inference options.
pub(crate) fn context_usage_source_digest(
    request_digest: [u8; 32],
    source: Option<&ModelSpec>,
) -> crate::Result<[u8; 32]> {
    match source {
        Some(source) => Ok(Sha256::digest(serde_json::to_vec(&(request_digest, source))?).into()),
        None => Ok(request_digest),
    }
}
