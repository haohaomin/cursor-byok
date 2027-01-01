//! Implements the OpenAI Responses provider adapter.
use async_stream::try_stream;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

mod continuation;
mod transport;
pub(crate) mod websocket;

use crate::{
    config::ProviderConfig,
    model::{
        ContentPart, ModelInvocation, ModelLatency, ProjectedContent, ProjectedMessage, Role, Usage,
    },
    Error, Result,
};

use super::{
    apply_body_allowlist, apply_openai_prompt_cache_key, merge_extra_params, provider_event_error,
    CallRecorder, FinishReason, ModelEvent, Provider, ProviderStream,
};

// A response positions text, reasoning and functions in one output array.
// Never let a new call_id turn an existing output item into a second call.
#[derive(Default)]
struct ResponseTools {
    calls: BTreeMap<usize, ResponseToolState>,
    item_indices: HashMap<String, usize>,
    non_tools: HashSet<usize>,
    non_tool_ids: HashSet<String>,
}

impl ResponseTools {
    // Stage tool events in output order. A later conflict invalidates the
    // whole snapshot, including text that would otherwise survive a retry.
    fn snapshot(&mut self, output: &[Value]) -> Result<Vec<Vec<ModelEvent>>> {
        output
            .iter()
            .enumerate()
            .map(|(index, item)| {
                match item.get("type").and_then(Value::as_str) {
                    Some("function_call") => return finish_response_tool(index, item, self),
                    Some(_) => {
                        self.non_tool(Some(index as u64), item.get("id").and_then(Value::as_str))?
                    }
                    None => {}
                }
                Ok(Vec::new())
            })
            .collect()
    }

    fn non_tool(&mut self, index: Option<u64>, id: Option<&str>) -> Result<()> {
        // Text and reasoning deltas can identify their item without an index.
        if let Some(id) = id {
            if self.item_indices.contains_key(id) {
                return Err(changed_item_type());
            }
            if !self.non_tool_ids.contains(id) {
                self.non_tool_ids.insert(id.to_owned());
            }
        }
        if let Some(index) = index.map(|i| i as usize) {
            if self.calls.contains_key(&index) {
                return Err(changed_item_type());
            }
            self.non_tools.insert(index);
        }
        Ok(())
    }
}

fn changed_item_type() -> Error {
    Error::Provider("OpenAI Responses changed output item type".into())
}

fn unfinished_item(item: &Value) -> bool {
    let Some(status) = item.get("status").filter(|s| !s.is_null()) else {
        return false;
    };
    status == "incomplete"
        || (matches!(
            item.get("type").and_then(Value::as_str),
            Some("message" | "reasoning" | "function_call")
        ) && status != "completed")
}

#[derive(Default)]
struct ResponseToolState {
    item_id: Option<String>,
    call_id: Option<String>,
    name: Option<String>,
    arguments: String,
    emitted_arguments: usize,
    // Arguments may finish before we have the metadata to emit ToolCallStart.
    arguments_done: bool,
    started: bool,
    ended: bool,
}

impl ResponseToolState {
    fn validate_completion(&self) -> Result<()> {
        if !self.started {
            return Err(Error::Provider(
                "OpenAI Responses completed with incomplete tool metadata".into(),
            ));
        }
        // Empty added arguments are placeholders. A zero-argument call
        // supplies an explicit JSON object, just like other function calls.
        if self.arguments.trim().is_empty() {
            return Err(Error::Provider(
                "OpenAI Responses function call is missing arguments".into(),
            ));
        }
        Ok(())
    }
}

