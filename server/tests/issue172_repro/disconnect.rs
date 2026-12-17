//! Completed non-edit results survive loss of the checkpoint acknowledgement.
use super::*;
use cursor_server::{
    model::{ConversationId, MessageContent, ProjectedContent},
    store::Store,
};

#[tokio::test]
async fn read_survives_disconnect_before_checkpoint_ack_and_database_reopen() {
    exercise(false).await;
}

#[tokio::test]
async fn shell_survives_disconnect_before_checkpoint_ack_and_database_reopen() {
    exercise(true).await;
}

fn registry(store: Store, provider: &fake_provider::FakeProvider) -> TransportRegistry {
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    )
}

fn shell_event(id: u32, event: pb::shell_stream::Event) -> pb::AgentClientMessage {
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

async fn exercise(shell: bool) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = text_and_read();
    if shell {
        events[4] = ModelEvent::ToolCallStart {
            index: 0,
            call_id: "read-1".into(),
            name: "Shell".into(),
        };
        events[5] = ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: r#"{"command":"printf test","block_until_ms":10000}"#.into(),
        };
    }
    provider.push(events);
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut completed = false;
    let mut executions = 0;
    let mut checkpoints = 0;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap_or_else(|error| panic!("{error}: executions={executions}, completed={completed}, checkpoints={checkpoints}, calls={}", provider.requests().len()))
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0);
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                if completed {
                    assert!(matches!(
                        kv.message,
                        Some(pb::kv_server_message::Message::SetBlobArgs(_))
                    ));
                    // The completion card follows the canonical commit. Stop
                    // before acknowledging the subsequent checkpoint blob.
                    handle.disconnect().await;
                    break;
                }
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_)) => {
                assert!(!completed, "disconnect before the completed checkpoint");
                checkpoints += 1;
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                executions += 1;
                if shell {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ShellStreamArgs(_))
                    ));
                    for event in [
                        pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
                            data: "SHELL_STDOUT_172\n".into(),
                        }),
                        pb::shell_stream::Event::Stderr(pb::ShellStreamStderr {
                            data: "SHELL_STDERR_172\n".into(),
                        }),
                        pb::shell_stream::Event::Exit(pb::ShellStreamExit::default()),
                    ] {
                        send(&handle, &mut seq, shell_event(exec.id, event)).await;
                    }
                    send(
                        &handle,
                        &mut seq,
                        pb::AgentClientMessage {
                            message: Some(
                                pb::agent_client_message::Message::ExecClientControlMessage(
                                    pb::ExecClientControlMessage {
                                        message: Some(
                                            pb::exec_client_control_message::Message::StreamClose(
                                                pb::ExecClientStreamClose { id: exec.id },
                                            ),
                                        ),
                                    },
                                ),
                            ),
                        },
                    )
                    .await;
                } else {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ReadArgs(_))
                    ));
                    send(&handle, &mut seq, read_result(exec.id)).await;
                }
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(_)) = update.message
                {
                    assert!(!completed);
                    completed = true;
                }
            }
            _ => {}
        }
    }
    assert_eq!(executions, 1);
    assert!(checkpoints > 0);
    assert_eq!(provider.requests().len(), 1);
    let conversation = ConversationId::new("conversation");
    let committed = store.load_current_messages(&conversation).await.unwrap();
    let results = committed
        .iter()
        .filter_map(|message| match &message.content {
            MessageContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 1);
    assert!(!results[0].is_error);
    let expected_result = results[0].clone();
    if shell {
        assert!(expected_result.content.contains("SHELL_STDOUT_172\n"));
        assert!(expected_result.content.contains("SHELL_STDERR_172\n"));
    } else {
        assert_eq!(expected_result.content, "READ_RESULT_172");
    }
    tokio::time::timeout(Duration::from_secs(10), first.shutdown())
        .await
        .unwrap();
    drop(output);
    drop(handle);
    drop(first);
    drop(store);

    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert!(reopened
        .load_current_messages(&conversation)
        .await
        .unwrap()
        .starts_with(&committed));
    let resumed = registry(reopened.clone(), &provider);
    // Resume twice without a client checkpoint, each time selecting durable
    // server history. Neither recovery may execute the completed tool again.
    for attempt in 0..2 {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: format!("resumed-{attempt}"),
            },
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let id = format!("resume-{attempt}");
        let handle = resumed.get_or_create(&id).await.unwrap();
        let mut output = handle.subscribe();
        let mut request = resume_request(pb::ConversationStateStructure::default());
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
            unreachable!()
        };
        run.conversation_state = None;
        run.run_id = Some(id);
        let mut seq = 0;
        send(&handle, &mut seq, request).await;
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                assert_eq!(payload.as_ref(), b"{}");
                break;
            }
            match pb::AgentServerMessage::decode(payload).unwrap().message {
                Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                    acknowledge(&handle, &mut seq, kv.id).await;
                }
                Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                    panic!("a committed tool must not execute on resume");
                }
                _ => {}
            }
        }
        let requests = provider.requests();
        assert_eq!(requests.len(), attempt + 2);
        let history = &requests.last().unwrap().history;
        assert!(history.starts_with(&requests[attempt].history));
        let results = history
            .iter()
            .filter_map(|message| match &message.content {
                ProjectedContent::ToolResult(result) => Some(result),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(results, vec![&expected_result]);
        assert_eq!(
            serde_json::to_string(history)
                .unwrap()
                .matches("COMPLETED_TEXT_172")
                .count(),
            1
        );
        assert!(reopened
            .load_current_messages(&conversation)
            .await
            .unwrap()
            .starts_with(&committed));
    }
    resumed.shutdown().await;
}
