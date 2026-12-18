//! Builds the visible MCP catalog and the matching per-Run route update.
use std::collections::HashMap;

use serde_json::Value;

use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::runtime::{ExecContext, McpRoute},
    },
    model::{ToolCall, ToolResult},
    Error, Result,
};

use super::{prost_json, ToolCompletion};

/// Carry only this query's scope and discoveries until the Run accepts its result.
#[derive(Clone, Debug)]
pub(crate) struct Refresh {
    server: Option<String>,
    tool: Option<String>,
    pattern: Option<regex::Regex>,
    routes: HashMap<(String, String), McpRoute>,
}

impl Refresh {
    fn matches(&self, server: &str, tool: &str) -> bool {
        self.server.as_deref().is_none_or(|value| value == server)
            && self.tool.as_deref().is_none_or(|value| value == tool)
            && self
                .pattern
                .as_ref()
                .is_none_or(|pattern| pattern.is_match(server) || pattern.is_match(tool))
    }

    pub(crate) fn apply(self, context: &mut ExecContext) {
        context
            .mcp_routes
            .retain(|(server, tool), _| !self.matches(server, tool));
        context.mcp_routes.extend(self.routes);
    }
}

pub(super) fn complete(
    call: &ToolCall,
    started_at_ms: u64,
    args: pb::GetMcpToolsArgs,
    pattern: Option<regex::Regex>,
    result: &pb::McpStateExecResult,
) -> Result<ToolCompletion> {
    let server_filter = args.server.as_deref();
    let mut refresh = None;
    let (content, is_error, result) = match result
        .result
        .as_ref()
        .ok_or_else(|| Error::Protocol("McpStateExecResult is missing result".into()))?
    {
        pb::mcp_state_exec_result::Result::Success(success) => {
            let mut update = Refresh {
                server: args.server.clone(),
                tool: args.tool_name.clone(),
                pattern,
                routes: HashMap::new(),
            };
            let mut matches = Vec::new();
            for server in success.servers.iter().filter(|server| {
                server_filter.is_none_or(|value| value == server.server_identifier)
            }) {
                let status = server.status.as_deref().unwrap_or("unknown");
                let server_matches_pattern = update
                    .pattern
                    .as_ref()
                    .is_none_or(|pattern| pattern.is_match(&server.server_identifier));
                let mut matched_tool = false;
                for tool in &server.tools {
                    if !update.matches(&server.server_identifier, &tool.tool_name)
                        || server.server_identifier.trim().is_empty()
                        || tool.tool_name.trim().is_empty()
                        || tool.name.trim().is_empty()
                        || tool.provider_identifier.trim().is_empty()
                    {
                        continue;
                    }
                    let input_schema = schema(tool);
                    update.routes.insert(
                        (server.server_identifier.clone(), tool.tool_name.clone()),
                        McpRoute {
                            name: tool.name.clone(),
                            provider_identifier: tool.provider_identifier.clone(),
                            tool_name: tool.tool_name.clone(),
                            description: tool.description.clone(),
                            required_arguments: McpRoute::required_arguments(&input_schema),
                        },
                    );
                    matched_tool = true;
                    matches.push(serde_json::json!({
                        "server": server.server_identifier,
                        "serverName": server.server_name,
                        "serverStatus": status,
                        "toolName": tool.tool_name,
                        "description": tool.description,
                        "inputSchema": input_schema,
                    }));
                }
                if !matched_tool && server_matches_pattern {
                    matches.push(serde_json::json!({
                        "server": server.server_identifier,
                        "serverName": server.server_name,
                        "serverStatus": status,
                        "tools": [],
                    }));
                }
            }
            let mut content = serde_json::json!({ "tools": matches });
            if server_filter.is_some() {
                let instructions = success
                    .servers
                    .iter()
                    .filter(|server| {
                        server_filter.is_none_or(|value| value == server.server_identifier)
                    })
                    .flat_map(|server| &server.instructions)
                    .map(|value| value.instructions.as_str())
                    .filter(|value| !value.trim().is_empty())
                    .collect::<Vec<_>>();
                if !instructions.is_empty() {
                    content["serverInstructions"] = serde_json::json!(instructions);
                }
            }
            let content = serde_json::to_string_pretty(&content)?;
            let wire = pb::get_mcp_tools_agent_result::Result::Success(pb::GetMcpToolsSuccess {
                content: content.clone(),
                output_file_path: None,
            });
            refresh = Some(Box::new(update));
            (content, false, wire)
        }
        pb::mcp_state_exec_result::Result::Error(error) => failure(&error.error),
        pb::mcp_state_exec_result::Result::Rejected(rejected) => failure(&rejected.reason),
    };
    let mut completion = ToolCompletion::new(
        call,
        started_at_ms,
        ToolResult {
            call_id: call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        pb::tool_call::Tool::GetMcpToolsToolCall(pb::GetMcpToolsToolCall {
            args: Some(args),
            result: Some(pb::GetMcpToolsAgentResult {
                result: Some(result),
            }),
        }),
    );
    completion.mcp_refresh = refresh;
    Ok(completion)
}

fn failure(message: &str) -> (String, bool, pb::get_mcp_tools_agent_result::Result) {
    (
        message.into(),
        true,
        pb::get_mcp_tools_agent_result::Result::Error(pb::GetMcpToolsError {
            error: message.into(),
        }),
    )
}

fn schema(tool: &pb::McpToolDefinition) -> Value {
    match tool
        .input_schema_json
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(raw) => serde_json::from_str(raw).unwrap_or_else(|_| Value::String(raw.into())),
        None => tool
            .input_schema
            .as_ref()
            .map(prost_json)
            .unwrap_or_else(|| serde_json::json!({})),
    }
}
