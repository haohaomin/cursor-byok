//! Issue #379: completion notifications must preserve Chat and Responses tool pairing.
use super::*;
use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    provider::{OpenAiChatProvider, OpenAiResponsesProvider, Provider},
    store::Store,
};
use serde_json::{json, Value};
use std::time::Duration;

#[tokio::test]
async fn invalid_checkpoint_tools_cannot_consume_a_background_notification() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("retry", "Received."));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let call = |id: &str| json!({"type":"tool-call","toolName":"Shell","toolCallId":id,"args":{}});
    let result = |id: &str| json!({"type":"tool-result","toolName":"Shell","toolCallId":id,"result":"Running"});
    let assistant = |calls: Vec<Value>| json!({"role":"assistant","content":calls});
    let tool = |part: Value| json!({"role":"tool","content":[part]});
    let a = assistant(vec![call("a")]);
    let t = tool(result("a"));
    let mut wrong_name = t.clone();
    wrong_name["content"][0]["toolName"] = json!("Read");
    let mut extra = t.clone();
    extra["content"].as_array_mut().unwrap().push(result("b"));
    let prefix = [
        json!({"role":"system","content":"Prompt"}),
        json!({"role":"user","content":"Start work."}),
    ];
    let invalid = [
        vec![assistant(vec![call(" ")]), tool(result(" "))],
        vec![a.clone()],
        vec![t.clone()],
        vec![a.clone(), t.clone(), tool(result("b"))],
        vec![assistant(vec![call("a"), call("a")]), t.clone()],
        vec![a.clone(), t.clone(), t.clone()],
        vec![a.clone(), wrong_name],
        vec![a.clone(), tool(call("a"))],
        vec![a.clone(), extra],
    ];
    // Results may be returned out of order, and the next round may reuse an ID.
    let valid = vec![
        assistant(vec![call("a"), call("b")]),
        tool(result("b")),
        t.clone(),
        a,
        t,
    ];
    let retries = invalid.len();
    for (index, roots) in invalid.into_iter().chain([valid]).enumerate() {
        let mut state = pb::ConversationStateStructure::default();
        for root in prefix.iter().chain(&roots) {
            let id = store
                .put_blob(&serde_json::to_vec(root).unwrap(), &[])
                .await
                .unwrap();
            state.root_prompt_messages_json.push(id.as_bytes().to_vec());
        }
        let handle = registry
            .get_or_create(&format!("import-{index}"))
            .await
            .unwrap();
        if index == retries {
            drive_completion(&handle, shell_completion_run(state)).await;
            break;
        }
        drive_completion_expecting(
            &handle,
            shell_completion_run(state),
            Some("invalid_argument"),
        )
        .await;
        assert!(provider.requests().is_empty());
        let messages: i64 = sqlx::query_scalar("SELECT count(*) FROM messages")
            .fetch_one(store.pool())
            .await
            .unwrap();
        assert_eq!(messages, 0, "bad history was imported on attempt {index}");
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let results: Vec<_> = requests[0]
        .history
        .iter()
        .filter_map(|m| match &m.content {
            ProjectedContent::ToolResult(result) => Some(result.call_id.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(results, ["b", "a", "a"]);
    registry.shutdown().await;
}

#[tokio::test]
async fn responses_shell_completion_preserves_tool_pairing_after_restart() {
    verify_completion(false, ProviderKind::OpenAiResponses).await;
}

#[tokio::test]
async fn responses_subagent_completion_preserves_tool_pairing_after_restart() {
    verify_completion(true, ProviderKind::OpenAiResponses).await;
}

#[tokio::test]
async fn chat_shell_completion_preserves_tool_pairing_after_restart() {
    verify_completion(false, ProviderKind::OpenAiChat).await;
}

#[tokio::test]
async fn chat_subagent_completion_preserves_tool_pairing_after_restart() {
    verify_completion(true, ProviderKind::OpenAiChat).await;
}

fn paired_chat_response(body: &Value, call_id: &str) -> axum::response::Response {
    let messages = body["messages"].as_array().unwrap();
    let calls: Vec<_> = messages
        .iter()
        .filter_map(|m| m["tool_calls"].as_array())
        .flatten()
        .collect();
    let results: Vec<_> = messages.iter().filter(|m| m["role"] == "tool").collect();
    if calls.len() != 1
        || results.len() != 1
        || calls[0]["id"] != call_id
        || results[0]["tool_call_id"] != call_id
        || results[0]["content"] != "Task started in background."
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":{
                "message":"synthetic validator: missing or unmatched tool_call_id"
            }})),
        )
            .into_response();
    }
    let event =
        json!({"choices":[{"delta":{"content":"Completion received."},"finish_reason":"stop"}]});
    (
        [("content-type", "text/event-stream")],
        format!("data: {event}\n\ndata: [DONE]\n\n"),
    )
        .into_response()
}

