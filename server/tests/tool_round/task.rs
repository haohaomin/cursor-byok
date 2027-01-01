use super::*;
use cursor_server::cursor::tools::runtime::SubagentModel;

fn fork(resume: &str) -> ToolCall {
    let mut task = call("branch", "Task");
    task.arguments = json!({
        "description": "Review", "prompt": "Check the change", "subagent_type": "explore",
        "model": "other", "resume": resume, "run_in_background": true
    });
    task
}

fn args(context: &ExecContext, task: &ToolCall) -> pb::SubagentArgs {
    let prepared = context.prepare_call(task).unwrap();
    let wire = codec::request(1, &prepared, context)
        .unwrap()
        .encode_to_vec();
    let message = pb::AgentServerMessage::decode(wire.as_slice()).unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message else {
        panic!("missing exec")
    };
    let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
        panic!("missing Task")
    };
    args
}

#[test]
fn self_fork_uses_current_conversation_and_keeps_root_and_background() {
    let mut context = exec_context();
    context.root_conversation_id = "group".into();
    for resume in ["self", " Self ", "\u{feff}SELF\n"] {
        let branch = args(&context, &fork(resume));
        assert_eq!(branch.fork_agent_id.as_deref(), Some("conversation"));
        assert_eq!(branch.resume_agent_id, None);
        assert_eq!(branch.parent_conversation_id, branch.fork_agent_id);
        assert_eq!(branch.root_parent_conversation_id.as_deref(), Some("group"));
        assert_eq!(branch.run_in_background, Some(true));
        assert_eq!(branch.prompt, "Check the change");
    }
    let mut follow_up = fork("Self-123");
    follow_up.arguments["interrupt"] = json!(true);
    let existing = args(&context, &follow_up);
    assert_eq!(existing.resume_agent_id.as_deref(), Some("Self-123"));
    assert_eq!(existing.fork_agent_id, None);
    assert_eq!(existing.interrupt, Some(true));
}

#[test]
fn omitted_role_identifies_a_fork_but_does_not_relabel_a_resumed_task() {
    let context = exec_context();
    for (id, expected) in [("self", "generalPurpose"), ("existing", "")] {
        let mut task = fork(id);
        task.arguments
            .as_object_mut()
            .unwrap()
            .remove("subagent_type");
        let wire = args(&context, &task);
        assert_eq!(wire.subagent_type, expected);
        assert_eq!(wire.run_in_background, Some(true));
        assert!(task.arguments.get("subagent_type").is_none());
    }
}

#[test]
fn resume_trims_only_the_edges_of_the_dispatched_id() {
    let context = exec_context();
    for id in ["Self-123", "worker one", "work\u{85}er"] {
        let padded = format!("\u{feff}\t{id}\u{3000}\n");
        let task = fork(&padded);
        let wire = args(&context, &task);
        assert_eq!(wire.resume_agent_id.as_deref(), Some(id));
        assert_eq!(wire.fork_agent_id, None);
        assert_eq!(task.arguments["resume"], padded);
    }
}

#[test]
fn self_fork_keeps_the_parent_model_and_parameters_even_with_role_overrides() {
    let mut context = exec_context();
    let parameters = |value: &str| {
        vec![pb::requested_model::ModelParameterValue {
            id: "reasoning".into(),
            value: value.into(),
        }]
    };
    context
        .model_parameters
        .insert("model".into(), parameters("high"));
    for id in ["search", "model"] {
        context.subagent_models.insert(
            "explore".into(),
            SubagentModel::Model {
                id: id.into(),
                parameters: parameters("low"),
            },
        );
        let mut branch = fork("self");
        for explicit in [true, false] {
            if !explicit {
                branch.arguments.as_object_mut().unwrap().remove("model");
            }
            let wire = args(&context, &branch);
            assert_eq!(wire.model_id, "model");
            assert_eq!(wire.model_parameters, parameters("high"));
        }
    }
}

