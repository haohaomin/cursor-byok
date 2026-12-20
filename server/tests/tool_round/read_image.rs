//! Verify the client can resolve the exact image referenced by a completed Read.
use super::*;
use cursor_server::store::BlobId;
use pb::agent_server_message::Message as Server;

fn full_png() -> Vec<u8> {
    // Deterministic pixels that exceed the inline binary preview limit even when compressed.
    let mut state = 17u32;
    let pixels = image::RgbImage::from_fn(192, 192, |_, _| {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let [_, r, g, b] = state.to_le_bytes();
        image::Rgb([r, g, b])
    });
    let mut buffer = std::io::Cursor::new(Vec::new());
    pixels
        .write_to(&mut buffer, image::ImageFormat::Png)
        .unwrap();
    assert!(buffer.get_ref().len() > 32 * 1024);
    buffer.into_inner()
}

fn image_result(id: u32, data: &[u8]) -> pb::AgentClientMessage {
    let success = pb::ReadSuccess {
        path: "/tmp/large.txt".into(),
        file_size: data.len() as i64,
        output: Some(pb::read_success::Output::Data(data.to_vec())),
        ..Default::default()
    };
    let result = pb::ReadResult {
        result: Some(pb::read_result::Result::Success(success)),
    };
    let exec = pb::ExecClientMessage {
        id,
        message: Some(pb::exec_client_message::Message::ReadResult(result)),
        ..Default::default()
    };
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(exec)),
    }
}

#[tokio::test]
async fn read_image_arrives_before_card_and_survives_checkpoint() {
    exercise(Reply::Accept).await;
}

#[tokio::test]
async fn rejected_read_image_is_not_published_as_success() {
    exercise(Reply::Reject).await;
}

#[tokio::test]
async fn reconnect_after_read_card_restores_image_without_repeating_read() {
    exercise(Reply::Reconnect).await;
}

#[tokio::test]
async fn cancellation_does_not_wait_for_read_image_acknowledgement() {
    exercise(Reply::Cancel).await;
}

#[tokio::test]
async fn image_confirmed_before_manual_stop_is_preserved() {
    exercise(Reply::AckThenCancel).await;
}

#[tokio::test]
async fn image_confirmed_after_manual_stop_cannot_finish_read() {
    exercise(Reply::CancelThenAck).await;
}

enum Reply {
    Cancel,
    AckThenCancel,
    CancelThenAck,
    Accept,
    Reject,
    Reconnect,
}

