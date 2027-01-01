//! Encodes Tool execution requests sent to Cursor.
use serde_json::{Map, Value};

use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            edit::{self, EditWrite},
            runtime::{ExecContext, McpRoutes, TaskTarget},
        },
    },
    model::{missing_tool_arguments, ToolCall},
    Error, Result,
};

pub fn request(id: u32, call: &ToolCall, context: &ExecContext) -> Result<pb::AgentServerMessage> {
    Ok(server_message(id, call, request_args(call, context)?))
}

pub(crate) fn request_args(
    call: &ToolCall,
    context: &ExecContext,
) -> Result<pb::exec_server_message::Message> {
    use pb::exec_server_message::Message;
    let string = |name: &str| {
        call.arguments
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| Error::Protocol(format!("{} is missing {name}", call.name)))
    };
    let optional_string = |name: &str| {
        call.arguments
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let int = |name: &str| {
        call.arguments
            .get(name)
            .and_then(Value::as_i64)
            .map(|v| v as i32)
    };
    let message = match normalize(&call.name).as_str() {
        "shell" | "bash" => {
            let command = string("command")?;
            let (simple_commands, parsing_result) = shell_command_metadata(&command);
            Message::ShellStreamArgs(pb::ShellArgs {
                command,
                working_directory: optional_string("working_directory").unwrap_or_default(),
                timeout: shell_timeout(call)?,
                tool_call_id: call.call_id.clone(),
                simple_commands,
                parsing_result,
                file_output_threshold_bytes: Some(40_000),
                timeout_behavior: pb::TimeoutBehavior::Background as i32,
                hard_timeout: Some(86_400_000),
                description: optional_string("description"),
                output_notification: shell_notification(call)?,
                smart_mode_approval: smart_mode_approval(
                    call,
                    "request_smart_mode_approval",
                    "smart_mode_block_reason",
                )?,
                requested_sandbox_policy: shell_sandbox_policy(call),
                close_stdin: true,
                conversation_id: Some(context.conversation_id.clone()),
                admin_command_denylist: context.admin_command_denylist.clone(),
                ..Default::default()
            })
        }
        "read" => Message::ReadArgs(pb::ReadArgs {
            path: edit::path(call)?,
            tool_call_id: call.call_id.clone(),
            offset: read_line_argument(call, "offset")?,
            limit: read_line_argument(call, "limit")?.map(|limit| limit as u32),
            encoding_hint: optional_string("encoding_hint"),
        }),
        "delete" => Message::DeleteArgs(pb::DeleteArgs {
            path: edit::path(call)?,
            tool_call_id: call.call_id.clone(),
        }),
        "grep" => Message::GrepArgs(pb::GrepArgs {
            pattern: string("pattern")?,
            path: optional_string("path"),
            glob: optional_string("glob"),
            output_mode: optional_string("output_mode"),
            context_before: int("-B"),
            context_after: int("-A"),
            context: int("-C"),
            case_insensitive: call.arguments.get("-i").and_then(Value::as_bool),
            r#type: optional_string("type"),
            head_limit: int("head_limit"),
            multiline: call.arguments.get("multiline").and_then(Value::as_bool),
            sort: optional_string("sort"),
            sort_ascending: call
                .arguments
                .get("sort_ascending")
                .and_then(Value::as_bool),
            tool_call_id: call.call_id.clone(),
            sandbox_policy: None,
            offset: int("offset"),
        }),
        "glob" => Message::GrepArgs(pb::GrepArgs {
            pattern: String::new(),
            path: optional_string("target_directory"),
            glob: optional_string("glob_pattern"),
            output_mode: Some("files_with_matches".into()),
            tool_call_id: call.call_id.clone(),
            ..Default::default()
        }),
        "readlints" => Message::DiagnosticsArgs(pb::DiagnosticsArgs {
            path: call
                .arguments
                .get("paths")
                .and_then(Value::as_array)
                .and_then(|paths| paths.first())
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            tool_call_id: call.call_id.clone(),
        }),
        "task" => {
            let target = TaskTarget::from_call(call)?;
            let (resume_agent_id, fork_agent_id) = match target {
                TaskTarget::New => (None, None),
                TaskTarget::Fork => (None, Some(context.conversation_id.clone())),
                TaskTarget::Resume(id) => (Some(id.to_owned()), None),
            };
            // Cursor copies this field into the next child request. An empty
            // type cannot identify an idless kickoff. A resume already has a
            // role and must not be reclassified as a new general-purpose task.
            let subagent_type = match target {
                TaskTarget::Resume(_) => optional_string("subagent_type").unwrap_or_default(),
                TaskTarget::New | TaskTarget::Fork => {
                    super::super::text::nonblank_or(context.task_role(call), "generalPurpose")
                        .to_owned()
                }
            };
            Message::SubagentArgs(pb::SubagentArgs {
                tool_call_id: call.call_id.clone(),
                readonly: context.readonly_role(&subagent_type),
                subagent_type,
                model_id: string("model")?,
                model_parameters: context.task_parameters(call, target),
                prompt: string("prompt")?,
                resume_agent_id,
                run_in_background: call
                    .arguments
                    .get("run_in_background")
                    .and_then(Value::as_bool),
                continuation_config: None,
                parent_conversation_id: Some(context.conversation_id.clone()),
                interrupt: call.arguments.get("interrupt").and_then(Value::as_bool),
                mode: 0,
                fork_agent_id,
                root_parent_conversation_id: Some(context.root_conversation_id.clone()),
                selected_context: task_attachments(call),
                direct_meta_parent_child_subagent: None,
                environment: match optional_string("environment").as_deref() {
                    Some("cloud") => pb::SubagentExecutionEnvironment::Cloud as i32,
                    Some("local") | None => pb::SubagentExecutionEnvironment::Local as i32,
                    Some(value) => {
                        return Err(Error::Protocol(format!(
                            "unknown Task environment: {value}"
                        )))
                    }
                },
                cloud_base_branch: optional_string("cloud_base_branch"),
                credentials: None,
            })
        }
        "fetchmcpresource" => Message::ReadMcpResourceExecArgs(pb::ReadMcpResourceExecArgs {
            server: string("server")?,
            uri: string("uri")?,
            download_path: optional_string("downloadPath"),
            tool_call_id: call.call_id.clone(),
            smart_mode_approval: smart_mode_approval(
                call,
                "requestSmartModeApproval",
                "smartModeBlockReason",
            )?,
        }),
        other => {
            return Err(Error::Protocol(format!(
                "tool {other} is not executed through ExecServerMessage"
            )))
        }
    };
    Ok(message)
}

