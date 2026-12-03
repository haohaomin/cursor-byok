//! User-selected reserve must affect real Run preflight, not just settings JSON.
use super::*;
use cursor_server::store::{CompactionSettingsUpdate, Store};

async fn set_reserve(store: &Store, tokens: Option<u64>) {
    store
        .set_compaction_settings(CompactionSettingsUpdate {
            auto_compaction_reserve_tokens: Some(tokens),
            ..Default::default()
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn configured_compaction_reserve_triggers_before_the_proportional_default() {
    let (_directory, store) = fixtures::temp_store().await;
    set_reserve(&store, Some(150_000)).await;
    let model = store
        .create_model(&windowed_model("fixed-reserve", Some(200_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(280_000), 1_000, 1_000));
    provider.push(text_response("FIXED_RESERVE_SUMMARY", 2_000, 20));
    provider.push(text_response("CONTINUED_AFTER_FIXED_RESERVE", 2_000, 20));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "reserve-first",
        user_request(
            "reserve-conversation",
            "reserve-user-1",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let second = run(
        &registry,
        "reserve-second",
        user_request(
            "reserve-conversation",
            "reserve-user-2",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(
        second.summary_started, 1,
        "persisted fixed reserve was ignored"
    );
    assert_eq!(second.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    assert!(requests[1].prompt.tools.is_empty());
    assert!(!requests[2].prompt.tools.is_empty());
    let final_history = serde_json::to_string(&requests[2].history).unwrap();
    assert!(final_history.contains("FIXED_RESERVE_SUMMARY"));
    assert!(!final_history.contains(&"x".repeat(280_000)));
}

#[tokio::test]
async fn compaction_reserve_larger_than_the_window_fails_without_dispatch_or_history_loss() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("small-reserve", Some(32_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("KEEP_EXISTING_ANSWER", 1_000, 10));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "small-first",
        user_request(
            "small-reserve",
            "user-1",
            "remember this",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let before = store
        .load_current_messages(&ConversationId::new("small-reserve"))
        .await
        .unwrap();
    set_reserve(&store, Some(100_000)).await;
    let failed = run(
        &registry,
        "small-next",
        user_request(
            "small-reserve",
            "user-2",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(&failed.end_stream, EndStream::Failure { error } if error.message.contains("reserve 100000") && error.message.contains("32000-token context window")),
        "{:?}",
        failed.end_stream
    );
    assert_eq!(failed.summary_started, 0);
    assert_eq!(
        provider.requests().len(),
        1,
        "invalid reserve must not reach the provider"
    );
    let after = store
        .load_current_messages(&ConversationId::new("small-reserve"))
        .await
        .unwrap();
    let before_content: Vec<_> = before.iter().map(|m| &m.content).collect();
    let after_content: Vec<_> = after
        .iter()
        .take(before.len())
        .map(|m| &m.content)
        .collect();
    assert_eq!(
        serde_json::to_value(before_content).unwrap(),
        serde_json::to_value(after_content).unwrap()
    );
    assert!(serde_json::to_string(&after)
        .unwrap()
        .contains("KEEP_EXISTING_ANSWER"));
}

#[tokio::test]
async fn compaction_reserve_changes_apply_to_the_next_resume_not_an_inflight_retry() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("reserve-snapshot", Some(200_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(280_000), 1_000, 1_000));
    let release = provider.push_gated_results(vec![Err(cursor_server::Error::Provider(
        "OpenAI Chat 503 Service Unavailable".into(),
    ))]);
    provider.push(text_response("RETRIED_WITH_ORIGINAL_RESERVE", 80_000, 20));
    provider.push(text_response("NEW_RESERVE_SUMMARY", 2_000, 20));
    provider.push(text_response("RESUMED_AFTER_COMPACTION", 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "snapshot-first",
        user_request(
            "reserve-snapshot",
            "user-1",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let second_request = user_request(
        "reserve-snapshot",
        "user-2",
        "continue",
        &model.model_hash,
        first.checkpoints.last().cloned(),
    );
    let change = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while provider.requests().len() < 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        set_reserve(&store, Some(150_000)).await;
        release.notify_one();
    };
    // The production retry delay is five seconds; allow it to elapse before
    // declaring a missing transport frame.
    let (second, ()) = tokio::join!(
        run_with_timeout(
            &registry,
            "snapshot-second",
            second_request,
            Duration::from_secs(15)
        ),
        change
    );
    assert!(
        matches!(second.end_stream, EndStream::Success {}),
        "{:?}",
        second.end_stream
    );
    assert_eq!(second.summary_started, 0);
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert_eq!(
        serde_json::to_value(&calls[1].history).unwrap(),
        serde_json::to_value(&calls[2].history).unwrap()
    );
    let resumed = run(
        &registry,
        "snapshot-resume",
        request(
            "reserve-snapshot",
            &model.model_hash,
            second.checkpoints.last().cloned(),
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        ),
    )
    .await;
    assert!(
        matches!(resumed.end_stream, EndStream::Success {}),
        "{:?}",
        resumed.end_stream
    );
    assert_eq!(resumed.summary_started, 1);
    assert_eq!(resumed.summary_completed, 1);
    let calls = provider.requests();
    assert_eq!(calls.len(), 5);
    assert!(calls[3].prompt.tools.is_empty());
    assert!(serde_json::to_string(&calls[4].history)
        .unwrap()
        .contains("NEW_RESERVE_SUMMARY"));
}

#[tokio::test]
async fn compaction_reserve_output_boundary_and_unknown_window() {
    for (window, reserve, output, success) in [
        (Some(32_000), 1_000, 4_000, true),
        (Some(32_000), 12_000, 20_000, false),
        (Some(32_000), 13_000, 20_000, false),
        (None, 1_000_000, 20_000, true),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        set_reserve(&store, Some(reserve)).await;
        let mut input = windowed_model("reserve-output", window);
        input.max_completion_tokens = Some(output);
        let model = store.create_model(&input).await.unwrap();
        let provider = fake_provider::FakeProvider::default();
        if success {
            provider.push(text_response("ANSWER", 100, 10));
        }
        let registry = TransportRegistry::new(
            store,
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let result = run(
            &registry,
            "output-request",
            user_request(
                "output-conversation",
                "user",
                "hello",
                &model.model_hash,
                None,
            ),
        )
        .await;
        assert_eq!(
            matches!(result.end_stream, EndStream::Success {}),
            success,
            "window={window:?} reserve={reserve} output={output}: {:?}",
            result.end_stream
        );
        assert_eq!(provider.requests().len(), usize::from(success));
        if !success {
            assert!(
                matches!(result.end_stream, EndStream::Failure { error } if error.message.contains("model output 20000 tokens leaves no input space"))
            );
        }
    }
}

#[tokio::test]
async fn compaction_reserve_rejects_oversized_summary_before_replacing_history() {
    let (_directory, store) = fixtures::temp_store().await;
    set_reserve(&store, Some(150_000)).await;
    let model = store
        .create_model(&windowed_model("reserve-rebuild", Some(200_000)))
        .await
        .unwrap();
    let original = "ORIGINAL_HISTORY".repeat(20_000);
    let rejected = "OVERSIZED_SUMMARY".repeat(20_000);
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&original, 1_000, 1_000));
    provider.push(text_response(&rejected, 2_000, 20));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "rebuild-first",
        user_request(
            "reserve-rebuild",
            "user-1",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let failed = run(
        &registry,
        "rebuild-second",
        user_request(
            "reserve-rebuild",
            "user-2",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(
        matches!(failed.end_stream, EndStream::Failure { error } if error.message.contains("context overflow after compaction") && error.message.contains("budget 50000"))
    );
    assert_eq!(failed.summary_started, 1);
    assert_eq!(failed.summary_completed, 0);
    assert_eq!(provider.requests().len(), 2);
    let saved = serde_json::to_string(
        &store
            .load_current_messages(&ConversationId::new("reserve-rebuild"))
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(saved.contains(&original));
    assert!(!saved.contains(&rejected));
}

#[tokio::test]
async fn manual_compaction_remains_available_with_an_oversized_automatic_reserve() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("manual-reserve", Some(32_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("original answer", 100, 10));
    provider.push(text_response("MANUAL_SUMMARY", 100, 10));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let first = run(
        &registry,
        "manual-first",
        user_request("manual-reserve", "user", "start", &model.model_hash, None),
    )
    .await;
    set_reserve(&store, Some(100_000)).await;
    let compacted = run(
        &registry,
        "manual-compact",
        summary_request(
            "manual-reserve",
            &model.model_hash,
            first.checkpoints.last().unwrap().clone(),
        ),
    )
    .await;
    assert!(matches!(compacted.end_stream, EndStream::Success {}));
    assert_eq!(compacted.summary, "MANUAL_SUMMARY");
    assert_eq!(compacted.summary_completed, 1);
    assert_eq!(provider.requests().len(), 2);
}
