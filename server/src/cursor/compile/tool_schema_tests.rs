//! Checks MCP object schemas at the compiler and OpenAI HTTP boundaries.
use super::*;
use crate::{
    config::{ProviderConfig, ProviderKind},
    cursor::prompting::{Mode, PromptAssets, PromptCompiler},
    model::{ModelInvocation, ModelRequest, ModelSpec},
    provider::{ModelEvent, OpenAiChatProvider, OpenAiResponsesProvider, Provider},
};
use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use futures_util::StreamExt;
use serde_json::json;
use std::{path::Path, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn responses_accepts_mcp_object_without_properties() {
    assert_responses_accepts(json!({"type":"object"})).await;
}

#[tokio::test]
async fn responses_accepts_empty_mcp_schema() {
    assert_responses_accepts(json!({})).await;
}

#[tokio::test]
async fn chat_accepts_mcp_null_required() {
    assert_openai_accepts(
        json!({"type":"object","properties":{},"required":null}),
        json!({"type":"object","properties":{},"required":[]}),
        true,
    )
    .await;
}

#[tokio::test]
async fn responses_accepts_mcp_null_required() {
    assert_openai_accepts(
        json!({"type":"object","properties":{},"required":null}),
        json!({"type":"object","properties":{},"required":[]}),
        false,
    )
    .await;
}

#[tokio::test]
async fn chat_normalizes_nested_mcp_required() {
    assert_nested_required(true).await;
}

#[tokio::test]
async fn responses_normalizes_nested_mcp_required() {
    assert_nested_required(false).await;
}

async fn assert_nested_required(chat: bool) {
    let schema = json!({
        "type": "object",
        "properties": {
            "filters": {"type":"array", "items":{"type":"object", "required":null}},
            "required": {"type":"string", "default":null}
        },
        "oneOf": [
            {"type":"object", "required":null},
            {"type":"object", "required":["filters"]}
        ],
        "definitions": {"nested": {"type":"object", "required":null}},
        "examples": [{"required":null}],
        "default": {"required":null},
        "const": {"required":null}
    });
    let mut expected = schema.clone();
    expected["properties"]["filters"]["items"]["required"] = json!([]);
    expected["oneOf"][0]["required"] = json!([]);
    expected["definitions"]["nested"]["required"] = json!([]);
    assert_openai_accepts(schema, expected, chat).await;
}

async fn assert_responses_accepts(schema: Value) {
    assert_openai_accepts(schema, json!({"type":"object","properties":{}}), false).await;
}

async fn assert_openai_accepts(schema: Value, expected: Value, chat: bool) {
    let wire = pb::McpToolDefinition {
        name: "mcp__local__status".into(),
        description: "Get local status".into(),
        input_schema_json: Some(schema.to_string()),
        ..Default::default()
    };
    let context = pb::RequestContext {
        tools: vec![wire.clone()],
        ..Default::default()
    };
    let compiled = dynamic_mcp(&pb::AgentRunRequest::default(), &context).unwrap();
    let (original, definition) = compiled.values().next().unwrap();
    assert_eq!(
        original, &wire,
        "client dispatch schema must remain untouched"
    );
    let assets =
        PromptAssets::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor")).unwrap();
    let compiler = PromptCompiler::new(assets);
    let model = ModelSpec::new("test-model");
    let prompt = compiler
        .prompt_spec(Mode::Ask, &model, std::slice::from_ref(definition), false)
        .unwrap();
    let captured = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let requests = captured.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let endpoint = if chat {
        "/v1/chat/completions"
    } else {
        "/v1/responses"
    };
    let app = Router::new().route(endpoint, post(move |Json(body): Json<Value>| {
        let requests = requests.clone();
        async move {
            requests.lock().unwrap().push(body.clone());
            // LM Studio's public llmToolParametersSchema requires an object
            // type and properties record; required is optional. This is a
            // focused contract double, not an actual LM Studio instance.
            // The required-array check reproduces the validation in #199;
            // it does not emulate the author's Grok gateway.
            for (index, tool) in body["tools"].as_array().unwrap().iter().enumerate() {
                let parameters = if chat { &tool["function"]["parameters"] } else { &tool["parameters"] };
                for path in ["/required", "/properties/filters/items/required", "/oneOf/0/required", "/definitions/nested/required"] {
                    if parameters.pointer(path).is_some_and(|required| !required.is_array()) {
                        return (StatusCode::BAD_REQUEST, Json(json!({"error": {
                            "message": format!("Schema validation failed: [standard_violation] {path}: null is not of type array")
                        }}))).into_response();
                    }
                }
                if parameters["type"] != "object"
                    || !parameters["properties"].is_object()
                {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error":{
                        "message":"Invalid input", "type":"invalid_request_error",
                        "param":format!("tools.{index}"), "code":"custom"
                    }}))).into_response();
                }
            }
            let sse = if chat {
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
            } else {
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n"
            };
            ([("content-type", "text/event-stream")], sse).into_response()
        }
    }));
    let shutdown = CancellationToken::new();
    let stopped = shutdown.clone();
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(stopped.cancelled_owned())
            .await
            .unwrap();
    });
    let config = ProviderConfig {
        kind: if chat {
            ProviderKind::OpenAiChat
        } else {
            ProviderKind::OpenAiResponses
        },
        request_url: format!("http://{address}{endpoint}"),
        api_key: "test-only".into(),
        custom_headers: Default::default(),
        max_output_tokens: None,
        request_timeout: Duration::from_secs(5),
        allowed_body_fields: None,
    };
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let provider: Box<dyn Provider> = if chat {
        Box::new(OpenAiChatProvider::new(client, config))
    } else {
        Box::new(OpenAiResponsesProvider::new(client, config))
    };
    let invocation = ModelInvocation {
        require_explicit_completion: false,
        call_state: Default::default(),
        call_id: "schema-call".into(),
        run_id: "schema-run".into(),
        conversation_id: "schema-conversation".into(),
        prompt_cache_enabled: true,
        provider_call_index: 0,
        request: ModelRequest {
            prompt,
            model,
            history: vec![],
        },
    };
    let results = tokio::time::timeout(
        Duration::from_secs(5),
        provider
            .stream(invocation.clone(), CancellationToken::new())
            .collect::<Vec<_>>(),
    )
    .await
    .unwrap();
    let retry = tokio::time::timeout(
        Duration::from_secs(5),
        provider
            .stream(invocation, CancellationToken::new())
            .collect::<Vec<_>>(),
    )
    .await
    .unwrap();
    shutdown.cancel();
    server.await.unwrap();
    for events in [&results, &retry] {
        assert!(events.iter().all(Result::is_ok), "{events:?}");
        assert!(events
            .iter()
            .any(|event| matches!(event, Ok(ModelEvent::Done(_)))));
    }
    let requests = captured.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0], requests[1],
        "retry must preserve tool definitions"
    );
    let tool = requests[0]["tools"].as_array().unwrap().last().unwrap();
    let parameters = if chat {
        &tool["function"]["parameters"]
    } else {
        &tool["parameters"]
    };
    assert_eq!(parameters, &expected);
}

