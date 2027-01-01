use super::*;

async fn discover(session: &mut Session, result: pb::mcp_state_exec_result::Result) {
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    assert!(matches!(
        exec.message,
        Some(pb::exec_server_message::Message::McpStateExecArgs(_))
    ));
    session
        .send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id: exec.id,
                    exec_id: exec.exec_id,
                    message: Some(pb::exec_client_message::Message::McpStateExecResult(
                        pb::McpStateExecResult {
                            result: Some(result),
                        },
                    )),
                    ..Default::default()
                },
            )),
        })
        .await;
}

fn repository() -> pb::McpStateServer {
    pb::McpStateServer {
        server_identifier: "repo-server".into(),
        server_name: "Display name".into(),
        tools: vec![pb::McpToolDefinition {
            name: "client_route_42".into(),
            provider_identifier: "new-provider".into(),
            tool_name: "search".into(),
            description: "Newly authenticated search".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

#[tokio::test]
async fn refreshed_mcp_route_is_reviewed_and_executed_in_the_same_run() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    mcp_context(action(&mut req).request_context.as_mut().unwrap(), false);
    provider.push(tool(
        "discover",
        "GetMcpTools",
        json!({"server":"repo-server"}),
    ));
    let payload = json!({"filters":[{"active":true}],"query":"status"});
    provider.push(tool(
        "search",
        "CallMcpTool",
        json!({"server":"repo-server","toolName":"search","arguments":payload}),
    ));
    provider.push(allow());
    provider.push(finish());
    let mut session = Session::start(provider.clone(), req).await;
    discover(
        &mut session,
        pb::mcp_state_exec_result::Result::Success(pb::McpStateSuccess {
            servers: vec![repository()],
        }),
    )
    .await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    let Some(pb::exec_server_message::Message::McpArgs(args)) = exec.message else {
        panic!()
    };
    assert!(args.skip_approval);
    assert_eq!(args.name, "client_route_42");
    assert_eq!(args.provider_identifier, "new-provider");
    assert_eq!(args.tool_name, "search");
    assert_eq!(args.server_identifier, "repo-server");
    let input = review_input_at(&provider, 2);
    assert_eq!(input["action"]["provider"], "new-provider");
    assert_eq!(input["action"]["arguments"], payload);
    assert_eq!(input["tool_description"], "Newly authenticated search");
    session.disconnect().await;
}

#[tokio::test]
async fn mcp_filtered_refresh_preserves_unmatched_tools_and_excludes_other_servers() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    mcp_context(action(&mut req).request_context.as_mut().unwrap(), false);
    provider.push(tool(
        "discover",
        "GetMcpTools",
        json!({"server":"repo-server","pattern":"^search$"}),
    ));
    provider.push(tool(
        "other",
        "CallMcpTool",
        json!({"server":"other","toolName":"search"}),
    ));
    provider.push(tool(
        "hidden",
        "CallMcpTool",
        json!({"server":"repo-server","toolName":"hidden"}),
    ));
    provider.push(tool(
        "kept",
        "CallMcpTool",
        json!({"server":"repo-server","toolName":"lookup"}),
    ));
    provider.push(allow());
    let mut session = Session::start(provider.clone(), req).await;
    let mut repo = repository();
    repo.tools.push(pb::McpToolDefinition {
        tool_name: "hidden".into(),
        ..repo.tools[0].clone()
    });
    let other = pb::McpStateServer {
        server_identifier: "other".into(),
        ..repository()
    };
    discover(
        &mut session,
        pb::mcp_state_exec_result::Result::Success(pb::McpStateSuccess {
            servers: vec![repo, other],
        }),
    )
    .await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    let Some(pb::exec_server_message::Message::McpArgs(args)) = exec.message else {
        panic!()
    };
    assert_eq!(args.tool_call_id, "kept");
    assert_eq!(args.provider_identifier, "repo-provider");
    assert_eq!(review_input_at(&provider, 4)["action"]["tool"], "lookup");
    session.disconnect().await;
}

#[tokio::test]
async fn mcp_discovery_only_replaces_the_requested_tool_on_success() {
    use pb::mcp_state_exec_result::Result as State;
    for result in [
        State::Rejected(pb::McpStateRejected {
            reason: "rejected".into(),
        }),
        State::Error(pb::McpStateError {
            error: "offline".into(),
        }),
        State::Success(pb::McpStateSuccess {
            servers: vec![repository()],
        }),
    ] {
        let removed = matches!(result, State::Success(_));
        let provider = fake_provider::FakeProvider::default();
        let mut req = request();
        mcp_context(action(&mut req).request_context.as_mut().unwrap(), false);
        provider.push(tool(
            "discover",
            "GetMcpTools",
            json!({"server":"repo-server","toolName":"lookup"}),
        ));
        provider.push(tool(
            "old",
            "CallMcpTool",
            json!({"server":"repo-server","toolName":"lookup"}),
        ));
        if removed {
            provider.push(tool(
                "unrequested",
                "CallMcpTool",
                json!({"server":"repo-server","toolName":"search"}),
            ));
            provider.push(finish());
        } else {
            provider.push(allow());
        }
        let mut session = Session::start(provider.clone(), req).await;
        discover(&mut session, result).await;
        if removed {
            session.ended().await;
            assert_eq!(provider.requests().len(), 4);
            assert_eq!(
                session
                    .messages
                    .iter()
                    .filter(|msg| matches!(msg, Server::ExecServerMessage(_)))
                    .count(),
                1
            );
        } else {
            let Server::ExecServerMessage(exec) = session.execution().await else {
                panic!()
            };
            assert_eq!(exec.exec_id, "old");
            session.disconnect().await;
        }
    }
}

#[tokio::test]
async fn mcp_inline_schema_requires_keys_before_approval() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    let context = action(&mut req).request_context.as_mut().unwrap();
    mcp_context(context, false);
    context
        .mcp_meta_tool_options
        .as_mut()
        .unwrap()
        .mcp_descriptors[0]
        .tools[0]
        .input_schema_json = Some(r#"{"type":"object","required":["query"]}"#.into());
    for (id, args) in [("empty", json!({})), ("valid", json!({"query":false}))] {
        provider.push(tool(
            id,
            "CallMcpTool",
            json!({"server":"repo-server","toolName":"lookup","arguments":args}),
        ));
    }
    provider.push(allow());
    let mut session = Session::start(provider.clone(), req).await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    assert_eq!(exec.exec_id, "valid");
    assert_eq!(
        review_input_at(&provider, 2)["action"]["arguments"]["query"],
        false
    );
    session.disconnect().await;
}

#[tokio::test]
async fn mcp_requires_one_complete_argument_set_without_requiring_every_alternative() {
    check_alternatives(json!({"type":"object","anyOf":[
        {"type":"object","required":["query"]},
        {"type":"object","required":["file","line"]}
    ]}))
    .await;
}

#[tokio::test]
async fn mcp_requires_fields_from_local_references_before_review() {
    check_alternatives(json!({
        "type":"object",
        "$defs":{
            "text":{"type":"string"},
            "search":{"type":"object","required":["query"]},
            "location":{"allOf":[{"required":["file"]},{"$ref":"#/definitions/line"}]}
        },
        "definitions":{"line":{"required":["line"]}},
        "oneOf":[{"$ref":"#/$defs/text"},{"$ref":"#/$defs/search"},{"$ref":"#/$defs/location"}]
    }))
    .await;
}

#[tokio::test]
async fn mcp_scalar_literals_do_not_bypass_required_keys_before_review() {
    check_alternatives(json!({
        "type":"object",
        "anyOf":[
            {"const":null},
            {"enum":[false, "none"]},
            {"required":["query"]},
            {"required":["file","line"]}
        ]
    }))
    .await;
}

#[tokio::test]
async fn mcp_negated_object_choices_require_a_complete_input_before_review() {
    check_alternatives(json!({"type":"object","anyOf":[
        {"not":{"type":"object"}},
        {"not":true},
        {"required":["query"]},
        {"required":["file","line"]}
    ]}))
    .await;
}

#[tokio::test]
async fn mcp_non_object_choices_cannot_authorize_calls_with_missing_keys() {
    check_alternatives(json!({"type":"object","oneOf":[
        false,
        {"type":"string"},
        {"type":"object","required":["query"]},
        {"type":"object","required":["file","line"]}
    ]}))
    .await;
}

async fn check_alternatives(schema: serde_json::Value) {
    for direct in [true, false] {
        let provider = fake_provider::FakeProvider::default();
        let mut req = request();
        let context = action(&mut req).request_context.as_mut().unwrap();
        let name = mcp_context(context, direct).to_owned();
        let schema = schema.to_string();
        if direct {
            context.tools[0].input_schema_json = Some(schema);
        } else {
            context
                .mcp_meta_tool_options
                .as_mut()
                .unwrap()
                .mcp_descriptors[0]
                .tools[0]
                .input_schema_json = Some(schema);
        }
        for (id, args) in [
            ("empty", json!({})),
            ("incomplete", json!({"file":"test"})),
            ("ok", json!({"file":"test","line":0})),
        ] {
            let args = if direct {
                args
            } else {
                json!({"server":"repo-server","toolName":"lookup","arguments":args})
            };
            provider.push(tool(id, &name, args));
        }
        provider.push(allow());
        let mut session = Session::start(provider.clone(), req).await;
        let Server::ExecServerMessage(exec) = session.execution().await else {
            panic!()
        };
        assert_eq!(exec.exec_id, "ok");
        for (request, missing) in provider.requests()[1..=2].iter().zip(["file", "line"]) {
            let ProjectedContent::ToolResult(result) = &request.history.last().unwrap().content
            else {
                panic!()
            };
            assert!(
                result.is_error
                    && result.content.contains("query")
                    && result.content.contains(missing),
                "expected the query and {missing} alternatives, got {}",
                result.content
            );
        }
        assert_eq!(
            review_input_at(&provider, 3)["action"]["arguments"]["line"].as_f64(),
            Some(0.0)
        );
        session.disconnect().await;
    }
}

#[tokio::test]
async fn dynamic_mcp_requires_declared_keys_before_review() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    let context = action(&mut req).request_context.as_mut().unwrap();
    let name = mcp_context(context, true).to_owned();
    context.tools[0].input_schema_json = Some(
        r#"{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}"#.into(),
    );
    provider.push(tool("empty", &name, json!({})));
    provider.push(tool("wrong", &name, json!({"other":true})));
    provider.push(tool("corrected", &name, json!({"query":"status"})));
    provider.push(allow());
    let mut session = Session::start(provider.clone(), req).await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    assert_eq!(exec.exec_id, "corrected");
    for request in &provider.requests()[1..=2] {
        let ProjectedContent::ToolResult(result) = &request.history.last().unwrap().content else {
            panic!()
        };
        assert!(result.is_error && result.content.contains("query"));
    }
    assert_eq!(
        review_input_at(&provider, 3)["action"]["arguments"]["query"],
        "status"
    );
    session.disconnect().await;
}

#[tokio::test]
async fn missing_mcp_schema_after_discovery_does_not_authorize_an_empty_call() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    mcp_context(action(&mut req).request_context.as_mut().unwrap(), false);
    let mut target = json!({"server":"repo-server","toolName":"search"});
    provider.push(tool("discover", "GetMcpTools", target.clone()));
    provider.push(tool("empty", "CallMcpTool", target.clone()));
    target["arguments"] = json!({"query":"status"});
    provider.push(tool("corrected", "CallMcpTool", target));
    provider.push(allow());
    let mut session = Session::start(provider.clone(), req).await;
    discover(
        &mut session,
        pb::mcp_state_exec_result::Result::Success(pb::McpStateSuccess {
            servers: vec![repository()],
        }),
    )
    .await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    assert_eq!(exec.exec_id, "corrected");
    let requests = provider.requests();
    let ProjectedContent::ToolResult(result) = &requests[2].history.last().unwrap().content else {
        panic!()
    };
    assert!(result.is_error && result.content.contains("No input schema"));
    assert_eq!(
        review_input_at(&provider, 3)["action"]["arguments"]["query"],
        "status"
    );
    session.disconnect().await;
}

