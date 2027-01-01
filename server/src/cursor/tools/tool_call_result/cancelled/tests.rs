//! Verify the native card and error emitted for each interrupted tool.
use super::*;
use crate::run::interruption::CANCELLED_TOOL_MESSAGE as MESSAGE;
use pb::tool_call::Tool;

fn call(name: &str) -> ToolCall {
    let arguments = match name {
        "AskQuestion" => serde_json::json!({
            "title":"Choose", "questions":[{"id":"q", "prompt":"Color?", "allow_multiple":true,
                "options":[{"id":"red", "label":"Red"}, {"id":"blue", "label":"Blue"}]}]
        }),
        "SwitchMode" => serde_json::json!({"target_mode_id":"plan", "explanation":"Plan now"}),
        "CreatePlan" => {
            serde_json::json!({"name":"Steps", "plan":"Test plan", "overview":"Overview"})
        }
        "WebSearch" => serde_json::json!({"search_term":"  ", "query":"  C++ 中文  "}),
        "WebFetch" => serde_json::json!({"url":"https://example.invalid/doc"}),
        "CallMcpTool" => serde_json::json!({"server":"repo", "toolName":"mcp_auth"}),
        "GetMcpTools" => serde_json::json!({"server":"repo", "pattern":"lookup"}),
        "FetchMcpResource" => {
            serde_json::json!({"server":"repo", "uri":"local://repo/notes", "downloadPath":"out.txt"})
        }
        "Await" => serde_json::json!({"task_id":"child"}),
        "SembleSearch" => serde_json::json!({"repo":"/workspace","query":"auth"}),
        "SembleFindRelated" => {
            serde_json::json!({"repo":"/workspace","file_path":"auth.rs","line":1})
        }
        "GenerateImage" => serde_json::json!({"description":"Banner","filename":"banner.png"}),
        "SendToAgent" => serde_json::json!({"agent_id":"worker","message":"Status"}),
        "SendMessage" => serde_json::json!({"message":"Status"}),
        _ => serde_json::json!({
            "path": "/tmp/sample", "file_path": "/tmp/sample", "target_notebook": "/tmp/sample",
            "prompt": "Review", "description": "Review", "task_id": "child",
            "command": "printf sample", "offset": 3, "limit": 4
        }),
    };
    ToolCall {
        index: 0,
        call_id: "call".into(),
        model_call_id: "model".into(),
        name: name.into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    }
}

fn stop(name: &str) -> ToolCompletion {
    let result = interrupted(&call(name), None, &McpRoutes::new(), MESSAGE).unwrap();
    assert_eq!(result.tool_call().tool_call_id.as_deref(), Some("call"));
    assert!(result.result().is_error);
    assert_eq!(result.result().content, MESSAGE);
    assert!(result.file_change.is_none());
    result
}

#[test]
fn cancelled_question_preserves_the_options_and_does_not_invent_an_answer() {
    let Some(Tool::AskQuestionToolCall(ask)) = stop("AskQuestion").tool_call.tool else {
        panic!("missing question card")
    };
    let args = ask.args.unwrap();
    assert_eq!(args.title, "Choose");
    let question = &args.questions[0];
    assert!(question.allow_multiple);
    assert_eq!(question.prompt, "Color?");
    assert_eq!(question.options[1].label, "Blue");
    assert!(matches!(
        ask.result.unwrap().result,
        Some(pb::ask_question_result::Result::Error(e)) if e.error_message == MESSAGE
    ));
}

#[test]
fn cancelled_plan_and_mode_requests_do_not_report_a_change() {
    let Some(Tool::CreatePlanToolCall(plan)) = stop("CreatePlan").tool_call.tool else {
        panic!("missing plan card")
    };
    assert_eq!(plan.args.unwrap().plan, "Test plan");
    let result = plan.result.unwrap();
    assert!(result.plan_uri.is_empty());
    assert!(matches!(
        result.result,
        Some(pb::create_plan_result::Result::Error(e)) if e.error == MESSAGE
    ));
    let Some(Tool::SwitchModeToolCall(switch)) = stop("SwitchMode").tool_call.tool else {
        panic!("missing mode card")
    };
    assert_eq!(switch.args.unwrap().target_mode_id, "plan");
    assert!(matches!(
        switch.result.unwrap().result,
        Some(pb::switch_mode_result::Result::Error(e)) if e.error == MESSAGE
    ));
}

