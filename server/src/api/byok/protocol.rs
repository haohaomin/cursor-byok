use std::collections::HashMap;

use base64::Engine;
use serde_json::Value;

use crate::{
    model::{
        ContentPart, ModelLatency, ModelRequest, ModelSpec, ProjectedContent, ProjectedMessage,
        PromptSpec, ProviderReplayState, ProviderType, Role, ToolCallContent, ToolDefinition,
        ToolResultContent,
    },
    Error, Result,
};

#[derive(Clone, Copy, Debug)]
pub(super) enum Protocol {
    Chat,
    Responses,
    Messages,
}

impl Protocol {
    pub(super) fn effort(self, body: &Value) -> Option<&str> {
        match self {
            Self::Chat => body.get("reasoning_effort"),
            Self::Responses => body.pointer("/reasoning/effort"),
            Self::Messages => body.pointer("/output_config/effort"),
        }
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|effort| !effort.is_empty())
    }

    pub(super) fn fast(self, body: &Value) -> bool {
        match self {
            Self::Chat | Self::Responses => matches!(
                body.get("service_tier").and_then(Value::as_str),
                Some("fast" | "priority")
            ),
            Self::Messages => body.get("speed").and_then(Value::as_str) == Some("fast"),
        }
    }

    pub(super) fn provider_type(self) -> ProviderType {
        match self {
            Self::Chat => ProviderType::OpenAiChat,
            Self::Responses => ProviderType::OpenAiResponses,
            Self::Messages => ProviderType::Anthropic,
        }
    }
}

pub(super) struct ParsedRequest {
    pub public_model_id: String,
    pub request: ModelRequest,
    pub stream: bool,
}

pub(super) fn parse(protocol: Protocol, body: &Value) -> Result<ParsedRequest> {
    let public_model_id = required_string(body, "model")?.to_owned();
    let stream = body.get("stream").and_then(Value::as_bool).unwrap_or(false);
    let mut prompt = PromptSpec {
        instructions: String::new(),
        tools: Vec::new(),
    };
    let mut history = Vec::new();
    let mut model = ModelSpec::new(&public_model_id);
    if let Some(effort) = protocol.effort(body) {
        model.reasoning.enabled = effort != "none";
        model.reasoning.effort = Some(effort.into());
    }
    if protocol.fast(body) {
        model.latency = ModelLatency::Fast;
    }
    match protocol {
        Protocol::Chat => {
            parse_chat_messages(body.get("messages"), &mut prompt, &mut history)?;
            parse_tools(body.get("tools"), protocol, &mut prompt)?;
            model.max_output_tokens = body
                .get("max_completion_tokens")
                .filter(|value| !value.is_null())
                .or_else(|| body.get("max_tokens"))
                .and_then(Value::as_u64);
        }
        Protocol::Responses => {
            prompt.instructions = body
                .get("instructions")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            match body.get("input") {
                Some(Value::String(text)) => history.push(text_message(0, Role::User, text)),
                Some(input) => parse_responses_input(input, &mut history)?,
                None => return Err(Error::Protocol("input is required".into())),
            }
            parse_tools(body.get("tools"), protocol, &mut prompt)?;
            model.max_output_tokens = body.get("max_output_tokens").and_then(Value::as_u64);
        }
        Protocol::Messages => {
            prompt.instructions = text_content(body.get("system")).unwrap_or_default();
            parse_anthropic_messages(body.get("messages"), &mut history)?;
            parse_tools(body.get("tools"), protocol, &mut prompt)?;
            model.max_output_tokens = body.get("max_tokens").and_then(Value::as_u64);
        }
    }
    if history.is_empty() {
        return Err(Error::Protocol(
            "at least one input message is required".into(),
        ));
    }
    pair_tool_results(&mut history)?;
    Ok(ParsedRequest {
        public_model_id,
        request: ModelRequest {
            prompt,
            model,
            history,
        },
        stream,
    })
}

fn required_string<'a>(value: &'a Value, field: &str) -> Result<&'a str> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| Error::Protocol(format!("{field} is required")))
}

fn text_message(index: usize, role: Role, text: &str) -> ProjectedMessage {
    ProjectedMessage {
        message_id: format!("external:{index}"),
        role,
        content: ProjectedContent::Parts(vec![ContentPart::Text { text: text.into() }]),
    }
}

