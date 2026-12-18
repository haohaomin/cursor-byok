//! Deferred completions remain unconsumed across successive summary owners.
use super::*;

#[tokio::test]
async fn replacement_summary_keeps_shell_completion_for_followup() {
    replacement_summary(Replacement::Native, false).await;
}

#[tokio::test]
async fn cancelled_replacement_summary_keeps_shell_completion_for_followup() {
    replacement_summary(Replacement::Cancelled, false).await;
}

#[tokio::test]
async fn replacement_summary_keeps_subagent_completion_for_followup() {
    replacement_summary(Replacement::Native, true).await;
}

#[tokio::test]
async fn cancelled_replacement_summary_keeps_subagent_completion_for_followup() {
    replacement_summary(Replacement::Cancelled, true).await;
}

#[tokio::test]
async fn replacement_command_keeps_shell_completion_for_followup() {
    replacement_summary(Replacement::Command, false).await;
}

#[tokio::test]
async fn replacement_command_keeps_subagent_completion_for_followup() {
    replacement_summary(Replacement::Command, true).await;
}

#[tokio::test]
async fn rejected_replacement_summary_keeps_shell_completion_for_followup() {
    replacement_summary(Replacement::Rejected, false).await;
}

#[tokio::test]
async fn rejected_replacement_summary_keeps_subagent_completion_for_followup() {
    replacement_summary(Replacement::Rejected, true).await;
}

#[derive(Clone, Copy, PartialEq)]
enum Replacement {
    Native,
    Command,
    Cancelled,
    Rejected,
}

async fn replacement_summary(replacement: Replacement, subagent: bool) {
    use tracing_subscriber::prelude::*;
    let queued = Arc::new(tokio::sync::Notify::new());
    let subscriber = tracing_subscriber::registry().with(SummaryQueueSignal(queued.clone()));
    let _subscriber = tracing::subscriber::set_default(subscriber);
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("initial", "WAITING_FOR_BACKGROUND"));
    let _first_ready = provider.push_gated(stop_response("first-summary", "SUPERSEDED_SUMMARY"));
    let second_ready = if replacement == Replacement::Rejected {
        provider.push_gated_results(vec![Err(
            cursor_server::provider::failure::ProviderFailure::http(
                400,
                "rejected summary request".into(),
                None,
            )
            .into(),
        )])
    } else {
        provider.push_gated(stop_response("second-summary", "REPLACEMENT_SUMMARY"))
    };
    provider.push(stop_response("followup", "BACKGROUND_HANDLED"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("replacement-initial").await.unwrap();
    let (initial, _) = drive_completion(
        &handle,
        completion_run("initial-task", "initial", Default::default()),
    )
    .await;
    let summary_request = || {
        let mut summary = shell_completion_run(initial.clone());
        if let Some(pb::agent_client_message::Message::RunRequest(request)) =
            summary.message.as_mut()
        {
            request.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::SummarizeAction(
                    Default::default(),
                )),
                ..Default::default()
            });
        }
        summary
    };
    let handle = registry
        .get_or_create("replacement-summary-first")
        .await
        .unwrap();
    let request = summary_request();
    let first = tokio::spawn(async move { drive_completion_end(&handle, request, true).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while provider.requests().len() < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let handle = registry
        .get_or_create("replacement-notification")
        .await
        .unwrap();
    let completion_request = |state| {
        if subagent {
            completion_run("finished-child", "child-notification", state)
        } else {
            shell_completion_run(state)
        }
    };
    let request = completion_request(initial.clone());
    let completion =
        tokio::spawn(async move { drive_completion_end(&handle, request, false).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), queued.notified())
        .await
        .unwrap();
    let handle = registry
        .get_or_create("replacement-summary-second")
        .await
        .unwrap();
    let mut request = summary_request();
    if replacement == Replacement::Command {
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
            unreachable!()
        };
        run.action.as_mut().unwrap().action = Some(
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "/summarize".into(),
                    message_id: "replacement-command".into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                request_context: Some(pb::RequestContext::default()),
                ..Default::default()
            }),
        );
    }
    let expected_error = match replacement {
        Replacement::Native | Replacement::Command => None,
        Replacement::Cancelled => Some("canceled"),
        Replacement::Rejected => Some("unavailable"),
    };
    let second_handle = handle.clone();
    let second =
        tokio::spawn(
            async move { drive_completion_expecting(&handle, request, expected_error).await },
        );
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while provider.requests().len() < 3 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    first.await.unwrap();
    let second_input = serde_json::to_string(&provider.requests()[2].history).unwrap();
    if replacement == Replacement::Cancelled {
        second_handle
            .command(TransportCommand::Disconnect)
            .await
            .unwrap();
    } else {
        second_ready.notify_one();
    }
    second.await.unwrap();
    let updates = completion.await.unwrap();
    cache::Cache::from_state(Some(&initial))
        .check_updates("follow-up after replacement summary", &updates);
    let requests = provider.requests();
    let completion_id = if subagent {
        "task_id: finished-child"
    } else {
        "task_id: 977679"
    };
    assert!(
        !second_input.contains(completion_id),
        "the replacement summary must not consume a deferred completion"
    );
    assert_eq!(
        requests.len(),
        4,
        "one normal follow-up must run after the replacement summary"
    );
    let followup = serde_json::to_string(&requests[3].history).unwrap();
    assert_eq!(
        followup.contains("REPLACEMENT_SUMMARY"),
        expected_error.is_none(),
        "followup={followup}"
    );
    assert_eq!(
        followup.contains("WAITING_FOR_BACKGROUND"),
        expected_error.is_some()
    );
    if expected_error.is_some() {
        assert!(requests[3].history.starts_with(&requests[0].history));
    }
    assert!(!followup.contains("SUPERSEDED_SUMMARY"));
    assert_eq!(followup.matches(completion_id).count(), 1);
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
    let handle = registry.get_or_create("replacement-retry").await.unwrap();
    drive_forwarded_completion(&handle, completion_request(Default::default())).await;
    assert_eq!(provider.requests().len(), 4);
    registry.shutdown().await;
}

struct SummaryQueueSignal(Arc<tokio::sync::Notify>);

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