#[tokio::test]
async fn self_fork_rejects_cloud_and_respects_disabled_roles_without_dispatch() {
    for cloud in [true, false] {
        let mut context = exec_context();
        let mut task = fork("self");
        if cloud {
            task.arguments["environment"] = json!("cloud");
        } else {
            context
                .subagent_models
                .insert("explore".into(), SubagentModel::Disabled);
        }
        let dispatcher = ToolDispatcher::new(CursorToolRuntime::default());
        let result = dispatcher
            .start_batch(
                &[task],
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
                &context,
            )
            .await
            .unwrap();
        assert!(!result[0].messages.iter().any(|m| matches!(
            m.message,
            Some(pb::agent_server_message::Message::ExecServerMessage(_))
        )));
        let completion = result[0].completion.as_ref().unwrap();
        assert!(matches!(
            completion.tool_call().tool,
            Some(pb::tool_call::Tool::TaskToolCall(_))
        ));
        let error = completion.result();
        assert!(error.is_error);
        assert!(error
            .content
            .contains(if cloud { "cloud" } else { "disabled" }));
    }
}

#[tokio::test]
async fn task_validation_reports_errors_on_the_original_card_without_dispatch() {
    let runtime = CursorToolRuntime::default();
    let dispatcher = ToolDispatcher::new(runtime.clone());
    let mut malformed = call("bad-json", "Task");
    malformed.argument_error = Some("invalid JSON".into());
    let mut invalid = fork("worker");
    invalid.arguments["environment"] = json!("invalid");
    let mut number = fork("worker");
    number.arguments["resume"] = json!(1234);
    let mut array = fork("worker");
    array.arguments["resume"] = json!(["worker"]);
    for (invocation, expected) in [
        (malformed, "invalid JSON"),
        (invalid, "unknown Task environment"),
        (number, "Task resume ID"),
        (array, "Task resume ID"),
        (fork(" \u{feff}\t"), "Task resume ID"),
    ] {
        let dispatched = dispatcher
            .start_batch(
                std::slice::from_ref(&invocation),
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
                &exec_context(),
            )
            .await
            .unwrap();
        assert!(runtime.running_exec_ids().await.is_empty());
        assert!(dispatched[0].messages.is_empty());
        let done = dispatched[0].completion.as_ref().unwrap();
        assert_eq!(done.result().call_id, invocation.call_id);
        assert!(done.result().is_error && done.result().content.contains(expected));
        let Some(pb::tool_call::Tool::TaskToolCall(card)) = &done.tool_call().tool else {
            panic!("expected the original Task card")
        };
        let Some(pb::task_result::Result::Error(error)) = &card.result.as_ref().unwrap().result
        else {
            panic!("missing task error")
        };
        assert_eq!(error.error, done.result().content);
    }
}

#[tokio::test]
async fn blank_background_agent_ids_cannot_be_reported_as_waitable() {
    for resume in ["self", "worker"] {
        let runtime = CursorToolRuntime::default();
        let id = runtime
            .reserve_exec(&fork(resume), &exec_context())
            .await
            .unwrap();
        let response = pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::SubagentResult(
                pb::SubagentResult {
                    result: Some(pb::subagent_result::Result::Success(pb::SubagentSuccess {
                        agent_id: " \t ".into(),
                        ..Default::default()
                    })),
                },
            )),
            ..Default::default()
        };
        let codec::ClientExecEvent::Completed(done) =
            codec::client_event(&response, &runtime).await.unwrap()
        else {
            panic!("missing Task result")
        };
        assert!(done.result().is_error, "{}", done.result().content);
        assert!(done.result().content.contains("missing agent_id"));
    }
}

#[tokio::test]
async fn self_fork_returns_new_child_id_for_follow_up() {
    let pending = CursorToolRuntime::default();
    let id = pending
        .reserve_exec(&fork(" Self "), &exec_context())
        .await
        .unwrap();
    let event = codec::client_event(
        &pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::SubagentResult(
                pb::SubagentResult {
                    result: Some(pb::subagent_result::Result::Success(pb::SubagentSuccess {
                        agent_id: "new-child".into(),
                        final_message: Some("Done".into()),
                        ..Default::default()
                    })),
                },
            )),
            ..Default::default()
        },
        &pending,
    )
    .await
    .unwrap();
    let codec::ClientExecEvent::Completed(completion) = event else {
        panic!("expected completed Task")
    };
    assert_eq!(
        completion.result().content,
        "Subagent name: Review\nSubagent ID: new-child\n\nDone"
    );
}
