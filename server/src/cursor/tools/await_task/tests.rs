use super::*;
use crate::cursor::tools::{
    codec,
    tool_call_result::{tool_result_channel, ToolCompletion, ToolResultReceiver},
};
use pb::{
    agent_server_message::Message as Server, exec_client_message::Message as ResponseMessage,
    exec_server_message::Message as Request,
};
use serde_json::json;

fn call(args: Value) -> ToolCall {
    ToolCall {
        index: 0,
        call_id: "await-call".into(),
        model_call_id: "model".into(),
        name: "Await".into(),
        arguments_text: args.to_string(),
        arguments: args,
        argument_error: None,
    }
}

#[test]
fn await_ignores_only_outer_padding_around_the_requested_task() {
    for task in ["child", "child 2", "007"] {
        let input = call(json!({"task_id": format!(" \u{feff}{task}\u{3000}\t")}));
        let args = arguments(&input).unwrap();
        assert_eq!(args.wire().task_id, task);
        assert_eq!(args.is_shell(), task == "007");
    }
}

async fn begin(args: Value) -> (CursorToolRuntime, ToolResultReceiver, ToolStart) {
    let runtime = CursorToolRuntime::default();
    let (sender, receiver) = tool_result_channel();
    let context = ExecContext {
        terminals_folder: "/client/terminals".into(),
        allow_subagents: true,
        ..Default::default()
    };
    let started = start(&runtime, &sender, &call(args), &context)
        .await
        .unwrap();
    (runtime, receiver, started)
}

fn exec(message: &pb::AgentServerMessage) -> &pb::ExecServerMessage {
    let Some(Server::ExecServerMessage(exec)) = message.message.as_ref() else {
        panic!("expected client Exec")
    };
    exec
}

async fn reply(
    runtime: &CursorToolRuntime,
    request: &pb::AgentServerMessage,
    message: ResponseMessage,
) {
    let event = codec::client_event(
        &pb::ExecClientMessage {
            id: exec(request).id,
            message: Some(message),
            ..Default::default()
        },
        runtime,
    )
    .await
    .unwrap();
    assert!(matches!(event, codec::ClientExecEvent::Pending));
}

fn read(text: &str) -> ResponseMessage {
    ResponseMessage::ReadResult(pb::ReadResult {
        result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
            output: Some(pb::read_success::Output::Content(text.into())),
            file_size: text.len() as i64,
            ..Default::default()
        })),
    })
}

async fn done(receiver: &mut ToolResultReceiver) -> ToolCompletion {
    tokio::time::timeout(Duration::from_secs(2), receiver.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
}

fn success(completion: &ToolCompletion) -> &pb::await_success::AwaitResult {
    assert!(
        !completion.result().is_error,
        "{}",
        completion.result().content
    );
    let Some(pb::tool_call::Tool::AwaitToolCall(tool)) = completion.tool_call().tool.as_ref()
    else {
        panic!("Await card missing")
    };
    let Some(pb::await_result::Result::Success(result)) =
        tool.result.as_ref().unwrap().result.as_ref()
    else {
        panic!("Await success missing")
    };
    result.await_result.as_ref().unwrap()
}

#[tokio::test]
async fn shell_completion_is_read_from_footer_and_delivered_once() {
    let (runtime, mut receiver, started) = begin(json!({"task_id":"007","block_until_ms":0})).await;
    let request = &started.messages[0];
    let Some(Request::ReadArgs(args)) = exec(request).message.as_ref() else {
        panic!("not a Read")
    };
    assert_eq!(args.path, "/client/terminals/007.txt");
    let text = "---\npid: 10\n---\nhello\n---\nexit_code: -2\nelapsed_ms: 345\n---\n";
    reply(&runtime, request, read(text)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("not complete")
    };
    assert_eq!(value.exit_code, Some(-2));
    assert_eq!(value.runtime_ms, 345);
    assert_eq!(value.output_length, text.len() as u64);
    reply(&runtime, request, read(text)).await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn shell_regex_only_matches_body_and_returns_still_running() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":0,"pattern":"^READY$"})).await;
    reply(
        &runtime,
        &started.messages[0],
        read("---\nREADY\n---\nwaiting\n---\nREADY\n---\n"),
    )
    .await;
    let result = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&result) else {
        panic!("not running")
    };
    assert_eq!(value.regex_match, None);
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":5000,"pattern":"^READY$"})).await;
    reply(
        &runtime,
        &started.messages[0],
        read("---\npid: 1\n---\nREADY\nwaiting"),
    )
    .await;
    let result = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&result) else {
        panic!("not running")
    };
    assert_eq!(value.regex_match.as_deref(), Some("READY"));
}

