//! Results attached to a live stop or follow-up belong to existing executions.
//! The preceding Background*Action only reports a local UI handoff.
use std::collections::HashSet;

use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            runtime::{CursorToolRuntime, PendingExec},
            tool_call_result::{self, ToolCompletion},
        },
    },
    model::ToolResult,
    Error, Result,
};
use pb::interrupted_pending_tool_call_resolution::Resolution;

pub(crate) async fn interrupted_results(
    runtime: &CursorToolRuntime,
    active: &HashSet<String>,
    resolutions: Option<pb::InterruptedPendingToolCallResolutions>,
) -> Result<Vec<ToolCompletion>> {
    let mut results = Vec::new();
    for (id, mut entry, result) in runtime.take_interrupt_results(active, resolutions).await {
        let hooks = std::mem::take(&mut entry.hook_additional_contexts);
        let mut completion = match result {
            Resolution::ShellResult(result) => tool_call_result::from_exec(
                entry,
                &pb::exec_client_message::Message::ShellResult(result),
            )?,
            Resolution::TaskResult(result) => {
                let completion = background_task(entry, result)?;
                if let Some(tasks) = &runtime.cli_tasks {
                    tasks.received(completion.tool_call());
                }
                completion
            }
        };
        completion.exec_id = Some(id);
        results.push(completion.with_hook_additional_contexts(hooks));
    }
    Ok(results)
}

