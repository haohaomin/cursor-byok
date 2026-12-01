//! Synthetic client boundaries, not a real Cursor approval dialog or process.
use super::*;
use cursor_server::{cursor::transport::TransportHandle, model::ToolResultContent, store::Store};
use pb::{agent_server_message::Message as Server, shell_stream::Event};

// Exceeds both the 1 s foreground timeout sent to Cursor and the old Go
// forwarder's additional 1.5 s recovery grace. No process is run by this test.
const APPROVAL_WAIT: Duration = Duration::from_secs(3);

struct Session {
    _directory: tempfile::TempDir,
    store: Store,
    provider: fake_provider::FakeProvider,
    handle: TransportHandle,
    output: tokio::sync::mpsc::UnboundedReceiver<bytes::Bytes>,
    seqno: i64,
    exec_id: u32,
    completed: usize,
    aborted: Vec<u32>,
    checkpoint: Option<pb::ConversationStateStructure>,
    completed_hooks: Vec<pb::HookAdditionalContext>,
}

impl Session {
    async fn new() -> Self {
        let (directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "shell-model".into(),
            },
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "approval-shell".into(),
                name: "Shell".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: r#"{"command":"printf approved","block_until_ms":1000}"#.into(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "after-shell".into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta("continued".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let assets = PromptAssets::load(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"),
        )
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
        let output = handle.subscribe();
        let mut session = Self {
            _directory: directory,
            store,
            provider,
            handle,
            output,
            seqno: 0,
            exec_id: 0,
            completed: 0,
            aborted: vec![],
            checkpoint: None,
            completed_hooks: vec![],
        };
        session.send(client_run()).await;
        while session.exec_id == 0 {
            assert!(session.read_frame().await.is_none());
        }
        session
    }

    async fn send(&mut self, message: pb::AgentClientMessage) {
        self.handle
            .command(TransportCommand::Append {
                seqno: self.seqno,
                message: Box::new(message),
            })
            .await
            .unwrap();
        self.seqno += 1;
    }

    async fn event(&mut self, event: Event) {
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id: self.exec_id,
                    message: Some(pb::exec_client_message::Message::ShellStream(
                        pb::ShellStream { event: Some(event) },
                    )),
                    ..Default::default()
                },
            )),
        })
        .await;
    }

    async fn close_exec(&mut self) {
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientControlMessage(
                pb::ExecClientControlMessage {
                    message: Some(pb::exec_client_control_message::Message::StreamClose(
                        pb::ExecClientStreamClose { id: self.exec_id },
                    )),
                },
            )),
        })
        .await;
    }

    async fn read_frame(&mut self) -> Option<serde_json::Value> {
        let frame = tokio::time::timeout(Duration::from_secs(10), self.output.recv())
            .await
            .unwrap()
            .expect("transport output");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            return Some(serde_json::from_slice(&payload).unwrap());
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(Server::KvServerMessage(kv)) => {
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::SetBlobArgs(_))
                ));
                self.send(pb::AgentClientMessage {
                    message: Some(pb::agent_client_message::Message::KvClientMessage(
                        pb::KvClientMessage {
                            id: kv.id,
                            message: Some(pb::kv_client_message::Message::SetBlobResult(
                                pb::SetBlobResult { error: None },
                            )),
                        },
                    )),
                })
                .await;
            }
            Some(Server::ExecServerMessage(exec)) => {
                assert_eq!(
                    self.exec_id, 0,
                    "one request only: never restart the command"
                );
                let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message
                else {
                    panic!("expected Shell")
                };
                assert_eq!(args.command, "printf approved");
                assert_eq!(args.timeout, 1000);
                assert_eq!(
                    args.timeout_behavior,
                    pb::TimeoutBehavior::Background as i32
                );
                assert!(!args.skip_approval);
                self.exec_id = exec.id;
            }
            Some(Server::ExecServerControlMessage(control)) => {
                if let Some(pb::exec_server_control_message::Message::Abort(abort)) =
                    control.message
                {
                    self.aborted.push(abort.id);
                }
            }
            Some(Server::ConversationCheckpointUpdate(state)) => self.checkpoint = Some(state),
            Some(Server::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(call)) =
                    update.message
                {
                    assert_eq!(call.call_id, "approval-shell");
                    self.completed += 1;
                    self.completed_hooks
                        .extend(call.tool_call.unwrap().hook_additional_contexts);
                }
            }
            _ => {}
        }
        None
    }

    async fn assert_waiting(&mut self) {
        let until = tokio::time::Instant::now() + APPROVAL_WAIT;
        loop {
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(until) => break,
                end = self.read_frame() => assert!(end.is_none(), "waiting must not finish transport"),
            }
            assert_eq!(self.completed, 0, "waiting must not complete a tool card");
            assert!(
                self.aborted.is_empty(),
                "waiting must not abort client work"
            );
        }
        assert_eq!(
            self.provider.requests().len(),
            1,
            "no model continuation while waiting"
        );
        let messages = self
            .store
            .load_current_messages(&ConversationId::new("presentation-conversation"))
            .await
            .unwrap();
        assert!(
            !messages
                .iter()
                .any(|message| matches!(message.content, MessageContent::ToolResult(_))),
            "no synthetic result may enter history while waiting"
        );
    }

    async fn finish(&mut self, cancelled: bool) -> Vec<ToolResultContent> {
        let end = loop {
            if let Some(end) = self.read_frame().await {
                break end;
            }
        };
        if cancelled {
            assert_eq!(end["error"]["code"], "canceled");
            assert_eq!(self.aborted, vec![self.exec_id]);
        } else {
            assert_eq!(end, serde_json::json!({}));
            assert!(self.aborted.is_empty());
        }
        assert_eq!(self.completed, 1, "one terminal card");
        let requests = self.provider.requests();
        assert_eq!(requests.len(), if cancelled { 1 } else { 2 });
        if !cancelled {
            assert!(requests[1].history.starts_with(&requests[0].history));
            assert_eq!(
                requests[1]
                    .history
                    .iter()
                    .filter(|message| matches!(message.content, ProjectedContent::ToolResult(_)))
                    .count(),
                1
            );
        }
        let results = self
            .store
            .load_current_messages(&ConversationId::new("presentation-conversation"))
            .await
            .unwrap()
            .into_iter()
            .filter_map(|message| match message.content {
                MessageContent::ToolResult(result) => Some(result),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(results.len(), 1, "one durable result");
        assert_eq!(results[0].call_id, "approval-shell");
        results
    }
}

#[tokio::test]
async fn shell_waits_before_and_after_start_until_the_client_reports_exit() {
    let mut session = Session::new().await;
    session.assert_waiting().await;
    session
        .event(Event::Start(pb::ShellStreamStart::default()))
        .await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: "approved".into(),
        }))
        .await;
    session.assert_waiting().await;
    session
        .event(Event::Exit(pb::ShellStreamExit::default()))
        .await;
    // Duplicate terminal results cannot create another card/model request/result.
    session
        .event(Event::Exit(pb::ShellStreamExit::default()))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(!results[0].is_error);
    assert!(results[0].content.contains("approved"));
}