async fn exercise(reply: Reply) {
    let stopping = matches!(
        reply,
        Reply::Cancel | Reply::AckThenCancel | Reply::CancelThenAck
    );
    let reject = matches!(reply, Reply::Reject | Reply::Cancel | Reply::CancelThenAck);
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(tool_call_response("read-image"));
    provider.push(text_events("done"));
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    );
    let handle = registry.get_or_create("tool-request").await.unwrap();
    let mut output = handle.subscribe();
    let mut seqno = 0;
    let mut append = |message| {
        let command = TransportCommand::Append {
            seqno,
            message: Box::new(message),
        };
        seqno += 1;
        handle.command(command)
    };
    append(client_run()).await.unwrap();
    let png = full_png();
    let expected = BlobId::digest(&png);
    let mut sets = 0;
    let mut card = None;
    let mut turn = None;
    let mut last_checkpoint = None;
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(6), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(end.get("error").is_some(), reject || stopping, "{end}");
            if stopping {
                assert_eq!(end["error"]["code"], "canceled");
            }
            break;
        }
        match pb::AgentServerMessage::decode(payload)
            .unwrap()
            .message
            .unwrap()
        {
            Server::KvServerMessage(kv) => {
                if matches!(reply, Reply::Reconnect) && card.is_some() {
                    // Leave the first checkpoint containing the completed card unacknowledged.
                    handle.disconnect().await;
                    registry.shutdown().await;
                    turn = Some(
                        resume_read(
                            &directory.path().join("test.db"),
                            &provider,
                            last_checkpoint.take().unwrap(),
                            &png,
                        )
                        .await,
                    );
                    break;
                }
                let mut ack = kv_ack(kv.id);
                if let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = kv.message {
                    if set.blob_id == expected.as_bytes() {
                        assert_eq!(set.blob_data, png);
                        assert!(card.is_none());
                        assert_eq!(provider.requests().len(), 1);
                        sets += 1;
                        if stopping {
                            // The current-thread runtime processes both queued messages
                            // before the output owner is polled again.
                            if matches!(reply, Reply::AckThenCancel) {
                                append(kv_ack(kv.id)).await.unwrap();
                            }
                            let cancel = pb::ConversationAction {
                                action: Some(pb::conversation_action::Action::CancelAction(
                                    Default::default(),
                                )),
                                ..Default::default()
                            };
                            append(pb::AgentClientMessage {
                                message: Some(
                                    pb::agent_client_message::Message::ConversationAction(cancel),
                                ),
                            })
                            .await
                            .unwrap();
                            if matches!(reply, Reply::CancelThenAck) {
                                append(ack).await.unwrap();
                            }
                            continue;
                        }
                        if reject {
                            let Some(pb::agent_client_message::Message::KvClientMessage(reply)) =
                                ack.message.as_mut()
                            else {
                                unreachable!()
                            };
                            reply.message = Some(pb::kv_client_message::Message::SetBlobResult(
                                pb::SetBlobResult {
                                    error: Some(pb::Error {
                                        message: "test rejected image".into(),
                                    }),
                                },
                            ));
                        }
                    }
                }
                append(ack).await.unwrap();
            }
            Server::ExecServerMessage(exec) => {
                append(image_result(exec.id, &png)).await.unwrap();
            }
            Server::InteractionUpdate(update) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(done)) =
                    update.message
                {
                    if let Some(pb::tool_call::Tool::ReadToolCall(read)) =
                        done.tool_call.unwrap().tool
                    {
                        if let Some(pb::read_tool_result::Result::Success(success)) =
                            read.result.unwrap().result
                        {
                            assert_eq!(
                                sets, 1,
                                "Read published an image ID before sending its bytes to Cursor KV"
                            );
                            assert!(!reject);
                            card = Some(success);
                        }
                    }
                }
            }
            Server::ConversationCheckpointUpdate(state) => {
                turn = state.turns.last().cloned();
                last_checkpoint = Some(state);
            }
            _ => {}
        }
    }
    assert_eq!(sets, 1);
    let requests = provider.requests();
    if reject {
        assert!(card.is_none());
        assert_eq!(requests.len(), 1);
        return;
    }
    let card = card.expect("missing Read card");
    assert!(
        !card.exceeded_limit,
        "complete image incorrectly marked truncated"
    );
    assert_eq!(
        card.output,
        Some(pb::read_tool_success::Output::DataBlobId(
            expected.as_bytes().to_vec()
        ))
    );
    if stopping {
        assert_eq!(
            requests.len(),
            1,
            "manual stop must not resume the provider"
        );
        let messages = store
            .load_current_messages(&cursor_server::model::ConversationId::new(
                "tool-conversation",
            ))
            .await
            .unwrap();
        let images: Vec<_> = messages
            .iter()
            .filter_map(|m| match &m.content {
                MessageContent::ToolResult(r) if !r.is_error => r.image.as_ref(),
                _ => None,
            })
            .collect();
        assert_eq!(images.len(), 1);
        let cursor_server::model::ToolResultMedia::File(image) = images[0] else {
            panic!("expected a Read file")
        };
        assert_eq!(image.blob_id, expected.to_base64());
        return;
    }
    let root = BlobId::from_bytes(&turn.unwrap()).unwrap();
    assert!(
        store
            .blob_closure(&[root])
            .await
            .unwrap()
            .contains(&expected),
        "image is unreachable from the turn"
    );
    assert_eq!(store.get_blob(&expected).await.unwrap().unwrap(), png);
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0].prompt.instructions,
        requests[1].prompt.instructions
    );
    assert!(requests[1].history.starts_with(&requests[0].history));
}

async fn resume_read(
    db: &std::path::Path,
    provider: &fake_provider::FakeProvider,
    state: pb::ConversationStateStructure,
    png: &[u8],
) -> Vec<u8> {
    assert_eq!(state.pending_tool_calls.len(), 1);
    assert_eq!(provider.requests().len(), 1);
    let reopened = cursor_server::store::Store::connect(&format!("sqlite://{}", db.display()))
        .await
        .unwrap();
    let registry = TransportRegistry::new(
        reopened,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("resume-read").await.unwrap();
    let mut output = handle.subscribe();
    let mut message = client_run();
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut message.message else {
        unreachable!()
    };
    run.run_id = Some("resume-read".into());
    run.conversation_state = Some(state);
    run.action.as_mut().unwrap().action = Some(pb::conversation_action::Action::ResumeAction(
        Default::default(),
    ));
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(message),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    let mut turn = None;
    let mut images = 0;
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(8), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload)
            .unwrap()
            .message
            .unwrap()
        {
            Server::KvServerMessage(kv) => {
                let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = kv.message else {
                    panic!("recovery must use local blobs")
                };
                if set.blob_data == png {
                    assert_eq!(set.blob_id, BlobId::digest(png).as_bytes());
                    images += 1;
                }
                handle
                    .command(TransportCommand::Append {
                        seqno,
                        message: Box::new(kv_ack(kv.id)),
                    })
                    .await
                    .unwrap();
                seqno += 1;
            }
            Server::ExecServerMessage(_) => panic!("completed Read repeated on resume"),
            Server::ConversationCheckpointUpdate(state) => turn = state.turns.last().cloned(),
            _ => {}
        }
    }
    assert_eq!(images, 1, "reconnect must restore the referenced image");
    turn.unwrap()
}
