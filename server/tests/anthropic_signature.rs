//! Checks signed thinking through HTTP streaming, Cursor checkpoints and replay.
use std::time::Duration;

use axum::{http::header, routing::post, Json, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    cursor::checkpoint::messages::{decode, stable_messages},
    model::{
        project_messages, CanonicalMessage, MessageContent, ModelInvocation, ModelRequest,
        ModelSpec, Origin, PromptSpec, ProviderReplayState, Role, ToolCallContent,
        ToolResultContent,
    },
    provider::{AnthropicProvider, Provider},
    run::{consume_model_cycle, ModelCycleResult},
};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

struct Mock {
    provider: AnthropicProvider,
    requests: tokio::sync::mpsc::UnboundedReceiver<Value>,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn mock(events: Vec<Value>) -> Mock {
    let sse = events
        .iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect::<String>();
    let (sender, requests) = tokio::sync::mpsc::unbounded_channel();
    let app = Router::new().route(
        "/v1/messages",
        post(move |Json(body): Json<Value>| {
            let sse = sse.clone();
            let sender = sender.clone();
            async move {
                sender.send(body).unwrap();
                ([(header::CONTENT_TYPE, "text/event-stream")], sse)
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Mock {
        provider: AnthropicProvider::new(
            reqwest::Client::builder().no_proxy().build().unwrap(),
            ProviderConfig {
                kind: ProviderKind::Anthropic,
                request_url: format!("http://{address}/v1/messages"),
                api_key: "test-only".into(),
                custom_headers: Default::default(),
                max_output_tokens: None,
                request_timeout: Duration::from_secs(5),
                allowed_body_fields: None,
            },
        ),
        requests,
        server,
    }
}

fn thinking(index: usize, text: &str, signatures: &[&str]) -> Vec<Value> {
    let mut events = vec![
        json!({"type":"content_block_start","index":index,"content_block":{"type":"thinking","thinking":""}}),
        json!({"type":"content_block_delta","index":index,"delta":{"type":"thinking_delta","thinking":text}}),
    ];
    for signature in signatures {
        events.push(json!({"type":"content_block_delta","index":index,"delta":{"type":"signature_delta","signature":signature}}));
    }
    events.push(json!({"type":"content_block_stop","index":index}));
    events
}

fn finish(mut events: Vec<Value>, terminal: bool) -> Vec<Value> {
    events.extend([
        json!({"type":"content_block_start","index":10,"content_block":{"type":"text","text":""}}),
        json!({"type":"content_block_delta","index":10,"delta":{"type":"text_delta","text":"answer"}}),
        json!({"type":"content_block_stop","index":10}),
        json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}}),
    ]);
    if terminal {
        events.push(json!({"type":"message_stop"}));
    }
    events
}

async fn call(mock: &mut Mock, messages: &[CanonicalMessage]) -> (ModelCycleResult, Value) {
    let mut model = ModelSpec::new("test-claude");
    model.reasoning.enabled = true;
    let invocation = ModelInvocation {
        require_explicit_completion: false,
        call_state: Default::default(),
        call_id: "signature-call".into(),
        run_id: "signature-run".into(),
        conversation_id: "signature-conversation".into(),
        prompt_cache_enabled: true,
        provider_call_index: 0,
        request: ModelRequest {
            prompt: PromptSpec {
                instructions: "test".into(),
                tools: vec![],
            },
            model,
            history: project_messages(messages).unwrap(),
        },
    };
    let cancellation = CancellationToken::new();
    let (sender, _receiver) = tokio::sync::mpsc::channel(64);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        consume_model_cycle(
            mock.provider.stream(invocation, cancellation.clone()),
            &sender,
            &cancellation,
            &Default::default(),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    (result, mock.requests.try_recv().unwrap())
}

fn assistant(state: Option<ProviderReplayState>, thinking: &str) -> CanonicalMessage {
    CanonicalMessage {
        message_id: "assistant".into(),
        role: Role::Assistant,
        origin: Origin::Assistant,
        runtime_event_id: None,
        content: MessageContent::Assistant {
            text: "answer".into(),
            thinking: thinking.into(),
            tool_round_id: None,
            replay_state: state,
            tool_calls: vec![],
        },
    }
}

fn round_trip(message: CanonicalMessage) -> CanonicalMessage {
    let encoded = stable_messages("", std::slice::from_ref(&message), "test-claude").unwrap();
    let recovered = decode(&encoded[0], message.message_id.clone()).unwrap();
    assert_eq!(recovered, message);
    recovered
}

#[tokio::test]
async fn streamed_signature_survives_checkpoint_and_next_http_request() {
    for terminal in [true, false] {
        let mut mock = mock(finish(
            thinking(0, "reasoning", &["sig+/", "=opaque"]),
            terminal,
        ))
        .await;
        let (cycle, _) = call(&mut mock, &[]).await;
        assert_eq!(cycle.reasoning, "reasoning");
        let recovered = round_trip(assistant(cycle.replay_state, &cycle.reasoning));
        let (_, body) = call(&mut mock, &[recovered]).await;
        assert_eq!(
            body["messages"][0]["content"],
            json!([
                {"type":"thinking","thinking":"reasoning","signature":"sig+/=opaque"},
                {"type":"text","text":"answer"},
            ])
        );
    }
}

#[tokio::test]
async fn unsigned_thinking_is_displayable_but_never_replayed_as_anthropic_thinking() {
    let mut mock = mock(finish(thinking(0, "unsigned", &[]), true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    assert_eq!(cycle.reasoning, "unsigned");
    assert!(cycle.replay_state.is_none());
    let recovered = round_trip(assistant(cycle.replay_state, &cycle.reasoning));
    let (_, body) = call(&mut mock, &[recovered]).await;
    assert_eq!(
        body["messages"][0]["content"],
        json!([{"type":"text","text":"answer"}])
    );
}

#[tokio::test]
async fn signed_block_start_survives_inline_and_split_frames() {
    let first = json!({"type":"thinking","thinking":"first","signature":"sig-1"});
    let events = vec![
        json!({"type":"content_block_start","index":0,"content_block":first}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"content_block_start","index":1,
               "content_block":{"type":"thinking","thinking":"sec","signature":"sig-"}}),
        json!({"type":"content_block_delta","index":1,
               "delta":{"type":"thinking_delta","thinking":"ond"}}),
        json!({"type":"content_block_delta","index":1,
               "delta":{"type":"signature_delta","signature":"2"}}),
        json!({"type":"content_block_stop","index":1}),
    ];
    let mut mock = mock(finish(events, true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    assert_eq!(cycle.reasoning, "firstsecond");
    let recovered = round_trip(assistant(cycle.replay_state, &cycle.reasoning));
    let (_, body) = call(&mut mock, &[recovered]).await;
    assert_eq!(
        body["messages"][0]["content"],
        json!([
            first,
            {"type":"thinking","thinking":"second","signature":"sig-2"},
            {"type":"text","text":"answer"}
        ])
    );
}

#[tokio::test]
async fn late_block_close_does_not_reorder_signed_and_redacted_thinking() {
    let mut events = thinking(0, "first", &["sig-1"]);
    events.pop();
    let redacted = json!({"type":"redacted_thinking","data":"opaque"});
    events.extend([
        json!({"type":"content_block_start","index":1,"content_block":redacted}),
        json!({"type":"content_block_stop","index":1}),
    ]);
    events.extend(thinking(2, "last", &["sig-2"]));
    let mut mock = mock(finish(events, true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    let recovered = round_trip(assistant(cycle.replay_state, &cycle.reasoning));
    let (_, body) = call(&mut mock, &[recovered]).await;
    assert_eq!(
        body["messages"][0]["content"],
        json!([
            {"type":"thinking","thinking":"first","signature":"sig-1"},
            redacted,
            {"type":"thinking","thinking":"last","signature":"sig-2"},
            {"type":"text","text":"answer"}
        ])
    );
}

#[tokio::test]
async fn multiple_signed_and_redacted_blocks_remain_in_order() {
    let redacted = json!({"type":"redacted_thinking","data":"opaque-redacted-data"});
    let mut events = thinking(0, "first", &["signature-1"]);
    events.extend([
        json!({"type":"content_block_start","index":1,"content_block":redacted}),
        json!({"type":"content_block_stop","index":1}),
    ]);
    events.extend(thinking(2, "second", &["signature-2"]));
    let mut mock = mock(finish(events, true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    let recovered = round_trip(assistant(cycle.replay_state, &cycle.reasoning));
    let (_, body) = call(&mut mock, &[recovered]).await;
    assert_eq!(
        body["messages"][0]["content"],
        json!([
            {"type":"thinking","thinking":"first","signature":"signature-1"},
            redacted,
            {"type":"thinking","thinking":"second","signature":"signature-2"},
            {"type":"text","text":"answer"},
        ])
    );
}

#[tokio::test]
async fn terminal_closes_a_signed_thinking_block_without_block_stop() {
    for terminal in [true, false] {
        let mut events = thinking(0, "reasoning", &["sig"]);
        events.pop();
        events.push(json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}}));
        if terminal {
            events.push(json!({"type":"message_stop"}));
        }
        let mut mock = mock(events).await;
        let (cycle, _) = call(&mut mock, &[]).await;
        assert_eq!(
            cycle.replay_state.unwrap().value,
            json!({"blocks":[
                {"type":"thinking","thinking":"reasoning","signature":"sig"}
            ]})
        );
    }
}

#[tokio::test]
async fn foreign_provider_reasoning_is_not_sent_as_unsigned_anthropic_thinking() {
    let mut mock = mock(finish(vec![], true)).await;
    for kind in ["cursor_opaque", "openai_chat", "openai_responses"] {
        let state = ProviderReplayState {
            provider_kind: kind.into(),
            value: json!({"blocks":[{"type":"thinking","thinking":"foreign"}]}),
        };
        let message = assistant(Some(state), "foreign");
        let (_, body) = call(&mut mock, &[message]).await;
        assert_eq!(
            body["messages"][0]["content"],
            json!([{"type":"text","text":"answer"}])
        );
    }
}

#[tokio::test]
async fn signed_thinking_is_preserved_before_tools_and_across_followup_turns() {
    let mut events = thinking(0, "first", &["sig-1"]);
    events.extend(thinking(1, "second", &["sig-2"]));
    let mut mock = mock(finish(events, true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    let mut message = assistant(cycle.replay_state, &cycle.reasoning);
    if let MessageContent::Assistant { tool_calls, .. } = &mut message.content {
        tool_calls.push(ToolCallContent {
            index: 1,
            call_id: "tool-1".into(),
            name: "Read".into(),
            arguments: json!({"path":"test.txt"}),
        });
    }
    let encoded = stable_messages("", &[message], "test-claude").unwrap();
    let recovered = decode(&encoded[0], "assistant".into()).unwrap();
    let mut history = vec![recovered, tool_result("tool-1")];
    let (_, first) = call(&mut mock, &history).await;
    assert_eq!(
        first["messages"][0]["content"].as_array().unwrap()[..2],
        [
            json!({"type":"thinking","thinking":"first","signature":"sig-1"}),
            json!({"type":"thinking","thinking":"second","signature":"sig-2"}),
        ]
    );
    assert_eq!(first["messages"][0]["content"][3]["type"], "tool_use");
    assert_eq!(first["messages"][1]["content"][0]["tool_use_id"], "tool-1");
    let mut next_assistant = assistant(None, "");
    next_assistant.message_id = "assistant-next".into();
    history.push(next_assistant);
    history.push(CanonicalMessage::text(
        "followup",
        Role::User,
        Origin::User,
        "continue",
    ));
    let (_, next) = call(&mut mock, &history).await;
    assert_eq!(first["messages"][0], next["messages"][0]);
}

fn tool_result(id: &str) -> CanonicalMessage {
    CanonicalMessage {
        message_id: format!("result-{id}"),
        role: Role::Tool,
        origin: Origin::Tool,
        runtime_event_id: None,
        content: MessageContent::ToolResult(ToolResultContent {
            call_id: id.into(),
            name: "Read".into(),
            content: "file text".into(),
            is_error: false,
            image: None,
            provider_parts: vec![],
        }),
    }
}

#[tokio::test]
async fn interleaved_blocks_survive_tools_checkpoint_retry_and_followup() {
    let blocks = json!([
        {"type":"thinking","thinking":"first","signature":"sig-1"},
        {"type":"text","text":"开始🌏"},
        {"type":"tool_use","id":"a","name":"Read","input":{"path":"a"}},
        {"type":"redacted_thinking","data":"opaque"},
        {"type":"thinking","thinking":"second","signature":"sig-2"},
        {"type":"text","text":"继续"},
        {"type":"tool_use","id":"b","name":"Read","input":{"path":"b"}}
    ]);
    for terminal in [true, false] {
        let mut events = Vec::new();
        for (index, mut block) in blocks.as_array().unwrap().iter().cloned().enumerate() {
            if index == 1 {
                block["text"] = json!("开始");
            }
            events.push(json!({"type":"content_block_start","index":index,"content_block":block}));
            if index == 1 {
                events.push(json!({"type":"content_block_delta","index":index,
                    "delta":{"type":"text_delta","text":"🌏"}}));
            }
            events.push(json!({"type":"content_block_stop","index":index}));
        }
        events.push(json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}));
        if terminal {
            events.push(json!({"type":"message_stop"}));
        }
        let mut mock = mock(events).await;
        let (cycle, _) = call(&mut mock, &[]).await;
        assert_eq!(cycle.text, "开始🌏继续");
        let mut message = assistant(cycle.replay_state, &cycle.reasoning);
        if let MessageContent::Assistant {
            text, tool_calls, ..
        } = &mut message.content
        {
            *text = cycle.text;
            tool_calls.extend(cycle.calls.into_iter().map(|c| ToolCallContent {
                index: c.index,
                call_id: c.call_id,
                name: c.name,
                arguments: c.arguments,
            }));
        }
        let encoded = stable_messages("", &[message], "test-claude").unwrap();
        let recovered = decode(&encoded[0], "assistant".into()).unwrap();
        let mut history = vec![recovered, tool_result("b"), tool_result("a")];
        let (_, first) = call(&mut mock, &history).await;
        assert_eq!(first["messages"][0]["content"], blocks);
        let (_, retry) = call(&mut mock, &history).await;
        assert_eq!(first, retry);
        history.push(assistant(None, ""));
        history.push(CanonicalMessage::text(
            "next",
            Role::User,
            Origin::User,
            "continue",
        ));
        let (_, next) = call(&mut mock, &history).await;
        assert_eq!(next["messages"][0], first["messages"][0]);
        assert_eq!(next["system"], first["system"]);
    }
}

#[tokio::test]
async fn incomplete_or_unrelated_checkpoint_blocks_are_never_forwarded() {
    let valid = json!({"type":"thinking","thinking":"","signature":"opaque"});
    let state = ProviderReplayState {
        provider_kind: "anthropic".into(),
        value: json!({"blocks":[
            {"type":"thinking","thinking":"unsigned"},
            {"type":"thinking","thinking":"invalid","signature":null},
            {"type":"thinking","thinking":"blank","signature":"  "},
            {"type":"thinking","signature":"missing-text"},
            {"type":"redacted_thinking","data":""},
            {"type":"tool_use","id":"extra","name":"Read","input":{}},
            valid
        ]}),
    };
    let mut mock = mock(finish(vec![], true)).await;
    let recovered = round_trip(assistant(Some(state), "display"));
    let (_, body) = call(&mut mock, &[recovered]).await;
    assert_eq!(
        body["messages"][0]["content"],
        json!([valid,{"type":"text","text":"answer"}])
    );
}

#[tokio::test]
async fn blank_signature_and_redaction_never_create_replay_state() {
    let mut events = thinking(0, "visible", &[" ", " "]);
    events.push(json!({"type":"content_block_start","index":1,
                       "content_block":{"type":"redacted_thinking","data":"  "}}));
    let mut mock = mock(finish(events, true)).await;
    let (cycle, _) = call(&mut mock, &[]).await;
    assert_eq!(cycle.reasoning, "visible");
    assert_eq!(cycle.replay_state, None);
}

#[tokio::test]
async fn failed_tool_results_keep_error_status_with_text_and_images() {
    use cursor_server::model::ContentPart;
    let mut mock = mock(finish(vec![], true)).await;
    let mut message = assistant(None, "");
    if let MessageContent::Assistant { tool_calls, .. } = &mut message.content {
        for (index, id) in ["ok", "failed"].into_iter().enumerate() {
            tool_calls.push(ToolCallContent {
                index,
                call_id: id.into(),
                name: "Read".into(),
                arguments: json!({"path":id}),
            });
        }
    }
    let mut failed = tool_result("failed");
    if let MessageContent::ToolResult(result) = &mut failed.content {
        result.is_error = true;
        result.content = "read failed".into();
    }
    let mut history = vec![message, tool_result("ok"), round_trip(failed)];
    for image in [false, true] {
        if image {
            if let MessageContent::ToolResult(result) = &mut history[2].content {
                result.provider_parts = vec![
                    ContentPart::Text {
                        text: result.content.clone(),
                    },
                    ContentPart::Image {
                        mime_type: "image/png".into(),
                        data: vec![1, 2, 3],
                    },
                ];
            }
        }
        let (_, request) = call(&mut mock, &history).await;
        let results = &request["messages"][1]["content"];
        assert!(results[0].get("is_error").is_none());
        assert_eq!(results[1]["tool_use_id"], "failed");
        assert_eq!(results[1]["is_error"], true);
        assert_eq!(results[1]["cache_control"]["type"], "ephemeral");
        if image {
            assert_eq!(results[1]["content"][0]["text"], "read failed");
            assert_eq!(results[1]["content"][1]["source"]["data"], "AQID");
        } else {
            assert_eq!(results[1]["content"], "read failed");
        }
    }
}
