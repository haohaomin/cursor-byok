//! Decodes Tool execution responses received from Cursor.
use crate::{
    cursor::{
        protocol::{events, proto::agent::v1 as pb},
        tools::{
            compat, edit,
            runtime::{CursorToolRuntime, EditPolicy, ExecStage, PendingExec},
            text::nonblank,
            tool_call_result::{self as result, ToolCompletion},
        },
    },
    model::ToolCall,
    Error, Result,
};

use super::request::edit_write_request;

pub enum ClientExecEvent {
    Messages(Vec<pb::AgentServerMessage>),
    Delta(Box<pb::AgentServerMessage>),
    Message(Box<pb::AgentServerMessage>),
    Completed(Box<ToolCompletion>),
    Pending,
}

pub async fn client_event(
    message: &pb::ExecClientMessage,
    pending: &CursorToolRuntime,
) -> Result<ClientExecEvent> {
    if pending.is_interrupted(message.id).await {
        if message.message.as_ref().is_some_and(is_terminal) {
            pending.discard_exec(message.id).await;
        }
        return Ok(ClientExecEvent::Pending);
    }
    let call = match pending.exec_call(message.id).await {
        Some(call) => call,
        None if pending.completed_call(message.id).await.is_some() => {
            tracing::warn!(id = message.id, "ignoring duplicate terminal tool response");
            return Ok(ClientExecEvent::Pending);
        }
        None => {
            tracing::warn!(
                id = message.id,
                "ignoring response for unknown tool execution"
            );
            return Ok(ClientExecEvent::Pending);
        }
    };
    if !message.hook_additional_contexts.is_empty() {
        pending
            .append_hook_additional_contexts(message.id, &message.hook_additional_contexts)
            .await;
    }
    if pending.is_semble(message.id).await {
        return super::super::semble::client_event(message, pending).await;
    }
    let Some(wire_result) = &message.message else {
        return Ok(ClientExecEvent::Pending);
    };
    if let pb::exec_client_message::Message::ShellStream(pb::ShellStream {
        event: Some(pb::shell_stream::Event::HookContext(context)),
    }) = wire_result
    {
        pending
            .append_hook_additional_contexts(message.id, &context.hook_additional_contexts)
            .await;
        return Ok(ClientExecEvent::Pending);
    }
    if pending.is_shell_draining(message.id).await {
        return Ok(ClientExecEvent::Pending);
    }
    if pending.is_await(message.id).await {
        let Some(entry) = pending.take_exec(message.id).await else {
            return Ok(ClientExecEvent::Pending);
        };
        if let ExecStage::Await(sender) = entry.stage {
            let _ = sender.send(Ok(wire_result.clone()));
        }
        return Ok(ClientExecEvent::Pending);
    }
    let pb::exec_client_message::Message::ShellStream(stream) = wire_result else {
        // A timed-out Await can retire its id after exec_call was looked up.
        let Some(entry) = pending.take_exec(message.id).await else {
            return Ok(ClientExecEvent::Pending);
        };
        return match entry.stage {
            ExecStage::Await(sender) => {
                let _ = sender.send(Ok(wire_result.clone()));
                Ok(ClientExecEvent::Pending)
            }
            ExecStage::EditRead => advance_edit(entry, wire_result, pending).await,
            ExecStage::Direct
            | ExecStage::ShellDraining(_)
            | ExecStage::DynamicMcp(_)
            | ExecStage::McpState(_)
            | ExecStage::EditWrite(_)
            | ExecStage::Semble(_) => completed(entry, wire_result.clone()),
        };
    };
    use pb::shell_stream::Event;
    let event = match &stream.event {
        Some(Event::Stdout(stdout)) => {
            if pending.append_stdout(message.id, &stdout.data).await {
                ClientExecEvent::Delta(Box::new(shell_delta(&call, true, &stdout.data)))
            } else {
                ClientExecEvent::Pending
            }
        }
        Some(Event::Stderr(stderr)) => {
            if pending.append_stderr(message.id, &stderr.data).await {
                ClientExecEvent::Delta(Box::new(shell_delta(&call, false, &stderr.data)))
            } else {
                ClientExecEvent::Pending
            }
        }
        Some(Event::Start(_)) | Some(Event::HookContext(_)) => ClientExecEvent::Pending,
        Some(Event::Exit(exit)) => {
            pending
                .finish_shell_stream(message.id, |entry| shell_exit_result(message, exit, entry))
                .await;
            ClientExecEvent::Pending
        }
        Some(Event::Backgrounded(backgrounded)) => {
            pending
                .finish_shell_stream(message.id, |entry| {
                    shell_backgrounded_result(backgrounded, entry)
                })
                .await;
            ClientExecEvent::Pending
        }
        Some(Event::Rejected(value)) => {
            pending
                .finish_shell_stream(message.id, |_| pb::ShellResult {
                    result: Some(pb::shell_result::Result::Rejected(value.clone())),
                    ..Default::default()
                })
                .await;
            ClientExecEvent::Pending
        }
        Some(Event::PermissionDenied(value)) => {
            pending
                .finish_shell_stream(message.id, |_| pb::ShellResult {
                    result: Some(pb::shell_result::Result::PermissionDenied(value.clone())),
                    ..Default::default()
                })
                .await;
            ClientExecEvent::Pending
        }
        Some(Event::SandboxUnsupported(value)) => {
            pending
                .finish_shell_stream(message.id, |_| pb::ShellResult {
                    result: Some(pb::shell_result::Result::SpawnError(pb::ShellSpawnError {
                        command: value.command.clone(),
                        working_directory: value.working_directory.clone(),
                        error: value.reason.clone(),
                    })),
                    ..Default::default()
                })
                .await;
            ClientExecEvent::Pending
        }
        None => ClientExecEvent::Pending,
    };
    Ok(event)
}

