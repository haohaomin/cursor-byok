//! A completion received during manual summary must still get a normal follow-up.
use super::*;

#[tokio::test]
async fn native_summary_defers_completion_until_followup() {
    completion_during_summary(false, false, false).await;
}

#[tokio::test]
async fn summarize_command_defers_completion_until_followup() {
    completion_during_summary(true, false, false).await;
}

#[tokio::test]
async fn cancelled_native_summary_releases_completion_with_original_history() {
    completion_during_summary(false, true, false).await;
}

#[tokio::test]
async fn cancelled_summary_command_releases_completion_with_original_history() {
    completion_during_summary(true, true, false).await;
}

#[tokio::test]
async fn subagent_completion_waits_for_summary_then_wakes_parent() {
    completion_during_summary(false, false, true).await;
}

#[tokio::test]
async fn subagent_completion_survives_summary_cancellation() {
    completion_during_summary(false, true, true).await;
}

async fn completion_during_summary(command: bool, cancelled: bool, subagent: bool) {
    use tracing_subscriber::prelude::*;
    let queued = Arc::new(tokio::sync::Notify::new());
    let subscriber = tracing_subscriber::registry().with(SummaryQueueSignal(queued.clone()));
    let _subscriber = tracing::subscriber::set_default(subscriber);
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("initial", "WAITING_FOR_BACKGROUND"));
    let ready = provider.push_gated(stop_response("summary", "LATEST_COMPACTED_SUMMARY"));
    provider.push(stop_response("followup", "BACKGROUND_HANDLED"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry
        .get_or_create("summary-race-initial")
        .await
        .unwrap();
    let (initial, _) = drive_completion(
        &handle,
        completion_run("initial-task", "initial", Default::default()),
    )
    .await;
    let mut summary = shell_completion_run(initial.clone());
    if let Some(pb::agent_client_message::Message::RunRequest(request)) = summary.message.as_mut() {
        request.action = Some(pb::ConversationAction {
            action: Some(if command {
                pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                    user_message: Some(pb::UserMessage {
                        text: " /summarize ".into(),
                        message_id: "summary-command".into(),
                        mode: pb::AgentMode::Agent as i32,
                        ..Default::default()
                    }),
                    request_context: Some(pb::RequestContext::default()),
                    ..Default::default()
                })
            } else {
                pb::conversation_action::Action::SummarizeAction(Default::default())
            }),
            ..Default::default()
        });
    }
    let handle = registry
        .get_or_create("summary-race-summary")
        .await
        .unwrap();
    let summary_handle = handle.clone();
    let summarizing =
        tokio::spawn(async move { drive_completion_end(&handle, summary, cancelled).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while provider.requests().len() != 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let handle = registry
        .get_or_create("summary-race-completion")
        .await
        .unwrap();
    let completion_request = |state| {
        if subagent {
            completion_run("finished-child", "child-notification", state)
        } else {
            shell_completion_run(state)
        }
    };
    let mut cache = cache::Cache::from_state(Some(&initial));
    let notification = completion_request(initial);
    let completion =
        tokio::spawn(async move { drive_completion_end(&handle, notification, false).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), queued.notified())
        .await
        .expect("completion reached the active summary");
    assert_eq!(
        provider.requests().len(),
        2,
        "no followup before summary settles"
    );
    if cancelled {
        summary_handle
            .command(TransportCommand::Disconnect)
            .await
            .unwrap();
    } else {
        ready.notify_one();
    }
    summarizing.await.unwrap();
    cache.check_updates("follow-up after summary", &completion.await.unwrap());
    let requests = provider.requests();
    assert_eq!(
        requests.len(),
        3,
        "persisting a completion during summary must also wake a normal model turn"
    );
    let history = serde_json::to_string(&requests[2].history).unwrap();
    assert_eq!(history.contains("LATEST_COMPACTED_SUMMARY"), !cancelled);
    assert_eq!(history.contains("WAITING_FOR_BACKGROUND"), cancelled);
    assert_eq!(
        history
            .matches(if subagent {
                "task_id: finished-child"
            } else {
                "task_id: 977679"
            })
            .count(),
        1
    );
    registry.shutdown().await;
    store.pool().close().await;
    let reopened = cursor_server::store::Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let registry = TransportRegistry::new(
        reopened,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("summary-race-retry").await.unwrap();
    drive_forwarded_completion(&handle, completion_request(Default::default())).await;
    assert_eq!(
        provider.requests().len(),
        3,
        "redelivery must not repeat followup"
    );
    registry.shutdown().await;
}

pub(super) struct SummaryQueueSignal(pub(super) Arc<tokio::sync::Notify>);

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for SummaryQueueSignal {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        if matches!(
            event.metadata().name(),
            "run.messages.queued" | "run.background.deferred"
        ) {
            self.0.notify_one();
        }
    }
}
