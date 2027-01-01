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
    shell_result: Option<pb::ShellResult>,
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
            shell_result: None,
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
        self.reply(pb::exec_client_message::Message::ShellStream(
            pb::ShellStream { event: Some(event) },
        ))
        .await;
    }

    async fn direct(&mut self, result: pb::shell_result::Result) {
        self.reply(pb::exec_client_message::Message::ShellResult(
            pb::ShellResult {
                result: Some(result),
                ..Default::default()
            },
        ))
        .await;
    }

    async fn reply(&mut self, message: pb::exec_client_message::Message) {
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id: self.exec_id,
                    message: Some(message),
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
                    let card = call.tool_call.unwrap();
                    self.completed_hooks.extend(card.hook_additional_contexts);
                    if let Some(pb::tool_call::Tool::ShellToolCall(shell)) = card.tool {
                        self.shell_result = shell.result;
                    }
                }
            }
            _ => {}
        }
        None
    }

    async fn stored_cards(&self) -> Vec<pb::ToolCall> {
        let mut cards = Vec::new();
        for id in &self.checkpoint.as_ref().unwrap().turns {
            let bytes = self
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
                    let bytes = self
                        .store
                        .get_blob(&BlobId::from_bytes(&id).unwrap())
                        .await
                        .unwrap()
                        .unwrap();
                    let step = pb::ConversationStep::decode(bytes.as_slice()).unwrap();
                    if let Some(pb::conversation_step::Message::ToolCall(call)) = step.message {
                        cards.push(call);
                    }
                }
            }
        }
        cards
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
async fn shell_errors_without_a_reason_keep_their_kind_on_the_card_and_in_history() {
    use pb::shell_result::Result as R;
    for (result, expected) in [
        (
            R::SpawnError(Default::default()),
            "Shell command failed to start",
        ),
        (
            R::Rejected(pb::ShellRejected {
                reason: "  \n".into(),
                ..Default::default()
            }),
            "Shell command rejected",
        ),
        (
            R::PermissionDenied(Default::default()),
            "Shell permission denied",
        ),
    ] {
        let mut session = Session::new().await;
        let kind = std::mem::discriminant(&result);
        session.direct(result).await;
        let results = session.finish(false).await;
        assert!(results[0].is_error);
        assert_eq!(results[0].content, expected);
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(card)) = &cards[0].tool else {
            panic!("expected Shell card");
        };
        assert_eq!(card.result, session.shell_result);
        let error = card.result.as_ref().unwrap().result.as_ref().unwrap();
        assert_eq!(std::mem::discriminant(error), kind);
        let reason = match error {
            R::SpawnError(r) => &r.error,
            R::Rejected(r) => &r.reason,
            R::PermissionDenied(r) => &r.error,
            _ => unreachable!(),
        };
        assert_eq!(reason, expected);
    }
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
    assert!(results[0].content.contains("still running"));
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
    assert!(!results[0].content.contains("output_file_path="));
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
    let stored_hooks: Vec<_> = session
        .stored_cards()
        .await
        .into_iter()
        .flat_map(|card| card.hook_additional_contexts)
        .collect();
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

#[tokio::test]
async fn interleaved_stdout_and_stderr_keep_event_order_on_terminal_cards() {
    for terminal in [
        Event::Exit(pb::ShellStreamExit::default()),
        Event::Exit(pb::ShellStreamExit {
            code: 1,
            ..Default::default()
        }),
        Event::Backgrounded(pb::ShellStreamBackgrounded {
            shell_id: 7,
            ..Default::default()
        }),
    ] {
        let mut session = Session::new().await;
        for event in [
            Event::Stderr(pb::ShellStreamStderr {
                data: "警告1".into(),
            }),
            Event::Stdout(pb::ShellStreamStdout { data: "A".into() }),
            Event::Stderr(pb::ShellStreamStderr {
                data: "警告2".into(),
            }),
            Event::Stdout(pb::ShellStreamStdout { data: "B".into() }),
            terminal,
        ] {
            session.event(event).await;
        }
        session.close_exec().await;
        let results = session.finish(false).await;
        let cards = session.stored_cards().await;
        assert_eq!(cards.len(), 1);
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("expected stored Shell card");
        };
        assert_eq!(stored.result, session.shell_result);
        let (stdout, stderr, combined) = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => (r.stdout, r.stderr, r.interleaved_output),
            pb::shell_result::Result::Failure(r) => (r.stdout, r.stderr, r.interleaved_output),
            other => panic!("unexpected Shell result: {other:?}"),
        };
        assert_eq!(stdout, "AB");
        assert_eq!(stderr, "警告1警告2");
        assert_eq!(combined.as_deref(), Some("警告1A警告2B"));
        assert!(results[0].content.contains("AB"));
        assert!(results[0]
            .content
            .contains("<stderr>\n警告1警告2\n</stderr>"));
    }
}