/// StreamClose and Throw both release the execution through its current owner.
pub async fn exec_ended(
    id: u32,
    failure: Option<&str>,
    pending: &CursorToolRuntime,
) -> Result<ClientExecEvent> {
    if pending.is_interrupted(id).await {
        pending.discard_exec(id).await;
        return Ok(ClientExecEvent::Pending);
    }
    let Some(mut entry) = pending.take_exec(id).await else {
        return Ok(ClientExecEvent::Pending);
    };
    if matches!(entry.stage, ExecStage::ShellDraining(_)) {
        let ExecStage::ShellDraining(result) =
            std::mem::replace(&mut entry.stage, ExecStage::Direct)
        else {
            unreachable!()
        };
        return completed(
            entry,
            pb::exec_client_message::Message::ShellResult(*result),
        );
    }
    let failure = failure.map(|reason| format!("Exec {} failed: {reason}", entry.call.call_id));
    let error = failure
        .as_deref()
        .unwrap_or("Cursor Exec stream closed before returning a terminal result");
    if let ExecStage::Await(sender) = entry.stage {
        let _ = sender.send(Err(error.into()));
        return Ok(ClientExecEvent::Pending);
    }

    if matches!(entry.stage, ExecStage::Semble(_)) {
        let message = super::super::semble::fail(entry, pending, error.into()).await?;
        return Ok(ClientExecEvent::Messages(vec![message]));
    }

    if matches!(entry.stage, ExecStage::Direct) && entry.call.name.eq_ignore_ascii_case("Task") {
        return completed(
            entry,
            pb::exec_client_message::Message::SubagentResult(pb::SubagentResult {
                result: Some(pb::subagent_result::Result::Error(pb::SubagentError {
                    error: error.into(),
                    ..Default::default()
                })),
            }),
        );
    }
    if entry.call.name.eq_ignore_ascii_case("Shell") || entry.call.name.eq_ignore_ascii_case("Bash")
    {
        let contexts = entry.hook_additional_contexts.clone();
        // A transport error can end a running process's stream after live output.
        // Keep the error terminal and include only what arrived before the close.
        let mut error = error.to_owned();
        entry.append_partial_shell_output(&mut error);
        let command = entry
            .call
            .arguments
            .get("command")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string();
        let working_directory = entry
            .call
            .arguments
            .get("working_directory")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string();
        return Ok(ClientExecEvent::Completed(Box::new(
            result::from_exec(
                entry,
                &pb::exec_client_message::Message::ShellResult(pb::ShellResult {
                    result: Some(pb::shell_result::Result::SpawnError(pb::ShellSpawnError {
                        command,
                        working_directory,
                        error,
                    })),
                    ..Default::default()
                }),
            )?
            .with_hook_additional_contexts(contexts),
        )));
    }
    let rendered = match &entry.stage {
        ExecStage::DynamicMcp(definition) => {
            Ok(super::render_dynamic_mcp(&entry.call, definition, false))
        }
        _ => super::render_tool_call(&entry.call, false),
    };
    let rendered = match rendered {
        Ok(rendered) => rendered,
        Err(Error::Protocol(message)) => {
            return Ok(ClientExecEvent::Completed(Box::new(
                compat::failure_with_message(&entry.call, message)
                    .with_hook_additional_contexts(entry.hook_additional_contexts.clone()),
            )));
        }
        Err(Error::Json(error)) => {
            return Ok(ClientExecEvent::Completed(Box::new(
                compat::failure_with_message(&entry.call, error.to_string())
                    .with_hook_additional_contexts(entry.hook_additional_contexts.clone()),
            )));
        }
        Err(error) => return Err(error),
    };
    Ok(ClientExecEvent::Completed(Box::new(
        ToolCompletion::from_rendered(
            &entry.call,
            entry.started_at_ms,
            error.into(),
            true,
            rendered,
        )?
        .with_hook_additional_contexts(entry.hook_additional_contexts),
    )))
}

