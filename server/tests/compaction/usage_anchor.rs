//! Persisted provider usage must belong to the history being continued.
use super::*;
use cursor_server::{
    model::{ModelInvocation, NewLlmCall, ProviderType},
    provider::{CallRecorder, Provider, ProviderStream},
    store::Store,
};
use futures_util::StreamExt;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct RecordingProvider {
    fake: fake_provider::FakeProvider,
    store: Store,
}

impl Provider for RecordingProvider {
    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        let this = self.clone();
        Box::pin(async_stream::try_stream! {
            let recorder = CallRecorder::start(this.store, NewLlmCall {
            alias: None,
                call_id: invocation.call_id.clone(),
                run_id: invocation.run_id.clone(),
                conversation_id: invocation.conversation_id.clone(),
                provider_call_index: invocation.provider_call_index as i64,
                model_hash: invocation.request.model.model_id.clone(),
                provider_type: ProviderType::OpenAiChat,
                provider_url: "https://example.com".into(),
                request_type: ProviderType::OpenAiChat,
                request_url: "https://example.com/v1/chat/completions".into(),
                model_id: "usage-test".into(),
                display_name: "usage-test".into(),
                reasoning_effort: None,
                fast: false,
                message_count: invocation.request.history.len(),
                tool_count: invocation.request.prompt.tools.len(),
                detailed: false,
            }).await?;
            let mut stream = this.fake.stream(invocation, cancellation);
            while let Some(event) = stream.next().await {
                match &event {
                    Ok(event) => recorder.event(event).await?,
                    Err(error) => recorder.failed(error).await?,
                }
                yield event?;
            }
        })
    }
}

fn registry(store: Store, fake: &fake_provider::FakeProvider) -> TransportRegistry {
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    TransportRegistry::new(
        store.clone(),
        Arc::new(RecordingProvider {
            fake: fake.clone(),
            store,
        }),
        PromptCompiler::new(assets),
    )
}

#[tokio::test]
async fn zero_context_selection_does_not_force_compaction_or_erase_the_window() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("unknown-window", None))
        .await
        .unwrap();
    let fake = fake_provider::FakeProvider::default();
    let registry = registry(store, &fake);
    let mut state = None;
    for (id, contexts, expected) in [
        ("first", &["0"][..], 200_000),
        ("selected", &["356k", "0k"][..], 356_000),
        ("reopened", &["0M"][..], 356_000),
    ] {
        fake.push(text_response(id, 4_000, 10));
        let mut message = user_request("window", id, id, &model.model_hash, state);
        let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut message.message
        else {
            unreachable!()
        };
        request.requested_model.as_mut().unwrap().parameters = contexts
            .iter()
            .map(|value| pb::requested_model::ModelParameterValue {
                id: "context".into(),
                value: (*value).into(),
            })
            .collect();
        let result = run(&registry, id, message).await;
        assert_eq!(result.summary_started, 0, "{id}");
        assert_eq!(result.turn_ended, 1, "{id}");
        state = result.checkpoints.last().cloned();
        let details = state.as_ref().unwrap().token_details.as_ref().unwrap();
        assert_eq!(details.max_tokens, expected, "{id}");
    }
    let requests = fake.requests();
    assert_eq!(requests.len(), 3);
    for pair in requests.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
}

#[tokio::test]
async fn resume_after_compaction_ignores_persisted_summary_usage() {
    check_after_compaction(false).await;
}

#[tokio::test]
async fn new_turn_after_compaction_ignores_persisted_summary_usage() {
    check_after_compaction(true).await;
}