// 16,324 bytes put just a few bytes of the JSON on either side of the
// 32 KiB preview's truncation notice. Also exercise a fully hidden stream.
fn shell_log_cases() -> impl Iterator<Item = (bool, String, String)> {
    [false, true].into_iter().flat_map(|failed| {
        let head = format!("BEGIN{}", "前🙂".repeat(5200));
        let tail = format!("{}END", "后🙂".repeat(5200));
        [
            (format!("BEGIN{}", "x".repeat(16319)), tail.clone()),
            (head.clone(), format!("{}END", "y".repeat(16321))),
            (head, tail),
        ]
        .map(|(head, tail)| (failed, head, tail))
    })
}

#[tokio::test]
async fn a_short_shell_stream_between_long_logs_survives_in_the_card_and_history() {
    let json = r#"[{"body":"中文诊断🙂"}]"#;
    for (failure, head, tail) in shell_log_cases() {
        let mut session = Session::new().await;
        for (stdout, data) in [
            (failure, head),
            (!failure, json.to_string()),
            (failure, tail),
        ] {
            session
                .event(if stdout {
                    Event::Stdout(pb::ShellStreamStdout { data })
                } else {
                    Event::Stderr(pb::ShellStreamStderr { data })
                })
                .await;
        }
        session
            .event(Event::Exit(pb::ShellStreamExit {
                code: u32::from(failure),
                ..Default::default()
            }))
            .await;
        session.close_exec().await;
        let history = session.finish(false).await;
        assert_eq!(history[0].content.matches(json).count(), 1);
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("expected stored Shell card")
        };
        assert_eq!(stored.result, session.shell_result);
        let combined = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => r.interleaved_output,
            pb::shell_result::Result::Failure(r) => r.interleaved_output,
            _ => panic!("missing Shell result"),
        }
        .unwrap();
        assert!(combined.starts_with("BEGIN") && combined.ends_with("END"));
        assert!(combined.len() <= 32 * 1024);
        assert_eq!(combined.matches(json).count(), 1);
        assert_eq!(combined.matches("[{").count(), 1);
        assert_eq!(combined.matches("}]").count(), 1);
    }
}

#[tokio::test]
async fn repeated_combined_receipt_preserves_json_split_by_a_progress_event() {
    let head = format!("BEGIN{}", "前🙂".repeat(3600));
    let tail = format!("{}END", "后🙂".repeat(3600));
    let json = r#"[{"body":"中文诊断🙂"}]"#;
    let (first, last) = json.split_at(json.find('诊').unwrap());
    for changed in [true, false] {
        let mut session = Session::new().await;
        for (stdout, text) in [
            (false, head.as_str()),
            (true, first),
            (false, "PROGRESS"),
            (true, last),
            (false, &tail),
        ] {
            session
                .event(if stdout {
                    Event::Stdout(pb::ShellStreamStdout { data: text.into() })
                } else {
                    Event::Stderr(pb::ShellStreamStderr { data: text.into() })
                })
                .await;
        }
        let mut combined = format!("{head}{first}PROGRESS{last}{tail}");
        if changed {
            // The final receipt can filter just the discarded middle.
            combined = combined.replace("中文", "改写");
        }
        session
            .direct(pb::shell_result::Result::Success(pb::ShellSuccess {
                interleaved_output: Some(combined),
                ..Default::default()
            }))
            .await;
        let history = session.finish(false).await;
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("missing Shell card")
        };
        assert_eq!(stored.result, session.shell_result);
        let Some(pb::shell_result::Result::Success(result)) = session.shell_result.unwrap().result
        else {
            panic!("missing Shell output")
        };
        let preview = result.interleaved_output.as_deref().unwrap();
        assert!(result.stdout.is_empty() && result.stderr.is_empty());
        assert!(preview.starts_with("BEGIN") && preview.ends_with("END"));
        assert!(preview.len() <= 32 * 1024);
        assert_eq!(history[0].content, preview);
        assert_eq!(preview.matches(json).count(), usize::from(!changed));
        assert_eq!(preview.contains("中文"), !changed);
    }
}

