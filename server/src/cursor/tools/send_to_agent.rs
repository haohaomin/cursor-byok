//! Send between a CLI parent and one of its confirmed background tasks.
use super::{
    runtime::{now_ms, CursorToolRuntime, EditPolicy, ExecContext},
    text::js_whitespace,
    tool_call_dispatch::ToolStart,
    tool_call_result::{ToolCompletion, ToolResultSender},
};
use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{ToolCall, ToolResult},
    Error, Result,
};
use pb::send_to_agent_result::Result as Outcome;

pub(super) fn arguments(call: &ToolCall) -> Result<pb::SendToAgentArgs> {
    let object = call
        .arguments
        .as_object()
        .ok_or_else(|| Error::Protocol("SendToAgent arguments must be an object".into()))?;
    if let Some(name) = object
        .keys()
        .find(|k| !matches!(k.as_str(), "agent_id" | "message"))
    {
        return Err(Error::Protocol(format!(
            "Unknown SendToAgent parameter: {name}"
        )));
    }
    let agent = call.arguments["agent_id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.trim() == *s && !matches!(*s, "mainBot" | "self"))
        .ok_or_else(|| Error::Protocol("SendToAgent requires a valid recipient ID.".into()))?;
    let message = call.arguments["message"]
        .as_str()
        .unwrap_or_default()
        .trim_matches(js_whitespace);
    if message.is_empty() || message.encode_utf16().count() > 100_000 {
        return Err(Error::Protocol(
            "SendToAgent message must contain 1 to 100000 UTF-16 code units after trimming".into(),
        ));
    }
    Ok(pb::SendToAgentArgs {
        tool_call_id: call.call_id.clone(),
        agent_id: agent.into(),
        message: message.into(),
        delivery: "queue".into(),
        ..Default::default()
    })
}

pub(super) async fn start(
    runtime: &CursorToolRuntime,
    results: &ToolResultSender,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    let args = arguments(call)?;
    if args.agent_id == "parent" {
        let reporter = runtime
            .cli_reporter
            .as_ref()
            .filter(|_| !context.allow_subagents)
            .ok_or_else(|| {
                Error::Protocol("Only a background CLI subagent may report to its parent.".into())
            })?;
        let started = now_ms();
        if !reporter.pending() {
            reporter
                .queue(call, &args.message)
                .await
                .map_err(|e| Error::Protocol(e.into()))?;
            return Ok(ToolStart {
                messages: Vec::new(),
                completion: Some(finish(call, started, Some(args), queued_report())),
            });
        }
        // Waiting here would block cancellation and replacement of the child.
        let reporter = reporter.clone();
        let report = call.clone();
        return spawn(runtime, results, call, started, async move {
            let outcome = match reporter.queue(&report, &args.message).await {
                Ok(()) => queued_report(),
                Err(error) => Outcome::Error(pb::SendToAgentError {
                    error: error.into(),
                }),
            };
            (args, outcome)
        })
        .await;
    }
    let cli = runtime
        .cli_tasks
        .as_ref()
        .filter(|_| context.allow_subagents && matches!(context.edits, EditPolicy::Normal))
        .ok_or_else(|| {
            Error::Protocol(
                "SendToAgent requires a CLI parent in a mode that allows delegation.".into(),
            )
        })?;
    let started = now_ms();
    let delivery = cli
        .queue_message(context, &args, call)
        .await
        .map_err(|e| Error::Protocol(e.into()))?;
    spawn(runtime, results, call, started, async move {
        let outcome = match delivery.wait(true).await {
            Ok(_) => Outcome::Success(pb::SendToAgentSuccess {
                worker_bc_id: args.agent_id.clone(),
                delivered_as: "queued".into(),
                message:
                    "Message delivered to the running subagent. Use Await for its final answer."
                        .into(),
                ..Default::default()
            }),
            Err(error) => Outcome::Error(pb::SendToAgentError {
                error: error.into(),
            }),
        };
        (args, outcome)
    })
    .await
}

fn queued_report() -> Outcome {
    Outcome::Success(pb::SendToAgentSuccess {
        delivered_as: "queued".into(),
        message: "Message queued for the parent agent. Continue your task.".into(),
        ..Default::default()
    })
}

async fn spawn(
    runtime: &CursorToolRuntime,
    results: &ToolResultSender,
    call: &ToolCall,
    started: u64,
    delivery: impl std::future::Future<Output = (pb::SendToAgentArgs, Outcome)> + Send + 'static,
) -> Result<ToolStart> {
    let owner = runtime.register_worker(&call.call_id).await;
    let worker = {
        let runtime = runtime.clone();
        let sender = results.clone();
        let call = call.clone();
        let owner = owner.clone();
        async move {
            let (args, outcome) = delivery.await;
            let completion = finish(&call, started, Some(args), outcome);
            runtime
                .finish_worker(&call.call_id, &owner, &sender, Ok(completion))
                .await;
        }
    };
    runtime
        .spawn_worker(&call.call_id, &owner, Box::pin(worker))
        .await;
    Ok(ToolStart {
        messages: Vec::new(),
        completion: None,
    })
}

pub(super) fn failure(call: &ToolCall, error: String) -> ToolCompletion {
    finish(
        call,
        now_ms(),
        arguments(call).ok(),
        Outcome::Error(pb::SendToAgentError { error }),
    )
}

fn finish(
    call: &ToolCall,
    started: u64,
    args: Option<pb::SendToAgentArgs>,
    outcome: Outcome,
) -> ToolCompletion {
    let (content, is_error) = match &outcome {
        Outcome::Success(success) => (success.message.clone(), false),
        Outcome::Error(error) => (error.error.clone(), true),
    };
    ToolCompletion::new(
        call,
        started,
        ToolResult {
            call_id: call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        pb::tool_call::Tool::SendToAgentToolCall(pb::SendToAgentToolCall {
            args,
            result: Some(pb::SendToAgentResult {
                result: Some(outcome),
            }),
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn malformed_messages_and_unsupported_recipients_keep_native_errors() {
        for arguments in [
            json!({"message":"text"}),
            json!({"agent_id":"self","message":"text"}),
            json!({"agent_id":"mainBot","message":"text"}),
            json!({"agent_id":" agent","message":"text"}),
            json!({"agent_id":"agent","message":" \u{feff}"}),
            json!({"agent_id":"agent","message":"💡".repeat(50001)}),
            json!({"agent_id":"agent","message":"text","interrupt":true}),
            json!({"agent_id":"agent","message":"text","model":"other"}),
        ] {
            let call = ToolCall {
                index: 0,
                name: "SendToAgent".into(),
                call_id: "send".into(),
                model_call_id: "cycle".into(),
                arguments_text: arguments.to_string(),
                arguments,
                argument_error: None,
            };
            let error = super::arguments(&call).unwrap_err();
            let completion = super::super::validation_failure(&call, error.to_string())
                .unwrap()
                .completion
                .unwrap();
            let Some(pb::tool_call::Tool::SendToAgentToolCall(card)) = &completion.tool_call().tool
            else {
                panic!()
            };
            assert!(completion.result().is_error && card.args.is_none());
            assert!(matches!(
                card.result.as_ref().unwrap().result,
                Some(Outcome::Error(_))
            ));
        }
    }
}
