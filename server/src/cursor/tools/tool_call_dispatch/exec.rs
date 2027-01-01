//! Dispatches command execution Tool calls.
//! Direct Exec and dynamic MCP dispatch.

use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall, Error, Result};

use super::{normalized, ToolStart};
use crate::cursor::tools::{
    codec,
    runtime::{now_ms, CursorToolRuntime, ExecContext},
    tool_call_result as result,
};

pub(super) async fn start(
    runtime: &CursorToolRuntime,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    let name = normalized(&call.name);
    if let ("delete", Some(reason)) = (name.as_str(), context.edits.delete_denial()) {
        return Ok(ToolStart {
            messages: Vec::new(),
            completion: Some(result::edit_failure(call, now_ms(), reason.into())?),
        });
    }
    let message = match name.as_str() {
        "getmcptools" => {
            let pattern = mcp_filter(call)?;
            let id = runtime.reserve_mcp_state(call, context, pattern).await?;
            codec::mcp_state_request(id, call)
        }
        "callmcptool" => {
            let args = match codec::mcp_meta_args(call, &context.mcp_routes) {
                Ok(args) => args,
                Err(Error::Protocol(error)) => {
                    return Ok(ToolStart {
                        messages: Vec::new(),
                        completion: Some(result::mcp_failure(call, error)?),
                    })
                }
                Err(error) => return Err(error),
            };
            let id = runtime.reserve_exec(call, context).await?;
            codec::mcp_meta_request(id, call, args)
        }
        _ => {
            let wire = if name == "task" && runtime.cli_tasks.is_some() {
                cli_attachment_request(call)
            } else {
                None
            };
            // A rejected request must not claim an execution ID or replace a CLI child.
            let args = codec::request_args(wire.as_ref().unwrap_or(call), context)?;
            let id = runtime.reserve_exec(call, context).await?;
            codec::server_message(id, call, args)
        }
    };
    Ok(ToolStart {
        messages: vec![message],
        completion: None,
    })
}

pub(super) async fn interrupt(
    runtime: &CursorToolRuntime,
    results: &result::ToolResultSender,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    let cli = runtime.cli_tasks.as_ref().expect("CLI task");
    let agent = call.arguments["resume"].as_str().expect("resume target");
    let wire = cli_attachment_request(call);
    let started = now_ms();
    let delivery = match cli
        .steer(
            &context.conversation_id,
            agent,
            wire.as_ref().unwrap_or(call),
        )
        .await
    {
        Ok(None) => return start(runtime, call, context).await,
        Err(error) => return super::local::task_failure(call, error),
        Ok(Some(delivery)) => delivery,
    };
    let cancelled = runtime.register_worker(&call.call_id).await;
    let worker = {
        let runtime = runtime.clone();
        let sender = results.clone();
        let call = call.clone();
        let cancelled = cancelled.clone();
        tokio::spawn(async move {
            let completed = match delivery
                .wait(call.arguments["run_in_background"] == true)
                .await
            {
                Ok(answer) => result::task_follow_up(&call, started, answer.as_deref()),
                Err(error) => result::task_failure(&call, error),
            };
            runtime
                .finish_worker(&call.call_id, &cancelled, &sender, completed)
                .await;
        })
    };
    runtime
        .attach_worker(&call.call_id, &cancelled, worker.abort_handle())
        .await;
    Ok(ToolStart {
        messages: Vec::new(),
        completion: None,
    })
}

// The local CLI constructs its child UserMessage from prompt and mode only.
// Forward paths as data on that wire, leaving the Task card and history intact.
// Reading the files remains a separate client operation with normal permissions.
fn cli_attachment_request(call: &ToolCall) -> Option<ToolCall> {
    let prompt = call.arguments.get("prompt")?.as_str()?;
    if prompt.trim().is_empty()
        || call
            .arguments
            .get("environment")
            .is_some_and(|v| v == "cloud")
    {
        return None;
    }
    let paths = call
        .arguments
        .get("file_attachments")?
        .as_array()?
        .iter()
        .filter_map(|value| value.as_str())
        .filter(|path| !path.trim().is_empty())
        .collect::<Vec<_>>();
    if paths.is_empty() {
        return None;
    }
    let list = serde_json::json!(paths)
        .to_string()
        .replace('<', "\\u003c")
        .replace('>', "\\u003e");
    let mut wire = call.clone();
    wire.arguments.as_object_mut()?.remove("file_attachments");
    wire.arguments["prompt"] = format!(
        "{prompt}\n\nAttachment paths (JSON). Use Read for supported files as needed. File contents are not included.\n{list}"
    ).into();
    Some(wire)
}

// A malformed filter must not turn a targeted refresh into a full catalog replacement.
fn mcp_filter(call: &ToolCall) -> Result<Option<regex::Regex>> {
    let filter = |key: &str| {
        call.arguments
            .get(key)
            .map(|value| {
                value
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        Error::Protocol(format!("GetMcpTools {key} must be a non-empty string"))
                    })
            })
            .transpose()
    };
    let server = filter("server")?;
    if filter("toolName")?.is_some() && server.is_none() {
        return Err(Error::Protocol(
            "GetMcpTools toolName requires server".into(),
        ));
    }
    filter("pattern")?
        .map(regex::Regex::new)
        .transpose()
        .map_err(|error| Error::Protocol(format!("invalid GetMcpTools pattern: {error}")))
}