fn background_task(entry: PendingExec, result: pb::TaskResult) -> Result<ToolCompletion> {
    // Cursor's native handoff can acknowledge backgrounding without an agent ID.
    let Some(pb::task_result::Result::Success(success)) = result.result else {
        return Err(Error::Protocol(
            "missing background task acknowledgement".into(),
        ));
    };
    let Some(pb::tool_call::Tool::TaskToolCall(mut tool)) =
        super::render_tool_call(&entry.call, false)?.tool
    else {
        return Err(Error::Protocol("expected a Task execution".into()));
    };
    let mut content = "Task moved to the background. Its final result is still pending.".to_owned();
    let id = success.agent_id.filter(|id| !id.trim().is_empty());
    if let Some(id) = &id {
        content.push_str(&format!("\nSubagent ID: {id}"));
    }
    tool.result = Some(pb::TaskResult {
        result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
            is_background: true,
            background_reason: success.background_reason,
            agent_id: id,
            ..Default::default()
        })),
    });
    Ok(ToolCompletion::new(
        &entry.call,
        entry.started_at_ms,
        ToolResult {
            call_id: entry.call.call_id.clone(),
            content,
            is_error: false,
            image: None,
        },
        pb::tool_call::Tool::TaskToolCall(tool),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cursor::tools::runtime::ExecContext, model::ToolCall};

    fn call(name: &str, id: &str) -> ToolCall {
        let arguments =
            serde_json::json!({"command":"printf sample","description":"Review","prompt":"Check"});
        ToolCall {
            index: 0,
            call_id: id.into(),
            model_call_id: "m".into(),
            name: name.into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        }
    }

    fn receipt(id: &str, result: Resolution) -> pb::InterruptedPendingToolCallResolution {
        pb::InterruptedPendingToolCallResolution {
            tool_call_id: id.to_owned(),
            resolution: Some(result),
        }
    }

    #[tokio::test]
    async fn cli_await_sees_an_identified_task_from_the_interrupt_receipt() {
        use crate::cursor::{
            tools::{await_task, tool_call_result::tool_result_channel},
            transport::TransportParent,
        };

        let parents = await_task::cli::Parents::new(
            crate::store::Store::connect("sqlite::memory:")
                .await
                .unwrap(),
        );
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(parents.open("parent"));
        let context = ExecContext {
            allow_subagents: true,
            ..Default::default()
        };
        runtime
            .reserve_exec(&call("Task", "job"), &context)
            .await
            .unwrap();
        let child = parents
            .child(
                &TransportParent {
                    request_id: Some("parent".into()),
                    tool_call_id: Some("job".into()),
                },
                "worker",
            )
            .unwrap();
        child.settle(Some("finished child".into()));

        let active = HashSet::from(["job".into()]);
        let resolutions = pb::InterruptedPendingToolCallResolutions {
            resolutions: vec![receipt(
                "job",
                Resolution::TaskResult(pb::TaskResult {
                    result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                        agent_id: Some("worker".into()),
                        is_background: true,
                        background_reason: pb::SubagentBackgroundReason::UserRequest as i32,
                        ..Default::default()
                    })),
                }),
            )],
        };
        let completed = interrupted_results(&runtime, &active, Some(resolutions))
            .await
            .unwrap();
        assert_eq!(completed.len(), 1);
        assert!(completed[0]
            .result()
            .content
            .contains("Subagent ID: worker"));

        let mut poll = call("Await", "poll");
        poll.arguments = serde_json::json!({"task_id": "worker", "block_until_ms": 0});
        poll.arguments_text = poll.arguments.to_string();
        let (send, mut recv) = tool_result_channel();
        let started = await_task::start(&runtime, &send, &poll, &context)
            .await
            .unwrap();
        assert!(
            started.messages.is_empty(),
            "CLI Await must not launch a new child"
        );
        let response = tokio::time::timeout(std::time::Duration::from_secs(1), recv.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!response.result().is_error, "{}", response.result().content);
        let body: serde_json::Value = serde_json::from_str(&response.result().content).unwrap();
        assert_eq!(body["status"], "completed");
        assert_eq!(body["final_message"], "finished child");
    }

    #[tokio::test]
    async fn receipt_requires_a_unique_active_execution_and_matching_type() {
        let runtime = CursorToolRuntime::default();
        for (name, id) in [
            ("Task", "reused"),
            ("Task", "reused"),
            ("Task", "other"),
            ("Read", "wrong"),
            ("Task", "real"),
        ] {
            runtime
                .reserve_exec(&call(name, id), &ExecContext::default())
                .await
                .unwrap();
        }
        let task = Resolution::TaskResult(pb::TaskResult {
            result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                agent_id: Some("one-child".into()),
                is_background: true,
                background_reason: pb::SubagentBackgroundReason::UserRequest as i32,
                ..Default::default()
            })),
        });
        let active = HashSet::from(["reused".into(), "wrong".into(), "real".into()]);
        let resolutions = pb::InterruptedPendingToolCallResolutions {
            resolutions: ["reused", "other", "wrong", "real", "real"]
                .map(|id| receipt(id, task.clone()))
                .to_vec(),
        };
        let results = interrupted_results(&runtime, &active, Some(resolutions.clone()))
            .await
            .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].result().call_id, "real");
        assert!(results[0]
            .result()
            .content
            .contains("Subagent ID: one-child"));
        assert!(interrupted_results(&runtime, &active, Some(resolutions))
            .await
            .unwrap()
            .is_empty());
        assert_eq!(runtime.running_exec_ids().await.len(), 4);
    }

    #[tokio::test]
    async fn shell_drain_only_retains_bounded_previews_before_stream_close() {
        let runtime = CursorToolRuntime::default();
        let id = runtime
            .reserve_exec(&call("Shell", "long"), &ExecContext::default())
            .await
            .unwrap();
        let chunk = "中文🙂".repeat(8192);
        for _ in 0..64 {
            runtime.append_stdout(id, &chunk).await;
            runtime.append_stderr(id, &chunk).await;
        }
        runtime.append_stdout(id, "end").await;
        runtime
            .finish_shell_stream(id, |entry| {
                let (stdout, stderr, combined) = entry.take_shell_output();
                assert!(
                    stdout.len() <= 16384 && stderr.len() <= 16384 && combined.len() <= 32768,
                    "retained output sizes: {}, {}, {}",
                    stdout.len(),
                    stderr.len(),
                    combined.len()
                );
                assert!(combined.contains("of 10485763 bytes") && combined.ends_with("end"));
                pb::ShellResult::default()
            })
            .await;
    }

    #[tokio::test]
    async fn terminal_shell_keeps_stream_and_hook_before_close_with_matching_receipt() {
        let runtime = CursorToolRuntime::default();
        let id = runtime
            .reserve_exec(&call("Shell", "terminal"), &ExecContext::default())
            .await
            .unwrap();
        runtime.append_stdout(id, "earlier").await;
        runtime
            .finish_shell_stream(id, |entry| {
                let (stdout, stderr, combined) = entry.take_shell_output();
                pb::ShellResult {
                    result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                        stdout,
                        stderr,
                        interleaved_output: Some(combined),
                        ..Default::default()
                    })),
                    ..Default::default()
                }
            })
            .await;
        runtime
            .append_hook_additional_contexts(
                id,
                &[pb::HookAdditionalContext {
                    hook_event_name: "afterShellExecution".into(),
                    content: "hook-value".into(),
                }],
            )
            .await;
        let active = HashSet::from(["terminal".into()]);
        assert!(interrupted_results(&runtime, &active, None)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(runtime.running_exec_ids().await.len(), 1);
        let supplied = Resolution::ShellResult(pb::ShellResult {
            result: Some(pb::shell_result::Result::Failure(pb::ShellFailure {
                exit_code: 1,
                ..Default::default()
            })),
            ..Default::default()
        });
        let receipts = pb::InterruptedPendingToolCallResolutions {
            resolutions: vec![receipt("terminal", supplied)],
        };
        let replies = interrupted_results(&runtime, &active, Some(receipts))
            .await
            .unwrap();
        assert_eq!(replies.len(), 1);
        assert_eq!(replies[0].exec_id, Some(id));
        let result = replies[0].result();
        assert!(!result.is_error);
        assert_eq!(result.content.matches("earlier").count(), 1);
        assert_eq!(result.content.matches("hook-value").count(), 1);
        assert!(runtime.drain_running().await.is_empty());
    }
}
