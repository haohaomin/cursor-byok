//! Exercises live Cursor ordering and checkpoint replay without a desktop client.
#[path = "support/checkpoint_cache.rs"]
mod cache;
#[path = "tool_presentation/edits.rs"]
mod edits;
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "tool_presentation/goals.rs"]
mod goals;
#[path = "tool_presentation/shell_approval.rs"]
mod shell_approval;
#[path = "tool_presentation/todos.rs"]
mod todos;

use cursor_server::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportRegistry,
    },
    model::{ConversationId, MessageContent, ProjectedContent},
    provider::{FinishReason, ModelEvent},
    store::BlobId,
};
use prost::Message;
use std::{collections::HashSet, sync::Arc, time::Duration};

#[tokio::test]
async fn shell_success_precedes_trailing_text_and_thinking() {
    exercise("success", 1).await;
}
#[tokio::test]
async fn shell_failure_precedes_trailing_text_and_thinking() {
    exercise("failure", 1).await;
}
#[tokio::test]
async fn shell_rejection_precedes_trailing_text_and_thinking() {
    exercise("rejected", 1).await;
}
#[tokio::test]
async fn background_ack_releases_text_without_waiting_for_process_exit() {
    exercise("background", 1).await;
}
#[tokio::test]
async fn all_tools_complete_before_interleaved_text_is_released() {
    exercise("success", 2).await;
}

#[tokio::test]
async fn cancel_settles_tools_then_preserves_narration_without_another_model_call() {
    exercise("cancel", 1).await;
}

#[tokio::test]
async fn provider_retry_closes_partial_tools_before_releasing_narration() {
    exercise("retry", 1).await;
}

#[tokio::test]
async fn reversed_parallel_results_settle_every_card_before_text() {
    exercise("out_of_order", 2).await;
}

#[tokio::test]
async fn issue301_single_line_cjk_json_survives_live_card_and_replay() {
    for repetitions in [500, 3000] {
        let text = format!(
            "{{\"head\":\"ISSUE301_HEAD\",\"body\":\"{}\",\"tail\":\"ISSUE301_TAIL\"}}\n",
            "中文终端测试🙂".repeat(repetitions)
        );
        assert_eq!(text.lines().count(), 1);
        assert!(text.len() > 8192);
        assert!((8192..text.len())
            .step_by(8192)
            .any(|i| !text.is_char_boundary(i)));
        let mut chunks = Vec::new();
        let mut offset = 0;
        while offset < text.len() {
            let mut end = (offset + 8192).min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            chunks.push(&text.as_bytes()[offset..end]);
            offset = end;
        }
        exercise_with_stdout("success", 1, Some(&text), &chunks).await;
        println!("issue301 bytes={} live_delta=complete final_card=nonempty replay=matching provider=nonempty", text.len());
    }
}

#[tokio::test]
async fn issue301_malformed_http_stdout_reaches_live_card_replay_and_model() {
    let chunks: &[&[u8]] = &[
        "ISSUE301_HEAD中文终端测试🙂".as_bytes(),
        b"before-\xff-after",
        "末尾 ISSUE301_TAIL".as_bytes(),
    ];
    let expected = "ISSUE301_HEAD中文终端测试🙂before-�-after末尾 ISSUE301_TAIL";
    exercise_with_stdout("success", 1, Some(expected), chunks).await;
}

