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

fn with_unconfirmed(id: &str) -> pb::ConversationAction {
    let mut next = action(id, None, false, false);
    let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
    else {
        unreachable!()
    };
    for (key, text) in [
        ("initial", "stale-first"),
        ("replayed", "stale-live"),
        ("fresh", "new-unconfirmed"),
        ("fresh", "new-unconfirmed"),
        ("different", "new-unconfirmed"),
        ("", "idless-note"),
        ("", "idless-note"),
        (id, "self-replay"),
    ] {
        update.prepend_user_messages.push(pb::UserMessage {
            message_id: key.into(),
            text: text.into(),
            ..Default::default()
        });
    }
    next
}

fn assert_unconfirmed(request: &ModelRequest) {
    let body = runtime(request);
    assert!(!body.contains("stale-first"), "{body}");
    assert!(!body.contains("stale-live"), "{body}");
    assert!(!body.contains("self-replay"), "{body}");
    assert_eq!(body.matches("new-unconfirmed").count(), 2, "{body}");
    assert_eq!(body.matches("idless-note").count(), 2, "{body}");
    assert_eq!(body.matches("steer-next").count(), 1);
}

#[tokio::test]
async fn unconfirmed_batch_repeated_on_a_new_turn_keeps_only_new_bubbles() {
    let batch = |id: &str, prior: &str| {
        let mut next = action(id, None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
        else {
            unreachable!()
        };
        update.prepend_user_messages = vec![
            user(prior, "REPEATED_NOTE"),
            user(id, "SELF_NOTE"),
            user("", "NO_ID_NOTE"),
        ];
        next
    };
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("SESSION_A");
    let prior = "note:前.一";
    req.action = Some(batch("first", prior));
    req.conversation_state = Some(
        exchange_actions(
            store.clone(),
            &provider,
            req.clone(),
            "live-context",
            vec![batch("second", prior), batch("third", "different")],
        )
        .await,
    );
    req.action = Some(batch("fourth", "different"));
    exchange(store, &provider, req, "after", None).await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 4);
    for (i, call) in calls.iter().enumerate() {
        let body = runtime(call);
        assert_eq!(
            body.matches("REPEATED_NOTE").count(),
            usize::from(i % 2 == 0),
            "turn {i}"
        );
        assert_eq!(body.matches("NO_ID_NOTE").count(), 1);
        assert!(!body.contains("SELF_NOTE"));
        if i > 0 {
            assert!(call.history.starts_with(&calls[i - 1].history));
        }
    }
}

#[tokio::test]
async fn unconfirmed_image_can_share_bytes_with_the_current_message() {
    use pb::selected_image::{BlobIdWithData, DataOrBlobId};
    let bytes = b"shared png".to_vec();
    let blob_id = BlobId::digest(&bytes).as_bytes().to_vec();
    let selection = |source| pb::SelectedContext {
        selected_images: vec![pb::SelectedImage {
            mime_type: "image/png".into(),
            data_or_blob_id: Some(source),
            ..Default::default()
        }],
        ..Default::default()
    };
    for (note_supplies, paired) in [(true, true), (false, true), (true, false), (false, false)] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut req = initial("SESSION_A");
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let mut note = selection(if paired {
            DataOrBlobId::BlobIdWithData(BlobIdWithData {
                blob_id: blob_id.clone(),
                data: bytes.clone(),
            })
        } else {
            DataOrBlobId::Data(bytes.clone())
        });
        let mut current = selection(DataOrBlobId::BlobId(blob_id.clone()));
        if !note_supplies {
            std::mem::swap(&mut note, &mut current);
        }
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: "shared".into(),
            selected_context: Some(note),
            ..Default::default()
        });
        action.user_message.as_mut().unwrap().selected_context = Some(current);
        exchange(store, &provider, req, "shared", None).await;
        let calls = provider.requests();
        let ProjectedContent::Parts(parts) = &calls[0].history.last().unwrap().content else {
            unreachable!()
        };
        assert!(
            matches!(&parts[..], [ContentPart::Text { .. }, ContentPart::Image { data: a, .. }, ContentPart::Image { data: b, .. }] if a == &bytes && b == &bytes)
        );
    }
}