fn text_content(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => Some(text.clone()),
        Value::Array(parts) => Some(
            parts
                .iter()
                .filter_map(|part| {
                    part.as_str()
                        .or_else(|| part.get("text").and_then(Value::as_str))
                })
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        _ => None,
    }
}

fn parse_parts(value: Option<&Value>) -> Result<Vec<ContentPart>> {
    let value = value.ok_or_else(|| Error::Protocol("message content is required".into()))?;
    if let Some(text) = value.as_str() {
        return Ok(vec![ContentPart::Text { text: text.into() }]);
    }
    let array = value
        .as_array()
        .ok_or_else(|| Error::Protocol("message content must be text or an array".into()))?;
    array
        .iter()
        .map(|part| {
            let kind = part.get("type").and_then(Value::as_str).unwrap_or("text");
            match kind {
                "text" | "input_text" | "output_text" => Ok(ContentPart::Text {
                    text: required_string(part, "text")?.into(),
                }),
                "image_url" | "input_image" | "image" => {
                    let url = part
                        .pointer("/image_url/url")
                        .or_else(|| part.get("image_url"))
                        .or_else(|| part.pointer("/source/data"))
                        .and_then(Value::as_str)
                        .ok_or_else(|| Error::Protocol("image data URL is required".into()))?;
                    let data_url = if url.starts_with("data:") {
                        url.to_owned()
                    } else if let Some(mime) =
                        part.pointer("/source/media_type").and_then(Value::as_str)
                    {
                        format!("data:{mime};base64,{url}")
                    } else {
                        return Err(Error::Protocol(
                            "only base64 image data URLs are supported".into(),
                        ));
                    };
                    let (prefix, encoded) = data_url
                        .split_once(',')
                        .ok_or_else(|| Error::Protocol("invalid image data URL".into()))?;
                    let mime_type = prefix
                        .strip_prefix("data:")
                        .and_then(|prefix| prefix.strip_suffix(";base64"))
                        .ok_or_else(|| Error::Protocol("invalid image data URL".into()))?;
                    let data = base64::engine::general_purpose::STANDARD
                        .decode(encoded)
                        .map_err(|_| Error::Protocol("invalid base64 image".into()))?;
                    Ok(ContentPart::Image {
                        mime_type: mime_type.into(),
                        data,
                    })
                }
                _ => Err(Error::Protocol(format!("unsupported content type: {kind}"))),
            }
        })
        .collect()
}

// Keep plain-text results on their existing string path. When an inline image
// is present, all parts must travel together so their order is preserved.
fn tool_result_provider_parts(content: Option<&Value>) -> Result<Vec<ContentPart>> {
    if content.and_then(Value::as_array).is_some_and(|parts| {
        parts.iter().any(|part| {
            matches!(
                part.get("type").and_then(Value::as_str),
                Some("image" | "input_image")
            )
        })
    }) {
        parse_parts(content)
    } else {
        Ok(Vec::new())
    }
}

fn parse_chat_messages(
    value: Option<&Value>,
    prompt: &mut PromptSpec,
    history: &mut Vec<ProjectedMessage>,
) -> Result<()> {
    let messages = value
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Protocol("messages must be an array".into()))?;
    for (index, message) in messages.iter().enumerate() {
        let role = required_string(message, "role")?;
        match role {
            "system" | "developer" => {
                if !history.is_empty() {
                    return Err(Error::Protocol(
                        "system messages must precede conversation messages".into(),
                    ));
                }
                let text = text_content(message.get("content"))
                    .ok_or_else(|| Error::Protocol("system content must be text".into()))?;
                if !prompt.instructions.is_empty() {
                    prompt.instructions.push('\n');
                }
                prompt.instructions.push_str(&text);
            }
            "user" => history.push(ProjectedMessage {
                message_id: format!("external:{index}"),
                role: Role::User,
                content: ProjectedContent::Parts(parse_parts(message.get("content"))?),
            }),
            "assistant" => {
                let text = text_content(message.get("content")).unwrap_or_default();
                let calls = message
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .map(|calls| {
                        calls
                            .iter()
                            .enumerate()
                            .map(|(index, call)| {
                                let function = call.get("function").ok_or_else(|| {
                                    Error::Protocol("tool function is required".into())
                                })?;
                                let arguments = required_string(function, "arguments")?;
                                Ok(ToolCallContent {
                                    index,
                                    call_id: required_string(call, "id")?.into(),
                                    name: required_string(function, "name")?.into(),
                                    arguments: serde_json::from_str(arguments)?,
                                })
                            })
                            .collect::<Result<Vec<_>>>()
                    })
                    .transpose()?
                    .unwrap_or_default();
                history.push(ProjectedMessage {
                    message_id: format!("external:{index}"),
                    role: Role::Assistant,
                    content: ProjectedContent::Assistant {
                        text,
                        thinking: String::new(),
                        replay_state: message
                            .get("reasoning_content")
                            .and_then(Value::as_str)
                            .or_else(|| message.get("reasoning").and_then(Value::as_str))
                            .map(ProviderReplayState::openai_chat),
                        calls,
                    },
                });
            }
            "tool" => history.push(ProjectedMessage {
                message_id: format!("external:{index}"),
                role: Role::Tool,
                content: ProjectedContent::ToolResult(ToolResultContent {
                    call_id: required_string(message, "tool_call_id")?.into(),
                    name: String::new(),
                    content: text_content(message.get("content")).unwrap_or_default(),
                    is_error: false,
                    image: None,
                    provider_parts: Vec::new(),
                }),
            }),
            _ => return Err(Error::Protocol(format!("unsupported role: {role}"))),
        }
    }
    Ok(())
}

