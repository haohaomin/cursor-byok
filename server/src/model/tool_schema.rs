//! Inspect tool argument types and normalize schemas for other protocols.
mod arguments;

pub(crate) use arguments::missing_tool_arguments;
use percent_encoding::percent_decode_str;
use serde_json::Value;

const MAX_DEPTH: usize = 128;

// Fragment pointers only. Tool declarations never trigger external I/O.
fn local_target<'a>(root: &'a Value, reference: &str) -> Option<&'a Value> {
    let path = percent_decode_str(reference.strip_prefix('#')?)
        .decode_utf8()
        .ok()?;
    root.pointer(&path)
}

fn empty_properties(value: &Value) -> bool {
    value.as_object().is_some_and(serde_json::Map::is_empty)
}

fn empty_required(value: &Value) -> bool {
    value.is_null() || value.as_array().is_some_and(Vec::is_empty)
}

fn empty_fields(schema: &Value) -> bool {
    schema.get("properties").is_none_or(empty_properties)
        && schema.get("required").is_none_or(empty_required)
}

// This rule applies to individual property values, which need not be objects.
fn unrestricted_value(schema: &Value) -> bool {
    schema.as_bool() == Some(true) || schema.as_object().is_some_and(|s| s.is_empty())
}

// These schemas accept every possible argument object. Treat any other
// keyword as a possible restriction, including a reference we cannot resolve.
fn accepts_every_object(schema: &Value) -> bool {
    schema.as_bool() == Some(true)
        || schema.as_object().is_some_and(|object| {
            empty_fields(schema)
                && object.iter().all(|(key, value)| match key.as_str() {
                    "type" => {
                        value == "object"
                            || value
                                .as_array()
                                .is_some_and(|types| types.iter().any(|kind| kind == "object"))
                    }
                    "properties" | "required" => true,
                    "additionalProperties" | "unevaluatedProperties" => unrestricted_value(value),
                    "minProperties" => value.as_f64() == Some(0.0),
                    // Definitions constrain the input only when referenced.
                    "$defs" | "definitions" => value.is_object(),
                    // Annotations and comments impose no constraints. Keep
                    // them in the schema, including object examples verbatim.
                    "title" | "description" | "default" | "examples" | "deprecated"
                    | "readOnly" | "writeOnly" | "$comment" => true,
                    _ => false,
                })
        })
}

fn only<'a>(mut branches: impl Iterator<Item = &'a Value>) -> Option<&'a Value> {
    let first = branches.next()?;
    branches.next().is_none().then_some(first)
}

#[derive(Default)]
struct ArgumentFields<'a> {
    properties: Option<&'a Value>,
    required: Option<&'a Value>,
}

// Some clients retain only top-level fields. Each list must have a unique
// source, but allOf may declare the property types and required names apart.
fn wrapped_fields(root: &Value) -> Option<ArgumentFields<'_>> {
    if !empty_fields(root) {
        return None;
    }
    let mut fields = ArgumentFields::default();
    let mut pending = vec![root];
    // Bound the entire traversal, including cycles and shared definitions.
    let mut remaining = MAX_DEPTH;
    while let Some(schema) = pending.pop() {
        remaining = remaining.checked_sub(1)?;
        if !std::ptr::eq(root, schema) && schema.get("$id").is_some() {
            return None;
        }
        if !empty_fields(schema) {
            if let Some(properties) = schema.get("properties").filter(|v| !empty_properties(v)) {
                if fields.properties.replace(properties).is_some() {
                    return None;
                }
            }
            if let Some(required) = schema.get("required") {
                if fields.required.is_none_or(empty_required) {
                    fields.required = Some(required);
                } else if !empty_required(required) {
                    return None;
                }
            }
            continue;
        }
        // Adding properties can change which keys a restrictive rule covers.
        if ["additionalProperties", "unevaluatedProperties"]
            .iter()
            .any(|key| {
                schema
                    .get(*key)
                    .is_some_and(|rule| !unrestricted_value(rule))
            })
        {
            return None;
        }
        let choice = schema.get("anyOf").xor(schema.get("oneOf"));
        match (schema.get("$ref"), schema.get("allOf"), choice) {
            (Some(reference), None, _) => pending.push(local_target(root, reference.as_str()?)?),
            (None, Some(branches), _) => {
                for branch in branches
                    .as_array()?
                    .iter()
                    .filter(|s| !accepts_every_object(s))
                {
                    if pending.len() == remaining {
                        return None;
                    }
                    pending.push(branch);
                }
            }
            (None, None, Some(branches)) => {
                pending.push(only(arguments::object_alternatives(
                    root,
                    branches.as_array()?,
                ))?);
            }
            _ => return None,
        }
    }
    Some(fields)
}

