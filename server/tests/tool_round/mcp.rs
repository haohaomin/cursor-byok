use super::*;

#[tokio::test]
async fn invalid_mcp_arguments_never_start_an_exec() {
    for value in [
        json!(null),
        json!([]),
        json!(true),
        json!(1),
        json!(r#"{"query":"test"}"#),
    ] {
        assert_invalid(json!({"arguments": value}), "arguments").await;
    }
}

#[tokio::test]
async fn invalid_mcp_approval_never_reserves_an_exec() {
    assert_invalid(
        json!({"requestSmartModeApproval":true}),
        "smartModeBlockReason",
    )
    .await;
}

async fn assert_invalid(mut args: serde_json::Value, field: &str) {
    let runtime = CursorToolRuntime::default();
    args["server"] = json!("repo");
    args["toolName"] = json!("lookup");
    let dispatched = dispatch(&runtime, "CallMcpTool", args).await;
    assert!(dispatched.messages.iter().all(|m| !matches!(
        m.message,
        Some(pb::agent_server_message::Message::ExecServerMessage(_))
    )));
    assert!(runtime.running_exec_ids().await.is_empty());
    let completion = dispatched.completion.as_ref().unwrap();
    assert_eq!(completion.result().call_id, "invalid");
    assert!(completion.result().is_error && completion.result().content.contains(field));
    let Some(pb::tool_call::Tool::McpToolCall(card)) = &completion.tool_call().tool else {
        panic!()
    };
    assert!(matches!(
        card.result.as_ref().unwrap().result,
        Some(pb::mcp_tool_result::Result::Error(_))
    ));
}

async fn dispatch(
    runtime: &CursorToolRuntime,
    name: &str,
    args: serde_json::Value,
) -> cursor_server::cursor::tools::DispatchedTool {
    let mut invocation = call("invalid", name);
    invocation.arguments_text = args.to_string();
    invocation.arguments = args;
    ToolDispatcher::new(runtime.clone())
        .start_batch(
            &[invocation],
            ToolBatchState {
                goal_state: None,
                todo_state: None,
                completed: &HashSet::new(),
                started: &HashSet::new(),
                response_text: "",
                response_thinking: "",
            },
            &[],
            &BTreeMap::new(),
            &mcp_context("repo", "provider", "lookup"),
        )
        .await
        .unwrap()
        .pop()
        .unwrap()
}

#[tokio::test]
async fn mcp_no_argument_tools_accept_empty_or_omitted_objects() {
    for args in [
        json!({"server":"repo","toolName":"lookup"}),
        json!({"server":"repo","toolName":"lookup","arguments":{}}),
    ] {
        let runtime = CursorToolRuntime::default();
        let result = dispatch(&runtime, "CallMcpTool", args).await;
        assert!(result.completion.is_none());
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
            &result.messages.last().unwrap().message
        else {
            panic!()
        };
        let Some(pb::exec_server_message::Message::McpArgs(request)) = &exec.message else {
            panic!()
        };
        assert!(request.args.is_empty());
        let event = codec::client_event(
            &pb::ExecClientMessage {
                id: exec.id,
                message: Some(pb::exec_client_message::Message::McpResult(pb::McpResult {
                    result: Some(pb::mcp_result::Result::Success(pb::McpSuccess::default())),
                })),
                ..Default::default()
            },
            &runtime,
        )
        .await
        .unwrap();
        let codec::ClientExecEvent::Completed(completion) = event else {
            panic!()
        };
        let Some(pb::tool_call::Tool::McpToolCall(card)) = &completion.tool_call().tool else {
            panic!()
        };
        assert_eq!(card.args.as_ref(), Some(request));
    }
}

#[tokio::test]
async fn malformed_mcp_filters_never_request_the_full_catalog() {
    for args in [
        json!({"server":[]}),
        json!({"toolName":"lookup"}),
        json!({"pattern":false}),
        json!({"pattern":"["}),
    ] {
        let runtime = CursorToolRuntime::default();
        let dispatched = dispatch(&runtime, "GetMcpTools", args).await;
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(dispatched.completion.unwrap().result().is_error);
    }
}

#[tokio::test]
async fn mcp_discovery_result_cannot_complete_an_unrelated_exec() {
    let runtime = CursorToolRuntime::default();
    let id = runtime
        .reserve_exec(&call("read", "Read"), &exec_context())
        .await
        .unwrap();
    let event = codec::client_event(
        &pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::McpStateExecResult(
                pb::McpStateExecResult {
                    result: Some(pb::mcp_state_exec_result::Result::Success(
                        pb::McpStateSuccess::default(),
                    )),
                },
            )),
            ..Default::default()
        },
        &runtime,
    )
    .await
    .unwrap();
    let codec::ClientExecEvent::Completed(completion) = event else {
        panic!()
    };
    assert!(completion.result().is_error);
    assert!(!matches!(
        completion.tool_call().tool,
        Some(pb::tool_call::Tool::GetMcpToolsToolCall(_))
    ));
}