enum ResponseToolArguments<'a> {
    None,
    Delta(&'a str),
    Snapshot(&'a str),
}

// LM Studio compacts JSON at arguments.done. Keep the original deltas and
// compare tokens, not parsed maps that can collapse duplicate keys or numbers.
fn same_argument_tokens(streamed: &str, snapshot: &str) -> bool {
    fn tokens(json: &str) -> impl Iterator<Item = u8> + '_ {
        let mut quoted = false;
        let mut escaped = false;
        json.bytes().filter(move |&byte| {
            if escaped {
                escaped = false;
            } else if byte == b'"' {
                quoted = !quoted;
            } else if quoted {
                escaped = byte == b'\\';
            } else if matches!(byte, b' ' | b'\n' | b'\r' | b'\t') {
                return false;
            }
            true
        })
    }
    // Do not join invalid tokens such as "1 2" into a valid number.
    [streamed, snapshot].iter().all(|s| {
        s.trim_start().starts_with('{') && serde_json::from_str::<serde::de::IgnoredAny>(s).is_ok()
    }) && tokens(streamed).eq(tokens(snapshot))
}

pub struct OpenAiResponsesProvider {
    client: reqwest::Client,
    config: ProviderConfig,
    recorder: Option<CallRecorder>,
    network_generation: u64,
}

impl OpenAiResponsesProvider {
    pub fn new(client: reqwest::Client, config: ProviderConfig) -> Self {
        Self {
            client,
            config,
            recorder: None,
            network_generation: 0,
        }
    }

    pub fn with_recorder(mut self, recorder: Option<CallRecorder>) -> Self {
        self.recorder = recorder;
        self
    }

    pub(crate) fn with_network_generation(mut self, generation: u64) -> Self {
        self.network_generation = generation;
        self
    }
}