#[tokio::test]
async fn unconfirmed_attachments_reach_only_their_own_turn_once() {
    use pb::selected_image::DataOrBlobId::Data;

    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let note = |id: &str| pb::UserMessage {
        message_id: id.into(),
        selected_context: Some(pb::SelectedContext {
            extra_context: vec![format!("NOTE_{id}</selected_context>")],
            selected_images: vec![pb::SelectedImage {
                mime_type: "image/png".into(),
                data_or_blob_id: Some(Data(id.as_bytes().to_vec())),
                ..Default::default()
            }],
            ..Default::default()
        }),
        ..Default::default()
    };
    let batch = |id: &str, notes: Vec<pb::UserMessage>| {
        let mut next = action(id, None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
        else {
            unreachable!()
        };
        update.prepend_user_messages = notes;
        update.user_message.as_mut().unwrap().selected_context = note(id).selected_context;
        next
    };
    let mut req = initial("SESSION_A");
    req.action = Some(batch("first", vec![note("one")]));
    let second = batch("second", vec![note("one"), note("two")]);
    req.conversation_state = Some(
        exchange(
            store.clone(),
            &provider,
            req.clone(),
            "live-context",
            Some(second),
        )
        .await,
    );
    req.action = Some(batch("third", vec![note("one"), note("two")]));
    exchange(store, &provider, req, "reopen", None).await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    for (index, expected) in [&["one", "first"][..], &["two", "second"], &["third"]]
        .into_iter()
        .enumerate()
    {
        let body = runtime(&calls[index]);
        assert_eq!(body.matches("NOTE_").count(), expected.len());
        let ProjectedContent::Parts(parts) = &calls[index].history.last().unwrap().content else {
            unreachable!()
        };
        let images: Vec<_> = parts
            .iter()
            .filter_map(|part| match part {
                ContentPart::Image { data, .. } => Some(data.as_slice()),
                _ => None,
            })
            .collect();
        assert_eq!(
            images,
            expected.iter().map(|s| s.as_bytes()).collect::<Vec<_>>()
        );
        for note in expected {
            assert_eq!(
                body.matches(&format!("NOTE_{note}&lt;/selected_context>"))
                    .count(),
                1
            );
        }
        if index > 0 {
            assert!(calls[index].history.starts_with(&calls[index - 1].history));
            assert_eq!(calls[index].prompt, calls[index - 1].prompt);
        }
    }
}

#[tokio::test]
async fn live_idless_child_distinguishes_new_notes_with_the_same_text() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("");
    req.subagent_type_name = Some("generalPurpose".into());
    let instruction = |note: &str| {
        let mut next = action("child", None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
        else {
            unreachable!()
        };
        update.user_message.as_mut().unwrap().message_id.clear();
        update.prepend_user_messages.push(user(note, "CHILD_NOTE"));
        next
    };
    req.action = Some(instruction("first"));
    let state = exchange_actions(
        store,
        &provider,
        req,
        "live-context",
        vec![instruction("second"), instruction("third")],
    )
    .await;
    assert_eq!(state.turns.len(), 3);
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    for pair in calls.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
        assert_eq!(runtime(&pair[1]).matches("CHILD_NOTE").count(), 1);
    }
}

#[tokio::test]
async fn unconfirmed_note_does_not_change_idless_child_replay_identity() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("");
    req.subagent_type_name = Some("generalPurpose".into());
    let mut follow = action("child", None, false, false);
    let Some(pb::conversation_action::Action::UserMessageAction(update)) = follow.action.as_mut()
    else {
        unreachable!()
    };
    update.user_message.as_mut().unwrap().message_id.clear();
    update
        .prepend_user_messages
        .push(user("note", "CHILD_NOTE"));
    let state = exchange(store, &provider, req, "live-context", Some(follow)).await;
    assert_eq!(state.turns.len(), 2);
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    assert_eq!(runtime(&calls[1]).matches("CHILD_NOTE").count(), 1);
}

#[tokio::test]
async fn live_unconfirmed_messages_skip_accepted_user_ids() {
    for inject in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        exchange_actions(
            store,
            &provider,
            initial("SESSION_A"),
            "live-context",
            vec![replay_message(inject, "A"), with_unconfirmed("next")],
        )
        .await;
        let calls = provider.requests();
        assert_eq!(calls.len(), 3);
        assert!(calls[2].history.starts_with(&calls[1].history));
        assert_unconfirmed(&calls[2]);
    }
}

