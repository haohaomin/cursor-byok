//! Tests model connectivity through the control service over HTTP/SSE and WebSocket.
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/proxy.rs"]
mod proxy;

use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cursor_server::{
    control::ControlService,
    model::{
        CanonicalMessage, ContentPart, ConversationId, MessageContent, ModelConfigInput, ModelSpec,
        ModelType, Origin, PreparedRun, PromptSpec, Role, RunAction, RunId, RunKind,
        ToolCallContent, ToolImageReference, ToolResultContent, OPENAI_CHAT_ENDPOINT,
        OPENAI_RESPONSES_ENDPOINT,
    },
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
    provider::ProviderRouter,
    run::{self, RunEngine, RunEvent, RunOutcome},
    store::BlobId,
};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

fn model_input() -> ModelConfigInput {
    ModelConfigInput {
        sort_order: 0,
        display_name: "Example".into(),
        group_name: Some("work".into()),
        model_type: ModelType::OpenAi,
        base_url: "https://example.com/v1".into(),
        use_full_url: false,
        api_key: "upstream".into(),
        tooltip_data: "test".into(),
        model_id: "qwen/model".into(),
        reasoning_effort: None,
        openai_endpoint: OPENAI_RESPONSES_ENDPOINT.into(),
        openai_extra_params_enabled: false,
        openai_extra_params: json!({}),
        custom_headers_enabled: false,
        strip_images: false,
        custom_headers: json!({}),
        anthropic_extra_params_enabled: false,
        anthropic_extra_params: json!({}),
        context_window_tokens: None,
        max_completion_tokens: None,
        anthropic_max_tokens: None,
        anthropic_thinking_effort: None,
        thinking_budget_tokens: None,
        system_prompt: Default::default(),
    }
}

#[tokio::test]
async fn connectivity_accepts_provider_requiring_nonempty_instructions() {
    check_connectivity(true).await;
}

#[tokio::test]
async fn connectivity_accepts_provider_allowing_empty_instructions() {
    check_connectivity(false).await;
}

#[tokio::test]
async fn connectivity_omits_cache_key_for_gpt_model() {
    for endpoint in [OPENAI_RESPONSES_ENDPOINT, OPENAI_CHAT_ENDPOINT] {
        check_connectivity_model(true, "gpt-test", endpoint).await;
    }
}

#[tokio::test]
async fn websocket_connectivity_sends_instructions_and_an_independent_user_prompt() {
    use futures_util::{SinkExt, StreamExt};
    use hudsucker::tokio_tungstenite::{accept_async, tungstenite::Message};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (_directory, store) = fixtures::temp_store().await;
    let mut input = model_input();
    input.base_url = format!("ws://{}", listener.local_addr().unwrap());
    input.model_id = "gpt-test".into();
    let model = store.create_model(&input).await.unwrap();
    let control = connectivity_control(store);
    let peer = async {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = accept_async(tcp).await.unwrap();
        let message = socket.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
        assert_eq!(frame["type"], "response.create");
        assert_eq!(frame["model"], "gpt-test");
        assert!(frame["instructions"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty()));
        let messages = frame["input"].as_array().unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[0]["content"][0]["text"], EXPECTED_PROMPT);
        for field in [
            "tools",
            "prompt_cache_key",
            "previous_response_id",
            "stream",
        ] {
            assert!(frame.get(field).is_none(), "unexpected {field}");
        }
        for event in [
            json!({"type":"response.created","response":{"id":"resp_test","status":"in_progress"}}),
            json!({"type":"response.completed","response":{"id":"resp_test","status":"completed",
                "output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"1 2 3"}]}],
                "usage":{"input_tokens":25,"output_tokens":3}}}),
        ] {
            socket
                .send(Message::Text(event.to_string().into()))
                .await
                .unwrap();
        }
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(
            control.test_model(&model.model_hash, "ws-connectivity"),
            peer
        )
    })
    .await
    .unwrap();
    let result = result.unwrap();
    assert_eq!(result.output, "1 2 3");
    assert_eq!(result.output_tokens, 3);
    assert!(!result.tokens_estimated);
    assert!(result.first_valid_response_ms.is_some());
}

