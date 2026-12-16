//! Reconstructs an approximate provider request/response view from Cursor's
//! local conversation history when BYOK detailed logging is unavailable.

use std::{
    collections::{hash_map::Entry, HashMap, VecDeque},
    path::Path,
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use prost::Message;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{Connection, SqliteConnection};

use crate::cursor::protocol::proto::agent::v1 as pb;

#[derive(Clone, Debug, Serialize)]
pub(crate) struct CursorHistoryLookup {
    pub status: CursorHistoryStatus,
    pub reason: Option<CursorHistoryReason>,
    pub match_kind: Option<CursorHistoryMatchKind>,
    pub request: Option<CursorHistoryRequest>,
    pub response: Option<CursorHistoryResponse>,
}

impl CursorHistoryLookup {
    pub(crate) fn byok_available() -> Self {
        Self {
            status: CursorHistoryStatus::ByokAvailable,
            reason: None,
            match_kind: None,
            request: None,
            response: None,
        }
    }

    fn not_found(reason: CursorHistoryReason) -> Self {
        Self {
            status: CursorHistoryStatus::NotFound,
            reason: Some(reason),
            match_kind: None,
            request: None,
            response: None,
        }
    }

    pub(crate) fn unavailable(reason: CursorHistoryReason) -> Self {
        Self {
            status: CursorHistoryStatus::Unavailable,
            reason: Some(reason),
            match_kind: None,
            request: None,
            response: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CursorHistoryStatus {
    Matched,
    ByokAvailable,
    NotFound,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CursorHistoryReason {
    DatabaseMissing,
    DatabaseUnavailable,
    QueryTimeout,
    RequestIdMissing,
    ConversationNotFound,
    RequestIdNotFound,
    CallMappingAmbiguous,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CursorHistoryMatchKind {
    RequestId,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CursorHistorySource {
    ConversationState,
    UserBubble,
    AssistantBubbles,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct CursorHistoryRequest {
    pub request_id: String,
    pub model_name: Option<String>,
    pub reconstructed_from: CursorHistorySource,
    pub messages: Vec<CursorHistoryMessage>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct CursorHistoryMessage {
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub content: Value,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct CursorHistoryResponse {
    pub provider_call_index: i64,
    pub reconstructed_from: CursorHistorySource,
    pub truncated: bool,
    pub parts: Vec<CursorHistoryPart>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum CursorHistoryPart {
    Thinking {
        text: String,
    },
    Text {
        text: String,
    },
    ToolCall {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        arguments: Value,
    },
}

#[derive(Clone, Debug)]
pub(crate) struct CursorHistoryTarget {
    pub conversation_id: String,
    pub cursor_request_id: Option<String>,
    pub provider_call_index: i64,
    pub call_created_at_ms: i64,
    pub sibling_call_starts_ms: Vec<i64>,
}

#[derive(Default)]
pub(crate) struct CursorHistoryCache {
    entries: HashMap<String, CachedCursorHistory>,
    order: VecDeque<String>,
}

struct CachedCursorHistory {
    started_at: Instant,
    stored_at: Instant,
    value: CursorHistoryLookup,
}

impl CursorHistoryCache {
    const TTL: Duration = Duration::from_secs(30);
    const CAPACITY: usize = 64;

    pub(crate) fn get(&mut self, call_id: &str) -> Option<CursorHistoryLookup> {
        let entry = self.entries.get(call_id)?;
        if entry.stored_at.elapsed() <= Self::TTL {
            return Some(entry.value.clone());
        }
        self.entries.remove(call_id);
        self.order.retain(|key| key != call_id);
        None
    }

    pub(crate) fn insert(
        &mut self,
        call_id: String,
        started_at: Instant,
        value: CursorHistoryLookup,
    ) {
        if !cacheable(&value) {
            return;
        }
        if let Entry::Occupied(mut entry) = self.entries.entry(call_id.clone()) {
            if entry.get().started_at <= started_at {
                entry.insert(CachedCursorHistory {
                    started_at,
                    stored_at: Instant::now(),
                    value,
                });
            }
            return;
        }
        while self.entries.len() >= Self::CAPACITY {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
        self.order.push_back(call_id.clone());
        self.entries.insert(
            call_id,
            CachedCursorHistory {
                started_at,
                stored_at: Instant::now(),
                value,
            },
        );
    }
}

fn cacheable(value: &CursorHistoryLookup) -> bool {
    value.status == CursorHistoryStatus::Matched
        && value.request.as_ref().is_some_and(|request| {
            request.reconstructed_from == CursorHistorySource::ConversationState
        })
        && value.response.as_ref().is_some_and(|response| {
            response.reconstructed_from == CursorHistorySource::ConversationState
                && !response.truncated
        })
}

const LOOKUP_TIMEOUT: Duration = Duration::from_millis(800);
const BUSY_TIMEOUT: Duration = Duration::from_millis(150);
const MAX_BUBBLES_PER_CALL: usize = 256;
const MAX_STATE_MESSAGES: usize = 512;

pub(crate) async fn lookup_cursor_history(
    path: &Path,
    target: CursorHistoryTarget,
) -> CursorHistoryLookup {
    if !path.is_file() {
        return CursorHistoryLookup::unavailable(CursorHistoryReason::DatabaseMissing);
    }
    match tokio::time::timeout(LOOKUP_TIMEOUT, lookup_in_db(path, target)).await {
        Ok(Ok(lookup)) => lookup,
        Ok(Err(error)) => {
            tracing::debug!(%error, "cursor local history query failed");
            CursorHistoryLookup::unavailable(CursorHistoryReason::DatabaseUnavailable)
        }
        Err(_) => CursorHistoryLookup::unavailable(CursorHistoryReason::QueryTimeout),
    }
}

async fn lookup_in_db(
    path: &Path,
    target: CursorHistoryTarget,
) -> std::result::Result<CursorHistoryLookup, sqlx::Error> {
    let Some(request_id) = target
        .cursor_request_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::RequestIdMissing,
        ));
    };
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false)
        .busy_timeout(BUSY_TIMEOUT);
    let mut connection = SqliteConnection::connect_with(&options).await?;

    let composer_key = format!("composerData:{}", target.conversation_id);
    let Some(composer_bytes) = get_kv(&mut connection, &composer_key).await? else {
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::ConversationNotFound,
        ));
    };
    let Ok(composer) = serde_json::from_slice::<Value>(&composer_bytes) else {
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::ConversationNotFound,
        ));
    };
    let Some(headers) = composer
        .get("fullConversationHeadersOnly")
        .and_then(Value::as_array)
    else {
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::RequestIdNotFound,
        ));
    };

    let mut matched_user: Option<(usize, Value)> = None;
    for (index, header) in headers.iter().enumerate().rev() {
        if header.get("type").and_then(Value::as_i64) != Some(1) {
            continue;
        }
        let Some(created_ms) = header_created_ms(header) else {
            continue;
        };
        if created_ms > target.call_created_at_ms {
            continue;
        }
        let Some(bubble_id) = header.get("bubbleId").and_then(Value::as_str) else {
            continue;
        };
        let bubble_key = format!("bubbleId:{}:{bubble_id}", target.conversation_id);
        let Some(bytes) = get_kv(&mut connection, &bubble_key).await? else {
            continue;
        };
        let Ok(bubble) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if bubble.get("requestId").and_then(Value::as_str) == Some(request_id) {
            matched_user = Some((index, bubble));
            break;
        }
    }
    let Some((user_index, user_bubble)) = matched_user else {
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::RequestIdNotFound,
        ));
    };

    let turn_end_ms = headers[user_index + 1..].iter().find_map(|header| {
        if header.get("type").and_then(Value::as_i64) != Some(1) {
            return None;
        }
        header_created_ms(header)
    });
    let same_ms_sibling = target
        .sibling_call_starts_ms
        .iter()
        .filter(|start| **start == target.call_created_at_ms)
        .count()
        > 1;
    let next_call_start = if same_ms_sibling {
        // Calls that start in the same millisecond cannot be separated by time.
        // Treat the bucket as empty rather than attaching another attempt's response.
        Some(target.call_created_at_ms)
    } else {
        target
            .sibling_call_starts_ms
            .iter()
            .copied()
            .filter(|start| *start > target.call_created_at_ms)
            .min()
    };
    let bucket_end_ms = match (next_call_start, turn_end_ms) {
        (Some(call), Some(turn)) => Some(call.min(turn)),
        (Some(call), None) => Some(call),
        (None, Some(turn)) => Some(turn),
        (None, None) => None,
    };

    let mut bucket_headers = Vec::new();
    for header in &headers[user_index + 1..] {
        if header.get("type").and_then(Value::as_i64) == Some(1) {
            break;
        }
        if header.get("type").and_then(Value::as_i64) != Some(2) {
            continue;
        }
        let Some(created_ms) = header_created_ms(header) else {
            continue;
        };
        if created_ms < target.call_created_at_ms {
            continue;
        }
        if bucket_end_ms.is_some_and(|end| created_ms >= end) {
            continue;
        }
        bucket_headers.push(header);
    }
    let truncated = bucket_headers.len() > MAX_BUBBLES_PER_CALL;
    bucket_headers.truncate(MAX_BUBBLES_PER_CALL);

    let mut bubbles = Vec::new();
    for header in bucket_headers {
        let Some(bubble_id) = header.get("bubbleId").and_then(Value::as_str) else {
            continue;
        };
        let bubble_key = format!("bubbleId:{}:{bubble_id}", target.conversation_id);
        let Some(bytes) = get_kv(&mut connection, &bubble_key).await? else {
            continue;
        };
        let Ok(bubble) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        bubbles.push(BubbleContent::from_value(header, &bubble));
    }

    let user_text = user_bubble
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let model_name = user_bubble
        .get("modelInfo")
        .and_then(|info| info.get("modelName"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let user_message = CursorHistoryMessage {
        role: "user".into(),
        id: user_bubble
            .get("bubbleId")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        content: Value::String(user_text),
    };

    let state = load_state_messages(&mut connection, &composer).await?;
    let state_match = state
        .as_ref()
        .map(|state| match_assistant_message(state, &bubbles));
    if matches!(state_match, Some(AssistantMatch::Ambiguous)) {
        // The exact request ID matched, but multiple or conflicting assistant
        // messages could belong to this call. Do not guess.
        return Ok(CursorHistoryLookup::not_found(
            CursorHistoryReason::CallMappingAmbiguous,
        ));
    }
    let state_index = match state_match {
        Some(AssistantMatch::Unique(index)) => Some(index),
        _ => None,
    };
    let (request, response) = match state.as_ref().zip(state_index) {
        Some((state, index)) => {
            let request = CursorHistoryRequest {
                request_id: request_id.to_owned(),
                model_name: model_name.clone(),
                reconstructed_from: CursorHistorySource::ConversationState,
                messages: state[..index]
                    .iter()
                    .map(|message| message.message.clone())
                    .collect(),
            };
            let parts = state[index].response_parts.clone();
            let response = if parts.is_empty() {
                None
            } else {
                Some(CursorHistoryResponse {
                    provider_call_index: target.provider_call_index,
                    reconstructed_from: CursorHistorySource::ConversationState,
                    truncated: false,
                    parts,
                })
            };
            (request, response)
        }
        _ => {
            // The conversation state blobs are unavailable, truncated before the
            // target message, or have no assistant clues yet (for example, a
            // failed or cancelled call). Reconstruct what is available from the
            // exact request-ID turn's bubbles.
            let request = CursorHistoryRequest {
                request_id: request_id.to_owned(),
                model_name,
                reconstructed_from: CursorHistorySource::UserBubble,
                messages: vec![user_message],
            };
            let parts = response_parts_from_bubbles(&bubbles);
            let response = if parts.is_empty() {
                None
            } else {
                Some(CursorHistoryResponse {
                    provider_call_index: target.provider_call_index,
                    reconstructed_from: CursorHistorySource::AssistantBubbles,
                    truncated,
                    parts,
                })
            };
            (request, response)
        }
    };

    Ok(CursorHistoryLookup {
        status: CursorHistoryStatus::Matched,
        reason: None,
        match_kind: Some(CursorHistoryMatchKind::RequestId),
        request: Some(request),
        response,
    })
}

async fn get_kv(
    connection: &mut SqliteConnection,
    key: &str,
) -> std::result::Result<Option<Vec<u8>>, sqlx::Error> {
    sqlx::query_scalar("SELECT CAST(value AS BLOB) FROM cursorDiskKV WHERE key = ?")
        .bind(key)
        .fetch_optional(&mut *connection)
        .await
}

fn header_created_ms(header: &Value) -> Option<i64> {
    match header.get("createdAt")? {
        Value::String(value) => chrono::DateTime::parse_from_rfc3339(value)
            .ok()
            .map(|value| value.timestamp_millis()),
        Value::Number(value) => value.as_i64(),
        _ => None,
    }
}

struct ParsedAgentMessage {
    message: CursorHistoryMessage,
    response_parts: Vec<CursorHistoryPart>,
    tool_call_ids: Vec<String>,
    matched_texts: Vec<String>,
}

async fn load_state_messages(
    connection: &mut SqliteConnection,
    composer: &Value,
) -> std::result::Result<Option<Vec<ParsedAgentMessage>>, sqlx::Error> {
    let Some(encoded) = composer.get("conversationState").and_then(Value::as_str) else {
        return Ok(None);
    };
    let encoded = encoded.trim();
    let encoded = encoded.strip_prefix('~').unwrap_or(encoded);
    if encoded.is_empty() {
        return Ok(None);
    }
    let Ok(raw) = STANDARD.decode(encoded) else {
        return Ok(None);
    };
    let hashes = parse_state_hashes(&raw);
    // A reply can look unique in a prefix and repeat in the omitted turn.
    // Only match complete states. Otherwise use the request-ID bubbles.
    if hashes.is_empty() || hashes.len() > MAX_STATE_MESSAGES {
        return Ok(None);
    }
    let mut messages = Vec::with_capacity(hashes.len());
    for hash in hashes {
        let key = format!("agentKv:blob:{hash}");
        let Some(bytes) = get_kv(connection, &key).await? else {
            return Ok(None);
        };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            return Ok(None);
        };
        let Some(message) = parse_agent_message(&value) else {
            return Ok(None);
        };
        messages.push(message);
    }
    Ok(Some(messages))
}

/// Cursor stores the message blob hash list as protobuf field 1.
fn parse_state_hashes(raw: &[u8]) -> Vec<String> {
    let Ok(state) = pb::ConversationStateStructure::decode(raw) else {
        return Vec::new();
    };
    state
        .root_prompt_messages_json
        .into_iter()
        .filter(|value| value.len() == 32)
        .map(hex::encode)
        .collect()
}

fn parse_agent_message(value: &Value) -> Option<ParsedAgentMessage> {
    let role = value.get("role")?.as_str()?.to_owned();
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let mut normalized_parts = Vec::new();
    let mut response_parts = Vec::new();
    let mut tool_call_ids = Vec::new();
    let mut matched_texts = Vec::new();
    let content = value.get("content")?;
    match content {
        Value::String(text) => {
            normalized_parts.push(json!({"type": "text", "text": text}));
            if role == "assistant" && !text.is_empty() {
                response_parts.push(CursorHistoryPart::Text { text: text.clone() });
                matched_texts.push(text.trim().to_owned());
            }
        }
        Value::Array(parts) => {
            for part in parts {
                let Some(object) = part.as_object() else {
                    continue;
                };
                match object.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        let text = object.get("text").and_then(Value::as_str).unwrap_or("");
                        normalized_parts.push(json!({"type": "text", "text": text}));
                        if role == "assistant" && !text.is_empty() {
                            response_parts.push(CursorHistoryPart::Text {
                                text: text.to_owned(),
                            });
                            matched_texts.push(text.trim().to_owned());
                        }
                    }
                    Some("reasoning") => {
                        let text = object.get("text").and_then(Value::as_str).unwrap_or("");
                        normalized_parts.push(json!({"type": "reasoning", "text": text}));
                        if role == "assistant" && !text.is_empty() {
                            response_parts.push(CursorHistoryPart::Thinking {
                                text: text.to_owned(),
                            });
                            matched_texts.push(text.trim().to_owned());
                        }
                    }
                    Some("tool-call") => {
                        let id = object
                            .get("toolCallId")
                            .or_else(|| object.get("id"))
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        let name = object
                            .get("toolName")
                            .or_else(|| object.get("name"))
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        let arguments = object.get("args").cloned().unwrap_or(Value::Null);
                        normalized_parts.push(json!({
                            "type": "tool_call",
                            "id": id,
                            "name": name,
                            "arguments": arguments,
                        }));
                        if let Some(id) = id {
                            tool_call_ids.push(id.clone());
                            if role == "assistant" {
                                response_parts.push(CursorHistoryPart::ToolCall {
                                    id: Some(id),
                                    name,
                                    arguments,
                                });
                            }
                        } else if role == "assistant" {
                            response_parts.push(CursorHistoryPart::ToolCall {
                                id: None,
                                name,
                                arguments,
                            });
                        }
                    }
                    Some("tool-result") => {
                        let id = object
                            .get("toolCallId")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        let name = object
                            .get("toolName")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        let text = object
                            .get("result")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned)
                            .or_else(|| {
                                object
                                    .get("experimental_content")
                                    .and_then(Value::as_array)
                                    .map(|items| {
                                        items
                                            .iter()
                                            .filter_map(|item| item.get("text")?.as_str())
                                            .collect::<Vec<_>>()
                                            .join("")
                                    })
                            })
                            .unwrap_or_default();
                        let is_error = object
                            .get("isError")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        normalized_parts.push(json!({
                            "type": "tool_result",
                            "tool_call_id": id,
                            "name": name,
                            "text": text,
                            "is_error": is_error,
                        }));
                    }
                    Some(kind) => {
                        normalized_parts.push(json!({"type": kind, "value": part}));
                    }
                    None => {}
                }
            }
        }
        Value::Null => {}
        other => {
            normalized_parts.push(json!({"type": "unknown", "value": other}));
        }
    }
    let content = if normalized_parts.is_empty() {
        Value::String(String::new())
    } else if normalized_parts
        .iter()
        .all(|part| part.get("type").and_then(Value::as_str) == Some("text"))
    {
        Value::String(
            normalized_parts
                .iter()
                .filter_map(|part| part.get("text")?.as_str())
                .collect::<Vec<_>>()
                .join(""),
        )
    } else {
        Value::Array(normalized_parts)
    };
    Some(ParsedAgentMessage {
        message: CursorHistoryMessage { role, id, content },
        response_parts,
        tool_call_ids,
        matched_texts,
    })
}

