//! Debug logging snapshots through both live user-message delivery paths.
use super::*;

fn with_mode(mut action: pb::ConversationAction, mode: pb::AgentMode) -> pb::ConversationAction {
    let user = match action.action.as_mut().unwrap() {
        pb::conversation_action::Action::UserMessageAction(action) => {
            action.user_message.as_mut().unwrap()
        }
        pb::conversation_action::Action::InjectContextAction(action) => {
            let Some(pb::inject_context_action::Payload::UserContext(context)) =
                action.payload.as_mut()
            else {
                unreachable!()
            };
            context.user_message.as_mut().unwrap()
        }
        _ => unreachable!(),
    };
    user.mode = mode as i32;
    action
}

#[tokio::test]
async fn switching_into_debug_live_clears_the_old_endpoint_on_an_empty_snapshot() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let config = pb::RequestContext {
        debug_mode_config: Some(pb::DebugModeConfig {
            server_endpoint: "http://127.0.0.1:7784/ingest/old".into(),
            session_id: "old-session".into(),
            log_path: "/workspace/old.log".into(),
        }),
        ..Default::default()
    };
    let start = with_mode(
        action("enter", Some(config), false, false),
        pb::AgentMode::Debug,
    );
    let clear = with_mode(
        action("clear", Some(Default::default()), true, true),
        pb::AgentMode::Unspecified,
    );
    let exit = action("exit", Some(Default::default()), false, false);
    let state = exchange_actions(
        store,
        &provider,
        initial(""),
        "live-context",
        vec![start, clear, exit],
    )
    .await;
    assert_eq!(state.mode, Some(pb::AgentMode::Agent as i32));
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    for pair in requests.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
    let latest = |index: usize| text(contexts(&requests[index]).last().unwrap());
    assert!(latest(1).contains("old-session"));
    assert!(latest(2).contains("Earlier Debug-mode logging coordinates are cleared"));
    assert!(!latest(3).contains("<debug_mode_config>"));
}

#[tokio::test]
async fn leaving_debug_live_keeps_rules_but_retires_the_log() {
    for (inject, repeat) in [(true, true), (false, true), (true, false), (false, false)] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut configured = snapshot("new workspace");
        configured.debug_mode_config = Some(pb::DebugModeConfig {
            server_endpoint: "http://127.0.0.1:7784/ingest/old".into(),
            log_path: "/workspace/old.log".into(),
            session_id: "retired-session".into(),
        });
        let exit = repeat.then(|| configured.clone());
        let actions = vec![
            with_mode(
                action("configure", Some(configured), inject, true),
                pb::AgentMode::Debug,
            ),
            action("leave", exit, inject, repeat),
            with_mode(action("return", None, inject, false), pb::AgentMode::Debug),
        ];
        exchange_actions(
            store,
            &provider,
            initial("original workspace"),
            "live-context",
            actions,
        )
        .await;
        let requests = provider.requests();
        assert_eq!(requests.len(), 4);
        for i in 1..4 {
            assert!(requests[i].history.starts_with(&requests[i - 1].history));
            let snapshots = contexts(&requests[i]);
            assert_eq!(snapshots.len(), i + 1);
            let latest = text(snapshots.last().unwrap());
            assert!(latest.contains("new workspace"));
            assert!(latest.contains("Keep the live workspace rule"));
            assert_eq!(latest.contains("retired-session"), i == 1);
            assert_eq!(latest.contains("<debug_mode_config>"), i != 2);
            assert_eq!(
                latest.contains("Earlier Debug-mode logging coordinates are cleared"),
                i == 3
            );
        }
    }
}

