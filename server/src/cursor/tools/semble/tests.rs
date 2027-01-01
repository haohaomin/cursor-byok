use super::*;
use crate::cursor::tools::tool_call_result::tool_result_channel;
use serde_json::json;

fn call() -> ToolCall {
    ToolCall {
        index: 0,
        call_id: "search-call".into(),
        model_call_id: "model-call".into(),
        name: "SembleSearch".into(),
        arguments_text: String::new(),
        argument_error: None,
        arguments: json!({"repo":"/workspace", "query":"auth"}),
    }
}

fn context() -> ExecContext {
    ExecContext {
        conversation_id: "test-owner".into(),
        workspace_paths: vec!["/workspace".into()],
        ..Default::default()
    }
}

fn unwrap_exec_message(message: pb::AgentServerMessage) -> pb::ExecServerMessage {
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message else {
        panic!("expected Exec");
    };
    exec
}

fn unwrap_exec(messages: Vec<pb::AgentServerMessage>) -> pb::ExecServerMessage {
    let execs = messages
        .into_iter()
        .filter(|message| {
            matches!(
                message.message,
                Some(pb::agent_server_message::Message::ExecServerMessage(_))
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(execs.len(), 1);
    unwrap_exec_message(execs.into_iter().next().unwrap())
}

fn completed_card(message: &pb::AgentServerMessage) -> &pb::ToolCallCompletedUpdate {
    let Some(pb::agent_server_message::Message::InteractionUpdate(update)) = &message.message
    else {
        panic!("expected card update");
    };
    let Some(pb::interaction_update::Message::ToolCallCompleted(completed)) = &update.message
    else {
        panic!("expected completed card");
    };
    assert!(completed
        .tool_call
        .as_ref()
        .unwrap()
        .completed_at_ms
        .is_some());
    completed
}

fn shell_call_id(exec: &pb::ExecServerMessage) -> &str {
    let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = &exec.message else {
        panic!("expected collection request");
    };
    &args.tool_call_id
}

fn terminal_result(message: &pb::AgentServerMessage) -> &pb::shell_result::Result {
    let call = completed_card(message).tool_call.as_ref().unwrap();
    let Some(pb::tool_call::Tool::ShellToolCall(shell)) = &call.tool else {
        panic!("expected collection terminal card");
    };
    shell.result.as_ref().unwrap().result.as_ref().unwrap()
}

fn inventory(id: u32) -> pb::ExecClientMessage {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    let payload = json!({"ok":true,"fingerprint":"a".repeat(64),"inventory":{
    "root":"/workspace","rules":[],"entries":[
        {"path":"auth.rs","is_dir":false,"size":12,"git_match":"none"}
    ]}})
    .to_string();
    pb::ExecClientMessage {
        id,
        message: Some(pb::exec_client_message::Message::ShellResult(
            pb::ShellResult {
                result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                    exit_code: 0,
                    stdout: json!({"offset":0,"total":payload.len(),
                        "sha256":hex::encode(Sha256::digest(payload.as_bytes())),
                        "data":base64::engine::general_purpose::STANDARD.encode(payload.as_bytes())}).to_string(),
                    ..Default::default()
                })),
                ..Default::default()
            },
        )),
        ..Default::default()
    }
}