struct BubbleContent {
    thinking: Option<String>,
    text: Option<String>,
    tool_id: Option<String>,
    tool_name: Option<String>,
    tool_arguments: Value,
}

impl BubbleContent {
    fn from_value(header: &Value, bubble: &Value) -> Self {
        let grouping = header.get("grouping").and_then(Value::as_object);
        let header_tool_id = grouping
            .and_then(|group| group.get("toolCallId"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let header_tool_name = grouping
            .and_then(|group| group.get("toolCallCase"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let thinking = match bubble.get("thinking") {
            Some(Value::String(value)) if !value.is_empty() => Some(value.clone()),
            Some(Value::Object(object)) => object
                .get("text")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(ToOwned::to_owned),
            _ => None,
        };
        let text = bubble
            .get("text")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        let tool = bubble.get("toolFormerData").and_then(Value::as_object);
        let tool_id = tool
            .and_then(|value| value.get("toolCallId"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or(header_tool_id);
        let tool_name = tool
            .and_then(|value| value.get("name"))
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
            .or(header_tool_name);
        let tool_arguments = tool
            .and_then(|value| value.get("params"))
            .map(parse_arguments)
            .unwrap_or(Value::Null);
        Self {
            thinking,
            text,
            tool_id: tool_id.filter(|_| {
                tool.is_some() || bubble.get("capabilityType").and_then(Value::as_i64) == Some(15)
            }),
            tool_name,
            tool_arguments,
        }
    }

    fn is_tool(&self) -> bool {
        self.tool_id.is_some()
    }
}

fn parse_arguments(value: &Value) -> Value {
    match value {
        Value::String(text) => {
            serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.clone()))
        }
        other => other.clone(),
    }
}

#[derive(Clone, Copy)]
enum AssistantMatch {
    Unique(usize),
    Ambiguous,
    Missing,
}

fn match_assistant_message(
    messages: &[ParsedAgentMessage],
    bubbles: &[BubbleContent],
) -> AssistantMatch {
    let assistant_indexes = messages
        .iter()
        .enumerate()
        .filter(|(_, message)| message.message.role == "assistant")
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    if assistant_indexes.is_empty() {
        return AssistantMatch::Missing;
    }
    let tool_ids = bubbles
        .iter()
        .filter_map(|bubble| bubble.tool_id.clone())
        .collect::<Vec<_>>();
    let bubble_texts = bubbles
        .iter()
        .flat_map(|bubble| {
            bubble
                .thinking
                .iter()
                .chain(bubble.text.iter())
                .map(|text| text.trim())
                .filter(|text| !text.is_empty())
                .map(ToOwned::to_owned)
        })
        .collect::<Vec<_>>();
    if tool_ids.is_empty() && bubble_texts.is_empty() {
        return AssistantMatch::Missing;
    }
    let matches = assistant_indexes
        .iter()
        .copied()
        .filter(|index| {
            let message = &messages[*index];
            tool_ids.iter().all(|id| {
                message
                    .tool_call_ids
                    .iter()
                    .any(|candidate| candidate == id)
            }) && bubble_texts.iter().all(|text| {
                message
                    .matched_texts
                    .iter()
                    .any(|candidate| candidate == text)
            })
        })
        .collect::<Vec<_>>();
    match matches.as_slice() {
        [index] => AssistantMatch::Unique(*index),
        _ => AssistantMatch::Ambiguous,
    }
}

fn response_parts_from_bubbles(bubbles: &[BubbleContent]) -> Vec<CursorHistoryPart> {
    let mut parts = Vec::new();
    for bubble in bubbles {
        if let Some(text) = &bubble.thinking {
            parts.push(CursorHistoryPart::Thinking { text: text.clone() });
        }
        if let Some(text) = &bubble.text {
            parts.push(CursorHistoryPart::Text { text: text.clone() });
        }
        if bubble.is_tool() {
            parts.push(CursorHistoryPart::ToolCall {
                id: bubble.tool_id.clone(),
                name: bubble.tool_name.clone(),
                arguments: bubble.tool_arguments.clone(),
            });
        }
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protobuf_hashes_ignore_unrelated_fields_and_short_blobs() {
        let first = [1_u8; 32];
        let second = [2_u8; 32];
        let mut raw = Vec::new();
        raw.push(0x0a);
        raw.push(32);
        raw.extend(first);
        // Unknown field 2 with two bytes.
        raw.push(0x12);
        raw.push(2);
        raw.extend([0xaa, 0xbb]);
        // A short field 1 blob must be ignored.
        raw.push(0x0a);
        raw.push(3);
        raw.extend([1, 2, 3]);
        raw.push(0x0a);
        raw.push(32);
        raw.extend(second);
        assert_eq!(
            parse_state_hashes(&raw),
            vec![hex::encode(first), hex::encode(second)]
        );
    }

    #[test]
    fn malformed_protobuf_stops_without_panicking() {
        assert!(parse_state_hashes(&[0x0a, 0xff]).is_empty());
        assert!(parse_state_hashes(&[0xff]).is_empty());
        assert!(parse_state_hashes(&[0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f]).is_empty());
    }

    #[test]
    fn string_content_is_preserved_for_all_roles() {
        for role in ["system", "user", "assistant", "tool"] {
            let value = json!({"role": role, "id": "m1", "content": "plain text"});
            let message = parse_agent_message(&value).unwrap();
            assert_eq!(message.message.content, json!("plain text"));
            if role == "assistant" {
                assert_eq!(
                    serde_json::to_value(&message.response_parts).unwrap(),
                    json!([{"type": "text", "text": "plain text"}])
                );
            }
        }
    }

    fn iso(ms: i64) -> String {
        chrono::DateTime::from_timestamp_millis(ms)
            .unwrap()
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
    }

    fn state_encoded(hashes: &[Vec<u8>]) -> String {
        let mut raw = Vec::new();
        for hash in hashes {
            assert_eq!(hash.len(), 32);
            raw.push(0x0a);
            raw.push(32);
            raw.extend(hash);
        }
        format!("~{}", STANDARD.encode(raw))
    }

    async fn cursor_db(
        composer: Value,
        bubbles: &[(&str, Value)],
        blobs: &[(&str, Value)],
    ) -> (tempfile::TempDir, std::path::PathBuf) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.vscdb");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)")
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
            .bind("composerData:conv-1")
            .bind(serde_json::to_vec(&composer).unwrap())
            .execute(&mut connection)
            .await
            .unwrap();
        for (id, value) in bubbles {
            sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
                .bind(format!("bubbleId:conv-1:{id}"))
                .bind(serde_json::to_vec(value).unwrap())
                .execute(&mut connection)
                .await
                .unwrap();
        }
        for (hash, value) in blobs {
            sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
                .bind(format!("agentKv:blob:{hash}"))
                .bind(serde_json::to_vec(value).unwrap())
                .execute(&mut connection)
                .await
                .unwrap();
        }
        (directory, path)
    }

    fn target(
        request_id: &str,
        index: i64,
        call_created_at_ms: i64,
        sibling_call_starts_ms: Vec<i64>,
    ) -> CursorHistoryTarget {
        CursorHistoryTarget {
            conversation_id: "conv-1".into(),
            cursor_request_id: Some(request_id.into()),
            provider_call_index: index,
            call_created_at_ms,
            sibling_call_starts_ms,
        }
    }

    #[tokio::test]
    async fn matches_state_messages_by_tool_ids_and_text_around_the_call_window() {
        let t0 = 1_797_321_600_000_i64;
        let hashes = [
            [1_u8; 32].to_vec(),
            [2_u8; 32].to_vec(),
            [3_u8; 32].to_vec(),
            [4_u8; 32].to_vec(),
            [5_u8; 32].to_vec(),
        ];
        let h1 = hex::encode([1_u8; 32]);
        let h2 = hex::encode([2_u8; 32]);
        let h3 = hex::encode([3_u8; 32]);
        let h4 = hex::encode([4_u8; 32]);
        let h5 = hex::encode([5_u8; 32]);
        let composer = json!({
            "composerId": "conv-1",
            "conversationState": state_encoded(&hashes),
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/s:0", "type": 2, "createdAt": iso(t0 + 1000)},
                {"bubbleId": "u1/t:call_a", "type": 2, "createdAt": iso(t0 + 1500),
                 "grouping": {"toolCallId": "call_a"}},
                {"bubbleId": "u1/s:1", "type": 2, "createdAt": iso(t0 + 3000)},
                {"bubbleId": "u2", "type": 1, "createdAt": iso(t0 + 9000)}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({
                    "type": 1,
                    "bubbleId": "u1",
                    "requestId": "req-1",
                    "text": "hello",
                    "modelInfo": {"modelName": "model-hash"}
                }),
            ),
            (
                "u1/s:0",
                json!({"type": 2, "bubbleId": "u1/s:0", "thinking": {"text": "think0"}}),
            ),
            (
                "u1/t:call_a",
                json!({
                    "type": 2,
                    "bubbleId": "u1/t:call_a",
                    "capabilityType": 15,
                    "toolFormerData": {
                        "toolCallId": "call_a",
                        "name": "run_terminal_command_v2",
                        "params": "{\"cmd\":\"ls\"}"
                    }
                }),
            ),
            (
                "u1/s:1",
                json!({
                    "type": 2,
                    "bubbleId": "u1/s:1",
                    "thinking": {"text": "think1"},
                    "text": "final answer"
                }),
            ),
        ];
        let blobs = vec![
            (
                h1.as_str(),
                json!({"role": "system", "id": "system", "content": [{"type": "text", "text": "sys"}]}),
            ),
            (
                h2.as_str(),
                json!({"role": "user", "id": "u1", "content": [{"type": "text", "text": "hello"}]}),
            ),
            (
                h3.as_str(),
                json!({"role": "assistant", "id": "1", "content": [
                    {"type": "reasoning", "text": "think0"},
                    {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {"cmd": "ls"}}
                ]}),
            ),
            (
                h4.as_str(),
                json!({"role": "tool", "id": "call_a", "content": [
                    {"type": "tool-result", "toolCallId": "call_a", "toolName": "Shell", "result": "ok", "isError": false}
                ]}),
            ),
            (
                h5.as_str(),
                json!({"role": "assistant", "id": "1", "content": [
                    {"type": "reasoning", "text": "think1"},
                    {"type": "text", "text": "final answer"}
                ]}),
            ),
        ];
        let (_dir, path) = cursor_db(composer, &bubbles, &blobs).await;

        let first = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0, t0 + 2000])).await;
        assert_eq!(first.status, CursorHistoryStatus::Matched);
        assert_eq!(first.match_kind, Some(CursorHistoryMatchKind::RequestId));
        let request = first.request.unwrap();
        assert_eq!(
            request.reconstructed_from,
            CursorHistorySource::ConversationState
        );
        assert_eq!(request.request_id, "req-1");
        assert_eq!(request.model_name.as_deref(), Some("model-hash"));
        assert_eq!(
            request
                .messages
                .iter()
                .map(|m| m.role.as_str())
                .collect::<Vec<_>>(),
            vec!["system", "user"]
        );
        assert_eq!(request.messages[0].content, json!("sys"));
        let response = first.response.unwrap();
        assert_eq!(
            response.reconstructed_from,
            CursorHistorySource::ConversationState
        );
        assert_eq!(response.parts.len(), 2);
        assert!(matches!(
            &response.parts[0],
            CursorHistoryPart::Thinking { text } if text == "think0"
        ));
        assert!(matches!(
            &response.parts[1],
            CursorHistoryPart::ToolCall { id: Some(id), name: Some(name), arguments }
                if id == "call_a" && name == "Shell" && arguments == &json!({"cmd": "ls"})
        ));

        let second =
            lookup_cursor_history(&path, target("req-1", 1, t0 + 2000, vec![t0, t0 + 2000])).await;
        let request = second.request.unwrap();
        assert_eq!(
            request
                .messages
                .iter()
                .map(|m| m.role.as_str())
                .collect::<Vec<_>>(),
            vec!["system", "user", "assistant", "tool"]
        );
        assert_eq!(request.messages[3].content[0]["type"], "tool_result");
        let response = second.response.unwrap();
        assert_eq!(response.provider_call_index, 1);
        assert_eq!(
            serde_json::to_value(&response.parts).unwrap(),
            json!([
                {"type": "thinking", "text": "think1"},
                {"type": "text", "text": "final answer"}
            ])
        );
    }