fn parse_responses_input(value: &Value, history: &mut Vec<ProjectedMessage>) -> Result<()> {
    let items = value
        .as_array()
        .ok_or_else(|| Error::Protocol("input must be text or an array".into()))?;
    for (index, item) in items.iter().enumerate() {
        match item.get("type").and_then(Value::as_str) {
            Some("function_call_output") => history.push(ProjectedMessage {
                message_id: format!("external:{index}"),
                role: Role::Tool,
                content: ProjectedContent::ToolResult(ToolResultContent {
                    call_id: required_string(item, "call_id")?.into(),
                    name: String::new(),
                    content: text_content(item.get("output")).unwrap_or_default(),
                    is_error: false,
                    image: None,
                    provider_parts: tool_result_provider_parts(item.get("output"))?,
                }),
            }),
            Some("function_call") => {
                let mut call = ToolCallContent {
                    index: 0,
                    call_id: required_string(item, "call_id")?.into(),
                    name: required_string(item, "name")?.into(),
                    arguments: serde_json::from_str(required_string(item, "arguments")?)?,
                };
                // A single response can interleave calls and assistant text.
                if let Some(ProjectedMessage {
                    content: ProjectedContent::Assistant { calls, .. },
                    ..
                }) = history.last_mut()
                {
                    call.index = calls.len();
                    calls.push(call);
                } else {
                    history.push(ProjectedMessage {
                        message_id: format!("external:{index}"),
                        role: Role::Assistant,
                        content: ProjectedContent::Assistant {
                            text: String::new(),
                            thinking: String::new(),
                            replay_state: None,
                            calls: vec![call],
                        },
                    });
                }
            }
            _ => {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("user");
                let role = match role {
                    "user" => Role::User,
                    "assistant" => Role::Assistant,
                    _ => return Err(Error::Protocol(format!("unsupported role: {role}"))),
                };
                let parts = parse_parts(item.get("content"))?;
                if let (
                    Role::Assistant,
                    Some(ProjectedMessage {
                        content: ProjectedContent::Assistant { text, .. },
                        ..
                    }),
                ) = (&role, history.last_mut())
                {
                    for part in parts {
                        let ContentPart::Text { text: part } = part else {
                            return Err(Error::Protocol(
                                "expected assistant text between tool calls".into(),
                            ));
                        };
                        text.push_str(&part);
                    }
                    continue;
                }
                history.push(ProjectedMessage {
                    message_id: format!("external:{index}"),
                    role,
                    content: ProjectedContent::Parts(parts),
                });
            }
        }
    }
    Ok(())
}

