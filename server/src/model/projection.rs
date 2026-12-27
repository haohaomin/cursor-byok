//! Projects canonical Messages into provider-visible model input.
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

use super::{
    normalize_tool_name, CanonicalMessage, ContentPart, MessageContent, ProviderReplayState, Role,
    ToolCallContent, ToolResultContent,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum ProjectedContent {
    Parts(Vec<ContentPart>),
    Assistant {
        text: String,
        thinking: String,
        replay_state: Option<ProviderReplayState>,
        calls: Vec<ToolCallContent>,
    },
    ToolResult(ToolResultContent),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ProjectedMessage {
    pub message_id: String,
    pub role: Role,
    pub content: ProjectedContent,
}

pub fn project_messages(messages: &[CanonicalMessage]) -> Result<Vec<ProjectedMessage>> {
    project(messages, Target::Provider)
}

/// Keep independent context parts intact for checkpoint encoding and comparison.
pub(crate) fn project_checkpoint_messages(
    messages: &[CanonicalMessage],
) -> Result<Vec<ProjectedMessage>> {
    project(messages, Target::Checkpoint)
}

#[derive(Clone, Copy)]
enum Target {
    Provider,
    Checkpoint,
}

fn project(messages: &[CanonicalMessage], target: Target) -> Result<Vec<ProjectedMessage>> {
    let mut projected = Vec::new();
    let mut index = 0;
    while index < messages.len() {
        if let Some((group, next)) = project_tool_round(messages, index)? {
            projected.extend(group);
            index = next;
        } else {
            projected.push(project_message(&messages[index], target));
            index += 1;
        }
    }
    Ok(projected)
}

/// Removes provider-visible image parts for models configured as text-only.
/// Canonical messages remain unchanged so the setting can be changed without
/// losing the original conversation input.
pub fn strip_images(messages: &mut [ProjectedMessage]) {
    for message in messages {
        let parts = match &mut message.content {
            ProjectedContent::Parts(parts) => parts,
            ProjectedContent::ToolResult(result) => {
                result.image = None;
                &mut result.provider_parts
            }
            ProjectedContent::Assistant { .. } => continue,
        };
        parts.retain(|part| !matches!(part, ContentPart::Image { .. }));
    }
}

fn project_tool_round(
    messages: &[CanonicalMessage],
    start: usize,
) -> Result<Option<(Vec<ProjectedMessage>, usize)>> {
    let MessageContent::Assistant {
        tool_round_id: Some(group_id),
        tool_calls,
        ..
    } = &messages[start].content
    else {
        return Ok(None);
    };
    if tool_calls.is_empty() {
        return Ok(None);
    }

    let mut cursor = start;
    let mut text = String::new();
    let mut thinking = String::new();
    let mut replay_state = None;
    let mut calls = Vec::new();
    let mut results = Vec::new();
    let mut result_ids = HashSet::new();

    while cursor < messages.len() {
        let MessageContent::Assistant {
            text: part_text,
            thinking: part_thinking,
            tool_round_id: Some(candidate_group),
            replay_state: part_replay,
            tool_calls: part_calls,
        } = &messages[cursor].content
        else {
            break;
        };
        if candidate_group != group_id || part_calls.is_empty() {
            break;
        }
        text.push_str(part_text);
        thinking.push_str(part_thinking);
        if replay_state.is_none() {
            replay_state = part_replay.clone();
        } else if part_replay.is_some() {
            return Err(Error::Protocol(
                "tool round repeats provider replay state".into(),
            ));
        }
        calls.extend(part_calls.iter().map(normalized_tool_call));
        cursor += 1;

        while cursor < messages.len() {
            let MessageContent::ToolResult(result) = &messages[cursor].content else {
                break;
            };
            if !calls.iter().any(|call| call.call_id == result.call_id) {
                break;
            }
            if !result_ids.insert(result.call_id.clone()) {
                return Err(Error::Protocol(format!(
                    "duplicate tool result call_id: {}",
                    result.call_id
                )));
            }
            results.push((messages[cursor].message_id.clone(), result.clone()));
            cursor += 1;
        }
    }

    calls.sort_by_key(|call| call.index);
    for call in &calls {
        if !result_ids.contains(&call.call_id) {
            return Err(Error::Protocol(format!(
                "assistant tool call has no result call_id: {}",
                call.call_id
            )));
        }
    }

    let mut output = Vec::with_capacity(results.len() + 1);
    output.push(ProjectedMessage {
        message_id: messages[start].message_id.clone(),
        role: Role::Assistant,
        content: ProjectedContent::Assistant {
            text,
            thinking,
            replay_state,
            calls,
        },
    });
    output.extend(
        results
            .into_iter()
            .map(|(message_id, result)| ProjectedMessage {
                message_id,
                role: Role::Tool,
                content: ProjectedContent::ToolResult(normalized_tool_result(&result)),
            }),
    );
    Ok(Some((output, cursor)))
}

fn project_message(message: &CanonicalMessage, target: Target) -> ProjectedMessage {
    let content = match &message.content {
        // The provider sees a single text block. The checkpoint needs the
        // boundaries so subsequent turns can update one source independently.
        MessageContent::Parts { parts, .. }
            if matches!(target, Target::Provider)
                && super::is_context(message)
                && parts.len() > 1
                && parts
                    .iter()
                    .all(|part| matches!(part, ContentPart::Text { .. })) =>
        {
            let mut text = String::new();
            for part in parts {
                if let ContentPart::Text { text: segment } = part {
                    text.push_str(segment);
                }
            }
            ProjectedContent::Parts(vec![ContentPart::Text { text }])
        }
        MessageContent::Parts { parts, .. } => ProjectedContent::Parts(parts.clone()),
        MessageContent::Assistant {
            text,
            thinking,
            replay_state,
            tool_calls,
            ..
        } => ProjectedContent::Assistant {
            text: text.clone(),
            thinking: thinking.clone(),
            replay_state: replay_state.clone(),
            calls: tool_calls.iter().map(normalized_tool_call).collect(),
        },
        MessageContent::ToolResult(result) => {
            ProjectedContent::ToolResult(normalized_tool_result(result))
        }
    };
    ProjectedMessage {
        message_id: message.message_id.clone(),
        role: message.role.clone(),
        content,
    }
}

fn normalized_tool_call(call: &ToolCallContent) -> ToolCallContent {
    let mut call = call.clone();
    call.name = normalize_tool_name(&call.name);
    call
}

fn normalized_tool_result(result: &ToolResultContent) -> ToolResultContent {
    let mut result = result.clone();
    result.name = normalize_tool_name(&result.name);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Origin;
    use serde_json::json;

    #[test]
    fn only_the_provider_joins_text_segments_of_a_request_context() {
        let text = |value: &str| ContentPart::Text { text: value.into() };
        let parts = vec![text("workspace"), text("\n\npolicy")];
        let mut context = CanonicalMessage {
            message_id: "request-context:turn".into(),
            role: Role::User,
            origin: Origin::Prompt,
            content: MessageContent::Parts {
                parts: parts.clone(),
                subagent_roles: Vec::new(),
            },
            runtime_event_id: None,
        };
        let project = |message: &CanonicalMessage| {
            project_messages(std::slice::from_ref(message))
                .unwrap()
                .remove(0)
                .content
        };
        assert_eq!(
            project(&context),
            ProjectedContent::Parts(vec![text("workspace\n\npolicy")])
        );
        let original = ProjectedContent::Parts(parts);
        assert_eq!(
            project_checkpoint_messages(std::slice::from_ref(&context)).unwrap()[0].content,
            original
        );
        context.origin = Origin::User;
        assert_eq!(project(&context), original);
        context.origin = Origin::Prompt;
        context.message_id = "selected-context:turn".into();
        assert_eq!(project(&context), original);
    }

    #[test]
    fn tool_names_are_normalized_before_provider_dispatch() {
        let messages = [CanonicalMessage {
            message_id: "assistant-1".into(),
            role: Role::Assistant,
            origin: Origin::Assistant,
            content: MessageContent::Assistant {
                text: String::new(),
                thinking: String::new(),
                tool_round_id: None,
                replay_state: None,
                tool_calls: vec![ToolCallContent {
                    index: 0,
                    call_id: "call-1".into(),
                    name: "multi_tool_use.parallel".into(),
                    arguments: json!({}),
                }],
            },
            runtime_event_id: None,
        }];

        let projected = project_messages(&messages).unwrap();
        let ProjectedContent::Assistant { calls, .. } = &projected[0].content else {
            panic!("expected assistant projection");
        };
        assert_eq!(calls[0].name, "multi_tool_use_parallel");
    }

    #[test]
    fn strip_images_keeps_hydrated_tool_text_and_removes_the_blob_reference() {
        let text = ContentPart::Text {
            text: "Read output".into(),
        };
        let mut projected = [ProjectedMessage {
            message_id: "read".into(),
            role: Role::Tool,
            content: ProjectedContent::ToolResult(ToolResultContent {
                call_id: "call".into(),
                name: "Read".into(),
                is_error: false,
                content: "Read output".into(),
                image: Some(crate::model::ToolResultMedia::File(
                    crate::model::ToolImageReference {
                        blob_id: "original".into(),
                        mime_type: "image/png".into(),
                        path: "test.png".into(),
                    },
                )),
                provider_parts: vec![
                    text.clone(),
                    ContentPart::Image {
                        mime_type: "image/png".into(),
                        data: vec![1, 2, 3],
                    },
                ],
            }),
        }];
        strip_images(&mut projected);
        strip_images(&mut projected);
        let ProjectedContent::ToolResult(result) = &projected[0].content else {
            unreachable!()
        };
        assert_eq!(result.provider_parts, vec![text]);
        assert!(result.image.is_none());
        assert_eq!(result.call_id, "call");
    }

    #[test]
    fn strip_images_only_changes_provider_projection() {
        let mut projected = vec![ProjectedMessage {
            message_id: "user-1".into(),
            role: Role::User,
            content: ProjectedContent::Parts(vec![
                ContentPart::Text {
                    text: "look".into(),
                },
                ContentPart::Image {
                    mime_type: "image/png".into(),
                    data: vec![1, 2],
                },
            ]),
        }];

        strip_images(&mut projected);

        assert_eq!(
            projected[0].content,
            ProjectedContent::Parts(vec![ContentPart::Text {
                text: "look".into()
            },])
        );
    }
}