pub(crate) fn edit_read_request(id: u32, call: &ToolCall) -> Result<pb::AgentServerMessage> {
    Ok(server_message(
        id,
        call,
        pb::exec_server_message::Message::ReadArgs(pb::ReadArgs {
            path: edit::path(call)?,
            tool_call_id: call.call_id.clone(),
            ..Default::default()
        }),
    ))
}

pub(super) fn edit_write_request(
    id: u32,
    call: &ToolCall,
    write: &EditWrite,
    plan_mode: bool,
) -> Result<pb::AgentServerMessage> {
    Ok(server_message(
        id,
        call,
        pb::exec_server_message::Message::WriteArgs(pb::WriteArgs {
            path: edit::path(call)?,
            file_text: write.after.clone(),
            tool_call_id: call.call_id.clone(),
            return_file_content_after_write: true,
            file_bytes: Vec::new(),
            encoding_hint: None,
            plan_mode,
            confine_to_workspace: false,
        }),
    ))
}

pub(crate) fn server_message(
    id: u32,
    call: &ToolCall,
    message: pb::exec_server_message::Message,
) -> pb::AgentServerMessage {
    use pb::exec_server_message::Message;
    let name = normalize(&call.name);
    let accept_hook_additional_contexts = Some(!matches!(
        &message,
        Message::SubagentArgs(_) | Message::McpStateExecArgs(_)
    ));
    // Hidden edit reads only prepare a diff. They must not acknowledge changes
    // the model has never seen or replace the client's last model-read view.
    let record_agent_view =
        (matches!(&message, Message::ReadArgs(_)) && name == "read").then_some(true);
    let refuse_unread_changes =
        (matches!(&message, Message::WriteArgs(_)) && name == "write").then_some(true);
    pb::AgentServerMessage {
        ttft_breakdown: None,
        message: Some(pb::agent_server_message::Message::ExecServerMessage(
            pb::ExecServerMessage {
                id,
                exec_id: call.call_id.clone(),
                span_context: None,
                accept_hook_additional_contexts,
                record_agent_view,
                refuse_unread_changes,
                message: Some(message),
            },
        )),
    }
}

