//! Unsupported generation remains a tool error, never a conversation failure.
//! Uses synthetic client replies and FakeProvider; no image service is called.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        tools::{
            runtime::{CursorToolRuntime, ExecContext},
            ClientToolEvent, ToolBatchState, ToolDispatcher,
        },
        TransportCommand, TransportRegistry,
    },
    model::{ProjectedContent, ToolCall},
    provider::{FinishReason, ModelEvent},
    store::BlobId,
};
use prost::Message;
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
    time::Duration,
};

fn approval(id: u32, approved: bool) -> pb::InteractionResponse {
    pb::InteractionResponse {
        id,
        result: Some(
            pb::interaction_response::Result::GenerateImageRequestResponse(
                pb::GenerateImageRequestResponse {
                    result: Some(if approved {
                        pb::generate_image_request_response::Result::Approved(
                            pb::generate_image_request_response::Approved {
                                description: "An original banner with blue geometric shapes".into(),
                            },
                        )
                    } else {
                        pb::generate_image_request_response::Result::Rejected(
                            pb::generate_image_request_response::Rejected {
                                reason: "User declined image generation".into(),
                            },
                        )
                    }),
                },
            ),
        ),
    }
}

async fn reserved() -> (ToolDispatcher, u32) {
    let dispatcher = ToolDispatcher::new(CursorToolRuntime::default());
    let args = json!({"description":"An original banner with blue geometric shapes", "filename":"banner.png"});
    let call = ToolCall {
        index: 0,
        call_id: "image-call".into(),
        model_call_id: "model-call".into(),
        name: "GenerateImage".into(),
        arguments_text: args.to_string(),
        arguments: args,
        argument_error: None,
    };
    let calls = dispatcher
        .start_batch(
            &[call],
            ToolBatchState {
                completed: &HashSet::new(),
                started: &HashSet::new(),
                response_text: "",
                response_thinking: "",
                goal_state: None,
                todo_state: None,
            },
            &[],
            &BTreeMap::new(),
            &ExecContext::default(),
        )
        .await
        .unwrap();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].completion.is_none());
    let query = calls[0]
        .messages
        .iter()
        .find_map(|m| match m.message.as_ref() {
            Some(pb::agent_server_message::Message::InteractionQuery(q)) => Some(q),
            _ => None,
        })
        .unwrap();
    assert!(matches!(
        query.query,
        Some(pb::interaction_query::Query::GenerateImageRequestQuery(_))
    ));
    (dispatcher, query.id)
}

fn image_error(tool: &pb::ToolCall) -> &str {
    let Some(pb::tool_call::Tool::GenerateImageToolCall(tool)) = tool.tool.as_ref() else {
        panic!("expected image card")
    };
    let Some(pb::generate_image_result::Result::Error(error)) =
        tool.result.as_ref().and_then(|r| r.result.as_ref())
    else {
        panic!("expected image error, never success")
    };
    &error.error
}

#[tokio::test]
async fn unavailable_image_executor_returns_one_typed_error() {
    let (dispatcher, id) = reserved().await;
    let ClientToolEvent::Completed(result) = dispatcher
        .interaction_response(&approval(id, true))
        .await
        .expect("unsupported generation must not fail the conversation")
    else {
        panic!("expected completion")
    };
    assert_eq!(result.result().call_id, "image-call");
    assert!(result.result().is_error);
    assert!(result.result().image.is_none());
    assert_eq!(result.result().content, image_error(result.tool_call()));
    assert!(result.result().content.contains("No image was generated"));
    assert!(matches!(
        dispatcher
            .interaction_response(&approval(id, true))
            .await
            .unwrap(),
        ClientToolEvent::Pending
    ));
}

#[tokio::test]
async fn declined_image_preserves_the_user_reason() {
    let (dispatcher, id) = reserved().await;
    let ClientToolEvent::Completed(result) = dispatcher
        .interaction_response(&approval(id, false))
        .await
        .unwrap()
    else {
        panic!("expected completion")
    };
    assert!(result.result().is_error);
    assert!(result.result().image.is_none());
    assert_eq!(
        image_error(result.tool_call()),
        "User declined image generation"
    );
    assert_eq!(result.result().content, "User declined image generation");
}

#[tokio::test]
async fn interrupted_image_ignores_late_approval() {
    let (dispatcher, id) = reserved().await;
    dispatcher.interrupt_for_message().await;
    assert!(matches!(
        dispatcher
            .interaction_response(&approval(id, true))
            .await
            .unwrap(),
        ClientToolEvent::Pending
    ));
}