#[tokio::test]
async fn direct_shell_card_keeps_only_diagnostics_in_the_combined_reply() {
    let diagnostic = r#"[{"body":"中文诊断🙂"}]"#;
    for (failed, head, tail) in shell_log_cases() {
        for included in [true, false] {
            let mut session = Session::new().await;
            let middle = if included { diagnostic } else { "" };
            let combined = Some(format!("{head}{middle}{tail}"));
            let log = format!("{head}{tail}");
            session
                .direct(if failed {
                    pb::shell_result::Result::Failure(pb::ShellFailure {
                        exit_code: 7,
                        stdout: log,
                        stderr: diagnostic.into(),
                        interleaved_output: combined,
                        ..Default::default()
                    })
                } else {
                    pb::shell_result::Result::Success(pb::ShellSuccess {
                        stdout: diagnostic.into(),
                        stderr: log,
                        interleaved_output: combined,
                        ..Default::default()
                    })
                })
                .await;
            let history = session.finish(false).await;
            assert_eq!(history[0].is_error, failed);
            assert_eq!(history[0].content.matches(diagnostic).count(), 1);
            let cards = session.stored_cards().await;
            let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
                panic!("missing Shell card")
            };
            assert_eq!(stored.result, session.shell_result);
            let preview = match session.shell_result.unwrap().result.unwrap() {
                pb::shell_result::Result::Success(r) => r.interleaved_output,
                pb::shell_result::Result::Failure(r) => r.interleaved_output,
                _ => panic!("missing Shell result"),
            }
            .unwrap();
            assert!(preview.starts_with("BEGIN") && preview.ends_with("END"));
            assert!(preview.len() <= 32 * 1024);
            assert_eq!(preview.matches(diagnostic).count(), usize::from(included));
        }
    }
}

#[tokio::test]
async fn combined_only_shell_reply_is_visible_once_without_inventing_stdout() {
    let combined = format!("BEGIN{}END", "中🙂".repeat(2800));
    for failed in [false, true] {
        let mut session = Session::new().await;
        let result = if failed {
            pb::shell_result::Result::Failure(pb::ShellFailure {
                exit_code: 23,
                interleaved_output: Some(combined.clone()),
                ..Default::default()
            })
        } else {
            pb::shell_result::Result::Success(pb::ShellSuccess {
                interleaved_output: Some(combined.clone()),
                ..Default::default()
            })
        };
        session.direct(result.clone()).await;
        let history = session.finish(false).await;
        assert_eq!(history[0].is_error, failed);
        assert_eq!(history[0].content.contains("exit code 23"), failed);
        assert_eq!(history[0].content.matches(&combined).count(), 1);
        assert_eq!(session.shell_result.unwrap().result, Some(result));
    }
}

#[tokio::test]
async fn blank_shell_preview_does_not_hide_the_final_stream_or_restore_filtered_text() {
    let visible = format!("[{{\"body\":\"{}\"}}]\n", "中文🙂".repeat(850));
    for failed in [false, true] {
        let mut session = Session::new().await;
        session
            .event(Event::Stdout(pb::ShellStreamStdout {
                data: "filtered".into(),
            }))
            .await;
        let blank = Some("\r\n\u{feff}\t ".to_owned());
        let reply = if failed {
            pb::shell_result::Result::Failure(pb::ShellFailure {
                exit_code: 7,
                stderr: visible.clone(),
                interleaved_output: blank,
                ..Default::default()
            })
        } else {
            pb::shell_result::Result::Success(pb::ShellSuccess {
                stdout: visible.clone(),
                interleaved_output: blank,
                ..Default::default()
            })
        };
        session.direct(reply).await;
        let history = session.finish(false).await;
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("missing Shell card")
        };
        assert_eq!(stored.result, session.shell_result);
        let (text, combined) = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => (r.stdout, r.interleaved_output),
            pb::shell_result::Result::Failure(r) => (r.stderr, r.interleaved_output),
            _ => panic!("missing command result"),
        };
        assert_eq!(text, visible);
        assert!(
            combined.is_none(),
            "Cursor prefers any nonempty combined string"
        );
        assert_eq!(history[0].is_error, failed);
        assert!(history[0].content.ends_with(&visible));
        assert!(!history[0].content.contains("filtered"));
    }
}