#[tokio::test]
async fn connectivity_output_usage_distinguishes_reported_zero_from_missing() {
    for (raw_count, estimated) in [
        (Some(json!(0)), false),
        (None, true),
        (Some(json!("not-a-count")), true),
    ] {
        let mut usage = json!({"input_tokens": 19});
        if let Some(count) = raw_count {
            usage["output_tokens"] = count;
        }
        let events = [
            usage_fixture_event(
                "response.output_text.delta",
                json!({"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "delta": " "}),
            ),
            usage_fixture_event(
                "response.completed",
                json!({"type": "response.completed", "response": {"status": "completed", "output": [], "usage": usage}}),
            ),
        ]
        .concat();
        let result =
            check_output_usage_fixture(ModelType::OpenAi, OPENAI_RESPONSES_ENDPOINT, events).await;
        assert_eq!(result.output, "");
        assert_eq!(result.output_tokens, 0);
        assert_eq!(result.tokens_estimated, estimated);
    }
}

#[tokio::test]
async fn connectivity_output_usage_preserves_estimate_after_anthropic_provisional_zero() {
    for final_measurement in [None, Some(17_u64)] {
        let mut events = [
            usage_fixture_event(
                "message_start",
                json!({"type": "message_start", "message": {"usage": {"input_tokens": 11, "output_tokens": 0}}}),
            ),
            usage_fixture_event(
                "content_block_start",
                json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            ),
            usage_fixture_event(
                "content_block_delta",
                json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "This is a normal response"}}),
            ),
            usage_fixture_event(
                "content_block_stop",
                json!({"type": "content_block_stop", "index": 0}),
            ),
        ]
        .concat();
        if let Some(count) = final_measurement {
            events.push_str(&usage_fixture_event(
                "message_delta",
                json!({"type": "message_delta", "delta": {}, "usage": {"output_tokens": count}}),
            ));
        }
        let trailer_usage = if final_measurement.is_some() {
            json!({"output_tokens": "not-a-count"})
        } else {
            json!({})
        };
        events.push_str(&usage_fixture_event(
            "message_delta",
            json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": trailer_usage}),
        ));
        events.push_str(&usage_fixture_event(
            "message_stop",
            json!({"type": "message_stop"}),
        ));
        let result = check_output_usage_fixture(ModelType::Anthropic, "/v1/messages", events).await;
        assert_eq!(result.output, "This is a normal response");
        assert_eq!(result.output_tokens, final_measurement.unwrap_or(5));
        assert_eq!(result.tokens_estimated, final_measurement.is_none());
    }
}

fn usage_fixture_event(kind: &str, data: Value) -> String {
    format!("event: {kind}\ndata: {data}\n\n")
}