pub(crate) fn normalize_tool_parameters(mut parameters: Value) -> Value {
    let Some(schema) = parameters.as_object() else {
        return parameters;
    };
    let needs_object_type = match schema.get("type") {
        None => schema.is_empty() || arguments::requires_object(&parameters),
        Some(Value::Array(types)) => matches!(types.as_slice(), [kind] if kind == "object"),
        _ => false,
    };
    if needs_object_type {
        parameters["type"] = "object".into();
    }
    if parameters["type"] == "object" {
        if let Some(fields) = wrapped_fields(&parameters) {
            let properties = fields.properties.cloned();
            if let Some(required) = fields.required {
                parameters["required"] = required.clone();
            }
            if let Some(properties) = properties {
                parameters["properties"] = properties;
            }
        }
        // Some function validators require an explicit properties record.
        if parameters.get("properties").is_none() {
            parameters["properties"] = Value::Object(Default::default());
        }
    }
    normalize_schema_constraints(&mut parameters);
    parameters
}

fn normalize_schema_constraints(schema: &mut Value) {
    const INTEGER_KEYWORDS: [&str; 8] = [
        "maxContains",
        "maxItems",
        "maxLength",
        "maxProperties",
        "minContains",
        "minItems",
        "minLength",
        "minProperties",
    ];
    const SCHEMA_KEYWORDS: [&str; 12] = [
        "additionalItems",
        "additionalProperties",
        "contains",
        "contentSchema",
        "else",
        "if",
        "items",
        "not",
        "propertyNames",
        "then",
        "unevaluatedItems",
        "unevaluatedProperties",
    ];
    const SCHEMA_ARRAY_KEYWORDS: [&str; 4] = ["allOf", "anyOf", "oneOf", "prefixItems"];
    const SCHEMA_MAP_KEYWORDS: [&str; 6] = [
        "$defs",
        "definitions",
        "dependencies",
        "dependentSchemas",
        "patternProperties",
        "properties",
    ];

    let Some(object) = schema.as_object_mut() else {
        return;
    };
    // Some producers serialize an empty required list as null. Visit only
    // schemas, never example/default values or a property map named "required".
    if let Some(required @ Value::Null) = object.get_mut("required") {
        *required = Value::Array(Vec::new());
    }
    for keyword in INTEGER_KEYWORDS {
        let Some(value) = object.get_mut(keyword) else {
            continue;
        };
        let Some(number) = value.as_number() else {
            continue;
        };
        // Already-integer JSON numbers must not lose precision through f64.
        if !number.is_f64() {
            continue;
        }
        let Some(number) = number.as_f64() else {
            continue;
        };
        // u64::MAX rounds up to 2^64 as f64, so the upper bound is exclusive.
        // Cast the exact integral value, not its rounded decimal display string.
        if (0.0..(u64::MAX as f64)).contains(&number) && number.fract() == 0.0 {
            *value = Value::Number((number as u64).into());
        }
    }
    for keyword in SCHEMA_KEYWORDS {
        if let Some(child) = object.get_mut(keyword) {
            match child {
                Value::Array(children) => {
                    for child in children {
                        normalize_schema_constraints(child);
                    }
                }
                _ => normalize_schema_constraints(child),
            }
        }
    }
    for keyword in SCHEMA_ARRAY_KEYWORDS {
        if let Some(children) = object.get_mut(keyword).and_then(Value::as_array_mut) {
            for child in children {
                normalize_schema_constraints(child);
            }
        }
    }
    for keyword in SCHEMA_MAP_KEYWORDS {
        if let Some(children) = object.get_mut(keyword).and_then(Value::as_object_mut) {
            for child in children.values_mut() {
                normalize_schema_constraints(child);
            }
        }
    }
}
