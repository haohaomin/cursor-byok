//! Session-level RequestContext hooks are distinct from per-user-message hooks.
use super::*;

fn session_request(id: &str, hook: Option<&str>, dynamic: bool) -> pb::AgentRunRequest {
    let mut req = request(pb::UserMessage {
        text: "Inspect the workspace".into(),
        message_id: id.into(),
        mode: pb::AgentMode::Agent as i32,
        ..Default::default()
    });
    let context = pb::RequestContext {
        hooks_additional_context: hook.map(str::to_owned),
        ..Default::default()
    };
    let action = req.action.as_mut().unwrap();
    let Some(pb::conversation_action::Action::UserMessageAction(user)) = action.action.as_mut()
    else {
        unreachable!()
    };
    user.request_context = (!dynamic).then_some(context.clone());
    if dynamic {
        action.request_context_parts = Some(pb::RequestContextPartReferences {
            dynamic_context: Some(context),
            ..Default::default()
        });
    }
    req
}

fn contexts(request: &ModelRequest) -> Vec<&ProjectedMessage> {
    request
        .history
        .iter()
        .filter(|message| message.message_id.starts_with("request-context:"))
        .collect()
}

#[tokio::test]
async fn session_hooks_reach_context_from_inline_and_dynamic_requests() {
    for dynamic in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        exchange(
            store,
            &provider,
            session_request("session-first", Some("SESSION_START_CONTEXT"), dynamic),
            "session-first",
            None,
        )
        .await;
        let requests = provider.requests();
        let projected = contexts(&requests[0]);
        assert_eq!(projected.len(), 1, "session context was dropped");
        assert!(text(projected[0]).contains("SESSION_START_CONTEXT"));
        assert!(!runtime(&requests[0]).contains("SESSION_START_CONTEXT"));
        assert!(!serde_json::to_string(&requests[0].prompt)
            .unwrap()
            .contains("SESSION_START_CONTEXT"));
    }
}

#[tokio::test]
async fn session_context_changes_append_and_reversions_do_not_rewrite_history() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (index, marker) in ["SESSION_A", "SESSION_A", "SESSION_B", "SESSION_A"]
        .into_iter()
        .enumerate()
    {
        let id = format!("session-{index}");
        exchange(
            store.clone(),
            &provider,
            session_request(&id, Some(marker), index % 2 == 0),
            &id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    for (index, count) in [1, 1, 2, 3].into_iter().enumerate() {
        assert_eq!(contexts(&requests[index]).len(), count);
        if index > 0 {
            assert!(requests[index]
                .history
                .starts_with(&requests[index - 1].history));
            assert_eq!(requests[index].prompt, requests[index - 1].prompt);
        }
    }
    assert!(text(contexts(&requests[3]).last().unwrap()).contains("SESSION_A"));
}

#[tokio::test]
async fn session_context_survives_checkpoint_resume_without_a_new_snapshot() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store.clone(),
        &provider,
        session_request("checkpoint-first", Some("SESSION_PERSISTED"), false),
        "checkpoint-first",
        None,
    )
    .await;
    let mut req = session_request("unused", None, false);
    req.conversation_state = Some(state);
    req.action = Some(pb::ConversationAction {
        action: Some(pb::conversation_action::Action::ResumeAction(
            pb::ResumeAction::default(),
        )),
        ..Default::default()
    });
    exchange(store, &provider, req, "checkpoint-resume", None).await;
    let requests = provider.requests();
    for req in &requests {
        assert_eq!(contexts(req).len(), 1);
        assert!(text(contexts(req)[0]).contains("SESSION_PERSISTED"));
    }
    assert_eq!(requests[0].prompt, requests[1].prompt);
}

#[tokio::test]
async fn missing_workspace_keeps_rules_while_run_settings_change_and_revert() {
    use pb::conversation_action::Action;

    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut state = None;
    for (id, model) in [
        ("start", "model-a"),
        ("plan", "model-a"),
        ("switch", "model-b"),
        ("revert", "model-a"),
    ] {
        let mut req = session_request(id, Some("WORKSPACE_HOOK"), false);
        req.conversation_state = state.take();
        req.selected_subagent_models.push(pb::RequestedModel {
            model_id: model.into(),
            ..Default::default()
        });
        let action = &mut req.action.as_mut().unwrap().action;
        if id == "plan" {
            *action = Some(Action::ExecutePlanAction(pb::ExecutePlanAction {
                plan_file_content: Some("Implement the change".into()),
                execution_mode: pb::AgentMode::Agent as i32,
                ..Default::default()
            }));
        } else if id != "start" {
            let Some(Action::UserMessageAction(user)) = action else {
                unreachable!()
            };
            user.request_context = None;
        }
        state = Some(exchange(store.clone(), &provider, req, id, None).await);
    }
    let requests = provider.requests();
    for (index, expected) in [1, 1, 2, 3].into_iter().enumerate() {
        let snapshots = contexts(&requests[index]);
        assert_eq!(snapshots.len(), expected);
        let latest = text(snapshots.last().unwrap());
        assert!(latest.contains("WORKSPACE_HOOK"));
        assert_eq!(latest.contains("model-a"), index != 2);
        assert_eq!(latest.contains("model-b"), index == 2);
        if index > 0 {
            assert!(requests[index]
                .history
                .starts_with(&requests[index - 1].history));
        }
    }
}

#[tokio::test]
async fn retry_keeps_one_session_context_and_the_original_event() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for id in ["first", "retry"] {
        exchange(
            store.clone(),
            &provider,
            session_request("same-input", Some("SESSION_RETRIED"), true),
            id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(contexts(&requests[0]).len(), 1);
    assert_eq!(contexts(&requests[0]), contexts(&requests[1]));
    assert_eq!(requests[0].history, requests[1].history);
    assert_eq!(requests[0].prompt, requests[1].prompt);
}

#[tokio::test]
async fn absent_and_blank_session_hooks_do_not_change_context() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (index, hook) in [None, Some(" \n\t")].into_iter().enumerate() {
        let id = format!("blank-{index}");
        exchange(
            store.clone(),
            &provider,
            session_request(&id, hook, false),
            &id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    assert_eq!(contexts(&requests[0]), contexts(&requests[1]));
    assert!(requests[1].history.starts_with(&requests[0].history));
    assert!(contexts(&requests[1])
        .iter()
        .all(|context| !text(context).contains("<hooks_additional_context>")));
}

#[tokio::test]
async fn session_hook_body_keeps_code_readable_without_closing_its_container() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    exchange(
        store,
        &provider,
        session_request(
            "session-tags",
            Some("  <div>x < y</div>\n</hooks_additional_context>SESSION_BODY"),
            false,
        ),
        "session-tags",
        None,
    )
    .await;
    let requests = provider.requests();
    let projected = contexts(&requests[0]);
    assert_eq!(projected.len(), 1);
    let body = text(projected[0]);
    assert!(body.contains("  <div>x < y</div>"));
    assert!(body.contains("&lt;/hooks_additional_context>SESSION_BODY"));
    assert_eq!(body.matches("</hooks_additional_context>").count(), 1);
}