#[test]
fn mcp_object_union_preserves_branches_and_constraints() {
    let original = json!({"oneOf":[
        {"type":"object","properties":{"a":{"type":"string"}},"required":["a"],"additionalProperties":false},
        {"type":"object","properties":{"b":{"type":"integer"}},"required":["b"],"additionalProperties":false}
    ]});
    let normalized = normalize_mcp_parameters("union", original.clone()).unwrap();
    assert_eq!(normalized["type"], "object");
    assert_eq!(normalized["properties"], json!({}));
    assert_eq!(normalized["oneOf"], original["oneOf"]);
    assert_eq!(
        normalize_mcp_parameters("union", normalized.clone()).unwrap(),
        normalized
    );
}

#[tokio::test]
async fn mcp_all_of_preserves_object_constraints_in_chat_and_responses() {
    for constraint in [
        json!({"type":"object","required":null}),
        json!({"required":null}),
    ] {
        let schema = json!({
            "allOf":[constraint, {
                "type":"object", "properties":{"query":{"type":"string","minLength":1.0}},
                "required":["query"]
            }],
            "examples":[{"required":null}]
        });
        let mut expected = schema.clone();
        expected["type"] = json!("object");
        expected["allOf"][0]["required"] = json!([]);
        expected["allOf"][1]["properties"]["query"]["minLength"] = json!(1);
        expected["properties"] = expected["allOf"][1]["properties"].clone();
        expected["required"] = json!(["query"]);
        for chat in [true, false] {
            assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
        }
    }
}