#[tokio::test]
async fn shell_empty_matches_do_not_wake_or_hide_later_output() {
    let (runtime, mut receiver, started) = begin(json!({
        "task_id":"12","block_until_ms":5000,"pattern":"^$|^READY$"
    }))
    .await;
    let header = "---\r\nstatus: running\r\n---\r\n";
    reply(
        &runtime,
        &started.messages[0],
        read(&format!("{header}starting\r\n\r\n")),
    )
    .await;
    let next = tokio::select! {
        _ = receiver.recv() => panic!("empty match ended observation"),
        message = runtime.next_message() => message,
        _ = tokio::time::sleep(Duration::from_secs(2)) => panic!("missing next read"),
    };
    reply(
        &runtime,
        &next,
        read(&format!("{header}starting\r\n\r\nREADY\r\n")),
    )
    .await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("pattern match must not complete the process");
    };
    assert_eq!(value.regex_match.as_deref(), Some("READY"));
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn shell_poll_uses_another_read_and_does_not_block_cancellation() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":5000})).await;
    reply(&runtime, &started.messages[0], read("working")).await;
    let next = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
        .await
        .unwrap();
    assert_ne!(exec(&next).id, exec(&started.messages[0]).id);
    assert!(matches!(exec(&next).message, Some(Request::ReadArgs(_))));
    let aborts = runtime.interrupt_for_message().await;
    assert_eq!(aborts.len(), 1);
    let Some(Server::ExecServerControlMessage(control)) = aborts[0].message.as_ref() else {
        panic!("not an abort")
    };
    assert!(
        matches!(&control.message,Some(pb::exec_server_control_message::Message::Abort(abort)) if abort.id==exec(&next).id)
    );
    reply(&runtime, &next, read("late\n---\nexit_code: 0\n---")).await;
    tokio::task::yield_now().await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn cancelled_timer_and_queued_read_never_publish_late_work() {
    let (runtime, mut receiver, _) = begin(json!({"block_until_ms":30})).await;
    assert!(runtime.interrupt_for_message().await.is_empty());
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert!(receiver.try_recv().is_none());
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":5000})).await;
    reply(&runtime, &started.messages[0], read("working")).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(runtime.interrupt_for_run_replacement().await.len(), 1);
    assert!(
        tokio::time::timeout(Duration::from_millis(30), runtime.next_message())
            .await
            .is_err()
    );
    assert!(receiver.try_recv().is_none());
}

#[tokio::test]
async fn pure_wait_finishes_without_client_execution() {
    let (runtime, mut receiver, started) = begin(json!({"block_until_ms":5})).await;
    assert!(started.messages.is_empty());
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("not complete")
    };
    assert_eq!(value.runtime_ms, 5);
    assert_eq!(value.task_id, "");
    assert!(runtime.running_exec_ids().await.is_empty());
}

async fn child_status_without_read(response: pb::subagent_await_result::Result) -> ToolCompletion {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":0})).await;
    reply(
        &runtime,
        &started.messages[0],
        ResponseMessage::SubagentAwaitResult(pb::SubagentAwaitResult {
            result: Some(response),
        }),
    )
    .await;
    let completion = tokio::select! {
        result = done(&mut receiver) => result,
        _ = runtime.next_message() => panic!("unexpected transcript read"),
    };
    assert!(runtime.running_exec_ids().await.is_empty());
    completion
}

#[tokio::test]
async fn blank_subagent_transcript_never_delays_a_status_check() {
    use pb::subagent_await_result::Result as R;
    for (response, expected) in [
        (
            R::Complete(pb::SubagentAwaitComplete {
                agent_id: "child".into(),
                transcript_path: Some(" \u{feff}\t".into()),
                final_message: Some("private".into()),
                ..Default::default()
            }),
            "completed",
        ),
        (
            R::StillRunning(pb::SubagentAwaitStillRunning {
                agent_id: "child".into(),
                transcript_path: Some("  ".into()),
            }),
            "still_running",
        ),
    ] {
        let completion = child_status_without_read(response).await;
        let text = &completion.result().content;
        let body: Value = serde_json::from_str(text).unwrap();
        assert_eq!(body["status"], expected);
        assert_eq!(body["output_file_path"], "");
        assert_eq!(body["output_length"], 0);
        assert!(!text.contains("private"));
    }
}

#[tokio::test]
async fn blank_subagent_diagnostics_keep_the_requested_task_on_the_card() {
    use pb::subagent_await_result::Result as R;
    for (response, expected) in [
        (
            R::Error(pb::SubagentAwaitError {
                agent_id: None,
                error: " \u{feff}".into(),
            }),
            "Subagent wait failed: child",
        ),
        (
            R::Error(pb::SubagentAwaitError {
                agent_id: None,
                error: "  client detail  ".into(),
            }),
            "  client detail  ",
        ),
        (R::NotFound(Default::default()), "Subagent not found: child"),
    ] {
        let completion = child_status_without_read(response).await;
        assert!(completion.result().is_error);
        assert_eq!(completion.result().content, expected);
        let Some(pb::tool_call::Tool::AwaitToolCall(card)) = &completion.tool_call().tool else {
            panic!("missing Await card")
        };
        let Some(pb::await_result::Result::Error(error)) = &card.result.as_ref().unwrap().result
        else {
            panic!("missing Await error")
        };
        assert_eq!(error.error, expected);
    }
}

