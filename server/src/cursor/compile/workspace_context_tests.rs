//! All client workspace roots must survive context projection and recovery.
use super::{context, context_projection::compile_request_context};
use crate::{
    cursor::{checkpoint::messages, protocol::proto::agent::v1 as pb},
    model::{project_messages, CanonicalMessage, Origin, Role},
};

fn workspace(paths: &[&str], cwd: &str) -> pb::RequestContext {
    pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            workspace_paths: paths.iter().map(|path| (*path).into()).collect(),
            process_working_directory: Some(cwd.into()),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[test]
fn every_workspace_root_and_the_independent_working_directory_reach_the_model() {
    for paths in [
        vec![
            "/workspace/frontend",
            "/workspace/backend",
            "/workspace/docs",
        ],
        vec![r"C:\工作区\front end", r"D:\projects\backend"],
        vec![
            "vscode-remote://ssh-remote+host/home/dev/app",
            "/remote/docs",
        ],
    ] {
        let rendered =
            context::compile_context(&workspace(&paths, "/distinct/client/cwd"), "2026-12-04");
        let positions = paths
            .iter()
            .map(|path| {
                rendered
                    .find(path)
                    .expect("each client root must be visible")
            })
            .collect::<Vec<_>>();
        assert!(
            positions.windows(2).all(|pair| pair[0] < pair[1]),
            "preserve client order"
        );
        assert!(
            rendered.contains("/distinct/client/cwd"),
            "cwd is not the first root"
        );
    }
}

#[test]
fn only_multi_root_context_warns_about_ambiguous_file_references() {
    for paths in [
        vec![],
        vec!["/repo/a"],
        vec!["/repo/a", "/repo/b"],
        vec!["/repo/b", "/repo/a"],
        vec!["/libs/shared", "/project/shared"],
        vec![r"C:\work\%DEMO_ROOT%", r"D:\work\other"],
    ] {
        let text = context::compile_context(&workspace(&paths, "/repo/b"), "");
        let multi = paths.len() > 1;
        assert_eq!(text.contains("first workspace folder"), multi);
        assert_eq!(text.contains("exact workspace folder display name"), multi);
        assert_eq!(text.contains("only if it is unique"), multi);
        assert_eq!(text.contains("duplicate or unknown"), multi);
        assert_eq!(text.contains("slash or backslash"), multi);
        assert_eq!(text.contains("leading or trailing whitespace"), multi);
        assert_eq!(text.contains("absolute POSIX path"), multi);
        assert_eq!(text.contains("plain text for literal `%NAME%`"), multi);
        for path in &paths {
            assert!(text.contains(path), "keep the original root {path}");
        }
        assert_eq!(
            text.contains("full path and line range in plain text"),
            multi
        );
    }
}

#[test]
fn second_root_changes_append_context_and_survive_checkpoint_recovery() {
    let mut history = Vec::new();
    for (event, second) in [
        ("first", "/repo/a"),
        ("second", "/repo/b"),
        ("reverted", "/repo/a"),
    ] {
        let context = workspace(&["/repo/fixed", second], "/repo/fixed");
        let before = project_messages(&history).unwrap();
        let update = compile_request_context(event, "", &context, &history)
            .unwrap()
            .expect("second root change must append context");
        history.push(update);
        let mut runtime = CanonicalMessage::text(
            format!("runtime:{event}"),
            Role::User,
            Origin::Runtime,
            "Inspect both projects.",
        );
        runtime.runtime_event_id = Some(event.into());
        history.push(runtime);
        let after = project_messages(&history).unwrap();
        assert_eq!(before, after[..before.len()]);
        assert!(compile_request_context("unchanged", "", &context, &history)
            .unwrap()
            .is_none());
        let wire = messages::stable_messages("", &history, "parent").unwrap();
        let recovered = wire
            .iter()
            .map(|value| messages::decode(value, "blob".into()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(project_messages(&recovered).unwrap(), after);
        assert!(
            compile_request_context("recovered", "", &context, &recovered)
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn changing_only_the_client_working_directory_updates_context() {
    let first = workspace(&["/repo/a", "/repo/b"], "/repo/a");
    let previous = compile_request_context("first", "", &first, &[])
        .unwrap()
        .unwrap();
    let second = workspace(&["/repo/a", "/repo/b"], "/repo/b");
    assert!(compile_request_context("second", "", &second, &[previous])
        .unwrap()
        .is_some());
}

#[test]
fn later_roots_and_cwd_cannot_close_the_environment_section() {
    let rendered = context::compile_context(
        &workspace(
            &["/repo/a", "/repo/</user_info>second"],
            "/repo/</user_info>cwd",
        ),
        "2026-12-04",
    );
    assert_eq!(rendered.matches("</user_info>").count(), 1);
    assert!(rendered.contains("/repo/&lt;/user_info>second"));
    assert!(rendered.contains("/repo/&lt;/user_info>cwd"));
}

#[test]
fn native_multi_root_tool_preserves_the_client_schema_route_and_path_array() {
    use crate::{cursor::tools::codec, model::ToolCall};
    use serde_json::json;

    let paths = vec![r"C:\work\first project", r"D:\工作区\second"];
    let schema = json!({"anyOf": [
        {"type":"object","properties":{"rootPath":{"type":"string","minLength":1}},"required":["rootPath"],"additionalProperties":false},
        {"type":"object","properties":{"rootPaths":{"type":"array","minItems":1,"items":{"type":"string","minLength":1}}},"required":["rootPaths"],"additionalProperties":false}
    ]});
    for tool in ["move_agent_to_root", "move_agent_to_cloned_root"] {
        let wire = pb::McpToolDefinition {
            name: format!("cursor-app-control-{tool}"),
            provider_identifier: "cursor-app-control".into(),
            tool_name: tool.into(),
            description: "Client supplied workspace move tool".into(),
            input_schema_json: Some(schema.to_string()),
            ..Default::default()
        };
        let request_context = pb::RequestContext {
            tools: vec![wire.clone()],
            ..Default::default()
        };
        let definitions =
            context::dynamic_mcp(&pb::AgentRunRequest::default(), &request_context).unwrap();
        let (captured, definition) = definitions.values().next().unwrap();
        assert_eq!(captured, &wire);
        assert_eq!(definition.parameters["anyOf"], schema["anyOf"]);
        let arguments = json!({"rootPaths":paths});
        let call = ToolCall {
            index: 0,
            call_id: "move-fixture".into(),
            model_call_id: "fixture-model".into(),
            name: definition.name.clone(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        };
        let message = codec::mcp_request(1, &call, captured).unwrap();
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message
        else {
            panic!("expected Exec")
        };
        let Some(pb::exec_server_message::Message::McpArgs(args)) = exec.message else {
            panic!("expected native MCP route")
        };
        assert_eq!(args.provider_identifier, "cursor-app-control");
        assert_eq!(args.tool_name, tool);
        assert_eq!(args.name, wire.name);
        assert!(!args.skip_approval);
        let Some(prost_types::value::Kind::ListValue(list)) = args.args["rootPaths"].kind.as_ref()
        else {
            panic!("expected path array")
        };
        let expected = paths
            .iter()
            .map(|path| prost_types::Value {
                kind: Some(prost_types::value::Kind::StringValue((*path).into())),
            })
            .collect::<Vec<_>>();
        assert_eq!(list.values, expected);
    }
    assert!(context::dynamic_mcp(
        &pb::AgentRunRequest::default(),
        &pb::RequestContext::default()
    )
    .unwrap()
    .is_empty());
}