#[tokio::test]
async fn shell_rejection_after_approval_wait_is_terminal_without_start() {
    let mut session = Session::new().await;
    session.assert_waiting().await;
    session
        .event(Event::Rejected(pb::ShellRejected {
            reason: "user skipped".into(),
            ..Default::default()
        }))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(results[0].is_error);
    assert!(results[0].content.contains("user skipped"));
}

#[tokio::test]
async fn shell_cancel_during_approval_wait_aborts_once_without_resuming_model() {
    let mut session = Session::new().await;
    session.assert_waiting().await;
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(
                pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::CancelAction(
                        pb::CancelAction::default(),
                    )),
                    ..Default::default()
                },
            )),
        })
        .await;
    let results = session.finish(true).await;
    assert!(results[0].is_error);
}

#[tokio::test]
async fn shell_exec_close_before_start_is_an_error_not_success_or_permanent_wait() {
    let mut session = Session::new().await;
    session.assert_waiting().await;
    session.close_exec().await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(results[0].is_error);
    assert!(results[0]
        .content
        .contains("closed before returning a terminal result"));
}

#[tokio::test]
async fn shell_exec_close_after_output_is_an_error_not_a_retry() {
    let mut session = Session::new().await;
    session
        .event(Event::Start(pb::ShellStreamStart::default()))
        .await;
    session
        .event(Event::Stderr(pb::ShellStreamStderr {
            data: "still running".into(),
        }))
        .await;
    session.close_exec().await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(results[0].is_error);
    assert!(results[0]
        .content
        .contains("closed before returning a terminal result"));
}

