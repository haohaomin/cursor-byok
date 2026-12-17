//! Tests model connectivity through the control service and actual Responses HTTP/SSE.
#[path = "support/fixtures.rs"]
mod fixtures;

use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cursor_server::{
    control::ControlService,
    model::{
        ContentPart, ModelConfigInput, ModelInvocation, ModelRequest, ModelSpec, ModelType,
        ProjectedContent, ProjectedMessage, PromptSpec, Role, OPENAI_CHAT_ENDPOINT,
        OPENAI_RESPONSES_ENDPOINT,
    },
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
    provider::{Provider, ProviderRouter},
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
async fn text_only_anthropic_requests_strip_images_from_replayed_history() {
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
        "model_id":"text-only", "strip_images":true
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
    let history = vec![
        ProjectedMessage {
            message_id: "earlier-image-turn".into(),
            role: Role::User,
            content: ProjectedContent::Parts(vec![
                ContentPart::Text {
                    text: "OLD_TURN_TEXT".into(),
                },
                ContentPart::Image {
                    mime_type: "image/png".into(),
                    data: b"REPLAYED_IMAGE_BYTES".to_vec(),
                },
            ]),
        },
        ProjectedMessage {
            message_id: "current-text-turn".into(),
            role: Role::User,
            content: ProjectedContent::Parts(vec![ContentPart::Text {
                text: "CURRENT_TURN_TEXT".into(),
            }]),
        },
    ];
    let original_history = history.clone();
    let invocation = ModelInvocation {
        require_explicit_completion: false,
        call_state: Default::default(),
        call_id: "strip-images-call".into(),
        run_id: "strip-images-run".into(),
        conversation_id: "strip-images-conversation".into(),
        prompt_cache_enabled: false,
        provider_call_index: 0,
        request: ModelRequest {
            prompt: PromptSpec {
                instructions: "text-only system prompt".into(),
                tools: Vec::new(),
            },
            model: ModelSpec::new(model.model_hash),
            history,
        },
    };
    let mut stream = provider.stream(invocation, tokio_util::sync::CancellationToken::new());
    while let Some(event) = futures_util::StreamExt::next(&mut stream).await {
        event.unwrap();
    }
    server.abort();

    let request = captured.recv().await.unwrap();
    let body = serde_json::to_string(&request).unwrap();
    assert!(body.contains("OLD_TURN_TEXT"));
    assert!(body.contains("CURRENT_TURN_TEXT"));
    assert!(!body.contains("image"));
    assert!(!body.contains("REPLAYED_IMAGE_BYTES"));
    assert_eq!(
        original_history[0].content,
        ProjectedContent::Parts(vec![
            ContentPart::Text {
                text: "OLD_TURN_TEXT".into()
            },
            ContentPart::Image {
                mime_type: "image/png".into(),
                data: b"REPLAYED_IMAGE_BYTES".to_vec()
            },
        ])
    );
}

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
    let control = ControlService::new(store.clone(), provider, runtime, plugins, clients).unwrap();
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
    let expected_prompt = "Output the numbers 1 through 120 separated by a single space. No commas, no newlines, no explanation.";
    if endpoint == OPENAI_CHAT_ENDPOINT {
        let messages = request["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["role"], "system");
        assert_eq!(messages[1]["role"], "user");
        assert_eq!(messages[1]["content"], expected_prompt);
    } else {
        let messages = request["input"].as_array().unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[0]["content"][0]["text"], expected_prompt);
    }
}