#[tokio::test]
async fn blank_shell_stream_does_not_hide_combined_output_from_the_model() {
    for blank in [" \n".to_owned(), " \n\u{feff}".repeat(5000)] {
        let mut session = Session::new().await;
        let reply = pb::shell_result::Result::Success(pb::ShellSuccess {
            stdout: blank.clone(),
            interleaved_output: Some("  中文\n".into()),
            ..Default::default()
        });
        session.direct(reply.clone()).await;
        let history = session.finish(false).await;
        assert_eq!(history[0].content, "  中文\n");
        if blank.len() <= 16 * 1024 {
            assert_eq!(session.shell_result.unwrap().result, Some(reply));
        }
    }
}

#[tokio::test]
async fn oversized_blank_shell_fields_do_not_turn_into_visible_truncation_markers() {
    let visible = r#"{"结果":"保留🙂"}"#;
    let gap = "\r\n\u{feff}　".repeat(4000);
    for reply in [
        pb::ShellFailure {
            stdout: gap.clone(),
            output_tail: Some(visible.into()),
            ..Default::default()
        },
        pb::ShellFailure {
            stdout: visible.into(),
            output_head: Some(gap.clone()),
            output_tail: Some("partial".into()),
            elided_chars: Some(40),
            ..Default::default()
        },
    ] {
        let mut session = Session::new().await;
        session
            .direct(pb::shell_result::Result::Failure(reply))
            .await;
        let history = session.finish(false).await;
        assert!(history[0].content.ends_with(visible));
        let Some(pb::shell_result::Result::Failure(result)) = session.shell_result.unwrap().result
        else {
            panic!("expected failure");
        };
        assert_eq!(
            result
                .interleaved_output
                .as_deref()
                .unwrap_or(&result.stdout),
            visible
        );
    }
}

#[tokio::test]
async fn shell_excerpt_reaches_card_history_and_model_without_repeating_the_prefix() {
    for failed in [false, true] {
        let mut session = Session::new().await;
        let head = "开头🙂".repeat(1200);
        let tail = "末尾".repeat(2300);
        let result = if failed {
            pb::shell_result::Result::Failure(pb::ShellFailure {
                stdout: head.clone(),
                exit_code: 23,
                output_head: Some(head.clone()),
                output_tail: Some(tail.clone()),
                elided_chars: Some(24680),
                ..Default::default()
            })
        } else {
            pb::shell_result::Result::Success(pb::ShellSuccess {
                output_head: Some(head.clone()),
                output_tail: Some(tail.clone()),
                elided_chars: Some(24680),
                ..Default::default()
            })
        };
        session.direct(result).await;
        let history = session.finish(false).await;
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("missing shell card")
        };
        assert_eq!(stored.result, session.shell_result);
        let preview = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => r.interleaved_output,
            pb::shell_result::Result::Failure(r) => r.interleaved_output,
            _ => panic!("missing shell result"),
        }
        .expect("the client renders interleaved output");
        assert!(preview.starts_with(&head) && preview.ends_with(&tail));
        assert!(preview.contains("24680"));
        assert_eq!(history[0].is_error, failed);
        assert_eq!(history[0].content.contains("exit code 23"), failed);
        assert_eq!(history[0].content.matches(&head).count(), 1);
        assert!(history[0].content.ends_with(&preview));
    }
}

