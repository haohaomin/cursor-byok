//! Observe existing client work; awaiting never starts or resumes a task.
pub(crate) mod cli;
mod output;
mod shell;
#[cfg(test)]
mod tests;

pub(super) use output::validation_failure;

use serde_json::Value;
use std::{
    sync::{atomic::AtomicBool, Arc},
    time::Duration,
};
use tokio::{sync::oneshot, time::Instant};
use tokio_util::sync::CancellationToken;

use super::{
    runtime::{now_ms, CursorToolRuntime, ExecContext, Worker},
    tool_call_dispatch::ToolStart,
    tool_call_result::ToolResultSender,
};
use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall, Error, Result};

const MAX_WAIT_MS: u64 = 7_140_000;

pub(crate) struct Arguments {
    task_id: String,
    wait_ms: u32,
    pattern: Option<String>,
}

impl Arguments {
    pub(crate) fn wire(&self) -> pb::AwaitArgs {
        pb::AwaitArgs {
            task_id: self.task_id.clone(),
            block_until_ms: Some(self.wait_ms),
            regex: self.pattern.clone(),
        }
    }

    fn is_shell(&self) -> bool {
        !self.task_id.is_empty() && self.task_id.bytes().all(|b| b.is_ascii_digit())
    }
}

pub(crate) fn arguments(call: &ToolCall) -> Result<Arguments> {
    let values = call
        .arguments
        .as_object()
        .ok_or_else(|| Error::Protocol("Await arguments must be an object".into()))?;
    if let Some(name) = values
        .keys()
        .find(|name| !matches!(name.as_str(), "task_id" | "block_until_ms" | "pattern"))
    {
        return Err(Error::Protocol(format!("Unknown Await parameter: {name}")));
    }
    let task_id = match values.get("task_id") {
        None | Some(Value::Null) => "",
        Some(Value::String(id)) => id.trim(),
        _ => return Err(Error::Protocol("Await task_id must be a string".into())),
    };
    let task_id = if task_id.eq_ignore_ascii_case("none") {
        ""
    } else {
        task_id
    }
    .to_string();
    let wait_ms = match values.get("block_until_ms") {
        None | Some(Value::Null) => 30_000,
        Some(value) => {
            let value = value
                .as_f64()
                .ok_or_else(|| Error::Protocol("Await block_until_ms must be a number".into()))?;
            if !value.is_finite() || value < 0.0 {
                30_000
            } else {
                value.floor().min(MAX_WAIT_MS as f64) as u32
            }
        }
    };
    let pattern = match values.get("pattern") {
        None | Some(Value::Null) => None,
        Some(Value::String(pattern)) => Some(pattern.clone()),
        _ => return Err(Error::Protocol("Await pattern must be a string".into())),
    };
    if task_id.is_empty() && wait_ms == 0 {
        return Err(Error::Protocol(
            "Await without a task_id requires block_until_ms greater than zero".into(),
        ));
    }
    let args = Arguments {
        task_id,
        wait_ms,
        pattern,
    };
    if !args.task_id.is_empty()
        && !args.is_shell()
        && args.pattern.as_ref().is_some_and(|p| !p.is_empty())
    {
        return Err(Error::Protocol(
            "Await pattern is only supported for Shell tasks".into(),
        ));
    }
    Ok(args)
}

// block_until_ms controls the observation. Even a zero-wait status check
// needs one client round trip. Bound that separately from the requested wait.
const CLIENT_TIMEOUT: Duration = Duration::from_secs(30);

struct Response {
    id: u32,
    deadline: Instant,
    receiver: oneshot::Receiver<std::result::Result<pb::exec_client_message::Message, String>>,
}

struct Wait {
    call: ToolCall,
    context: ExecContext,
    args: Arguments,
    runtime: CursorToolRuntime,
    cancelled: Arc<AtomicBool>,
    steer: CancellationToken,
    started_ms: u64,
    started: Instant,
}

impl Wait {
    async fn request(
        &self,
        message: pb::exec_server_message::Message,
    ) -> Result<(pb::AgentServerMessage, Response)> {
        let (id, response) = self
            .runtime
            .reserve_await(&self.call, &self.context, &self.cancelled)
            .await?;
        let (exec_id, budget) = match &message {
            pb::exec_server_message::Message::SubagentAwaitArgs(args) => (
                self.call.call_id.clone(),
                Duration::from_millis(u64::from(args.timeout_ms)) + CLIENT_TIMEOUT,
            ),
            _ => (
                format!("await-read-{}-{id}", self.call.call_id),
                CLIENT_TIMEOUT,
            ),
        };
        Ok((
            pb::AgentServerMessage {
                message: Some(pb::agent_server_message::Message::ExecServerMessage(
                    pb::ExecServerMessage {
                        id,
                        exec_id,
                        message: Some(message),
                        accept_hook_additional_contexts: Some(false),
                        ..Default::default()
                    },
                )),
                ..Default::default()
            },
            Response {
                id,
                deadline: Instant::now() + budget,
                receiver: response,
            },
        ))
    }

