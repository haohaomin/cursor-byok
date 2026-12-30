//! Normalize function schemas when compiling a tool for another protocol.
use serde_json::{Map, Value};

fn requires_object(schema: &Map<String, Value>) -> bool {
    let object = |branch: &Value| branch.get("type").is_some_and(|kind| kind == "object");
    // A choice must require an object in every branch. In a conjunction one
    // explicit object suffices alongside constraints that omit the type.
    let union = ["anyOf", "oneOf"].into_iter().any(|key| {
        schema
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|branches| !branches.is_empty() && branches.iter().all(object))
    });
    union
        || schema
            .get("allOf")
            .and_then(Value::as_array)
            .is_some_and(|branches| {
                branches.iter().any(object)
                    && branches.iter().all(|branch| {
                        branch.is_object() && (branch.get("type").is_none() || object(branch))
                    })
            })
}

pub(crate) fn normalize_tool_parameters(mut parameters: Value) -> Value {
    let Some(schema) = parameters.as_object_mut() else {
        return parameters;
    };
    if !schema.contains_key("type") && (schema.is_empty() || requires_object(schema)) {
        schema.insert("type".into(), Value::String("object".into()));
    }
    if schema.get("type").and_then(Value::as_str) == Some("object") {
        // Some function validators require an explicit properties record.
        // An empty one adds no constraints to the object.
        schema
            .entry("properties")
            .or_insert_with(|| Value::Object(Default::default()));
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
