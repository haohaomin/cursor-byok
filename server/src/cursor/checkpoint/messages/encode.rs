//! Encodes canonical Messages into stable Cursor checkpoint message data.
use std::collections::HashSet;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};

use crate::{
    model::{
        project_checkpoint_messages, CanonicalMessage, ContentPart, ProjectedContent,
        ProjectedMessage, ProviderReplayState, Role, ToolCall, ToolCallContent, ToolResultMedia,
        ToolRoundAssistant,
    },
    Error, Result,
};

use super::REPLAY_ENVELOPE_PREFIX;

pub fn stable_messages(
    instructions: &str,
    messages: &[CanonicalMessage],
    model: &str,
) -> Result<Vec<Vec<u8>>> {
    stable_projection(instructions, messages)?
        .iter()
        .map(|message| stable_message(message, model))
        .collect()
}

pub(crate) fn stable_projection(
    instructions: &str,
    messages: &[CanonicalMessage],
) -> Result<Vec<ProjectedMessage>> {
    let mut projected = project_checkpoint_messages(messages)?;
    if !instructions.is_empty() {
        projected.insert(
            0,
            ProjectedMessage {
                message_id: "system".into(),
                role: Role::System,
                content: ProjectedContent::Parts(vec![ContentPart::Text {
                    text: instructions.into(),
                }]),
            },
        );
    }
    Ok(projected)
}

pub(crate) fn stable_message(message: &ProjectedMessage, model: &str) -> Result<Vec<u8>> {
    Ok(serde_json::to_vec(&wire_message(message, model, None)?)?)
}

pub fn staged_tool_round(
    assistant: &ToolRoundAssistant,
    calls: &[ToolCall],
    model: &str,
    allowed_tools: &[String],
    dynamic_tools: &HashSet<String>,
    started_at_ms: u64,
) -> Result<String> {
    let message = ProjectedMessage {
        message_id: assistant.model_call_id.clone(),
        role: Role::Assistant,
        content: ProjectedContent::Assistant {
            text: assistant.text.clone(),
            thinking: assistant.thinking.clone(),
            replay_state: assistant.replay_state.clone(),
            calls: calls
                .iter()
                .map(|call| ToolCallContent {
                    index: call.index,
                    call_id: call.call_id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                })
                .collect(),
        },
    };
    Ok(serde_json::to_string(&wire_message(
        &message,
        model,
        Some(PendingContext {
            allowed_tools,
            dynamic_tools,
            started_at_ms,
            tool_calls: Some(calls),
        }),
    )?)?)
}

pub fn staged_final(
    message: &CanonicalMessage,
    model: &str,
    allowed_tools: &[String],
    dynamic_tools: &HashSet<String>,
    started_at_ms: u64,
) -> Result<String> {
    let projected = project_checkpoint_messages(std::slice::from_ref(message))?;
    let assistant = projected
        .first()
        .filter(|message| message.role == Role::Assistant)
        .ok_or_else(|| {
            Error::Protocol("final checkpoint stage is not an assistant message".into())
        })?;
    Ok(serde_json::to_string(&wire_message(
        assistant,
        model,
        Some(PendingContext {
            allowed_tools,
            dynamic_tools,
            started_at_ms,
            tool_calls: None,
        }),
    )?)?)
}

#[derive(Clone, Copy)]
pub(super) struct PendingContext<'a> {
    allowed_tools: &'a [String],
    dynamic_tools: &'a HashSet<String>,
    started_at_ms: u64,
    tool_calls: Option<&'a [ToolCall]>,
}

pub(super) fn wire_message(
    message: &ProjectedMessage,
    model: &str,
    pending: Option<PendingContext<'_>>,
) -> Result<Value> {
    let mut root = Map::new();
    root.insert(
        "role".into(),
        Value::String(role_name(&message.role).into()),
    );
    root.insert("content".into(), wire_content(&message.content, model)?);
    root.insert("id".into(), Value::String(wire_message_id(message)));
    if matches!(&message.content, ProjectedContent::ToolResult(result)
        if matches!(result.image, Some(ToolResultMedia::Inline(_))))
    {
        root.insert(
            "providerOptions".into(),
            json!({"cursor": {"inlineHistoryId": message.message_id}}),
        );
    }
    if let ProjectedContent::Assistant { calls, .. } = &message.content {
        let mut cursor = Map::new();
        if let Some(pending) = pending {
            cursor.insert(
                "pendingToolCallStartedAtMs".into(),
                json!(pending.started_at_ms),
            );
            cursor.insert(
                "pendingToolExecutionContracts".into(),
                Value::Object(
                    calls
                        .iter()
                        .map(|call| {
                            let mut contract = json!({
                                "toolCallId": call.call_id,
                                "outerToolName": call.name,
                                "toolIdentifier": tool_identifier(&call.name, pending.dynamic_tools),
                                "isDynamic": pending.dynamic_tools.contains(&call.name),
                                "allowedToolNames": pending.allowed_tools,
                            });
                            if let Some(error) = pending
                                .tool_calls
                                .and_then(|calls| {
                                    calls.iter().find(|candidate| candidate.call_id == call.call_id)
                                })
                                .and_then(|call| call.argument_error.as_deref())
                            {
                                contract["argumentError"] = Value::String(error.into());
                            }
                            (call.call_id.clone(), contract)
                        })
                        .collect(),
                ),
            );
        }
        if !cursor.is_empty() {
            root.insert("providerOptions".into(), json!({"cursor": cursor}));
        }
    }
    Ok(Value::Object(root))
}