#[tokio::test]
async fn subagent_completion_retains_status_if_transcript_read_fails() {
    for finished in [true, false] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"child","block_until_ms":50})).await;
        let result = if finished {
            pb::subagent_await_result::Result::Complete(pb::SubagentAwaitComplete {
                agent_id: "child".into(),
                transcript_path: Some("/client/child.jsonl".into()),
                final_message: Some("private final body".into()),
                ..Default::default()
            })
        } else {
            pb::subagent_await_result::Result::StillRunning(pb::SubagentAwaitStillRunning {
                agent_id: "child".into(),
                transcript_path: Some("/client/child.jsonl".into()),
            })
        };
        reply(
            &runtime,
            &started.messages[0],
            ResponseMessage::SubagentAwaitResult(pb::SubagentAwaitResult {
                result: Some(result),
            }),
        )
        .await;
        let transcript = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
            .await
            .unwrap();
        assert!(
            matches!(&exec(&transcript).message,Some(Request::ReadArgs(args)) if args.path=="/client/child.jsonl")
        );
        reply(
            &runtime,
            &transcript,
            ResponseMessage::ReadResult(pb::ReadResult {
                result: Some(pb::read_result::Result::FileNotFound(
                    pb::ReadFileNotFound::default(),
                )),
            }),
        )
        .await;
        let completion = done(&mut receiver).await;
        assert_eq!(
            matches!(
                success(&completion),
                pb::await_success::AwaitResult::Complete(_)
            ),
            finished
        );
        assert!(!completion.result().content.contains("private final body"));
        assert!(completion.result().content.contains("\"output_length\":0"));
    }
}

#[tokio::test]
async fn missing_child_and_closed_exec_are_tool_errors() {
    for closed in [false, true] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"missing-child","block_until_ms":0})).await;
        if closed {
            assert!(matches!(
                codec::exec_ended(exec(&started.messages[0]).id, None, &runtime)
                    .await
                    .unwrap(),
                codec::ClientExecEvent::Pending
            ));
        } else {
            reply(
                &runtime,
                &started.messages[0],
                ResponseMessage::SubagentAwaitResult(pb::SubagentAwaitResult {
                    result: Some(pb::subagent_await_result::Result::NotFound(
                        pb::SubagentAwaitNotFound {
                            agent_id: "missing-child".into(),
                        },
                    )),
                }),
            )
            .await;
        }
        let completion = done(&mut receiver).await;
        assert!(completion.result().is_error);
        assert!(matches!(
            completion.tool_call().tool,
            Some(pb::tool_call::Tool::AwaitToolCall(_))
        ));
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}

#[tokio::test]
async fn terminal_read_failures_keep_the_reason_and_path() {
    use pb::read_result::Result as Read;
    for (result, expected) in [
        (Read::Error(Default::default()), "Terminal read failed"),
        (
            Read::Rejected(pb::ReadRejected {
                reason: "  ".into(),
                ..Default::default()
            }),
            "Terminal read rejected",
        ),
        (
            Read::InvalidFile(pb::ReadInvalidFile {
                reason: "client reason".into(),
                ..Default::default()
            }),
            "client reason",
        ),
    ] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"12","block_until_ms":0})).await;
        reply(
            &runtime,
            &started.messages[0],
            ResponseMessage::ReadResult(pb::ReadResult {
                result: Some(result),
            }),
        )
        .await;
        let completion = done(&mut receiver).await;
        assert!(completion.result().is_error);
        assert_eq!(
            completion.result().content,
            format!("{expected}. Terminal file: /client/terminals/12.txt")
        );
    }
}

#[tokio::test]
async fn incomplete_terminal_reads_cannot_establish_running_or_completed_status() {
    let footer = "---\nstatus: succeeded\n---\nstdout\n---\nexit_code: 7\nelapsed_ms: 19\n---\n";
    for output in [
        pb::read_success::Output::Content("---\nstatus: running\n---\n".into()),
        pb::read_success::Output::Content(footer.into()),
        pb::read_success::Output::Data(footer.as_bytes().to_vec()),
    ] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"12","block_until_ms":0})).await;
        reply(
            &runtime,
            &started.messages[0],
            ResponseMessage::ReadResult(pb::ReadResult {
                result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                    total_lines: 12,
                    output: Some(output),
                    ..Default::default()
                })),
            }),
        )
        .await;
        let completion = done(&mut receiver).await;
        assert!(completion.result().is_error);
        assert!(completion.result().content.contains("truncated"));
        assert!(completion
            .result()
            .content
            .contains("/client/terminals/12.txt"));
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}