#[tokio::test]
async fn collection_publishes_a_distinct_terminal_card_before_requesting_approval() {
    use crate::cursor::tools::{ToolBatchState, ToolDispatcher};
    use std::collections::{BTreeMap, HashSet};
    let runtime = CursorToolRuntime::default();
    let dispatcher = ToolDispatcher::new(runtime.clone());
    let dispatched = dispatcher
        .start_batch(
            &[call()],
            ToolBatchState {
                goal_state: None,
                todo_state: None,
                completed: &HashSet::new(),
                started: &HashSet::new(),
                response_text: "",
                response_thinking: "",
            },
            &[],
            &BTreeMap::new(),
            &context(),
        )
        .await
        .unwrap();
    let messages = &dispatched[0].messages;
    let exec_index = messages
        .iter()
        .position(|message| {
            matches!(
                message.message,
                Some(pb::agent_server_message::Message::ExecServerMessage(_))
            )
        })
        .unwrap();
    let exec = unwrap_exec_message(messages[exec_index].clone());
    let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
        panic!("expected collector Shell");
    };
    assert_ne!(
        args.tool_call_id,
        call().call_id,
        "MCP cards cannot host terminal review"
    );
    let card = messages[..exec_index]
        .iter()
        .find_map(|message| {
            let Some(pb::agent_server_message::Message::InteractionUpdate(update)) =
                &message.message
            else {
                return None;
            };
            let Some(pb::interaction_update::Message::ToolCallStarted(started)) = &update.message
            else {
                return None;
            };
            if started.call_id == args.tool_call_id {
                Some(started)
            } else {
                None
            }
        })
        .expect("publish the terminal card before its Exec can request approval");
    assert_eq!(card.model_call_id, call().model_call_id);
    let tool = card.tool_call.as_ref().unwrap();
    assert_eq!(
        tool.tool_call_id.as_deref(),
        Some(args.tool_call_id.as_str())
    );
    let Some(pb::tool_call::Tool::ShellToolCall(shell)) = &tool.tool else {
        panic!("terminal review requires a Shell card");
    };
    assert_eq!(shell.args.as_ref(), Some(&args));
    assert!(!args.skip_approval);
    assert!(args.requested_sandbox_policy.is_none());
    assert!(dispatched[0].completion.is_none());
    assert_eq!(
        runtime.exec_call(exec.id).await.unwrap().name,
        "SembleSearch"
    );
    runtime.drain_running().await;
}

#[tokio::test]
async fn filesystem_search_uses_cursor_policy_without_requesting_an_override() {
    let runtime = CursorToolRuntime::default();
    let (sender, _receiver) = tool_result_channel();
    let exec = unwrap_exec(
        start(&runtime, &sender, &call(), &context(), None)
            .await
            .unwrap(),
    );
    let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
        panic!();
    };
    assert_eq!(args.working_directory, "/workspace");
    assert_eq!(args.timeout_behavior, pb::TimeoutBehavior::Cancel as i32);
    // Ordinary Shell succeeds on the tested remote host with its configured
    // policy; forcing WorkspaceReadonly fails before this collector starts.
    assert!(args.requested_sandbox_policy.is_none());
    assert!(!args.skip_approval);
    assert_eq!(runtime.running_exec_ids().await, vec![exec.id]);
    runtime.drain_running().await;
}

#[tokio::test]
async fn completed_inventory_advances_once_and_cancellation_ignores_late_results() {
    let runtime = CursorToolRuntime::default();
    let (sender, mut receiver) = tool_result_channel();
    let first = unwrap_exec(
        start(&runtime, &sender, &call(), &context(), None)
            .await
            .unwrap(),
    );
    let reply = inventory(first.id);
    let ClientExecEvent::Messages(second) = codec::client_event(&reply, &runtime).await.unwrap()
    else {
        panic!("expected read batch");
    };
    assert_eq!(
        second.len(),
        3,
        "close old card, open new card, then request Exec"
    );
    assert_eq!(completed_card(&second[0]).call_id, shell_call_id(&first));
    assert!(
        !format!("{:?}", second[0]).contains("auth.rs"),
        "raw inventory must not enter the card result"
    );
    let Some(pb::agent_server_message::Message::InteractionUpdate(update)) = &second[1].message
    else {
        panic!("expected next-page card");
    };
    let Some(pb::interaction_update::Message::ToolCallStarted(started)) = &update.message else {
        panic!("start the next card before requesting its Exec");
    };
    let next_id = started.call_id.clone();
    let second = unwrap_exec(second);
    assert_eq!(next_id, shell_call_id(&second));
    assert_ne!(second.id, first.id);
    assert_ne!(shell_call_id(&second), shell_call_id(&first));
    assert!(
        receiver.try_recv().is_none(),
        "collection is not a model completion"
    );
    assert!(matches!(
        codec::client_event(&reply, &runtime).await.unwrap(),
        ClientExecEvent::Pending
    ));
    assert_eq!(runtime.running_exec_ids().await, vec![second.id]);
    let cancelled = runtime.interrupt_for_message().await;
    assert_eq!(cancelled.len(), 2);
    assert_eq!(cancelled[0], codec::abort(second.id));
    assert_eq!(
        completed_card(&cancelled[1]).call_id,
        shell_call_id(&second)
    );
    assert!(matches!(
        codec::client_event(&inventory(second.id), &runtime)
            .await
            .unwrap(),
        ClientExecEvent::Pending
    ));
    assert!(receiver.try_recv().is_none());
}