async fn check_output_usage_fixture(
    model_type: ModelType,
    endpoint: &'static str,
    events: String,
) -> cursor_server::control::ModelConnectivityResult {
    let app = Router::new().route(
        endpoint,
        post(move || {
            let events = events.clone();
            async move { ([("content-type", "text/event-stream")], events) }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let mut input = model_input();
    input.base_url = format!("http://{address}{endpoint}");
    input.use_full_url = true;
    input.model_type = model_type;
    let model = store.create_model(&input).await.unwrap();
    let result = connectivity_control(store)
        .test_model(&model.model_hash, "connectivity-output-usage")
        .await;
    server.abort();
    result.expect("the synthetic provider response should complete")
}

#[tokio::test]
async fn text_only_anthropic_requests_strip_images_from_replayed_history() {
    replay_images(true, false).await;
}

#[tokio::test]
async fn text_only_anthropic_skips_loading_missing_tool_image() {
    replay_images(true, true).await;
}

#[tokio::test]
async fn vision_anthropic_receives_user_and_tool_images() {
    replay_images(false, false).await;
}

async fn replay_images(strip_images: bool, missing: bool) {
    let (requests, mut captured) = tokio::sync::mpsc::unbounded_channel();
    let app = Router::new().route(
        "/v1/messages",
        post(move |Json(body): Json<Value>| {
            let requests = requests.clone();
            async move {
                requests.send(body).unwrap();
                (
                    [("content-type", "text/event-stream")],
                    concat!(
                        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n",
                        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"ok\"}}\n\n",
                        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}\n\n",
                        "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\n",
                        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                    ),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let config: ModelConfigInput = serde_json::from_value(json!({
        "display_name":"Text only", "type":"anthropic", "base_url":format!("http://{address}/v1/messages"),
        "use_full_url":true, "api_key":"isolated-test-key", "tooltip_data":"strip replayed images",
        "model_id":"test-model", "strip_images":strip_images
    }))
    .unwrap();
    let model = store.create_model(&config).await.unwrap();
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        PluginRuntime::managed().unwrap(),
        "0.1.0".into(),
    )
    .unwrap();
    let provider = ProviderRouter::new(
        store.clone(),
        plugins,
        NetworkClients::new(store.clone()),
        Duration::from_secs(5),
        Duration::from_secs(5),
    );
    let image = b"REPLAYED_TOOL_IMAGE";
    let blob = if missing {
        BlobId::digest(image)
    } else {
        store.put_blob(image, &[]).await.unwrap()
    };
    let history = vec![
        CanonicalMessage::parts(
            "earlier-image-turn",
            Role::User,
            Origin::User,
            vec![
                ContentPart::Text {
                    text: "OLD_TURN_TEXT".into(),
                },
                ContentPart::Image {
                    mime_type: "image/png".into(),
                    data: b"REPLAYED_IMAGE_BYTES".to_vec(),
                },
            ],
        ),
        CanonicalMessage {
            message_id: "call".into(),
            role: Role::Assistant,
            origin: Origin::Assistant,
            content: MessageContent::Assistant {
                text: String::new(),
                thinking: String::new(),
                tool_round_id: None,
                replay_state: None,
                tool_calls: vec![ToolCallContent {
                    index: 0,
                    call_id: "read-1".into(),
                    name: "Read".into(),
                    arguments: json!({"path":"test.png"}),
                }],
            },
            runtime_event_id: None,
        },
        CanonicalMessage {
            message_id: "result".into(),
            role: Role::Tool,
            origin: Origin::Tool,
            content: MessageContent::ToolResult(ToolResultContent {
                call_id: "read-1".into(),
                name: "Read".into(),
                is_error: false,
                content: "TOOL_RESULT_TEXT".into(),
                image: Some(cursor_server::model::ToolResultMedia::File(
                    ToolImageReference {
                        blob_id: blob.to_base64(),
                        mime_type: "image/png".into(),
                        path: "test.png".into(),
                    },
                )),
                provider_parts: Vec::new(),
            }),
            runtime_event_id: None,
        },
        fixtures::user("current-text-turn", "CURRENT_TURN_TEXT"),
    ];
    let conversation = ConversationId::new("strip-images-conversation");
    let base = store
        .import_checkpoint(&conversation, &history)
        .await
        .unwrap();
    let prepared = PreparedRun {
        run_id: RunId::new("strip-images-run"),
        cursor_request_id: None,
        conversation_id: conversation.clone(),
        kind: RunKind::Root,
        model: ModelSpec::new(model.model_hash),
        prompt: PromptSpec {
            instructions: "testing replay".into(),
            tools: Vec::new(),
        },
        initial_messages: Vec::new(),
        action: RunAction::Resume {
            pending_tool_round: None,
        },
        base_checkpoint_id: base,
    };
    let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
    let engine = RunEngine::new(store.clone(), Arc::new(provider), None);
    let cancel = handle.cancellation();
    let task = tokio::spawn(async move { engine.run(prepared, port, cancel).await });
    while let Some(event) = session.events.recv().await {
        match event {
            RunEvent::MessagesCommitted(commit) => commit.barrier.complete(Ok(())),
            RunEvent::Ended(_) => break,
            _ => {}
        }
    }
    server.abort();
    assert_eq!(task.await.unwrap(), RunOutcome::Completed);
    let request = captured.recv().await.unwrap();
    let body = serde_json::to_string(&request).unwrap();
    assert!(body.contains("OLD_TURN_TEXT"));
    assert!(body.contains("CURRENT_TURN_TEXT"));
    assert!(body.contains("TOOL_RESULT_TEXT"));
    assert!(body.contains(r#""tool_use_id":"read-1""#));
    assert_eq!(
        body.matches(r#""type":"image""#).count(),
        if strip_images { 0 } else { 2 }
    );
    use base64::{engine::general_purpose::STANDARD, Engine};
    for bytes in [image.as_slice(), b"REPLAYED_IMAGE_BYTES"] {
        assert_eq!(body.contains(&STANDARD.encode(bytes)), !strip_images);
    }
    assert!(store
        .load_current_messages(&conversation)
        .await
        .unwrap()
        .starts_with(&history));
}

const EXPECTED_PROMPT: &str = "Output the numbers 1 through 120 separated by a single space. No commas, no newlines, no explanation.";

async fn check_connectivity(require_instructions: bool) {
    check_connectivity_model(
        require_instructions,
        "qwen/model",
        OPENAI_RESPONSES_ENDPOINT,
    )
    .await;
}

async fn check_connectivity_model(
    require_instructions: bool,
    model_id: &str,
    endpoint: &'static str,
) {
    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    let requests = captured.clone();
    let output = (1..=120)
        .map(|n| n.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    let expected = output.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().route(endpoint, post(move |Json(body): Json<Value>| {
        let requests = requests.clone();
        let output = output.clone();
        async move {
            requests.lock().unwrap().push(body.clone());
            let instructions = if endpoint == OPENAI_CHAT_ENDPOINT {
                body.pointer("/messages/0/content").and_then(Value::as_str)
            } else {
                body["instructions"].as_str()
            };
            if require_instructions && instructions.is_none_or(|s| s.trim().is_empty()) {
                return (StatusCode::BAD_REQUEST, Json(json!({"detail":"Instructions are required"}))).into_response();
            }
            if endpoint == OPENAI_CHAT_ENDPOINT {
                let delta = json!({"choices":[{"delta":{"content":output},"finish_reason":null}]});
                let done = json!({"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":25,"completion_tokens":120}});
                return ([("content-type", "text/event-stream")], format!("data: {delta}\n\ndata: {done}\n\ndata: [DONE]\n\n")).into_response();
            }
            let delta = json!({"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":output});
            let done = json!({"type":"response.completed","response":{"output":[],"usage":{"input_tokens":25,"output_tokens":120}}});
            ([("content-type", "text/event-stream")], format!("event: response.output_text.delta\ndata: {delta}\n\nevent: response.completed\ndata: {done}\n\n")).into_response()
        }
    }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let mut input = model_input();
    input.base_url = format!("http://{address}/v1");
    input.model_id = model_id.into();
    input.openai_endpoint = endpoint.into();
    let model = store.create_model(&input).await.unwrap();
    let control = connectivity_control(store.clone());
    let result = control
        .test_model(&model.model_hash, "connectivity-contract")
        .await;
    server.abort();
    let result = result.expect("connectivity request should be accepted and finish successfully");
    assert_eq!(result.output, expected);
    assert_eq!(result.output_tokens, 120);
    assert!(!result.tokens_estimated);
    assert!(result.first_valid_response_ms.is_some());
    let requests = captured.lock().unwrap();
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request["model"], input.model_id);
    assert_eq!(request["stream"], true);
    assert!(request.get("tools").is_none());
    assert!(request.get("prompt_cache_key").is_none());
    if endpoint == OPENAI_CHAT_ENDPOINT {
        let messages = request["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["role"], "system");
        assert_eq!(messages[1]["role"], "user");
        assert_eq!(messages[1]["content"], EXPECTED_PROMPT);
    } else {
        let messages = request["input"].as_array().unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[0]["content"][0]["text"], EXPECTED_PROMPT);
    }
}

fn connectivity_control(store: cursor_server::store::Store) -> ControlService {
    let runtime = PluginRuntime::managed().unwrap();
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        runtime.clone(),
        "0.1.0".into(),
    )
    .unwrap();
    let clients = NetworkClients::new(store.clone());
    let provider = Arc::new(ProviderRouter::new(
        store.clone(),
        plugins.clone(),
        clients.clone(),
        Duration::from_secs(5),
        Duration::from_secs(5),
    ));
    ControlService::new(store, provider, runtime, plugins, clients).unwrap()
}

async fn group_for_test(store: &cursor_server::store::Store, url: &str, name: &str) -> String {
    let mut input = model_input();
    input.base_url = format!("{url}/v1");
    input.model_id = name.into();
    let model = store.create_model(&input).await.unwrap();
    let group = serde_json::from_value(json!({
        "display_name":name, "enabled":true,
        "targets":[{"source":{"type":"api","model_hash":model.model_hash},"enabled":true}]
    }))
    .unwrap();
    store.create_alias(&group).await.unwrap().id
}

fn custom_proxy(port: u16) -> cursor_server::store::ProxySettingsInput {
    cursor_server::store::ProxySettingsInput {
        mode: cursor_server::store::ProxyMode::Custom,
        address: format!("http://127.0.0.1:{port}"),
        auth_enabled: false,
        username: String::new(),
        password: None,
    }
}

#[tokio::test]
async fn first_response_deadline_after_connect_is_independent_of_the_proxy() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let requests = seen.clone();
    let app = Router::new().fallback(move |Json(body): Json<Value>| {
        let requests = requests.clone();
        async move {
            let model = body["model"].as_str().unwrap();
            requests.lock().unwrap().push(model.to_owned());
            if model == "no-headers" {
                std::future::pending::<()>().await;
            }
            axum::body::Body::from_stream(futures_util::stream::pending::<
                Result<String, std::io::Error>,
            >())
        }
    });
    let origin = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let control = connectivity_control(store.clone());
    store
        .set_alias_settings(&cursor_server::alias::AliasSettings {
            first_token_timeout_seconds: 1,
            ..Default::default()
        })
        .await
        .unwrap();
    control.set_proxy_settings(custom_proxy(9)).await.unwrap();
    let slow = group_for_test(&store, &url, "no-headers").await;
    let ok = group_for_test(&store, &url, "200").await;
    // Both candidates use the same client pool at the same time.
    let (a, b) = tokio::join!(
        control.test_model(&slow, "slow"),
        control.test_model(&ok, "ok")
    );
    for result in [a, b] {
        let error = result.unwrap_err().to_string();
        assert!(error.contains("first response timed out"), "{error}");
    }
    control.set_proxy_settings(custom_proxy(10)).await.unwrap();
    for group in [slow, ok] {
        let error = control
            .test_model(&group, "retry")
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("cooling down"), "{error}");
    }
    origin.abort();
    let mut seen = seen.lock().unwrap();
    seen.sort();
    assert_eq!(*seen, ["200", "no-headers"]);
}

#[tokio::test]
async fn first_response_deadline_preserves_retry_after_across_proxy_changes() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().fallback(|| async {
        let body = axum::body::Body::from_stream(futures_util::stream::pending::<
            std::result::Result<String, std::io::Error>,
        >());
        (
            StatusCode::TOO_MANY_REQUESTS,
            [("retry-after", "120")],
            body,
        )
    });
    let origin = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let control = connectivity_control(store.clone());
    let http = group_for_test(&store, &format!("http://{address}"), "limited-http").await;
    let ws = group_for_test(&store, &format!("ws://{address}"), "limited-ws").await;
    store
        .set_alias_settings(&cursor_server::alias::AliasSettings {
            first_token_timeout_seconds: 1,
            transient_seconds: 1,
            rate_limit_seconds: 1,
            ..Default::default()
        })
        .await
        .unwrap();
    control.set_proxy_settings(custom_proxy(9)).await.unwrap();
    let (a, b) = tokio::join!(
        control.test_model(&http, "http"),
        control.test_model(&ws, "ws")
    );
    for result in [a, b] {
        let error = result.unwrap_err().to_string();
        assert!(error.contains("429"), "{error}");
    }
    control.set_proxy_settings(custom_proxy(10)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    for group in [http, ws] {
        let error = control
            .test_model(&group, "after")
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("cooling down"), "{error}");
    }
    origin.abort();
}

#[tokio::test]
async fn truncated_upgrade_body_preserves_retry_after_across_proxy_changes() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (_directory, store) = fixtures::temp_store().await;
    let control = connectivity_control(store.clone());
    let group = group_for_test(&store, &format!("ws://{address}"), "quota").await;
    store
        .set_alias_settings(&cursor_server::alias::AliasSettings {
            transient_seconds: 1,
            rate_limit_seconds: 1,
            ..Default::default()
        })
        .await
        .unwrap();
    control.set_proxy_settings(custom_proxy(9)).await.unwrap();
    let peer = async {
        let (mut tcp, _) = listener.accept().await.unwrap();
        let mut lines = BufReader::new(&mut tcp).lines();
        while !lines.next_line().await.unwrap().unwrap().is_empty() {}
        tcp.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120\r\nContent-Length: 100\r\n\r\nshort")
            .await
            .unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(control.test_model(&group, "before"), peer)
    })
    .await
    .unwrap();
    let error = result.unwrap_err().to_string();
    assert!(error.contains("429"), "{error}");
    drop(listener);
    control.set_proxy_settings(custom_proxy(10)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let error = control
        .test_model(&group, "after")
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("cooling down"), "{error}");
}

#[tokio::test]
async fn proxy_change_preserves_group_cooldowns_from_upstream_responses() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(|Json(body): Json<Value>| async move {
        let code = body["model"].as_str().unwrap().parse::<u16>().unwrap();
        (
            StatusCode::from_u16(code).unwrap(),
            [("retry-after", "120")],
            "upstream refused",
        )
    });
    let origin = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let control = connectivity_control(store.clone());
    // Explicit proxy settings bypass loopback. Replacing the proxy changes the
    // client pool but must not erase a response already received from the API.
    control.set_proxy_settings(custom_proxy(9)).await.unwrap();
    let mut groups = Vec::new();
    for code in ["401", "429", "503"] {
        let id = group_for_test(&store, &url, code).await;
        let error = control.test_model(&id, code).await.unwrap_err().to_string();
        assert!(
            error.contains(code) && error.contains("upstream refused"),
            "{error}"
        );
        groups.push(id);
    }
    control.set_proxy_settings(custom_proxy(10)).await.unwrap();
    for id in groups {
        let error = control
            .test_model(&id, "changed")
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("cooling down"), "{error}");
    }
    origin.abort();
}

#[test]
fn model_group_rechecks_a_failed_connection_when_the_proxy_changes() {
    use proxy::{isolated, set_proxy, REFRESH};
    if !isolated("model_group_rechecks_a_failed_connection_when_the_proxy_changes") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (direct, origin) = connectivity_peer("direct").await;
            let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let proxy = format!("http://{}", closed.local_addr().unwrap());
            drop(closed);
            set_proxy(&proxy, "");
            let (_directory, store) = fixtures::temp_store().await;
            let group = group_for_test(&store, &direct, "connection").await;
            let control = connectivity_control(store);
            let attempt = async |id: &str| control.test_model(&group, id).await;
            let error = attempt("dead-proxy").await.unwrap_err().to_string();
            assert!(error.contains("error sending request"), "{error}");
            let cooling = attempt("still-dead").await.unwrap_err().to_string();
            assert!(cooling.contains("cooling down"), "{cooling}");

            std::env::set_var("ALL_PROXY", &direct);
            tokio::time::sleep(REFRESH).await;
            let cooling = attempt("unused-all-proxy").await.unwrap_err().to_string();
            assert!(cooling.contains("cooling down"), "{cooling}");

            #[cfg(unix)]
            {
                // This input is masked by HTTP_PROXY. The failed route is unchanged.
                std::env::set_var("http_proxy", &direct);
                tokio::time::sleep(REFRESH).await;
                let cooling = attempt("shadowed").await.unwrap_err().to_string();
                assert!(cooling.contains("cooling down"), "{cooling}");
            }

            // No unrelated HTTP request should be needed to refresh the route.
            set_proxy("", "127.0.0.1");
            tokio::time::sleep(REFRESH).await;
            assert_eq!(attempt("direct").await.unwrap().output, "direct");
            origin.abort();
        });
}

