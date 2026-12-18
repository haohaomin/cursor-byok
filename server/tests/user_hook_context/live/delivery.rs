//! A retry must reconcile durable delivery; an ended target must reject a late injection.
use super::*;

#[derive(Clone, Copy)]
enum Case {
    RepeatInjection,
    AfterSummary,
    ReplayDuringResume,
    InjectionThenUser,
    UserThenInjection,
    ReplayAfterEnd,
    Late,
}

fn replay_message(inject: bool, marker: &str) -> pb::ConversationAction {
    let mut msg = action("replayed", Some(snapshot(marker)), inject, false);
    if let Some(pb::conversation_action::Action::InjectContextAction(claim)) = msg.action.as_mut() {
        claim.injection_id = "ticket:42".into();
    }
    msg
}

#[tokio::test]
async fn replayed_live_input_is_acknowledged_without_restarting_the_model() {
    exercise(Case::RepeatInjection).await;
}

#[tokio::test]
async fn replay_of_an_injection_from_before_compaction_does_not_interrupt_the_new_run() {
    exercise(Case::AfterSummary).await;
}

#[tokio::test]
async fn replay_during_resume_preparation_acknowledges_the_saved_injection() {
    exercise(Case::ReplayDuringResume).await;
}

#[tokio::test]
async fn ordinary_replay_of_saved_injection_preserves_the_active_model() {
    exercise(Case::InjectionThenUser).await;
}

#[tokio::test]
async fn injected_replay_of_saved_user_preserves_the_active_model() {
    exercise(Case::UserThenInjection).await;
}

#[tokio::test]
async fn ordinary_replay_of_saved_injection_after_turn_end_does_not_start_a_run() {
    exercise(Case::ReplayAfterEnd).await;
}

#[tokio::test]
async fn injection_after_turn_end_is_explicitly_rejected() {
    exercise(Case::Late).await;
}

async fn exercise(case: Case) {
    let after_end = matches!(case, Case::ReplayAfterEnd);
    let compacted = matches!(case, Case::AfterSummary);
    let replay = !matches!(case, Case::Late | Case::ReplayAfterEnd);
    let original_inject = !matches!(case, Case::UserThenInjection);
    let during_resume = matches!(case, Case::ReplayDuringResume);
    let retry_inject = !matches!(case, Case::InjectionThenUser | Case::ReplayDuringResume);
    let (_dir, store) = fixtures::temp_store().await;
    let mut req = initial("SESSION_A");
    if replay || after_end {
        let prior = FakeProvider::default();
        req.conversation_state = Some(
            exchange(
                store.clone(),
                &prior,
                initial("SESSION_A"),
                "live-context",
                Some(replay_message(original_inject, "SESSION_A")),
            )
            .await,
        );
        if compacted {
            req.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::SummarizeAction(
                    Default::default(),
                )),
                ..Default::default()
            });
            let summary = exchange(store.clone(), &prior, req.clone(), "summarize", None).await;
            assert_eq!(summary.summary_archives.len(), 1);
            req.conversation_state = Some(summary);
        }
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
        let gate = provider.push_gated(response.clone());
        provider.push(response);
        Some(gate)
    } else {
        provider.push(response.clone());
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
    // Hold the follow-up behind sequence zero until both actions can be released together.
    if during_resume {
        let mut next = 1;
        hydration::send(
            &handle,
            &mut next,
            pb::agent_client_message::Message::ConversationAction(replay_message(
                false,
                "SESSION_B",
            )),
        )
        .await;
    }
    let mut seqno = 0;
    hydration::send(
        &handle,
        &mut seqno,
        pb::agent_client_message::Message::RunRequest(req),
    )
    .await;
    seqno += i64::from(during_resume);
    let mut sent = during_resume;
    let mut appended = Vec::new();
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
                pb::agent_client_message::Message::ConversationAction(replay_message(
                    retry_inject,
                    "SESSION_B",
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
                            pb::agent_client_message::Message::ConversationAction(if after_end {
                                replay_message(false, "SESSION_B")
                            } else {
                                action("too-late", Some(snapshot("SESSION_B")), true, false)
                            }),
                        )
                        .await;
                        sent = true;
                    }
                    Some(pb::interaction_update::Message::UserMessageAppended(event)) => {
                        appended.push(event.user_message.unwrap().message_id);
                    }
                    Some(pb::interaction_update::Message::ContextInjectionState(update)) => {
                        match update.state.and_then(|s| s.state) {
                            Some(pb::context_injection_state::State::Delivered(_)) => {
                                assert_eq!(
                                    update.injection_id,
                                    if retry_inject {
                                        "ticket:42"
                                    } else {
                                        "user-message:replayed"
                                    }
                                );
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
    assert_eq!(delivered, usize::from(replay));
    assert_eq!(rejected, usize::from(matches!(case, Case::Late)));
    assert_eq!(
        provider.requests().len(),
        1,
        "duplicate or rejected input must not restart the model"
    );
    if after_end || !retry_inject {
        assert_eq!(
            appended,
            ["replayed"],
            "ordinary message needs one confirmation"
        );
    } else {
        assert!(
            appended.is_empty(),
            "injection must not announce a new turn"
        );
    }
    let original = if original_inject {
        "inject-context:ticket:42"
    } else {
        "user-message:replayed"
    };
    let history = store
        .load_current_messages(&ConversationId::new("user-hooks"))
        .await
        .unwrap();
    assert_eq!(
        history
            .iter()
            .filter(|m| m.runtime_event_id.as_deref() == Some(original))
            .count(),
        usize::from((replay || after_end) && !compacted)
    );
    assert_eq!(
        serde_json::to_string(&history)
            .unwrap()
            .matches("steer-replayed")
            .count(),
        usize::from((replay || after_end) && !compacted)
    );
    assert!(!serde_json::to_string(&history)
        .unwrap()
        .contains("SESSION_B"));
}
