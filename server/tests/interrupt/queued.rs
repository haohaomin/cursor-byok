//! Same-transport queued input must survive the gap before a RunHandle is installed.
use super::*;

use cursor_server::cursor::TransportHandle;

fn registry(
    store: &cursor_server::store::Store,
) -> (TransportRegistry, fake_provider::FakeProvider) {
    let provider = fake_provider::FakeProvider::default();
    for text in ["first answer", "next answer", "last answer"] {
        provider.push(text_response(text));
    }
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    (registry, provider)
}

pub(super) async fn append(handle: &TransportHandle, seqno: i64, message: pb::AgentClientMessage) {
    handle
        .command(TransportCommand::Append {
            seqno,
            message: Box::new(message),
        })
        .await
        .unwrap();
}

async fn finish(
    handle: &TransportHandle,
    output: &mut tokio::sync::mpsc::UnboundedReceiver<Bytes>,
    mut seqno: i64,
) -> Vec<String> {
    let mut appended = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(7), output.recv())
            .await
            .unwrap()
            .expect("stream closed before final response");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(
                payload.as_ref(),
                b"{}",
                "{}",
                String::from_utf8_lossy(&payload)
            );
            return appended;
        }
        if let Some(pb::agent_server_message::Message::InteractionUpdate(update)) =
            pb::AgentServerMessage::decode(payload).unwrap().message
        {
            if let Some(pb::interaction_update::Message::UserMessageAppended(event)) =
                update.message
            {
                appended.push(event.user_message.unwrap().message_id);
            }
        }
        acknowledge_kv(handle, &mut seqno, &frame).await;
    }
}

pub(super) fn follow_up(id: &str) -> pb::AgentClientMessage {
    let mut message = runtime_user_message();
    let Some(pb::agent_client_message::Message::ConversationAction(action)) = &mut message.message
    else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) = &mut action.action
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.message_id = id.into();
    user.text = id.into();
    message
}

#[tokio::test]
async fn preparation_failure_rejects_each_queued_input_once() {
    rejected_while_preparing(false).await;
}

#[tokio::test]
async fn rejected_preparation_input_can_be_retried_on_the_replacement() {
    rejected_while_preparing(true).await;
}

