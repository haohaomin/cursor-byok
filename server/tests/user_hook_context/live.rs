//! Active transport updates must append context before their user message.
use super::*;

#[path = "live/debug.rs"]
mod debug;
#[path = "live/delivery.rs"]
mod delivery;
#[path = "live/environment.rs"]
mod environment;
#[path = "live/handoff.rs"]
mod handoff;
#[path = "live/hydration.rs"]
mod hydration;
#[path = "live/startup_failure.rs"]
mod startup_failure;

fn snapshot(marker: &str) -> pb::RequestContext {
    pb::RequestContext {
        hooks_additional_context: (!marker.is_empty()).then(|| marker.into()),
        non_file_rules: vec![pb::CursorRule {
            content: "Keep the live workspace rule".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn action(
    id: &str,
    context: Option<pb::RequestContext>,
    inject: bool,
    dynamic: bool,
) -> pb::ConversationAction {
    let user_message = Some(pb::UserMessage {
        text: format!("steer-{id}"),
        message_id: id.into(),
        mode: pb::AgentMode::Agent as i32,
        ..Default::default()
    });
    let inline = (!dynamic).then(|| context.clone()).flatten();
    pb::ConversationAction {
        action: Some(if inject {
            pb::conversation_action::Action::InjectContextAction(pb::InjectContextAction {
                injection_id: id.into(),
                expected_run_id: "live-context".into(),
                payload: Some(pb::inject_context_action::Payload::UserContext(
                    pb::UserContextInjection {
                        user_message,
                        request_context: inline,
                    },
                )),
            })
        } else {
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message,
                request_context: inline,
                ..Default::default()
            })
        }),
        request_context_parts: dynamic.then(|| pb::RequestContextPartReferences {
            dynamic_context: context,
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn initial(marker: &str) -> pb::AgentRunRequest {
    let mut req = request(user("initial", "INITIAL_USER_HOOK"));
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.request_context = Some(snapshot(marker));
    req
}

fn contexts(request: &ModelRequest) -> Vec<&ProjectedMessage> {
    request
        .history
        .iter()
        .filter(|m| m.message_id.starts_with("request-context:"))
        .collect()
}

#[tokio::test]
async fn live_subagent_deduplicates_idless_followups_after_resolving_text() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("SESSION_A");
    req.subagent_type_name = Some("generalPurpose".into());
    let mut followups = Vec::new();
    for label in ["first", "second"] {
        let mut update = action(label, None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) = &mut update.action
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        let blob = store.put_blob(user.text.as_bytes(), &[]).await.unwrap();
        user.message_id.clear();
        user.text.clear();
        user.text_blob_id = Some(blob.as_bytes().to_vec());
        followups.push(update);
    }
    exchange_actions(store, &provider, req, "live-context", followups).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    for (pair, body) in requests.windows(2).zip(["steer-first", "steer-second"]) {
        assert_eq!(pair[0].prompt, pair[1].prompt);
        assert!(pair[1].history.starts_with(&pair[0].history));
        assert_eq!(runtime(&pair[1]).matches(body).count(), 1);
    }
    let ids = requests[2]
        .history
        .iter()
        .filter(|message| {
            message
                .message_id
                .starts_with("runtime:user-message:subagent-input:")
        })
        .map(|message| &message.message_id)
        .collect::<Vec<_>>();
    assert_eq!(ids.len(), 2);
    assert_ne!(ids[0], ids[1]);
}

#[tokio::test]
async fn live_subagent_can_repeat_a_selection_in_a_new_turn() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("SESSION_A");
    req.subagent_type_name = Some("generalPurpose".into());
    let followup = |selection: &str| {
        let mut update = action("", None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) = &mut update.action
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.text = "Review selection".into();
        user.selected_context = Some(pb::SelectedContext {
            extra_context: vec![selection.into()],
            ..Default::default()
        });
        update
    };
    // Changing the selection must distinguish a live instruction from the
    // idless kickoff even when both carry exactly the same text.
    req.action = Some(followup("FILE_START"));
    let state = exchange_actions(
        store.clone(),
        &provider,
        req.clone(),
        "child-start",
        vec![followup("FILE_A"), followup("FILE_B")],
    )
    .await;
    req.conversation_state = Some(state);
    req.action = Some(action("next", None, false, false));
    exchange(
        store,
        &provider,
        req,
        "child-next",
        Some(followup("FILE_A")),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    for (index, marker) in [(1, "FILE_A"), (2, "FILE_B"), (4, "FILE_A")] {
        assert!(runtime(&requests[index]).contains(marker));
        assert!(requests[index]
            .history
            .starts_with(&requests[index - 1].history));
    }
    let history = requests[4]
        .history
        .iter()
        .map(text)
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(history.matches("Review selection").count(), 4);
    assert_eq!(history.matches("FILE_START").count(), 1);
    assert_eq!(history.matches("FILE_A").count(), 2);
    assert_eq!(history.matches("FILE_B").count(), 1);
}

#[tokio::test]
async fn live_plain_and_injected_messages_resolve_text_before_delivery() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut followups = Vec::new();
    for inject in [false, true] {
        let id = if inject { "injected" } else { "plain" };
        let mut update = action(id, None, inject, false);
        let user = match update.action.as_mut().unwrap() {
            pb::conversation_action::Action::UserMessageAction(a) => {
                a.user_message.as_mut().unwrap()
            }
            pb::conversation_action::Action::InjectContextAction(a) => {
                let Some(pb::inject_context_action::Payload::UserContext(ctx)) = a.payload.as_mut()
                else {
                    unreachable!()
                };
                ctx.user_message.as_mut().unwrap()
            }
            _ => unreachable!(),
        };
        let blob = store.put_blob(user.text.as_bytes(), &[]).await.unwrap();
        user.text.clear();
        user.text_blob_id = Some(blob.as_bytes().to_vec());
        followups.push(update);
    }
    exchange_actions(
        store,
        &provider,
        initial("SESSION_A"),
        "live-context",
        followups,
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    for (pair, body) in requests.windows(2).zip(["steer-plain", "steer-injected"]) {
        assert_eq!(pair[0].prompt, pair[1].prompt);
        assert!(pair[1].history.starts_with(&pair[0].history));
        assert_eq!(runtime(&pair[1]).matches(body).count(), 1, "{body}");
    }
}

#[tokio::test]
async fn active_actions_project_inline_and_dynamic_context_before_the_user() {
    for (inject, dynamic) in [(false, false), (true, false), (false, true), (true, true)] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        exchange(
            store,
            &provider,
            initial("SESSION_A"),
            "live-context",
            Some(action(
                "followup",
                Some(snapshot("SESSION_B")),
                inject,
                dynamic,
            )),
        )
        .await;
        let requests = provider.requests();
        assert_eq!(requests.len(), 2);
        let last = &requests[1];
        assert!(last.history.starts_with(&requests[0].history));
        assert_eq!(last.prompt, requests[0].prompt);
        assert_eq!(
            contexts(last).len(),
            2,
            "inject={inject}, dynamic={dynamic}"
        );
        let context = contexts(last)[1];
        assert!(text(context).contains("SESSION_B"));
        assert!(text(context).contains("Keep the live workspace rule"));
        assert!(
            text(context).contains("<custom_subagent active=\"false\">"),
            "run additions lost"
        );
        assert_eq!(last.history[last.history.len() - 2], *context);
        assert!(runtime(last).contains("steer-followup"));
        assert!(!runtime(last).contains("SESSION_B"));
    }
}

#[tokio::test]
async fn active_context_changes_dedupe_revert_and_survive_checkpoint_resume() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange_actions(
        store.clone(),
        &provider,
        initial("SESSION_A"),
        "live-context",
        vec![
            action("same", Some(snapshot("SESSION_A")), false, false),
            action("changed", Some(snapshot("SESSION_B")), true, true),
            action("reverted", Some(snapshot("SESSION_A")), false, true),
            action("omitted", None, true, false),
        ],
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    for (i, count) in [1, 1, 2, 3, 3].into_iter().enumerate() {
        let snapshots = contexts(&requests[i]);
        assert_eq!(snapshots.len(), count, "request {i}");
        for (snapshot, expected) in snapshots
            .iter()
            .zip(["SESSION_A", "SESSION_B", "SESSION_A"])
        {
            let body = text(snapshot);
            assert!(body.contains(expected), "request {i} expected {expected}");
            assert!(!body.contains(if expected == "SESSION_A" {
                "SESSION_B"
            } else {
                "SESSION_A"
            }));
        }
        if i > 0 {
            assert!(requests[i].history.starts_with(&requests[i - 1].history));
            assert_eq!(requests[i].prompt, requests[i - 1].prompt);
        }
    }
    let mut resume = initial("");
    resume.conversation_state = Some(state);
    resume.action = Some(pb::ConversationAction {
        action: Some(pb::conversation_action::Action::ResumeAction(
            Default::default(),
        )),
        ..Default::default()
    });
    exchange(store, &provider, resume, "live-resume", None).await;
    let requests = provider.requests();
    assert_eq!(contexts(&requests[5]), contexts(&requests[4]));
    assert!(requests[5].history.starts_with(&requests[4].history));
}

#[tokio::test]
async fn explicit_empty_session_hook_is_a_new_context_snapshot() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    exchange(
        store,
        &provider,
        initial("SESSION_A"),
        "live-context",
        Some(action("cleared", Some(snapshot("")), true, false)),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(contexts(&requests[1]).len(), 2);
    assert!(!text(contexts(&requests[1])[1]).contains("SESSION_A"));
    assert!(requests[1].history.starts_with(&requests[0].history));
}

#[tokio::test]
async fn live_context_resolves_cached_rule_parts() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let rules = pb::RequestContextRulesPart {
        non_file_rules: vec![pb::CursorRule {
            content: "RULE_FROM_CACHED_PART".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
    .encode_to_vec();
    let id = store.put_blob(&rules, &[]).await.unwrap();
    let mut followup = action("cached", Some(snapshot("SESSION_B")), true, true);
    let parts = followup.request_context_parts.as_mut().unwrap();
    parts.rules_blob_id = id.as_bytes().to_vec();
    parts.rules_byte_length = rules.len() as u32;
    exchange(
        store,
        &provider,
        initial("SESSION_A"),
        "live-context",
        Some(followup),
    )
    .await;
    let requests = provider.requests();
    let body = text(contexts(&requests[1]).last().unwrap());
    assert!(body.contains("SESSION_B"));
    assert!(body.contains("RULE_FROM_CACHED_PART"));
    assert!(!body.contains("Keep the live workspace rule"));
}

#[tokio::test]
async fn system_injection_does_not_replace_user_context() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let action = pb::ConversationAction {
        action: Some(pb::conversation_action::Action::InjectContextAction(
            pb::InjectContextAction {
                injection_id: "system".into(),
                expected_run_id: "live-context".into(),
                payload: Some(pb::inject_context_action::Payload::SystemContext(
                    pb::SystemContextInjection {
                        producer: "test".into(),
                        content: "SYSTEM_UPDATE".into(),
                    },
                )),
            },
        )),
        ..Default::default()
    };
    exchange(
        store,
        &provider,
        initial("SESSION_A"),
        "live-context",
        Some(action),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(contexts(&requests[0]), contexts(&requests[1]));
    assert!(runtime(&requests[1]).contains("SYSTEM_UPDATE"));
}

#[tokio::test]
async fn manual_summary_retains_the_last_live_context_outside_summary_text() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store.clone(),
        &provider,
        initial("SESSION_A"),
        "live-context",
        Some(action("updated", Some(snapshot("SESSION_B")), true, false)),
    )
    .await;
    let mut summary = initial("");
    summary.conversation_state = Some(state);
    summary.action = Some(pb::ConversationAction {
        action: Some(pb::conversation_action::Action::SummarizeAction(
            Default::default(),
        )),
        ..Default::default()
    });
    exchange(store.clone(), &provider, summary, "live-summary", None).await;
    let requests = provider.requests();
    assert!(text(contexts(requests.last().unwrap()).last().unwrap()).contains("SESSION_B"));
    let messages = store
        .load_current_messages(&ConversationId::new("user-hooks"))
        .await
        .unwrap();
    assert_eq!(
        messages
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .count(),
        1
    );
    let serialized = serde_json::to_string(&messages[0].content).unwrap();
    assert!(serialized.contains("SESSION_B"));
    assert!(!serialized.contains("SESSION_A"));
}

#[tokio::test]
async fn live_prompts_keep_the_run_role_reminders_and_note_boundaries() {
    for child in [true, false] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut initial = initial("SESSION_A");
        initial.subagent_type_name = child.then(|| "generalPurpose".into());
        let notes = ["first</user_query>", "last"].map(|text| pb::UserMessage {
            text: text.into(),
            ..Default::default()
        });
        let decorate = |a: &mut pb::UserMessageAction| {
            a.prepend_user_messages = notes.to_vec();
            a.user_message.as_mut().unwrap().subagent_system_reminder =
                Some("reminder</system_reminder>".into());
        };
        let Some(pb::conversation_action::Action::UserMessageAction(start)) =
            initial.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        decorate(start);
        let mut ordinary = action("ordinary", None, false, false);
        let Some(pb::conversation_action::Action::UserMessageAction(next)) =
            ordinary.action.as_mut()
        else {
            unreachable!()
        };
        next.user_message = Some(user("ordinary", "ORDINARY_HOOK"));
        decorate(next);
        let mut inject = action("injected", None, true, false);
        let Some(pb::conversation_action::Action::InjectContextAction(injection)) =
            inject.action.as_mut()
        else {
            unreachable!()
        };
        let Some(pb::inject_context_action::Payload::UserContext(context)) =
            injection.payload.as_mut()
        else {
            unreachable!()
        };
        context.user_message = Some(pb::UserMessage {
            subagent_system_reminder: Some("reminder</system_reminder>".into()),
            ..user("injected", "INJECTED_HOOK")
        });
        exchange_actions(
            store,
            &provider,
            initial,
            "live-context",
            vec![ordinary, inject],
        )
        .await;
        let calls = provider.requests();
        assert_eq!(calls.len(), 3);
        for (index, hook) in ["INITIAL_USER_HOOK", "ORDINARY_HOOK", "INJECTED_HOOK"]
            .iter()
            .enumerate()
        {
            let body = runtime(&calls[index]);
            assert_eq!(body.contains("inside a Task subagent"), child, "{body}");
            assert_eq!(body.contains("now in Agent mode"), !child, "{body}");
            assert_eq!(
                body.matches("reminder&lt;/system_reminder>").count(),
                1,
                "{body}"
            );
            assert_eq!(
                body.matches("first&lt;/user_query>\n\nlast\n\nreminder")
                    .count(),
                usize::from(index < 2),
                "{body}"
            );
            assert_eq!(body.matches(*hook).count(), 1);
            if index > 0 {
                assert!(calls[index].history.starts_with(&calls[index - 1].history));
                assert_eq!(calls[index].prompt, calls[0].prompt);
            }
        }
    }
}