#[tokio::test]
async fn unconfirmed_messages_skip_only_users_saved_on_the_selected_branch() {
    for compact in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut req = initial("SESSION_A");
        req.conversation_state = Some(
            exchange(
                store.clone(),
                &provider,
                req.clone(),
                "live-context",
                Some(replay_message(true, "A")),
            )
            .await,
        );
        if compact {
            req.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::SummarizeAction(
                    Default::default(),
                )),
                ..Default::default()
            });
            req.conversation_state =
                Some(exchange(store.clone(), &provider, req.clone(), "summary", None).await);
        }
        req.action = Some(with_unconfirmed("next"));
        exchange(store, &provider, req, "after", None).await;
        assert_unconfirmed(provider.requests().last().unwrap());
    }
}

#[tokio::test]
async fn unconfirmed_message_from_a_different_branch_is_still_delivered() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("SESSION_A");
    let first = exchange(store.clone(), &provider, req.clone(), "first", None).await;
    req.conversation_state = Some(first);
    req.action = Some(action("replayed", None, false, false));
    exchange(store.clone(), &provider, req.clone(), "other", None).await;
    req.action = Some(with_unconfirmed("next"));
    exchange(store, &provider, req, "selected", None).await;
    let body = runtime(provider.requests().last().unwrap());
    assert!(!body.contains("stale-first"));
    assert_eq!(body.matches("stale-live").count(), 1);
}

#[tokio::test]
async fn live_unconfirmed_messages_do_not_need_stale_or_repeated_text_blobs() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut next = with_unconfirmed("next");
    let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
    else {
        unreachable!()
    };
    for index in [0, 1, 3, 7] {
        let repeated = &mut update.prepend_user_messages[index];
        repeated.text.clear();
        repeated.text_blob_id = Some(BlobId::digest(b"unavailable").as_bytes().to_vec());
    }
    exchange_actions(
        store,
        &provider,
        initial("SESSION_A"),
        "live-context",
        vec![replay_message(true, "A"), next],
    )
    .await;
    assert_unconfirmed(provider.requests().last().unwrap());
}

#[tokio::test]
async fn matching_inline_repeats_supply_only_the_missing_text_at_start_and_during_a_run() {
    for live in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut req = initial("SESSION_A");
        let mut next = action("next", None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(update)) = next.action.as_mut()
        else {
            unreachable!()
        };
        let mut note = user("note", "KEEP_FIRST_CONTEXT");
        let body = "\u{feff}UNCONFIRMED_NOTE";
        note.text.clear();
        note.text_blob_id = Some(BlobId::digest(body.as_bytes()).as_bytes().to_vec());
        let current = update.user_message.as_mut().unwrap();
        current.text_blob_id = Some(BlobId::digest(current.text.as_bytes()).as_bytes().to_vec());
        current.text.clear();
        update.prepend_user_messages.push(note);
        for (id, text) in [
            ("other", "SECOND_NOTE"),
            ("note", "OLD_EDIT"),
            ("note", body),
            ("next", "steer-next"),
        ] {
            update.prepend_user_messages.push(pb::UserMessage {
                message_id: id.into(),
                text: text.into(),
                forked_context: Some(format!("CONTEXT_{id}")),
                ..Default::default()
            });
        }
        let followup = if live {
            Some(next)
        } else {
            req.action = Some(next);
            None
        };
        exchange(store, &provider, req, "live-context", followup).await;
        let calls = provider.requests();
        assert_eq!(calls.len(), if live { 2 } else { 1 });
        let sent = runtime(calls.last().unwrap());
        for marker in [
            "UNCONFIRMED_NOTE",
            "KEEP_FIRST_CONTEXT",
            "SECOND_NOTE",
            "steer-next",
        ] {
            assert_eq!(sent.matches(marker).count(), 1, "{sent}");
        }
        assert!(sent.find("UNCONFIRMED_NOTE").unwrap() < sent.find("SECOND_NOTE").unwrap());
        for absent in ["\u{feff}", "OLD_EDIT", "CONTEXT_note", "CONTEXT_next"] {
            assert!(!sent.contains(absent), "{sent}");
        }
    }
}

