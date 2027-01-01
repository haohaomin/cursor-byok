//! Inspect constraints on the argument object, never on its nested values.
use std::collections::HashMap;

use serde_json::{Map, Value};

use super::{accepts_every_object, local_target, MAX_DEPTH};

pub(super) fn requires_object(schema: &Value) -> bool {
    Check::new(schema, None).inspect(schema, 0).kind == Kind::Object
}

// The function's root already requires an object. An unresolved reference
// can still accept one, so keep it among the possible alternatives.
pub(super) fn object_alternatives<'a>(
    root: &'a Value,
    branches: &'a [Value],
) -> impl Iterator<Item = &'a Value> {
    let mut check = Check::new(root, None);
    branches
        .iter()
        .filter(move |branch| matches!(check.inspect(branch, 1).kind, Kind::Object | Kind::Unknown))
}

pub(crate) fn missing_tool_arguments(
    schema: &Value,
    args: Option<&Map<String, Value>>,
) -> Option<String> {
    let empty = Map::new();
    let check = Check::new(schema, Some(args.unwrap_or(&empty))).inspect(schema, 0);
    (!check.missing.is_empty()).then(|| check.missing.join(" or "))
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Kind {
    Object,
    #[default]
    Unknown,
    NonObject,
    Never,
}

#[derive(Clone, Default)]
struct Shape {
    kind: Kind,
    // Alternatives are kept separate so repeated references do not multiply
    // the same diagnostic at every level of a shared definition.
    missing: Vec<String>,
}

impl Shape {
    fn require(&mut self, other: Self) {
        use Kind::*;
        self.kind = match (self.kind, other.kind) {
            (Never, _) | (_, Never) | (Object, NonObject) | (NonObject, Object) => Never,
            (Unknown, kind) => kind,
            (kind, _) => kind,
        };
        if self.missing.is_empty() {
            self.missing = other.missing;
        }
    }
}

struct Check<'a> {
    root: &'a Value,
    args: Option<&'a Map<String, Value>>,
    references: HashMap<&'a str, Shape>,
}

impl<'a> Check<'a> {
    fn new(root: &'a Value, args: Option<&'a Map<String, Value>>) -> Self {
        Self {
            root,
            args,
            references: HashMap::new(),
        }
    }

    fn reference(&mut self, reference: &'a str, depth: usize) -> Option<Shape> {
        if let Some(known) = self.references.get(reference) {
            return Some(known.clone());
        }
        let target = local_target(self.root, reference)?;
        // A cycle alone proves neither the type nor the presence of any key.
        self.references.insert(reference, Shape::default());
        let shape = self.inspect(target, depth + 1);
        self.references.insert(reference, shape.clone());
        Some(shape)
    }

