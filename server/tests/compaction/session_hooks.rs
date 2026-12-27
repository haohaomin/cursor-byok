//! Session hooks must survive compaction even when the summary omits them.
use super::*;

#[tokio::test]
async fn followup_without_a_workspace_snapshot_preserves_the_last_one_through_compaction() {
    use pb::conversation_action::Action;

    for clear in [false, true] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        for answer in [
            "first answer",
            "second answer",
            "brief summary",
            "continued",
        ] {
            provider.push(text_response(answer, 100, 10));
        }
        let registry = TransportRegistry::new(
            store,
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let user = |id: &str, request_context| {
            Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    message_id: id.into(),
                    text: id.into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                request_context,
                ..Default::default()
            })
        };
        let initial = pb::RequestContext {
            hooks_additional_context: Some("FRONTEND_SESSION".into()),
            rules: vec![pb::CursorRule {
                full_path: "/repo/frontend/AGENTS.md".into(),
                content: "FRONTEND_RULE".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut state = None;
        for (id, action) in [
            ("first", user("one", Some(initial))),
            (
                "second",
                user("two", clear.then(pb::RequestContext::default)),
            ),
            ("compact", Action::SummarizeAction(Default::default())),
            ("continue", user("three", None)),
        ] {
            let output = run(
                &registry,
                id,
                request("workspace", "model", state.take(), action),
            )
            .await;
            assert!(matches!(output.end_stream, EndStream::Success {}), "{id}");
            state = Some(output.checkpoints.last().unwrap().clone());
        }
        let calls = provider.requests();
        assert_eq!(calls.len(), 4);
        assert!(calls[1].history.starts_with(&calls[0].history));
        let contexts = |index: usize| {
            calls[index]
                .history
                .iter()
                .filter(|m| m.message_id.starts_with("request-context:"))
                .collect::<Vec<_>>()
        };
        assert_eq!(contexts(1).len(), if clear { 2 } else { 1 });
        assert_eq!(contexts(3), vec![*contexts(1).last().unwrap()]);
        let after = serde_json::to_string(&calls[3].history).unwrap();
        for marker in ["FRONTEND_RULE", "FRONTEND_SESSION"] {
            assert_eq!(after.matches(marker).count(), usize::from(!clear));
        }
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn manual_summary_commits_new_session_context_before_failure_and_retains_it_after_retry() {
    for dynamic in [false, true] {
        let (_directory, store) = fixtures::temp_store().await;
        let model = store
            .create_model(&windowed_model("manual-session", None))
            .await
            .unwrap();
        let provider = fake_provider::FakeProvider::default();
        provider.push(text_response("original answer", 4_000, 20));
        provider.push_error(cursor_server::Error::Provider(
            "OpenAI Responses 401 Unauthorized: synthetic summary failure".into(),
        ));
        provider.push(text_response("summary deliberately omits hooks", 2_000, 20));
        provider.push(text_response("continued", 1_000, 20));
        let registry = TransportRegistry::new(
            store.clone(),
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let first = run(
            &registry,
            "manual-first",
            user_request("manual-session", "first", "start", &model.model_hash, None),
        )
        .await;
        let mut summary = summary_request(
            "manual-session",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        );
        let Some(pb::agent_client_message::Message::RunRequest(run_request)) =
            summary.message.as_mut()
        else {
            unreachable!()
        };
        let action = run_request.action.as_mut().unwrap();
        let context = pb::RequestContext {
            hooks_additional_context: Some("NEW_SESSION_CONTEXT".into()),
            ..Default::default()
        };
        if dynamic {
            action.action = Some(pb::conversation_action::Action::SummarizeAction(
                pb::SummarizeAction::default(),
            ));
            action.request_context_parts = Some(pb::RequestContextPartReferences {
                dynamic_context: Some(context),
                ..Default::default()
            });
        } else {
            let Some(pb::conversation_action::Action::UserMessageAction(user)) =
                action.action.as_mut()
            else {
                unreachable!()
            };
            user.request_context = Some(context);
        }
        let failed = run(&registry, "manual-failed", summary.clone()).await;
        assert!(matches!(failed.end_stream, EndStream::Failure { .. }));
        let requests = provider.requests();
        assert!(
            serde_json::to_string(&requests[1].history)
                .unwrap()
                .contains("NEW_SESSION_CONTEXT"),
            "new session hook never reached summary input"
        );
        let history = store
            .load_current_messages(&ConversationId::new("manual-session"))
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_string(&history)
                .unwrap()
                .matches("NEW_SESSION_CONTEXT")
                .count(),
            1,
            "summary failure lost new context"
        );
        let retried = run(&registry, "manual-retry", summary).await;
        assert!(matches!(retried.end_stream, EndStream::Success {}));
        let requests = provider.requests();
        assert_eq!(
            requests[1], requests[2],
            "summary retry changed context identity or content"
        );
        let resumed = run(
            &registry,
            "manual-resume",
            request(
                "manual-session",
                &model.model_hash,
                retried.checkpoints.last().cloned(),
                pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
            ),
        )
        .await;
        assert!(matches!(resumed.end_stream, EndStream::Success {}));
        let requests = provider.requests();
        let contexts = requests[3]
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .collect::<Vec<_>>();
        assert_eq!(contexts.len(), 1);
        assert!(
            serde_json::to_string(&contexts)
                .unwrap()
                .contains("NEW_SESSION_CONTEXT"),
            "manual summary dropped session context"
        );
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn resume_compaction_keeps_session_hooks_outside_the_summary() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("session-retention", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 1_000));
    provider.push(text_response("first summary batch", 80_000, 20));
    provider.push(text_response(
        "summary deliberately omits hooks",
        30_000,
        20,
    ));
    provider.push(text_response("continued", 20_000, 20));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "session-retention-first",
        request(
            "session-retention",
            &model.model_hash,
            None,
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "inspect the workspace".into(),
                    message_id: "session-first".into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                request_context: Some(pb::RequestContext {
                    hooks_additional_context: Some("SESSION_RETAINED".into()),
                    ..Default::default()
                }),
                ..Default::default()
            }),
        ),
    )
    .await;
    assert!(matches!(first.end_stream, EndStream::Success {}));
    let resumed = run(
        &registry,
        "session-retention-resume",
        request(
            "session-retention",
            &model.model_hash,
            first.checkpoints.last().cloned(),
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        ),
    )
    .await;
    assert!(
        matches!(resumed.end_stream, EndStream::Success {}),
        "{:?}",
        resumed.end_stream
    );
    assert_eq!(resumed.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    let contexts = requests
        .last()
        .unwrap()
        .history
        .iter()
        .filter(|message| message.message_id.starts_with("request-context:"))
        .collect::<Vec<_>>();
    assert_eq!(contexts.len(), 1);
    let ProjectedContent::Parts(parts) = &contexts[0].content else {
        panic!("context parts");
    };
    assert!(
        parts.iter().any(|part| matches!(
            part,
            ContentPart::Text { text } if text.contains("SESSION_RETAINED")
        )),
        "compaction discarded the session hook"
    );
    registry.shutdown().await;
}