fn tool_identifier(name: &str, dynamic_tools: &HashSet<String>) -> String {
    if dynamic_tools.contains(name) {
        return name.into();
    }
    match name {
        "CallMcpTool" | "SembleSearch" | "SembleFindRelated" => "MCP".into(),
        "CreatePlan" => "CREATE_PLAN_V2".into(),
        "UpdateCurrentStep" => "COMMUNICATE_UPDATE".into(),
        _ => name
            .chars()
            .enumerate()
            .fold(String::new(), |mut value, (index, character)| {
                if index > 0 && character.is_ascii_uppercase() {
                    value.push('_');
                }
                value.push(character.to_ascii_uppercase());
                value
            }),
    }
}

fn wire_message_id(message: &ProjectedMessage) -> String {
    match &message.content {
        ProjectedContent::Assistant { .. } => "1".into(),
        ProjectedContent::ToolResult(result) => result.call_id.clone(),
        ProjectedContent::Parts(_) => message.message_id.clone(),
    }
}

fn wire_content(content: &ProjectedContent, model: &str) -> Result<Value> {
    Ok(match content {
        ProjectedContent::Parts(parts) => Value::Array(
            parts
                .iter()
                .map(|part| match part {
                    ContentPart::Text { text } => json!({"type":"text", "text":text}),
                    ContentPart::Image { mime_type, data } => json!({
                        "type":"image",
                        "image": STANDARD.encode(data),
                        "mimeType": mime_type,
                    }),
                })
                .collect(),
        ),
        ProjectedContent::Assistant {
            text,
            thinking,
            replay_state,
            calls,
        } => {
            let mut parts = replay_reasoning_parts(thinking, replay_state.as_ref(), model)?;
            if !text.is_empty() {
                parts.push(json!({"type":"text", "text":text}));
            }
            parts.extend(calls.iter().map(|call| {
                json!({
                    "type": "tool-call",
                    "toolCallId": call.call_id,
                    "toolName": call.name,
                    "args": call.arguments,
                })
            }));
            Value::Array(parts)
        }
        ProjectedContent::ToolResult(result) => json!([{
            "type": "tool-result",
            "toolCallId": result.call_id,
            "toolName": result.name,
            "result": result.content,
            "experimental_content": [{"type":"text", "text":result.content}],
            "isError": result.is_error,
        }]),
    })
}

fn replay_reasoning_parts(
    thinking: &str,
    replay_state: Option<&ProviderReplayState>,
    model: &str,
) -> Result<Vec<Value>> {
    let Some(replay_state) = replay_state else {
        return Ok((!thinking.is_empty())
            .then(|| {
                json!({
                    "type": "reasoning",
                    "text": thinking,
                    "providerOptions": {"cursor": {"modelName": model}},
                })
            })
            .into_iter()
            .collect());
    };

    if replay_state.provider_kind == "cursor_opaque" {
        if let Some(parts) = replay_state.value.get("parts") {
            let parts: Vec<super::decode::ReasoningPart> = serde_json::from_value(parts.clone())?;
            return parts
                .into_iter()
                .map(|part| Ok(serde_json::to_value(part)?))
                .collect();
        }
        if let Some(signatures) = replay_state
            .value
            .get("signatures")
            .and_then(Value::as_array)
        {
            let texts = replay_state.value.get("texts").and_then(Value::as_array);
            return signatures
                .iter()
                .enumerate()
                .map(|(index, signature)| {
                    let signature = signature.as_str().ok_or_else(|| {
                        Error::Protocol("Cursor opaque replay signature is not a string".into())
                    })?;
                    let text = texts
                        .and_then(|texts| texts.get(index))
                        .and_then(Value::as_str)
                        .unwrap_or(if index == 0 { thinking } else { "" });
                    Ok(json!({
                        "type": "reasoning",
                        "text": text,
                        "providerOptions": {"cursor": {"modelName": model}},
                        "signature": signature,
                    }))
                })
                .collect();
        }
    }

    let mut reasoning = json!({
        "type": "reasoning",
        "text": thinking,
        "providerOptions": {"cursor": {"modelName": model}},
    });
    reasoning["signature"] = Value::String(encode_replay_state(replay_state)?);
    Ok(vec![reasoning])
}

fn encode_replay_state(replay_state: &ProviderReplayState) -> Result<String> {
    if replay_state.provider_kind == "cursor_opaque" {
        return replay_state
            .value
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| Error::Protocol("Cursor opaque replay state is not a string".into()));
    }
    Ok(format!(
        "{REPLAY_ENVELOPE_PREFIX}{}",
        STANDARD.encode(serde_json::to_vec(replay_state)?)
    ))
}

fn role_name(role: &Role) -> &'static str {
    match role {
        Role::System => "system",
        Role::User => "user",
        Role::Assistant => "assistant",
        Role::Tool => "tool",
    }
}