#[tokio::test]
async fn truncated_shell_output_is_not_reported_as_running() {
    let (runtime, mut receiver, started) = begin(json!({"task_id":"12","block_until_ms":0})).await;
    reply(
        &runtime,
        &started.messages[0],
        ResponseMessage::ReadResult(pb::ReadResult {
            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                truncated: true,
                output: Some(pb::read_success::Output::Content("partial".into())),
                ..Default::default()
            })),
        }),
    )
    .await;
    let completion = done(&mut receiver).await;
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains("truncated"));
    assert!(completion
        .result()
        .content
        .contains("/client/terminals/12.txt"));
}

#[test]
fn parameter_rules_bound_waits_and_reject_invalid_targets() {
    assert_eq!(
        arguments(&call(json!({"block_until_ms":-1})))
            .unwrap()
            .wait_ms,
        30_000
    );
    assert_eq!(
        arguments(&call(json!({"block_until_ms":1e20})))
            .unwrap()
            .wait_ms,
        7_140_000
    );
    assert_eq!(
        arguments(&call(json!({"block_until_ms":5.9})))
            .unwrap()
            .wait_ms,
        5
    );
    for args in [
        json!({"block_until_ms":0}),
        json!({"task_id":5}),
        json!({"taskId":"misspelled"}),
        json!({"task_id":"child","pattern":"ready"}),
    ] {
        assert!(arguments(&call(args)).is_err());
    }
}

#[tokio::test]
async fn validation_failures_keep_await_cards_without_starting_client_work() {
    use crate::cursor::tools::{ToolBatchState, ToolDispatcher};
    use prost::Message;
    use std::collections::{BTreeMap, HashSet};

    for (args, terminals, allow_subagents, expected_error, valid_args) in [
        (json!({"task_id":5}), "", true, "must be a string", false),
        (
            json!({"task_id":"child","pattern":"ready"}),
            "",
            true,
            "only supported for Shell",
            false,
        ),
        (json!({"task_id":"12"}), "", true, "terminals folder", true),
        (
            json!({"task_id":"12"}),
            " \u{feff}\t",
            true,
            "terminals folder",
            true,
        ),
        (
            json!({"task_id":"12","pattern":"["}),
            "/terminals",
            true,
            "Invalid Await pattern",
            true,
        ),
        (json!({"task_id":"child"}), "", false, "unavailable", true),
        (
            json!({"block_until_ms":0}),
            "",
            true,
            "greater than zero",
            false,
        ),
    ] {
        let runtime = CursorToolRuntime::default();
        let dispatcher = ToolDispatcher::new(runtime.clone());
        let call = call(args);
        let dispatched = dispatcher
            .start_batch(
                std::slice::from_ref(&call),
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
                &ExecContext {
                    terminals_folder: terminals.into(),
                    allow_subagents,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(dispatched.len(), 1);
        assert!(dispatched[0].messages.is_empty());
        let completion = dispatched[0]
            .completion
            .as_ref()
            .expect("validation result");
        assert!(completion.result().is_error);
        assert_eq!(completion.result().call_id, call.call_id);
        assert!(
            completion.result().content.contains(expected_error),
            "{}",
            completion.result().content
        );
        let wire = pb::ToolCall::decode(completion.tool_call().encode_to_vec().as_slice()).unwrap();
        assert_eq!(wire.tool_call_id.as_deref(), Some(call.call_id.as_str()));
        let Some(pb::tool_call::Tool::AwaitToolCall(tool)) = wire.tool else {
            panic!("validation failure must remain an Await card")
        };
        assert_eq!(tool.args.is_some(), valid_args);
        let Some(pb::await_result::Result::Error(error)) = tool.result.and_then(|r| r.result)
        else {
            panic!("Await validation error missing")
        };
        assert_eq!(error.error, completion.result().content);
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}

#[tokio::test]
async fn unexpected_stream_result_fails_await_once() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":0})).await;
    let response = ResponseMessage::ShellStream(pb::ShellStream {
        event: Some(pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
            data: "unexpected".into(),
        })),
    });
    reply(&runtime, &started.messages[0], response.clone()).await;
    let completion = done(&mut receiver).await;
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains("SubagentAwaitResult"));
    reply(&runtime, &started.messages[0], response).await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn cancelling_subagent_await_aborts_only_the_observer() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":5000})).await;
    let aborts = runtime.drain_running().await;
    assert_eq!(aborts.len(), 1);
    let Some(Server::ExecServerControlMessage(control)) = aborts[0].message.as_ref() else {
        panic!("not an Exec abort")
    };
    assert!(
        matches!(&control.message, Some(pb::exec_server_control_message::Message::Abort(abort)) if abort.id == exec(&started.messages[0]).id)
    );
    tokio::task::yield_now().await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn terminal_metadata_parsing_preserves_output_and_empty_completion() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":0,"pattern":"READY\\n"})).await;
    reply(
        &runtime,
        &started.messages[0],
        read("---\npid: 10\n---\nREADY\n"),
    )
    .await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("not running")
    };
    assert_eq!(value.regex_match.as_deref(), Some("READY\n"));

    for gap in ["", "\n"] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"12","block_until_ms":0})).await;
        reply(
            &runtime,
            &started.messages[0],
            read(&format!(
                "---\npid: 10\n---\n{gap}---\nexit_code: 0\nelapsed_ms: 45\n---\n"
            )),
        )
        .await;
        let completion = done(&mut receiver).await;
        let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
            panic!("empty output was not complete")
        };
        assert_eq!(value.exit_code, Some(0));
        assert_eq!(value.runtime_ms, 45);
    }
}