#[test]
fn cancelled_mcp_uses_the_dynamic_definition_even_for_a_builtin_name() {
    let call = call("WebSearch");
    let definition = pb::McpToolDefinition {
        name: call.name.clone(),
        tool_name: "lookup".into(),
        provider_identifier: "catalog".into(),
        description: "Test search".into(),
        ..Default::default()
    };
    for message in [MESSAGE, "Incomplete preview"] {
        let result = interrupted(&call, Some(&definition), &McpRoutes::new(), message).unwrap();
        let Some(Tool::McpToolCall(card)) = result.tool_call.tool else {
            panic!("missing dynamic card")
        };
        assert_eq!(card.description.as_deref(), Some("Test search"));
        let args = card.args.unwrap();
        assert_eq!(args.provider_identifier, "catalog");
        assert_eq!(args.tool_name, "lookup");
        assert!(args.args.contains_key("query"));
        assert!(matches!(
            card.result.unwrap().result,
            Some(pb::mcp_tool_result::Result::Error(e)) if e.error == message
        ));
    }
}

#[test]
fn unknown_tool_with_identical_arguments_cannot_claim_an_mcp_route() {
    let mut other = call("Unknown");
    other.arguments =
        serde_json::json!({"server":"repo", "toolName":"find", "arguments":{"query":"hello"}});
    let routes = McpRoutes::from([(
        ("repo".into(), "find".into()),
        crate::cursor::tools::runtime::McpRoute {
            name: "repo-find".into(),
            tool_name: "find".into(),
            provider_identifier: "catalog".into(),
            description: String::new(),
            input_schema: serde_json::json!({}).into(),
        },
    )]);
    let result = interrupted(&other, None, &routes, MESSAGE).unwrap();
    let Some(Tool::McpToolCall(card)) = result.tool_call.tool else {
        panic!("missing compatibility card")
    };
    assert_eq!(card.args.unwrap().provider_identifier, "cursor-byok-compat");
}

#[test]
fn cancelled_web_approvals_keep_the_requested_term_and_url() {
    let Some(Tool::WebSearchToolCall(search)) = stop("WebSearch").tool_call.tool else {
        panic!("missing search card")
    };
    assert_eq!(search.args.unwrap().search_term, "C++ 中文");
    assert!(matches!(
        search.result.unwrap().result,
        Some(pb::web_search_result::Result::Error(e)) if e.error == MESSAGE
    ));
    let Some(Tool::WebFetchToolCall(fetch)) = stop("WebFetch").tool_call.tool else {
        panic!("missing fetch card")
    };
    let url = fetch.args.unwrap().url;
    assert_eq!(url, "https://example.invalid/doc");
    assert!(matches!(
        fetch.result.unwrap().result,
        Some(pb::web_fetch_result::Result::Error(e)) if e.error == MESSAGE && e.url == url
    ));
}

#[test]
fn cancelled_mcp_requests_keep_their_operation_without_refreshing_routes() {
    let listing = stop("GetMcpTools");
    assert!(listing.mcp_refresh.is_none());
    let Some(Tool::GetMcpToolsToolCall(list)) = listing.tool_call.tool else {
        panic!("missing catalog card")
    };
    let args = list.args.unwrap();
    assert_eq!(args.server.as_deref(), Some("repo"));
    assert_eq!(args.pattern.as_deref(), Some("lookup"));
    assert!(matches!(
        list.result.unwrap().result,
        Some(pb::get_mcp_tools_agent_result::Result::Error(e)) if e.error == MESSAGE
    ));
    let Some(Tool::ReadMcpResourceToolCall(read)) = stop("FetchMcpResource").tool_call.tool else {
        panic!("missing resource card")
    };
    let args = read.args.unwrap();
    assert_eq!(args.uri, "local://repo/notes");
    assert_eq!(args.download_path.as_deref(), Some("out.txt"));
    assert!(matches!(
        read.result.unwrap().result,
        Some(pb::read_mcp_resource_exec_result::Result::Error(e)) if e.error == MESSAGE && e.uri == args.uri
    ));
    let Some(Tool::McpAuthToolCall(auth)) = stop("CallMcpTool").tool_call.tool else {
        panic!("missing authentication card")
    };
    assert_eq!(auth.args.unwrap().server_identifier, "repo");
    assert!(matches!(
        auth.result.unwrap().result,
        Some(pb::mcp_auth_result::Result::Error(e)) if e.error == MESSAGE
    ));
}

