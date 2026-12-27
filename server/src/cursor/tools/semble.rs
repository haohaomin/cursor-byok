//! One Semble call owns collection Execs, immutable bodies and its search worker.

mod collection;

use collection::{Collection, Declined};
use std::sync::{atomic::AtomicBool, Arc};

use crate::{
    cursor::{client_path, protocol::proto::agent::v1 as pb},
    model::ToolCall,
    search::{
        self,
        snapshot::{normalize_root, valid_root, windows_root, Collector},
        SembleOperation,
    },
    store::Store,
    Error, Result,
};

use super::{
    codec::{self, ClientExecEvent},
    runtime::{now_ms, CursorToolRuntime, ExecContext, ExecStage, PendingExec},
    tool_call_result::{self as result, ToolResultSender},
};

pub(crate) struct SembleExecution {
    collection: Collection,
    operation: SembleOperation,
    collector: Collector,
    pub(super) cancelled: Arc<AtomicBool>,
    results: ToolResultSender,
    store: Option<Store>,
}

pub(crate) async fn start(
    runtime: &CursorToolRuntime,
    results: &ToolResultSender,
    call: &ToolCall,
    context: &ExecContext,
    store: Option<Store>,
) -> Result<Vec<pb::AgentServerMessage>> {
    let tool_name = call.name.to_ascii_lowercase();
    let operation =
        SembleOperation::parse(&tool_name, call.arguments.clone()).map_err(Error::Protocol)?;
    let started = now_ms();
    if operation.repo().starts_with("https://") || operation.repo().starts_with("http://") {
        let cancelled = runtime.register_worker(&call.call_id).await;
        let (owner, results, owned_call) = (runtime.clone(), results.clone(), call.clone());
        let worker_cancelled = cancelled.clone();
        let worker = tokio::spawn(async move {
            let output =
                search::execute_semble(&tool_name, owned_call.arguments.clone(), store).await;
            let completion = result::semble(&owned_call, started, output);
            owner
                .finish_worker(&owned_call.call_id, &worker_cancelled, &results, completion)
                .await;
        });
        runtime
            .attach_worker(&call.call_id, &cancelled, worker.abort_handle())
            .await;
        return Ok(Vec::new());
    }
    let root = normalize_root(operation.repo());
    // Windows can address a case-sensitive WSL tree. Compare the drive and
    // separators only, and keep UNC shares distinct from the POSIX root.
    let key = client_path::comparison_key(&root);
    if !valid_root(&root)
        || !context.workspace_paths.iter().any(|workspace| {
            let workspace = normalize_root(workspace);
            if !valid_root(&workspace) || windows_root(&workspace) != windows_root(&root) {
                return false;
            }
            let workspace = client_path::comparison_key(&workspace);
            key == workspace
                || key
                    .strip_prefix(workspace.trim_end_matches('/'))
                    .is_some_and(|tail| tail.starts_with('/'))
        })
    {
        return Err(Error::Protocol(
            "Semble repo must be an absolute directory inside the current Cursor workspace".into(),
        ));
    }
    let collector = Collector::new(root, operation.content());
    let command = collector.command().map_err(Error::Protocol)?;
    let cancelled = runtime.register_worker(&call.call_id).await;
    let state = Box::new(SembleExecution {
        collection: Collection::new(call, context, command),
        operation,
        collector,
        cancelled,
        results: results.clone(),
        store,
    });
    runtime.reserve_semble(call, context, state, started).await
}

impl SembleExecution {
    pub(super) fn append(&mut self, text: &str, stdout: bool) -> std::result::Result<(), String> {
        let (buffer, limit) = if stdout {
            (
                &mut self.collection.stdout,
                crate::search::snapshot::MAX_OUTPUT_BYTES,
            )
        } else {
            (&mut self.collection.stderr, 16384)
        };
        if text.len() > limit.saturating_sub(buffer.len()) {
            return Err("Semble collector output exceeded its limit".into());
        }
        buffer.push_str(text);
        Ok(())
    }