impl Provider for OpenAiResponsesProvider {
    fn resolve_model<'a>(
        &'a self,
        model: crate::model::ModelSpec,
        _conversation_id: &'a str,
        _run: &'a crate::model::ModelRunState,
    ) -> futures_util::future::BoxFuture<'a, crate::Result<crate::model::ModelSpec>> {
        Box::pin(async move {
            super::output_limit::resolve(
                model,
                &crate::config::ProviderKind::OpenAiResponses,
                self.config.max_output_tokens,
            )
        })
    }

    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: tokio_util::sync::CancellationToken,
    ) -> ProviderStream {
        let client = self.client.clone();
        let config = self.config.clone();
        let recorder = self.recorder.clone();
        let network_generation = self.network_generation;
        Box::pin(try_stream! {
            let cache_key = invocation.cache_key();
            let run = invocation.call_state.run.clone();
            let ModelInvocation { call_id, request, require_explicit_completion, .. } = invocation;
            let input = responses_input(&request.history)?;
            let mut body = json!({
                "model": request.model.model_id, "input": input, "stream": true,
                "instructions": request.model.instructions(&request.prompt.instructions),
                "include": ["reasoning.encrypted_content"]
            });
            if !request.prompt.tools.is_empty() {
                body["tools"] = json!(request.prompt.tools.iter().map(|tool| json!({
                    "type":"function", "name":tool.name, "description":tool.description,
                    "parameters":tool.parameters, "strict":false
                })).collect::<Vec<_>>());
            }
            apply_model(&mut body, &request.model)?;
            merge_extra_params(&mut body, &request.model.extra_params)?;
            super::output_limit::apply(&mut body, &request.model, &crate::config::ProviderKind::OpenAiResponses, config.max_output_tokens)?;
            apply_openai_prompt_cache_key(&mut body, &request.model.model_id, cache_key.as_deref())?;
            apply_body_allowlist(&mut body, config.allowed_body_fields.as_ref())?;
            let sent_tools = if body.get("tools").is_some() { request.prompt.tools.as_slice() } else { &[] };
            let Some(mut source) = transport::Events::open(&client, &config, network_generation,
                run, body, &cancellation, recorder).await? else { return };
            yield ModelEvent::Start { model_call_id: call_id };
            let mut text_open = false;
            let mut texts = IndexedText::<IndexedText<String>>::default();
            let mut thinking_open = false;
            let mut tools = ResponseTools::default();
            let mut reasoning_items = Vec::new();
            let mut incomplete_item = false;
            let mut saw_completed_item = false;
            let mut terminal = false;
            loop {
                let event = tokio::select! {
                    _ = cancellation.cancelled() => { return; }
                    event = source.next() => event,
                };
                let Some(event) = event else { break };
                let event = event?;
                let Some(data) = super::openai_event_data(&event) else { continue };
                if data == "[DONE]" { break; }
                let value: Value = serde_json::from_str(data)?;
                if let Some(error) = provider_event_error("OpenAI Responses", &value, sent_tools) {
                    if !terminal {
                        if let Some(usage) = response_event_usage(&value) {
                            yield ModelEvent::Usage(usage);
                        }
                    }
                    Err(error)?;
                }
                let kind = value.get("type").and_then(Value::as_str).unwrap_or(&event.event);
                match kind {
                    "response.output_text.delta" | "response.output_text.done"
                    | "response.reasoning_text.delta" | "response.reasoning_text.done"
                    | "response.reasoning_summary_text.delta" | "response.reasoning_summary_text.done"
                    | "response.content_part.added" | "response.content_part.done" => {
                        tools.non_tool(value.get("output_index").and_then(Value::as_u64), value.get("item_id").and_then(Value::as_str))?;
                    }
                    "response.output_item.added" | "response.output_item.done"
                        if value.pointer("/item/type").and_then(Value::as_str).is_some_and(|t| t != "function_call") => {
                        tools.non_tool(value.get("output_index").and_then(Value::as_u64), value.pointer("/item/id").and_then(Value::as_str))?;
                    }
                    _ => {}
                }
                match kind {
                    "response.output_text.delta" => {
                        let text = texts.select(value.get("output_index").and_then(Value::as_u64))
                            .select(value.get("content_index").and_then(Value::as_u64));
                        if thinking_open { thinking_open = false; yield ModelEvent::ThinkingEnd; }
                        if !text_open { text_open = true; yield ModelEvent::TextStart; }
                        if let Some(delta) = value.get("delta").and_then(Value::as_str) {
                            text.push_str(delta);
                            yield ModelEvent::TextDelta(delta.into());
                        }
                    }
                    "response.output_text.done" | "response.content_part.done" => {
                        // A gateway can send the final text only in the part
                        // snapshot. Both events describe the same indexed text.
                        let snapshot = if kind == "response.content_part.done" {
                            let Some(part) = value.get("part").filter(|p| p["type"] == "output_text") else {
                                continue;
                            };
                            part
                        } else {
                            &value
                        };
                        let text = texts.select(value.get("output_index").and_then(Value::as_u64))
                            .select(value.get("content_index").and_then(Value::as_u64));
                        if let Some(final_text) = snapshot.get("text").and_then(Value::as_str) {
                            for event in reconcile_response_text(&mut text_open, text, final_text) { yield event; }
                        }
                        if text_open { text_open = false; yield ModelEvent::TextEnd; }
                    }
                    "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                        if !thinking_open { thinking_open = true; yield ModelEvent::ThinkingStart; }
                        if let Some(delta) = value.get("delta").and_then(Value::as_str) { yield ModelEvent::ThinkingDelta(delta.into()); }
                    }
                    "response.reasoning_summary_text.done" | "response.reasoning_text.done"
                        if thinking_open => { thinking_open = false; yield ModelEvent::ThinkingEnd; }
                    "response.output_item.added" => {
                        let item = value.get("item").unwrap_or(&Value::Null);
                        if item.get("type").and_then(Value::as_str) == Some("function_call") {
                            let index = required_u64(&value, "output_index")? as usize;
                            // Some endpoints include a prefix or all arguments with the first item.
                            let args = super::openai_tool_arguments(item.get("arguments"))?.filter(|s| !s.is_empty())
                                .map_or(ResponseToolArguments::None, ResponseToolArguments::Snapshot);
                            for event in update_response_tool(index, item, args, false, &mut tools)? { yield event; }
                        }
                    }
                    "response.output_item.done" => {
                        let item = value.get("item").unwrap_or(&Value::Null);
                        if unfinished_item(item) {
                            // Wait for the terminal reason. A partial call cannot be dispatched.
                            incomplete_item = true;
                            if item.get("type").and_then(Value::as_str) == Some("function_call") { continue; }
                        }
                        match item.get("type").and_then(Value::as_str) {
                            Some("reasoning") => {
                                if thinking_open { thinking_open = false; yield ModelEvent::ThinkingEnd; }
                                reasoning_items.push(item.clone());
                            }
                            Some("message") => {
                                saw_completed_item = true;
                                let parts = texts.select(value.get("output_index").and_then(Value::as_u64));
                                for event in parts.reconcile_item(&mut text_open, item) { yield event; }
                                if text_open { text_open = false; yield ModelEvent::TextEnd; }
                            }
                            Some("function_call") => {
                                saw_completed_item = true;
                                let index = required_u64(&value, "output_index")? as usize;
                                for event in finish_response_tool(index, item, &mut tools)? { yield event; }
                            }
                            _ => {}
                        }
                    }
                    "response.function_call_arguments.delta" => {
                        let index = required_u64(&value, "output_index")? as usize;
                        let delta = value.get("delta").and_then(Value::as_str)
                            .ok_or_else(|| Error::Provider("OpenAI Responses tool arguments delta must be a string".into()))?;
                        for event in update_response_tool(index, &value, ResponseToolArguments::Delta(delta), false, &mut tools)? { yield event; }
                    }
                    "response.function_call_arguments.done" => {
                        let index = required_u64(&value, "output_index")? as usize;
                        let snapshot = value.get("arguments").and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .ok_or_else(|| Error::Provider("OpenAI Responses function call is missing arguments".into()))?;
                        for event in update_response_tool(index, &value, ResponseToolArguments::Snapshot(snapshot), true, &mut tools)? { yield event; }
                    }
                    "response.completed" => {
                        if value.pointer("/response/status").is_some_and(|s| !s.is_null() && s != "completed") {
                            Err(Error::Provider("OpenAI Responses completion has conflicting response status".into()))?;
                        }
                        if let Some(usage) = response_event_usage(&value) {
                            yield ModelEvent::Usage(usage);
                        }
                        // Validate the full snapshot before emitting any of its calls.
                        let output = value.pointer("/response/output").and_then(Value::as_array);
                        if incomplete_item || output.is_some_and(|items| items.iter().any(unfinished_item)) {
                            Err(Error::Provider("OpenAI Responses completed with an incomplete item".into()))?;
                        }
                        if thinking_open { thinking_open = false; yield ModelEvent::ThinkingEnd; }
                        if let Some(output) = output {
                            // Some gateways only provide native reasoning in
                            // the final snapshot. Prefer that complete list to
                            // avoid losing it or duplicating streamed items.
                            let snapshot_reasoning = output.iter()
                                .filter(|item| item.get("type").and_then(Value::as_str) == Some("reasoning"))
                                .cloned().collect::<Vec<_>>();
                            if !snapshot_reasoning.is_empty() {
                                reasoning_items = snapshot_reasoning;
                            }
                            // Array positions are output_index values, including non-message items.
                            // A gateway can send the entire call, or only its missing suffix, here.
                            let events = tools.snapshot(output)?;
                            for (index, (item, events)) in output.iter().zip(events).enumerate() {
                                for event in events { yield event; }
                                if item.get("type").and_then(Value::as_str) != Some("message") { continue; }
                                if item.get("content").is_some_and(Value::is_array) {
                                    let parts = texts.select(Some(index as u64));
                                    for event in parts.reconcile_item(&mut text_open, item) { yield event; }
                                    if text_open { text_open = false; yield ModelEvent::TextEnd; }
                                }
                            }
                        }
                        if text_open { text_open = false; yield ModelEvent::TextEnd; }
                        for (index, tool) in tools.calls.iter_mut().filter(|(_, tool)| !tool.ended) {
                            tool.validate_completion()?;
                            tool.ended = true;
                            yield ModelEvent::ToolCallEnd { index: *index };
                        }
                        terminal = true;
                        if !reasoning_items.is_empty() {
                            yield ModelEvent::ProviderReplayState(
                                crate::model::ProviderReplayState {
                                    provider_kind: "openai_responses".into(),
                                    value: json!({"items": std::mem::take(&mut reasoning_items)}),
                                },
                            );
                        }
                        source.complete(value.get("response"));
                        yield ModelEvent::Done(if tools.calls.is_empty() { FinishReason::Stop } else { FinishReason::ToolUse });
                    }
                    "response.incomplete" => {
                        if thinking_open { thinking_open = false; yield ModelEvent::ThinkingEnd; }
                        if text_open { text_open = false; yield ModelEvent::TextEnd; }
                        for (index, tool) in tools.calls.iter_mut().filter(|(_, tool)| tool.started && !tool.ended) {
                            tool.ended = true;
                            yield ModelEvent::ToolCallEnd { index: *index };
                        }
                        if let Some(usage) = response_event_usage(&value) {
                            yield ModelEvent::Usage(usage);
                        }
                        terminal = true;
                        source.complete(None);
                        yield ModelEvent::Done(FinishReason::Length);
                    }
                    _ => {}
                }
            }
            if !require_explicit_completion && !terminal && saw_completed_item && !incomplete_item {
                if thinking_open { yield ModelEvent::ThinkingEnd; }
                if text_open { yield ModelEvent::TextEnd; }
                if tools.calls.values().any(|tool| !tool.ended) {
                    Err(Error::Provider("OpenAI Responses stream ended with an incomplete tool call".into()))?;
                }
                terminal = true;
                if !reasoning_items.is_empty() {
                    yield ModelEvent::ProviderReplayState(crate::model::ProviderReplayState {
                        provider_kind: "openai_responses".into(),
                        value: json!({"items": std::mem::take(&mut reasoning_items)}),
                    });
                }
                yield ModelEvent::Done(if tools.calls.is_empty() { FinishReason::Stop } else { FinishReason::ToolUse });
            }
            if !terminal {
                Err(Error::Provider("OpenAI Responses stream ended without response.completed or response.incomplete".into()))?;
            }
        })
    }
}