#[tokio::test]
async fn running_shell_reports_task_age_for_a_zero_wait_check() {
    let (runtime, mut receiver, started) = begin(json!({"task_id":"12","block_until_ms":0})).await;
    reply(
        &runtime,
        &started.messages[0],
        read("---\nrunning_for_ms: 60000\nstarted_at: 2000-01-01T00:00:00.000Z\n---\nworking\n"),
    )
    .await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("not running")
    };
    assert!((60_000..61_000).contains(&value.runtime_ms));
}

#[tokio::test]
async fn shell_terminal_failure_without_exit_stops_the_wait_and_reports_one_error() {
    for (status, tail) in [
        (
            "failed",
            "\n---\nerror: \"executor failed\"\nelapsed_ms: 65\n---\n",
        ),
        ("failed", ""),
        ("aborted", ""),
    ] {
        assert_terminal_error(status, tail).await;
    }
}

#[tokio::test]
async fn shell_failed_with_unknown_exit_is_not_successful() {
    assert_terminal_error("failed", "\n---\nexit_code: unknown\nelapsed_ms: 65\n---\n").await;
}

#[tokio::test]
async fn shell_aborted_with_unknown_exit_is_not_successful() {
    assert_terminal_error(
        "aborted",
        "\n---\nexit_code: unknown\nended_at: 2026-12-15T09:20:00Z\n---\n",
    )
    .await;
}

async fn assert_terminal_error(status: &str, tail: &str) {
    let file = format!("---\nstatus: {status:<9}\nrunning_for_ms: 65\n---\nworking\n{tail}");
    terminal_error(status, &file).await;
}

async fn terminal_error(status: &str, file: &str) -> String {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":15000})).await;
    let request = &started.messages[0];
    reply(&runtime, request, read(file)).await;
    let completion = done(&mut receiver).await;
    let result = completion.result();
    assert!(result.is_error);
    assert!(result.content.contains(status));
    assert!(result.content.contains("/client/terminals/12.txt"));
    let Some(pb::tool_call::Tool::AwaitToolCall(tool)) = &completion.tool_call().tool else {
        panic!("missing Await card");
    };
    let Some(pb::await_result::Result::Error(error)) = &tool.result.as_ref().unwrap().result else {
        panic!("missing Await error");
    };
    assert_eq!(error.error, result.content);
    reply(&runtime, request, read(file)).await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
    result.content.clone()
}

#[tokio::test]
async fn shell_executor_failure_reports_only_the_current_bounded_diagnostic() {
    let detail = format!("cannot open \"file\"\n{}END", "错".repeat(1100));
    for elapsed in ["", "elapsed_ms: 64\n"] {
        let file = format!(
            "---\nstatus: failed   \nstarted_at: 2026-12-17T11:00:00Z\nrunning_for_ms: 65\n---\nprivate stdout\n\n---\nerror: {}\n{elapsed}ended_at: 2026-12-17T11:00:00.064Z\n---\n",
            json!(detail)
        );
        let file = if elapsed.is_empty() {
            file
        } else {
            file.replace('\n', "\r\n")
        };
        let content = terminal_error("failed", &file).await;
        assert!(content.contains("cannot open \"file\"\n错"));
        assert!(content.contains('…') && content.contains("END"));
        assert!(content.chars().count() < 1100);
        assert!(!content.contains("private stdout"));
    }
}