    pub(super) fn request(&self, id: u32, model_call_id: &str) -> Vec<pb::AgentServerMessage> {
        self.collection.request(id, model_call_id)
    }
}

pub(crate) fn cancelled_card(entry: &PendingExec, error: &str) -> Option<pb::AgentServerMessage> {
    let ExecStage::Semble(state) = &entry.stage else {
        return None;
    };
    Some(
        state
            .collection
            .completed(&entry.call.model_call_id, Some(error)),
    )
}

pub(crate) async fn client_event(
    message: &pb::ExecClientMessage,
    runtime: &CursorToolRuntime,
) -> Result<ClientExecEvent> {
    use pb::{exec_client_message::Message, shell_stream::Event};
    let terminal = match message.message.as_ref() {
        Some(Message::ShellStream(stream)) => match stream.event.as_ref() {
            Some(Event::Stdout(value)) => {
                return append(runtime, message.id, &value.data, true).await;
            }
            Some(Event::Stderr(value)) => {
                return append(runtime, message.id, &value.data, false).await;
            }
            Some(Event::Start(_)) | Some(Event::HookContext(_)) | None => {
                return Ok(ClientExecEvent::Pending)
            }
            Some(Event::Exit(exit)) if exit.code == 0 && !exit.aborted => Ok(None),
            Some(Event::Exit(exit)) => Err(format!(
                "Workspace collection exited with code {} (aborted={})",
                exit.code, exit.aborted
            )),
            Some(Event::Rejected(value)) => {
                return declined(runtime, message.id, Declined::Rejected(value)).await;
            }
            Some(Event::PermissionDenied(value)) => {
                return declined(runtime, message.id, Declined::PermissionDenied(value)).await;
            }
            Some(Event::SandboxUnsupported(value)) => Err(format!(
                "Workspace read-only sandbox unavailable: {}",
                value.reason
            )),
            Some(Event::Backgrounded(_)) => {
                let mut messages = vec![codec::abort(message.id)];
                if let Some(entry) = runtime.take_exec(message.id).await {
                    messages.push(
                        fail(
                            entry,
                            runtime,
                            "Workspace collection must remain in the foreground".into(),
                        )
                        .await?,
                    );
                }
                return Ok(ClientExecEvent::Messages(messages));
            }
        },
        Some(Message::ShellResult(shell)) if shell.is_background != Some(true) => {
            match shell.result.as_ref() {
                Some(pb::shell_result::Result::Success(value)) if value.exit_code == 0 => {
                    Ok(Some(value.stdout.clone()))
                }
                Some(pb::shell_result::Result::Rejected(value)) => {
                    return declined(runtime, message.id, Declined::Rejected(value)).await;
                }
                Some(pb::shell_result::Result::PermissionDenied(value)) => {
                    return declined(runtime, message.id, Declined::PermissionDenied(value)).await;
                }
                _ => Err("Workspace collection did not complete successfully".into()),
            }
        }
        None => return Ok(ClientExecEvent::Pending),
        _ => Err("Unexpected workspace collection response".into()),
    };
    let Some(mut entry) = runtime.take_exec(message.id).await else {
        return Ok(ClientExecEvent::Pending);
    };
    let ExecStage::Semble(state) = &mut entry.stage else {
        return Err(Error::Protocol("Invalid Semble execution stage".into()));
    };
    match terminal {
        Ok(output) => {
            if let Some(output) = output {
                state.collection.stdout = output;
            }
            advance(entry, runtime).await
        }
        Err(error) => {
            let detail = state.collection.stderr.trim();
            let error = if detail.is_empty() {
                error
            } else {
                format!("{error}: {detail}")
            };
            Ok(ClientExecEvent::Messages(vec![
                fail(entry, runtime, error).await?,
            ]))
        }
    }
}