/// Output items and their content parts are indexed independently. At either
/// level the first explicit index adopts any prefix sent without an index.
#[derive(Default)]
struct IndexedText<T> {
    current: Option<u64>,
    values: std::collections::BTreeMap<Option<u64>, T>,
}

impl<T: Default> IndexedText<T> {
    fn select(&mut self, index: Option<u64>) -> &mut T {
        if let Some(index) = index {
            if self.current.is_none() {
                if let Some(prefix) = self.values.remove(&None) {
                    self.values.insert(Some(index), prefix);
                }
            }
            self.current = Some(index);
        }
        self.values.entry(self.current).or_default()
    }
}

impl IndexedText<String> {
    fn reconcile_item(&mut self, open: &mut bool, item: &Value) -> Vec<ModelEvent> {
        let Some(content) = item.get("content").and_then(Value::as_array) else {
            return Vec::new();
        };
        let parts = content.iter().enumerate().filter_map(|(index, part)| {
            if part.get("type")?.as_str()? != "output_text" {
                return None;
            }
            Some((index as u64, part.get("text")?.as_str()?))
        });
        // A stream without content indices may span several snapshot parts.
        // Only split that prefix once the complete snapshot agrees with it.
        if let Some(prefix) = self.values.get_mut(&None) {
            let joined = parts.clone().map(|(_, text)| text).collect::<String>();
            let events = reconcile_response_text(open, prefix, &joined);
            if *prefix == joined {
                self.values.remove(&None);
                for (index, text) in parts {
                    *self.select(Some(index)) = text.to_owned();
                }
            }
            return events;
        }
        let mut events = Vec::new();
        for (index, text) in parts {
            events.extend(reconcile_response_text(
                open,
                self.select(Some(index)),
                text,
            ));
        }
        events
    }
}

