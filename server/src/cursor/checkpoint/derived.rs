//! Derives Todo, Plan, and related checkpoint state from Messages.
use std::collections::HashMap;

use prost::Message;

use crate::{
    cursor::{
        prompting::{fold_derived_state, fold_derived_state_from, DerivedState},
        protocol::proto::agent::v1 as pb,
    },
    model::{CanonicalMessage, MessageContent},
    store::BlobId,
    Error, Result,
};

use super::CheckpointBuilder;

impl CheckpointBuilder {
    pub(super) async fn build_derived_state(
        &self,
        messages: &[CanonicalMessage],
    ) -> Result<(Vec<BlobId>, Option<BlobId>)> {
        let changes = fold_derived_state(messages);
        let state = if changes.todos.is_some() && !self.base.todos.is_empty() {
            fold_derived_state_from(
                messages,
                DerivedState {
                    todos: Some(self.base_todo_state().await?),
                    plan: None,
                },
            )
        } else {
            changes
        };
        let todo_values = state
            .todos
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
            if self.base.todos.get(index).map(|raw| raw.as_slice()) == Some(id.as_bytes()) {
                todo_ids.push(id);
            } else {
                todo_ids.push(self.sync.persist(&encoded, &[]).await?);
            }
        }
        let plan_id = if let Some(value) = state.plan {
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
        Ok((todo_ids, plan_id))
    }

    /// Rebuild the state before a tool result using the same source as checkpoints.
    /// Cursor may omit its checkpoint while the server still has canonical history.
    pub(crate) async fn todo_state(
        &self,
        messages: &[CanonicalMessage],
    ) -> Result<serde_json::Value> {
        Ok(fold_derived_state_from(
            messages,
            DerivedState {
                todos: Some(self.base_todo_state().await?),
                plan: None,
            },
        )
        .todos
        .expect("Todo state was seeded"))
    }

    /// This optional snapshot must never wait for Cursor to upload missing blobs.
    pub(crate) async fn compaction_context(
        &self,
        live: Option<&serde_json::Value>,
        max_tokens: u64,
    ) -> Result<Option<String>> {
        let items = if let Some(state) = live {
            crate::cursor::todos::checked_items(state).map_err(Error::Protocol)?
        } else {
            let mut items = Vec::with_capacity(self.base.todos.len());
            for raw in &self.base.todos {
                let id = BlobId::from_bytes(raw)?;
                let Some(data) = self.store.get_blob(&id).await? else {
                    return Ok(None);
                };
                items.push(pb::TodoItem::decode(data.as_slice())?);
            }
            items
        };
        crate::cursor::todos::compaction_context(&items, max_tokens)
    }

    async fn base_todo_state(&self) -> Result<serde_json::Value> {
        let mut todos = Vec::with_capacity(self.base.todos.len());
        for raw_id in &self.base.todos {
            let id = BlobId::from_bytes(raw_id)?;
            let data = self.sync.get(&id).await?.ok_or_else(|| {
                Error::Protocol(format!("Cursor Todo Blob is missing: {}", id.to_base64()))
            })?;
            let todo = pb::TodoItem::decode(data.as_slice())?;
            todos.push(crate::cursor::todos::as_value(&todo)?);
        }
        Ok(serde_json::json!({"merge": false, "todos": todos}))
    }
}

pub(super) fn update_current_step_state(
    messages: &[CanonicalMessage],
) -> Option<pb::CommunicateUpdateTurnState> {
    let result_indices = messages
        .iter()
        .filter_map(|message| match &message.content {
            MessageContent::ToolResult(result) => {
                update_message_index(&result.content).map(|index| (result.call_id.as_str(), index))
            }
            _ => None,
        })
        .collect::<HashMap<_, _>>();
    let mut state = pb::CommunicateUpdateTurnState::default();
    for message in messages {
        let MessageContent::Assistant { tool_calls, .. } = &message.content else {
            continue;
        };
        for call in tool_calls {
            if normalize(&call.name) != "updatecurrentstep" {
                continue;
            }
            if let (Some(step), Some(message_index)) = (
                call.arguments
                    .get("current_step")
                    .and_then(serde_json::Value::as_str),
                result_indices.get(call.call_id.as_str()),
            ) {
                state.history.push(pb::CommunicateUpdateHistoryEntry {
                    step: step.into(),
                    message_index: *message_index,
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