#[tokio::test]
async fn shell_executor_failure_ignores_ambiguous_or_invalid_records() {
    let end = "ended_at: 2026-12-17T11:00:00.064Z";
    let error = "error: \"fake\"";
    let undated = format!("---\nstatus: failed\n---\n\n---\n{error}\n{end}\n---\n");
    assert!(!terminal_error("failed", &undated).await.contains("fake"));
    for (status, fields) in [
        ("aborted", format!("{error}\n{end}")),
        ("failed", error.into()),
        ("failed", format!("{error}\nended_at: 2000-01-01T00:00:00Z")),
        ("failed", format!("error: fake\n{end}")),
        ("failed", format!("error: \" \u{feff}\"\n{end}")),
        ("failed", format!("{error}\nelapsed_ms: invalid\n{end}")),
        ("failed", format!("{error}\nexit_code: 0\n{end}")),
        ("failed", format!("exit_code: 0\n{error}\n{end}")),
    ] {
        let file = format!("---\nstatus: {status}\nstarted_at: 2026-12-17T11:00:00Z\n---\nworking\n---\n{fields}\n---\n");
        assert_eq!(
            terminal_error(status, &file).await,
            format!("Shell task {status} without an exit code. Output: /client/terminals/12.txt")
        );
    }
}

#[tokio::test]
async fn shell_failure_without_exit_does_not_promote_old_or_undated_stdout() {
    for status in ["failed", "aborted"] {
        for end in [
            "",
            "ended_at: 2000-01-01T00:00:00Z\n",
            "ended_at: invalid\n",
        ] {
            let file = format!("---\nstatus: {status}\nstarted_at: 2026-12-17T11:00:00Z\nrunning_for_ms: 650\n---\nworking\n---\nexit_code: 77\nelapsed_ms: 25\n{end}---\n");
            let (runtime, mut receiver, started) =
                begin(json!({"task_id":"12","block_until_ms":15000})).await;
            reply(&runtime, &started.messages[0], read(&file)).await;
            let completion = done(&mut receiver).await;
            assert!(completion.result().is_error, "{status} {end}");
            assert!(completion.result().content.contains(status));
            assert!(runtime.running_exec_ids().await.is_empty());
        }
    }
}

#[tokio::test]
async fn shell_failure_with_a_current_exit_record_keeps_the_numeric_code() {
    for status in ["failed", "aborted"] {
        let file = format!("---\nstatus: {status}\nstarted_at: 2026-12-17T11:00:00Z\nrunning_for_ms: 650\n---\nworking\n---\nexit_code: 3\nelapsed_ms: 649\nended_at: 2026-12-17T11:00:00.649Z\n---\n");
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"12","block_until_ms":15000})).await;
        reply(&runtime, &started.messages[0], read(&file)).await;
        let completion = done(&mut receiver).await;
        let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
            panic!("missing terminal result");
        };
        assert_eq!(value.exit_code, Some(3));
        assert_eq!(value.runtime_ms, 649);
    }
}

#[tokio::test]
async fn shell_running_header_keeps_footer_shaped_stdout_until_actual_exit() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":15000})).await;
    let stdout = "hello\n---\nexit_code: 77\nelapsed_ms: 25\n---\n";
    reply(
        &runtime,
        &started.messages[0],
        read(&format!("---\nstatus: running  \n---\n{stdout}")),
    )
    .await;
    let next = tokio::select! {
        _ = receiver.recv() => panic!("stdout ended a running task"),
        message = runtime.next_message() => message,
        _ = tokio::time::sleep(Duration::from_secs(2)) => panic!("missing second observation"),
    };
    let actual = format!(
        "---\nstatus: failed   \n---\n{stdout}\n---\nexit_code: 3\nelapsed_ms: 2016\nended_at: 2026-12-14T11:06:21Z\n---\n"
    );
    reply(&runtime, &next, read(&actual)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("missing final status");
    };
    assert_eq!(value.exit_code, Some(3));
    assert_eq!(value.runtime_ms, 2016);
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test]
async fn shell_running_output_pattern_ignores_header_but_can_match_footer_shaped_stdout() {
    let (runtime, mut receiver, started) = begin(json!({
        "task_id":"12","block_until_ms":0,"pattern":"status: running|exit_code: 77"
    }))
    .await;
    reply(
        &runtime,
        &started.messages[0],
        read("---\nstatus: running  \n---\nhello\n---\nexit_code: 77\n---\n"),
    )
    .await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("stdout ended a running task");
    };
    assert_eq!(value.regex_match.as_deref(), Some("exit_code: 77"));
}

#[tokio::test]
async fn shell_bom_before_the_header_preserves_running_status_and_stdout() {
    let (runtime, mut receiver, started) = begin(json!({
        "task_id":"12","block_until_ms":0,"pattern":"status: running|^\u{feff}READY$"
    }))
    .await;
    let file =
        "\u{feff}---\r\nstatus: running\r\n---\r\n\u{feff}READY\r\n---\r\nexit_code: 77\r\n---\r\n";
    reply(&runtime, &started.messages[0], read(file)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("stdout ended a running task");
    };
    assert_eq!(value.regex_match.as_deref(), Some("\u{feff}READY"));
    assert_eq!(value.output_length, file.len() as u64);
}