#[tokio::test]
async fn name_only_mcp_requires_discovery_for_empty_arguments_before_review() {
    let provider = fake_provider::FakeProvider::default();
    let mut req = request();
    let context = action(&mut req).request_context.as_mut().unwrap();
    mcp_context(context, false);
    let lookup = &mut context
        .mcp_meta_tool_options
        .as_mut()
        .unwrap()
        .mcp_descriptors[0]
        .tools[0];
    lookup.description = None;
    lookup.input_schema_json = None;
    let target = json!({"server":"repo-server","toolName":"lookup"});
    provider.push(tool("missing", "CallMcpTool", target.clone()));
    let mut empty = target.clone();
    empty["arguments"] = json!({});
    provider.push(tool("empty", "CallMcpTool", empty.clone()));
    provider.push(tool("discover", "GetMcpTools", target));
    provider.push(tool("confirmed", "CallMcpTool", empty));
    provider.push(allow());
    let mut session = Session::start(provider.clone(), req).await;
    let mut repo = repository();
    repo.tools[0].tool_name = "lookup".into();
    repo.tools[0].input_schema_json = Some(r#"{"type":"object","properties":{}}"#.into());
    discover(
        &mut session,
        pb::mcp_state_exec_result::Result::Success(pb::McpStateSuccess {
            servers: vec![repo],
        }),
    )
    .await;
    let Server::ExecServerMessage(exec) = session.execution().await else {
        panic!()
    };
    assert_eq!(exec.exec_id, "confirmed");
    for request in &provider.requests()[1..=2] {
        let ProjectedContent::ToolResult(result) = &request.history.last().unwrap().content else {
            panic!()
        };
        assert!(result.content.contains("GetMcpTools"));
        assert!(result.content.contains("lookup"));
    }
    assert_eq!(
        review_input_at(&provider, 4)["action"]["arguments"],
        json!({})
    );
    session.disconnect().await;
}