pub fn mcp_request(
    id: u32,
    call: &ToolCall,
    definition: &pb::McpToolDefinition,
) -> Result<pb::AgentServerMessage> {
    let args = call
        .arguments
        .as_object()
        .ok_or_else(|| Error::Protocol(format!("{} arguments must be a JSON object", call.name)))?;
    Ok(pb::AgentServerMessage {
        ttft_breakdown: None,
        message: Some(pb::agent_server_message::Message::ExecServerMessage(
            pb::ExecServerMessage {
                id,
                exec_id: call.call_id.clone(),
                span_context: None,
                accept_hook_additional_contexts: None,
                message: Some(pb::exec_server_message::Message::McpArgs(pb::McpArgs {
                    name: definition.name.clone(),
                    args: json_object_to_prost(args),
                    tool_call_id: call.call_id.clone(),
                    provider_identifier: definition.provider_identifier.clone(),
                    tool_name: definition.tool_name.clone(),
                    smart_mode_approval: None,
                    smart_mode_approval_only: false,
                    skip_approval: false,
                    server_identifier: String::new(),
                })),
                ..Default::default()
            },
        )),
    })
}

pub(crate) fn mcp_meta_args(call: &ToolCall, routes: &McpRoutes) -> Result<pb::McpArgs> {
    let required = |field: &str| {
        call.arguments
            .get(field)
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| Error::Protocol(format!("CallMcpTool is missing {field}")))
    };
    let server = required("server")?;
    let tool = required("toolName")?;
    let route = routes
        .get(&(server.into(), tool.into()))
        .ok_or_else(|| Error::Protocol(format!("MCP descriptor not found for {server}/{tool}")))?;
    if route.name.trim().is_empty()
        || route.provider_identifier.trim().is_empty()
        || route.tool_name != tool
    {
        return Err(Error::Protocol(format!(
            "MCP definition for {server}/{tool} is incomplete or mismatched"
        )));
    }
    let arguments = call
        .arguments
        .get("arguments")
        .map(|value| {
            value.as_object().ok_or_else(|| {
                Error::Protocol("CallMcpTool arguments must be a JSON object".into())
            })
        })
        .transpose()?;
    if !route.input_schema.is_object() && arguments.is_none_or(|args| args.is_empty()) {
        return Err(Error::Protocol(format!(
            "No input schema for {server}/{tool}. Use GetMcpTools with this server and toolName before calling it without arguments."
        )));
    }
    if let Some(fields) = missing_tool_arguments(&route.input_schema, arguments) {
        return Err(Error::Protocol(format!(
            "CallMcpTool arguments for {server}/{tool} require {fields}"
        )));
    }
    Ok(pb::McpArgs {
        name: route.name.clone(),
        args: arguments.map(json_object_to_prost).unwrap_or_default(),
        tool_call_id: call.call_id.clone(),
        provider_identifier: route.provider_identifier.clone(),
        tool_name: route.tool_name.clone(),
        smart_mode_approval: smart_mode_approval(
            call,
            "requestSmartModeApproval",
            "smartModeBlockReason",
        )?,
        server_identifier: server.into(),
        ..Default::default()
    })
}

