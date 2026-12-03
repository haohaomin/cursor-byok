//! Real localhost HTTP/SSE adapters; no model service or account is contacted.
use axum::{routing::post, Json, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    model::{
        project_messages, ModelInvocation, ModelRequest, ModelSpec, PromptSpec, SystemPromptConfig,
        SystemPromptPosition,
    },
    provider::build_provider,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn all_three_wire_formats_compose_once_without_mutating_history_or_builtin_rules() {
    for kind in [
        ProviderKind::OpenAiChat,
        ProviderKind::OpenAiResponses,
        ProviderKind::Anthropic,
    ] {
        let (sent, mut captured) = tokio::sync::mpsc::unbounded_channel();
        let response = match kind {
            ProviderKind::OpenAiChat => "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            ProviderKind::OpenAiResponses => "data: {\"type\":\"response.completed\",\"response\":{}}\n\n",
            ProviderKind::Anthropic => "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"test\",\"usage\":{\"input_tokens\":1,\"output_tokens\":0}}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":0}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        };
        let app = Router::new().route(
            "/",
            post(move |Json(body): Json<Value>| {
                let sent = sent.clone();
                async move {
                    sent.send(body).unwrap();
                    ([("content-type", "text/event-stream")], response)
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let provider = build_provider(&ProviderConfig {
            kind: kind.clone(),
            request_url: format!("http://{address}/"),
            api_key: "isolated".into(),
            custom_headers: Default::default(),
            max_output_tokens: Some(128),
            request_timeout: Duration::from_secs(5),
            allowed_body_fields: None,
        })
        .unwrap();
        for (enabled, text, position, expected) in [
            (false, "CUSTOM", SystemPromptPosition::Before, "BUILTIN"),
            (true, "", SystemPromptPosition::After, "BUILTIN"),
            (
                true,
                "CUSTOM",
                SystemPromptPosition::Before,
                "CUSTOM\n\nBUILTIN",
            ),
            (
                true,
                "CUSTOM",
                SystemPromptPosition::After,
                "BUILTIN\n\nCUSTOM",
            ),
        ] {
            let mut model = ModelSpec::new("model");
            model.system_prompt = Some(SystemPromptConfig {
                enabled,
                text: text.into(),
                position,
            });
            let request = ModelRequest {
                prompt: PromptSpec {
                    instructions: "BUILTIN".into(),
                    tools: vec![],
                },
                model,
                history: project_messages(&[super::fixtures::user("first", "hello")]).unwrap(),
            };
            for round in 0..2 {
                let mut next = request.clone();
                if round == 1 {
                    next.history.extend(
                        project_messages(&[super::fixtures::user("second", "continue")]).unwrap(),
                    );
                }
                let invocation = ModelInvocation {
                    require_explicit_completion: false,
                    call_state: Default::default(),
                    call_id: format!("{enabled}-{text}-{position:?}-{round}"),
                    run_id: "run".into(),
                    conversation_id: "chat".into(),
                    prompt_cache_enabled: true,
                    provider_call_index: round,
                    request: next,
                };
                let mut stream = provider.stream(invocation, CancellationToken::new());
                while let Some(event) = stream.next().await {
                    event.unwrap();
                }
                let body = tokio::time::timeout(Duration::from_secs(5), captured.recv())
                    .await
                    .unwrap()
                    .unwrap();
                let actual = match kind {
                    ProviderKind::OpenAiChat => body.pointer("/messages/0/content").unwrap(),
                    ProviderKind::OpenAiResponses => &body["instructions"],
                    ProviderKind::Anthropic => body.pointer("/system/0/text").unwrap(),
                };
                assert_eq!(actual, &json!(expected), "{kind:?} round {round}");
                assert!(body.to_string().contains("hello"));
                assert_eq!(
                    request.prompt.instructions, "BUILTIN",
                    "projection must not mutate the prompt reused by tool rounds"
                );
            }
        }
        server.abort();
    }
}
