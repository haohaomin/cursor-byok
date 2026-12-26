//! Derives Todo, Plan, and related checkpoint state from Messages.
use futures_util::future::try_join_all;
use prost::Message;

use crate::{
    cursor::{
        prompting::{derived_changes, DerivedChanges},
        protocol::proto::agent::v1 as pb,
        services::blob_sync::MAX_BATCH_BLOBS,
    },
    model::{CanonicalMessage, MessageContent},
    store::BlobId,
    Error, Result,
};

use super::CheckpointBuilder;

impl CheckpointBuilder {
    pub(super) async fn record_derived_state(
        &mut self,
        messages: &[CanonicalMessage],
    ) -> Result<()> {
        let changes = derived_changes(messages);
        let todos = if changes.todo_writes.is_empty() {
            None
        } else {
            Some(self.resolve_todos(&changes).await?)
        };
        let todo_values = todos
            .as_ref()
            .map(crate::cursor::todos::checked_items)
            .transpose()
            .map_err(Error::Protocol)?;
        let mut todo_ids = if todo_values.is_none() {
            self.base
                .todos
                .iter()
                .map(|raw| BlobId::from_bytes(raw))
                .collect::<Result<Vec<_>>>()?
        } else {
            Vec::new()
        };
        for (index, message) in todo_values.into_iter().flatten().enumerate() {
            let mut encoded = Vec::new();
            message.encode(&mut encoded)?;
            let id = BlobId::digest(&encoded);
            // A full write can restore a client-supplied item whose ID is
            // unchanged but whose bytes were never stored on this machine.
            let unchanged = self.base.todos.get(index).map(Vec::as_slice) == Some(id.as_bytes());
            if unchanged
                && (!changes.replaces_todos() || self.store.claim_cached_blob(&id).await?.is_some())
            {
                todo_ids.push(id);
            } else {
                todo_ids.push(self.sync.persist_independent(&encoded).await?);
            }
        }
        let plan_id = if let Some(value) = changes.plan {
            let text = value
                .get("plan")
                .and_then(serde_json::Value::as_str)
                .or_else(|| value.as_str())
                .or_else(|| value.get("overview").and_then(serde_json::Value::as_str))
                .ok_or_else(|| Error::Protocol("plan state has no textual plan".into()))?;
            let mut encoded = Vec::new();
            pb::ConversationPlan { plan: text.into() }.encode(&mut encoded)?;
            let id = BlobId::digest(&encoded);
            if self.base.plan.as_deref() == Some(id.as_bytes()) {
                Some(id)
            } else {
                Some(self.sync.persist(&encoded, &[]).await?)
            }
        } else {
            // Compaction can remove CreatePlan from model history while its
            // native plan still belongs to the selected checkpoint.
            self.base
                .plan
                .as_deref()
                .map(BlobId::from_bytes)
                .transpose()?
        };
        self.base.todos = todo_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        self.base.plan = plan_id.as_ref().map(|id| id.as_bytes().to_vec());
        Ok(())
    }

    /// Rebuild the state before a tool result using the same source as checkpoints.
    /// Cursor may omit its checkpoint while the server still has canonical history.
    pub(crate) async fn todo_state(
        &self,
        messages: &[CanonicalMessage],
    ) -> Result<serde_json::Value> {
        self.resolve_todos(&derived_changes(messages)).await
    }

    async fn resolve_todos(&self, changes: &DerivedChanges<'_>) -> Result<serde_json::Value> {
        let base = if changes.replaces_todos() {
            None
        } else {
            Some(self.base_todo_state().await?)
        };
        Ok(changes
            .apply_todos(base)
            .expect("checklist was seeded or replaced"))
    }