#[test]
fn cancelled_search_keeps_the_builtin_tool_and_its_arguments() {
    for (name, tool_name, key) in [
        ("SembleSearch", "search", "query"),
        ("SembleFindRelated", "find_related", "file_path"),
    ] {
        let Some(Tool::McpToolCall(card)) = stop(name).tool_call.tool else {
            panic!("missing search card")
        };
        let args = card.args.unwrap();
        assert_eq!(args.provider_identifier, "builtin-semble");
        assert_eq!(args.server_identifier, "builtin-semble");
        assert_eq!(args.tool_name, tool_name);
        assert!(args.args.contains_key(key));
        assert!(matches!(
            card.result.unwrap().result,
            Some(pb::mcp_tool_result::Result::Error(e)) if e.error == MESSAGE
        ));
    }
}

#[test]
fn cancelled_image_keeps_the_approval_card_without_a_saved_image() {
    let completion = stop("GenerateImage");
    assert!(completion.result().image.is_none());
    let Some(Tool::GenerateImageToolCall(card)) = completion.tool_call.tool else {
        panic!("missing image card")
    };
    let args = card.args.unwrap();
    assert_eq!(args.description, "Banner");
    assert_eq!(args.file_path.as_deref(), Some("banner.png"));
    assert!(matches!(
        card.result.unwrap().result,
        Some(pb::generate_image_result::Result::Error(e)) if e.error == MESSAGE
    ));
}

#[test]
fn cancelled_file_operations_keep_typed_errors_without_recording_changes() {
    for name in ["Write", "StrReplace", "EditNotebook"] {
        let Some(Tool::EditToolCall(edit)) = stop(name).tool_call.tool else {
            panic!("{name}")
        };
        assert_eq!(edit.args.unwrap().path, "/tmp/sample");
        assert!(matches!(
            edit.result.unwrap().result,
            Some(pb::edit_result::Result::Error(_))
        ));
    }
    let Some(Tool::DeleteToolCall(delete)) = stop("Delete").tool_call.tool else {
        panic!()
    };
    assert!(matches!(
        delete.result.unwrap().result,
        Some(pb::delete_result::Result::Error(_))
    ));
    let Some(Tool::ReadToolCall(read)) = stop("Read").tool_call.tool else {
        panic!()
    };
    assert_eq!(read.args.unwrap().offset, Some(3));
    assert!(matches!(
        read.result.unwrap().result,
        Some(pb::read_tool_result::Result::Error(_))
    ));
}

#[test]
fn cancelled_task_shell_and_await_do_not_claim_success_or_start_new_work() {
    let Some(Tool::TaskToolCall(task)) = stop("Task").tool_call.tool else {
        panic!()
    };
    assert!(matches!(
        task.result.unwrap().result,
        Some(pb::task_result::Result::Error(_))
    ));
    let Some(Tool::ShellToolCall(shell)) = stop("Bash").tool_call.tool else {
        panic!()
    };
    assert!(
        matches!(shell.result.unwrap().result, Some(pb::shell_result::Result::Failure(f)) if f.aborted)
    );
    assert!(matches!(
        stop("Await").tool_call.tool,
        Some(Tool::AwaitToolCall(_))
    ));
    assert!(matches!(
        stop("SendMessage").tool_call.tool,
        Some(Tool::SendMessageToolCall(_))
    ));
    let Some(Tool::SendToAgentToolCall(send)) = stop("SendToAgent").tool_call.tool else {
        panic!()
    };
    assert_eq!(send.args.unwrap().agent_id, "worker");
    assert!(matches!(
        send.result.unwrap().result,
        Some(pb::send_to_agent_result::Result::Error(_))
    ));
    assert!(matches!(
        stop("Unknown").tool_call.tool,
        Some(Tool::McpToolCall(_))
    ));
}