pub(crate) fn mcp_meta_request(
    id: u32,
    call: &ToolCall,
    args: pb::McpArgs,
) -> pb::AgentServerMessage {
    server_message(id, call, pb::exec_server_message::Message::McpArgs(args))
}

pub fn mcp_state_request(id: u32, call: &ToolCall) -> pb::AgentServerMessage {
    let server_identifiers = call
        .arguments
        .get("server")
        .and_then(Value::as_str)
        .map(|server| vec![server.into()])
        .unwrap_or_default();
    server_message(
        id,
        call,
        pb::exec_server_message::Message::McpStateExecArgs(pb::McpStateExecArgs {
            server_identifiers,
            kick_only: false,
        }),
    )
}

pub fn abort(id: u32) -> pb::AgentServerMessage {
    pb::AgentServerMessage {
        ttft_breakdown: None,
        message: Some(pb::agent_server_message::Message::ExecServerControlMessage(
            pb::ExecServerControlMessage {
                message: Some(pb::exec_server_control_message::Message::Abort(
                    pb::ExecServerAbort { id },
                )),
            },
        )),
    }
}

fn shell_sandbox_policy(call: &ToolCall) -> Option<pb::SandboxPolicy> {
    let permissions = call.arguments.get("required_permissions")?.as_array()?;
    let perms: Vec<&str> = permissions.iter().filter_map(Value::as_str).collect();
    if perms.contains(&"all") {
        Some(pb::SandboxPolicy {
            r#type: pb::sandbox_policy::Type::InsecureNone as i32,
            network_access: Some(true),
            ..Default::default()
        })
    } else if perms.contains(&"full_network") {
        Some(pb::SandboxPolicy {
            r#type: pb::sandbox_policy::Type::WorkspaceReadwrite as i32,
            network_access: Some(true),
            ..Default::default()
        })
    } else {
        None
    }
}

fn shell_command_metadata(command: &str) -> (Vec<String>, Option<pb::ShellCommandParsingResult>) {
    let command = command.trim();
    let mut parts = command.split_whitespace();
    let Some(name) = parts.next() else {
        return (Vec::new(), None);
    };
    let args = parts
        .map(
            |value| pb::shell_command_parsing_result::ExecutableCommandArg {
                r#type: "word".into(),
                value: value.into(),
            },
        )
        .collect();
    (
        vec![command.into()],
        Some(pb::ShellCommandParsingResult {
            executable_commands: vec![pb::shell_command_parsing_result::ExecutableCommand {
                name: name.into(),
                args,
                full_text: command.into(),
            }],
            ..Default::default()
        }),
    )
}

// ReadArgs and the visible ReadToolArgs must describe the same window.
// The card uses signed 32-bit values for both fields.
fn read_line_argument(call: &ToolCall, key: &str) -> Result<Option<i32>> {
    call.arguments
        .get(key)
        .filter(|v| !v.is_null())
        .map(|value| {
            value
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|&n| key != "limit" || n > 0)
                .ok_or_else(|| Error::Protocol(format!("Read {key} must be an integer in range")))
        })
        .transpose()
}

fn shell_timeout(call: &ToolCall) -> Result<i32> {
    let value = call
        .arguments
        .get("block_until_ms")
        .map(|value| {
            value
                .as_i64()
                .ok_or_else(|| Error::Protocol("Shell block_until_ms must be an integer".into()))
        })
        .transpose()?
        .unwrap_or(30_000);
    i32::try_from(value)
        .ok()
        .filter(|value| *value >= 0)
        .ok_or_else(|| Error::Protocol("Shell block_until_ms is out of range".into()))
}