fn reconcile_response_text(
    open: &mut bool,
    streamed: &mut String,
    final_text: &str,
) -> Vec<ModelEvent> {
    let mut events = Vec::new();
    if final_text.starts_with(streamed.as_str()) && final_text.len() > streamed.len() {
        if !*open {
            *open = true;
            events.push(ModelEvent::TextStart);
        }
        let suffix = &final_text[streamed.len()..];
        streamed.push_str(suffix);
        events.push(ModelEvent::TextDelta(suffix.into()));
    }
    events
}

fn finish_response_tool(
    index: usize,
    item: &Value,
    tools: &mut ResponseTools,
) -> Result<Vec<ModelEvent>> {
    let snapshot = super::openai_tool_arguments(item.get("arguments"))?;
    let arguments = snapshot.map_or(ResponseToolArguments::None, ResponseToolArguments::Snapshot);
    update_response_tool(index, item, arguments, true, tools)
}

fn update_response_tool(
    index: usize,
    source: &Value,
    arguments: ResponseToolArguments<'_>,
    done: bool,
    tools: &mut ResponseTools,
) -> Result<Vec<ModelEvent>> {
    if tools.non_tools.contains(&index) {
        return Err(changed_item_type());
    }
    let tool = tools.calls.entry(index).or_default();
    // Argument events identify the output item by item_id. The function
    // item itself carries id, distinct from the call_id used for replay.
    let (item, item_id) = if source.get("type").and_then(Value::as_str) == Some("function_call") {
        (source, source.get("id"))
    } else {
        (&Value::Null, source.get("item_id"))
    };
    let item_id = super::openai_tool_identity("item_id", item_id)?;
    if let Some(id) = item_id.filter(|_| tool.item_id.is_none()) {
        if tools.non_tool_ids.contains(id) {
            return Err(changed_item_type());
        }
        if *tools.item_indices.entry(id.to_owned()).or_insert(index) != index {
            return Err(Error::Provider(
                "OpenAI Responses conflicting tool item_id across output indices".into(),
            ));
        }
    }
    for (key, incoming, slot) in [
        ("item_id", item_id, &mut tool.item_id),
        (
            "call_id",
            super::openai_tool_identity("call_id", item.get("call_id"))?,
            &mut tool.call_id,
        ),
        (
            "name",
            super::openai_tool_identity("name", item.get("name"))?,
            &mut tool.name,
        ),
    ] {
        if let Some(value) = incoming {
            if value.trim().is_empty() || slot.as_deref().is_some_and(|old| old != value) {
                return Err(Error::Provider(format!(
                    "OpenAI Responses invalid or conflicting tool {key}"
                )));
            }
            slot.get_or_insert_with(|| value.into());
        }
    }
    match arguments {
        ResponseToolArguments::None => {}
        ResponseToolArguments::Delta(delta) if tool.arguments_done && !delta.is_empty() => {
            return Err(Error::Provider(
                "OpenAI Responses tool arguments changed after completion".into(),
            ));
        }
        ResponseToolArguments::Delta(delta) => tool.arguments.push_str(delta),
        ResponseToolArguments::Snapshot(snapshot) if snapshot == tool.arguments => {}
        ResponseToolArguments::Snapshot(snapshot)
            if !tool.arguments_done && snapshot.starts_with(&tool.arguments) =>
        {
            tool.arguments.push_str(&snapshot[tool.arguments.len()..]);
        }
        ResponseToolArguments::Snapshot(snapshot)
            if same_argument_tokens(&tool.arguments, snapshot) => {}
        ResponseToolArguments::Snapshot(_) => {
            return Err(Error::Provider(
                "OpenAI Responses final tool arguments do not match streamed arguments".into(),
            ));
        }
    }

    let mut events = Vec::new();
    if !tool.started {
        if let (Some(call_id), Some(name)) = (&tool.call_id, &tool.name) {
            tool.started = true;
            events.push(ModelEvent::ToolCallStart {
                index,
                call_id: call_id.clone(),
                name: name.clone(),
            });
        }
    }
    if tool.started && tool.emitted_arguments < tool.arguments.len() {
        let delta = tool.arguments[tool.emitted_arguments..].to_string();
        tool.emitted_arguments = tool.arguments.len();
        events.push(ModelEvent::ToolCallArgumentsDelta { index, delta });
    }
    tool.arguments_done |= done;
    if done && !tool.ended && (tool.started || !item.is_null()) {
        tool.validate_completion()?;
        tool.ended = true;
        events.push(ModelEvent::ToolCallEnd { index });
    }
    Ok(events)
}