#[test]
fn first_group_connection_cools_only_the_proxy_it_used() {
    use proxy::{isolated, set_proxy, REFRESH};
    if !isolated("first_group_connection_cools_only_the_proxy_it_used") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (direct, origin) = connectivity_peer("direct").await;
            let (_directory, store) = fixtures::temp_store().await;
            let group = group_for_test(&store, &direct, "group").await;
            let mut input = model_input();
            input.base_url = format!("{direct}/v1");
            let ordinary = store.create_model(&input).await.unwrap();
            let control = connectivity_control(store);
            let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let proxy = format!("http://{}", closed.local_addr().unwrap());
            drop(closed);
            set_proxy("", "127.0.0.1");
            let warm = control
                .test_model(&ordinary.model_hash, "warm")
                .await
                .unwrap();
            assert_eq!(warm.output, "direct");

            // The ordinary pool has just checked the route. The group's first
            // client has its own connection timeout and sees the changed proxy.
            set_proxy(&proxy, "");
            let attempt = async |id: &str| control.test_model(&group, id).await;
            let failure = attempt("dead-proxy").await.unwrap_err().to_string();
            assert!(failure.contains("error sending request"), "{failure}");
            let cooling = attempt("same-proxy").await.unwrap_err().to_string();
            assert!(cooling.contains("cooling down"), "{cooling}");
            set_proxy("", "127.0.0.1");
            tokio::time::sleep(REFRESH).await;
            assert_eq!(attempt("direct-again").await.unwrap().output, "direct");
            origin.abort();
        });
}