#[tokio::test]
async fn shell_crlf_metadata_is_not_output_and_a_finished_task_is_not_running() {
    let (runtime, mut receiver, started) = begin(json!({
        "task_id":"12","block_until_ms":0,"pattern":"status: succeeded|exit_code: 0"
    }))
    .await;
    let file = "---\r\nstatus: succeeded\r\n---\r\nhello\r\n---\r\nexit_code: 0\r\nelapsed_ms: 15\r\n---\r\n";
    reply(&runtime, &started.messages[0], read(file)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("CRLF terminal footer missed");
    };
    assert_eq!(value.exit_code, Some(0));
    assert_eq!(value.runtime_ms, 15);
    assert_eq!(value.regex_match, None);
}

#[tokio::test]
async fn shell_success_keeps_stdout_ending_in_a_single_separator() {
    let (runtime, mut receiver, started) = begin(json!({
        "task_id":"12","block_until_ms":0,"pattern":"^READY$"
    }))
    .await;
    let file = "---\r\nstatus: succeeded\r\nrunning_for_ms: 410\r\n---\r\nstdout\r\nREADY\r\nelapsed_ms: 1\r\n---\r\n";
    reply(&runtime, &started.messages[0], read(file)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("expected succeeded task")
    };
    assert_eq!(value.exit_code, None);
    assert_eq!(value.runtime_ms, 410);
    assert_eq!(value.regex_match.as_deref(), Some("READY"));
}

#[tokio::test]
async fn shell_terminal_success_without_footer_never_invents_an_exit_code() {
    let (runtime, mut receiver, started) = begin(json!({"task_id":"12","block_until_ms":0})).await;
    let file = "---\nstatus: succeeded\nrunning_for_ms: 410\n---\nfinished\n";
    reply(&runtime, &started.messages[0], read(file)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::Complete(value) = success(&completion) else {
        panic!("task with a terminal header kept running");
    };
    assert_eq!(value.exit_code, None);
    assert_eq!(value.runtime_ms, 410);
}

fn child_status() -> ResponseMessage {
    ResponseMessage::SubagentAwaitResult(pb::SubagentAwaitResult {
        result: Some(pb::subagent_await_result::Result::StillRunning(
            pb::SubagentAwaitStillRunning {
                agent_id: "child".into(),
                transcript_path: Some("/client/child.jsonl".into()),
            },
        )),
    })
}

#[tokio::test(start_paused = true)]
async fn silent_observer_expires_once_without_guessing_task_state() {
    for (id, block_ms, budget) in [("12", 0, 30), ("child", 0, 30), ("child", 60_000, 90)] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":id,"block_until_ms":block_ms})).await;
        let first = &started.messages[0];
        tokio::task::yield_now().await;
        tokio::time::advance(Duration::from_secs(budget - 1)).await;
        tokio::task::yield_now().await;
        assert!(runtime.is_await(exec(first).id).await);
        assert!(receiver.try_recv().is_none());
        tokio::time::advance(Duration::from_secs(2)).await;
        let completion = done(&mut receiver).await;
        assert!(completion.result().is_error);
        assert!(completion.result().content.contains("timed out"));
        assert_eq!(
            completion
                .result()
                .content
                .contains("/client/terminals/12.txt"),
            id == "12"
        );
        assert!(runtime.running_exec_ids().await.is_empty());
        reply(&runtime, first, child_status()).await;
        assert!(runtime.drain_running().await.is_empty());
        assert!(receiver.try_recv().is_none());
    }
}

#[tokio::test(start_paused = true)]
async fn silent_transcript_preserves_status_and_drops_queued_read() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":60_000})).await;
    reply(&runtime, &started.messages[0], child_status()).await;
    tokio::task::yield_now().await;
    assert_eq!(runtime.running_exec_ids().await.len(), 1);
    tokio::time::advance(Duration::from_secs(31)).await;
    let completion = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("lost child state")
    };
    assert_eq!(value.output_file_path, "/client/child.jsonl");
    assert_eq!(value.output_length, 0);
    assert!(runtime.running_exec_ids().await.is_empty());
    assert!(
        tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
            .await
            .is_err()
    );
    assert!(receiver.try_recv().is_none());
}

#[tokio::test]
async fn transcript_size_survives_partial_or_blob_reads() {
    for (truncated, range_applied) in [(true, false), (false, true), (false, false)] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"child","block_until_ms":0})).await;
        reply(&runtime, &started.messages[0], child_status()).await;
        let read = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
            .await
            .unwrap();
        reply(
            &runtime,
            &read,
            ResponseMessage::ReadResult(pb::ReadResult {
                result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                    truncated,
                    range_applied,
                    file_size: 123456,
                    output_blob_id: Some(vec![1, 2]),
                    ..Default::default()
                })),
            }),
        )
        .await;
        let completion = done(&mut receiver).await;
        let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
            panic!("lost child state")
        };
        assert_eq!(value.output_length, 123456);
    }
}