#[tokio::test]
async fn shell_output_without_start_waits_for_explicit_background_ack() {
    let mut session = Session::new().await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: "working".into(),
        }))
        .await;
    session.assert_waiting().await;
    session
        .event(Event::Backgrounded(pb::ShellStreamBackgrounded {
            shell_id: 7,
            command: "printf approved".into(),
            working_directory: "/client".into(),
            pid: Some(42),
            ms_to_wait: Some(1000),
            reason: Some(pb::ShellBackgroundReason::Timeout as i32),
        }))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(!results[0].is_error);
    assert!(results[0]
        .content
        .contains("shell running in background shell_id=7"));
}

#[tokio::test]
async fn shell_tail_hook_is_durable_and_reaches_next_model_request_once() {
    let mut session = Session::new().await;
    session
        .event(Event::Exit(pb::ShellStreamExit::default()))
        .await;
    // The terminal event is not the end of the native response stream.
    session.assert_waiting().await;
    let context = pb::HookAdditionalContext {
        hook_event_name: "agentStoreConflict".into(),
        content: "TAIL_CONFLICT_NOTICE".into(),
    };
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id: session.exec_id,
                    hook_additional_contexts: vec![context.clone(), context],
                    ..Default::default()
                },
            )),
        })
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert_eq!(
        results[0].content.matches("TAIL_CONFLICT_NOTICE").count(),
        1
    );
    let requests = session.provider.requests();
    let projected = requests[1]
        .history
        .iter()
        .find_map(|message| match &message.content {
            ProjectedContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .unwrap();
    assert_eq!(projected.content, results[0].content);
    assert_eq!(session.completed_hooks.len(), 1);
    let mut stored_hooks = Vec::new();
    for id in &session.checkpoint.as_ref().unwrap().turns {
        let bytes = session
            .store
            .get_blob(&BlobId::from_bytes(id).unwrap())
            .await
            .unwrap()
            .unwrap();
        let wrapper = pb::ConversationTurnStructure::decode(bytes.as_slice()).unwrap();
        if let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
            wrapper.turn
        {
            for id in turn.steps {
                let bytes = session
                    .store
                    .get_blob(&BlobId::from_bytes(&id).unwrap())
                    .await
                    .unwrap()
                    .unwrap();
                let step = pb::ConversationStep::decode(bytes.as_slice()).unwrap();
                if let Some(pb::conversation_step::Message::ToolCall(call)) = step.message {
                    stored_hooks.extend(call.hook_additional_contexts);
                }
            }
        }
    }
    assert_eq!(stored_hooks, session.completed_hooks);
}

#[tokio::test]
async fn cancellation_during_shell_drain_discards_tail_hooks() {
    let mut session = Session::new().await;
    session
        .event(Event::Exit(pb::ShellStreamExit::default()))
        .await;
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id: session.exec_id,
                    hook_additional_contexts: vec![pb::HookAdditionalContext {
                        hook_event_name: "agentStoreConflict".into(),
                        content: "CANCELLED_HOOK".into(),
                    }],
                    ..Default::default()
                },
            )),
        })
        .await;
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(
                pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::CancelAction(
                        pb::CancelAction::default(),
                    )),
                    ..Default::default()
                },
            )),
        })
        .await;
    let results = session.finish(true).await;
    assert!(!results[0].content.contains("CANCELLED_HOOK"));
}
