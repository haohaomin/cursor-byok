//! Inputs arriving inside a summary call remain durable on success or failure.
use super::*;
use cursor_server::{
    model::{CanonicalMessage, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId, RunKind},
    run::{self, CommandResult, RunEngine, RunEvent, RunOutcome},
};

#[derive(Clone, Copy, PartialEq)]
enum Summary {
    Success,
    Rejected,
    TooLarge,
}

#[tokio::test]
async fn inserted_input_during_summary_survives_success() {
    check(false, Summary::Success).await;
}

#[tokio::test]
async fn interrupting_input_during_summary_survives_success() {
    check(true, Summary::Success).await;
}

#[tokio::test]
async fn inserted_input_during_summary_survives_failure() {
    check(false, Summary::Rejected).await;
}

#[tokio::test]
async fn interrupting_input_during_summary_survives_failure() {
    check(true, Summary::Rejected).await;
}

#[tokio::test]
async fn inserted_input_survives_summary_that_exceeds_replacement_budget() {
    check(false, Summary::TooLarge).await;
}

#[tokio::test]
async fn interrupting_input_survives_summary_that_exceeds_replacement_budget() {
    check(true, Summary::TooLarge).await;
}

async fn check(interrupt: bool, summary: Summary) {
    tokio::time::timeout(Duration::from_secs(10), scenario(interrupt, summary))
        .await
        .expect("summary and input delivery must finish");
}