#[tokio::test]
async fn interrupted_page_handoff_closes_the_taken_card_without_starting_another() {
    use pb::{exec_client_message::Message, shell_result::Result as Shell};
    for cause in ["message", "replacement", "shutdown"] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let first = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let Some(Message::ShellResult(shell)) = inventory(first.id).message else {
            unreachable!()
        };
        let Some(Shell::Success(page)) = shell.result else {
            unreachable!()
        };

        // client_event has taken the completed inventory. Nothing in execs
        // owns its open card when cancellation wins the next reservation.
        let entry = runtime.take_exec(first.id).await.unwrap();
        let interrupted = match cause {
            "message" => runtime.interrupt_for_message().await,
            "replacement" => runtime.interrupt_for_run_replacement().await,
            _ => runtime.drain_running().await,
        };
        assert!(interrupted.is_empty());
        let ClientExecEvent::Messages(messages) =
            advance(entry, &runtime, Some(&page)).await.unwrap()
        else {
            panic!("missing inventory completion");
        };
        assert_eq!(messages.len(), 1, "{cause}");
        assert_eq!(completed_card(&messages[0]).call_id, shell_call_id(&first));
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn background_collection_aborts_without_accepting_a_page_or_advancing() {
    use pb::{exec_client_message::Message, shell_result::Result as Shell};
    for mode in ["stream", "inferred", "explicit", "foreground", "id-only"] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let first = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let mut reply = inventory(first.id);
        if mode == "stream" {
            reply.message = Some(Message::ShellStream(pb::ShellStream {
                event: Some(pb::shell_stream::Event::Backgrounded(Default::default())),
            }));
        } else {
            let Some(Message::ShellResult(shell)) = &mut reply.message else {
                unreachable!()
            };
            shell.is_background = match mode {
                "explicit" => Some(true),
                "foreground" => Some(false),
                _ => None,
            };
            let Some(Shell::Success(value)) = shell.result.as_mut() else {
                unreachable!()
            };
            value.shell_id = Some(12);
            if mode != "id-only" {
                value.background_reason = Some(pb::ShellBackgroundReason::UserRequest as i32);
            }
        }
        let ClientExecEvent::Messages(messages) =
            codec::client_event(&reply, &runtime).await.unwrap()
        else {
            panic!("missing collection response");
        };
        if matches!(mode, "foreground" | "id-only") {
            assert_eq!(messages.len(), 3, "{mode}");
            assert_ne!(unwrap_exec(messages).id, first.id);
            assert!(receiver.try_recv().is_none());
            runtime.drain_running().await;
            continue;
        }
        assert_eq!(messages.len(), 2, "{mode}");
        assert_eq!(messages[0], codec::abort(first.id), "{mode}");
        assert_eq!(completed_card(&messages[1]).call_id, shell_call_id(&first));
        let parent = receiver.try_recv().unwrap().unwrap();
        assert_eq!(parent.result().call_id, "search-call");
        assert!(parent.result().is_error);
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(matches!(
            codec::client_event(&inventory(first.id), &runtime)
                .await
                .unwrap(),
            ClientExecEvent::Pending
        ));
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn collector_accepts_streamed_pages_with_status_only_and_combined_receipts() {
    use pb::{exec_client_message::Message, shell_result::Result as Shell};
    for mode in [
        "status",
        "combined",
        "replaced",
        "excerpt",
        "redirected",
        "stderr",
    ] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let first = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let mut reply = inventory(first.id);
        let Some(Message::ShellResult(shell)) = &mut reply.message else {
            unreachable!()
        };
        let Some(Shell::Success(output)) = shell.result.as_mut() else {
            unreachable!()
        };
        let page = std::mem::take(&mut output.stdout);
        if mode == "combined" {
            output.interleaved_output = Some(page);
        } else {
            for part in page.as_bytes().chunks(82) {
                let chunk = pb::ExecClientMessage {
                    id: first.id,
                    message: Some(Message::ShellStream(pb::ShellStream {
                        event: Some(pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
                            data: String::from_utf8(part.to_vec()).unwrap(),
                        })),
                    })),
                    ..Default::default()
                };
                assert!(matches!(
                    codec::client_event(&chunk, &runtime).await.unwrap(),
                    ClientExecEvent::Pending
                ));
            }
            match mode {
                "replaced" => output.interleaved_output = Some("filtered".into()),
                "excerpt" => output.elided_chars = Some(400),
                "redirected" => output.output_location = Some(Default::default()),
                "stderr" => output.stderr = "filtered".into(),
                _ => {}
            }
        }
        let ClientExecEvent::Messages(messages) =
            codec::client_event(&reply, &runtime).await.unwrap()
        else {
            panic!("missing terminal result")
        };
        assert_eq!(completed_card(&messages[0]).call_id, shell_call_id(&first));
        if !matches!(mode, "status" | "combined") {
            assert_eq!(messages.len(), 1);
            assert!(receiver.recv().await.unwrap().unwrap().result().is_error);
            assert!(runtime.running_exec_ids().await.is_empty());
        } else {
            assert_eq!(
                messages.len(),
                3,
                "{mode} must request the body exactly once"
            );
            assert!(matches!(terminal_result(&messages[0]), Shell::Success(_)));
            assert_ne!(unwrap_exec(messages).id, first.id);
            runtime.drain_running().await;
        }
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn rejection_closes_the_terminal_card_and_returns_one_parent_result_without_retry() {
    let runtime = CursorToolRuntime::default();
    let (sender, mut receiver) = tool_result_channel();
    let exec = unwrap_exec(
        start(&runtime, &sender, &call(), &context(), None)
            .await
            .unwrap(),
    );
    assert!(receiver.try_recv().is_none());
    let rejected = pb::ExecClientMessage {
        id: exec.id,
        message: Some(pb::exec_client_message::Message::ShellStream(
            pb::ShellStream {
                event: Some(pb::shell_stream::Event::Rejected(pb::ShellRejected {
                    reason: "User chose to skip".into(),
                    ..Default::default()
                })),
            },
        )),
        ..Default::default()
    };
    let ClientExecEvent::Messages(messages) =
        codec::client_event(&rejected, &runtime).await.unwrap()
    else {
        panic!("expected terminal card completion");
    };
    assert_eq!(
        messages.len(),
        1,
        "rejection must not dispatch another collector"
    );
    assert_eq!(completed_card(&messages[0]).call_id, shell_call_id(&exec));
    assert!(matches!(
        terminal_result(&messages[0]),
        pb::shell_result::Result::Rejected(value) if value.reason == "User chose to skip"
    ));
    let completion = receiver.recv().await.unwrap().unwrap();
    assert_eq!(completion.result().call_id, call().call_id);
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains("User chose to skip"));
    assert!(matches!(
        completion.tool_call().tool,
        Some(pb::tool_call::Tool::McpToolCall(_))
    ));
    assert!(runtime.running_exec_ids().await.is_empty());
    assert!(matches!(
        codec::client_event(&rejected, &runtime).await.unwrap(),
        ClientExecEvent::Pending
    ));
    assert!(receiver.try_recv().is_none());
}

