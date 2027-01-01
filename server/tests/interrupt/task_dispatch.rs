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

fn task_result(id: u32, result: pb::subagent_result::Result) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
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
    }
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
        let message = task_result(id, result);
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

fn multitask_action() -> pb::ConversationAction {
    pb::ConversationAction {
        action: Some(pb::conversation_action::Action::UserMessageAction(
            pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    message_id: "switch-to-multi".into(),
                    text: "Start multitasking".into(),
                    mode: pb::AgentMode::Multitask as i32,
                    is_simulated_msg: Some(true),
                    simulated_msg_reason: Some(pb::SimulatedMsgReason::Multitask as i32),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
        ..Default::default()
    }
}

#[tokio::test]
async fn multitask_preview_closes_on_rejection_or_a_new_message_before_execution() {
    use pb::{agent_server_message::Message as Server, interaction_update::Message as Update};
    for reject in [true, false] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        let mut events = tool_response(
            "preview",
            "Task",
            r#"{"description":"Calculate A","prompt":"37*19","run_in_background":true}"#,
        );
        events.truncate(3); // No text, ToolCallEnd or Done.
        if reject {
            let mut stream: Vec<_> = events.into_iter().map(Ok).collect();
            stream.push(Err(cursor_server::Error::ProviderRefusal(
                "filtered".into(),
            )));
            provider.push_results(stream);
        } else {
            provider.push_events_then_pending(events);
            provider.push(text_response("new answer"));
        }
        let registry = TransportRegistry::new(
            store,
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let handle = registry.get_or_create("preview").await.unwrap();
        let mut output = handle.subscribe();
        let mut start = client_run_for("preview", "multitask-preview");
        let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut start.message
        else {
            unreachable!()
        };
        request.action = Some(multitask_action());
        queued::append(&handle, 0, start).await;
        let mut seq = 1;
        let mut seen = false;
        let mut closed = 0;
        loop {
            let frame = tokio::time::timeout(std::time::Duration::from_secs(10), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                assert_eq!(end.get("error").is_some(), reject);
                break;
            }
            acknowledge_kv(&handle, &mut seq, &frame).await;
            match pb::AgentServerMessage::decode(payload).unwrap().message {
                Some(Server::ExecServerMessage(_)) => panic!("preview must not dispatch a worker"),
                Some(Server::InteractionUpdate(update)) => match update.message {
                    Some(Update::PartialToolCall(card)) if !seen => {
                        assert_eq!(card.call_id, "preview");
                        seen = true;
                        if !reject {
                            queued::append(&handle, seq, queued::follow_up("next")).await;
                            seq += 1;
                        }
                    }
                    Some(Update::ToolCallCompleted(done)) => {
                        assert!(seen);
                        assert_eq!(done.call_id, "preview");
                        let Some(pb::tool_call::Tool::TaskToolCall(task)) =
                            done.tool_call.unwrap().tool
                        else {
                            panic!("expected a Task error on the original card");
                        };
                        assert!(matches!(
                            task.result.unwrap().result,
                            Some(pb::task_result::Result::Error(_))
                        ));
                        closed += 1;
                    }
                    _ => {}
                },
                _ => {}
            }
        }
        assert_eq!(closed, 1);
        assert_eq!(provider.requests().len(), if reject { 1 } else { 2 });
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn live_multitask_switch_replayed_during_dispatch_starts_one_worker() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(tool_response("pending", "Read", r#"{"path":"/tmp/a"}"#));
    provider.push(tool_response(
        "worker",
        "Task",
        r#"{"description":"Review","prompt":"Inspect the file","run_in_background":true}"#,
    ));
    provider.push(text_response("Worker started"));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("live").await.unwrap();
    let mut output = handle.subscribe();
    queued::append(&handle, 0, client_run_for("live", "switch-in-flight")).await;
    let mut seq = 1;
    let read = wait_for_exec(&handle, &mut output, &mut seq, "Read").await;
    let switch = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(
            multitask_action(),
        )),
    };
    queued::append(&handle, seq, switch.clone()).await;
    seq += 1;
    let worker = wait_for_exec(&handle, &mut output, &mut seq, "Task").await;
    // The switch already took effect. Neither the late read nor the duplicate
    // delivery should interrupt the new Task or open another user turn.
    queued::append(&handle, seq, read_success(read)).await;
    queued::append(&handle, seq + 1, switch).await;
    let receipt = task_result(
        worker,
        pb::subagent_result::Result::Success(pb::SubagentSuccess {
            agent_id: "worker-live".into(),
            background_reason: pb::SubagentBackgroundReason::AgentRequest as i32,
            ..Default::default()
        }),
    );
    queued::append(&handle, seq + 2, receipt).await;
    seq += 3;
    let state = drain_successfully(&handle, &mut output, &mut seq)
        .await
        .unwrap();
    assert_eq!(state.mode, Some(pb::AgentMode::Multitask as i32));
    assert_eq!(state.turns.len(), 2);
    assert_eq!(state.subagent_runs_by_parent_tool_call_id.len(), 1);
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["worker"]
            .subagent_id
            .as_deref(),
        Some("worker-live")
    );
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert!(calls
        .windows(2)
        .all(|pair| pair[1].history.starts_with(&pair[0].history)));
    let history = serde_json::to_string(&calls[2].history).unwrap();
    assert_eq!(history.matches("Start multitasking").count(), 1);
    assert!(history.contains("Tool execution was interrupted by a newer user message."));
    registry.shutdown().await;
}

#[tokio::test]
async fn multitask_switch_dispatches_two_workers_and_accepts_reverse_order_receipts() {
    const MODEL: &str = "xm-5000-1017";
    const CHAT: &str = "multitask-switch";
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    provider.push(text_response("ready"));
    let previous = run_to_end(
        &registry,
        "first",
        client_run_for_model("first", CHAT, MODEL),
    )
    .await;
    let mut events = vec![ModelEvent::Start {
        model_call_id: "tasks".into(),
    }];
    for (index, call_id) in ["one", "two"].into_iter().enumerate() {
        let args = serde_json::json!({
            "description":call_id, "prompt":format!("Check {call_id}"), "run_in_background":true
        });
        events.extend([
            ModelEvent::ToolCallStart {
                index,
                call_id: call_id.into(),
                name: "Task".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index,
                delta: args.to_string(),
            },
            ModelEvent::ToolCallEnd { index },
        ]);
    }
    events.push(ModelEvent::Done(FinishReason::ToolUse));
    provider.push(events);
    provider.push(text_response("Both started"));
    let mut start = client_run_for_model_with_state("switch", CHAT, MODEL, Some(previous.clone()));
    let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut start.message else {
        unreachable!()
    };
    request.action = Some(multitask_action());
    let handle = registry.get_or_create("switch").await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(start),
        })
        .await
        .unwrap();
    let mut seq = 1;
    let mut workers = Vec::new();
    while workers.len() < 2 {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(
            flags & connect::END_STREAM_FLAG,
            0,
            "{}",
            String::from_utf8_lossy(&payload)
        );
        if let Some(pb::agent_server_message::Message::ExecServerMessage(pb::ExecServerMessage {
            id,
            message: Some(pb::exec_server_message::Message::SubagentArgs(args)),
            ..
        })) = pb::AgentServerMessage::decode(payload).unwrap().message
        {
            assert_eq!(args.run_in_background, Some(true));
            assert_eq!(args.model_id, MODEL);
            assert_eq!(args.parent_conversation_id.as_deref(), Some(CHAT));
            workers.push((id, args));
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    for (id, args) in workers.iter().rev() {
        let message = task_result(
            *id,
            pb::subagent_result::Result::Success(pb::SubagentSuccess {
                agent_id: format!("worker-{}", args.tool_call_id),
                background_reason: pb::SubagentBackgroundReason::AgentRequest as i32,
                ..Default::default()
            }),
        );
        handle
            .command(TransportCommand::Append {
                seqno: seq,
                message: Box::new(message),
            })
            .await
            .unwrap();
        seq += 1;
    }
    let state = drain_successfully(&handle, &mut output, &mut seq)
        .await
        .unwrap();
    assert!(state.turns.starts_with(&previous.turns));
    assert_eq!(state.mode, Some(pb::AgentMode::Multitask as i32));
    assert_eq!(state.subagent_runs_by_parent_tool_call_id.len(), 2);
    for key in ["one", "two"] {
        let run = &state.subagent_runs_by_parent_tool_call_id[key];
        assert_eq!(run.subagent_id, Some(format!("worker-{key}")));
    }
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert!(calls
        .windows(2)
        .all(|pair| pair[1].history.starts_with(&pair[0].history)));
    // The built-in mode change lives in the new user turn, not the system prefix.
    assert_eq!(calls[0].prompt.instructions, calls[1].prompt.instructions);
    let history = serde_json::to_string(&calls[1].history).unwrap();
    assert!(history.contains("The user has engaged **Multitask Mode**"));
    assert!(history.contains("Start multitasking"));
    assert!(
        workers
            .iter()
            .all(|(_, args)| args.subagent_type == "generalPurpose"),
        "unnamed desktop worker"
    );
    registry.shutdown().await;
}