    fn inspect(&mut self, value: &'a Value, depth: usize) -> Shape {
        use Kind::*;
        // A chain of pointers can be much deeper than the parsed JSON tree.
        if depth >= MAX_DEPTH {
            return Shape::default();
        }
        let Some(schema) = value.as_object() else {
            return Shape {
                kind: match value {
                    Value::Bool(true) => Unknown,
                    Value::Bool(false) => Never,
                    _ => NonObject,
                },
                ..Default::default()
            };
        };
        // A nested resource has its own fragment scope and reference cache.
        if schema.contains_key("$id") && !std::ptr::eq(self.root, value) {
            return Self::new(value, self.args).inspect(value, depth);
        }
        let kind = match schema.get("type") {
            None => Unknown,
            Some(kind) if kind == "object" => Object,
            Some(Value::Array(types)) if types.iter().any(|t| t == "object") => {
                if types.len() == 1 {
                    Object
                } else {
                    Unknown
                }
            }
            Some(_) => NonObject,
        };
        let mut result = Shape {
            kind,
            missing: self
                .args
                .and_then(|args| missing_keys(schema, args))
                .into_iter()
                .collect(),
        };
        // Negating an unrestricted object excludes all argument maps.
        // Without a type, the inner schema also accepts every non-object.
        if let Some(excluded) = schema.get("not").filter(|s| accepts_every_object(s)) {
            result.require(Shape {
                kind: if excluded.get("type").is_some() {
                    NonObject
                } else {
                    Never
                },
                ..Default::default()
            });
        }
        // A scalar or array alternative cannot satisfy an argument object.
        // Leave comparisons against actual object values to the MCP server.
        if schema.get("const").is_some_and(|v| !v.is_object())
            || schema
                .get("enum")
                .and_then(Value::as_array)
                .is_some_and(|values| !values.is_empty() && !values.iter().any(Value::is_object))
        {
            result.require(Shape {
                kind: NonObject,
                ..Default::default()
            });
        }
        if let Some(target) = schema
            .get("$ref")
            .and_then(Value::as_str)
            .and_then(|reference| self.reference(reference, depth))
        {
            result.require(target);
        }
        for keyword in ["allOf", "anyOf", "oneOf"] {
            let Some(value) = schema.get(keyword) else {
                continue;
            };
            let Some(branches) = value.as_array().filter(|v| !v.is_empty()) else {
                result.kind = NonObject;
                break;
            };
            if keyword == "allOf" {
                for branch in branches {
                    result.require(self.inspect(branch, depth + 1));
                }
            } else {
                result.require(self.alternatives(branches, depth));
            }
        }
        result
    }

    // Exact oneOf matching and value validation belong to the MCP server.
    fn alternatives(&mut self, branches: &'a [Value], depth: usize) -> Shape {
        use Kind::*;
        let mut kind = Never;
        let mut choices = Vec::new();
        let mut satisfied = false;
        for branch in branches {
            let shape = self.inspect(branch, depth + 1);
            if shape.kind == Never {
                continue;
            }
            if kind == Never {
                kind = shape.kind;
            } else if kind != shape.kind {
                kind = Unknown;
            }
            if shape.kind == NonObject || satisfied {
                continue;
            }
            if shape.missing.is_empty() {
                satisfied = true;
                choices.clear();
            }
            for message in shape.missing {
                if !choices.contains(&message) {
                    choices.push(message);
                }
            }
        }
        Shape {
            kind,
            missing: choices,
        }
    }
}

