//! Checks actual HTTP adapters; normalized fake events cannot prove wire completion.
use super::*;
use crate::{
    config::{ProviderConfig, ProviderKind},
    provider::{AnthropicProvider, OpenAiChatProvider, OpenAiResponsesProvider},
};
use axum::{http::header, routing::post, Router};

const ALLOW: &str = r#"{"decision":"allow","reason":"Authorized."}"#;
async fn classify(
    kind: ProviderKind,
    events: Vec<Value>,
    done_marker: bool,
) -> crate::Result<decision::Verdict> {
    let mut sse = events
        .into_iter()
        .map(|v| format!("data: {v}\n\n"))
        .collect::<String>();
    if done_marker {
        sse.push_str("data: [DONE]\n\n");
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().route(
        "/review",
        post(move || {
            let sse = sse.clone();
            async move { ([(header::CONTENT_TYPE, "text/event-stream")], sse) }
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let config = ProviderConfig {
        kind: kind.clone(),
        request_url: format!("http://{address}/review"),
        api_key: "isolated-test-only".into(),
        custom_headers: Default::default(),
        max_output_tokens: None,
        request_timeout: Duration::from_secs(3),
        allowed_body_fields: None,
    };
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let provider: Arc<dyn Provider> = match kind {
        ProviderKind::OpenAiResponses => Arc::new(OpenAiResponsesProvider::new(client, config)),
        ProviderKind::OpenAiChat => Arc::new(OpenAiChatProvider::new(client, config)),
        ProviderKind::Anthropic => Arc::new(AnthropicProvider::new(client, config)),
    };
    let result = decision::classify(
        &provider,
        "test-model",
        "wire-review",
        "complete action input".into(),
        CancellationToken::new(),
    )
    .await;
    server.abort();
    result
}
fn responses(complete: bool) -> Vec<Value> {
    let mut events = vec![
        json!({"type":"response.output_text.delta","output_index":0,"delta":ALLOW}),
        json!({"type":"response.output_item.done","output_index":0,"item":{"type":"message","content":[{"type":"output_text","text":ALLOW}]}}),
    ];
    if complete {
        events.push(json!({"type":"response.completed","response":{"status":"completed"}}));
    }
    events
}
fn anthropic(reason: Option<&str>, stop: bool) -> Vec<Value> {
    let mut events = vec![
        json!({"type":"message_start","message":{"id":"review-wire","usage":{}}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":ALLOW}}),
        json!({"type":"content_block_stop","index":0}),
    ];
    if let Some(reason) = reason {
        events.push(json!({"type":"message_delta","delta":{"stop_reason":reason}}));
    }
    if stop {
        events.push(json!({"type":"message_stop"}));
    }
    events
}
fn chat(reason: Option<&str>) -> Vec<Value> {
    vec![json!({"choices":[{"index":0,"delta":{"content":ALLOW},"finish_reason":reason}]})]
}

#[tokio::test]
async fn responses_item_done_then_eof_is_not_an_approval() {
    assert!(
        classify(ProviderKind::OpenAiResponses, responses(false), false)
            .await
            .is_err()
    );
    assert_eq!(
        classify(ProviderKind::OpenAiResponses, responses(true), false)
            .await
            .unwrap()
            .decision,
        decision::Decision::Allow
    );
}
#[tokio::test]
async fn anthropic_requires_terminal_message_and_normal_stop_reason() {
    for (reason, stop) in [
        (Some("end_turn"), false),
        (None, true),
        (Some("pause_turn"), true),
        (Some("unknown"), true),
        (Some("refusal"), true),
    ] {
        assert!(
            classify(ProviderKind::Anthropic, anthropic(reason, stop), false)
                .await
                .is_err(),
            "{reason:?}/{stop}"
        );
    }
    assert_eq!(
        classify(
            ProviderKind::Anthropic,
            anthropic(Some("end_turn"), true),
            false
        )
        .await
        .unwrap()
        .decision,
        decision::Decision::Allow
    );
}
#[tokio::test]
async fn chat_requires_explicit_normal_finish_reason() {
    for reason in [
        None,
        Some("unknown"),
        Some("content_filter"),
        Some("length"),
    ] {
        assert!(
            classify(ProviderKind::OpenAiChat, chat(reason), true)
                .await
                .is_err(),
            "{reason:?}"
        );
    }
    assert_eq!(
        classify(ProviderKind::OpenAiChat, chat(Some("stop")), true)
            .await
            .unwrap()
            .decision,
        decision::Decision::Allow
    );
}

#[tokio::test]
async fn chat_rejects_output_after_finish_reason() {
    for delta in [
        json!({"content":"Authorized.\"}"}),
        json!({"reasoning_content":"late reasoning"}),
        json!({"reasoning":"late reasoning"}),
        json!({"tool_calls":[{"index":0,"id":"late-tool","function":{"name":"Shell","arguments":"{}"}}]}),
    ] {
        let text = if delta.get("content").is_some() {
            r#"{"decision":"allow","reason":""#
        } else {
            ALLOW
        };
        let events = vec![
            json!({"choices":[{"index":0,"delta":{"content":text},"finish_reason":"stop"}]}),
            json!({"choices":[{"index":0,"delta":delta,"finish_reason":null}]}),
        ];
        assert!(
            classify(ProviderKind::OpenAiChat, events, true)
                .await
                .is_err(),
            "post-finish delta: {delta}"
        );
    }
    // A later choice cannot replace an unsuccessful terminal reason either.
    let mut events = chat(Some("length"));
    events.push(json!({"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}));
    assert!(classify(ProviderKind::OpenAiChat, events, true)
        .await
        .is_err());
}

#[tokio::test]
async fn chat_accepts_usage_only_trailer_after_finish_reason() {
    let mut events = chat(Some("stop"));
    events.push(
        json!({"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":10,"total_tokens":30}}),
    );
    assert_eq!(
        classify(ProviderKind::OpenAiChat, events, true)
            .await
            .unwrap()
            .decision,
        decision::Decision::Allow
    );
}

#[tokio::test]
async fn anthropic_rejects_output_after_stop_reason() {
    let mut events = anthropic(Some("end_turn"), false);
    events[2]["delta"]["text"] = json!(r#"{"decision":"allow","reason":""#);
    events.push(json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Authorized.\"}"}}));
    events.push(json!({"type":"message_stop"}));
    assert!(classify(ProviderKind::Anthropic, events, false)
        .await
        .is_err());
}

#[tokio::test]
async fn anthropic_rejects_replacement_stop_reason() {
    let mut events = anthropic(Some("max_tokens"), false);
    events.push(json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}}));
    events.push(json!({"type":"message_stop"}));
    assert!(classify(ProviderKind::Anthropic, events, false)
        .await
        .is_err());
}

#[tokio::test]
async fn anthropic_accepts_usage_and_ping_between_stop_reason_and_message_stop() {
    let mut events = anthropic(Some("end_turn"), false);
    events.push(json!({"type":"message_delta","delta":{},"usage":{"output_tokens":20}}));
    events.push(json!({"type":"ping"}));
    events.push(json!({"type":"message_stop"}));
    assert_eq!(
        classify(ProviderKind::Anthropic, events, false)
            .await
            .unwrap()
            .decision,
        decision::Decision::Allow
    );
}
