//! Check declared MCP argument names before approval or execution.
use serde_json::Value;

use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{missing_tool_arguments, ToolCall},
};

pub(super) fn input_schema(tool: &pb::McpToolDefinition) -> Value {
    match tool
        .input_schema_json
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(raw) => serde_json::from_str(raw).unwrap_or_else(|_| raw.into()),
        // A missing definition is different from an explicitly empty schema.
        None => tool
            .input_schema
            .as_ref()
            .map(super::tool_call_result::prost_json)
            .unwrap_or(Value::Null),
    }
}

pub(super) fn dynamic_argument_error(
    call: &ToolCall,
    definition: &pb::McpToolDefinition,
) -> Option<String> {
    if let Some(error) = &call.argument_error {
        return Some(error.clone());
    }
    let Some(arguments) = call.arguments.as_object() else {
        return Some(format!("{} arguments must be a JSON object", call.name));
    };
    let schema = input_schema(definition);
    if !schema.is_object() && arguments.is_empty() {
        return Some(format!("No input schema for {}", call.name));
    }
    missing_tool_arguments(&schema, Some(arguments))
        .map(|keys| format!("{} arguments require {keys}", call.name))
}