#[tokio::test(start_paused = true)]
async fn expired_poll_cannot_answer_another_await_with_the_same_call_id() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"12","block_until_ms":1000})).await;
    reply(&runtime, &started.messages[0], read("working")).await;
    let poll = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
        .await
        .unwrap();
    tokio::time::advance(Duration::from_secs(31)).await;
    assert!(done(&mut receiver).await.result().is_error);
    assert!(runtime.running_exec_ids().await.is_empty());
    let (sender, mut current) = tool_result_channel();
    let context = ExecContext {
        allow_subagents: true,
        ..Default::default()
    };
    let new = start(
        &runtime,
        &sender,
        &call(json!({"task_id":"child","block_until_ms":0})),
        &context,
    )
    .await
    .unwrap();
    assert_ne!(exec(&poll).id, exec(&new.messages[0]).id);
    reply(&runtime, &poll, read("late")).await;
    assert!(matches!(
        codec::exec_ended(exec(&poll).id, Some("late failure"), &runtime)
            .await
            .unwrap(),
        codec::ClientExecEvent::Pending
    ));
    assert!(current.try_recv().is_none());
    assert!(runtime.is_await(exec(&new.messages[0]).id).await);
    reply(&runtime, &new.messages[0], child_status()).await;
    let transcript = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
        .await
        .unwrap();
    reply(&runtime, &transcript, read("new")).await;
    let completion = done(&mut current).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completion) else {
        panic!("lost child state")
    };
    assert_eq!(value.output_length, 3);
    assert!(current.try_recv().is_none());
    assert!(receiver.try_recv().is_none());
}

#[tokio::test(start_paused = true)]
async fn steering_before_status_never_creates_a_child_result() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":60_000})).await;
    let aborts = tokio::time::timeout(Duration::from_secs(1), runtime.interrupt_for_message())
        .await
        .unwrap();
    assert_eq!(aborts, [codec::abort(exec(&started.messages[0]).id)]);
    reply(&runtime, &started.messages[0], child_status()).await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn steering_keeps_still_running_without_waiting_for_optional_metadata() {
    let (runtime, mut receiver, started) =
        begin(json!({"task_id":"child","block_until_ms":60_000})).await;
    reply(&runtime, &started.messages[0], child_status()).await;
    let transcript = tokio::time::timeout(Duration::from_secs(1), runtime.next_message())
        .await
        .unwrap();
    let aborts = tokio::time::timeout(Duration::from_secs(1), runtime.interrupt_for_message())
        .await
        .unwrap();
    assert_eq!(aborts, [codec::abort(exec(&transcript).id)]);
    let completed = done(&mut receiver).await;
    let pb::await_success::AwaitResult::StillRunning(value) = success(&completed) else {
        panic!("unexpected completion")
    };
    assert_eq!(value.output_length, 0);
    assert_eq!(value.output_file_path, "/client/child.jsonl");
    reply(&runtime, &transcript, read("late")).await;
    assert!(receiver.try_recv().is_none());
    assert!(runtime.running_exec_ids().await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn steering_preserves_a_ready_shell_exit_but_not_an_unfinished_poll() {
    for finished in [true, false] {
        let (runtime, mut receiver, started) =
            begin(json!({"task_id":"15","block_until_ms":60_000})).await;
        let body = if finished {
            "result\n---\nexit_code: 5\n---"
        } else {
            "working"
        };
        reply(&runtime, &started.messages[0], read(body)).await;
        tokio::time::timeout(Duration::from_secs(1), runtime.interrupt_for_message())
            .await
            .unwrap();
        if finished {
            let completed = done(&mut receiver).await;
            let pb::await_success::AwaitResult::Complete(value) = success(&completed) else {
                panic!("missing exit")
            };
            assert_eq!(value.exit_code, Some(5));
        }
        assert!(receiver.try_recv().is_none());
        assert!(runtime.running_exec_ids().await.is_empty());
    }
}

#[tokio::test]
async fn terminal_file_uses_client_separators_and_keeps_leading_zeroes() {
    for (folder, expected) in [
        (
            "/path with space/terminals/",
            "/path with space/terminals/007.txt",
        ),
        (r"C:\项目\terminals\", r"C:\项目\terminals\007.txt"),
        (r"\\host\share\terminals", r"\\host\share\terminals\007.txt"),
    ] {
        let runtime = CursorToolRuntime::default();
        let (sender, _receiver) = tool_result_channel();
        let context = ExecContext {
            terminals_folder: folder.into(),
            ..Default::default()
        };
        let started = start(
            &runtime,
            &sender,
            &call(json!({"task_id":"007","block_until_ms":0})),
            &context,
        )
        .await
        .unwrap();
        let request = &started.messages[0];
        let Some(Request::ReadArgs(args)) = exec(request).message.as_ref() else {
            panic!("expected read")
        };
        assert_eq!(args.path, expected);
        reply(&runtime, request, read("running")).await;
    }
}