    #[tokio::test]
    async fn falls_back_to_bubbles_when_state_blobs_are_missing() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "conversationState": state_encoded(&[[9_u8; 32].to_vec()]),
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/s:0", "type": 2, "createdAt": iso(t0 + 1000)},
                {"bubbleId": "u1/t:call_z", "type": 2, "createdAt": iso(t0 + 1200)}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({
                    "type": 1,
                    "bubbleId": "u1",
                    "requestId": "req-1",
                    "text": "question"
                }),
            ),
            (
                "u1/s:0",
                json!({
                    "type": 2,
                    "bubbleId": "u1/s:0",
                    "thinking": {"text": "thought"},
                    "text": "answer"
                }),
            ),
            (
                "u1/t:call_z",
                json!({
                    "type": 2,
                    "bubbleId": "u1/t:call_z",
                    "capabilityType": 15,
                    "toolFormerData": {
                        "toolCallId": "call_z",
                        "name": "ripgrep_raw_search",
                        "params": "not-json"
                    }
                }),
            ),
        ];
        // The state references a missing blob, so only bubble reconstruction is possible.
        let (_dir, path) = cursor_db(composer, &bubbles, &[]).await;

        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Matched);
        let request = lookup.request.unwrap();
        assert_eq!(request.reconstructed_from, CursorHistorySource::UserBubble);
        assert_eq!(request.messages.len(), 1);
        assert_eq!(request.messages[0].content, json!("question"));
        let response = lookup.response.unwrap();
        assert_eq!(
            response.reconstructed_from,
            CursorHistorySource::AssistantBubbles
        );
        assert_eq!(
            serde_json::to_value(&response.parts).unwrap(),
            json!([
                {"type": "thinking", "text": "thought"},
                {"type": "text", "text": "answer"},
                {"type": "tool_call", "id": "call_z", "name": "ripgrep_raw_search", "arguments": "not-json"}
            ])
        );
    }

    #[tokio::test]
    async fn reports_missing_database_request_id_and_unknown_request_id() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)}
            ]
        });
        let bubbles = vec![(
            "u1",
            json!({
                "type": 1,
                "bubbleId": "u1",
                "requestId": "req-1",
                "text": "hello"
            }),
        )];
        let (_dir, path) = cursor_db(composer, &bubbles, &[]).await;

        let missing_db = lookup_cursor_history(
            &path.with_file_name("missing.vscdb"),
            target("req-1", 0, t0, vec![t0]),
        )
        .await;
        assert_eq!(missing_db.status, CursorHistoryStatus::Unavailable);
        assert_eq!(
            missing_db.reason,
            Some(CursorHistoryReason::DatabaseMissing)
        );

        let mut missing_request = target("req-1", 0, t0, vec![t0]);
        missing_request.cursor_request_id = None;
        let lookup = lookup_cursor_history(&path, missing_request).await;
        assert_eq!(lookup.status, CursorHistoryStatus::NotFound);
        assert_eq!(lookup.reason, Some(CursorHistoryReason::RequestIdMissing));

        let unknown = lookup_cursor_history(&path, target("req-other", 0, t0, vec![t0])).await;
        assert_eq!(unknown.status, CursorHistoryStatus::NotFound);
        assert_eq!(unknown.reason, Some(CursorHistoryReason::RequestIdNotFound));
    }

    #[tokio::test]
    async fn ambiguous_assistant_mapping_does_not_fill_content() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "conversationState": state_encoded(&[
                [1_u8; 32].to_vec(),
                [2_u8; 32].to_vec(),
                [3_u8; 32].to_vec(),
                [4_u8; 32].to_vec(),
            ]),
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/t:call_a", "type": 2, "createdAt": iso(t0 + 1000),
                 "grouping": {"toolCallId": "call_a"}}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({"type": 1, "bubbleId": "u1", "requestId": "req-1", "text": "hello"}),
            ),
            (
                "u1/t:call_a",
                json!({
                    "type": 2,
                    "bubbleId": "u1/t:call_a",
                    "capabilityType": 15,
                    "toolFormerData": {"toolCallId": "call_a", "name": "Shell", "params": "{}"}
                }),
            ),
        ];
        let h1 = hex::encode([1_u8; 32]);
        let h2 = hex::encode([2_u8; 32]);
        let h3 = hex::encode([3_u8; 32]);
        let h4 = hex::encode([4_u8; 32]);
        let blobs = vec![
            (
                h1.as_str(),
                json!({"role": "user", "id": "u1", "content": [{"type": "text", "text": "hello"}]}),
            ),
            (
                h2.as_str(),
                json!({"role": "assistant", "id": "1", "content": [
                    {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {}}
                ]}),
            ),
            (
                h3.as_str(),
                json!({"role": "tool", "id": "tool", "content": [
                    {"type": "tool-result", "toolCallId": "call_a", "toolName": "Shell", "result": "ok"}
                ]}),
            ),
            (
                h4.as_str(),
                json!({"role": "assistant", "id": "2", "content": [
                    {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {}}
                ]}),
            ),
        ];
        let (_dir, path) = cursor_db(composer, &bubbles, &blobs).await;
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::NotFound);
        assert_eq!(
            lookup.reason,
            Some(CursorHistoryReason::CallMappingAmbiguous)
        );
        assert!(lookup.request.is_none());
        assert!(lookup.response.is_none());
    }

    #[tokio::test]
    async fn corrupt_or_incompatible_database_is_unavailable() {
        let t0 = 1_797_321_600_000_i64;
        let directory = tempfile::tempdir().unwrap();
        let corrupt = directory.path().join("corrupt.vscdb");
        std::fs::write(&corrupt, b"not a sqlite database").unwrap();
        let lookup = lookup_cursor_history(&corrupt, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Unavailable);
        assert_eq!(
            lookup.reason,
            Some(CursorHistoryReason::DatabaseUnavailable)
        );

        let incompatible = directory.path().join("incompatible.vscdb");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&incompatible)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("CREATE TABLE other (key TEXT, value BLOB)")
            .execute(&mut connection)
            .await
            .unwrap();
        let lookup = lookup_cursor_history(&incompatible, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Unavailable);
        assert_eq!(
            lookup.reason,
            Some(CursorHistoryReason::DatabaseUnavailable)
        );
    }

    #[tokio::test]
    async fn locked_database_returns_unavailable_instead_of_hanging() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "fullConversationHeadersOnly": []
        });
        let (_dir, path) = cursor_db(composer, &[], &[]).await;
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("BEGIN EXCLUSIVE")
            .execute(&mut connection)
            .await
            .unwrap();
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Unavailable);
        assert!(matches!(
            lookup.reason,
            Some(CursorHistoryReason::DatabaseUnavailable | CursorHistoryReason::QueryTimeout)
        ));
        sqlx::query("ROLLBACK")
            .execute(&mut connection)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn same_millisecond_sibling_calls_do_not_borrow_response() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/s:0", "type": 2, "createdAt": iso(t0 + 1000)}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({"type": 1, "bubbleId": "u1", "requestId": "req-1", "text": "hello"}),
            ),
            (
                "u1/s:0",
                json!({"type": 2, "bubbleId": "u1/s:0", "text": "other attempt"}),
            ),
        ];
        let (_dir, path) = cursor_db(composer, &bubbles, &[]).await;
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0, t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Matched);
        assert_eq!(
            lookup.request.unwrap().reconstructed_from,
            CursorHistorySource::UserBubble
        );
        assert!(lookup.response.is_none());
    }

    #[tokio::test]
    async fn partial_clues_do_not_select_response() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "conversationState": state_encoded(&[
                [1_u8; 32].to_vec(),
                [2_u8; 32].to_vec(),
            ]),
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/t:call_a", "type": 2, "createdAt": iso(t0 + 1000),
                 "grouping": {"toolCallId": "call_a"}}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({"type": 1, "bubbleId": "u1", "requestId": "req-1", "text": "hello"}),
            ),
            (
                "u1/t:call_a",
                json!({
                    "type": 2,
                    "bubbleId": "u1/t:call_a",
                    "capabilityType": 15,
                    "thinking": {"text": "stale thinking"},
                    "toolFormerData": {"toolCallId": "call_a", "name": "Shell", "params": "{}"}
                }),
            ),
        ];
        let h1 = hex::encode([1_u8; 32]);
        let h2 = hex::encode([2_u8; 32]);
        let blobs = vec![
            (
                h1.as_str(),
                json!({"role": "user", "id": "u1", "content": "hello"}),
            ),
            (
                h2.as_str(),
                json!({"role": "assistant", "id": "1", "content": [
                    {"type": "reasoning", "text": "different thinking"},
                    {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {}}
                ]}),
            ),
        ];
        let (_dir, path) = cursor_db(composer, &bubbles, &blobs).await;
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::NotFound);
        assert_eq!(
            lookup.reason,
            Some(CursorHistoryReason::CallMappingAmbiguous)
        );
        assert!(lookup.request.is_none());
        assert!(lookup.response.is_none());
    }

    #[tokio::test]
    async fn failed_call_recovers_request_and_leaves_response_empty() {
        let t0 = 1_797_321_600_000_i64;
        let composer = json!({
            "composerId": "conv-1",
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)}
            ]
        });
        let bubbles = vec![(
            "u1",
            json!({"type": 1, "bubbleId": "u1", "requestId": "req-1", "text": "hello"}),
        )];
        let (_dir, path) = cursor_db(composer, &bubbles, &[]).await;
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Matched);
        assert_eq!(lookup.reason, None);
        let request = lookup.request.unwrap();
        assert_eq!(request.reconstructed_from, CursorHistorySource::UserBubble);
        assert_eq!(request.messages[0].content, json!("hello"));
        assert!(lookup.response.is_none());
    }

    #[tokio::test]
    async fn oversized_state_uses_request_bubbles_even_when_an_old_reply_matches() {
        let t0 = 1_797_321_600_000_i64;
        let hash_bytes = (0..=MAX_STATE_MESSAGES)
            .map(|index| {
                let mut hash = vec![0_u8; 32];
                hash[..4].copy_from_slice(&(index as u32).to_le_bytes());
                hash
            })
            .collect::<Vec<_>>();
        let hashes = hash_bytes.iter().map(hex::encode).collect::<Vec<_>>();
        let composer = json!({
            "composerId": "conv-1",
            "conversationState": state_encoded(&hash_bytes),
            "fullConversationHeadersOnly": [
                {"bubbleId": "u1", "type": 1, "createdAt": iso(t0)},
                {"bubbleId": "u1/s:0", "type": 2, "createdAt": iso(t0 + 1000)}
            ]
        });
        let bubbles = vec![
            (
                "u1",
                json!({"type": 1, "bubbleId": "u1", "requestId": "req-1", "text": "hello"}),
            ),
            (
                "u1/s:0",
                json!({"type": 2, "bubbleId": "u1/s:0", "text": "final answer"}),
            ),
        ];
        let blobs = hashes[..MAX_STATE_MESSAGES]
            .iter()
            .enumerate()
            .map(|(index, hash)| {
                let content = if index == 1 {
                    // The current reply is also "final answer" beyond the read limit.
                    json!([{"type": "text", "text": "final answer"}])
                } else {
                    json!([{"type": "text", "text": "old message"}])
                };
                (
                    hash.as_str(),
                    json!({"role": if index == 1 { "assistant" } else { "user" }, "content": content}),
                )
            })
            .collect::<Vec<_>>();
        let (_dir, path) = cursor_db(composer, &bubbles, &blobs).await;
        let lookup = lookup_cursor_history(&path, target("req-1", 0, t0, vec![t0])).await;
        assert_eq!(lookup.status, CursorHistoryStatus::Matched);
        let request = lookup.request.unwrap();
        assert_eq!(request.reconstructed_from, CursorHistorySource::UserBubble);
        assert_eq!(request.messages.len(), 1);
        assert_eq!(request.messages[0].content, json!("hello"));
        let response = lookup.response.unwrap();
        assert_eq!(
            response.reconstructed_from,
            CursorHistorySource::AssistantBubbles
        );
        assert_eq!(
            serde_json::to_value(&response.parts).unwrap(),
            json!([{"type": "text", "text": "final answer"}])
        );
    }

    #[test]
    fn cache_evicts_oldest_entry_at_capacity() {
        let mut cache = CursorHistoryCache::default();
        let value = cached_lookup("cached");
        for index in 0..=CursorHistoryCache::CAPACITY {
            cache.insert(format!("call-{index}"), Instant::now(), value.clone());
        }
        assert!(cache.get("call-0").is_none());
        assert!(cache.get("call-1").is_some());
    }

    #[test]
    fn cache_ignores_incomplete_results_and_older_lookups() {
        let mut cache = CursorHistoryCache::default();
        let now = Instant::now();
        cache.insert(
            "missing".into(),
            now,
            CursorHistoryLookup::not_found(CursorHistoryReason::RequestIdNotFound),
        );
        assert!(cache.get("missing").is_none());

        cache.insert(
            "call".into(),
            now + Duration::from_millis(1),
            cached_lookup("newer"),
        );
        cache.insert("call".into(), now, cached_lookup("older"));
        let cached = cache.get("call").unwrap();
        assert_eq!(cached.request.unwrap().request_id, "newer");
    }

    fn cached_lookup(request_id: &str) -> CursorHistoryLookup {
        CursorHistoryLookup {
            status: CursorHistoryStatus::Matched,
            reason: None,
            match_kind: Some(CursorHistoryMatchKind::RequestId),
            request: Some(CursorHistoryRequest {
                request_id: request_id.into(),
                model_name: None,
                reconstructed_from: CursorHistorySource::ConversationState,
                messages: Vec::new(),
            }),
            response: Some(CursorHistoryResponse {
                provider_call_index: 0,
                reconstructed_from: CursorHistorySource::ConversationState,
                truncated: false,
                parts: Vec::new(),
            }),
        }
    }
}
