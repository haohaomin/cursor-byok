//! Check declared MCP argument names before approval or execution.
use serde_json::{Map, Value};

use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall};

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
    missing_keys(&schema, Some(arguments))
        .map(|keys| format!("{} arguments require {keys}", call.name))
}

// Check only presence at this object level. Values, additional constraints
// and whether exactly one branch matches are for the MCP server to validate.
pub(super) fn missing_keys(schema: &Value, args: Option<&Map<String, Value>>) -> Option<String> {
    let object = schema.as_object()?;
    if let Some(required) = object.get("required").and_then(Value::as_array) {
        let absent = required
            .iter()
            .filter_map(Value::as_str)
            .filter(|key| !args.is_some_and(|map| map.contains_key(*key)))
            .collect::<Vec<_>>();
        if !absent.is_empty() {
            return Some(absent.join(" and "));
        }
    }
    // Protobuf encodes even integral limits as floating-point numbers.
    if let Some(min) = object.get("minProperties").and_then(Value::as_f64) {
        if min.fract() == 0.0 && min > args.map_or(0, Map::len) as f64 {
            let unit = if min == 1.0 { "field" } else { "fields" };
            return Some(format!("at least {min} {unit}"));
        }
    }
    if let Some(all) = object.get("allOf").and_then(Value::as_array) {
        if let Some(missing) = all.iter().find_map(|branch| missing_keys(branch, args)) {
            return Some(missing);
        }
    }
    // Reject only when every possible choice is missing at least one key.
    for keyword in ["oneOf", "anyOf"] {
        if let Some(branches) = object.get(keyword).and_then(Value::as_array) {
            let missing = branches
                .iter()
                .map(|branch| missing_keys(branch, args))
                .collect::<Option<Vec<_>>>();
            if let Some(choices) = missing.filter(|choices| !choices.is_empty()) {
                return Some(choices.join(" or "));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn distinguishes_counts_and_alternative_requirements_from_nested_fields() {
        let schema = json!({"allOf":[
            {"minProperties":1.0},
            {"oneOf":[{"required":["rootPath"]},{"required":["rootPaths"]}]}
        ]});
        assert_eq!(
            missing_keys(&schema, None).as_deref(),
            Some("at least 1 field")
        );
        assert_eq!(
            missing_keys(&json!({"minProperties":2}), json!({"x":0}).as_object()).as_deref(),
            Some("at least 2 fields")
        );
        let args = json!({"other":false});
        assert_eq!(
            missing_keys(&schema, args.as_object()).as_deref(),
            Some("rootPath or rootPaths")
        );
        let args = json!({"rootPath":"/project"});
        assert_eq!(missing_keys(&schema, args.as_object()), None);
        for schema in [
            json!({"type":"object","properties":{"options":{"required":["nested"]}}}),
            json!({"type":"object","required":null}),
            json!({"anyOf":[{"required":["query"]},{"type":"object"}]}),
            json!({"oneOf":[{"required":["query"]},{}]}),
            json!({"minProperties":0}),
        ] {
            assert_eq!(missing_keys(&schema, None), None, "{schema}");
        }
    }
}