fn is_terminal(message: &pb::exec_client_message::Message) -> bool {
    use pb::{exec_client_message::Message, shell_stream::Event};

    match message {
        Message::ShellStream(stream) => matches!(
            stream.event.as_ref(),
            Some(Event::Exit(_))
                | Some(Event::Backgrounded(_))
                | Some(Event::Rejected(_))
                | Some(Event::PermissionDenied(_))
                | Some(Event::SandboxUnsupported(_))
        ),
        _ => true,
    }
}

async fn advance_edit(
    entry: PendingExec,
    result: &pb::exec_client_message::Message,
    registry: &CursorToolRuntime,
) -> Result<ClientExecEvent> {
    if let Err(error) = entry.context.edits.validate(&edit::path(&entry.call)?) {
        return Ok(ClientExecEvent::Completed(Box::new(
            result::edit_failure(&entry.call, entry.started_at_ms, error)?
                .with_hook_additional_contexts(entry.hook_additional_contexts),
        )));
    }
    let prepared = match result {
        pb::exec_client_message::Message::ReadResult(result) => {
            edit::after_read(&entry.call, result)
        }
        // Even a targeted edit sends the entire file back to Cursor.
        pb::exec_client_message::Message::RedactedReadResult(_) => {
            Err("cannot edit a redacted Read result".into())
        }
        _ => {
            let message = format!("expected ReadResult for edit tool {}", entry.call.name);
            return Ok(ClientExecEvent::Completed(Box::new(
                compat::failure_with_message(&entry.call, message)
                    .with_hook_additional_contexts(entry.hook_additional_contexts),
            )));
        }
    };
    let write = match prepared {
        Ok(write) => write,
        Err(error) => {
            return Ok(ClientExecEvent::Completed(Box::new(
                result::edit_failure(&entry.call, entry.started_at_ms, error)?
                    .with_hook_additional_contexts(entry.hook_additional_contexts),
            )))
        }
    };
    let id = registry
        .reserve_edit_write(
            &entry.call,
            &entry.context,
            write.clone(),
            entry.started_at_ms,
            entry.hook_additional_contexts,
        )
        .await?;
    Ok(ClientExecEvent::Message(Box::new(edit_write_request(
        id,
        &entry.call,
        &write,
        matches!(entry.context.edits, EditPolicy::Plan(_)),
    )?)))
}

// Resolve paths and diagnostics before the model, card and Review read the receipt.
// A missing protobuf string must not merge files or hide a failed operation.
fn normalize_file_result(call: &ToolCall, result: &mut pb::exec_client_message::Message) {
    use pb::{
        delete_result::Result as Delete, exec_client_message::Message,
        write_result::Result as Write,
    };
    let (path, diagnostic) = match result {
        Message::WriteResult(r) => match r.result.as_mut() {
            Some(Write::Success(v)) => (&mut v.path, None),
            Some(Write::NoSpace(v)) => (&mut v.path, None),
            Some(Write::Error(v)) => (&mut v.path, Some((&mut v.error, "Write failed"))),
            Some(Write::Rejected(v)) => (&mut v.path, Some((&mut v.reason, "Write rejected"))),
            Some(Write::PermissionDenied(v)) => {
                (&mut v.path, Some((&mut v.error, "Write permission denied")))
            }
            None => return,
        },
        Message::DeleteResult(r) => match r.result.as_mut() {
            Some(Delete::Success(v)) => (&mut v.path, None),
            Some(Delete::FileNotFound(v)) => (&mut v.path, None),
            Some(Delete::NotFile(v)) => (&mut v.path, None),
            Some(Delete::FileBusy(v)) => (&mut v.path, None),
            Some(Delete::Error(v)) => (&mut v.path, Some((&mut v.error, "Delete failed"))),
            Some(Delete::Rejected(v)) => (&mut v.path, Some((&mut v.reason, "Delete rejected"))),
            Some(Delete::PermissionDenied(v)) => (
                &mut v.path,
                Some((&mut v.client_visible_error, "Delete permission denied")),
            ),
            None => return,
        },
        _ => return,
    };
    if nonblank(path).is_none() {
        if let Ok(requested) = edit::path(call) {
            *path = requested;
        }
    }
    if let Some((text, fallback)) = diagnostic {
        if nonblank(text).is_none() {
            *text = fallback.into();
        }
    }
}