async fn rejected_while_preparing(replace: bool) {
    use pb::agent_client_message::Message;
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("preparing").await.unwrap();
    let mut output = handle.subscribe();
    let mut initial = client_run_for("preparing", "missing-blob");
    let Some(Message::RunRequest(request)) = &mut initial.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        &mut request.action.as_mut().unwrap().action
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.text.clear();
    user.text_blob_id = Some(vec![1; 32]);
    append(&handle, 0, initial).await;
    let mut rejected = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .expect("missing terminal frame");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert!(!replace, "replacement closed before retrying the input");
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(end["error"]["code"], "invalid_argument");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::GetBlobArgs(_))
                ));
                let missing = pb::AgentClientMessage {
                    message: Some(Message::KvClientMessage(pb::KvClientMessage {
                        id: kv.id,
                        message: Some(pb::kv_client_message::Message::GetBlobResult(
                            Default::default(),
                        )),
                    })),
                };
                let reply = if replace {
                    client_run_for("replacement", "missing-blob")
                } else {
                    missing
                };
                let follow = follow_up("early");
                let inject = runtime_injection_for("early-ticket", "preparing");
                for (index, input) in [follow.clone(), inject.clone(), follow, inject, reply]
                    .into_iter()
                    .enumerate()
                {
                    append(&handle, index as i64 + 1, input).await;
                }
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ContextInjectionState(update)) =
                    update.message
                {
                    assert!(matches!(
                        update.state.and_then(|s| s.state),
                        Some(pb::context_injection_state::State::Rejected(_))
                    ));
                    rejected.push(update.injection_id);
                    if replace && rejected.len() == 2 {
                        append(&handle, 6, follow_up("early")).await;
                        assert_eq!(finish(&handle, &mut output, 7).await, ["early"]);
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    assert_eq!(rejected, ["user-message:early", "early-ticket"]);
    assert_eq!(provider.requests().is_empty(), !replace);
    registry.shutdown().await;
}

#[tokio::test]
async fn queued_input_during_initial_preparation_preserves_the_original_user() {
    burst(false).await;
}

#[tokio::test]
async fn consecutive_actions_after_turn_end_keep_both_queued_inputs() {
    burst(true).await;
}

async fn burst(after_turn: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("queue-burst").await.unwrap();
    let mut output = handle.subscribe();
    let mut initial = client_run_for("queue-burst", "burst");
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut initial.message else {
        unreachable!()
    };
    let Some(pb::agent_client_message::Message::ConversationAction(action)) =
        follow_up("burst-initial").message
    else {
        unreachable!()
    };
    run.action = Some(action);
    let mut seqno = 0;
    let first = if after_turn {
        append(&handle, 0, initial).await;
        seqno += 1;
        wait_for_turn_ended(&handle, &mut output, &mut seqno).await;
        assert_transport_remains_open(&handle, &mut output, &mut seqno).await;
        follow_up("burst-middle")
    } else {
        initial
    };
    // Fill a gap so both inputs and a replay are released by a single OrderedInbox::push,
    // before the newly spawned preparation task can run on this current-thread test.
    append(&handle, seqno + 2, follow_up("burst-final")).await;
    append(&handle, seqno + 1, follow_up("burst-final")).await;
    append(&handle, seqno, first).await;
    let appended = finish(&handle, &mut output, seqno + 3).await;
    if after_turn {
        assert_eq!(appended, ["burst-middle", "burst-final"]);
    } else {
        assert_eq!(appended, ["burst-final"]);
    }
    let requests = provider.requests();
    let stored = store
        .load_current_messages(&ConversationId::new("burst"))
        .await
        .unwrap();
    let stored = cursor_server::model::project_messages(&stored).unwrap();
    for (source, history) in [
        ("provider", &requests.last().unwrap().history),
        ("checkpoint", &stored),
    ] {
        let inputs: Vec<_> = history
            .iter()
            .flat_map(|m| {
                let body = serde_json::to_string(&m.content).unwrap();
                ["burst-initial", "burst-middle", "burst-final"]
                    .into_iter()
                    .filter(move |key| body.contains(key))
            })
            .collect();
        let expected = if after_turn {
            vec!["burst-initial", "burst-middle", "burst-final"]
        } else {
            vec!["burst-initial", "burst-final"]
        };
        assert_eq!(inputs, expected, "{source}");
    }
    if after_turn {
        assert!(requests
            .last()
            .unwrap()
            .history
            .starts_with(&requests[0].history));
    }
}

#[tokio::test]
async fn fresh_follow_up_during_resume_preparation_keeps_the_resume_context() {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let first = registry.get_or_create("prior").await.unwrap();
    let mut output = first.subscribe();
    append(&first, 0, client_run_for("prior", "resume-burst")).await;
    let mut seqno = 1;
    wait_for_turn_ended(&first, &mut output, &mut seqno).await;

    let handle = registry.get_or_create("resumed").await.unwrap();
    let mut output = handle.subscribe();
    let mut request = client_run_for("resumed", "resume-burst");
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.action = Some(pb::ConversationAction {
        action: Some(pb::conversation_action::Action::ResumeAction(
            pb::ResumeAction {
                request_context: Some(pb::RequestContext {
                    hooks_additional_context: Some("RESUME_ONLY_CONTEXT".into()),
                    ..Default::default()
                }),
            },
        )),
        ..Default::default()
    });
    append(&handle, 2, follow_up("resume-follow-up")).await;
    append(&handle, 1, follow_up("resume-follow-up")).await;
    append(&handle, 0, request).await;
    let appended = finish(&handle, &mut output, 3).await;
    let requests = provider.requests();
    let last = &requests.last().unwrap().history;
    assert!(last.starts_with(&requests[0].history));
    let history = serde_json::to_string(last).unwrap();
    assert!(
        history.contains("RESUME_ONLY_CONTEXT"),
        "lost the ResumeAction"
    );
    assert!(history.contains("<resume>"));
    assert!(history.contains("resume-follow-up"));
    assert_eq!(appended, ["resume-follow-up"]);
}

// Release all commands in a single actor step before the Run can start.
#[tokio::test]
async fn cancelled_preparation_cannot_be_revived_by_a_queued_action() {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("cancel-burst").await.unwrap();
    let mut output = handle.subscribe();
    for (seqno, message) in [
        (2, runtime_user_message()),
        (1, runtime_cancel_action()),
        (0, client_run_for("cancel-burst", "cancel-burst")),
    ] {
        append(&handle, seqno, message).await;
    }
    let frame = tokio::time::timeout(std::time::Duration::from_secs(3), output.recv())
        .await
        .expect("cancellation must finish the transport")
        .unwrap();
    let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    assert_ne!(flags & connect::END_STREAM_FLAG, 0);
    let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
    assert_eq!(end["error"]["code"], "canceled");
    assert!(provider.requests().is_empty());
}

#[tokio::test]
async fn replay_during_preparation_confirms_the_original_after_save() {
    replay_initial(false).await;
}

#[tokio::test]
async fn replay_during_preparation_is_not_confirmed_if_the_turn_cannot_be_saved() {
    replay_initial(true).await;
}

async fn replay_initial(fail_save: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("initial-replay").await.unwrap();
    let mut output = handle.subscribe();
    if fail_save {
        sqlx::query(
            "CREATE TRIGGER reject_turn BEFORE INSERT ON cursor_checkpoints
             BEGIN SELECT RAISE(ABORT, 'turn not saved'); END",
        )
        .execute(store.pool())
        .await
        .unwrap();
    }
    append(&handle, 2, follow_up("cancel-user")).await;
    append(&handle, 1, follow_up("cancel-user")).await;
    append(
        &handle,
        0,
        client_run_for("initial-replay", "initial-replay"),
    )
    .await;
    if fail_save {
        let mut seq = 3;
        loop {
            let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                assert!(String::from_utf8_lossy(&payload).contains("turn not saved"));
                break;
            }
            if let Some(pb::agent_server_message::Message::InteractionUpdate(update)) =
                pb::AgentServerMessage::decode(payload).unwrap().message
            {
                assert!(!matches!(
                    update.message,
                    Some(pb::interaction_update::Message::UserMessageAppended(_))
                ));
            }
            acknowledge_kv(&handle, &mut seq, &frame).await;
        }
        assert!(provider.requests().is_empty());
    } else {
        assert_eq!(finish(&handle, &mut output, 3).await, ["cancel-user"]);
        assert_eq!(provider.requests().len(), 1);
    }
}