async fn post_stdout(app: &axum::Router, seqno: i64, exec_id: u32, chunk: &[u8]) {
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use cursor_server::cursor::protocol::proto::aiserver::v1 as ai;
    use tower::ServiceExt;

    // Keep the generated protobuf envelope and replace only the string's raw
    // bytes. This allows malformed input without changing any length prefix.
    let data = "x".repeat(chunk.len());
    let message = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(
            pb::ExecClientMessage {
                id: exec_id,
                message: Some(pb::exec_client_message::Message::ShellStream(
                    pb::ShellStream {
                        event: Some(pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
                            data: data.clone(),
                        })),
                    },
                )),
                ..Default::default()
            },
        )),
    };
    let mut data_binary = message.encode_to_vec();
    assert!(data_binary.ends_with(data.as_bytes()));
    let start = data_binary.len() - chunk.len();
    data_binary[start..].copy_from_slice(chunk);
    if std::str::from_utf8(chunk).is_err() {
        assert!(pb::AgentClientMessage::decode(data_binary.as_slice()).is_err());
    }
    let request = ai::BidiAppendRequest {
        request_id: Some(ai::BidiRequestId {
            request_id: "presentation-request".into(),
        }),
        append_seqno: seqno,
        data_binary,
        ..Default::default()
    };
    let response = app
        .clone()
        .oneshot(
            Request::post("/aiserver.v1.BidiService/BidiAppend")
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(request.encode_to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

async fn exercise(outcome: &str, count: usize) {
    exercise_with_stdout(outcome, count, None, &[]).await;
}

async fn exercise_with_stdout(outcome: &str, count: usize, stdout: Option<&str>, chunks: &[&[u8]]) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = vec![
        ModelEvent::Start {
            model_call_id: "model-0".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("before".into()),
        ModelEvent::TextEnd,
    ];
    for index in 0..count {
        events.extend([
            ModelEvent::ToolCallStart {
                index,
                call_id: format!("shell-{index}"),
                name: "Shell".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index,
                delta: r#"{"command":"printf test","block_until_ms":10000}"#.into(),
            },
            ModelEvent::ToolCallEnd { index },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(format!("after-{index}")),
            ModelEvent::TextEnd,
            ModelEvent::ThinkingStart,
            ModelEvent::ThinkingDelta(format!("thinking-{index}")),
            ModelEvent::ThinkingEnd,
        ]);
    }
    events.push(ModelEvent::Done(FinishReason::ToolUse));
    if outcome == "retry" {
        events.pop();
        provider.push_results(
            events
                .into_iter()
                .map(Ok)
                .chain([Err(cursor_server::Error::Provider(
                    "stream disconnected".into(),
                ))])
                .collect(),
        );
    } else {
        provider.push(events);
    }
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "model-1".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("final".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    );
    let handle = registry
        .get_or_create("presentation-request")
        .await
        .unwrap();
    let mut output = handle.subscribe();
    let mut seqno = 0;
    handle
        .command(TransportCommand::Append {
            seqno,
            message: Box::new(client_run()),
        })
        .await
        .unwrap();
    seqno += 1;
    let mut unfinished = HashSet::new();
    let mut completed = 0;
    let mut transcript = Vec::new();
    let mut checkpoint = None;
    let mut exec_ids = Vec::new();
    let mut live_stdout = String::new();
    let mut final_stdout = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            if outcome == "cancel" {
                let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                assert_eq!(error["error"]["code"], "canceled");
                assert_eq!(provider.requests().len(), 1);
                break;
            }
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        let server = pb::AgentServerMessage::decode(payload).unwrap();
        let reply = match server.message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                Some(pb::AgentClientMessage {
                    message: Some(pb::agent_client_message::Message::KvClientMessage(
                        pb::KvClientMessage {
                            id: kv.id,
                            message: Some(pb::kv_client_message::Message::SetBlobResult(
                                pb::SetBlobResult { error: None },
                            )),
                        },
                    )),
                })
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::ShellStreamArgs(_))
                ));
                if !chunks.is_empty() {
                    let router = cursor_server::api::cursor::router(
                        registry.clone(),
                        cursor_server::network::NetworkClients::new(store.clone()),
                    )
                    .unwrap();
                    for chunk in chunks {
                        post_stdout(&router, seqno, exec.id, chunk).await;
                        seqno += 1;
                    }
                }
                if outcome == "out_of_order" {
                    exec_ids.push(exec.id);
                    if exec_ids.len() < count {
                        continue;
                    }
                    // Return both results without waiting for their completion events.
                    // The store can settle the round ahead of the output consumer.
                    handle
                        .command(TransportCommand::Append {
                            seqno,
                            message: Box::new(shell_result(exec_ids[1], "success")),
                        })
                        .await
                        .unwrap();
                    seqno += 1;
                    handle
                        .command(TransportCommand::Append {
                            seqno,
                            message: Box::new(shell_close(exec_ids[1])),
                        })
                        .await
                        .unwrap();
                    seqno += 1;
                    Some(shell_result(exec_ids[0], "success"))
                } else if outcome == "cancel" {
                    Some(pb::AgentClientMessage {
                        message: Some(pb::agent_client_message::Message::ConversationAction(
                            pb::ConversationAction {
                                action: Some(pb::conversation_action::Action::CancelAction(
                                    pb::CancelAction::default(),
                                )),
                                ..Default::default()
                            },
                        )),
                    })
                } else {
                    Some(shell_result(exec.id, outcome))
                }
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                checkpoint = Some(state);
                None
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::ToolCallDelta(delta)) => {
                        if let Some(pb::tool_call_delta::Delta::ShellToolCallDelta(shell)) =
                            delta.tool_call_delta.and_then(|d| d.delta)
                        {
                            if let Some(pb::shell_tool_call_delta::Delta::Stdout(chunk)) =
                                shell.delta
                            {
                                live_stdout.push_str(&chunk.content);
                            }
                        }
                    }
                    Some(pb::interaction_update::Message::PartialToolCall(call)) => {
                        unfinished.insert(call.call_id);
                    }
                    Some(pb::interaction_update::Message::ToolCallCompleted(call)) => {
                        assert!(unfinished.remove(&call.call_id));
                        completed += 1;
                        let tool = call.tool_call.unwrap().tool.unwrap();
                        if outcome == "retry" {
                            let pb::tool_call::Tool::McpToolCall(mcp) = tool else {
                                panic!("expected failed partial call");
                            };
                            assert!(matches!(
                                mcp.result.unwrap().result,
                                Some(pb::mcp_tool_result::Result::Error(_))
                            ));
                        } else {
                            let pb::tool_call::Tool::ShellToolCall(shell) = tool else {
                                panic!("expected Shell");
                            };
                            let result = shell.result.unwrap();
                            if let Some(text) = stdout {
                                let Some(pb::shell_result::Result::Success(success)) =
                                    &result.result
                                else {
                                    panic!("expected successful Shell result")
                                };
                                assert_shell_stdout(text, &success.stdout);
                                assert_shell_stdout(
                                    text,
                                    success.interleaved_output.as_deref().unwrap(),
                                );
                                final_stdout = Some(success.stdout.clone());
                            }
                            match outcome {
                                "cancel" => assert!(matches!(
                                    result.result,
                                    Some(pb::shell_result::Result::Failure(ref failure))
                                        if failure.aborted && failure.stderr.contains("cancelled")
                                )),
                                "failure" => assert!(matches!(
                                    result.result,
                                    Some(pb::shell_result::Result::Failure(_))
                                )),
                                "rejected" => assert!(matches!(
                                    result.result,
                                    Some(pb::shell_result::Result::Rejected(_))
                                )),
                                "background" => assert_eq!(result.is_background, Some(true)),
                                _ => assert!(matches!(
                                    result.result,
                                    Some(pb::shell_result::Result::Success(_))
                                )),
                            }
                        }
                        transcript.push(format!("tool:{}", call.call_id));
                    }
                    Some(pb::interaction_update::Message::TextDelta(delta)) => {
                        assert!(
                            unfinished.is_empty(),
                            "Cursor cancels unfinished tool cards on text: {unfinished:?}"
                        );
                        if delta.text == "before" {
                            assert_eq!(completed, 0);
                        } else {
                            assert_eq!(completed, count);
                        }
                        transcript.push(format!("text:{}", delta.text));
                    }
                    Some(pb::interaction_update::Message::ThinkingDelta(delta)) => {
                        assert!(
                            unfinished.is_empty(),
                            "Cursor cancels unfinished tool cards on thinking"
                        );
                        assert_eq!(completed, count);
                        transcript.push(format!("thinking:{}", delta.text));
                    }
                    Some(pb::interaction_update::Message::ThinkingCompleted(_)) => {
                        assert!(unfinished.is_empty());
                    }
                    _ => {}
                }
                None
            }
            _ => None,
        };
        if let Some(message) = reply {
            let close_id = match &message.message {
                Some(pb::agent_client_message::Message::ExecClientMessage(exec))
                    if matches!(
                        exec.message,
                        Some(pb::exec_client_message::Message::ShellStream(_))
                    ) =>
                {
                    Some(exec.id)
                }
                _ => None,
            };
            handle
                .command(TransportCommand::Append {
                    seqno,
                    message: Box::new(message),
                })
                .await
                .unwrap();
            seqno += 1;
            if let Some(id) = close_id {
                handle
                    .command(TransportCommand::Append {
                        seqno,
                        message: Box::new(shell_close(id)),
                    })
                    .await
                    .unwrap();
                seqno += 1;
            }
        }
    }
    assert_eq!(completed, count);
    if let Some(text) = stdout {
        assert_eq!(
            live_stdout, text,
            "live wire output must preserve every character"
        );
    }
    let mut expected = vec!["text:before".to_string()];
    if outcome == "out_of_order" {
        expected.extend((0..count).rev().map(|i| format!("tool:shell-{i}")));
    } else {
        expected.extend((0..count).map(|i| format!("tool:shell-{i}")));
    }
    for i in 0..count {
        expected.extend([format!("text:after-{i}"), format!("thinking:thinking-{i}")]);
    }
    if outcome != "cancel" {
        expected.push("text:final".into());
    }
    assert_eq!(transcript, expected);
    // Replay uses the exact same presentation order as the live stream.
    let mut replay = Vec::new();
    for id in checkpoint.unwrap().turns {
        let bytes = store
            .get_blob(&BlobId::from_bytes(&id).unwrap())
            .await
            .unwrap()
            .unwrap();
        let wrapper = pb::ConversationTurnStructure::decode(bytes.as_slice()).unwrap();
        if let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
            wrapper.turn
        {
            let mut text_indices = Vec::new();
            for (index, id) in turn.steps.into_iter().enumerate() {
                let bytes = store
                    .get_blob(&BlobId::from_bytes(&id).unwrap())
                    .await
                    .unwrap()
                    .unwrap();
                let step = pb::ConversationStep::decode(bytes.as_slice()).unwrap();
                match step.message.unwrap() {
                    pb::conversation_step::Message::AssistantMessage(m) => {
                        text_indices.push(index as u32);
                        replay.push(format!("text:{}", m.text))
                    }
                    pb::conversation_step::Message::ThinkingMessage(m) => {
                        replay.push(format!("thinking:{}", m.text))
                    }
                    pb::conversation_step::Message::ToolCall(t) => {
                        if outcome == "cancel" {
                            let Some(pb::tool_call::Tool::ShellToolCall(shell)) = &t.tool else {
                                panic!("expected the stopped Shell in the replay")
                            };
                            assert!(matches!(
                                shell.result.as_ref().and_then(|result| result.result.as_ref()),
                                Some(pb::shell_result::Result::Failure(failure))
                                    if failure.aborted && failure.stderr.contains("cancelled")
                            ));
                        }
                        if stdout.is_some() {
                            let Some(pb::tool_call::Tool::ShellToolCall(shell)) = &t.tool else {
                                panic!("expected replay Shell card")
                            };
                            let Some(pb::shell_result::Result::Success(success)) =
                                shell.result.as_ref().and_then(|r| r.result.as_ref())
                            else {
                                panic!("expected replay stdout")
                            };
                            assert_eq!(Some(&success.stdout), final_stdout.as_ref());
                        }
                        replay.push(format!("tool:{}", t.tool_call_id.unwrap()))
                    }
                }
            }
            assert_eq!(turn.assistant_text_steps_recorded, Some(true));
            assert_eq!(turn.assistant_text_step_indices, text_indices);
        }
    }
    assert_eq!(replay, expected);
    let requests = provider.requests();
    assert_eq!(requests.len(), if outcome == "cancel" { 1 } else { 2 });
    if outcome != "cancel" {
        assert!(requests[1].history.starts_with(&requests[0].history));
        if let Some(text) = stdout {
            let result = requests[1]
                .history
                .iter()
                .find_map(|m| match &m.content {
                    ProjectedContent::ToolResult(result) => Some(result),
                    _ => None,
                })
                .expect("provider must receive Shell result");
            assert_shell_stdout(text, &result.content);
        }
    }
    let messages = store
        .load_current_messages(&ConversationId::new("presentation-conversation"))
        .await
        .unwrap();
    let expected_text = format!(
        "before{}",
        (0..count).map(|i| format!("after-{i}")).collect::<String>()
    );
    let has_attempt_text = messages.iter().any(
        |m| matches!(&m.content, MessageContent::Assistant { text, .. } if text == &expected_text),
    );
    assert!(
        has_attempt_text,
        "interrupted text must remain in canonical history"
    );
}