#[tokio::test]
async fn mini_swe_bash_abort_keeps_the_process_output_and_executor_error_together() {
    let diagnostic = "Command timed out after 1900ms";
    let head = "开头\nprocess warning\n";
    let tail = "末尾";
    for excerpt in [false, true] {
        let mut session = Session::new().await;
        let failure = pb::ShellFailure {
            aborted: true,
            abort_reason: Some(pb::ShellAbortReason::Timeout as i32),
            exit_code: -1,
            stdout: "开头".into(),
            // This executor replaces stderr with the abort diagnostic.
            stderr: diagnostic.into(),
            interleaved_output: (!excerpt).then(|| format!("{head}{tail}")),
            output_head: excerpt.then(|| head.into()),
            output_tail: excerpt.then(|| tail.into()),
            elided_chars: excerpt.then_some(18000),
            ..Default::default()
        };
        session
            .reply(pb::exec_client_message::Message::MiniSweAgentBashResult(
                pb::ShellResult {
                    result: Some(pb::shell_result::Result::Failure(failure)),
                    ..Default::default()
                },
            ))
            .await;
        let history = session.finish(false).await;
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
            panic!("missing shell card")
        };
        assert_eq!(stored.result, session.shell_result);
        let Some(pb::shell_result::Result::Failure(result)) = session.shell_result.unwrap().result
        else {
            panic!("missing failure")
        };
        let output = result.interleaved_output.unwrap();
        for expected in [head, tail, diagnostic] {
            assert_eq!(output.matches(expected).count(), 1, "{output}");
            assert_eq!(history[0].content.matches(expected).count(), 1);
        }
        assert_eq!(output.contains("18000 characters omitted"), excerpt);
        assert!(history[0].content.ends_with(&output));
        assert!(history[0].is_error);
    }
}

#[tokio::test]
async fn only_mini_swe_aborts_append_a_missing_diagnostic_to_the_card() {
    use pb::exec_client_message::Message;
    for (mini, aborted, combined) in [
        (false, true, "filtered"),
        (true, false, "filtered"),
        (true, true, "process\nalready included\n"),
        (true, true, ""),
    ] {
        let mut session = Session::new().await;
        let result = pb::ShellResult {
            result: Some(pb::shell_result::Result::Failure(pb::ShellFailure {
                aborted,
                stdout: "process".into(),
                stderr: "already included".into(),
                interleaved_output: Some(combined.into()),
                ..Default::default()
            })),
            ..Default::default()
        };
        session
            .reply(if mini {
                Message::MiniSweAgentBashResult(result.clone())
            } else {
                Message::ShellResult(result.clone())
            })
            .await;
        let history = session.finish(false).await;
        assert_eq!(session.shell_result, Some(result));
        assert_eq!(history[0].content.matches("already included").count(), 1);
        assert!(history[0].content.contains("process"));
    }
}

#[tokio::test]
async fn mini_swe_abort_bounds_both_the_process_output_and_diagnostic() {
    let mut session = Session::new().await;
    let failure = pb::ShellFailure {
        aborted: true,
        stderr: format!("原因{}详情", "🛑".repeat(8000)),
        interleaved_output: Some(format!("开头{}末尾", "中".repeat(12000))),
        ..Default::default()
    };
    session
        .reply(pb::exec_client_message::Message::MiniSweAgentBashResult(
            pb::ShellResult {
                result: Some(pb::shell_result::Result::Failure(failure)),
                ..Default::default()
            },
        ))
        .await;
    let history = session.finish(false).await;
    let Some(pb::shell_result::Result::Failure(result)) = session.shell_result.unwrap().result
    else {
        panic!("missing failure")
    };
    let output = result.interleaved_output.unwrap();
    assert!(output.len() <= 32 * 1024);
    assert!(output.starts_with("开头") && output.ends_with("详情"));
    assert!(output.contains("末尾\n原因"));
    assert!(history[0].content.ends_with(&output));
}

#[tokio::test]
async fn direct_shell_status_without_text_preserves_buffered_stream_order() {
    let mut session = Session::new().await;
    session
        .event(Event::Stderr(pb::ShellStreamStderr {
            data: "warning".into(),
        }))
        .await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout { data: "out".into() }))
        .await;
    session
        .direct(pb::shell_result::Result::Success(
            pb::ShellSuccess::default(),
        ))
        .await;
    let history = session.finish(false).await;
    assert_eq!(history[0].content, "out\n\n<stderr>\nwarning\n</stderr>");
    let Some(pb::shell_result::Result::Success(saved)) = session.shell_result.unwrap().result
    else {
        panic!("missing success")
    };
    assert_eq!(saved.interleaved_output.as_deref(), Some("warningout"));
}