#[tokio::test]
async fn every_interruption_closes_collection_cards_without_a_synthetic_model_result() {
    for mode in 0..3 {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let exec = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let messages = match mode {
            0 => runtime.drain_running().await,
            1 => runtime.interrupt_for_run_replacement().await,
            _ => runtime.interrupt_for_message().await,
        };
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0], codec::abort(exec.id));
        assert_eq!(completed_card(&messages[1]).call_id, shell_call_id(&exec));
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(matches!(
            codec::exec_ended(exec.id, None, &runtime).await.unwrap(),
            ClientExecEvent::Pending
        ));
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn permission_denial_and_stream_close_complete_only_the_original_tool() {
    for mode in ["denied", "closed", "throw"] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let exec = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        if mode != "denied" {
            let error = (mode == "throw").then_some("collector failed");
            let ClientExecEvent::Messages(cards) =
                codec::exec_ended(exec.id, error, &runtime).await.unwrap()
            else {
                panic!("missing terminal card")
            };
            assert_eq!(cards.len(), 1);
            assert_eq!(completed_card(&cards[0]).call_id, shell_call_id(&exec));
            assert!(matches!(
                terminal_result(&cards[0]),
                pb::shell_result::Result::SpawnError(_)
            ));
        } else {
            let denied = pb::ExecClientMessage {
                id: exec.id,
                message: Some(pb::exec_client_message::Message::ShellStream(
                    pb::ShellStream {
                        event: Some(pb::shell_stream::Event::PermissionDenied(Default::default())),
                    },
                )),
                ..Default::default()
            };
            let ClientExecEvent::Messages(cards) =
                codec::client_event(&denied, &runtime).await.unwrap()
            else {
                panic!("missing permission denial card");
            };
            assert!(matches!(
                terminal_result(&cards[0]),
                pb::shell_result::Result::PermissionDenied(_)
            ));
        }
        let completion = receiver.recv().await.unwrap().unwrap();
        assert!(completion.result().is_error);
        assert_eq!(completion.result().call_id, "search-call");
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn full_collection_receipts_keep_review_decisions_and_close_only_their_own_card() {
    use pb::shell_result::Result as ShellResult;
    for decision in [
        ShellResult::Rejected(pb::ShellRejected {
            reason: "User chose to skip".into(),
            is_readonly: true,
            ..Default::default()
        }),
        ShellResult::PermissionDenied(pb::ShellPermissionDenied {
            error: "Workspace policy".into(),
            is_readonly: true,
            ..Default::default()
        }),
    ] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let exec = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let message = pb::ExecClientMessage {
            id: exec.id,
            message: Some(pb::exec_client_message::Message::ShellResult(
                pb::ShellResult {
                    result: Some(decision.clone()),
                    ..Default::default()
                },
            )),
            ..Default::default()
        };
        let ClientExecEvent::Messages(cards) =
            codec::client_event(&message, &runtime).await.unwrap()
        else {
            panic!("missing decision");
        };
        assert_eq!(cards.len(), 1);
        assert_eq!(completed_card(&cards[0]).call_id, shell_call_id(&exec));
        match (&decision, terminal_result(&cards[0])) {
            (ShellResult::Rejected(sent), ShellResult::Rejected(received)) => {
                assert_eq!(received.reason, sent.reason);
                assert!(received.is_readonly);
            }
            (ShellResult::PermissionDenied(sent), ShellResult::PermissionDenied(received)) => {
                assert_eq!(received.error, sent.error);
                assert!(received.is_readonly);
            }
            _ => panic!("review decision lost"),
        }
        let parent = receiver.recv().await.unwrap().unwrap();
        assert_eq!(parent.result().call_id, "search-call");
        assert!(parent.result().is_error);
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn collection_failure_reports_the_diagnostic_but_never_a_source_page() {
    use pb::shell_result::Result as ShellResult;
    for (result, reason) in [
        (
            ShellResult::Failure(pb::ShellFailure {
                exit_code: 2,
                stdout: json!({"error": "Git ownership check failed"}).to_string(),
                stderr: "DUPLICATE_DETAIL".into(),
                ..Default::default()
            }),
            "Git ownership check failed",
        ),
        (
            ShellResult::Success(pb::ShellSuccess {
                exit_code: 127,
                stdout: "PRIVATE_SOURCE".into(),
                stderr: "Python 3.9+ required".into(),
                ..Default::default()
            }),
            "Python 3.9+ required",
        ),
        (
            ShellResult::Failure(pb::ShellFailure {
                exit_code: 2,
                stdout: json!({"error":"PRIVATE_SOURCE","data":"PRIVATE_SOURCE"}).to_string(),
                ..Default::default()
            }),
            "code 2",
        ),
        (
            ShellResult::Timeout(pb::ShellTimeout {
                timeout_ms: 30000,
                ..Default::default()
            }),
            "30000",
        ),
        (
            ShellResult::SpawnError(pb::ShellSpawnError {
                error: "missing shell".into(),
                ..Default::default()
            }),
            "missing shell",
        ),
    ] {
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let exec = unwrap_exec(
            start(&runtime, &sender, &call(), &context(), None)
                .await
                .unwrap(),
        );
        let message = pb::ExecClientMessage {
            id: exec.id,
            message: Some(pb::exec_client_message::Message::ShellResult(
                pb::ShellResult {
                    result: Some(result),
                    ..Default::default()
                },
            )),
            ..Default::default()
        };
        let ClientExecEvent::Messages(cards) =
            codec::client_event(&message, &runtime).await.unwrap()
        else {
            panic!("missing failed collection card")
        };
        assert_eq!(cards.len(), 1);
        assert_eq!(completed_card(&cards[0]).call_id, shell_call_id(&exec));
        let parent = receiver.recv().await.unwrap().unwrap();
        let error = &parent.result().content;
        assert!(
            parent.result().is_error && error.contains(reason),
            "{error}"
        );
        assert!(!error.contains("PRIVATE_SOURCE") && !error.contains("DUPLICATE_DETAIL"));
        match terminal_result(&cards[0]) {
            ShellResult::Failure(failure) => {
                assert!(failure.stdout.is_empty());
                assert!(failure.stderr.contains(reason));
                assert!(!failure.stderr.contains("PRIVATE_SOURCE"));
            }
            ShellResult::Timeout(timeout) => assert_eq!(timeout.timeout_ms, 30000),
            ShellResult::SpawnError(spawn) => assert_eq!(spawn.error, "missing shell"),
            _ => panic!("wrong collector status"),
        }
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test]
async fn interrupted_search_worker_cannot_publish_after_owner_is_replaced() {
    let runtime = CursorToolRuntime::default();
    let (sender, mut receiver) = tool_result_channel();
    let owner = runtime.register_worker("search-call").await;
    runtime.interrupt_for_run_replacement().await;
    assert!(owner.load(std::sync::atomic::Ordering::Acquire));
    runtime
        .finish_worker(
            "search-call",
            &owner,
            &sender,
            result::semble(&call(), 0, Ok(json!({"results":[]}))),
        )
        .await;
    assert!(receiver.try_recv().is_none());
}

#[tokio::test]
async fn cancellation_aborts_waiting_workers_and_workers_attached_after_interruption() {
    let runtime = CursorToolRuntime::default();
    let owner = runtime.register_worker("search-call").await;
    let worker = tokio::spawn(std::future::pending::<()>());
    runtime
        .attach_worker("search-call", &owner, worker.abort_handle())
        .await;
    runtime.interrupt_for_message().await;
    assert!(worker.await.unwrap_err().is_cancelled());
    let late = tokio::spawn(std::future::pending::<()>());
    runtime
        .attach_worker("search-call", &owner, late.abort_handle())
        .await;
    assert!(late.await.unwrap_err().is_cancelled());
}

#[tokio::test]
async fn missing_or_unrelated_workspace_never_falls_back_to_server_files() {
    let runtime = CursorToolRuntime::default();
    let (sender, _receiver) = tool_result_channel();
    for context in [
        ExecContext::default(),
        ExecContext {
            workspace_paths: vec!["/workspace-other".into()],
            ..Default::default()
        },
    ] {
        assert!(start(&runtime, &sender, &call(), &context, None)
            .await
            .is_err());
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}

#[tokio::test]
async fn workspace_collection_preserves_directory_case_and_host_path_syntax() {
    let unc = r"\\wsl.localhost\Ubuntu-22.04\work\App";
    for (workspace, repo, allowed) in [
        (unc, "//wsl.localhost/Ubuntu-22.04/work/app", false),
        (unc, "//wsl.localhost/Ubuntu-22.04/work/App/src", true),
        (unc, "//wsl.localhost/Ubuntu-22.04/work/AppExtra", false),
        ("C:/work/App", r"c:\work\app", false),
        ("C:/work/App", r"c:\work\App", true),
        ("c:/", r"C:\work\App", true),
        ("/", unc, false),
        ("/", "/work/App", true),
    ] {
        let runtime = CursorToolRuntime::default();
        let (sender, _receiver) = tool_result_channel();
        let mut context = context();
        context.workspace_paths = vec![workspace.into()];
        let mut call = call();
        call.arguments["repo"] = json!(repo);
        let result = start(&runtime, &sender, &call, &context, None).await;
        assert_eq!(result.is_ok(), allowed, "{workspace} -> {repo}");
        if allowed {
            let exec = unwrap_exec(result.unwrap());
            let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
                panic!("expected workspace collection");
            };
            assert_eq!(args.working_directory, repo);
        } else {
            assert!(runtime.running_exec_ids().await.is_empty());
        }
    }
}

#[tokio::test]
async fn overflowing_collection_aborts_exec_and_reports_one_original_tool_error() {
    let runtime = CursorToolRuntime::default();
    let (sender, mut receiver) = tool_result_channel();
    let exec = unwrap_exec(
        start(&runtime, &sender, &call(), &context(), None)
            .await
            .unwrap(),
    );
    let output = pb::ExecClientMessage {
        id: exec.id,
        message: Some(pb::exec_client_message::Message::ShellStream(
            pb::ShellStream {
                event: Some(pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
                    data: "x".repeat(search::snapshot::MAX_OUTPUT_BYTES + 1),
                })),
            },
        )),
        ..Default::default()
    };
    let ClientExecEvent::Messages(messages) = codec::client_event(&output, &runtime).await.unwrap()
    else {
        panic!("missing collector abort");
    };
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0], codec::abort(exec.id));
    assert_eq!(completed_card(&messages[1]).call_id, shell_call_id(&exec));
    let completion = receiver.recv().await.unwrap().unwrap();
    assert_eq!(completion.result().call_id, "search-call");
    assert!(completion.result().is_error);
    codec::client_event(&inventory(exec.id), &runtime)
        .await
        .unwrap();
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires the cached real Semble model; runs actual host shell commands, not Cursor UI"]
async fn real_model_host_exec_round_trip_search_and_related() {
    use std::{fs, process::Command};
    let cache = semble_core::SembleConfig::default().cache_dir;
    let model = cache.join("models/potion-code-16M-v2/model.safetensors");
    assert!(
        model.is_file() && model.with_file_name("tokenizer.json").is_file(),
        "cache the pinned model first"
    );
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(
        root.join("auth.rs"),
        "pub fn validate_login(password: &str) -> bool { !password.is_empty() }\n",
    )
    .unwrap();
    fs::write(
        root.join("config.rs"),
        "pub fn configured_timeout() -> u64 { 30 }\n",
    )
    .unwrap();
    fs::write(
        root.join("private.rs"),
        "pub fn PRIVATE_BODY_MUST_NOT_TRANSFER() {}\n",
    )
    .unwrap();
    fs::write(root.join(".cursorignore"), "private.rs\n").unwrap();
    let context = ExecContext {
        workspace_paths: vec![root.to_string_lossy().into_owned()],
        ..context()
    };
    for related in [false, true] {
        let mut call = call();
        call.name = if related {
            "SembleFindRelated"
        } else {
            "SembleSearch"
        }
        .into();
        call.arguments = if related {
            json!({"repo":root,"file_path":"auth.rs","line":1,"top_k":2})
        } else {
            json!({"repo":root,"query":"Check a user password during login","top_k":2})
        };
        call.arguments_text = call.arguments.to_string();
        let runtime = CursorToolRuntime::default();
        let (sender, mut receiver) = tool_result_channel();
        let mut exec = unwrap_exec(
            start(&runtime, &sender, &call, &context, None)
                .await
                .unwrap(),
        );
        let mut rounds = 0;
        loop {
            let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
                panic!("expected shell collection");
            };
            let output = Command::new("/bin/sh")
                .arg("-c")
                .arg(&args.command)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            let stdout = String::from_utf8(output.stdout).unwrap();
            let wire: serde_json::Value = serde_json::from_str(&stdout).unwrap();
            // This small fixture fits one page per phase. Inspect the decoded
            // payload, not the base64 envelope, for excluded source bodies.
            use base64::Engine;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(wire["data"].as_str().unwrap())
                .unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains("PRIVATE_BODY_MUST_NOT_TRANSFER"));
            let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            if let Some(bodies) = payload.get("files").and_then(serde_json::Value::as_array) {
                assert!(bodies.iter().all(|body| body["path"] != "private.rs"));
            }
            let reply = pb::ExecClientMessage {
                id: exec.id,
                message: Some(pb::exec_client_message::Message::ShellResult(
                    pb::ShellResult {
                        result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                            exit_code: 0,
                            stdout,
                            ..Default::default()
                        })),
                        ..Default::default()
                    },
                )),
                ..Default::default()
            };
            rounds += 1;
            match codec::client_event(&reply, &runtime).await.unwrap() {
                ClientExecEvent::Messages(next) => {
                    if next.iter().any(|message| {
                        matches!(
                            message.message,
                            Some(pb::agent_server_message::Message::ExecServerMessage(_))
                        )
                    }) {
                        exec = unwrap_exec(next);
                    } else {
                        break;
                    }
                }
                _ => panic!("raw collection must not be a provider-visible tool completion"),
            }
            assert!(rounds <= 2);
        }
        assert_eq!(rounds, 2);
        let completion = tokio::time::timeout(std::time::Duration::from_secs(30), receiver.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let result = completion.result();
        assert!(!result.is_error, "{}", result.content);
        assert_eq!(result.call_id, "search-call");
        let value: serde_json::Value = serde_json::from_str(&result.content).unwrap();
        assert_eq!(
            value["results"][0]["file_path"],
            if related { "config.rs" } else { "auth.rs" }
        );
        assert!(!result.content.contains("PRIVATE_BODY_MUST_NOT_TRANSFER"));
        assert!(receiver.try_recv().is_none());
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}