fn parse_anthropic_messages(
    value: Option<&Value>,
    history: &mut Vec<ProjectedMessage>,
) -> Result<()> {
    let messages = value
        .and_then(Value::as_array)
        .ok_or_else(|| Error::Protocol("messages must be an array".into()))?;
    for (index, message) in messages.iter().enumerate() {
        let role = required_string(message, "role")?;
        let content = message
            .get("content")
            .ok_or_else(|| Error::Protocol("content is required".into()))?;
        if let Some(blocks) = content.as_array() {
            let mut text_parts = Vec::new();
            let mut calls = Vec::new();
            for (block_index, block) in blocks.iter().enumerate() {
                match block.get("type").and_then(Value::as_str) {
                    // Native Messages requests bypass conversion. Other protocols
                    // cannot replay Anthropic signatures or opaque redactions.
                    Some("thinking" | "redacted_thinking") if role == "assistant" => continue,
                    Some("tool_use") if role != "assistant" => {
                        return Err(Error::Protocol(
                            "tool_use must be in an assistant message".into(),
                        ));
                    }
                    Some("tool_use") => calls.push(ToolCallContent {
                        index: calls.len(),
                        call_id: required_string(block, "id")?.into(),
                        name: required_string(block, "name")?.into(),
                        arguments: block
                            .get("input")
                            .cloned()
                            .unwrap_or(Value::Object(Default::default())),
                    }),
                    Some("tool_result") => {
                        if role != "user" {
                            return Err(Error::Protocol(
                                "tool_result must be in a user message".into(),
                            ));
                        }
                        if !text_parts.is_empty() {
                            history.push(ProjectedMessage {
                                message_id: format!("external:{index}:{block_index}:text"),
                                role: Role::User,
                                content: ProjectedContent::Parts(std::mem::take(&mut text_parts)),
                            });
                        }
                        let call_id = required_string(block, "tool_use_id")?;
                        history.push(ProjectedMessage {
                            message_id: format!("external:{index}:{block_index}:tool"),
                            role: Role::Tool,
                            content: ProjectedContent::ToolResult(ToolResultContent {
                                call_id: call_id.into(),
                                name: String::new(),
                                content: text_content(block.get("content")).unwrap_or_default(),
                                is_error: block
                                    .get("is_error")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false),
                                image: None,
                                provider_parts: tool_result_provider_parts(block.get("content"))?,
                            }),
                        });
                    }
                    _ => text_parts.extend(parse_parts(Some(&Value::Array(vec![block.clone()])))?),
                }
            }
            if role == "assistant" {
                if text_parts.is_empty() && calls.is_empty() {
                    continue;
                }
                let text = text_parts
                    .iter()
                    .filter_map(|part| {
                        if let ContentPart::Text { text } = part {
                            Some(text.as_str())
                        } else {
                            None
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("");
                history.push(ProjectedMessage {
                    message_id: format!("external:{index}"),
                    role: Role::Assistant,
                    content: ProjectedContent::Assistant {
                        text,
                        thinking: String::new(),
                        replay_state: None,
                        calls,
                    },
                });
            } else if !text_parts.is_empty() {
                history.push(ProjectedMessage {
                    message_id: format!("external:{index}"),
                    role: Role::User,
                    content: ProjectedContent::Parts(text_parts),
                });
            }
        } else {
            let role = match role {
                "user" => Role::User,
                "assistant" => Role::Assistant,
                _ => return Err(Error::Protocol(format!("unsupported role: {role}"))),
            };
            history.push(ProjectedMessage {
                message_id: format!("external:{index}"),
                role,
                content: ProjectedContent::Parts(parse_parts(Some(content))?),
            });
        }
    }
    Ok(())
}

fn parse_tools(value: Option<&Value>, protocol: Protocol, prompt: &mut PromptSpec) -> Result<()> {
    let Some(value) = value else {
        return Ok(());
    };
    let tools = value
        .as_array()
        .ok_or_else(|| Error::Protocol("tools must be an array".into()))?;
    for tool in tools {
        let function = if matches!(protocol, Protocol::Chat) {
            tool.get("function").unwrap_or(tool)
        } else {
            tool
        };
        prompt.tools.push(ToolDefinition {
            name: required_string(function, "name")?.into(),
            description: function
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            parameters: crate::model::normalize_tool_parameters(
                function
                    .get("parameters")
                    .or_else(|| function.get("input_schema"))
                    // Responses allows null for a function with no declared
                    // parameters. Converted tools need an object schema.
                    .filter(|value| !matches!(protocol, Protocol::Responses) || !value.is_null())
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({})),
            ),
        });
    }
    Ok(())
}

// Converted requests carry complete history. Only the current assistant
// turn owns its results, which may arrive in any order before the next turn.
fn pair_tool_results(history: &mut [ProjectedMessage]) -> Result<()> {
    let mut pending = HashMap::new();
    let incomplete = || Error::Protocol("missing tool results in input history".into());
    for message in history {
        match &mut message.content {
            ProjectedContent::ToolResult(result) => {
                let Some(name) = pending.remove(result.call_id.as_str()) else {
                    return Err(Error::Protocol(
                        "unmatched tool result in input history".into(),
                    ));
                };
                result.name = name;
            }
            _ if !pending.is_empty() => return Err(incomplete()),
            ProjectedContent::Assistant { calls, .. } => {
                for call in calls {
                    if call.call_id.trim().is_empty() || call.name.trim().is_empty() {
                        return Err(Error::Protocol(
                            "tool call ID and name must be nonblank".into(),
                        ));
                    }
                    if pending
                        .insert(call.call_id.as_str(), call.name.clone())
                        .is_some()
                    {
                        return Err(Error::Protocol(
                            "duplicate tool call ID in input history".into(),
                        ));
                    }
                }
            }
            ProjectedContent::Parts(_) => {}
        }
    }
    if !pending.is_empty() {
        return Err(incomplete());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn converted_messages_require_assistant_calls_and_matching_results() {
        let call = json!({"type":"tool_use","id":"a","name":"Shell","input":{}});
        let result = json!({"type":"tool_result","tool_use_id":"b","content":"done"});
        for messages in [
            json!([{"role":"user","content":[call]}]),
            json!([{"role":"assistant","content":[call]},{"role":"user","content":[result]}]),
        ] {
            let body = json!({"model":"test","messages":messages});
            assert!(matches!(
                parse(Protocol::Messages, &body),
                Err(Error::Protocol(_))
            ));
        }
        let body = json!({"model":"test","messages":[
            {"role":"assistant","tool_calls":[{"id":"a","function":{"name":" ","arguments":"{}"}}]},
            {"role":"tool","tool_call_id":"a","name":"Read","content":"done"}
        ]});
        assert!(matches!(
            parse(Protocol::Chat, &body),
            Err(Error::Protocol(_))
        ));
    }

    #[test]
    fn converted_responses_accept_null_function_parameters() {
        let body = json!({
            "model":"test", "input":"hi",
            "tools":[
                {"type":"function","name":"status","parameters":null,"strict":null},
                {"type":"function","name":"lookup","parameters":{
                    "type":"object","properties":{"q":{"type":["string","null"],"default":null}}
                }}
            ]
        });
        let tools = parse(Protocol::Responses, &body)
            .unwrap()
            .request
            .prompt
            .tools;
        assert_eq!(
            tools[0].parameters,
            json!({"type":"object","properties":{}})
        );
        assert_eq!(tools[1].parameters, body["tools"][1]["parameters"]);
    }

    #[test]
    fn converted_tools_normalize_schema_constraints_without_rewriting_user_values() {
        let schema = json!({
            "type":"object", "required":null,
            "properties":{"required":{"type":"string","default":null}},
            "anyOf":[{"type":"object","required":null,"minProperties":1.0},
                     {"type":"object","required":["q"]}],
            "examples":[{"required":null}], "default":{"required":null}
        });
        let mut expected = schema.clone();
        expected["required"] = json!([]);
        expected["anyOf"][0]["required"] = json!([]);
        expected["anyOf"][0]["minProperties"] = json!(1);
        for protocol in [Protocol::Chat, Protocol::Responses, Protocol::Messages] {
            let tools: Vec<_> = [schema.clone(), json!({"type":"object"}), json!({})]
                .into_iter()
                .enumerate()
                .map(|(i, value)| {
                    let name = format!("lookup_{i}");
                    match protocol {
                        Protocol::Chat => {
                            json!({"type":"function","function":{"name":name,"parameters":value}})
                        }
                        Protocol::Responses => {
                            json!({"type":"function","name":name,"parameters":value})
                        }
                        Protocol::Messages => json!({"name":name,"input_schema":value}),
                    }
                })
                .collect();
            let body = json!({"model":"test", "input":"hi",
                "messages":[{"role":"user","content":"hi"}], "tools":tools});
            let converted = parse(protocol, &body).unwrap().request.prompt.tools;
            assert_eq!(converted[0].parameters, expected, "{protocol:?}");
            for tool in &converted[1..] {
                assert_eq!(tool.parameters, json!({"type":"object","properties":{}}));
            }
        }
    }
}