#[tokio::test]
async fn live_debug_config_omission_clear_and_reversion_preserve_history() {
    for (inject, dynamic) in [(false, false), (true, false), (false, true), (true, true)] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let config = pb::DebugModeConfig {
            server_endpoint: "http://127.0.0.1:7784/ingest/live-debug".into(),
            log_path: "/isolated-workspace/.cursor/debug.log".into(),
            session_id: "live-debug-session".into(),
        };
        let configured = pb::RequestContext {
            debug_mode_config: Some(config.clone()),
            ..Default::default()
        };
        let mut req = request(user("initial", ""));
        let Some(pb::conversation_action::Action::UserMessageAction(initial)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        initial.user_message.as_mut().unwrap().mode = pb::AgentMode::Debug as i32;
        initial.request_context = Some(configured.clone());
        let actions = [
            ("omitted", None),
            ("cleared", Some(pb::RequestContext::default())),
            ("reverted", Some(configured)),
        ]
        .into_iter()
        .map(|(id, context)| {
            // Omitting the whole snapshot is different from supplying empty parts.
            let has_context = context.is_some();
            let action = action(id, context, inject, dynamic && has_context);
            with_mode(action, pb::AgentMode::Debug)
        })
        .collect();
        let state = exchange_actions(store, &provider, req, "live-context", actions).await;
        assert_eq!(state.mode, Some(pb::AgentMode::Debug as i32));
        let requests = provider.requests();
        assert_eq!(
            requests.len(),
            4,
            "each input, including retransmission, runs once"
        );
        for (index, expected) in [1, 1, 2, 3].into_iter().enumerate() {
            assert_eq!(contexts(&requests[index]).len(), expected);
            if index > 0 {
                assert!(requests[index]
                    .history
                    .starts_with(&requests[index - 1].history));
                assert_eq!(requests[index].prompt, requests[index - 1].prompt);
            }
        }
        let cleared = text(contexts(&requests[2]).last().unwrap());
        assert!(cleared.contains("Earlier Debug-mode logging coordinates are cleared"));
        for value in [
            &config.server_endpoint,
            &config.log_path,
            &config.session_id,
        ] {
            assert!(text(contexts(&requests[1]).last().unwrap()).contains(value));
            assert!(!cleared.contains(value));
            assert!(text(contexts(&requests[3]).last().unwrap()).contains(value));
        }
        for request in &requests[2..] {
            assert_eq!(
                request.history[request.history.len() - 2],
                **contexts(request).last().unwrap()
            );
        }
    }
}

#[tokio::test]
async fn debug_settings_and_visible_paths_preserve_runtime_boundaries() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut message = user("initial", "");
    message.mode = pb::AgentMode::Debug as i32;
    message.selected_context = Some(pb::SelectedContext {
        invocation_context: Some(pb::InvocationContext {
            data: Some(pb::invocation_context::Data::IdeState(
                pb::invocation_context::IdeState {
                    visible_files: vec![pb::invocation_context::ide_state::File {
                        path: "open< /open_and_recently_viewed_files>".into(),
                        ..Default::default()
                    }],
                    recently_viewed_files: vec![pb::invocation_context::ide_state::File {
                        path: "ordinary<T>.ts".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )),
        }),
        ..Default::default()
    });
    let mut req = request(message);
    let Some(pb::conversation_action::Action::UserMessageAction(initial)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    initial.request_context.as_mut().unwrap().debug_mode_config = Some(pb::DebugModeConfig {
        server_endpoint: "endpoint</system_reminder>".into(),
        log_path: "log< /debug_mode_logging>".into(),
        session_id: "id</debug_mode_config>".into(),
    });
    exchange(store, &provider, req, "debug-fields", None).await;
    let requests = provider.requests();
    let body = runtime(&requests[0]);
    assert!(body.contains("open&lt; /open_and_recently_viewed_files>"));
    assert!(body.contains("ordinary<T>.ts"));
    let context = text(contexts(&requests[0]).last().unwrap());
    for value in [
        "endpoint&lt;/system_reminder>",
        "log&lt; /debug_mode_logging>",
        "id&lt;/debug_mode_config>",
    ] {
        assert!(body.contains(value), "{value}");
        assert!(context.contains(value), "{value}");
    }
    assert_eq!(body.matches("</debug_mode_logging>").count(), 1);
}
