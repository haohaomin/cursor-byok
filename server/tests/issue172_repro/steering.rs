//! Live steering must retain the output already delivered to the client.
use super::*;
use cursor_server::{model::ConversationId, store::Store};

#[tokio::test]
async fn user_message_preserves_partial_output_across_live_steering_and_reopen() {
    exercise(false).await;
}

#[tokio::test]
async fn injected_context_preserves_partial_output_across_live_steering_and_reopen() {
    exercise(true).await;
}

fn steering(injected: bool) -> pb::AgentClientMessage {
    let user_message = Some(pb::UserMessage {
        text: "Continue using the marker already printed.".into(),
        message_id: "steering-user".into(),
        mode: pb::AgentMode::Agent as i32,
        ..Default::default()
    });
    let action = if injected {
        pb::conversation_action::Action::InjectContextAction(pb::InjectContextAction {
            injection_id: "steering-injection".into(),
            expected_run_id: "first-run".into(),
            payload: Some(pb::inject_context_action::Payload::UserContext(
                pb::UserContextInjection {
                    user_message,
                    request_context: Some(Default::default()),
                },
            )),
        })
    } else {
        pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
            user_message,
            ..Default::default()
        })
    };
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(
            pb::ConversationAction {
                action: Some(action),
                ..Default::default()
            },
        )),
    }
}

fn registry(store: Store, provider: &fake_provider::FakeProvider) -> TransportRegistry {
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    )
}

async fn exercise(injected: bool) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_and_read());
    provider.push_events_then_pending(vec![
        ModelEvent::Start {
            model_call_id: "before-steering".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("VISIBLE_BEFORE_STEERING_172".into()),
    ]);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "after-steering".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("STEERING_FINISHED_172".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut steered = false;
    let mut executions = 0;
    let mut finished = false;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                executions += 1;
                assert_eq!(executions, 1, "completed Read must not execute again");
                send(&handle, &mut seq, read_result(exec.id)).await;
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::TextDelta(delta)) = update.message {
                    if delta.text.contains("VISIBLE_BEFORE_STEERING_172") && !steered {
                        // Trigger only after the client actually receives the marker.
                        send(&handle, &mut seq, steering(injected)).await;
                        steered = true;
                    }
                    finished |= delta.text.contains("STEERING_FINISHED_172");
                }
            }
            _ => {}
        }
    }
    assert!(steered && finished);
    assert_eq!(executions, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    assert!(requests[2].history.starts_with(&requests[1].history));
    assert_eq!(
        requests[2].prompt.instructions,
        requests[1].prompt.instructions
    );
    let history = serde_json::to_string(&requests[2].history).unwrap();
    for marker in [
        "COMPLETED_TEXT_172",
        "READ_RESULT_172",
        "VISIBLE_BEFORE_STEERING_172",
    ] {
        assert_eq!(
            history.matches(marker).count(),
            1,
            "missing or repeated {marker}"
        );
    }
    let marker_position = history.find("VISIBLE_BEFORE_STEERING_172").unwrap();
    let instruction_position = history
        .find("Continue using the marker already printed.")
        .unwrap();
    assert!(marker_position < instruction_position);
    assert_eq!(
        history
            .matches("Continue using the marker already printed.")
            .count(),
        1
    );
    let conversation = ConversationId::new("conversation");
    let committed = store.load_current_messages(&conversation).await.unwrap();
    assert_eq!(
        serde_json::to_string(&committed)
            .unwrap()
            .matches("VISIBLE_BEFORE_STEERING_172")
            .count(),
        1
    );
    first.shutdown().await;
    drop(output);
    drop(handle);
    drop(first);
    drop(store);

    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        reopened.load_current_messages(&conversation).await.unwrap(),
        committed
    );
    let resumed = registry(reopened, &provider);
    for attempt in 0..2 {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: format!("resume-{attempt}"),
            },
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let id = format!("resume-{attempt}");
        let handle = resumed.get_or_create(&id).await.unwrap();
        let mut output = handle.subscribe();
        let mut request = resume_request(pb::ConversationStateStructure::default());
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
            unreachable!()
        };
        run.run_id = Some(id);
        run.conversation_state = None;
        let mut seq = 0;
        send(&handle, &mut seq, request).await;
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                assert_eq!(payload.as_ref(), b"{}");
                break;
            }
            match pb::AgentServerMessage::decode(payload).unwrap().message {
                Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                    acknowledge(&handle, &mut seq, kv.id).await
                }
                Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                    panic!("completed tool executed on resume")
                }
                _ => {}
            }
        }
        let requests = provider.requests();
        assert_eq!(requests.len(), attempt + 4);
        let previous = &requests[attempt + 2];
        let current = &requests[attempt + 3];
        assert!(current.history.starts_with(&previous.history));
        assert_eq!(current.prompt.instructions, previous.prompt.instructions);
        let history = serde_json::to_string(&current.history).unwrap();
        for marker in [
            "COMPLETED_TEXT_172",
            "READ_RESULT_172",
            "VISIBLE_BEFORE_STEERING_172",
            "STEERING_FINISHED_172",
        ] {
            assert_eq!(
                history.matches(marker).count(),
                1,
                "missing or repeated {marker} after resume"
            );
        }
    }
    resumed.shutdown().await;
}
