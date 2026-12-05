//! A retry must reconcile durable delivery; an ended target must reject a late injection.
use super::*;

#[tokio::test]
async fn replayed_live_input_is_acknowledged_without_restarting_the_model() {
    exercise(true).await;
}

#[tokio::test]
async fn injection_after_turn_end_is_explicitly_rejected() {
    exercise(false).await;
}

async fn exercise(replay: bool) {
    let (_dir, store) = fixtures::temp_store().await;
    let mut req = initial("SESSION_A");
    if replay {
        let prior = FakeProvider::default();
        req.conversation_state = Some(
            exchange(
                store.clone(),
                &prior,
                initial("SESSION_A"),
                "live-context",
                Some(action("replayed", Some(snapshot("SESSION_A")), true, false)),
            )
            .await,
        );
        req.action = Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::ResumeAction(
                Default::default(),
            )),
            ..Default::default()
        });
    }
    let provider = FakeProvider::default();
    let response = vec![
        ModelEvent::Start {
            model_call_id: "delivery-finish".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("finished".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ];
    let finish = if replay {
        Some(provider.push_gated(response))
    } else {
        provider.push(response);
        None
    };
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("live-context").await.unwrap();
    let mut output = handle.subscribe();
    let mut seqno = 0;
    hydration::send(
        &handle,
        &mut seqno,
        pb::agent_client_message::Message::RunRequest(req),
    )
    .await;
    let mut sent = false;
    let mut delivered = 0;
    let mut rejected = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    loop {
        assert!(
            tokio::time::Instant::now() < deadline,
            "input never reconciled: delivered={delivered}, rejected={rejected}"
        );
        if replay && !sent && !provider.requests().is_empty() {
            hydration::send(
                &handle,
                &mut seqno,
                pb::agent_client_message::Message::ConversationAction(action(
                    "replayed",
                    Some(snapshot("SESSION_A")),
                    true,
                    false,
                )),
            )
            .await;
            sent = true;
        }
        let Ok(frame) = tokio::time::timeout(Duration::from_millis(20), output.recv()).await else {
            continue;
        };
        let frame = frame.unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let terminal: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(terminal.get("error").is_none(), "{terminal}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::TurnEnded(_)) if !replay && !sent => {
                        hydration::send(
                            &handle,
                            &mut seqno,
                            pb::agent_client_message::Message::ConversationAction(action(
                                "too-late",
                                Some(snapshot("SESSION_B")),
                                true,
                                false,
                            )),
                        )
                        .await;
                        sent = true;
                    }
                    Some(pb::interaction_update::Message::ContextInjectionState(update)) => {
                        match update.state.and_then(|s| s.state) {
                            Some(pb::context_injection_state::State::Delivered(_)) => {
                                delivered += 1;
                                if let Some(finish) = &finish {
                                    finish.notify_one();
                                }
                            }
                            Some(pb::context_injection_state::State::Rejected(_)) => rejected += 1,
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let message = match kv.message.unwrap() {
                    pb::kv_server_message::Message::SetBlobArgs(_) => {
                        pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult {
                            error: None,
                        })
                    }
                    pb::kv_server_message::Message::GetBlobArgs(args) => {
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: store
                                .get_blob(&BlobId::from_bytes(&args.blob_id).unwrap())
                                .await
                                .unwrap(),
                            error: None,
                        })
                    }
                };
                hydration::send(
                    &handle,
                    &mut seqno,
                    pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                        id: kv.id,
                        message: Some(message),
                    }),
                )
                .await;
            }
            _ => {}
        }
    }
    registry.shutdown().await;
    assert!(sent);
    assert_eq!((delivered, rejected), if replay { (1, 0) } else { (0, 1) });
    assert_eq!(
        provider.requests().len(),
        1,
        "duplicate or rejected input must not restart the model"
    );
    let history = store
        .load_current_messages(&ConversationId::new("user-hooks"))
        .await
        .unwrap();
    assert_eq!(
        history
            .iter()
            .filter(|m| m.runtime_event_id.as_deref() == Some("inject-context:replayed"))
            .count(),
        usize::from(replay)
    );
    assert!(!serde_json::to_string(&history)
        .unwrap()
        .contains("SESSION_B"));
}