#[tokio::test]
async fn replayed_user_action_after_turn_end_does_not_repeat_model_work() {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("replay-burst").await.unwrap();
    let mut output = handle.subscribe();
    let mut seqno = 0;
    for message in [
        client_run_for("replay-burst", "replay-burst"),
        runtime_user_message(),
    ] {
        append(&handle, seqno, message).await;
        seqno += 1;
        wait_for_turn_ended(&handle, &mut output, &mut seqno).await;
        assert_transport_remains_open(&handle, &mut output, &mut seqno).await;
    }
    assert_eq!(provider.requests().len(), 2);
    append(&handle, seqno, runtime_user_message()).await;
    assert_eq!(
        finish(&handle, &mut output, seqno + 1).await,
        ["queued-user"]
    );
    assert_eq!(provider.requests().len(), 2);
}

#[tokio::test]
async fn replay_after_append_and_again_after_turn_end_only_repeats_the_receipt() {
    let (_directory, store) = fixtures::temp_store().await;
    let (registry, provider) = registry(&store);
    let handle = registry.get_or_create("receipts").await.unwrap();
    let mut output = handle.subscribe();
    append(&handle, 0, client_run_for("receipts", "receipts")).await;
    let mut seq = 1;
    wait_for_turn_ended(&handle, &mut output, &mut seq).await;
    append(&handle, seq, runtime_user_message()).await;
    seq += 1;
    let mut receipts = 0;
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0);
        if let Some(pb::agent_server_message::Message::InteractionUpdate(update)) =
            pb::AgentServerMessage::decode(payload).unwrap().message
        {
            match update.message {
                Some(pb::interaction_update::Message::UserMessageAppended(event)) => {
                    assert_eq!(event.user_message.unwrap().message_id, "queued-user");
                    receipts += 1;
                    if receipts == 1 {
                        // Retry before acknowledging even the first blob of the new turn.
                        assert_delivered_turn_saved(&store, "receipts", "queued-user").await;
                        append(&handle, seq + 1, runtime_user_message()).await;
                        append(&handle, seq, runtime_user_message()).await;
                        seq += 2;
                    }
                }
                Some(pb::interaction_update::Message::TurnEnded(_)) => break,
                _ => {}
            }
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    assert_eq!(receipts, 2);
    append(&handle, seq, runtime_user_message()).await;
    assert_eq!(finish(&handle, &mut output, seq + 1).await, ["queued-user"]);
    assert_eq!(provider.requests().len(), 2);
}