async fn declined(
    runtime: &CursorToolRuntime,
    id: u32,
    decision: Declined<'_>,
) -> Result<ClientExecEvent> {
    let Some(entry) = runtime.take_exec(id).await else {
        return Ok(ClientExecEvent::Pending);
    };
    let ExecStage::Semble(state) = entry.stage else {
        return Err(Error::Protocol("Invalid Semble execution stage".into()));
    };
    let (card, error) = state
        .collection
        .declined(&entry.call.model_call_id, decision);
    complete_error(&entry.call, entry.started_at_ms, state, runtime, error).await;
    Ok(ClientExecEvent::Messages(vec![card]))
}

async fn append(
    runtime: &CursorToolRuntime,
    id: u32,
    text: &str,
    stdout: bool,
) -> Result<ClientExecEvent> {
    if let Err(error) = runtime.append_semble_output(id, text, stdout).await {
        let mut messages = vec![codec::abort(id)];
        if let Some(entry) = runtime.take_exec(id).await {
            messages.push(fail(entry, runtime, error).await?);
        }
        Ok(ClientExecEvent::Messages(messages))
    } else {
        Ok(ClientExecEvent::Pending)
    }
}

async fn advance(entry: PendingExec, runtime: &CursorToolRuntime) -> Result<ClientExecEvent> {
    let PendingExec {
        call,
        context,
        started_at_ms,
        stage,
        ..
    } = entry;
    let ExecStage::Semble(mut state) = stage else {
        return Err(Error::Protocol("Invalid Semble execution stage".into()));
    };
    let collected = state.collection.completed(&call.model_call_id, None);
    match state
        .collector
        .accept(&std::mem::take(&mut state.collection.stdout))
    {
        Ok(Some(files)) => {
            let owner = runtime.clone();
            let call_id = call.call_id.clone();
            let cancelled = state.cancelled.clone();
            let worker = tokio::spawn(async move {
                let output = state
                    .operation
                    .execute_snapshot(files, state.cancelled.clone(), state.store)
                    .await;
                let completion = result::semble(&call, started_at_ms, output);
                owner
                    .finish_worker(&call.call_id, &state.cancelled, &state.results, completion)
                    .await;
            });
            runtime
                .attach_worker(&call_id, &cancelled, worker.abort_handle())
                .await;
            Ok(ClientExecEvent::Messages(vec![collected]))
        }
        Ok(None) => match state.collector.command() {
            Ok(command) => {
                state.collection = Collection::new(&call, &context, command);
                let mut messages = vec![collected];
                messages.extend(
                    runtime
                        .reserve_semble(&call, &context, state, started_at_ms)
                        .await?,
                );
                Ok(ClientExecEvent::Messages(messages))
            }
            Err(error) => {
                complete_error(&call, started_at_ms, state, runtime, error).await;
                Ok(ClientExecEvent::Messages(vec![collected]))
            }
        },
        Err(error) => {
            complete_error(&call, started_at_ms, state, runtime, error).await;
            Ok(ClientExecEvent::Messages(vec![collected]))
        }
    }
}

pub(crate) async fn fail(
    entry: PendingExec,
    runtime: &CursorToolRuntime,
    error: String,
) -> Result<pb::AgentServerMessage> {
    let card = cancelled_card(&entry, &error)
        .ok_or_else(|| Error::Protocol("Invalid Semble execution stage".into()))?;
    let ExecStage::Semble(state) = entry.stage else {
        return Err(Error::Protocol("Invalid Semble execution stage".into()));
    };
    complete_error(&entry.call, entry.started_at_ms, state, runtime, error).await;
    Ok(card)
}

async fn complete_error(
    call: &ToolCall,
    started: u64,
    state: Box<SembleExecution>,
    runtime: &CursorToolRuntime,
    error: String,
) {
    let completion = result::semble(call, started, Err(error));
    runtime
        .finish_worker(&call.call_id, &state.cancelled, &state.results, completion)
        .await;
}

#[cfg(test)]
mod tests;
