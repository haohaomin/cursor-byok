//! Inspect the wire format independently of the server's generated turn types.
use super::*;
use cursor_server::store::{BlobId, Store};

#[derive(Clone, PartialEq, Message)]
struct Turn {
    #[prost(message, optional, tag = "1")]
    agent: Option<AgentTurn>,
}

#[derive(Clone, PartialEq, Message)]
struct AgentTurn {
    #[prost(bytes = "vec", repeated, tag = "2")]
    steps: Vec<Vec<u8>>,
    #[prost(message, repeated, tag = "8")]
    dispatches: Vec<Dispatch>,
}

#[derive(Clone, PartialEq, Message)]
struct Dispatch {
    #[prost(uint32, tag = "1")]
    step_index: u32,
    #[prost(string, tag = "2")]
    tool_call_id: String,
    #[prost(int32, tag = "3")]
    tool: i32,
    #[prost(bool, tag = "4")]
    backgrounded: bool,
}

async fn blob(store: &Store, id: &[u8]) -> Vec<u8> {
    store
        .get_blob(&BlobId::from_bytes(id).unwrap())
        .await
        .unwrap()
        .unwrap()
}

async fn reopened_task_turn() -> (tempfile::TempDir, Store, pb::ConversationStateStructure) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    for id in ["foreground", "background", "failed"] {
        let mut response = tool_response(
            id,
            "Task",
            &serde_json::json!({
                "description": "Inspect protocol",
                "prompt": "Inspect the protocol",
                "subagent_type": "generalPurpose",
                "run_in_background": id != "foreground"
            })
            .to_string(),
        );
        response.splice(
            1..1,
            [
                ModelEvent::TextStart,
                ModelEvent::TextDelta(format!("Before {id}")),
                ModelEvent::TextEnd,
            ],
        );
        provider.push(response);
    }
    provider.push(text_response("done"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("dispatch").await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(client_run_for("dispatch", "dispatch-conversation")),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    for name in ["foreground", "background", "failed"] {
        let id = wait_for_exec(&handle, &mut output, &mut seqno, "Task").await;
        let result = if name == "failed" {
            pb::subagent_result::Result::Error(pb::SubagentError {
                error: "failed to start".into(),
                ..Default::default()
            })
        } else {
            pb::subagent_result::Result::Success(pb::SubagentSuccess {
                agent_id: format!("child-{name}"),
                ..Default::default()
            })
        };
        let message = pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id,
                    message: Some(pb::exec_client_message::Message::SubagentResult(
                        pb::SubagentResult {
                            result: Some(result),
                        },
                    )),
                    ..Default::default()
                },
            )),
        };
        handle
            .command(TransportCommand::Append {
                seqno,
                message: Box::new(message),
            })
            .await
            .unwrap();
        seqno += 1;
    }
    let state = drain_successfully(&handle, &mut output, &mut seqno)
        .await
        .unwrap();
    assert_eq!(state.turns.len(), 1);
    assert_eq!(state.subagent_runs_by_parent_tool_call_id.len(), 1);
    let run = &state.subagent_runs_by_parent_tool_call_id["background"];
    assert_eq!(run.subagent_id.as_deref(), Some("child-background"));
    assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
    drop((handle, registry, output));
    store.pool().close().await;
    let url = format!("sqlite://{}", directory.path().join("test.db").display());
    let store = Store::connect(&url).await.unwrap();
    assert!(state.subagent_states.contains_key("child-background"));
    (directory, store, state)
}

#[tokio::test]
async fn next_user_turn_recovers_background_task_when_client_omits_checkpoint() {
    let (_directory, store, state) = reopened_task_turn().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("continued"));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let mut request = client_run_for("next", "dispatch-conversation");
    let Some(pb::agent_client_message::Message::RunRequest(run)) = request.message.as_mut() else {
        unreachable!()
    };
    assert!(run.conversation_state.is_none());
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        run.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.message_id = "next-user".into();
    user.text = "continue".into();
    let next = run_to_end(&registry, "next", request).await;
    assert_eq!(provider.requests().len(), 1);
    assert_eq!(next.turns.len(), 2);
    assert_eq!(next.turns.first(), state.turns.first());
    assert_eq!(
        next.subagent_runs_by_parent_tool_call_id,
        state.subagent_runs_by_parent_tool_call_id
    );
    assert_eq!(next.subagent_states, state.subagent_states);

    // A later record-only notification must update the restored task without
    // waking the parent or losing the original turn and its dispatch index.
    let mut notice = client_run_for("finished", "dispatch-conversation");
    let Some(pb::agent_client_message::Message::RunRequest(run)) = notice.message.as_mut() else {
        unreachable!()
    };
    run.action.as_mut().unwrap().action = Some(
        pb::conversation_action::Action::BackgroundTaskCompletionAction(
            pb::BackgroundTaskCompletionAction {
                completions: vec![pb::BackgroundTaskCompletion {
                    task_id: "child-background".into(),
                    subagent_id: Some("child-background".into()),
                    tool_call_id: Some("background".into()),
                    title: "Inspect protocol".into(),
                    kind: pb::BackgroundTaskKind::Subagent as i32,
                    status: pb::BackgroundTaskStatus::Success as i32,
                    reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
                    record_only: true,
                    ..Default::default()
                }],
                ..Default::default()
            },
        ),
    );
    let finished = run_to_end(&registry, "finished", notice).await;
    assert_eq!(finished.turns, next.turns);
    assert_eq!(finished.subagent_states, next.subagent_states);
    assert_eq!(
        finished.subagent_runs_by_parent_tool_call_id["background"].status,
        pb::SubagentRunStatus::Success as i32
    );
    assert_eq!(provider.requests().len(), 1);
}

#[tokio::test]
async fn task_placeholders_link_to_their_steps_and_background_run_after_reopen() {
    let (_directory, store, state) = reopened_task_turn().await;
    let bytes = blob(&store, &state.turns[0]).await;
    let turn = Turn::decode(bytes.as_slice()).unwrap().agent.unwrap();
    assert_eq!(turn.steps.len(), 7);
    assert_eq!(turn.dispatches.len(), 3);
    for (dispatch, (index, id, backgrounded)) in turn.dispatches.iter().zip([
        (1, "foreground", false),
        (3, "background", true),
        (5, "failed", false),
    ]) {
        assert_eq!(dispatch.step_index, index);
        assert_eq!(dispatch.tool_call_id, id);
        assert_eq!(dispatch.tool, 1);
        assert_eq!(dispatch.backgrounded, backgrounded);
        let bytes = blob(&store, &turn.steps[index as usize]).await;
        let step = pb::ConversationStep::decode(bytes.as_slice()).unwrap();
        assert!(
            matches!(step.message, Some(pb::conversation_step::Message::ToolCall(call))
            if call.tool_call_id.as_deref() == Some(id) && matches!(call.tool, Some(pb::tool_call::Tool::TaskToolCall(_))))
        );
    }
}