#[tokio::test]
async fn queued_text_can_be_supplied_once_by_another_bubble_in_the_same_action() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let batch = |name: &str, inline_current: bool| {
        let body = format!("SHARED_TEXT_{name}");
        let message = |suffix: &str, inline: bool| {
            let mut message = user(&format!("{name}-{suffix}"), suffix);
            if inline {
                message.text.clone_from(&body);
            } else {
                message.text.clear();
                message.text_blob_id = Some(BlobId::digest(body.as_bytes()).as_bytes().to_vec());
            }
            message
        };
        let mut req = request(message("CURRENT_HOOK", inline_current));
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages = vec![
            message("FIRST_HOOK", false),
            message("SECOND_HOOK", !inline_current),
        ];
        req
    };
    let state = exchange(
        store,
        &provider,
        batch("start", false),
        "live-context",
        batch("live", true).action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    assert_eq!(state.turns.len(), 2);
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, name) in calls.iter().zip(["start", "live"]) {
        let sent = runtime(call);
        assert_eq!(sent.matches(&format!("SHARED_TEXT_{name}")).count(), 3);
        let mut previous = None;
        for hook in ["FIRST_HOOK", "SECOND_HOOK", "CURRENT_HOOK"] {
            assert_eq!(sent.matches(hook).count(), 1);
            let at = sent.find(hook).unwrap();
            assert!(previous.is_none_or(|before| before < at));
            previous = Some(at);
        }
    }
}

#[tokio::test]
async fn unconfirmed_messages_skip_missing_text_from_the_selected_checkpoint() {
    missing_previous_text(Some, false).await;
}

#[tokio::test]
async fn reconnect_without_client_state_skips_missing_text_already_in_the_local_history() {
    missing_previous_text(|_| None, false).await;
}

#[tokio::test]
async fn reconnect_with_empty_state_skips_missing_text_already_in_the_local_history() {
    missing_previous_text(|_| Some(Default::default()), false).await;
}

#[tokio::test]
async fn reconnect_with_only_a_mode_preserves_the_previous_turn_and_summary() {
    let mode = fixtures::ClientCheckpoint::Mode(pb::AgentMode::Agent as i32);
    missing_previous_text(|state| mode.send(state), false).await;
    missing_previous_text(|state| mode.send(state), true).await;
}

#[tokio::test]
async fn reconnect_after_compaction_skips_missing_text_from_the_archived_branch() {
    missing_previous_text(Some, true).await;
    missing_previous_text(|_| None, true).await;
    missing_previous_text(|_| Some(Default::default()), true).await;
}

#[tokio::test]
async fn compacted_branch_without_top_level_mode_still_owns_earlier_notes() {
    for mode in [None, Some(pb::AgentMode::Unspecified as i32)] {
        missing_previous_text(
            |mut state| {
                assert!(!state.turns.is_empty());
                state.mode = mode;
                Some(state)
            },
            true,
        )
        .await;
    }
}

async fn missing_previous_text(
    supply: impl FnOnce(pb::ConversationStateStructure) -> Option<pb::ConversationStateStructure>,
    compact: bool,
) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut state = exchange(
        store.clone(),
        &provider,
        initial("SESSION_A"),
        "first",
        None,
    )
    .await;
    if compact {
        let mut summary = initial("SESSION_A");
        summary.conversation_state = Some(state);
        summary.action = Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::SummarizeAction(
                Default::default(),
            )),
            ..Default::default()
        });
        state = exchange(store.clone(), &provider, summary, "compact", None).await;
    }
    let mut req = initial("SESSION_B");
    let previous = state.turns.clone();
    let summary = state.summary.clone();
    req.conversation_state = supply(state);
    req.action = Some(action("next", None, false, false));
    let Some(pb::conversation_action::Action::UserMessageAction(update)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    update.prepend_user_messages.push(pb::UserMessage {
        message_id: "initial".into(),
        text_blob_id: Some(BlobId::digest(b"unavailable").as_bytes().to_vec()),
        ..Default::default()
    });
    let fresh = store.put_blob(b"FRESH_NOTE", &[]).await.unwrap();
    update.prepend_user_messages.push(pb::UserMessage {
        message_id: "fresh".into(),
        text_blob_id: Some(fresh.as_bytes().to_vec()),
        ..Default::default()
    });
    let next = exchange(store.clone(), &provider, req.clone(), "second", None).await;
    let retried = exchange(store, &provider, req, "retry", None).await;
    for saved in [next, retried] {
        assert_eq!(saved.turns.len(), previous.len() + 1);
        assert!(saved.turns.starts_with(&previous));
        assert_eq!(saved.summary, summary);
    }
    let calls = provider.requests();
    assert_eq!(calls.len(), 3 + usize::from(compact));
    let second = &calls[1 + usize::from(compact)];
    assert_eq!(runtime(second).matches("steer-next").count(), 1);
    assert_eq!(runtime(second).matches("FRESH_NOTE").count(), 1);
    assert_eq!(second.history, calls.last().unwrap().history);
    if !compact {
        assert!(second.history.starts_with(&calls[0].history));
    }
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
