//! Maintains stable append-only Cursor root messages.
use crate::{cursor::checkpoint::messages, model::CanonicalMessage, store::BlobId, Error, Result};

use super::CheckpointBuilder;

#[cfg(test)]
#[path = "roots_tests.rs"]
mod tests;

#[derive(Clone)]
pub(super) struct RootFrontier {
    pub(super) ids: Vec<BlobId>,
    pub(super) generated: Vec<Vec<u8>>,
    pub(super) base_count: usize,
}

impl CheckpointBuilder {
    pub(super) async fn project_roots(
        &mut self,
        messages: &[CanonicalMessage],
    ) -> Result<Vec<BlobId>> {
        let instructions = self.effective_instructions();
        let projected = messages::stable_projection(&instructions, messages)?;
        let has_system = !instructions.is_empty();
        self.ensure_roots()?;
        let roots = self
            .roots
            .as_mut()
            .ok_or_else(|| Error::Protocol("Cursor root frontier was not initialized".into()))?;
        // A model group binds its member's instructions after the first save.
        // Keep the system slot separate from append-only conversation messages
        // even when this Run created the very first checkpoint.
        if has_system {
            let system = messages::stable_message(&projected[0], &self.model)?;
            if roots.ids.is_empty() {
                roots.ids.push(self.sync.persist(&system, &[]).await?);
                roots.base_count = 1;
            } else if roots.ids[0] != BlobId::digest(&system) {
                roots.ids[0] = self.sync.persist(&system, &[]).await?;
            }
        }
        if projected.len() < roots.ids.len() {
            return Err(Error::Protocol(format!(
                "Cursor stable history shrank from {} to {} roots",
                roots.ids.len(),
                projected.len()
            )));
        }
        // Parallel tool calls may coalesce into one assistant root. Skip
        // already published roots only after projection, before JSON encoding.
        let mut additions = Vec::with_capacity(projected.len() - roots.ids.len());
        for (index, root) in projected.into_iter().enumerate().skip(roots.base_count) {
            let message = messages::stable_message(&root, &self.model)?;
            if let Some(expected) = roots.generated.get(index - roots.base_count) {
                if &message != expected {
                    return Err(Error::Protocol(format!(
                        "Cursor stable root changed at index {index}"
                    )));
                }
            } else {
                additions.push(message);
            }
        }
        for message in additions {
            roots
                .ids
                .push(self.sync.persist_independent(&message).await?);
            roots.generated.push(message);
        }
        Ok(roots.ids.clone())
    }

    fn ensure_roots(&mut self) -> Result<()> {
        if self.roots.is_some() {
            return Ok(());
        }
        let ids = self
            .base
            .root_prompt_messages_json
            .iter()
            .map(|id| BlobId::from_bytes(id))
            .collect::<Result<Vec<_>>>()?;
        self.roots = Some(RootFrontier {
            base_count: ids.len(),
            ids,
            generated: Vec::new(),
        });
        Ok(())
    }

    pub(super) async fn replace_roots(
        &mut self,
        messages: &[CanonicalMessage],
    ) -> Result<Vec<BlobId>> {
        let wire_messages =
            messages::stable_messages(&self.effective_instructions(), messages, &self.model)?;
        self.ensure_roots()?;
        let previous_system = self
            .roots
            .as_ref()
            .and_then(|roots| roots.ids.first())
            .cloned();
        let mut ids = Vec::with_capacity(wire_messages.len());
        for (index, message) in wire_messages.iter().enumerate() {
            if index == 0
                && previous_system
                    .as_ref()
                    .is_some_and(|id| *id == BlobId::digest(message))
            {
                ids.push(previous_system.clone().expect("checked system root"));
            } else {
                ids.push(self.sync.persist(message, &[]).await?);
            }
        }
        self.roots = Some(RootFrontier {
            base_count: ids.len(),
            ids: ids.clone(),
            generated: Vec::new(),
        });
        Ok(ids)
    }
}