fn apply_model(body: &mut Value, model: &crate::model::ModelSpec) -> Result<()> {
    let object = body
        .as_object_mut()
        .ok_or_else(|| Error::Provider("OpenAI Responses request body is not an object".into()))?;
    if model.reasoning.enabled || model.reasoning.effort.is_some() {
        let mut reasoning = Map::new();
        reasoning.insert("summary".into(), json!("auto"));
        if let Some(effort) = &model.reasoning.effort {
            reasoning.insert("effort".into(), json!(effort));
        }
        object.insert("reasoning".into(), Value::Object(reasoning));
    }
    if model.latency == ModelLatency::Fast {
        object.insert("service_tier".into(), json!("fast"));
    }
    Ok(())
}

fn responses_input(messages: &[ProjectedMessage]) -> Result<Vec<Value>> {
    let mut input = Vec::new();
    for message in messages {
        match &message.content {
            ProjectedContent::Parts(parts) => {
                push_responses_parts(&mut input, &message.role, parts)?
            }
            ProjectedContent::ToolResult(result) => {
                let output = if result.provider_parts.is_empty() {
                    Value::String(result.content.clone())
                } else {
                    Value::Array(responses_content(&result.provider_parts, "input_text")?)
                };
                input.push(json!({
                    "type": "function_call_output",
                    "call_id": result.call_id,
                    "output": output,
                }));
            }
            ProjectedContent::Assistant {
                text,
                replay_state,
                calls,
                ..
            } => {
                if let Some(state) = replay_state
                    .as_ref()
                    .filter(|state| state.provider_kind == "openai_responses")
                {
                    let items = state
                        .value
                        .get("items")
                        .and_then(Value::as_array)
                        .ok_or_else(|| {
                            Error::Protocol("OpenAI Responses replay state is missing items".into())
                        })?;
                    input.extend(
                        items
                            .iter()
                            .map(response_reasoning_input)
                            .collect::<Result<Vec<_>>>()?,
                    );
                }
                push_responses_text(&mut input, &message.role, text);
                for call in calls {
                    input.push(json!({
                        "type": "function_call",
                        "call_id": call.call_id,
                        "name": call.name,
                        "arguments": serde_json::to_string(&call.arguments)?,
                    }));
                }
            }
        }
    }
    Ok(input)
}