async fn check_after_compaction(new_turn: bool) {
    let (directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("usage-test", Some(100_000)))
        .await
        .unwrap();
    let fake = fake_provider::FakeProvider::default();
    fake.push(text_response(&"h".repeat(2_000), 95_000, 20));
    fake.push(text_response("durable automatic summary", 90_000, 20));
    fake.push_error(cursor_server::Error::Provider(
        "401 immediate failure".into(),
    ));
    fake.push(text_response("continued after recovery", 500, 10));
    // An erroneous extra summary must fail normally instead of exhausting the fake queue.
    fake.push_error(cursor_server::Error::Provider(
        "401 unexpected extra call".into(),
    ));
    let first_registry = registry(store.clone(), &fake);
    let first = run(
        &first_registry,
        "usage-initial",
        user_request(
            "usage-recovery",
            "first-user",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    let failed = run(
        &first_registry,
        "usage-failure",
        user_request(
            "usage-recovery",
            "current-user",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert_eq!(failed.summary_completed, 1);
    assert!(
        matches!(&failed.end_stream, EndStream::Failure { error } if error.message.contains("401"))
    );
    let calls = store.llm_calls(10).await.unwrap();
    assert_eq!(
        calls.len(),
        3,
        "usage must be recorded by the real recorder"
    );
    assert_eq!(
        calls[1].usage.as_ref().unwrap()["context_input_tokens"],
        90_000
    );
    let state = failed.checkpoints.last().cloned();
    let next_request = if new_turn {
        user_request(
            "usage-recovery",
            "next-user",
            "continue now",
            &model.model_hash,
            state,
        )
    } else {
        request(
            "usage-recovery",
            &model.model_hash,
            state,
            pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
        )
    };
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let restarted = registry(reopened, &fake);
    let resumed = run(&restarted, "usage-recovery-next", next_request).await;
    assert_eq!(
        resumed.summary_started, 0,
        "already compacted history must not be compacted again using summary-call usage"
    );
    assert!(matches!(resumed.end_stream, EndStream::Success {}));
    assert_eq!(resumed.checkpoints.last().unwrap().self_summary_count, 1);
    assert_eq!(fake.requests().len(), 4);
    assert!(fake.requests()[3]
        .history
        .starts_with(&fake.requests()[2].history));
}

#[tokio::test]
async fn valid_usage_survives_statistics_cleanup_and_reopen() {
    let (directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("measured-prefix", Some(100_000)))
        .await
        .unwrap();
    let fake = fake_provider::FakeProvider::default();
    fake.push(text_response("small answer", 95_000, 20));
    fake.push(text_response("measured context summary", 90_000, 20));
    fake.push(text_response("continued normally", 500, 10));
    let first_registry = registry(store.clone(), &fake);
    let first = run(
        &first_registry,
        "measured-first",
        user_request(
            "measured-conversation",
            "first-user",
            "start",
            &model.model_hash,
            None,
        ),
    )
    .await;
    store.clear_all_statistics_storage().await.unwrap();
    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let restarted = registry(reopened, &fake);
    let second = run(
        &restarted,
        "measured-next",
        user_request(
            "measured-conversation",
            "next-user",
            "continue",
            &model.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(matches!(second.end_stream, EndStream::Success {}));
    assert_eq!(
        second.summary_completed, 1,
        "provider usage must still trigger compaction when the text estimate is small"
    );
    assert_eq!(fake.requests().len(), 3);
}

#[tokio::test]
async fn model_switch_reestimates_instead_of_reusing_another_models_usage() {
    let (_directory, store) = fixtures::temp_store().await;
    let model_a = store
        .create_model(&windowed_model("measured-a", Some(100_000)))
        .await
        .unwrap();
    let model_b = store
        .create_model(&windowed_model("measured-b", Some(100_000)))
        .await
        .unwrap();
    let fake = fake_provider::FakeProvider::default();
    fake.push(text_response("small answer", 95_000, 20));
    fake.push(text_response("answer from another model", 500, 10));
    fake.push_error(cursor_server::Error::Provider(
        "401 unexpected extra call".into(),
    ));
    let registry = registry(store, &fake);
    let first = run(
        &registry,
        "switch-first",
        user_request(
            "switch-conversation",
            "first-user",
            "start",
            &model_a.model_hash,
            None,
        ),
    )
    .await;
    let second = run(
        &registry,
        "switch-next",
        user_request(
            "switch-conversation",
            "next-user",
            "continue",
            &model_b.model_hash,
            first.checkpoints.last().cloned(),
        ),
    )
    .await;
    assert!(matches!(second.end_stream, EndStream::Success {}));
    assert_eq!(second.summary_started, 0);
    assert_eq!(fake.requests().len(), 2);
}
