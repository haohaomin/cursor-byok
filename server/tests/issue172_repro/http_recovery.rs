//! Issue #174: actual HTTP streaming failures followed by durable Resume.
use super::*;
use axum::{body::Bytes, routing::post, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    provider::OpenAiChatProvider,
    store::Store,
};
use serde_json::{json, Value};
use std::sync::Mutex;

enum Resume {
    Latest,
    Local,
    StaleAfterWriteFailure,
}

#[tokio::test]
async fn truncated_http_retries_then_checkpoint_resume_preserve_completed_work() {
    exercise(Resume::Latest).await;
}

#[tokio::test]
async fn truncated_http_retries_then_durable_resume_preserve_completed_work() {
    exercise(Resume::Local).await;
}

#[tokio::test]
async fn failed_retry_cue_does_not_hide_the_previous_interruption_from_stale_resume() {
    exercise(Resume::StaleAfterWriteFailure).await;
}

fn sse(delta: Value, finish: Option<&str>) -> String {
    format!(
        "data: {}\n\n",
        json!({"choices":[{"index":0,"delta":delta,"finish_reason":finish}]})
    )
}

async fn exercise(resume_from: Resume) {
    let reject_retry = matches!(resume_from, Resume::StaleAfterWriteFailure);
    let last_attempt = if reject_retry { 3 } else { 10 };
    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    let capture = captured.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().route(
        "/v1/chat/completions",
        post(move |body: Bytes| {
            let count = {
                let mut requests = capture.lock().unwrap();
                requests.push(serde_json::from_slice(&body).unwrap());
                requests.len()
            };
            async move {
                let response = match count {
                    1 => sse(
                        json!({"content":"COMPLETED_TEXT_174","tool_calls":[{
                            "index":0,"id":"read-1","type":"function",
                            "function":{"name":"Read","arguments":"{\"path\":\"/tmp/a\"}"}
                        }]}),
                        Some("tool_calls"),
                    ),
                    // Send visible text, then EOF without finish_reason or DONE.
                    _ if count <= last_attempt => {
                        sse(json!({"content":format!("PARTIAL_174_{count:02}")}), None)
                    }
                    _ => sse(json!({"content":"RESUMED_174"}), Some("stop")),
                };
                ([("content-type", "text/event-stream")], response)
            }
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let provider = Arc::new(OpenAiChatProvider::new(
        reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap(),
        ProviderConfig {
            kind: ProviderKind::OpenAiChat,
            request_url: format!("http://{address}/v1/chat/completions"),
            api_key: "isolated-test-key".into(),
            custom_headers: Default::default(),
            max_output_tokens: None,
            request_timeout: Duration::from_secs(5),
            allowed_body_fields: None,
        },
    ));
    let (directory, store) = fixtures::temp_store().await;
    if reject_retry {
        sqlx::query(
            "CREATE TRIGGER reject_retry_cue BEFORE INSERT ON messages
             WHEN NEW.message_id LIKE '%:interrupted:%:1:continue'
             BEGIN SELECT RAISE(ABORT, 'retry cue write failed'); END",
        )
        .execute(store.pool())
        .await
        .unwrap();
    }
    let registry = TransportRegistry::new(
        store.clone(),
        provider.clone(),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut checkpoint = None;
    let mut visible = String::new();
    let mut executions = 0;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(55), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: Value = serde_json::from_slice(&payload).unwrap();
            assert!(end.get("error").is_some(), "expected failure: {end}");
            if reject_retry {
                assert!(end.to_string().contains("retry cue write failed"), "{end}");
            }
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                // A reconnect can have only the checkpoint from before the first partial.
                if !reject_retry || !visible.contains("PARTIAL_174_") {
                    checkpoint = Some(state);
                }
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                executions += 1;
                assert_eq!(
                    executions, 1,
                    "completed Read must not repeat during retries"
                );
                send(&handle, &mut seq, read_result(exec.id)).await;
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::TextDelta(delta)) = update.message {
                    visible.push_str(&delta.text);
                }
            }
            _ => {}
        }
    }
    assert_eq!(executions, 1);
    assert_eq!(captured.lock().unwrap().len(), last_attempt);
    assert!(visible.contains("COMPLETED_TEXT_174"));
    for count in 2..=last_attempt {
        assert!(visible.contains(&format!("PARTIAL_174_{count:02}")));
    }
    let status: String = sqlx::query_scalar("SELECT status FROM runs WHERE cursor_request_id = ?")
        .bind("first-run")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(status, "failed");
    registry.shutdown().await;
    store.pool().close().await;
    drop(output);
    drop(handle);
    drop(registry);
    drop(store);

    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let registry = TransportRegistry::new(
        reopened.clone(),
        provider,
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("resumed-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut resume = resume_request(checkpoint.expect("failed run published a checkpoint"));
    if matches!(resume_from, Resume::Local) {
        let Some(pb::agent_client_message::Message::RunRequest(request)) = resume.message.as_mut()
        else {
            unreachable!()
        };
        request.conversation_state = None;
    }
    let mut seq = 0;
    send(&handle, &mut seq, resume).await;
    let mut resumed_text = String::new();
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(15), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(
                serde_json::from_slice::<Value>(&payload).unwrap(),
                json!({})
            );
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                panic!("Resume must not execute the completed Read again");
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::TextDelta(delta)) = update.message {
                    resumed_text.push_str(&delta.text);
                }
            }
            _ => {}
        }
    }
    assert_eq!(resumed_text, "RESUMED_174");
    let requests = captured.lock().unwrap().clone();
    assert_eq!(requests.len(), last_attempt + 1);
    for pair in requests.windows(2) {
        assert!(
            pair[1]["messages"]
                .as_array()
                .unwrap()
                .starts_with(pair[0]["messages"].as_array().unwrap()),
            "actual HTTP message history must preserve its complete prefix"
        );
        let mut previous = pair[0].clone();
        let mut next = pair[1].clone();
        previous.as_object_mut().unwrap().remove("messages");
        next.as_object_mut().unwrap().remove("messages");
        assert_eq!(
            previous, next,
            "tools and other request fields remain stable"
        );
    }
    for request in &requests {
        let messages = request["messages"].to_string();
        assert_eq!(messages.matches("You are now in Agent mode.").count(), 1);
        assert_eq!(
            messages.matches("You are still in **Agent Mode**").count(),
            1
        );
    }
    let recovered = requests.last().unwrap()["messages"].to_string();
    for marker in ["COMPLETED_TEXT_174", "READ_RESULT_172"] {
        assert_eq!(recovered.matches(marker).count(), 1);
    }
    for count in 2..=last_attempt {
        assert_eq!(
            recovered
                .matches(&format!("PARTIAL_174_{count:02}"))
                .count(),
            usize::from(!reject_retry || count != last_attempt)
        );
    }
    let status: String = sqlx::query_scalar("SELECT status FROM runs WHERE cursor_request_id = ?")
        .bind("resumed-run")
        .fetch_one(reopened.pool())
        .await
        .unwrap();
    assert_eq!(status, "completed");
    registry.shutdown().await;
    reopened.pool().close().await;
    server.abort();
}