fn response_reasoning_input(item: &Value) -> Result<Value> {
    let source = item
        .as_object()
        .filter(|object| object.get("type").and_then(Value::as_str) == Some("reasoning"))
        .ok_or_else(|| {
            Error::Protocol("OpenAI Responses replay state contains a non-reasoning item".into())
        })?;
    let mut projected = Map::new();
    projected.insert("type".into(), json!("reasoning"));
    for field in ["id", "summary", "content", "encrypted_content"] {
        if let Some(value) = source.get(field) {
            projected.insert(field.into(), value.clone());
        }
    }
    Ok(Value::Object(projected))
}

fn push_responses_parts(input: &mut Vec<Value>, role: &Role, parts: &[ContentPart]) -> Result<()> {
    let text_type = if *role == Role::Assistant {
        "output_text"
    } else {
        "input_text"
    };
    let content = responses_content(parts, text_type)?;
    if !content.is_empty() {
        input.push(json!({
            "type":"message",
            "role":role_name(role),
            "content":content,
        }));
    }
    Ok(())
}

fn responses_content(parts: &[ContentPart], text_type: &str) -> Result<Vec<Value>> {
    parts
        .iter()
        .filter_map(|part| match part {
            ContentPart::Text { text } if text.is_empty() => None,
            ContentPart::Text { text } => Some(Ok(json!({"type":text_type, "text":text}))),
            ContentPart::Image { mime_type, data } => Some(Ok(json!({
                "type":"input_image",
                "detail":"auto",
                "image_url":format!("data:{mime_type};base64,{}", STANDARD.encode(data)),
            }))),
        })
        .collect()
}

fn push_responses_text(input: &mut Vec<Value>, role: &Role, text: &str) {
    if text.is_empty() {
        return;
    }
    let content_type = if *role == Role::Assistant {
        "output_text"
    } else {
        "input_text"
    };
    input.push(json!({
        "type": "message",
        "role": role_name(role),
        "content": [{"type": content_type, "text": text}],
    }));
}