#[tokio::test]
async fn all_of_can_declare_property_types_and_required_names_separately() {
    let fields = json!({
        "type":"object","properties":{"query":{"type":"string"},"limit":{"type":"integer"}}
    });
    let names = json!({"required":["query"]});
    for schema in [
        json!({"allOf":[fields,names]}),
        json!({"type":"object","properties":{},"allOf":[names,fields]}),
        json!({
            "$defs":{"Fields":fields,"Names":names},
            "allOf":[{"$ref":"#/$defs/Fields"},true,{"$ref":"#/$defs/Names"}]
        }),
        json!({"oneOf":[{"allOf":[{"allOf":[names,{}]},fields]}]}),
    ] {
        let mut expected = schema.clone();
        expected["type"] = json!("object");
        expected["properties"] = fields["properties"].clone();
        expected["required"] = names["required"].clone();
        for chat in [true, false] {
            assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
        }
        assert_eq!(
            normalize_mcp_parameters("search", expected.clone()).unwrap(),
            expected
        );
    }
}

#[test]
fn split_fields_are_not_combined_across_choices_or_restricted_wrappers() {
    let fields = json!({"properties":{"query":{"type":"string"}}});
    let names = json!({"required":["query"]});
    for mut schema in [
        json!({"anyOf":[fields,names]}),
        json!({"oneOf":[fields,names]}),
        json!({"allOf":[fields,names,{"additionalProperties":false}]}),
        json!({"allOf":[fields,names,{"$ref":"#/$defs/unknown"}]}),
        json!({"allOf":[fields,{"$id":"other","required":["query"]}]}),
        json!({"allOf":[fields,names],"unevaluatedProperties":false}),
    ] {
        schema["type"] = json!("object");
        schema["properties"] = json!({});
        assert_eq!(
            normalize_mcp_parameters("search", schema.clone()).unwrap(),
            schema
        );
    }
}

#[test]
fn an_all_of_wrapper_can_only_skip_empty_object_constraints() {
    let query =
        json!({"type":"object","properties":{"query":{"type":"string"}},"required":["query"]});
    for placeholder in [
        json!(true),
        json!({}),
        json!({"type":"object"}),
        json!({"type":["object"]}),
        json!({"properties":{},"required":[]}),
    ] {
        let schema = json!({"allOf":[placeholder,query,true]});
        let normalized = normalize_mcp_parameters("search", schema.clone()).unwrap();
        assert_eq!(normalized["allOf"], schema["allOf"]);
        assert_eq!(normalized["properties"], query["properties"]);
        assert_eq!(normalized["required"], query["required"]);
    }
    for constraint in [
        json!({"required":["path"]}),
        json!({"properties":{"path":{"type":"string"}}}),
        json!({"additionalProperties":false}),
        json!({"$ref":"#/$defs/unknown"}),
    ] {
        let schema = json!({"allOf":[query,constraint],"type":"object","properties":{}});
        assert_eq!(
            normalize_mcp_parameters("search", schema.clone()).unwrap(),
            schema
        );
    }
}

#[test]
fn mcp_all_of_needs_an_explicit_object_and_no_conflicting_type() {
    for schema in [
        json!({"allOf":[]}),
        json!({"allOf":[{"properties":{}},{"required":["query"]}]}),
        json!({"allOf":[{"type":"object"},{"type":"string"}]}),
        json!({"allOf":[{"type":"object"}, false]}),
        json!({"type":"string","allOf":[{"type":"object"}]}),
    ] {
        assert!(
            normalize_mcp_parameters("invalid", schema.clone()).is_err(),
            "{schema}"
        );
    }
}

#[test]
fn mcp_nested_choices_do_not_infer_an_object_from_an_ambiguous_branch() {
    for invalid in [
        json!({"oneOf":[{"type":"object"},{"anyOf":[{"type":"string"},{"type":"object"}]}]}),
        json!({"allOf":[{"type":"object"},{"oneOf":[{"type":"array"},{"type":"number"}]}]}),
        json!({"allOf":[{"type":"object"},{"allOf":[{"type":"string"}]}]}),
        json!({"anyOf":[{"type":"object"},{"type":["string","object"]}]}),
        json!({"allOf":[{"required":["q"]},{"oneOf":[]}]}),
        json!({"type":["object","null"]}),
        json!({"type":[]}),
        json!({"anyOf":[true,{"type":"object"}]}),
        json!({"oneOf":[false,false]}),
    ] {
        assert!(
            normalize_mcp_parameters("mixed", invalid.clone()).is_err(),
            "{invalid}"
        );
    }
}

