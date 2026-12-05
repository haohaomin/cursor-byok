//! Synthetic client hooks remain per-turn input across automatic compaction.
use super::*;

fn with_hook(mut message: pb::AgentClientMessage, content: &str) -> pb::AgentClientMessage {
    let Some(pb::agent_client_message::Message::RunRequest(request)) = message.message.as_mut()
    else {
        panic!("RunRequest");
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        request.action.as_mut().unwrap().action.as_mut()
    else {
        panic!("UserMessageAction");
    };
    action
        .user_message
        .as_mut()
        .unwrap()
        .hook_additional_contexts
        .push(pb::HookAdditionalContext {
            hook_event_name: "agentStoreConflict".into(),
            content: content.into(),
        });
    message
}

#[tokio::test]
async fn automatic_compaction_keeps_current_hook_outside_the_summary() {
    let (_dir, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("user-hook-compaction", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 1_000));
    provider.push(text_response("first summary batch", 80_000, 20));
    provider.push(text_response("durable summary", 30_000, 20));
    provider.push(text_response("continued", 20_000, 20));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "hook-first",
        with_hook(
            user_request(
                "user-hook-compaction",
                "u1",
                "start",
                &model.model_hash,
                None,
            ),
            "OLD_CONFLICT",
        ),
    )
    .await;
    let second = run(
        &registry,
        "hook-second",
        with_hook(
            user_request(
                "user-hook-compaction",
                "u2",
                "continue",
                &model.model_hash,
                first.checkpoints.last().cloned(),
            ),
            "CURRENT_CONFLICT",
        ),
    )
    .await;
    assert!(
        matches!(second.end_stream, EndStream::Success {}),
        "{:?}",
        second.end_stream
    );
    assert_eq!(second.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    let last = requests.last().unwrap();
    let text = serde_json::to_string(&last.history).unwrap();
    assert_eq!(text.matches("CURRENT_CONFLICT").count(), 1);
    assert!(
        !text.contains("OLD_CONFLICT"),
        "obsolete hook is summarized with its turn"
    );
    let summary_sources = serde_json::to_string(&requests[1].history).unwrap();
    assert!(
        summary_sources.contains("OLD_CONFLICT"),
        "old hook must reach the summary input"
    );
    assert!(!serde_json::to_string(&last.prompt)
        .unwrap()
        .contains("CURRENT_CONFLICT"));
    let current = last
        .history
        .iter()
        .find(|m| {
            serde_json::to_string(m)
                .unwrap()
                .contains("CURRENT_CONFLICT")
        })
        .unwrap();
    assert!(current.message_id.starts_with("runtime:"));
    registry.shutdown().await;
}

#[tokio::test]
async fn manual_summary_commits_hooks_before_call_and_preserves_them_on_failure_and_retry() {
    let (_dir, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("manual-user-hooks", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("original answer", 4_000, 20));
    provider.push_error(cursor_server::Error::Provider(
        "OpenAI Responses 401 Unauthorized: synthetic failure".into(),
    ));
    provider.push(text_response("durable hook summary", 3_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let initial = run(
        &registry,
        "manual-hook-first",
        user_request("manual-user-hooks", "u1", "start", &model.model_hash, None),
    )
    .await;
    let mut summary = with_hook(
        summary_request(
            "manual-user-hooks",
            &model.model_hash,
            initial.checkpoints.last().unwrap().clone(),
        ),
        "MANUAL_HOOK",
    );
    let Some(pb::agent_client_message::Message::RunRequest(request)) = summary.message.as_mut()
    else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        request.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.prepend_user_messages.push(pb::UserMessage {
        hook_additional_contexts: vec![pb::HookAdditionalContext {
            hook_event_name: "agentStoreConflict".into(),
            content: "MANUAL_PREPEND".into(),
        }],
        ..Default::default()
    });
    let failed = run(&registry, "manual-hook-failed", summary.clone()).await;
    assert!(matches!(failed.end_stream, EndStream::Failure { .. }));
    let history = store
        .load_current_messages(&ConversationId::new("manual-user-hooks"))
        .await
        .unwrap();
    for marker in ["MANUAL_PREPEND", "MANUAL_HOOK"] {
        assert_eq!(
            serde_json::to_string(&provider.requests()[1].history)
                .unwrap()
                .matches(marker)
                .count(),
            1,
            "summary model never received {marker}"
        );
        assert_eq!(
            serde_json::to_string(&history)
                .unwrap()
                .matches(marker)
                .count(),
            1,
            "failed summary lost {marker}"
        );
    }
    // Retry the same input from the client's original pre-summary checkpoint.
    let retried = run(&registry, "manual-hook-retry", summary).await;
    assert!(matches!(retried.end_stream, EndStream::Success {}));
    assert_eq!(retried.summary_completed, 1);
    assert_eq!(
        provider.requests()[1],
        provider.requests()[2],
        "retry changes no hook or history"
    );
    let history = store
        .load_current_messages(&ConversationId::new("manual-user-hooks"))
        .await
        .unwrap();
    assert!(serde_json::to_string(&history)
        .unwrap()
        .contains("durable hook summary"));
    registry.shutdown().await;
}