fn assert_shell_stdout(original: &str, displayed: &str) {
    assert!(displayed.contains("ISSUE301_HEAD"));
    assert!(displayed.contains("ISSUE301_TAIL"));
    assert!(displayed.contains("中文终端测试🙂"));
    assert_eq!(
        displayed.contains('\u{fffd}'),
        original.contains('\u{fffd}')
    );
    if original.len() <= 16 * 1024 {
        assert_eq!(displayed, original);
    } else {
        assert!(displayed.contains("[truncated:"));
        assert!(displayed.contains("omitted middle"));
    }
}

fn shell_close(id: u32) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientControlMessage(
            pb::ExecClientControlMessage {
                message: Some(pb::exec_client_control_message::Message::StreamClose(
                    pb::ExecClientStreamClose { id },
                )),
            },
        )),
    }
}

fn shell_result(id: u32, outcome: &str) -> pb::AgentClientMessage {
    let event = match outcome {
        "background" => pb::shell_stream::Event::Backgrounded(pb::ShellStreamBackgrounded {
            shell_id: 42,
            command: "printf test".into(),
            working_directory: "/tmp".into(),
            pid: Some(1234),
            ms_to_wait: Some(10000),
            reason: Some(pb::ShellBackgroundReason::Timeout as i32),
        }),
        "rejected" => pb::shell_stream::Event::Rejected(pb::ShellRejected {
            reason: "User rejected".into(),
            ..Default::default()
        }),
        _ => pb::shell_stream::Event::Exit(pb::ShellStreamExit {
            code: if outcome == "failure" { 1 } else { 0 },
            ..Default::default()
        }),
    };
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(
            pb::ExecClientMessage {
                id,
                message: Some(pb::exec_client_message::Message::ShellStream(
                    pb::ShellStream { event: Some(event) },
                )),
                ..Default::default()
            },
        )),
    }
}