#[test]
fn group_connect_timeout_uses_its_own_deadline_and_route() {
    if proxy::isolated("group_connect_timeout_uses_its_own_deadline_and_route") {
        check_stalled_proxy(1, 10, "connection timed out after 1s");
    }
}

#[test]
fn group_first_response_deadline_during_connect_cools_only_that_proxy() {
    if proxy::isolated("group_first_response_deadline_during_connect_cools_only_that_proxy") {
        check_stalled_proxy(10, 1, "first response timed out");
    }
}

fn check_stalled_proxy(connect: u64, first_response: u64, expected: &str) {
    use proxy::{set_proxy, REFRESH};
    use tokio::io::AsyncBufReadExt;
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            // A TCP connection can open while the proxy never answers CONNECT.
            let first = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let second = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            set_proxy(&format!("http://{}", first.local_addr().unwrap()), "");
            let (_directory, store) = fixtures::temp_store().await;
            let group = group_for_test(&store, "https://127.0.0.1:9", "connect").await;
            store
                .set_alias_settings(&cursor_server::alias::AliasSettings {
                    connect_timeout_seconds: connect,
                    first_token_timeout_seconds: first_response,
                    ..Default::default()
                })
                .await
                .unwrap();
            let control = connectivity_control(store);
            let accept = async {
                let (tcp, _) = first.accept().await.unwrap();
                let mut reader = tokio::io::BufReader::new(tcp);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert!(line.starts_with("CONNECT "), "{line}");
                reader
            };
            let (result, _socket) = tokio::time::timeout(Duration::from_secs(4), async {
                tokio::join!(control.test_model(&group, "timeout"), accept)
            })
            .await
            .unwrap();
            let error = result.unwrap_err().to_string();
            assert!(error.contains(expected), "{error}");
            let cooling = control
                .test_model(&group, "same")
                .await
                .unwrap_err()
                .to_string();
            assert!(cooling.contains("cooling down"), "{cooling}");
            set_proxy(&format!("http://{}", second.local_addr().unwrap()), "");
            tokio::time::sleep(REFRESH).await;
            let accepted = tokio::spawn(async move {
                let (tcp, _) = second.accept().await.unwrap();
                drop(tcp);
            });
            let error = control
                .test_model(&group, "retry")
                .await
                .unwrap_err()
                .to_string();
            assert!(!error.contains("cooling down"), "{error}");
            tokio::time::timeout(Duration::from_secs(3), accepted)
                .await
                .expect("new proxy did not receive the connection")
                .unwrap();
        });
}