async fn verify_completion(subagent: bool, kind: ProviderKind) {
    let chat = kind == ProviderKind::OpenAiChat;
    let tool = if subagent { "Task" } else { "Shell" };
    let call_id = if subagent { "task-call" } else { "shell-call" };
    let (sender, mut requests) = tokio::sync::mpsc::unbounded_channel();
    let app = Router::new().route(
        "/",
        post(move |Json(body): Json<Value>| {
            let sender = sender.clone();
            async move {
                sender.send(body.clone()).unwrap();
                if chat {
                    return paired_chat_response(&body, call_id);
                }
                let input = body["input"].as_array().unwrap();
                let calls: Vec<_> = input
                    .iter()
                    .filter(|v| v["type"] == "function_call")
                    .collect();
                let outputs: Vec<_> = input
                    .iter()
                    .filter(|v| v["type"] == "function_call_output")
                    .collect();
                if calls.len() != 1
                    || outputs.len() != 1
                    || calls[0]["call_id"] != call_id
                    || outputs[0]["call_id"] != call_id
                {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({"error":{
                            "message":"synthetic validator: missing or unmatched call_id"
                        }})),
                    )
                        .into_response();
                }
                let event = json!({"type":"response.completed","response":{
                    "output":[{"type":"message","role":"assistant","content":[{
                        "type":"output_text","text":"Completion received."
                    }]}],"usage":{"input_tokens":10,"output_tokens":2}
                }});
                (
                    [("content-type", "text/event-stream")],
                    format!("data: {event}\n\n"),
                )
                    .into_response()
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    // Abort even when an assertion fails.
    struct Server(tokio::task::JoinHandle<()>);
    impl Drop for Server {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    let _server = Server(server);
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let config = ProviderConfig {
        kind,
        request_url: url,
        api_key: "test-only".into(),
        custom_headers: Default::default(),
        max_output_tokens: None,
        request_timeout: Duration::from_secs(5),
        allowed_body_fields: None,
    };
    let provider: Arc<dyn Provider> = if chat {
        Arc::new(OpenAiChatProvider::new(client, config))
    } else {
        Arc::new(OpenAiResponsesProvider::new(client, config))
    };
    let (directory, mut store) = fixtures::temp_store().await;
    let mut state = pb::ConversationStateStructure::default();
    // A task started upstream before BYOK received the completion. These are
    // synthetic Cursor checkpoint messages, not a real tool execution.
    for root in [
        json!({"role":"system","content":"Follow the user and report background completion."}),
        json!({"role":"user","content":"Start a background task and report completion."}),
        json!({"role":"assistant","content":[{"type":"tool-call","toolCallId":call_id,
            "toolName":tool,"args":{"description":"Background work"}}]}),
        json!({"role":"tool","content":[{"type":"tool-result","toolCallId":call_id,
            "toolName":tool,"result":"Task started in background.","isError":false}]}),
        json!({"role":"assistant","content":[{"type":"text","text":"Waiting for completion."}]}),
    ] {
        let id = store
            .put_blob(&serde_json::to_vec(&root).unwrap(), &[])
            .await
            .unwrap();
        state.root_prompt_messages_json.push(id.as_bytes().to_vec());
    }
    let mut previous_input: Option<Vec<Value>> = None;
    let mut instructions = None;
    for (index, include_tool_id) in [true, false].into_iter().enumerate() {
        let registry = TransportRegistry::new(
            store.clone(),
            provider.clone(),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let mut message = if subagent {
            completion_run("child-id", &format!("notice-{index}"), state)
        } else {
            shell_completion_run(state)
        };
        let Some(pb::agent_client_message::Message::RunRequest(run)) = message.message.as_mut()
        else {
            unreachable!()
        };
        run.run_id = Some(format!("notice-{index}"));
        let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) =
            run.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let completion = &mut action.completions[0];
        completion.task_id = format!("task-{index}");
        completion.status = pb::BackgroundTaskStatus::Success as i32;
        completion.detail = Some(format!("BACKGROUND_RESULT_{index}"));
        completion.tool_call_id = include_tool_id.then(|| call_id.into());
        let handle = registry
            .get_or_create(&format!("transport-{index}"))
            .await
            .unwrap();
        (state, _) = drive_completion(&handle, message.clone()).await;
        let body = requests.try_recv().expect("actual HTTP request");
        let input = body[if chat { "messages" } else { "input" }]
            .as_array()
            .unwrap();
        if let Some(previous) = &previous_input {
            assert!(
                input.starts_with(previous),
                "completion must only append history"
            );
            assert_eq!(instructions.as_ref(), Some(&body["instructions"]));
        }
        assert_eq!(
            input
                .iter()
                .filter(|v| if chat {
                    v["role"] == "tool"
                } else {
                    v["type"] == "function_call_output"
                })
                .count(),
            1,
            "a completion is a notification, not a second result for the original tool"
        );
        let notification = input
            .iter()
            .find(|v| {
                v.to_string()
                    .contains(&format!("BACKGROUND_RESULT_{index}"))
            })
            .unwrap();
        assert_eq!(notification["role"], "user");
        assert!(notification.to_string().contains("system_notification"));
        assert!(input
            .iter()
            .any(|v| v[if chat { "content" } else { "output" }] == "Task started in background."));
        previous_input = Some(input.clone());
        instructions = Some(body["instructions"].clone());
        // Redelivery must not send a second HTTP request.
        let retry = registry
            .get_or_create(&format!("retry-{index}"))
            .await
            .unwrap();
        drive_forwarded_completion(&retry, message).await;
        assert!(requests.try_recv().is_err());
        registry.shutdown().await;
        store.pool().close().await;
        store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
    }
    store.pool().close().await;
}