    /// This optional snapshot must never wait for Cursor to upload missing blobs.
    pub(super) async fn compaction_context(&self, max_tokens: u64) -> Result<Option<String>> {
        let mut items = Vec::with_capacity(self.base.todos.len());
        for raw in &self.base.todos {
            let id = BlobId::from_bytes(raw)?;
            let Some(data) = self.store.get_blob(&id).await? else {
                return Ok(None);
            };
            items.push(pb::TodoItem::decode(data.as_slice())?);
        }
        crate::cursor::todos::compaction_context(&items, max_tokens)
    }

    async fn base_todo_state(&self) -> Result<serde_json::Value> {
        let mut todos = Vec::with_capacity(self.base.todos.len());
        // Each blob is independent. Keep the checklist in checkpoint order
        // while allowing any failed read to drop the other pending requests.
        while todos.len() < self.base.todos.len() {
            let remaining = &self.base.todos[todos.len()..];
            let mut reads = Vec::with_capacity(MAX_BATCH_BLOBS);
            for raw in remaining.iter().take(MAX_BATCH_BLOBS) {
                // Leave repeated IDs for the cache on the next pass. Do not
                // hide an invalid duplicate from checklist validation.
                if remaining[..reads.len()].contains(raw) {
                    break;
                }
                reads.push(self.read_todo(BlobId::from_bytes(raw)?));
            }
            todos.extend(try_join_all(reads).await?);
        }
        Ok(serde_json::json!({"merge": false, "todos": todos}))
    }

    async fn read_todo(&self, id: BlobId) -> Result<serde_json::Value> {
        let data = self.sync.get(&id).await?.ok_or_else(|| {
            Error::Protocol(format!("Cursor Todo Blob is missing: {}", id.to_base64()))
        })?;
        let todo = pb::TodoItem::decode(data.as_slice())?;
        crate::cursor::todos::as_value(&todo)
    }
}

pub(super) fn update_current_step_state(
    messages: &[CanonicalMessage],
) -> Option<pb::CommunicateUpdateTurnState> {
    let mut state = pb::CommunicateUpdateTurnState::default();
    // A call ID is unique only inside its own tool round. Iterate the calls
    // in declaration order even when their receipts arrived in reverse.
    for round in messages.chunk_by(|_, next| matches!(next.content, MessageContent::ToolResult(_)))
    {
        let MessageContent::Assistant { tool_calls, .. } = &round[0].content else {
            continue;
        };
        for call in tool_calls {
            if normalize(&call.name) != "updatecurrentstep" {
                continue;
            }
            let Some(result) = round[1..]
                .iter()
                .find_map(|message| match &message.content {
                    MessageContent::ToolResult(result)
                        if !result.is_error
                            && result.call_id == call.call_id
                            && result.name == call.name =>
                    {
                        Some(result)
                    }
                    _ => None,
                })
            else {
                continue;
            };
            if let (Some(step), Some(message_index)) = (
                call.arguments
                    .get("current_step")
                    .and_then(serde_json::Value::as_str),
                update_message_index(&result.content),
            ) {
                state.history.push(pb::CommunicateUpdateHistoryEntry {
                    step: step.into(),
                    message_index,
                });
            }
            if let Some(summary) = call
                .arguments
                .get("final_summary")
                .and_then(serde_json::Value::as_str)
            {
                state.final_summary = Some(summary.into());
            }
            if let Some(subtitle) = call
                .arguments
                .get("completed_subtitle")
                .and_then(serde_json::Value::as_str)
            {
                state.completed_subtitle = Some(subtitle.into());
            }
        }
    }
    (!state.history.is_empty()
        || state.final_summary.is_some()
        || state.completed_subtitle.is_some())
    .then_some(state)
}

fn update_message_index(output: &str) -> Option<u32> {
    let value: serde_json::Value = serde_json::from_str(output).ok()?;
    value
        .get("success")
        .and_then(|success| success.get("message_index"))
        .and_then(serde_json::Value::as_u64)
        .and_then(|index| u32::try_from(index).ok())
}

fn normalize(name: &str) -> String {
    name.chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
#[path = "derived_tests.rs"]
mod tests;
