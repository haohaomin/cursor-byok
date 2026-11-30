//! Preflight and the actual HTTP body must reserve the same output limit.
use super::*;
use axum::{routing::post, Json, Router};
use cursor_server::{
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
    provider::ProviderRouter,
};
use serde_json::{json, Value};
use std::sync::Mutex;

#[tokio::test]
async fn chat_typed_output_budget_is_reserved_before_dispatch() {
    check("chat-typed", "max_completion_tokens", false, Some(60_000)).await;
}

#[tokio::test]
async fn chat_extra_output_budget_is_reserved_and_summary_is_capped() {
    check("chat-extra", "max_completion_tokens", true, Some(1024)).await;
}

#[tokio::test]
async fn chat_max_tokens_override_does_not_introduce_a_second_limit() {
    check("chat-extra-alias", "max_tokens", true, None).await;
}

#[tokio::test]
async fn responses_extra_output_budget_is_reserved_and_summary_is_capped() {
    check("responses-extra", "max_output_tokens", true, Some(1024)).await;
}

#[tokio::test]
async fn anthropic_default_output_budget_is_reserved_before_dispatch() {
    check("anthropic-default", "max_tokens", false, None).await;
}

#[tokio::test]
async fn anthropic_extra_output_budget_is_reserved_and_summary_is_capped() {
    check("anthropic-extra", "max_tokens", true, Some(1024)).await;
}

async fn check(name: &str, parameter: &'static str, extra: bool, typed: Option<u64>) {
    let anthropic = name.starts_with("anthropic");
    let responses = name.starts_with("responses");
    let endpoint = if anthropic {
        "/v1/messages"
    } else if responses {
        "/v1/responses"
    } else {
        "/v1/chat/completions"
    };
    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    let observed = captured.clone();
    let app = Router::new().route(endpoint, post(move |Json(body): Json<Value>| {
        let observed = observed.clone();
        async move {
            let mut observed = observed.lock().unwrap();
            let text = if observed.is_empty() { "x".repeat(160_000) }
                else if body.get("tools").is_none() { "DURABLE_BUDGET_SUMMARY".into() }
                else { "continued".into() };
            observed.push(body);
            let wire = if anthropic {
                [
                    json!({"type":"message_start","message":{"id":"fixture","type":"message","role":"assistant","model":"fixture","content":[],"usage":{"input_tokens":1000,"output_tokens":0}}}),
                    json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
                    json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":text}}),
                    json!({"type":"content_block_stop","index":0}),
                    json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20}}),
                    json!({"type":"message_stop"}),
                ].iter().map(|event| format!("event: {}\ndata: {event}\n\n", event["type"].as_str().unwrap())).collect::<String>()
            } else if responses {
                let delta = json!({"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":text});
                let done = json!({"type":"response.completed","response":{"output":[],"usage":{"input_tokens":1000,"output_tokens":20}}});
                format!("data: {delta}\n\ndata: {done}\n\n")
            } else {
                let delta = json!({"choices":[{"delta":{"content":text},"finish_reason":null}]});
                let done = json!({"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000,"completion_tokens":20}});
                format!("data: {delta}\n\ndata: {done}\n\ndata: [DONE]\n\n")
            };
            ([("content-type", "text/event-stream")], wire)
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_directory, store) = fixtures::temp_store().await;
    let mut input = windowed_model(name, Some(100_000));
    input.base_url = format!("http://{address}{endpoint}");
    input.openai_endpoint = if responses {
        "/v1/responses"
    } else {
        "/v1/chat/completions"
    }
    .into();
    input.max_completion_tokens = typed;
    if anthropic {
        input.model_type = ModelType::Anthropic;
        input.anthropic_thinking_effort = Some("low".into());
        input.anthropic_extra_params_enabled = extra;
        input.anthropic_extra_params = if extra {
            json!({(parameter):60_000})
        } else {
            json!({})
        };
    } else {
        input.openai_extra_params_enabled = extra;
        input.openai_extra_params = if extra {
            json!({(parameter):60_000})
        } else {
            json!({})
        };
    }
    let model = store.create_model(&input).await.unwrap();
    let summary_cap = store
        .compaction_settings()
        .await
        .unwrap()
        .auto_compaction_output_tokens;
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        PluginRuntime::managed().unwrap(),
        "test".into(),
    )
    .unwrap();
    let provider = ProviderRouter::new(
        store.clone(),
        plugins,
        NetworkClients::new(store.clone()),
        Duration::from_secs(10),
        Duration::from_secs(10),
    );
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "budget-first",
        user_request(name, "first", "start", &model.model_hash, None),
    )
    .await;
    assert!(
        matches!(first.end_stream, EndStream::Success {}),
        "{:?}",
        first.end_stream
    );
    let next = run(
        &registry,
        "budget-next",
        user_request(
            name,
            "second",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    server.abort();
    assert!(
        matches!(next.end_stream, EndStream::Success {}),
        "{:?}",
        next.end_stream
    );
    assert_eq!(
        next.summary_completed, 1,
        "input alone fits but leaves too little room for the requested output"
    );
    let captured = captured.lock().unwrap();
    assert_eq!(captured.len(), 3);
    let expected = if anthropic && !extra { 65_000 } else { 60_000 };
    assert_eq!(captured[0][parameter], expected);
    assert_eq!(captured[2][parameter], expected);
    let summary_limit = captured[1][parameter].as_u64().unwrap();
    assert!(summary_limit > 0 && summary_limit <= summary_cap);
    assert!(captured[1].get("tools").is_none());
    if name == "chat-extra-alias" {
        assert!(captured
            .iter()
            .all(|request| request.get("max_completion_tokens").is_none()));
    }
    assert!(serde_json::to_string(&captured[2])
        .unwrap()
        .contains("DURABLE_BUDGET_SUMMARY"));
}
