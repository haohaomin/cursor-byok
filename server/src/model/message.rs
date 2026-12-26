//! Defines canonical append-only Conversation Messages.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{ToolImageReference, ToolRoundId};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    System,
    User,
    Assistant,
    Tool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Prompt,
    User,
    Runtime,
    Assistant,
    Tool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ToolCallContent {
    pub index: usize,
    pub call_id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ToolResultContent {
    pub call_id: String,
    pub name: String,
    pub content: String,
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<ToolResultMedia>,
    #[serde(skip)]
    pub provider_parts: Vec<ContentPart>,
}

/// A local file result follows its text. Client-supplied inline media may
/// instead alternate with arbitrary text spans in the same result.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum ToolResultMedia {
    File(ToolImageReference),
    Inline(Vec<ToolResultPart>),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolResultPart {
    /// A UTF-8 byte range in ToolResultContent.content.
    Text {
        range: std::ops::Range<usize>,
    },
    Image {
        blob_id: String,
        mime_type: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ProviderReplayState {
    pub provider_kind: String,
    pub value: Value,
}

impl ProviderReplayState {
    pub(crate) fn openai_chat(reasoning: &str) -> Self {
        Self {
            provider_kind: "openai_chat".into(),
            value: json!({"reasoning_content": reasoning}),
        }
    }

    pub(crate) fn chat_reasoning(&self) -> Option<&str> {
        if self.provider_kind != "openai_chat" {
            return None;
        }
        self.value.get("reasoning_content")?.as_str()
    }

    pub(crate) fn has_chat_details(&self) -> bool {
        self.provider_kind == "openai_chat" && self.value.get("reasoning_details").is_some()
    }

    pub(crate) fn chat_details(
        route: &str,
        details: Vec<Value>,
        reasoning: Option<String>,
    ) -> Self {
        let mut value = json!({"route":route});
        value["reasoning_details"] = Value::Array(details);
        if let Some(text) = reasoning {
            value["reasoning_content"] = Value::String(text);
        }
        Self {
            provider_kind: "openai_chat".into(),
            value,
        }
    }

    fn merge_chat(states: &[Self]) -> Option<Self> {
        let reasoning = states
            .iter()
            .map(Self::chat_reasoning)
            .collect::<Option<Vec<_>>>()
            .map(|parts| parts.concat());
        if !states.iter().any(Self::has_chat_details) {
            return reasoning.as_deref().map(Self::openai_chat);
        }
        // Different routes and mixed representations must remain separate.
        let route = states.first()?.value.get("route")?.as_str()?;
        let mut details = Vec::new();
        for state in states {
            if state.value.get("route")?.as_str()? != route {
                return None;
            }
            details.extend_from_slice(state.value.get("reasoning_details")?.as_array()?);
        }
        Some(Self::chat_details(route, details, reasoning))
    }
}

/// Combines replay states emitted by one model cycle without discarding a
/// later state. Providers normally emit one state, but a streamed assistant
/// turn can contain several signed reasoning blocks.
pub fn merge_replay_states(
    states: impl IntoIterator<Item = ProviderReplayState>,
) -> Option<ProviderReplayState> {
    let states = states.into_iter().collect::<Vec<_>>();
    if states.is_empty() {
        return None;
    }
    if states.len() == 1 {
        return states.into_iter().next();
    }

    let provider_kind = states[0].provider_kind.as_str();
    if states
        .iter()
        .all(|state| state.provider_kind == provider_kind)
    {
        match provider_kind {
            "anthropic" | "openai_responses" => {
                let field = if provider_kind == "anthropic" {
                    "blocks"
                } else {
                    "items"
                };
                let mut combined = Vec::new();
                for state in &states {
                    let Some(items) = state.value.get(field).and_then(Value::as_array) else {
                        combined.clear();
                        break;
                    };
                    combined.extend(items.iter().cloned());
                }
                if !combined.is_empty() {
                    return Some(ProviderReplayState {
                        provider_kind: provider_kind.into(),
                        value: json!({field: combined}),
                    });
                }
            }
            "openai_chat" => {
                if let Some(merged) = ProviderReplayState::merge_chat(&states) {
                    return Some(merged);
                }
            }
            "cursor_opaque" if states.iter().all(|state| state.value.is_string()) => {
                return Some(ProviderReplayState {
                    provider_kind: provider_kind.into(),
                    value: json!({
                        "signatures": states
                            .iter()
                            .map(|state| state.value.clone())
                            .collect::<Vec<_>>()
                    }),
                });
            }
            _ => {}
        }
    }

    Some(ProviderReplayState {
        provider_kind: "cursor_byok_sequence".into(),
        value: Value::Array(
            states
                .into_iter()
                .map(|state| json!({"provider_kind": state.provider_kind, "value": state.value}))
                .collect(),
        ),
    })
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentPart {
    Text {
        text: String,
    },
    Image {
        mime_type: String,
        #[serde(with = "base64_bytes")]
        data: Vec<u8>,
    },
}

/// Structured policy for a request context. Only its visible parts are
/// projected to the provider and to the client's checkpoint messages.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SubagentRole {
    pub name: String,
    pub description: String,
    pub prompt: String,
    pub readonly: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub force_default_model: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MessageContent {
    Parts {
        parts: Vec<ContentPart>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        subagent_roles: Vec<SubagentRole>,
    },
    Assistant {
        text: String,
        thinking: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_round_id: Option<ToolRoundId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replay_state: Option<ProviderReplayState>,
        tool_calls: Vec<ToolCallContent>,
    },
    ToolResult(ToolResultContent),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CanonicalMessage {
    pub message_id: String,
    pub role: Role,
    pub origin: Origin,
    pub content: MessageContent,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_event_id: Option<String>,
}

const SUMMARY_OPEN: &str = "<conversation_summary>\n";
const SUMMARY_CLOSE: &str = "\n</conversation_summary>";

impl CanonicalMessage {
    pub(crate) fn summary(key: &str, text: &str) -> Self {
        let event_id = format!("summary:{key}");
        let mut message = Self::text(
            format!("runtime:{event_id}"),
            Role::User,
            Origin::Runtime,
            format!("{SUMMARY_OPEN}{text}{SUMMARY_CLOSE}"),
        );
        message.runtime_event_id = Some(event_id);
        message
    }

    pub(crate) fn summary_text(&self) -> Option<&str> {
        if !self.is_summary() {
            return None;
        }
        let MessageContent::Parts { parts, .. } = &self.content else {
            return None;
        };
        let [ContentPart::Text { text }] = parts.as_slice() else {
            return None;
        };
        text.strip_prefix(SUMMARY_OPEN)?.strip_suffix(SUMMARY_CLOSE)
    }

    pub(crate) fn is_summary(&self) -> bool {
        self.role == Role::User
            && self.origin == Origin::Runtime
            && self
                .runtime_event_id
                .as_deref()
                .is_some_and(|id| id.starts_with("summary:"))
    }

    pub fn text(
        message_id: impl Into<String>,
        role: Role,
        origin: Origin,
        text: impl Into<String>,
    ) -> Self {
        Self {
            message_id: message_id.into(),
            role,
            origin,
            content: MessageContent::Parts {
                subagent_roles: Vec::new(),
                parts: vec![ContentPart::Text { text: text.into() }],
            },
            runtime_event_id: None,
        }
    }

    pub fn parts(
        message_id: impl Into<String>,
        role: Role,
        origin: Origin,
        parts: Vec<ContentPart>,
    ) -> Self {
        Self {
            message_id: message_id.into(),
            role,
            origin,
            content: MessageContent::Parts {
                parts,
                subagent_roles: Vec::new(),
            },
            runtime_event_id: None,
        }
    }
}

mod base64_bytes {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S>(data: &[u8], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&STANDARD.encode(data))
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<Vec<u8>, D::Error>
    where
        D: Deserializer<'de>,
    {
        let encoded = String::deserialize(deserializer)?;
        STANDARD.decode(encoded).map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeEvent {
    pub event_id: String,
    pub text: String,
}

impl RuntimeEvent {
    pub fn into_message(self) -> CanonicalMessage {
        CanonicalMessage {
            message_id: format!("runtime:{}", self.event_id),
            role: Role::User,
            origin: Origin::Runtime,
            content: MessageContent::Parts {
                subagent_roles: Vec::new(),
                parts: vec![ContentPart::Text { text: self.text }],
            },
            runtime_event_id: Some(self.event_id),
        }
    }
}

pub(crate) fn is_context(message: &CanonicalMessage) -> bool {
    message.message_id.starts_with("request-context:")
        && message.origin == Origin::Prompt
        && message.role == Role::User
}

pub(crate) const TRAILING_HISTORY: &str = "cursor-history:trailing:";

pub(crate) fn history_call_ids(history: &[CanonicalMessage]) -> impl Iterator<Item = &str> {
    history
        .iter()
        .flat_map(|message| match &message.content {
            MessageContent::Assistant { tool_calls, .. } => tool_calls.as_slice(),
            _ => &[],
        })
        .map(|call| call.call_id.as_str())
}

pub(crate) fn history_with_inputs(
    mut history: Vec<CanonicalMessage>,
    messages: &[CanonicalMessage],
) -> crate::Result<Vec<CanonicalMessage>> {
    let mut skipped_calls = std::collections::HashSet::new();
    let mut trailing_owner = None;
    let mut prior_len = 0;
    for message in messages {
        if let Some(existing) = history.iter().find(|previous| {
            previous.message_id == message.message_id
                || message.runtime_event_id.is_some()
                    && previous.runtime_event_id == message.runtime_event_id
        }) {
            if existing != message {
                return Err(crate::Error::Store(format!(
                    "message id or runtime event reused with different content: {}",
                    message.message_id
                )));
            }
            continue;
        }
        // Check each queued input against the history before that input.
        // Within one import, different rounds can legitimately reuse a call ID.
        if let Some((owner, _)) = message
            .message_id
            .strip_prefix(TRAILING_HISTORY)
            .and_then(|tail| tail.split_once(':'))
        {
            if trailing_owner != Some(owner) {
                trailing_owner = Some(owner);
                prior_len = history.len();
                skipped_calls.clear();
            }
            match &message.content {
                MessageContent::Assistant { tool_calls, .. } if !tool_calls.is_empty() => {
                    let known = tool_calls
                        .iter()
                        .filter(|call| {
                            history_call_ids(&history[..prior_len]).any(|id| id == call.call_id)
                        })
                        .count();
                    if known != 0 {
                        if known != tool_calls.len() {
                            return Err(crate::Error::Protocol(
                                "partially repeated conversation history tool calls".into(),
                            ));
                        }
                        skipped_calls.extend(tool_calls.iter().map(|call| call.call_id.as_str()));
                        continue;
                    }
                }
                MessageContent::ToolResult(result)
                    if skipped_calls.remove(result.call_id.as_str()) =>
                {
                    continue
                }
                _ => {}
            }
        }
        if is_context(message) {
            let owner = message
                .message_id
                .strip_prefix("request-context:")
                .expect("context prefix");
            // If this context was originally identical and omitted, a delayed
            // replay of its user event must not resurrect it after a newer one.
            if history
                .iter()
                .any(|previous| previous.runtime_event_id.as_deref() == Some(owner))
                || history
                    .iter()
                    .rev()
                    .find(|previous| is_context(previous))
                    .is_some_and(|previous| previous.content == message.content)
            {
                continue;
            }
        }
        history.push(message.clone());
    }
    Ok(history)
}
