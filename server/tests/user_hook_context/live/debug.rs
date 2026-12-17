//! Debug logging snapshots through both live user-message delivery paths.
use super::*;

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
            let mut action = action(id, context, inject, dynamic && has_context);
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
            user.mode = pb::AgentMode::Debug as i32;
            action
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