#[tokio::test]
async fn direct_shell_partial_reply_keeps_both_matching_streams_in_order() {
    for failed in [false, true] {
        let mut session = Session::new().await;
        session
            .event(Event::Stderr(pb::ShellStreamStderr {
                data: "警告".into(),
            }))
            .await;
        session
            .event(Event::Stdout(pb::ShellStreamStdout {
                data: "内容".into(),
            }))
            .await;
        session
            .direct(if failed {
                pb::shell_result::Result::Failure(pb::ShellFailure {
                    exit_code: 17,
                    stderr: "警告".into(),
                    ..Default::default()
                })
            } else {
                pb::shell_result::Result::Success(pb::ShellSuccess {
                    stdout: "内容".into(),
                    interleaved_output: Some(String::new()),
                    ..Default::default()
                })
            })
            .await;
        let history = session.finish(false).await;
        assert_eq!(history[0].is_error, failed);
        assert_eq!(history[0].content.matches("内容").count(), 1);
        assert_eq!(history[0].content.matches("警告").count(), 1);
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(card)) = &cards[0].tool else {
            panic!("missing shell card")
        };
        assert_eq!(card.result, session.shell_result);
        let combined = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => r.interleaved_output,
            pb::shell_result::Result::Failure(r) => r.interleaved_output,
            _ => panic!("missing shell result"),
        };
        assert_eq!(combined.as_deref(), Some("警告内容"));
    }
}

#[tokio::test]
async fn long_shell_handoff_only_restores_the_other_stream_for_an_exact_match() {
    let edge = "中🙂".repeat(3000);
    let streamed = format!("{edge}A{edge}");
    for changed in [false, true] {
        let mut session = Session::new().await;
        session
            .event(Event::Stderr(pb::ShellStreamStderr {
                data: "warning".into(),
            }))
            .await;
        session
            .event(Event::Stdout(pb::ShellStreamStdout {
                data: streamed.clone(),
            }))
            .await;
        session
            .direct(pb::shell_result::Result::Success(pb::ShellSuccess {
                stdout: if changed {
                    format!("{edge}B{edge}")
                } else {
                    streamed.clone()
                },
                ..Default::default()
            }))
            .await;
        let history = session.finish(false).await;
        assert_eq!(history[0].content.contains("warning"), !changed);
        let Some(pb::shell_result::Result::Success(result)) = session.shell_result.unwrap().result
        else {
            panic!("expected Shell success");
        };
        assert_eq!(result.stderr == "warning", !changed);
        if changed {
            assert!(result.interleaved_output.is_none());
        } else {
            let preview = result.interleaved_output.unwrap();
            assert!(preview.starts_with("warning中🙂") && preview.ends_with("中🙂"));
            assert!(preview.len() <= 32 * 1024);
        }
    }
}

#[tokio::test]
async fn one_sided_shell_excerpt_survives_without_restoring_filtered_streams() {
    for failed in [false, true] {
        let mut session = Session::new().await;
        session
            .event(Event::Stdout(pb::ShellStreamStdout {
                data: "filtered stream".into(),
            }))
            .await;
        let visible = r#"{"结果":"保留🙂"}"#;
        let result = if failed {
            pb::shell_result::Result::Failure(pb::ShellFailure {
                exit_code: 23,
                output_tail: Some(visible.into()),
                elided_chars: Some(12),
                ..Default::default()
            })
        } else {
            pb::shell_result::Result::Success(pb::ShellSuccess {
                output_head: Some(visible.into()),
                elided_chars: Some(12),
                ..Default::default()
            })
        };
        session.direct(result).await;
        let history = session.finish(false).await;
        assert_eq!(history[0].is_error, failed);
        assert!(
            history[0].content.contains(visible),
            "{}",
            history[0].content
        );
        assert!(!history[0].content.contains("filtered stream"));
        let cards = session.stored_cards().await;
        let Some(pb::tool_call::Tool::ShellToolCall(card)) = &cards[0].tool else {
            panic!("missing Shell card")
        };
        assert_eq!(card.result, session.shell_result);
        let preview = match session.shell_result.unwrap().result.unwrap() {
            pb::shell_result::Result::Success(r) => r.interleaved_output,
            pb::shell_result::Result::Failure(r) => r.interleaved_output,
            _ => panic!("unexpected Shell result"),
        }
        .unwrap();
        let marker = "[truncated: 12 characters omitted]";
        let expected = if failed {
            format!("{marker}\n{visible}")
        } else {
            format!("{visible}\n{marker}")
        };
        assert_eq!(preview, expected);
        assert!(history[0].content.ends_with(&preview));
        let requests = session.provider.requests();
        let projected = requests[1].history.iter().find_map(|m| match &m.content {
            ProjectedContent::ToolResult(r) => Some(&r.content),
            _ => None,
        });
        assert_eq!(projected, Some(&history[0].content));
    }
}

