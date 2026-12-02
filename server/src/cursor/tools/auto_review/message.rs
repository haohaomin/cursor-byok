//! Binds a decision to the exact queued native request and its pending result.
use serde_json::{json, Value};

use super::super::{
    runtime::{CursorToolRuntime, PendingMessage},
    tool_call_result::{self as result, ToolCompletion},
};
use crate::{cursor::protocol::proto::agent::v1 as pb, Error, Result};

pub(super) fn target(message: &pb::AgentServerMessage) -> Option<(PendingMessage, Value)> {
    use pb::{agent_server_message::Message as Server, exec_server_message::Message as Exec};
    match message.message.as_ref()? {
        Server::ExecServerMessage(exec) => {
            let value = match exec.message.as_ref()? {
                Exec::ShellArgs(args) | Exec::ShellStreamArgs(args)
                    if args.smart_mode_approval.is_none() =>
                {
                    json!({
                        "kind": "shell", "command": args.command, "working_directory": args.working_directory,
                        "timeout_ms": args.timeout, "hard_timeout_ms": args.hard_timeout,
                        "is_background": args.is_background, "description": args.description,
                        "sandbox_policy": args.requested_sandbox_policy.as_ref().map(|p| json!({"type": p.r#type, "network_access": p.network_access})),
                        "admin_command_denylist": args.admin_command_denylist,
                    })
                }
                Exec::McpArgs(args) if args.smart_mode_approval.is_none() => json!({
                    "kind": "mcp", "name": args.name, "server": args.server_identifier,
                    "provider": args.provider_identifier, "tool": args.tool_name,
                    "arguments": args.args.iter().map(|(k,v)| (k.clone(), result::prost_json(v))).collect::<serde_json::Map<_,_>>(),
                }),
                Exec::ReadMcpResourceExecArgs(args) if args.smart_mode_approval.is_none() => {
                    json!({
                        "kind": "fetch_mcp_resource", "server": args.server, "uri": args.uri,
                        "download_path": args.download_path,
                    })
                }
                _ => return None,
            };
            Some((PendingMessage::Exec(exec.id), value))
        }
        Server::InteractionQuery(query) => match query.query.as_ref()? {
            pb::interaction_query::Query::WebFetchRequestQuery(fetch)
                if fetch.smart_mode_approval.is_none() =>
            {
                Some((
                    PendingMessage::Interaction(query.id),
                    json!({"kind":"web_fetch", "url":fetch.args.as_ref()?.url}),
                ))
            }
            _ => None,
        },
        _ => None,
    }
}

pub(super) fn allow(message: &mut pb::AgentServerMessage) {
    use pb::{agent_server_message::Message as Server, exec_server_message::Message as Exec};
    match message.message.as_mut() {
        Some(Server::ExecServerMessage(exec)) => match exec.message.as_mut() {
            Some(Exec::ShellArgs(args) | Exec::ShellStreamArgs(args)) => {
                args.skip_approval = true;
                // The native FORCE_PROMPT hook only overrides classifier approval
                // when this provenance bit is present (Cursor 3.31.15, field 25).
                args.smart_mode_classifier_allowed = true;
            }
            Some(Exec::McpArgs(args)) => args.skip_approval = true,
            // Resource reads have no skip bit; their explicit approval field is
            // only used for a manual retry after a rejected autonomous attempt.
            Some(Exec::ReadMcpResourceExecArgs(_)) => {}
            _ => unreachable!("only reviewable requests are held"),
        },
        Some(Server::InteractionQuery(query)) => {
            let Some(pb::interaction_query::Query::WebFetchRequestQuery(fetch)) =
                query.query.as_mut()
            else {
                unreachable!()
            };
            fetch.skip_approval = true;
        }
        _ => unreachable!("only reviewable requests are held"),
    }
}

pub(super) async fn reject(
    runtime: &CursorToolRuntime,
    held: PendingMessage,
    message: &pb::AgentServerMessage,
    reason: &str,
) -> Result<Option<ToolCompletion>> {
    use pb::{agent_server_message::Message as Server, exec_server_message::Message as Exec};
    let shell = matches!(
        message.message.as_ref(),
        Some(Server::ExecServerMessage(pb::ExecServerMessage {
            message: Some(Exec::ShellArgs(_) | Exec::ShellStreamArgs(_)),
            ..
        }))
    );
    let (request_field, reason_field) = if shell {
        ("request_smart_mode_approval", "smart_mode_block_reason")
    } else {
        ("requestSmartModeApproval", "smartModeBlockReason")
    };
    let dynamic_mcp = matches!(message.message.as_ref(), Some(Server::ExecServerMessage(pb::ExecServerMessage {
        message: Some(Exec::McpArgs(args)), ..
    })) if args.server_identifier.is_empty());
    let retry = if dynamic_mcp {
        // Direct MCP schemas belong to the tool. Reserved approval arguments
        // would be forwarded as application data, not native approval metadata.
        "Ask the user to switch to native manual approval before retrying this same tool. Do not add approval fields to the MCP tool arguments.".into()
    } else {
        format!("Use a safer authorized action, or immediately retry the exact same action with {request_field}=true and {reason_field}={}. That retry shows the native approval card.", serde_json::to_string(reason)?)
    };
    let reason = format!("Auto-review blocked this autonomous action: {reason}\n\n{retry} Do not change the target, command or permissions to avoid this decision.");
    match (held, message.message.as_ref()) {
        (PendingMessage::Exec(id), Some(Server::ExecServerMessage(exec))) => {
            let response = match exec.message.as_ref() {
                Some(Exec::ShellArgs(args) | Exec::ShellStreamArgs(args)) => {
                    pb::exec_client_message::Message::ShellResult(pb::ShellResult {
                        result: Some(pb::shell_result::Result::Rejected(pb::ShellRejected {
                            command: args.command.clone(),
                            working_directory: args.working_directory.clone(),
                            reason,
                            is_readonly: false,
                        })),
                        ..Default::default()
                    })
                }
                Some(Exec::McpArgs(_)) => {
                    pb::exec_client_message::Message::McpResult(pb::McpResult {
                        result: Some(pb::mcp_result::Result::Rejected(pb::McpRejected {
                            reason,
                            is_readonly: false,
                        })),
                    })
                }
                Some(Exec::ReadMcpResourceExecArgs(args)) => {
                    pb::exec_client_message::Message::ReadMcpResourceExecResult(
                        pb::ReadMcpResourceExecResult {
                            result: Some(pb::read_mcp_resource_exec_result::Result::Rejected(
                                pb::ReadMcpResourceRejected {
                                    uri: args.uri.clone(),
                                    reason,
                                },
                            )),
                        },
                    )
                }
                _ => return Err(Error::Protocol("Invalid held Auto-review execution".into())),
            };
            runtime
                .take_exec(id)
                .await
                .map(|pending| result::from_exec(pending, &response))
                .transpose()
        }
        (PendingMessage::Interaction(id), Some(Server::InteractionQuery(_))) => {
            let response = pb::InteractionResponse {
                id,
                result: Some(pb::interaction_response::Result::WebFetchRequestResponse(
                    pb::WebFetchRequestResponse {
                        result: Some(pb::web_fetch_request_response::Result::Rejected(
                            pb::web_fetch_request_response::Rejected { reason },
                        )),
                    },
                )),
            };
            runtime
                .take_interaction(id)
                .await
                .map(|pending| result::from_interaction(pending, &response))
                .transpose()
        }
        _ => Err(Error::Protocol("Invalid held Auto-review target".into())),
    }
}
