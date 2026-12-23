//! Render an interrupted execution on its own card without a successful file change.
use super::{now_ms, task_failure, ToolCompletion};
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{await_task, codec, compat, edit, send_message, send_to_agent, tool_call_dispatch},
    },
    model::{ToolCall, ToolResult},
    run::interruption::CANCELLED_TOOL_MESSAGE as MESSAGE,
};

pub(crate) fn cancelled(call: &ToolCall) -> ToolCompletion {
    use pb::tool_call::Tool;
    let generic = || compat::failure_with_message(call, MESSAGE.into());
    // Reuse the native error renderers even when arguments are incomplete.
    match tool_call_dispatch::normalized(&call.name).as_str() {
        "task" => return task_failure(call, MESSAGE).unwrap_or_else(|_| generic()),
        "await" => return await_task::validation_failure(call, MESSAGE.into()),
        "sendmessage" => return send_message::failure(call, MESSAGE.into()),
        "sendtoagent" => return send_to_agent::failure(call, MESSAGE.into()),
        _ => {}
    }
    let Some(mut tool) = codec::render_tool_call(call, false)
        .ok()
        .and_then(|value| value.tool)
    else {
        return generic();
    };
    match &mut tool {
        Tool::ReadToolCall(read) => {
            read.result = Some(pb::ReadToolResult {
                result: Some(pb::read_tool_result::Result::Error(pb::ReadToolError {
                    error_message: MESSAGE.into(),
                })),
            });
        }
        Tool::EditToolCall(entry) => {
            let path = entry
                .args
                .as_ref()
                .map(|args| args.path.clone())
                .unwrap_or_default();
            entry.result = Some(edit::failure(path, MESSAGE));
        }
        Tool::DeleteToolCall(entry) => {
            let path = entry
                .args
                .as_ref()
                .map(|args| args.path.clone())
                .unwrap_or_default();
            entry.result = Some(pb::DeleteResult {
                result: Some(pb::delete_result::Result::Error(pb::DeleteError {
                    path,
                    error: MESSAGE.into(),
                })),
            });
        }
        Tool::GrepToolCall(entry) => {
            entry.result = Some(pb::GrepResult {
                result: Some(pb::grep_result::Result::Error(pb::GrepError {
                    error: MESSAGE.into(),
                })),
            });
        }
        Tool::GlobToolCall(entry) => {
            entry.result = Some(pb::GlobToolResult {
                result: Some(pb::glob_tool_result::Result::Error(pb::GlobToolError {
                    error: MESSAGE.into(),
                })),
            });
        }
        Tool::ReadLintsToolCall(entry) => {
            entry.result = Some(pb::ReadLintsToolResult {
                result: Some(pb::read_lints_tool_result::Result::Error(
                    pb::ReadLintsToolError {
                        error_message: MESSAGE.into(),
                    },
                )),
            });
        }
        Tool::ShellToolCall(shell) => {
            // A stop is not an exit report. Do not infer a signal or exit code.
            shell.result = Some(pb::ShellResult {
                result: Some(pb::shell_result::Result::Failure(pb::ShellFailure {
                    aborted: true,
                    stderr: MESSAGE.into(),
                    ..Default::default()
                })),
                ..Default::default()
            });
        }
        _ => return generic(),
    }
    ToolCompletion::new(
        call,
        now_ms(),
        ToolResult {
            call_id: call.call_id.clone(),
            content: MESSAGE.into(),
            is_error: true,
            image: None,
        },
        tool,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pb::tool_call::Tool;

    fn stop(name: &str) -> ToolCompletion {
        let arguments = match name {
            "Await" => serde_json::json!({"task_id":"child"}),
            "SendToAgent" => serde_json::json!({"agent_id":"worker","message":"Status"}),
            "SendMessage" => serde_json::json!({"message":"Status"}),
            _ => serde_json::json!({
                "path": "/tmp/sample", "file_path": "/tmp/sample", "target_notebook": "/tmp/sample",
                "prompt": "Review", "description": "Review", "task_id": "child",
                "command": "printf sample", "offset": 3, "limit": 4
            }),
        };
        let result = cancelled(&ToolCall {
            index: 0,
            call_id: "call".into(),
            model_call_id: "model".into(),
            name: name.into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        });
        assert_eq!(result.tool_call().tool_call_id.as_deref(), Some("call"));
        assert!(result.result().is_error);
        assert_eq!(result.result().content, MESSAGE);
        assert!(result.file_change.is_none());
        result
    }

    #[test]
    fn cancelled_file_operations_keep_typed_errors_without_recording_changes() {
        for name in ["Write", "StrReplace", "EditNotebook"] {
            let Some(Tool::EditToolCall(edit)) = stop(name).tool_call.tool else {
                panic!("{name}")
            };
            assert_eq!(edit.args.unwrap().path, "/tmp/sample");
            assert!(matches!(
                edit.result.unwrap().result,
                Some(pb::edit_result::Result::Error(_))
            ));
        }
        let Some(Tool::DeleteToolCall(delete)) = stop("Delete").tool_call.tool else {
            panic!()
        };
        assert!(matches!(
            delete.result.unwrap().result,
            Some(pb::delete_result::Result::Error(_))
        ));
        let Some(Tool::ReadToolCall(read)) = stop("Read").tool_call.tool else {
            panic!()
        };
        assert_eq!(read.args.unwrap().offset, Some(3));
        assert!(matches!(
            read.result.unwrap().result,
            Some(pb::read_tool_result::Result::Error(_))
        ));
    }

    #[test]
    fn cancelled_task_shell_and_await_do_not_claim_success_or_start_new_work() {
        let Some(Tool::TaskToolCall(task)) = stop("Task").tool_call.tool else {
            panic!()
        };
        assert!(matches!(
            task.result.unwrap().result,
            Some(pb::task_result::Result::Error(_))
        ));
        let Some(Tool::ShellToolCall(shell)) = stop("Bash").tool_call.tool else {
            panic!()
        };
        assert!(
            matches!(shell.result.unwrap().result, Some(pb::shell_result::Result::Failure(f)) if f.aborted)
        );
        assert!(matches!(
            stop("Await").tool_call.tool,
            Some(Tool::AwaitToolCall(_))
        ));
        assert!(matches!(
            stop("SendMessage").tool_call.tool,
            Some(Tool::SendMessageToolCall(_))
        ));
        let Some(Tool::SendToAgentToolCall(send)) = stop("SendToAgent").tool_call.tool else {
            panic!()
        };
        assert_eq!(send.args.unwrap().agent_id, "worker");
        assert!(matches!(
            send.result.unwrap().result,
            Some(pb::send_to_agent_result::Result::Error(_))
        ));
        assert!(matches!(
            stop("Unknown").tool_call.tool,
            Some(Tool::McpToolCall(_))
        ));
    }
}
