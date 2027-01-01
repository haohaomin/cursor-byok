//! Full synthetic Cursor transport, two provider turns and a local official RPC mock.
use super::*;
use crate::{
    cursor::{protocol::connect, TransportCommand},
    model::{ModelRequest, ProjectedContent, ToolResultMedia},
    provider::{FinishReason, ModelEvent},
};
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tower::ServiceExt;

#[derive(Clone, Default)]
struct ImageProvider(Arc<std::sync::Mutex<Vec<ModelRequest>>>);
impl Provider for ImageProvider {
    fn stream(
        &self,
        invocation: ModelInvocation,
        _: tokio_util::sync::CancellationToken,
    ) -> ProviderStream {
        let mut requests = self.0.lock().unwrap();
        requests.push(invocation.request);
        let events = if requests.len() == 1 {
            vec![
                ModelEvent::Start {
                    model_call_id: "make-image".into(),
                },
                ModelEvent::ToolCallStart {
                    index: 0,
                    call_id: "image".into(),
                    name: "GenerateImage".into(),
                },
                ModelEvent::ToolCallArgumentsDelta {
                    index: 0,
                    delta: r#"{"description":"simple icon","filename":"icon.png"}"#.into(),
                },
                ModelEvent::ToolCallEnd { index: 0 },
                ModelEvent::ToolCallStart {
                    index: 1,
                    call_id: "wide".into(),
                    name: "GenerateImage".into(),
                },
                ModelEvent::ToolCallArgumentsDelta {
                    index: 1,
                    delta: r#"{"description":"wide icon","filename":"icon.png"}"#.into(),
                },
                ModelEvent::ToolCallEnd { index: 1 },
                ModelEvent::Done(FinishReason::ToolUse),
            ]
        } else {
            vec![
                ModelEvent::Start {
                    model_call_id: "continue".into(),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("Image saved".into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::Stop),
            ]
        };
        Box::pin(futures_util::stream::iter(events.into_iter().map(Ok)))
    }
}

#[tokio::test]
async fn official_image_pair_survives_reversed_writes_and_preserves_the_provider_prefix() {
    let h = harness().await;
    h.store
        .set_image_generation_settings(
            serde_json::from_value(
                serde_json::json!({"enabled":true,"keep_originals":true,"output_directory":"design/图标"}),
            )
            .unwrap(),
        )
        .await
        .unwrap();
    let model: crate::model::ModelConfigInput = serde_json::from_value(serde_json::json!({
        "sort_order":0, "display_name":"Image fixture", "type":"openai", "base_url":"http://127.0.0.1:1", "api_key":"synthetic-provider-key", "tooltip_data":"Image fixture", "model_id":"byok-model"
    })).unwrap();
    let model_id = h.store.create_model(&model).await.unwrap().model_hash;
    let provider = ImageProvider::default();
    let registry = TransportRegistry::new(
        h.store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("image-conversation").await.unwrap();
    let mut output = handle.subscribe();
    let client_message = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("image-conversation".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id,
                    ..Default::default()
                }),
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "Generate two icons".into(),
                                message_id: "user-image".into(),
                                mode: pb::AgentMode::Agent as i32,
                                ..Default::default()
                            }),
                            request_context: Some(pb::RequestContext {
                                env: Some(pb::RequestContextEnv {
                                    project_folder: "/remote/.cursor/projects/example".into(),
                                    artifacts_folder: Some("/remote/artifacts".into()),
                                    workspace_paths: vec![
                                        "vscode-remote://ssh-remote+host/remote/my%20project"
                                            .into(),
                                        "/other".into(),
                                    ],
                                    ..Default::default()
                                }),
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
    };
    let directory = tempfile::tempdir().unwrap();
    let knowledge = crate::cursor::services::knowledge::KnowledgeService::with_root(
        directory.path().join("rules"),
    )
    .unwrap();
    let router = crate::api::cursor::router_with_proxy(registry, h.proxy.clone(), knowledge);
    let append = ai::BidiAppendRequest {
        request_id: Some(ai::BidiRequestId {
            request_id: handle.request_id().into(),
        }),
        append_seqno: 0,
        data_binary: client_message.encode_to_vec(),
        ..Default::default()
    };
    let response = router
        .oneshot(
            Request::post("/aiserver.v1.BidiService/BidiAppend")
                .header("content-type", "application/proto")
                .header("authorization", "Bearer fixture-official-user-A")
                .body(Body::from(append.encode_to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut seqno = 1;
    let mut paths = std::collections::HashMap::new();
    let mut cards = Vec::new();
    let mut approvals = 0;
    let mut first_write = None;
    let mut checkpoint = false;
    loop {
        let frame = timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&data).unwrap();
            assert!(end.get("error").is_none(), "{end}");
            break;
        }
        let server = pb::AgentServerMessage::decode(data).unwrap();
        let reply = match server.message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let result = match kv.message.unwrap() {
                    pb::kv_server_message::Message::SetBlobArgs(_) => {
                        pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult {
                            error: None,
                        })
                    }
                    pb::kv_server_message::Message::GetBlobArgs(args) => {
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: h
                                .store
                                .get_blob(&BlobId::from_bytes(&args.blob_id).unwrap())
                                .await
                                .unwrap(),
                            error: None,
                        })
                    }
                };
                Some(pb::agent_client_message::Message::KvClientMessage(
                    pb::KvClientMessage {
                        id: kv.id,
                        message: Some(result),
                    },
                ))
            }
            Some(pb::agent_server_message::Message::InteractionQuery(query)) => {
                if approvals == 0 {
                    assert!(h.hits.lock().await.is_empty());
                    // A settings change during approval only applies to the next run.
                    h.store
                        .set_image_generation_settings(Default::default())
                        .await
                        .unwrap();
                }
                approvals += 1;
                let Some(pb::interaction_query::Query::GenerateImageRequestQuery(image)) =
                    query.query
                else {
                    panic!("image approval")
                };
                let description = match image.args.unwrap().description.as_str() {
                    "simple icon" => "approved icon",
                    "wide icon" => "approved wide icon",
                    _ => panic!("unexpected image"),
                };
                Some(pb::agent_client_message::Message::InteractionResponse(
                    pb::InteractionResponse {
                        id: query.id,
                        result: Some(
                            pb::interaction_response::Result::GenerateImageRequestResponse(
                                pb::GenerateImageRequestResponse {
                                    result: Some(
                                        pb::generate_image_request_response::Result::Approved(
                                            pb::generate_image_request_response::Approved {
                                                description: description.into(),
                                            },
                                        ),
                                    ),
                                },
                            ),
                        ),
                    },
                ))
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                let Some(pb::exec_server_message::Message::WriteArgs(args)) = exec.message else {
                    panic!("only native image write expected")
                };
                assert!(args
                    .path
                    .starts_with("/remote/my project/design/图标/icon-"));
                assert!(args.confine_to_workspace);
                let expected = match args.tool_call_id.as_str() {
                    "image" => png(),
                    "wide" => png_with_width(48),
                    _ => panic!("unexpected call {}", args.tool_call_id),
                };
                assert_eq!(args.file_bytes, expected);
                // The client resolves one workspace alias and omits the other saved path.
                let (confirmed, expected_path) = if args.tool_call_id == "image" {
                    let resolved = args.path.replace("/remote/my project/", "/remote/项目 A/");
                    (resolved.clone(), resolved)
                } else {
                    (" \u{feff}\n".into(), args.path)
                };
                assert!(paths.insert(args.tool_call_id, expected_path).is_none());
                Some(pb::agent_client_message::Message::ExecClientMessage(
                    pb::ExecClientMessage {
                        id: exec.id,
                        message: Some(pb::exec_client_message::Message::WriteResult(
                            pb::WriteResult {
                                result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                                    path: confirmed,
                                    ..Default::default()
                                })),
                            },
                        )),
                        ..Default::default()
                    },
                ))
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(completed)) =
                    update.message
                {
                    let Some(pb::tool_call::Tool::GenerateImageToolCall(card)) =
                        completed.tool_call.unwrap().tool
                    else {
                        panic!("image card")
                    };
                    let Some(pb::generate_image_result::Result::Success(success)) =
                        card.result.unwrap().result
                    else {
                        panic!("saved image")
                    };
                    cards.push(success);
                }
                None
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_)) => {
                checkpoint = true;
                None
            }
            _ => None,
        };
        // Both writes must be in flight before the client confirms the second one first.
        let is_write = matches!(
            reply,
            Some(pb::agent_client_message::Message::ExecClientMessage(_))
        );
        if is_write && paths.len() == 1 {
            first_write = reply;
            continue;
        }
        let delayed = if is_write { first_write.take() } else { None };
        for message in reply.into_iter().chain(delayed) {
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
    assert!(checkpoint);
    let ids = h
        .store
        .generated_image_ids("image-conversation")
        .await
        .unwrap();
    assert_eq!(approvals, 2);
    assert_eq!(paths.len(), 2);
    assert_ne!(
        crate::cursor::client_path::file_name(&paths["image"]),
        crate::cursor::client_path::file_name(&paths["wide"])
    );
    assert_eq!(ids.len(), 2);
    let mut originals = Vec::new();
    for id in ids {
        let (mime, original) = h
            .store
            .generated_image("image-conversation", id)
            .await
            .unwrap();
        assert_eq!(mime, "image/png");
        originals.push(original);
    }
    assert!(originals.contains(&png()));
    assert!(originals.contains(&png_with_width(48)));
    assert_eq!(cards.len(), 2);
    for (id, width) in [("image", 32), ("wide", 48)] {
        let card = cards
            .iter()
            .find(|card| card.file_path == paths[id])
            .unwrap_or_else(|| panic!("missing image card for {}", paths[id]));
        let (image, _, _) = files::decode(&png_with_width(width), Some("image/png")).unwrap();
        assert_eq!(
            STANDARD.decode(&card.image_data).unwrap(),
            files::preview(&image).unwrap()
        );
    }
    let requests = provider.0.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0]
        .prompt
        .tools
        .iter()
        .any(|tool| tool.name == "GenerateImage"));
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let results: Vec<_> = requests[1]
        .history
        .iter()
        .filter_map(|m| match &m.content {
            ProjectedContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .collect();
    assert_eq!(results.len(), 2);
    for result in results {
        assert!(!result.is_error);
        let Some(ToolResultMedia::File(image)) = &result.image else {
            panic!("file reference")
        };
        assert_eq!(image.path, paths.remove(&result.call_id).unwrap());
        assert_eq!(
            result.content,
            format!("Generated image saved to {}", image.path)
        );
        assert!(!result.content.contains("base64"));
    }
    let encoded = serde_json::to_string(&requests[1]).unwrap();
    assert!(!encoded.contains("fixture-official-user-A"));
    assert!(!encoded.contains("official-parent-model"));
}
