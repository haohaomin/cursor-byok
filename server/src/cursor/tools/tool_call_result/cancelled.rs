//! Finish interrupted previews and dispatched tools on their original Cursor cards.
use super::{now_ms, task_failure, ToolCompletion};
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            await_task, codec, compat, edit, runtime::McpRoutes, send_message, send_to_agent,
            tool_call_dispatch,
        },
    },
    model::{ToolCall, ToolResult},
    Result,
};

pub(crate) fn interrupted(
    call: &ToolCall,
    dynamic: Option<&pb::McpToolDefinition>,
    routes: &McpRoutes,
    message: &str,
) -> Result<ToolCompletion> {
    // Use the same precedence as dispatch, including names shared with built-ins.
    if let Some(definition) = dynamic {
        return super::dynamic_mcp_failure(call, definition, message.into());
    }
    Ok(builtin(call, routes, message))
}

fn builtin(call: &ToolCall, routes: &McpRoutes, message: &str) -> ToolCompletion {
    use pb::tool_call::Tool;
    let generic = || compat::failure_with_message(call, message.into());
    // Reuse the native error renderers even when arguments are incomplete.
    let name = tool_call_dispatch::normalized(&call.name);
    match name.as_str() {
        "semblesearch" | "semblefindrelated" => {
            return super::semble(call, now_ms(), Err(message.into())).unwrap_or_else(|_| generic())
        }
        "task" => return task_failure(call, message).unwrap_or_else(|_| generic()),
        "await" => return await_task::validation_failure(call, message.into()),
        "sendmessage" => return send_message::failure(call, message.into()),
        "sendtoagent" => return send_to_agent::failure(call, message.into()),
        _ => {}
    }
    let Some(mut tool) = codec::render_tool_call(call, false)
        .ok()
        .and_then(|value| value.tool)
    else {
        return generic();
    };
    match &mut tool {
        Tool::McpToolCall(entry) if name == "callmcptool" => {
            // An unfinished preview may not have a route or all required fields.
            // Keep its rendered arguments when it was never ready for dispatch.
            if let Ok(args) = codec::mcp_meta_args(call, routes) {
                entry.args = Some(args);
            }
            entry.result = Some(super::mcp::error_result(message.into()));
        }
        Tool::McpAuthToolCall(entry) => {
            entry.result = Some(pb::McpAuthResult {
                result: Some(pb::mcp_auth_result::Result::Error(pb::McpAuthError {
                    error: message.into(),
                })),
            });
        }
        Tool::GetMcpToolsToolCall(entry) => {
            entry.result = Some(pb::GetMcpToolsAgentResult {
                result: Some(pb::get_mcp_tools_agent_result::Result::Error(
                    pb::GetMcpToolsError {
                        error: message.into(),
                    },
                )),
            });
        }
        Tool::ReadMcpResourceToolCall(entry) => {
            let uri = entry
                .args
                .as_ref()
                .map(|args| args.uri.clone())
                .unwrap_or_default();
            entry.result = Some(pb::ReadMcpResourceExecResult {
                result: Some(pb::read_mcp_resource_exec_result::Result::Error(
                    pb::ReadMcpResourceError {
                        uri,
                        error: message.into(),
                    },
                )),
            });
        }
        Tool::WebSearchToolCall(entry) => {
            entry.result = Some(pb::WebSearchResult {
                result: Some(pb::web_search_result::Result::Error(pb::WebSearchError {
                    error: message.into(),
                })),
            });
        }
        Tool::WebFetchToolCall(entry) => {
            let url = entry
                .args
                .as_ref()
                .map(|args| args.url.clone())
                .unwrap_or_default();
            entry.result = Some(pb::WebFetchResult {
                result: Some(pb::web_fetch_result::Result::Error(pb::WebFetchError {
                    url,
                    error: message.into(),
                })),
            });
        }
        Tool::AskQuestionToolCall(entry) => {
            entry.result = Some(pb::AskQuestionResult {
                result: Some(pb::ask_question_result::Result::Error(
                    pb::AskQuestionError {
                        error_message: message.into(),
                    },
                )),
            });
        }
        Tool::CreatePlanToolCall(entry) => {
            entry.result = Some(pb::CreatePlanResult {
                result: Some(pb::create_plan_result::Result::Error(pb::CreatePlanError {
                    error: message.into(),
                })),
                plan_uri: String::new(),
            });
        }
        Tool::SwitchModeToolCall(entry) => {
            entry.result = Some(pb::SwitchModeResult {
                result: Some(pb::switch_mode_result::Result::Error(pb::SwitchModeError {
                    error: message.into(),
                })),
            });
        }
        Tool::GenerateImageToolCall(image) => {
            image.result = Some(pb::GenerateImageResult {
                result: Some(pb::generate_image_result::Result::Error(
                    pb::GenerateImageError {
                        error: message.into(),
                    },
                )),
            });
        }
        Tool::ReadToolCall(read) => {
            read.result = Some(pb::ReadToolResult {
                result: Some(pb::read_tool_result::Result::Error(pb::ReadToolError {
                    error_message: message.into(),
                })),
            });
        }
        Tool::EditToolCall(entry) => {
            let path = entry
                .args
                .as_ref()
                .map(|args| args.path.clone())
                .unwrap_or_default();
            entry.result = Some(edit::failure(path, message));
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
                    error: message.into(),
                })),
            });
        }
        Tool::GrepToolCall(entry) => {
            entry.result = Some(pb::GrepResult {
                result: Some(pb::grep_result::Result::Error(pb::GrepError {
                    error: message.into(),
                })),
            });
        }
        Tool::GlobToolCall(entry) => {
            entry.result = Some(pb::GlobToolResult {
                result: Some(pb::glob_tool_result::Result::Error(pb::GlobToolError {
                    error: message.into(),
                })),
            });
        }
        Tool::ReadLintsToolCall(entry) => {
            entry.result = Some(pb::ReadLintsToolResult {
                result: Some(pb::read_lints_tool_result::Result::Error(
                    pb::ReadLintsToolError {
                        error_message: message.into(),
                    },
                )),
            });
        }
        Tool::ShellToolCall(shell) => {
            // A stop is not an exit report. Do not infer a signal or exit code.
            shell.result = Some(pb::ShellResult {
                result: Some(pb::shell_result::Result::Failure(pb::ShellFailure {
                    aborted: true,
                    stderr: message.into(),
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
            content: message.into(),
            is_error: true,
            image: None,
        },
        tool,
    )
}

#[cfg(test)]
mod tests;