fn role_name(role: &Role) -> &'static str {
    match role {
        Role::System => "system",
        Role::User => "user",
        Role::Assistant => "assistant",
        Role::Tool => "tool",
    }
}

fn required_u64(value: &Value, name: &str) -> Result<u64> {
    value
        .get(name)
        .and_then(Value::as_u64)
        .ok_or_else(|| Error::Provider(format!("OpenAI Responses event is missing {name}")))
}

fn response_event_usage(value: &Value) -> Option<Usage> {
    value
        .pointer("/response/usage")
        .map(responses_usage)
        .filter(|usage| *usage != Usage::default())
}

pub(crate) fn responses_usage(value: &Value) -> Usage {
    let input_tokens = value.get("input_tokens").and_then(Value::as_u64);
    Usage {
        input_tokens,
        context_input_tokens: input_tokens,
        output_tokens: value.get("output_tokens").and_then(Value::as_u64),
        total_tokens: value.get("total_tokens").and_then(Value::as_u64),
        cache_read_tokens: value
            .pointer("/input_tokens_details/cached_tokens")
            .and_then(Value::as_u64),
        cache_write_tokens: value
            .pointer("/input_tokens_details/cache_write_tokens")
            .and_then(Value::as_u64),
        reasoning_tokens: value
            .pointer("/output_tokens_details/reasoning_tokens")
            .and_then(Value::as_u64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ProviderReplayState;

    #[test]
    fn explicit_none_reasoning_effort_is_sent_to_openai_responses() {
        let mut body = json!({});
        let mut model = crate::model::ModelSpec::new("gpt-6.3-astra");
        model.reasoning.effort = Some("none".into());

        apply_model(&mut body, &model).expect("model fields apply");

        assert_eq!(body["reasoning"]["effort"], "none");
    }

    #[test]
    fn reasoning_replay_projects_response_items_to_valid_input_items() {
        let messages = [ProjectedMessage {
            message_id: "assistant-1".into(),
            role: Role::Assistant,
            content: ProjectedContent::Assistant {
                text: String::new(),
                thinking: String::new(),
                replay_state: Some(ProviderReplayState {
                    provider_kind: "openai_responses".into(),
                    value: json!({
                        "items": [{
                            "type": "reasoning",
                            "id": "item-1",
                            "status": "completed",
                            "summary": [{"type": "summary_text", "text": "why"}],
                            "content": [],
                            "encrypted_content": "opaque",
                            "output_only": true
                        }]
                    }),
                }),
                calls: Vec::new(),
            },
        }];

        assert_eq!(
            responses_input(&messages).unwrap(),
            vec![json!({
                "type": "reasoning",
                "id": "item-1",
                "summary": [{"type": "summary_text", "text": "why"}],
                "content": [],
                "encrypted_content": "opaque"
            })]
        );
    }

    #[test]
    fn image_input_contains_required_detail_for_strict_responses_servers() {
        let content = responses_content(
            &[ContentPart::Image {
                mime_type: "image/png".into(),
                data: vec![0x89, 0x50, 0x4e, 0x47],
            }],
            "input_text",
        )
        .unwrap();
        assert_eq!(
            content,
            vec![json!({
                "type": "input_image",
                "detail": "auto",
                "image_url": "data:image/png;base64,iVBORw=="
            })]
        );
    }

    #[test]
    fn image_detail_survives_history_projection() {
        let messages = [ProjectedMessage {
            message_id: "user-image".into(),
            role: Role::User,
            content: ProjectedContent::Parts(vec![ContentPart::Image {
                mime_type: "image/jpeg".into(),
                data: vec![0xff, 0xd8, 0xff],
            }]),
        }];
        let input = responses_input(&messages).unwrap();
        assert_eq!(input[0]["content"][0]["type"], "input_image");
        assert_eq!(input[0]["content"][0]["detail"], "auto");
        assert_eq!(
            input[0]["content"][0]["image_url"],
            "data:image/jpeg;base64,/9j/"
        );
    }
}
