//! Two gateway tools keep backend tool names in their own namespaces.
use futures_util::{stream, StreamExt};
use rmcp::{
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    ErrorData, RoleServer, ServerHandler,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::sync::OwnedSemaphorePermit;

use super::{Gateway, MAX_RESULT_BYTES};

pub(super) struct Handler {
    pub gateway: Gateway,
    pub _session: OwnedSemaphorePermit,
}

fn tools() -> Vec<Tool> {
    vec![
        Tool::new("list-all-tools", "List enabled MCP backend tools and their input schemas. Optionally filter by the exact serverName. Call this before call-tool.",
            json!({"type":"object","properties":{"serverName":{"type":"string"}},"additionalProperties":false}).as_object().unwrap().clone()),
        Tool::new("call-tool", "Call a tool on exactly one backend. Use serverName and toolName from list-all-tools; supply the tool arguments as toolArgs. Calls may change data and are never retried by the gateway.",
            json!({"type":"object","properties":{"serverName":{"type":"string"},"toolName":{"type":"string"},"toolArgs":{"type":"object"}},"required":["serverName","toolName"],"additionalProperties":false}).as_object().unwrap().clone()),
    ]
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListArgs {
    server_name: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CallArgs {
    server_name: String,
    tool_name: String,
    #[serde(default)]
    tool_args: Map<String, Value>,
}

fn tool_error(message: impl Into<String>) -> CallToolResponse {
    CallToolResult::error(vec![ContentBlock::text(message.into())]).into()
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new("cursor-byok-mcp-gateway", env!("CARGO_PKG_VERSION")),
        )
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        tools().into_iter().find(|tool| tool.name == name)
    }

    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        if request.is_some_and(|r| r.cursor.is_some()) {
            return Err(ErrorData::invalid_params(
                "The gateway tool list has no additional pages",
                None,
            ));
        }
        Ok(ListToolsResult::with_all_items(tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let config = self
            .gateway
            .store
            .mcp_config()
            .await
            .map_err(|_| ErrorData::internal_error("Could not load MCP settings", None))?;
        if !config.enabled {
            return Ok(tool_error("MCP gateway is disabled"));
        }
        let args = Value::Object(request.arguments.unwrap_or_default());
        match request.name.as_ref() {
            "list-all-tools" => {
                let args: ListArgs = match serde_json::from_value(args) {
                    Ok(v) => v,
                    Err(_) => return Ok(tool_error("Expected optional serverName string")),
                };
                let backends: Vec<_> = config
                    .backends
                    .into_iter()
                    .filter(|b| {
                        b.enabled && args.server_name.as_ref().is_none_or(|name| name == &b.name)
                    })
                    .collect();
                if args.server_name.is_some() && backends.is_empty() {
                    return Ok(tool_error("Unknown or disabled MCP backend"));
                }
                let mut pending = stream::iter(
                    backends
                        .into_iter()
                        .map(|b| self.gateway.catalog(b, context.ct.clone())),
                )
                .buffered(4);
                let mut output = String::from("[");
                while let Some(result) = pending.next().await {
                    let item = serde_json::to_string(&result).map_err(|_| {
                        ErrorData::internal_error("Could not serialize MCP catalog", None)
                    })?;
                    if output.len() + item.len() + 2 > MAX_RESULT_BYTES {
                        return Ok(tool_error(
                            "Combined catalog exceeds 4 MiB; list one serverName at a time",
                        ));
                    }
                    if output.len() > 1 {
                        output.push(',');
                    }
                    output.push_str(&item);
                }
                output.push(']');
                Ok(CallToolResult::success(vec![ContentBlock::text(output)]).into())
            }
            "call-tool" => {
                let args: CallArgs = match serde_json::from_value(args) {
                    Ok(v) => v,
                    Err(_) => {
                        return Ok(tool_error(
                            "Expected serverName, toolName and optional toolArgs object",
                        ))
                    }
                };
                if args.tool_name.is_empty() || args.tool_name.len() > 256 {
                    return Ok(tool_error("Invalid backend tool name"));
                }
                let Some(backend) = config
                    .backends
                    .into_iter()
                    .find(|b| b.enabled && b.name == args.server_name)
                else {
                    return Ok(tool_error("Unknown or disabled MCP backend"));
                };
                let params =
                    CallToolRequestParams::new(args.tool_name).with_arguments(args.tool_args);
                match self.gateway.call_backend(backend, params, context.ct).await {
                    Ok(result) => Ok(result.into()),
                    Err(error) => Ok(tool_error(error.to_string())),
                }
            }
            _ => Err(ErrorData::invalid_params("Unknown gateway tool", None)),
        }
    }
}