fn smart_mode_approval(
    call: &ToolCall,
    request_field: &str,
    reason_field: &str,
) -> Result<Option<pb::SmartModeApproval>> {
    if !call
        .arguments
        .get(request_field)
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Ok(None);
    }
    let reason = call
        .arguments
        .get(reason_field)
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Protocol(format!("{} requires {reason_field}", call.name)))?;
    Ok(Some(pb::SmartModeApproval {
        request_id: call.call_id.clone(),
        reason: reason.to_string(),
    }))
}

fn shell_notification(call: &ToolCall) -> Result<Option<pb::ShellOutputNotificationConfig>> {
    let Some(value) = call.arguments.get("notify_on_output") else {
        return Ok(None);
    };
    let object = value
        .as_object()
        .ok_or_else(|| Error::Protocol("Shell notify_on_output must be an object".into()))?;
    let required = |field: &str| {
        object
            .get(field)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| Error::Protocol(format!("Shell notify_on_output is missing {field}")))
    };
    Ok(Some(pb::ShellOutputNotificationConfig {
        pattern: required("pattern")?,
        reason: required("reason")?,
        debounce: object.get("debounce_ms").and_then(Value::as_f64),
        notification_limit: None,
    }))
}

fn task_attachments(call: &ToolCall) -> Option<pb::SelectedContext> {
    let paths = call.arguments.get("file_attachments")?.as_array()?;
    let mut context = pb::SelectedContext::default();
    for path in paths.iter().filter_map(Value::as_str) {
        // The workspace and BYOK may run on different platforms. Split the
        // client path once, then keep any literal backslashes in the basename.
        let filename = crate::cursor::client_path::file_name(path);
        let extension = typed_path::Utf8UnixPath::new(filename)
            .extension()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if matches!(extension.as_str(), "mp4" | "mov" | "webm" | "mkv") {
            context.selected_videos.push(pb::SelectedVideo {
                path: path.into(),
                filename: filename.into(),
                materialize_to_filesystem: true,
                ..Default::default()
            });
        } else {
            context.selected_images.push(pb::SelectedImage {
                path: path.into(),
                ..Default::default()
            });
        }
    }
    Some(context)
}

fn normalize(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub(crate) fn json_object_to_prost(
    value: &Map<String, Value>,
) -> std::collections::HashMap<String, prost_types::Value> {
    value
        .iter()
        .map(|(key, value)| (key.clone(), prost_value(value)))
        .collect()
}

fn prost_value(value: &Value) -> prost_types::Value {
    use prost_types::{value::Kind, ListValue, Struct, Value as ProstValue};
    let kind = match value {
        Value::Null => Kind::NullValue(0),
        Value::Bool(v) => Kind::BoolValue(*v),
        Value::Number(v) => Kind::NumberValue(v.as_f64().unwrap_or_default()),
        Value::String(v) => Kind::StringValue(v.clone()),
        Value::Array(v) => Kind::ListValue(ListValue {
            values: v.iter().map(prost_value).collect(),
        }),
        Value::Object(v) => Kind::StructValue(Struct {
            fields: json_object_to_prost(v).into_iter().collect(),
        }),
    };
    ProstValue { kind: Some(kind) }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::request;
    use crate::cursor::protocol::proto::agent::v1 as pb;
    use crate::cursor::tools::runtime::ExecContext;
    use crate::model::ToolCall;

    #[test]
    fn bash_is_encoded_as_a_shell_exec_request() {
        // The dispatcher routes `bash`/`Bash` to the shell executor, so the
        // request codec must encode it as a Shell stream instead of erroring
        // with `tool bash is not executed through ExecServerMessage`.
        let call = ToolCall {
            index: 0,
            call_id: "call-1".into(),
            model_call_id: "model-1".into(),
            name: "Bash".into(),
            arguments_text: String::new(),
            arguments: json!({ "command": "ls -la" }),
            argument_error: None,
        };
        let message = request(1, &call, &ExecContext::default()).unwrap();
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message
        else {
            panic!("expected an ExecServerMessage");
        };
        let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
            panic!("expected ShellStreamArgs");
        };
        assert_eq!(args.command, "ls -la");
    }
}