#[test]
fn connectivity_recovers_after_system_proxy_switch_without_restart() {
    use proxy::{isolated, set_proxy, REFRESH};

    if !isolated("connectivity_recovers_after_system_proxy_switch_without_restart") {
        return;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let (direct, origin) = connectivity_peer("direct").await;
            let (first, a) = connectivity_peer("proxy-a").await;
            let (second, b) = connectivity_peer("proxy-b").await;
            set_proxy(&first, "");
            let (_directory, store) = fixtures::temp_store().await;
            let mut input = model_input();
            input.base_url = format!("{direct}/v1");
            let mut models = Vec::new();
            for endpoint in [OPENAI_CHAT_ENDPOINT, OPENAI_RESPONSES_ENDPOINT] {
                input.openai_endpoint = endpoint.into();
                input.model_id = format!("probe-{endpoint}");
                models.push(store.create_model(&input).await.unwrap().model_hash);
            }
            let control = connectivity_control(store);
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let app = cursor_server::control::api_router(control);
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            // Only the management connection is exempt. The provider must follow system routing.
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap();
            for (step, expected) in ["proxy-a", "direct", "proxy-b"].into_iter().enumerate() {
                if step == 1 {
                    a.abort();
                    set_proxy("", "127.0.0.1");
                } else if step == 2 {
                    set_proxy(&second, "");
                }
                if step > 0 {
                    tokio::time::sleep(REFRESH).await;
                }
                for hash in &models {
                    let response = client
                        .post(format!(
                            "http://{address}/__byok-api__/api/models/{hash}/test/switch-{step}"
                        ))
                        .send()
                        .await
                        .unwrap()
                        .error_for_status()
                        .unwrap();
                    let result: Value = response.json().await.unwrap();
                    assert_eq!(result["output"], expected, "step {step}, model {hash}");
                }
            }
            for task in [origin, b, server] {
                task.abort();
            }
        });
}

async fn connectivity_peer(label: &'static str) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(move |uri: axum::http::Uri, Json(body): Json<Value>| async move {
        assert_eq!(body["stream"], true);
        assert_eq!(uri.authority().is_some(),label != "direct");
        let stream = match uri.path() {
            OPENAI_CHAT_ENDPOINT => {
                let delta = json!({"choices":[{"delta":{"content":label},"finish_reason":"stop"}]});
                format!("data: {delta}\n\ndata: [DONE]\n\n")
            }
            OPENAI_RESPONSES_ENDPOINT => {
                let delta = json!({"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":label});
                let done = json!({"type":"response.completed","response":{"output":[]}});
                format!("event: response.output_text.delta\ndata: {delta}\n\nevent: response.completed\ndata: {done}\n\n")
            }
            path => panic!("unexpected endpoint {path}"),
        };
        ([("content-type", "text/event-stream")],stream)
    });
    (
        url,
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
    )
}
