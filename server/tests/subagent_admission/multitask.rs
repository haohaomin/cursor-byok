//! Reuse the desktop Task wire as the next child request, without a real model.
use super::*;
use cursor_server::{
    cursor::tools::{codec, runtime::ExecContext},
    model::ToolCall,
};

fn background_task(role: Option<&str>) -> pb::SubagentArgs {
    let mut arguments = serde_json::json!({
        "description": "Check the fixture",
        "prompt": "Review the fixture",
        "run_in_background": true
    });
    if let Some(role) = role {
        arguments["subagent_type"] = role.into();
    }
    let call = ToolCall {
        index: 0,
        call_id: "task".into(),
        model_call_id: "model".into(),
        name: "Task".into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    };
    let context = ExecContext {
        conversation_id: "parent".into(),
        root_conversation_id: "parent".into(),
        allow_subagents: true,
        default_subagent_model: "plugin:test/provider/model".into(),
        ..Default::default()
    };
    let prepared = context.prepare_call(&call).unwrap();
    assert_eq!(call.arguments["subagent_type"].as_str(), role);
    let wire = codec::request(1, &prepared, &context)
        .unwrap()
        .encode_to_vec();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
        pb::AgentServerMessage::decode(wire.as_slice())
            .unwrap()
            .message
    else {
        unreachable!()
    };
    let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
        unreachable!()
    };
    args
}

#[tokio::test]
async fn desktop_background_task_without_optional_role_can_start_an_idless_child() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let client = registry(&store, &provider);
    let args = background_task(None);
    assert_eq!(args.run_in_background, Some(true));
    let mut input = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(child)) = input.message.as_mut() else {
        unreachable!()
    };
    child.subagent_type_name = Some(args.subagent_type);
    child.requested_model.as_mut().unwrap().model_id = args.model_id;
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        child.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.user_message.as_mut().unwrap().text = args.prompt;
    let state = complete(
        &client,
        &provider,
        "desktop-child",
        &[
            ("x-parent-request-id", "parent"),
            ("x-parent-agent-tool-call-id", &args.tool_call_id),
        ],
        input,
    )
    .await;
    assert_eq!(state.turns.len(), 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    assert!(serde_json::to_string(&requests[0].history)
        .unwrap()
        .contains("Review the fixture"));
    assert!(!requests[0].prompt.tools.iter().any(|t| t.name == "Task"));
    client.shutdown().await;
}

#[test]
fn desktop_task_dispatch_names_the_default_role_without_rewriting_custom_roles() {
    for role in [None, Some(""), Some(" \t\u{feff} ")] {
        assert_eq!(background_task(role).subagent_type, "generalPurpose");
    }
    assert_eq!(
        background_task(Some("CaseSensitive")).subagent_type,
        "CaseSensitive"
    );
    assert!(background_task(Some("cursor-guide")).readonly);
}
