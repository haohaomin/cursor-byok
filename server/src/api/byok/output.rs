use std::{
    collections::{BTreeMap, HashSet},
    convert::Infallible,
    ops::Range,
};

use axum::{
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    Json,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::{
    model::Usage,
    provider::{FinishReason, ModelEvent, ProviderStream},
    Error, Result,
};

use super::protocol::Protocol;

#[cfg(test)]
mod messages_tests;
mod responses;

#[derive(Default)]
struct ToolOutput {
    position: usize,
    id: String,
    name: String,
    arguments: String,
}

enum Item {
    Text(Range<usize>),
    Tool(usize),
}

#[derive(Default)]
struct Output {
    items: Vec<Item>,
    text_index: usize,
    text_open: bool,
    text: String,
    chat_reasoning: Option<String>,
    tools: BTreeMap<usize, ToolOutput>,
    usage: Option<Usage>,
    finish: Option<FinishReason>,
    created_at: u64,
}

impl Output {
    fn begin_text(&mut self) {
        if !self.text_open {
            self.text_open = true;
            self.text_index = self.items.len();
            self.items
                .push(Item::Text(self.text.len()..self.text.len()));
        }
    }

    fn update(&mut self, protocol: Protocol, event: &ModelEvent) {
        match event {
            ModelEvent::TextStart if !matches!(protocol, Protocol::Chat) => self.begin_text(),
            ModelEvent::TextEnd => self.text_open = false,
            ModelEvent::TextDelta(delta) => {
                if !matches!(protocol, Protocol::Chat) {
                    self.begin_text();
                    if let Item::Text(range) = &mut self.items[self.text_index] {
                        range.end += delta.len();
                    }
                }
                self.text.push_str(delta);
            }
            ModelEvent::ProviderReplayState(state) if matches!(protocol, Protocol::Chat) => {
                if let Some(text) = state.chat_reasoning() {
                    self.chat_reasoning
                        .get_or_insert_with(String::new)
                        .push_str(text);
                }
            }
            ModelEvent::ToolCallStart {
                index,
                call_id,
                name,
            } => {
                let position = self.items.len();
                if !matches!(protocol, Protocol::Chat) {
                    self.items.push(Item::Tool(*index));
                }
                self.tools.insert(
                    *index,
                    ToolOutput {
                        position,
                        id: call_id.clone(),
                        name: name.clone(),
                        arguments: String::new(),
                    },
                );
            }
            ModelEvent::ToolCallArgumentsDelta { index, delta } => {
                if let Some(tool) = self.tools.get_mut(index) {
                    tool.arguments.push_str(delta);
                }
            }
            ModelEvent::Usage(usage) => self.usage = Some(*usage),
            ModelEvent::Done(reason) => self.finish = Some(*reason),
            _ => {}
        }
    }

    fn json(&self, protocol: Protocol, id: &str, model: &str) -> Value {
        let usage = self.usage_json(protocol);
        let finish = match self.finish.unwrap_or(FinishReason::Stop) {
            FinishReason::Stop => "stop",
            FinishReason::Length => "length",
            FinishReason::ToolUse => "tool_calls",
        };
        match protocol {
            Protocol::Chat => {
                let mut message = json!({"role":"assistant","content":self.text,
                    "tool_calls":self.tools.values().map(|tool| json!({"id":tool.id,"type":"function",
                        "function":{"name":tool.name,"arguments":tool.arguments}})).collect::<Vec<_>>()});
                if let Some(reasoning) = &self.chat_reasoning {
                    message["reasoning_content"] = json!(reasoning);
                }
                json!({"id":id,"object":"chat.completion","created":self.created_at,"model":model,
                "choices":[{"index":0,"message":message,"finish_reason":finish}],
                "usage":usage})
            }
            Protocol::Responses => self.response_json(id, model, usage),
            Protocol::Messages => {
                let content: Vec<_> = self.items.iter().map(|item| match item {
                    Item::Text(range) => json!({"type":"text","text":&self.text[range.clone()]}),
                    Item::Tool(index) => {
                        let tool = &self.tools[index];
                        json!({"type":"tool_use","id":tool.id,"name":tool.name,
                            "input":serde_json::from_str::<Value>(&tool.arguments).unwrap_or(json!({}))})
                    }
                }).collect();
                json!({"id":id,"type":"message","role":"assistant","model":model,"content":content,
                    "stop_reason":if self.tools.is_empty() { match self.finish { Some(FinishReason::Length) => "max_tokens", _ => "end_turn" } } else { "tool_use" },
                    "stop_sequence":null,"usage":usage})
            }
        }
    }

    fn usage_json(&self, protocol: Protocol) -> Value {
        let usage = self.usage.unwrap_or_default();
        let input = usage
            .context_input_tokens
            .or(usage.input_tokens)
            .unwrap_or(0);
        let output = usage.output_tokens.unwrap_or(0);
        match protocol {
            Protocol::Chat => {
                let mut value = json!({"prompt_tokens":input,"completion_tokens":output,
                    "total_tokens":usage.total_tokens.unwrap_or(input.saturating_add(output))});
                if let Some(cached) = usage.cache_read_tokens {
                    value["prompt_tokens_details"]["cached_tokens"] = json!(cached);
                }
                if let Some(written) = usage.cache_write_tokens {
                    value["prompt_tokens_details"]["cache_write_tokens"] = json!(written);
                }
                if let Some(reasoning) = usage.reasoning_tokens {
                    value["completion_tokens_details"] = json!({"reasoning_tokens":reasoning});
                }
                value
            }
            Protocol::Responses => {
                let mut value = json!({"input_tokens":input,"output_tokens":output,
                    "total_tokens":usage.total_tokens.unwrap_or(input.saturating_add(output))});
                if let Some(cached) = usage.cache_read_tokens {
                    value["input_tokens_details"]["cached_tokens"] = json!(cached);
                }
                if let Some(written) = usage.cache_write_tokens {
                    value["input_tokens_details"]["cache_write_tokens"] = json!(written);
                }
                if let Some(reasoning) = usage.reasoning_tokens {
                    value["output_tokens_details"] = json!({"reasoning_tokens":reasoning});
                }
                value
            }
            Protocol::Messages => {
                let uncached =
                    usage
                        .context_input_tokens
                        .map_or(usage.input_tokens.unwrap_or(0), |total| {
                            total
                                .saturating_sub(usage.cache_read_tokens.unwrap_or(0))
                                .saturating_sub(usage.cache_write_tokens.unwrap_or(0))
                        });
                let mut value = json!({"input_tokens":uncached,"output_tokens":output});
                if let Some(cached) = usage.cache_read_tokens {
                    value["cache_read_input_tokens"] = json!(cached);
                }
                if let Some(written) = usage.cache_write_tokens {
                    value["cache_creation_input_tokens"] = json!(written);
                }
                value
            }
        }
    }

    // One wall-clock timestamp for the whole response, before polling the provider.
    fn new() -> Self {
        Self {
            created_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            ..Self::default()
        }
    }

    fn chat_chunk(&self, id: &str, model: &str, delta: Value, finish: Value) -> Value {
        json!({"id":id,"object":"chat.completion.chunk","created":self.created_at,"model":model,
        "choices":[{"index":0,"delta":delta,"finish_reason":finish}]})
    }
}

pub(super) async fn complete(
    protocol: Protocol,
    mut stream: ProviderStream,
    id: &str,
    model: &str,
) -> Result<Json<Value>> {
    let mut output = Output::new();
    while let Some(event) = stream.next().await {
        output.update(protocol, &event?);
    }
    if output.finish.is_none() {
        return Err(Error::Provider(
            "model stream ended without completion".into(),
        ));
    }
    Ok(Json(output.json(protocol, id, model)))
}

pub(super) fn streamed(
    protocol: Protocol,
    mut provider: ProviderStream,
    cancellation: CancellationToken,
    id: String,
    model: String,
) -> Response {
    let mut output = Output::new();
    let guard = cancellation.clone().drop_guard();
    let events = async_stream::stream! {
        let _cancel = guard;
        if matches!(protocol, Protocol::Chat) {
            yield Ok::<Event, Infallible>(Event::default().data(output.chat_chunk(&id, &model, json!({"role":"assistant"}), Value::Null).to_string()));
        } else if matches!(protocol, Protocol::Responses) {
            yield Ok(Event::default().event("response.created").data(json!({"type":"response.created","response":{"id":id,"status":"in_progress","model":model,"created_at":output.created_at}}).to_string()));
            yield Ok(Event::default().event("response.in_progress").data(json!({"type":"response.in_progress","response":{"id":id,"status":"in_progress","model":model,"created_at":output.created_at}}).to_string()));
        } else {
            yield Ok(Event::default().event("message_start").data(json!({"type":"message_start","message":{"id":id,"type":"message","role":"assistant","model":model,"content":[],"usage":{"input_tokens":0,"output_tokens":0}}}).to_string()));
        }
        let mut text_started = false;
        let mut text_closed = false;
        let mut closed_tools = HashSet::new();
        while let Some(result) = provider.next().await {
            match result {
                Ok(event) => {
                    output.update(protocol, &event);
                    if matches!(event, ModelEvent::TextStart | ModelEvent::TextDelta(_)) {
                        text_closed = false;
                    }
                    if matches!(event, ModelEvent::TextDelta(_)) && !text_started && !matches!(protocol, Protocol::Chat) {
                        for (name, value) in stream_events(protocol, &ModelEvent::TextStart, &id, &model, &output, &mut text_started) {
                            yield Ok(Event::default().event(name).data(value.to_string()));
                        }
                    }
                    if matches!(event, ModelEvent::Done(_)) {
                        if text_started && !text_closed {
                            for (name, value) in stream_events(protocol, &ModelEvent::TextEnd, &id, &model, &output, &mut text_started) {
                                yield Ok(Event::default().event(name).data(value.to_string()));
                            }
                        }
                        for index in output.tools.keys().filter(|index| !closed_tools.contains(*index)).copied().collect::<Vec<_>>() {
                            for (name, value) in stream_events(protocol, &ModelEvent::ToolCallEnd { index }, &id, &model, &output, &mut text_started) {
                                yield Ok(Event::default().event(name).data(value.to_string()));
                            }
                        }
                    }
                    for (name, value) in stream_events(protocol, &event, &id, &model, &output, &mut text_started) {
                        yield Ok(Event::default().event(name).data(value.to_string()));
                    }
                    if matches!(event, ModelEvent::TextEnd | ModelEvent::Done(_)) {
                        text_closed = true;
                    }
                    if let ModelEvent::ToolCallEnd { index } = event {
                        closed_tools.insert(index);
                    }
                }
                Err(error) => {
                    yield Ok(Event::default().event("error").data(json!({"error":{"message":error.to_string(),"type":"upstream_error"}}).to_string()));
                    return;
                }
            }
        }
        if output.finish.is_none() && cancellation.is_cancelled() {
            yield Ok(Event::default().event("error").data(json!({"error":{"message":"server shutting down","type":"server_error"}}).to_string()));
        } else if output.finish.is_some() && matches!(protocol, Protocol::Chat) {
            yield Ok(Event::default().data("[DONE]"));
        }
    };
    Sse::new(events)
        .keep_alive(KeepAlive::default())
        .into_response()
}

fn stream_events(
    protocol: Protocol,
    event: &ModelEvent,
    id: &str,
    model: &str,
    output: &Output,
    text_started: &mut bool,
) -> Vec<(&'static str, Value)> {
    match protocol {
        Protocol::Chat => match event {
            ModelEvent::ProviderReplayState(state) => state.chat_reasoning().map(|text| (
                "message",
                output.chat_chunk(id, model, json!({"reasoning_content":text}), Value::Null),
            )).into_iter().collect(),
            ModelEvent::TextDelta(delta) => vec![(
                "message",
                output.chat_chunk(id, model, json!({"content":delta}), Value::Null),
            )],
            ModelEvent::ToolCallStart {
                index,
                call_id,
                name,
            } => vec![(
                "message",
                output.chat_chunk(
                    id,
                    model,
                    json!({"tool_calls":[{"index":index,"id":call_id,"type":"function","function":{"name":name,"arguments":""}}]}),
                    Value::Null,
                ),
            )],
            ModelEvent::ToolCallArgumentsDelta { index, delta } => vec![(
                "message",
                output.chat_chunk(
                    id,
                    model,
                    json!({"tool_calls":[{"index":index,"function":{"arguments":delta}}]}),
                    Value::Null,
                ),
            )],
            ModelEvent::Done(reason) => {
                let finish = match reason {
                    FinishReason::Stop => "stop",
                    FinishReason::Length => "length",
                    FinishReason::ToolUse => "tool_calls",
                };
                let mut events = vec![("message", output.chat_chunk(id, model, json!({}), json!(finish)))];
                if output.usage.is_some() {
                    events.push((
                        "message",
                        json!({"id":id,"object":"chat.completion.chunk","created":output.created_at,"model":model,
                            "choices":[],"usage":output.usage_json(protocol)}),
                    ));
                }
                events
            }
            _ => Vec::new(),
        },
        Protocol::Responses => output.response_events(event, id, model, text_started),
        Protocol::Messages => match event {
            ModelEvent::TextStart => {
                if *text_started {
                    Vec::new()
                } else {
                    *text_started = true;
                    vec![(
                        "content_block_start",
                        json!({"type":"content_block_start","index":output.text_index,"content_block":{"type":"text","text":""}}),
                    )]
                }
            }
            ModelEvent::TextDelta(delta) => vec![(
                "content_block_delta",
                json!({"type":"content_block_delta","index":output.text_index,"delta":{"type":"text_delta","text":delta}}),
            )],
            ModelEvent::TextEnd => {
                if std::mem::take(text_started) {
                    vec![(
                        "content_block_stop",
                        json!({"type":"content_block_stop","index":output.text_index}),
                    )]
                } else {
                    Vec::new()
                }
            }
            ModelEvent::ToolCallStart {
                index,
                call_id,
                name,
            } => vec![(
                "content_block_start",
                json!({"type":"content_block_start","index":output.tools[index].position,"content_block":{"type":"tool_use","id":call_id,"name":name,"input":{}}}),
            )],
            ModelEvent::ToolCallArgumentsDelta { index, delta } => {
                let Some(tool) = output.tools.get(index) else {
                    return Vec::new();
                };
                vec![(
                    "content_block_delta",
                    json!({"type":"content_block_delta","index":tool.position,"delta":{"type":"input_json_delta","partial_json":delta}}),
                )]
            }
            ModelEvent::ToolCallEnd { index } => {
                let Some(tool) = output.tools.get(index) else {
                    return Vec::new();
                };
                vec![(
                    "content_block_stop",
                    json!({"type":"content_block_stop","index":tool.position}),
                )]
            }
            ModelEvent::Done(reason) => {
                let stop = match reason {
                    FinishReason::Stop => "end_turn",
                    FinishReason::Length => "max_tokens",
                    FinishReason::ToolUse => "tool_use",
                };
                vec![
                    (
                        "message_delta",
                        json!({"type":"message_delta","delta":{"stop_reason":stop,"stop_sequence":null},"usage":output.usage_json(protocol)}),
                    ),
                    ("message_stop", json!({"type":"message_stop"})),
                ]
            }
            _ => Vec::new(),
        },
    }
}

#[cfg(test)]
#[path = "output/timestamp_tests.rs"]
mod timestamp_tests;