fn client_run() -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("presentation-conversation".into()),
                run_id: Some("presentation-request".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "test-model".into(),
                    ..Default::default()
                }),
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "test tool presentation".into(),
                                message_id: "presentation-user".into(),
                                mode: pb::AgentMode::Agent as i32,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    }
}

async fn cancel_at_blob(
    registry: &TransportRegistry,
    request: pb::AgentClientMessage,
    target: &[u8],
) {
    let handle = registry.get_or_create("cancel-recovery").await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(request),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    let mut cancelled = false;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .expect("recovery cancellation must not wait for a KV ACK")
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert!(cancelled);
            let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(error["error"]["code"], "canceled");
            return;
        }
        let server = pb::AgentServerMessage::decode(payload).unwrap();
        assert!(
            !matches!(
                server.message,
                Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_))
            ),
            "do not publish checkpoints before recovery ACK"
        );
        if let Some(pb::agent_server_message::Message::KvServerMessage(kv)) = server.message {
            assert!(!cancelled, "do not send more blobs after cancellation");
            let Some(pb::kv_server_message::Message::SetBlobArgs(args)) = kv.message else {
                panic!("expected recovery blob")
            };
            assert_eq!(
                BlobId::digest(&args.blob_data).as_bytes(),
                args.blob_id.as_slice()
            );
            let message = if args.blob_id == target {
                cancelled = true;
                pb::agent_client_message::Message::ConversationAction(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::CancelAction(
                        pb::CancelAction::default(),
                    )),
                    ..Default::default()
                })
            } else {
                pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                    id: kv.id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult { error: None },
                    )),
                })
            };
            handle
                .command(TransportCommand::Append {
                    seqno,
                    message: Box::new(pb::AgentClientMessage {
                        message: Some(message),
                    }),
                })
                .await
                .unwrap();
            seqno += 1;
        }
    }
}