#[tokio::test]
async fn direct_shell_replaced_or_elided_reply_does_not_restore_previous_text() {
    for reply in [
        pb::ShellSuccess {
            stdout: "filtered".into(),
            ..Default::default()
        },
        pb::ShellSuccess {
            stdout: "filtered".into(),
            output_head: Some("start".into()),
            elided_chars: Some(12),
            ..Default::default()
        },
        pb::ShellSuccess {
            interleaved_output: Some("combined".into()),
            ..Default::default()
        },
    ] {
        let mut session = Session::new().await;
        session
            .event(Event::Stdout(pb::ShellStreamStdout {
                data: "original".into(),
            }))
            .await;
        session
            .event(Event::Stderr(pb::ShellStreamStderr {
                data: "detail".into(),
            }))
            .await;
        let result = pb::shell_result::Result::Success(reply);
        session.direct(result.clone()).await;
        let history = session.finish(false).await;
        assert!(!history[0].content.contains("original"));
        assert!(!history[0].content.contains("detail"));
        assert_eq!(session.shell_result.unwrap().result, Some(result));
    }
}

#[tokio::test]
async fn direct_shell_timeout_keeps_diagnostics_for_model_and_native_timeout_card() {
    let mut session = Session::new().await;
    session
        .event(Event::Stderr(pb::ShellStreamStderr {
            data: "warning".into(),
        }))
        .await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: "partial".into(),
        }))
        .await;
    let timeout = pb::shell_result::Result::Timeout(pb::ShellTimeout {
        working_directory: "/tmp/test".into(),
        timeout_ms: 1500,
        ..Default::default()
    });
    session.direct(timeout.clone()).await;
    let history = session.finish(false).await;
    assert!(history[0].is_error);
    assert_eq!(
        history[0].content,
        "shell timed out after 1500ms in /tmp/test\n\nPartial output:\nwarningpartial"
    );
    assert_eq!(session.shell_result.unwrap().result, Some(timeout));
}

#[tokio::test]
async fn direct_shell_timeout_keeps_a_diagnostic_between_long_stdout_chunks() {
    let mut session = Session::new().await;
    let diagnostic = r#"{"reason":"请求超时🙂"}"#;
    for event in [
        Event::Stdout(pb::ShellStreamStdout {
            data: "前".repeat(12000),
        }),
        Event::Stderr(pb::ShellStreamStderr {
            data: diagnostic.into(),
        }),
        Event::Stdout(pb::ShellStreamStdout {
            data: "后".repeat(12000),
        }),
    ] {
        session.event(event).await;
    }
    let timeout = pb::shell_result::Result::Timeout(pb::ShellTimeout {
        timeout_ms: 1500,
        ..Default::default()
    });
    session.direct(timeout.clone()).await;
    let history = session.finish(false).await;
    assert_eq!(session.shell_result.unwrap().result, Some(timeout));
    assert!(history[0].is_error);
    let output = &history[0].content;
    assert!(output.starts_with("shell timed out after 1500ms"));
    assert_eq!(output.matches(diagnostic).count(), 1);
    assert!(output.len() <= 32768 && output.ends_with('后'));
}

#[tokio::test]
async fn shell_json_field_names_do_not_trigger_a_second_output_limit() {
    let data = serde_json::json!([{"stdout": "中🙂".repeat(2800), "stderr": "note"}]);
    let original = format!("{}\n", serde_json::to_string_pretty(&data).unwrap());
    assert!((16385..32768).contains(&original.len()));
    let mut session = Session::new().await;
    session
        .direct(pb::shell_result::Result::Success(pb::ShellSuccess {
            interleaved_output: Some(original.clone()),
            ..Default::default()
        }))
        .await;
    let history = session.finish(false).await;
    assert_eq!(history[0].content.len(), original.len());
    assert_eq!(history[0].content, original);
}