#[tokio::test]
async fn object_only_type_arrays_and_unreachable_alternatives_keep_their_constraints() {
    for schema in [
        json!({"type":["object"],"required":null,"examples":[{"type":["object"]}]}),
        json!({"anyOf":[false,{"type":"object","required":["q"]}]}),
        json!({"oneOf":[{"allOf":[{"type":"object"},{"required":["q"]}]},false]}),
    ] {
        let mut expected = schema.clone();
        expected["type"] = json!("object");
        expected["properties"] = json!({});
        if schema.get("required").is_some() {
            expected["required"] = json!([]);
        } else {
            expected["required"] = json!(["q"]);
        }
        for chat in [true, false] {
            assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
        }
    }
}

#[tokio::test]
async fn only_the_alternative_that_accepts_tool_arguments_exposes_fields() {
    let query = json!({
        "type":"object",
        "properties":{"query":{"type":"string","default":null}},
        "required":["query"]
    });
    for schema in [
        json!({"oneOf":[false,query,false]}),
        json!({"type":"object","anyOf":[query,{"type":["string","null"]}]}),
        json!({"type":"object","oneOf":[{"const":[]},query,{"enum":[0,false]}]}),
        json!({"type":"object","anyOf":[{"not":{"type":"object"}},query]}),
        json!({"type":"object","anyOf":[{"not":{"type":"object","title":"Input"}},query]}),
        json!({"allOf":[{"type":"object","description":"Tool input","default":{}},query]}),
        json!({"type":"object","allOf":[{"anyOf":[{"type":"integer"},query]}]}),
        json!({"type":"object","oneOf":[{"$ref":"#/$defs/A"},{"$ref":"#/$defs/B"}],
            "$defs":{"A":{"allOf":[{"type":"string"}]},"B":query}}),
        json!({"anyOf":[{"not":{"additionalProperties":true}},query]}),
        json!({"oneOf":[{"not":{"minProperties":0}},query]}),
        json!({"allOf":[{"$defs":{"Unused":{"required":["other"]}}},query]}),
    ] {
        let mut expected = schema.clone();
        expected["type"] = json!("object");
        expected["properties"] = query["properties"].clone();
        expected["required"] = query["required"].clone();
        for chat in [true, false] {
            assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
        }
        assert_eq!(
            normalize_mcp_parameters("search", expected.clone()).unwrap(),
            expected
        );
    }
}

#[test]
fn unrestricted_object_rules_do_not_hide_the_only_argument_definition() {
    let query = json!({
        "type":"object","properties":{"query":{"type":"string"}},"required":["query"]
    });
    for keyword in ["additionalProperties", "unevaluatedProperties"] {
        for open in [json!(true), json!({})] {
            for schema in [
                json!({"$ref":"#/$defs/Input","$defs":{"Input":query},(keyword):open}),
                json!({"allOf":[{(keyword):open},query]}),
                json!({"type":"object","anyOf":[{"not":{(keyword):open}},query]}),
            ] {
                let mut expected = schema.clone();
                expected["type"] = json!("object");
                expected["properties"] = query["properties"].clone();
                expected["required"] = query["required"].clone();
                assert_eq!(
                    normalize_mcp_parameters("search", schema).unwrap(),
                    expected
                );
                assert_eq!(
                    normalize_mcp_parameters("search", expected.clone()).unwrap(),
                    expected
                );
            }
        }
        for restricted in [json!(false), json!({"type":"object"})] {
            let schema = json!({
                "type":"object","properties":{},"allOf":[query],(keyword):restricted
            });
            assert_eq!(
                normalize_mcp_parameters("search", schema.clone()).unwrap(),
                schema
            );
        }
    }
}

#[test]
fn an_unknown_or_optional_object_alternative_keeps_fields_in_its_branch() {
    let query = json!({"properties":{"query":{"type":"string"}},"required":["query"]});
    for other in [
        json!(true),
        json!({"type":["object","integer"]}),
        json!({"not":{"type":"object","required":["x"]}}),
        json!({"const":{}}),
        json!({"enum":[null,{}]}),
        json!({"properties":{"nested":{"const":null}}}),
        json!({"$ref":"#/$defs/missing"}),
        json!({"$ref":"#"}),
    ] {
        for keyword in ["oneOf", "anyOf"] {
            let schema = json!({"type":"object","properties":{},(keyword):[other,query,false]});
            assert_eq!(
                normalize_mcp_parameters("search", schema.clone()).unwrap(),
                schema
            );
        }
    }
}

