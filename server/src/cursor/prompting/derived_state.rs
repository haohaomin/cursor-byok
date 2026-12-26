//! Builds deterministic prompt state derived from Conversation context.
use serde_json::Value;

use crate::model::{CanonicalMessage, MessageContent};

#[derive(Default)]
pub(crate) struct DerivedChanges<'a> {
    pub todo_writes: Vec<&'a Value>,
    pub plan: Option<&'a Value>,
}

impl DerivedChanges<'_> {
    pub fn replaces_todos(&self) -> bool {
        self.todo_writes
            .first()
            .is_some_and(|input| input["merge"] == false)
    }

    pub fn apply_todos(&self, initial: Option<Value>) -> Option<Value> {
        self.todo_writes.iter().fold(initial, |current, input| {
            Some(apply_todo_write(current, (*input).clone()))
        })
    }
}

pub(crate) fn derived_changes(messages: &[CanonicalMessage]) -> DerivedChanges<'_> {
    let mut changes = DerivedChanges::default();
    let mut calls = std::collections::HashMap::new();
    for message in messages {
        match &message.content {
            MessageContent::Assistant { tool_calls, .. } => {
                calls.clear();
                calls.extend(tool_calls.iter().map(|call| (call.call_id.as_str(), call)));
            }
            MessageContent::ToolResult(result) => {
                let Some(call) = calls.remove(result.call_id.as_str()) else {
                    continue;
                };
                if result.is_error || result.name != call.name {
                    continue;
                }
                match normalize(&call.name).as_str() {
                    "todowrite" | "updatetodos" => {
                        // Only a successful complete list supersedes the checkpoint
                        // and every earlier patch, including an explicit clear.
                        if call.arguments["merge"] == false {
                            changes.todo_writes.clear();
                        }
                        changes.todo_writes.push(&call.arguments);
                    }
                    "createplan" | "updateplan" | "writeplan" => {
                        changes.plan = Some(&call.arguments)
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    changes
}

pub(crate) fn apply_todo_write(current: Option<Value>, mut input: Value) -> Value {
    if !input.get("merge").and_then(Value::as_bool).unwrap_or(false) {
        return input;
    }
    let mut todos = current
        .as_ref()
        .and_then(|value| value.get("todos"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let patches = input
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for patch in patches {
        let existing = patch.get("id").and_then(Value::as_str).and_then(|id| {
            todos
                .iter_mut()
                .find(|todo| todo.get("id").and_then(Value::as_str) == Some(id))
        });
        match (existing, patch) {
            (Some(Value::Object(todo)), Value::Object(patch)) => todo.extend(patch),
            (_, patch) => todos.push(patch),
        }
    }
    if let Some(object) = input.as_object_mut() {
        object.insert("merge".into(), Value::Bool(false));
        object.insert("todos".into(), Value::Array(todos));
    }
    input
}

fn normalize(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::derived_changes;
    use crate::model::{
        CanonicalMessage, MessageContent, Origin, Role, ToolCallContent, ToolResultContent,
    };

    #[test]
    fn merge_patch_inherits_content_from_checkpoint_todo_state() {
        let messages = todo_write_messages(json!({
            "merge": true,
            "todos": [{"id": "tests", "status": "completed"}],
        }));
        let initial = json!({
            "merge": false,
            "todos": [{
                "id": "tests",
                "content": "Run focused tests",
                "status": "in_progress",
            }],
        });
        let changes = derived_changes(&messages);
        assert!(!changes.replaces_todos());
        assert_eq!(
            changes.apply_todos(Some(initial)),
            Some(json!({
                "merge": false,
                "todos": [{
                    "id": "tests",
                    "content": "Run focused tests",
                    "status": "completed",
                }],
            }))
        );
    }

    fn todo_write_messages(arguments: Value) -> Vec<CanonicalMessage> {
        vec![
            CanonicalMessage {
                message_id: "assistant".into(),
                role: Role::Assistant,
                origin: Origin::Assistant,
                content: MessageContent::Assistant {
                    text: String::new(),
                    thinking: String::new(),
                    tool_round_id: None,
                    replay_state: None,
                    tool_calls: vec![ToolCallContent {
                        index: 0,
                        call_id: "todo-call".into(),
                        name: "TodoWrite".into(),
                        arguments,
                    }],
                },
                runtime_event_id: None,
            },
            CanonicalMessage {
                message_id: "result".into(),
                role: Role::Tool,
                origin: Origin::Tool,
                content: MessageContent::ToolResult(ToolResultContent {
                    call_id: "todo-call".into(),
                    name: "TodoWrite".into(),
                    content: "{}".into(),
                    is_error: false,
                    image: None,
                    provider_parts: Vec::new(),
                }),
                runtime_event_id: None,
            },
        ]
    }
}
