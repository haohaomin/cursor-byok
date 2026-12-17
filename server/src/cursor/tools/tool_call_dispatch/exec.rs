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
            let args = match codec::mcp_meta_args(call, context) {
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
            let id = runtime.reserve_exec(call, context).await?;
            codec::request(id, call, context)?
        }
    };
    Ok(ToolStart {
        messages: vec![message],
        completion: None,
    })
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