async fn shell_location(code: u32) {
    let mut session = Session::new().await;
    let location = pb::OutputLocation {
        file_path: "/client/输出/command.txt".into(),
        size_bytes: 81921,
        line_count: 120,
    };
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: "preview".into(),
        }))
        .await;
    session
        .event(Event::Exit(pb::ShellStreamExit {
            code,
            output_location: Some(location.clone()),
            ..Default::default()
        }))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert_eq!(results[0].is_error, code != 0);
    let cards = session.stored_cards().await;
    assert_eq!(cards.len(), 1);
    let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
        panic!("missing Shell card");
    };
    assert_eq!(stored.result, session.shell_result);
    let actual = match session.shell_result.unwrap().result.unwrap() {
        pb::shell_result::Result::Success(r) if code == 0 => r.output_location,
        pb::shell_result::Result::Failure(r) if code != 0 => r.output_location,
        other => panic!("unexpected Shell result: {other:?}"),
    };
    assert!(
        results[0]
            .content
            .lines()
            .any(|line| line == format!("output_file_path={}", location.file_path)),
        "{}",
        results[0].content
    );
    assert_eq!(actual, Some(location));
    assert!(results[0].content.contains("preview"));
}

#[tokio::test]
async fn shell_success_preserves_client_output_location() {
    shell_location(0).await;
}

#[tokio::test]
async fn shell_failure_preserves_client_output_location() {
    shell_location(23).await;
}

#[tokio::test]
async fn silent_shell_failure_reports_exit_code_in_tool_text() {
    let mut session = Session::new().await;
    session
        .event(Event::Exit(pb::ShellStreamExit {
            code: 23,
            ..Default::default()
        }))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(results[0].is_error);
    assert!(results[0].content.contains("23"), "{}", results[0].content);
}

#[tokio::test]
async fn shell_timeout_preserves_abort_reason_and_partial_output() {
    let mut session = Session::new().await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: "before timeout".into(),
        }))
        .await;
    session
        .event(Event::Exit(pb::ShellStreamExit {
            aborted: true,
            abort_reason: Some(pb::ShellAbortReason::Timeout as i32),
            ..Default::default()
        }))
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    assert!(results[0].is_error);
    assert!(results[0].content.contains("before timeout"));
    assert!(
        results[0].content.contains("timed out"),
        "{}",
        results[0].content
    );
}

#[tokio::test]
async fn shell_throw_keeps_bounded_partial_output_in_order_on_card_and_in_history() {
    let mut session = Session::new().await;
    session
        .event(Event::Stderr(pb::ShellStreamStderr {
            data: "警告".into(),
        }))
        .await;
    session
        .event(Event::Stdout(pb::ShellStreamStdout {
            data: format!("开始{}末尾", "中文🙂".repeat(9000)),
        }))
        .await;
    session
        .event(Event::Stderr(pb::ShellStreamStderr {
            data: "结束".into(),
        }))
        .await;
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientControlMessage(
                pb::ExecClientControlMessage {
                    message: Some(pb::exec_client_control_message::Message::Throw(
                        pb::ExecClientThrow {
                            id: session.exec_id,
                            error: "lost transport".into(),
                            ..Default::default()
                        },
                    )),
                },
            )),
        })
        .await;
    session.close_exec().await;
    let results = session.finish(false).await;
    let content = &results[0].content;
    assert!(results[0].is_error && content.contains("lost transport"));
    assert!(content.contains("警告开始") && content.ends_with("末尾结束"));
    assert!(content.len() <= 32768 && content.contains("[truncated:"));
    let cards = session.stored_cards().await;
    assert_eq!(cards.len(), 1);
    let Some(pb::tool_call::Tool::ShellToolCall(stored)) = &cards[0].tool else {
        panic!("missing Shell card");
    };
    assert_eq!(stored.result, session.shell_result);
    let Some(pb::shell_result::Result::SpawnError(error)) = &stored.result.as_ref().unwrap().result
    else {
        panic!("expected error card");
    };
    assert_eq!(&error.error, content);
}