#[tokio::test]
async fn a_single_local_definition_exposes_its_fields_without_removing_the_reference() {
    let definition = json!({
        "type":"object",
        "properties":{"query":{"type":"string","minLength":1.0},"required":{"default":null}},
        "required":["query"]
    });
    for mut schema in [
        json!({"$ref":"#/$defs/A","$defs":{"A":{"$ref":"#/$defs/Args"},"Args":definition}}),
        json!({"type":"object","allOf":[{"$ref":"#/definitions/Args"}],"definitions":{"Args":definition}}),
        json!({"oneOf":[{"$ref":"#/$defs/Args"}],"$defs":{"Args":definition},"properties":{}}),
        json!({"anyOf":[{"$ref":"#/$defs/Args"}],"$defs":{"Args":definition},"required":[]}),
    ] {
        let original = schema.clone();
        schema["type"] = json!("object");
        schema["properties"] = definition["properties"].clone();
        schema["properties"]["query"]["minLength"] = json!(1);
        schema["required"] = json!(["query"]);
        let defs = if schema.get("$defs").is_some() {
            "$defs"
        } else {
            "definitions"
        };
        schema[defs]["Args"]["properties"]["query"]["minLength"] = json!(1);
        for chat in [true, false] {
            assert_openai_accepts(original.clone(), schema.clone(), chat).await;
        }
        assert_eq!(
            normalize_mcp_parameters("alias", schema.clone()).unwrap(),
            schema
        );
    }
}

#[test]
fn empty_schema_placeholders_do_not_hide_local_argument_fields() {
    let definition = json!({
        "type":"object","properties":{"query":{"type":"string"}},"required":["query"]
    });
    for extra in [
        json!({"properties":{}}),
        json!({"required":[]}),
        json!({"required":null}),
        json!({"properties":{},"required":[]}),
    ] {
        let mut schema = json!({
            "$ref":"#/$defs/Args",
            "$defs":{"Args":{"$ref":"#/$defs/Query","properties":{}},"Query":definition}
        });
        schema
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let normalized = normalize_mcp_parameters("query", schema.clone()).unwrap();
        assert_eq!(normalized["properties"], definition["properties"]);
        assert_eq!(normalized["required"], definition["required"]);
        assert_eq!(normalized["$defs"], schema["$defs"]);
        assert_eq!(
            normalize_mcp_parameters("query", normalized.clone()).unwrap(),
            normalized
        );
    }
}

#[tokio::test]
async fn a_single_inline_branch_exposes_its_arguments_in_both_protocols() {
    let definition = json!({
        "type":"object","properties":{"query":{"type":"string","default":null}},"required":["query"]
    });
    for keyword in ["allOf", "oneOf", "anyOf"] {
        let schema = json!({(keyword):[definition]});
        let mut expected = definition.clone();
        expected[keyword] = schema[keyword].clone();
        for chat in [true, false] {
            assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
        }
    }
}

#[test]
fn choices_do_not_override_other_argument_definitions() {
    let query =
        json!({"type":"object","properties":{"query":{"type":"string"}},"required":["query"]});
    let path = json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]});
    for keyword in ["oneOf", "anyOf"] {
        for schema in [
            json!({(keyword):[query,path]}),
            json!({(keyword):[query],"additionalProperties":false}),
            json!({(keyword):[{"$id":"child","allOf":[query]}]}),
            json!({"oneOf":[query],"anyOf":[path]}),
        ] {
            let normalized = normalize_mcp_parameters("choice", schema).unwrap();
            assert_eq!(normalized["properties"], json!({}));
            assert!(normalized.get("required").is_none());
        }
        let schema = json!({"$ref":"#/$defs/Args","$defs":{"Args":query},(keyword):[path]});
        let normalized = normalize_mcp_parameters("alias", schema).unwrap();
        assert_eq!(normalized["properties"], query["properties"]);
        assert_eq!(normalized["required"], query["required"]);
    }
}

#[test]
fn a_local_definition_can_require_names_without_declaring_property_types() {
    let schema = json!({
        "$ref":"#/$defs/Search",
        "$defs":{"Search":{"type":"object","required":["query"]}}
    });
    let normalized = normalize_mcp_parameters("search", schema.clone()).unwrap();
    assert_eq!(normalized["properties"], json!({}));
    assert_eq!(normalized["required"], json!(["query"]));
    assert_eq!(normalized["$defs"], schema["$defs"]);
}