#[tokio::test]
async fn two_image_errors_keep_read_result_and_allow_model_continuation() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = vec![ModelEvent::Start {
        model_call_id: "first".into(),
    }];
    for (index, (id, tool, args)) in [
        (
            "image-a",
            "GenerateImage",
            json!({"description":"An original blue banner", "filename":"a.png"}),
        ),
        (
            "image-b",
            "GenerateImage",
            json!({"description":"An original green banner", "filename":"b.png"}),
        ),
        ("read", "Read", json!({"path":"/workspace/existing.txt"})),
    ]
    .into_iter()
    .enumerate()
    {
        events.extend([
            ModelEvent::ToolCallStart {
                index,
                call_id: id.into(),
                name: tool.into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index,
                delta: args.to_string(),
            },
            ModelEvent::ToolCallEnd { index },
        ]);
    }
    events.push(ModelEvent::Done(FinishReason::ToolUse));
    provider.push(events);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "second".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("Images unavailable; existing file was read.".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("image-errors").await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::RunRequest(
                    pb::AgentRunRequest {
                        conversation_id: Some("image-errors-conversation".into()),
                        requested_model: Some(pb::RequestedModel {
                            model_id: "test-model".into(),
                            ..Default::default()
                        }),
                        action: Some(pb::ConversationAction {
                            action: Some(pb::conversation_action::Action::UserMessageAction(
                                pb::UserMessageAction {
                                    user_message: Some(pb::UserMessage {
                                        text: "Generate two banners and read the existing file"
                                            .into(),
                                        message_id: "user".into(),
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
            }),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    let mut queries = Vec::new();
    let mut cards = Vec::new();
    let mut exec_paths = Vec::new();
    let mut checkpoint = false;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&data).unwrap();
            assert!(
                end.get("error").is_none(),
                "tool failure escaped into stream failure: {end}"
            );
            break;
        }
        let server = pb::AgentServerMessage::decode(data).unwrap();
        let mut replies = Vec::new();
        match server.message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let response = match kv.message.unwrap() {
                    pb::kv_server_message::Message::SetBlobArgs(_) => {
                        pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult {
                            error: None,
                        })
                    }
                    pb::kv_server_message::Message::GetBlobArgs(args) => {
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: store
                                .get_blob(&BlobId::from_bytes(&args.blob_id).unwrap())
                                .await
                                .unwrap(),
                            error: None,
                        })
                    }
                };
                replies.push(pb::agent_client_message::Message::KvClientMessage(
                    pb::KvClientMessage {
                        id: kv.id,
                        message: Some(response),
                    },
                ));
            }
            Some(pb::agent_server_message::Message::InteractionQuery(query)) => {
                assert!(matches!(
                    query.query,
                    Some(pb::interaction_query::Query::GenerateImageRequestQuery(_))
                ));
                queries.push(query.id);
                if queries.len() == 2 {
                    // Reverse response order and replay one response; each tool still completes once.
                    for id in [queries[1], queries[0], queries[1]] {
                        replies.push(pb::agent_client_message::Message::InteractionResponse(
                            approval(id, true),
                        ));
                    }
                }
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                let Some(pb::exec_server_message::Message::ReadArgs(args)) = exec.message else {
                    panic!("image failure must not generate Write or Shell execution")
                };
                exec_paths.push(args.path.clone());
                replies.push(pb::agent_client_message::Message::ExecClientMessage(
                    pb::ExecClientMessage {
                        id: exec.id,
                        message: Some(pb::exec_client_message::Message::ReadResult(
                            pb::ReadResult {
                                result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                                    path: args.path,
                                    output: Some(pb::read_success::Output::Content(
                                        "existing file contents".into(),
                                    )),
                                    total_lines: 1,
                                    ..Default::default()
                                })),
                            },
                        )),
                        ..Default::default()
                    },
                ));
                replies.push(pb::agent_client_message::Message::ExecClientControlMessage(
                    pb::ExecClientControlMessage {
                        message: Some(pb::exec_client_control_message::Message::StreamClose(
                            pb::ExecClientStreamClose { id: exec.id },
                        )),
                    },
                ));
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(completed)) =
                    update.message
                {
                    cards.push(completed.tool_call.unwrap());
                }
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_)) => {
                checkpoint = true
            }
            _ => {}
        }
        for message in replies {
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
    assert_eq!(queries.len(), 2);
    assert_eq!(exec_paths, ["/workspace/existing.txt"]);
    assert_eq!(cards.len(), 3);
    assert_eq!(
        cards
            .iter()
            .filter(|c| matches!(c.tool, Some(pb::tool_call::Tool::GenerateImageToolCall(_))))
            .count(),
        2
    );
    for card in cards
        .iter()
        .filter(|c| matches!(c.tool, Some(pb::tool_call::Tool::GenerateImageToolCall(_))))
    {
        assert!(image_error(card).contains("No image was generated"));
    }
    assert!(checkpoint);
    let requests = provider.requests();
    assert_eq!(requests.len(), 2, "tool errors must allow one continuation");
    assert!(requests[1].history.starts_with(&requests[0].history));
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(
        !requests[0]
            .prompt
            .tools
            .iter()
            .any(|tool| tool.name == "GenerateImage"),
        "this failure boundary does not advertise unsupported image generation"
    );
    let results = requests[1]
        .history
        .iter()
        .filter_map(|m| match &m.content {
            ProjectedContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 3);
    for id in ["image-a", "image-b"] {
        let result = results.iter().find(|r| r.call_id == id).unwrap();
        assert!(result.is_error);
        assert!(result.image.is_none());
    }
    let read = results.iter().find(|r| r.call_id == "read").unwrap();
    assert!(!read.is_error);
    assert!(read.content.contains("existing file contents"));
}