// Cursor can send the same user input through both action variants. The
// injection still needs its own acknowledgement, even when it arrived second.
#[tokio::test]
async fn ordinary_replay_after_injection_keeps_one_turn() {
    mixed_actions(true).await;
}

#[tokio::test]
async fn injection_replay_after_ordinary_message_waits_for_delivery() {
    mixed_actions(false).await;
}

async fn mixed_actions(injected_first: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(tool_response("read", "Read", r#"{"path":"/client/input"}"#));
    provider.push(text_response("continued"));
    provider.push(text_response("unexpected extra reply"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("mixed").await.unwrap();
    let mut output = handle.subscribe();
    append(&handle, 0, client_run_for("mixed", "mixed")).await;
    let mut seq = 1;
    wait_for_exec(&handle, &mut output, &mut seq, "Read").await;
    let mut user = runtime_user_message();
    let Some(pb::agent_client_message::Message::ConversationAction(action)) = &mut user.message
    else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) = &mut action.action
    else {
        unreachable!()
    };
    let message = action.user_message.as_mut().unwrap();
    message.message_id = "injected-user".into();
    message.text = "injected follow-up".into();
    let inject = runtime_injection_for("claim", "mixed");
    let (first, second) = if injected_first {
        (inject, user)
    } else {
        (user, inject)
    };
    append(&handle, seq + 2, second.clone()).await;
    append(&handle, seq + 1, second).await;
    append(&handle, seq, first).await;
    seq += 3;
    let mut turns = Vec::new();
    let mut users = Vec::new();
    let mut delivered = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                turns = state.turns
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::UserMessageAppended(event)) => {
                        users.push(event.user_message.unwrap().turn_steer);
                    }
                    Some(pb::interaction_update::Message::ContextInjectionState(update)) => {
                        if let Some(pb::context_injection_state::State::Delivered(_)) =
                            update.state.and_then(|state| state.state)
                        {
                            delivered.push(update.injection_id);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    assert_eq!(users, [injected_first.then_some(true)]);
    assert_eq!(turns.len(), 2);
    if injected_first {
        assert_eq!(delivered, ["claim"]);
    } else {
        assert_eq!(delivered, ["user-message:injected-user", "claim"]);
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    let messages = store
        .load_current_messages(&ConversationId::new("mixed"))
        .await
        .unwrap();
    let messages = cursor_server::model::project_messages(&messages).unwrap();
    for history in [&requests[1].history, &messages] {
        assert_eq!(
            serde_json::to_string(history)
                .unwrap()
                .matches("injected follow-up")
                .count(),
            1
        );
    }
}