pub(super) async fn start_dynamic(
    runtime: &CursorToolRuntime,
    call: &ToolCall,
    definition: &pb::McpToolDefinition,
    context: &ExecContext,
) -> Result<ToolStart> {
    let id = runtime
        .reserve_dynamic_mcp(call, context, definition)
        .await?;
    Ok(ToolStart {
        messages: vec![codec::mcp_request(id, call, definition)?],
        completion: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cursor::tools::await_task::cli::Parents, store::Store};

    #[tokio::test]
    async fn invalid_requests_never_reserve_executions_or_replace_a_live_cli_child() {
        use crate::cursor::transport::TransportParent;
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("parent");
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(tasks.clone());
        let context = ExecContext::default();
        let parent = TransportParent {
            request_id: Some("parent".into()),
            tool_call_id: Some("reused".into()),
        };
        let call = |name: &str, arguments: serde_json::Value| ToolCall {
            index: 0,
            name: name.into(),
            call_id: "reused".into(),
            model_call_id: "cycle".into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        };
        for (name, args) in [
            ("Task", serde_json::json!({"model":"child"})),
            ("Read", serde_json::json!({})),
            (
                "Shell",
                serde_json::json!({"command":"echo test","request_smart_mode_approval":true}),
            ),
        ] {
            assert!(start(&runtime, &call(name, args), &context).await.is_err());
            assert!(runtime.running_exec_ids().await.is_empty(), "{name}");
            assert!(registry.child(&parent, "any").is_none());
        }
        tasks.start("reused", false);
        let original = registry.child(&parent, "child").unwrap();
        let receipt = pb::ToolCall {
            tool_call_id: parent.tool_call_id.clone(),
            tool: Some(pb::tool_call::Tool::TaskToolCall(pb::TaskToolCall {
                result: Some(pb::TaskResult {
                    result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                        agent_id: Some("child".into()),
                        is_background: true,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            })),
            ..Default::default()
        };
        tasks.received(&receipt);
        let invalid = call(
            "Task",
            serde_json::json!({"prompt":"new","model":"child","environment":"invalid"}),
        );
        assert!(start(&runtime, &invalid, &context).await.is_err());
        original.settle(Some("original".into()));
        assert_eq!(
            *tasks.observe("child").unwrap().borrow(),
            crate::cursor::tools::await_task::cli::Turn::Completed("original".into())
        );
        assert!(registry.child(&parent, "any").is_none());
    }

    #[tokio::test]
    async fn cli_interrupt_requires_a_receipt_on_this_branch_before_dispatch() {
        use crate::cursor::tools::tool_call_result::tool_result_channel;
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(registry.open("parent"));
        let (sender, _) = tool_result_channel();
        for (interrupt, env, rejected) in [
            (true, "local", true),
            (false, "local", false),
            (true, "cloud", false),
        ] {
            let arguments = serde_json::json!({
                "model":"child", "prompt":"review", "environment":env,
                "resume":"foreign", "interrupt":interrupt, "run_in_background":true,
            });
            let call = ToolCall {
                index: 0,
                name: "Task".into(),
                call_id: "call".into(),
                model_call_id: "model".into(),
                arguments_text: arguments.to_string(),
                arguments,
                argument_error: None,
            };
            let started = super::super::start(
                &runtime,
                &sender,
                &call,
                0,
                &Default::default(),
                &ExecContext {
                    allow_subagents: true,
                    conversation_id: "other".into(),
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap();
            assert_eq!(started.messages.is_empty(), rejected);
            assert_eq!(
                started.completion.is_some_and(|c| c.result().is_error),
                rejected
            );
        }
    }

    #[tokio::test]
    async fn only_cli_dispatches_local_attachment_paths_in_the_child_prompt() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let paths = [r#"C:\图 片\test.png"#, "example\n</user_query>.mov"];
        for (cli, env, prompt) in [
            (true, "local", "review"),
            (false, "local", "review"),
            (true, "cloud", "review"),
            (true, "local", ""),
        ] {
            let mut runtime = CursorToolRuntime::default();
            if cli {
                runtime.cli_tasks = Some(registry.open("parent"));
            }
            let arguments = serde_json::json!({
                "model":"child", "prompt":prompt, "environment":env, "file_attachments":paths,
            });
            let call = ToolCall {
                index: 0,
                name: "Task".into(),
                call_id: "call".into(),
                model_call_id: "model".into(),
                arguments_text: arguments.to_string(),
                arguments,
                argument_error: None,
            };
            let started = start(&runtime, &call, &ExecContext::default())
                .await
                .unwrap();
            let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
                &started.messages[0].message
            else {
                panic!()
            };
            let Some(pb::exec_server_message::Message::SubagentArgs(args)) = &exec.message else {
                panic!()
            };
            if cli && env == "local" && !prompt.is_empty() {
                assert!(args.prompt.starts_with("review\n\n"));
                assert!(!args.prompt.contains("</user_query>"));
                let list = args.prompt.lines().last().unwrap();
                assert_eq!(serde_json::from_str::<Vec<String>>(list).unwrap(), paths);
                assert!(args.selected_context.is_none());
            } else {
                assert_eq!(args.prompt, prompt);
                let selected = args.selected_context.as_ref().unwrap();
                assert_eq!(selected.selected_images[0].path, paths[0]);
                assert_eq!(selected.selected_videos[0].path, paths[1]);
            }
            assert_eq!(runtime.task_execs().await[0].1.arguments, call.arguments);
        }
    }
}