#[test]
fn referencing_an_object_does_not_override_sibling_constraints_or_move_nested_resources() {
    let schema = json!({
        "type":"object",
        "$ref":"#/$defs/Args",
        "$defs":{"Args":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}
    });
    for extra in [
        json!({"properties":{"path":{"type":"string"}}}),
        json!({"required":["path"]}),
        json!({"additionalProperties":false}),
        json!({"unevaluatedProperties":false}),
    ] {
        let mut input = schema.clone();
        input
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let mut expected = input.clone();
        expected
            .as_object_mut()
            .unwrap()
            .entry("properties")
            .or_insert(json!({}));
        assert_eq!(normalize_mcp_parameters("alias", input).unwrap(), expected);
    }
    let mut nested = schema;
    nested["$defs"]["Args"]["$id"] = json!("child");
    let normalized = normalize_mcp_parameters("nested", nested).unwrap();
    assert_eq!(normalized["properties"], json!({}));
    assert!(normalized.get("required").is_none());
}

#[tokio::test]
async fn local_argument_references_keep_their_targets_in_both_openai_protocols() {
    let schema = json!({
        "$defs": {
            "Args": {"allOf":[{"$ref":"#/$defs/key~1~0%20name"}]},
            "key/~ name": {"type":"object","properties":{"query":{"type":"string"}},"required":null}
        },
        "oneOf":[{"$ref":"#/$defs/Args"},{"type":"object","required":["line"]}],
        "examples":[{"required":null}]
    });
    let mut expected = schema.clone();
    expected["type"] = json!("object");
    expected["properties"] = json!({});
    expected["$defs"]["key/~ name"]["required"] = json!([]);
    for chat in [true, false] {
        assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
    }
}

#[tokio::test]
async fn nested_object_choices_survive_mcp_and_both_openai_protocols() {
    let schema = json!({
        "oneOf":[
            {"allOf":[{"type":"object"},{"required":["q"]}]},
            {"anyOf":[{"type":"object","required":null},
                      {"type":"object","minProperties":1.0}]}
        ],
        "examples":[{"required":null,"minProperties":1.0}]
    });
    let mut expected = schema.clone();
    expected["type"] = json!("object");
    expected["properties"] = json!({});
    expected["oneOf"][1]["anyOf"][0]["required"] = json!([]);
    expected["oneOf"][1]["anyOf"][1]["minProperties"] = json!(1);
    for chat in [true, false] {
        assert_openai_accepts(schema.clone(), expected.clone(), chat).await;
    }
}

#[test]
fn mcp_explicit_object_constraints_are_not_rewritten() {
    let schema = json!({"type":"object", "properties":{"id":{"type":"string"}},
        "required":["id"], "additionalProperties":false, "$defs":{"value":{"type":"number"}}});
    assert_eq!(
        normalize_mcp_parameters("valid", schema.clone()).unwrap(),
        schema
    );
    for invalid in [
        json!(false),
        json!({"type":"string"}),
        json!({"type":"object","properties":[]}),
        json!({"anyOf":[{"type":"object"},{"type":"string"}]}),
    ] {
        assert!(
            normalize_mcp_parameters("invalid", invalid.clone()).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn mcp_null_required_preserves_property_values_and_is_idempotent() {
    let original = json!({"type":"object","required":null,
        "properties":{"required":{"type":["string","null"],"default":null}},
        "default":{"required":null},"examples":[{"required":null}],
        "additionalProperties":false});
    let mut expected = original.clone();
    expected["required"] = json!([]);
    let normalized = normalize_mcp_parameters("nullable", original).unwrap();
    assert_eq!(normalized, expected);
    assert_eq!(
        normalize_mcp_parameters("nullable", normalized).unwrap(),
        expected
    );
}

#[test]
fn mcp_protobuf_schema_normalizes_null_required() {
    use prost_types::{value::Kind, Struct};
    let wire = pb::McpToolDefinition {
        name: "protobuf_tool".into(),
        input_schema: Some(prost_types::Value {
            kind: Some(Kind::StructValue(Struct {
                fields: [
                    (
                        "type".into(),
                        prost_types::Value {
                            kind: Some(Kind::StringValue("object".into())),
                        },
                    ),
                    (
                        "required".into(),
                        prost_types::Value {
                            kind: Some(Kind::NullValue(0)),
                        },
                    ),
                ]
                .into_iter()
                .collect(),
            })),
        }),
        ..Default::default()
    };
    let context = pb::RequestContext {
        tools: vec![wire.clone()],
        ..Default::default()
    };
    let compiled = dynamic_mcp(&pb::AgentRunRequest::default(), &context).unwrap();
    let (original, tool) = compiled.values().next().unwrap();
    assert_eq!(original, &wire);
    assert_eq!(
        tool.parameters,
        json!({"type":"object","properties":{},"required":[]})
    );
}