fn completed(
    pending: PendingExec,
    mut result: pb::exec_client_message::Message,
) -> Result<ClientExecEvent> {
    normalize_file_result(&pending.call, &mut result);
    let call = pending.call.clone();
    let contexts = pending.hook_additional_contexts.clone();
    let task = matches!(pending.stage, ExecStage::Direct) && call.name.eq_ignore_ascii_case("Task");
    let completion = match result::from_exec(pending, &result) {
        Ok(completion) => completion,
        Err(Error::Protocol(message)) if task => result::task_failure(&call, &message)?,
        Err(Error::Protocol(message)) => compat::failure_with_message(&call, message),
        Err(Error::Json(error)) => compat::failure_with_message(&call, error.to_string()),
        Err(error) => return Err(error),
    };
    Ok(ClientExecEvent::Completed(Box::new(
        completion.with_hook_additional_contexts(contexts),
    )))
}

fn shell_exit_result(
    message: &pb::ExecClientMessage,
    exit: &pb::ShellStreamExit,
    entry: &mut PendingExec,
) -> pb::ShellResult {
    let (stdout, stderr, combined) = entry.take_shell_output();
    let result = if exit.code == 0 && !exit.aborted {
        pb::shell_result::Result::Success(pb::ShellSuccess {
            working_directory: exit.cwd.clone(),
            exit_code: exit.code as i32,
            output_location: exit.output_location.clone(),
            stdout,
            stderr,
            interleaved_output: Some(combined),
            local_execution_time_ms: exit
                .local_execution_time_ms
                .or(message.local_execution_time_ms),
            ..Default::default()
        })
    } else {
        pb::shell_result::Result::Failure(pb::ShellFailure {
            working_directory: exit.cwd.clone(),
            exit_code: exit.code as i32,
            output_location: exit.output_location.clone(),
            stdout,
            stderr,
            interleaved_output: Some(combined),
            abort_reason: exit.abort_reason,
            aborted: exit.aborted,
            local_execution_time_ms: exit
                .local_execution_time_ms
                .or(message.local_execution_time_ms),
            ..Default::default()
        })
    };
    pb::ShellResult {
        result: Some(result),
        is_background: Some(false),
        ..Default::default()
    }
}

fn shell_backgrounded_result(
    backgrounded: &pb::ShellStreamBackgrounded,
    entry: &mut PendingExec,
) -> pb::ShellResult {
    let (stdout, stderr, combined) = entry.take_shell_output();
    pb::ShellResult {
        result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
            command: backgrounded.command.clone(),
            working_directory: backgrounded.working_directory.clone(),
            stdout,
            stderr,
            shell_id: Some(backgrounded.shell_id),
            pid: backgrounded.pid,
            ms_to_wait: backgrounded.ms_to_wait,
            background_reason: backgrounded.reason,
            interleaved_output: Some(combined),
            ..Default::default()
        })),
        is_background: Some(true),
        pid: backgrounded.pid,
        ..Default::default()
    }
}

fn shell_delta(call: &ToolCall, stdout: bool, content: &str) -> pb::AgentServerMessage {
    let delta = if stdout {
        pb::shell_tool_call_delta::Delta::Stdout(pb::ShellToolCallStdoutDelta {
            content: content.into(),
        })
    } else {
        pb::shell_tool_call_delta::Delta::Stderr(pb::ShellToolCallStderrDelta {
            content: content.into(),
        })
    };
    events::server_interaction(pb::interaction_update::Message::ToolCallDelta(Box::new(
        pb::ToolCallDeltaUpdate {
            call_id: call.call_id.clone(),
            tool_call_delta: Some(Box::new(pb::ToolCallDelta {
                delta: Some(pb::tool_call_delta::Delta::ShellToolCallDelta(
                    pb::ShellToolCallDelta { delta: Some(delta) },
                )),
            })),
            model_call_id: call.model_call_id.clone(),
        },
    )))
}
