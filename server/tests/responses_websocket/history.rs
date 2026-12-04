use super::*;
use cursor_server::model::{
    ProviderReplayState, ToolCallContent, ToolDefinition, ToolResultContent,
};

#[tokio::test]
async fn tool_round_chains_only_results_and_retains_reasoning_in_canonical_history() {
    let reasoning = json!({"type":"reasoning","id":"rs_1","status":"completed","encrypted_content":"opaque","summary":[{"type":"summary_text","text":"why"}]});
    let native_reasoning = reasoning.clone();
    let mut server = scripted_server(move |number, round, _| {
        if round > 0 { return reply(number, round) }
        let tool = json!({"type":"function_call","id":"fc_1","call_id":"call_1","name":"read_file","arguments":"{ \"path\": \"README.md\" }","status":"completed"});
        events([
            json!({"type":"response.created","response":{"id":"resp_tool","status":"in_progress"}}),
            json!({"type":"response.output_item.done","output_index":0,"item":native_reasoning}),
            json!({"type":"response.output_item.done","output_index":1,"item":tool}),
            json!({"type":"response.completed","response":{"id":"resp_tool","status":"completed","output":[native_reasoning,tool]}}),
        ])
    }).await;
    let run = Arc::default();
    let first = user("u1", "read the readme");
    let first_events = collect(
        &provider(&server.url),
        invocation(Arc::clone(&run), 0, vec![first.clone()]),
    )
    .await;
    assert!(first_events.iter().any(
        |event| matches!(event, ModelEvent::ToolCallStart { call_id, .. } if call_id == "call_1")
    ));
    assert!(first_events.iter().any(|event|matches!(event, ModelEvent::ProviderReplayState(state) if state.value["items"][0] == reasoning)));
    let assistant = ProjectedMessage {
        message_id: "a1".into(),
        role: Role::Assistant,
        content: ProjectedContent::Assistant {
            text: String::new(),
            thinking: "why".into(),
            replay_state: Some(ProviderReplayState {
                provider_kind: "openai_responses".into(),
                value: json!({"items":[reasoning]}),
            }),
            calls: vec![ToolCallContent {
                index: 1,
                call_id: "call_1".into(),
                name: "read_file".into(),
                arguments: json!({"path":"README.md"}),
            }],
        },
    };
    let result = ProjectedMessage {
        message_id: "t1".into(),
        role: Role::Tool,
        content: ProjectedContent::ToolResult(ToolResultContent {
            call_id: "call_1".into(),
            name: "read_file".into(),
            content: "# Readme".into(),
            is_error: false,
            image: None,
            provider_parts: vec![],
        }),
    };
    let history = vec![first, assistant, result];
    let call = invocation(run, 1, history.clone());
    collect(&provider(&server.url), call).await;
    server.frames.recv().await.unwrap();
    let frame = server.frames.recv().await.unwrap();
    assert_eq!(frame["previous_response_id"], "resp_tool");
    assert_eq!(
        frame["input"],
        json!([{"type":"function_call_output","call_id":"call_1","output":"# Readme"}])
    );
}

#[tokio::test]
async fn changed_history_instructions_tools_or_model_starts_a_full_chain() {
    for changed in ["history", "instructions", "tools", "model"] {
        let mut server = server().await;
        let run = Arc::default();
        collect(
            &provider(&server.url),
            invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
        )
        .await;
        server.frames.recv().await.unwrap();
        let mut second = invocation(
            run,
            1,
            vec![
                user("u1", "hello"),
                assistant("reply-0-0"),
                user("u2", "continue"),
            ],
        );
        match changed {
            "history" => {
                second.request.history =
                    vec![user("summary", "Compacted history"), user("u2", "continue")]
            }
            "instructions" => second.request.prompt.instructions = "Changed instructions".into(),
            "tools" => second.request.prompt.tools.push(ToolDefinition {
                name: "new_tool".into(),
                description: "tool".into(),
                parameters: json!({"type":"object"}),
            }),
            "model" => second.request.model.model_id = "changed-model".into(),
            _ => unreachable!(),
        }
        let expected = second.request.history.len();
        collect(&provider(&server.url), second).await;
        let frame = server.frames.recv().await.unwrap();
        assert!(
            frame.get("previous_response_id").is_none(),
            "{changed}: {frame}"
        );
        assert_eq!(
            frame["input"].as_array().unwrap().len(),
            expected,
            "{changed}"
        );
        assert_eq!(server.accepted.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn changed_credentials_open_a_new_connection_even_in_the_same_run() {
    let mut server = server().await;
    let run = Arc::default();
    collect(
        &provider(&server.url),
        invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
    )
    .await;
    server.frames.recv().await.unwrap();
    let mut config = configuration(&server.url);
    config.api_key = "another-isolated-account".into();
    let other = OpenAiResponsesProvider::new(
        reqwest::Client::builder().no_proxy().build().unwrap(),
        config,
    );
    collect(
        &other,
        invocation(
            run,
            1,
            vec![
                user("u1", "hello"),
                assistant("reply-0-0"),
                user("u2", "continue"),
            ],
        ),
    )
    .await;
    let frame = server.frames.recv().await.unwrap();
    assert!(frame.get("previous_response_id").is_none());
    assert_eq!(frame["input"].as_array().unwrap().len(), 3);
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
}

#[test]
fn websocket_urls_require_responses_and_preserve_full_urls_and_versioned_paths() {
    use cursor_server::model::{resolve_request_url, ModelType};
    for (base, full, expected) in [
        (
            "wss://api.example.test",
            false,
            "wss://api.example.test/v1/responses",
        ),
        (
            "ws://127.0.0.1:8080/v2?key=value",
            false,
            "ws://127.0.0.1:8080/v2/responses?key=value",
        ),
        (
            "wss://api.example.test/custom?key=value",
            true,
            "wss://api.example.test/custom?key=value",
        ),
    ] {
        assert_eq!(
            resolve_request_url(ModelType::OpenAi, base, "/v1/responses", full).unwrap(),
            expected
        );
        assert!(
            resolve_request_url(ModelType::OpenAi, base, "/v1/chat/completions", full).is_err()
        );
        assert!(resolve_request_url(ModelType::Anthropic, base, "", full).is_err());
    }
    for base in ["WSS://api.example.test", "ws://api.example.test"] {
        assert!(
            resolve_request_url(ModelType::OpenAi, base, "/v1/chat/completions", true).is_err()
        );
    }
    for base in [
        "wss://user:secret@api.example.test",
        "wss://api.example.test/#fragment",
    ] {
        assert!(resolve_request_url(ModelType::OpenAi, base, "/v1/responses", true).is_err());
    }
}