fn missing_keys(object: &Map<String, Value>, args: &Map<String, Value>) -> Option<String> {
    if let Some(required) = object.get("required").and_then(Value::as_array) {
        let absent = required
            .iter()
            .filter_map(Value::as_str)
            .filter(|key| !args.contains_key(*key))
            .collect::<Vec<_>>();
        if !absent.is_empty() {
            return Some(absent.join(" and "));
        }
    }
    // Protobuf encodes even integral limits as floating-point numbers.
    if let Some(min) = object.get("minProperties").and_then(Value::as_f64) {
        if min.fract() == 0.0 && min > args.len() as f64 {
            let unit = if min == 1.0 { "field" } else { "fields" };
            return Some(format!("at least {min} {unit}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn references_only_enforce_fields_on_the_current_input() {
        let mut schema = json!({
            "$defs":{"Args":{"type":"object","required":["query"]}},
            "properties":{"options":{"$ref":"#/$defs/Args"}},
            "examples":[{"$ref":"#/$defs/Args"}]
        });
        assert!(!requires_object(&schema));
        assert_eq!(missing_tool_arguments(&schema, None), None);
        schema["allOf"] = json!([{"$ref":"#/$defs/Args"}]);
        assert!(requires_object(&schema));
        assert_eq!(
            missing_tool_arguments(&schema, None).as_deref(),
            Some("query")
        );
        assert_eq!(
            missing_tool_arguments(&schema, json!({"query":null}).as_object()),
            None
        );
    }

    #[test]
    fn nested_resources_use_their_own_definition_for_the_same_pointer() {
        let schema = json!({
            "$id":"https://example.invalid/schema",
            "$defs":{"Args":{"type":"object","required":["query"]}},
            "anyOf":[
                {"$ref":"#/$defs/Args"},
                {"$id":"child", "$ref":"#/$defs/Args",
                 "$defs":{"Args":{"type":"object","minProperties":2.0}}}
            ]
        });
        assert!(requires_object(&schema));
        assert_eq!(
            missing_tool_arguments(&schema, None).as_deref(),
            Some("query or at least 2 fields")
        );
        assert_eq!(
            missing_tool_arguments(&schema, json!({"x":0,"y":0}).as_object()),
            None
        );
    }

    #[test]
    fn ambiguous_missing_and_cyclic_references_do_not_imply_a_type_or_keys() {
        for reference in [
            "#",
            "#/$defs/a",
            "#/$defs/missing",
            "#anchor",
            "https://example.invalid/#/$defs/args",
        ] {
            let schema = json!({
                "$defs":{"a":{"$ref":"#/$defs/b"},"b":{"$ref":"#/$defs/a"},
                    "args":{"type":"object","required":["query"]}},
                "anyOf":[{"$ref":reference},{"$ref":"#/$defs/args"}]
            });
            assert!(!requires_object(&schema), "{reference}");
            assert_eq!(missing_tool_arguments(&schema, None), None);
        }
        for invalid in [json!(null), json!({"oneOf":[]}), json!(42)] {
            assert!(!requires_object(
                &json!({"anyOf":[invalid,{"type":"object"}]})
            ));
        }
    }

    #[test]
    fn repeated_references_keep_one_diagnostic_and_ignore_false_alternatives() {
        let mut schema = json!({
            "$defs":{"none":false,"0":{"type":"object","required":["query"]}},
            "$ref":"#/$defs/20"
        });
        for i in 1..=20 {
            let branch = json!({"$ref":format!("#/$defs/{}",i-1)});
            schema["$defs"][i.to_string()] =
                json!({"anyOf":[branch,branch,{"$ref":"#/$defs/none"}]});
        }
        assert!(requires_object(&schema));
        assert_eq!(
            missing_tool_arguments(&schema, None).as_deref(),
            Some("query")
        );
    }

    #[test]
    fn literal_alternatives_must_allow_an_object_to_supply_missing_arguments() {
        assert!(!requires_object(&json!({"type":"object","const":0})));
        assert!(!requires_object(&json!({"enum":[{}]})));
        for (alternative, allows_empty) in [
            (json!({"const":null}), false),
            (json!({"const":[]}), false),
            (json!({"enum":[false,"none",null]}), false),
            (json!({"type":"object","enum":[1,2]}), false),
            (json!({"const":{}}), true),
            (json!({"enum":[null,{}]}), true),
            (json!({"properties":{"nested":{"const":null}}}), true),
        ] {
            let schema = json!({
                "type":"object",
                "$defs":{"alternative":alternative},
                "anyOf":[{"$ref":"#/$defs/alternative"},{"required":["query"]}]
            });
            assert_eq!(
                missing_tool_arguments(&schema, None).as_deref(),
                (!allows_empty).then_some("query"),
                "{schema}"
            );
            assert_eq!(
                missing_tool_arguments(&schema, json!({"query":0}).as_object()),
                None
            );
        }
    }

    #[test]
    fn a_negated_schema_that_accepts_every_object_cannot_supply_arguments() {
        for excluded in [
            json!(true),
            json!({}),
            json!({"type":"object"}),
            json!({"type":["object","number"]}),
            json!({"properties":{},"required":[]}),
            json!({"additionalProperties":true}),
            json!({"unevaluatedProperties":{}}),
            json!({"minProperties":0.0}),
            json!({"$defs":{"Unused":{"required":["other"]}}}),
            json!({"definitions":{"Unused":false}}),
            json!({"type":"object","description":"Any arguments","title":"Input"}),
            json!({"examples":[{"required":["x"]}],"default":{"minProperties":1}}),
            json!({"readOnly":true,"writeOnly":false,"deprecated":true,"$comment":"Unused"}),
        ] {
            let schema = json!({
                "type":"object",
                "$defs":{"Other":{"not":excluded}},
                "anyOf":[{"$ref":"#/$defs/Other"},{"required":["query"]}]
            });
            assert_eq!(
                missing_tool_arguments(&schema, None).as_deref(),
                Some("query"),
                "{schema}"
            );
            assert_eq!(
                missing_tool_arguments(&schema, json!({"query":0}).as_object()),
                None
            );
        }
        for excluded in [
            json!(false),
            json!({"type":"string"}),
            json!({"type":"object","required":["q"]}),
            json!({"type":"object","description":"Named","required":["q"]}),
            json!({"additionalProperties":true,"required":["q"]}),
            json!({"unevaluatedProperties":{"type":"object"}}),
            json!({"additionalProperties":false}),
            json!({"title":"External","$ref":"#/$defs/unknown"}),
            json!({"minProperties":1}),
            json!({"$ref":"#/$defs/unknown"}),
        ] {
            let schema = json!({"oneOf":[{"not":excluded},{"required":["query"]}]});
            assert_eq!(missing_tool_arguments(&schema, None), None, "{schema}");
        }
    }

    #[test]
    fn a_negation_only_proves_an_impossible_branch_if_it_excludes_every_value() {
        for excluded in [json!(true), json!({}), json!({"properties":{}})] {
            assert!(requires_object(
                &json!({"anyOf":[{"not":excluded},{"type":"object"}]})
            ));
        }
        assert!(!requires_object(&json!({
            "oneOf":[{"not":{"type":"object"}}, {"type":"object"}]
        })));
    }

    #[test]
    fn only_branches_that_can_accept_an_object_can_supply_its_keys() {
        for alternative in [
            json!(false),
            json!({"type":"string"}),
            json!({"type":["number","null"]}),
            json!({"allOf":[{"oneOf":[false,{"type":"array"}]}]}),
        ] {
            let schema = json!({"anyOf":[alternative, {"required":["query"]}]});
            assert_eq!(
                missing_tool_arguments(&schema, None).as_deref(),
                Some("query"),
                "{schema}"
            );
            assert_eq!(
                missing_tool_arguments(&schema, json!({"query":false}).as_object()),
                None
            );
        }
        for alternative in [
            json!(true),
            json!({}),
            json!({"type":["object","null"]}),
            json!({"anyOf":[{"type":"string"},{"type":"object"}]}),
        ] {
            let schema = json!({"oneOf":[alternative, {"required":["query"]}]});
            assert_eq!(missing_tool_arguments(&schema, None), None, "{schema}");
        }
    }

    #[test]
    fn distinguishes_counts_and_alternative_requirements_from_nested_fields() {
        let schema = json!({"allOf":[
            {"minProperties":1.0},
            {"oneOf":[{"required":["rootPath"]},{"required":["rootPaths"]}]}
        ]});
        assert_eq!(
            missing_tool_arguments(&schema, None).as_deref(),
            Some("at least 1 field")
        );
        assert_eq!(
            missing_tool_arguments(&json!({"minProperties":2}), json!({"x":0}).as_object())
                .as_deref(),
            Some("at least 2 fields")
        );
        let args = json!({"other":false});
        assert_eq!(
            missing_tool_arguments(&schema, args.as_object()).as_deref(),
            Some("rootPath or rootPaths")
        );
        let args = json!({"rootPath":"/project"});
        assert_eq!(missing_tool_arguments(&schema, args.as_object()), None);
        for schema in [
            json!({"type":"object","properties":{"options":{"required":["nested"]}}}),
            json!({"type":"object","required":null}),
            json!({"anyOf":[{"required":["query"]},{"type":"object"}]}),
            json!({"oneOf":[{"required":["query"]},{}]}),
            json!({"minProperties":0}),
        ] {
            assert_eq!(missing_tool_arguments(&schema, None), None, "{schema}");
        }
    }
}