    async fn read(&self, path: &str) -> Result<(pb::AgentServerMessage, Response)> {
        self.request(pb::exec_server_message::Message::ReadArgs(pb::ReadArgs {
            path: path.into(),
            tool_call_id: self.call.call_id.clone(),
            ..Default::default()
        }))
        .await
    }

    async fn queue(&self, message: pb::AgentServerMessage) {
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
            message.message.as_ref()
        else {
            unreachable!()
        };
        self.runtime.queue_exec(exec.id, message).await;
    }

    async fn receive(
        &self,
        response: Response,
    ) -> std::result::Result<pb::exec_client_message::Message, String> {
        match tokio::time::timeout_at(response.deadline, response.receiver).await {
            Ok(result) => result.map_err(|_| "Await client execution was cancelled".to_string())?,
            Err(_) => {
                // Expire just this observer. next_message skips its queued reads.
                self.runtime.discard_exec(response.id).await;
                Err(format!(
                    "Await timed out waiting for Cursor to report task {}",
                    self.args.task_id
                ))
            }
        }
    }
}

pub(super) async fn start(
    runtime: &CursorToolRuntime,
    results: &ToolResultSender,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    let args = arguments(call)?;
    if !args.task_id.is_empty() && !args.is_shell() && !context.allow_subagents {
        return Err(Error::Protocol(
            "Subagent waiting is unavailable in this context".into(),
        ));
    }
    let shell = args
        .is_shell()
        .then(|| shell::Shell::new(&args, context))
        .transpose()?;
    let cancelled = runtime.register_worker(&call.call_id).await;
    let wait = Wait {
        call: call.clone(),
        context: context.clone(),
        args,
        runtime: runtime.clone(),
        cancelled: cancelled.clone(),
        steer: CancellationToken::new(),
        started_ms: now_ms(),
        started: Instant::now(),
    };
    let first = if let Some(shell) = &shell {
        Some(wait.read(&shell.path).await?)
    } else if !wait.args.task_id.is_empty() && runtime.cli_tasks.is_none() {
        Some(
            wait.request(pb::exec_server_message::Message::SubagentAwaitArgs(
                pb::SubagentAwaitArgs {
                    agent_id: wait.args.task_id.clone(),
                    timeout_ms: wait.args.wait_ms,
                },
            ))
            .await?,
        )
    } else {
        None
    };
    let (messages, response) = match first {
        Some((message, response)) => (vec![message], Some(response)),
        None => (Vec::new(), None),
    };
    let sender = results.clone();
    let steer = wait.steer.clone();
    let task = tokio::spawn(async move {
        let mut final_message = None;
        let result = if let Some(shell) = shell {
            tokio::select! {
                biased;
                result = shell.run(&wait, response.expect("Shell read response")) => result,
                _ = wait.steer.cancelled() => return,
            }
        } else if let Some(response) = response {
            let status = tokio::select! {
                biased;
                result = wait.receive(response) => result,
                _ = wait.steer.cancelled() => return,
            };
            output::subagent(&wait, status).await
        } else if !wait.args.task_id.is_empty() {
            tokio::select! {
                biased;
                result = cli::observe(&wait) => result.map(|answer| {
                    let elapsed = wait.started.elapsed().as_millis() as u64;
                    let id = &wait.args.task_id;
                    if answer.is_some() {
                        final_message = answer;
                        output::complete(id, elapsed, "", 0, false, None, None)
                    } else {
                        output::running(id, elapsed, "", 0, false, None)
                    }
                }),
                _ = wait.steer.cancelled() => return,
            }
        } else {
            tokio::select! {
                biased;
                _ = wait.steer.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_millis(u64::from(wait.args.wait_ms))) => {}
            }
            Ok(output::complete(
                &wait.args.task_id,
                u64::from(wait.args.wait_ms),
                "",
                0,
                false,
                None,
                None,
            ))
        };
        let completion = output::completion(&wait, result, final_message.as_deref());
        wait.runtime
            .finish_worker(&wait.call.call_id, &wait.cancelled, &sender, Ok(completion))
            .await;
    });
    runtime
        .attach_worker(&call.call_id, &cancelled, Worker::Await { steer, task })
        .await;
    Ok(ToolStart {
        messages,
        completion: None,
    })
}