async fn scenario(interrupt: bool, summary: Summary) {
    let (directory, store) = fixtures::temp_store().await;
    let conversation_id = ConversationId::new("summary-live-input");
    // A completed turn is compactable even when every subsequent input is still unanswered.
    let base_checkpoint_id = store
        .import_checkpoint(
            &conversation_id,
            &[
                fixtures::user("previous", "EARLIER_GOAL"),
                CanonicalMessage::text(
                    "previous-reply",
                    Role::Assistant,
                    Origin::Assistant,
                    "EARLIER_REPLY",
                ),
            ],
        )
        .await
        .unwrap();
    let messages = |id: &str| {
        let context = CanonicalMessage::text(
            format!("request-context:{id}"),
            Role::User,
            Origin::Prompt,
            format!("WORKSPACE_{id}"),
        );
        let mut user = CanonicalMessage::text(
            format!("runtime:{id}"),
            Role::User,
            Origin::Runtime,
            format!("GOAL_{id}"),
        );
        user.runtime_event_id = Some(id.into());
        vec![context, user]
    };
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    if interrupt {
        provider.push_pending();
    }
    let fail = summary != Summary::Success;
    if summary == Summary::TooLarge {
        // The original request fits. A complete summary can still exceed
        // the main model's remaining input budget after its fixed reserve.
        store
            .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
                auto_compaction_reserve_tokens: Some(Some(99_000)),
                ..Default::default()
            })
            .await
            .unwrap();
    }
    let summary_gate = provider.push_gated_results(if summary == Summary::Rejected {
        vec![Err(cursor_server::Error::Provider(
            "summary unavailable".into(),
        ))]
    } else {
        let text = if summary == Summary::TooLarge {
            "summary ".repeat(2000)
        } else {
            "durable summary".into()
        };
        text_response(&text, 100, 10).into_iter().map(Ok).collect()
    });
    if !fail {
        provider.push(text_response("continued", 100, 10));
    }
    let prepared = PreparedRun {
        run_id: RunId::new("summary-live-input"),
        cursor_request_id: None,
        conversation_id: conversation_id.clone(),
        kind: RunKind::Root,
        model: ModelSpec {
            context_window_tokens: Some(100_000),
            ..ModelSpec::new("model")
        },
        prompt: PromptSpec {
            instructions: "continue".into(),
            tools: Vec::new(),
        },
        initial_messages: messages("initial"),
        action: RunAction::Start,
        base_checkpoint_id,
    };
    let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
    let cancellation = handle.cancellation();
    let engine = tokio::spawn({
        let store = store.clone();
        let provider = provider.clone();
        async move {
            RunEngine::new(store, Arc::new(provider), None)
                .run(prepared, port, cancellation)
                .await
        }
    });
    let events = tokio::spawn(async move {
        let mut causes = Vec::new();
        while let Some(event) = session.events.recv().await {
            match event {
                RunEvent::MessagesCommitted(commit) => {
                    causes.push(commit.cause);
                    commit.barrier.complete(Ok(()));
                }
                RunEvent::Ended(_) => break,
                _ => {}
            }
        }
        causes
    });
    while provider.requests().is_empty() {
        tokio::task::yield_now().await;
    }
    assert_eq!(
        handle
            .break_messages("before".into(), messages("before"))
            .await,
        CommandResult::Applied
    );
    while provider.requests().len() < 3 {
        tokio::task::yield_now().await;
    }
    let original = store.load_current_messages(&conversation_id).await.unwrap();
    // The third request is the active summary, not an ordinary model call.
    assert!(!serde_json::to_string(&provider.requests()[2].history)
        .unwrap()
        .contains("GOAL_during"));
    let mut delivery = Box::pin(async {
        if interrupt {
            handle
                .break_messages("during".into(), messages("during"))
                .await
        } else {
            handle
                .insert_messages("during".into(), messages("during"))
                .await
        }
    });
    assert!(futures_util::poll!(delivery.as_mut()).is_pending());
    if interrupt {
        while provider.requests().len() < 4 {
            tokio::task::yield_now().await;
        }
        assert!(provider.cancellations()[2].is_cancelled());
        assert_eq!(
            provider.requests()[2].history,
            provider.requests()[3].history,
            "interruption must retry the same summary source"
        );
    }
    summary_gate.notify_one();
    assert_eq!(delivery.await, CommandResult::Applied);
    let outcome = engine.await.unwrap();
    if summary == Summary::TooLarge {
        assert!(
            matches!(&outcome, RunOutcome::Failed(run::RunFailure::Protocol(message))
            if message.contains("context overflow after compaction")),
            "{outcome:?}"
        );
    } else if fail {
        assert_eq!(
            outcome,
            RunOutcome::Failed(run::RunFailure::Provider("summary unavailable".into()))
        );
    } else {
        assert_eq!(outcome, RunOutcome::Completed);
    }
    assert_eq!(
        provider.requests().len(),
        3 + usize::from(interrupt) + usize::from(!fail)
    );
    // Run usage counts the model work already observed, even if the completed
    // summary is too large to commit. It is not a context-window estimate.
    let raw: String = sqlx::query_scalar("SELECT turn_usage_json FROM runs WHERE run_id = ?")
        .bind("summary-live-input")
        .fetch_one(store.pool())
        .await
        .unwrap();
    let usage: Option<Usage> = serde_json::from_str(&raw).unwrap();
    let expected_tokens = match summary {
        Summary::Success => Some(220),  // summary and continuation
        Summary::TooLarge => Some(110), // completed summary, rejected replacement
        Summary::Rejected => None,      // no provider supplied usage
    };
    assert_eq!(usage.and_then(|u| u.total_tokens), expected_tokens);
    let causes = events.await.unwrap();
    assert_eq!(
        causes
            .iter()
            .filter(|cause| matches!(cause,
        run::CommitCause::RuntimeEvent { event_id } if event_id == "during"))
            .count(),
        1
    );
    assert_eq!(
        causes
            .iter()
            .filter(|cause| matches!(cause, run::CommitCause::Compaction { .. }))
            .count(),
        usize::from(!fail)
    );
    let saved = store.load_current_messages(&conversation_id).await.unwrap();
    let expected = messages("during");
    for message in &expected {
        assert_eq!(
            saved
                .iter()
                .filter(|m| m.message_id == message.message_id)
                .collect::<Vec<_>>(),
            vec![message]
        );
    }
    let context_index = saved
        .iter()
        .position(|m| m.message_id == "request-context:during")
        .unwrap();
    assert_eq!(saved[context_index + 1], expected[1]);
    assert_eq!(
        saved
            .iter()
            .rev()
            .find(|m| m.message_id.starts_with("request-context:"))
            .unwrap(),
        &expected[0]
    );
    if fail {
        assert!(
            saved.starts_with(&original),
            "failed summary must preserve the full original prefix"
        );
        assert!(saved
            .iter()
            .any(|m| m.message_id == "request-context:initial"));
        assert!(saved.iter().any(|m| m.message_id == "runtime:before"));
    } else {
        assert!(!saved
            .iter()
            .any(|m| m.message_id == "request-context:initial"));
        let requests = provider.requests();
        let continued = &requests.last().unwrap().history;
        for id in [
            "runtime:initial",
            "runtime:before",
            "request-context:during",
            "runtime:during",
        ] {
            assert_eq!(continued.iter().filter(|m| m.message_id == id).count(), 1);
        }
    }
    let reopened = cursor_server::store::Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        reopened
            .load_current_messages(&conversation_id)
            .await
            .unwrap(),
        saved
    );
}
