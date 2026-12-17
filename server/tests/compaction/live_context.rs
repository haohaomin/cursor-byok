//! Compaction after a live context update must not restore the Run startup context.
use super::*;
use cursor_server::{
    model::{CanonicalMessage, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId, RunKind},
    run::{self, CommandResult, RunEngine, RunEvent, RunOutcome},
};

#[tokio::test]
async fn automatic_compaction_retains_only_the_latest_live_context() {
    let (_directory, store) = fixtures::temp_store().await;
    let conversation_id = ConversationId::new("live-compaction-context");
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
    let context = |id: &str, text: &str| {
        CanonicalMessage::text(
            format!("request-context:{id}"),
            Role::User,
            Origin::Prompt,
            text,
        )
    };
    let runtime = |id: &str, text: &str| {
        let mut message = CanonicalMessage::text(id, Role::User, Origin::Runtime, text);
        message.runtime_event_id = Some(id.into());
        message
    };
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    provider.push(text_response(
        "durable summary without environment",
        100,
        10,
    ));
    provider.push(text_response("continued", 100, 10));
    let mut model = ModelSpec::new("model");
    model.context_window_tokens = Some(100_000);
    let prepared = PreparedRun {
        run_id: RunId::new("live-compaction"),
        cursor_request_id: None,
        conversation_id: conversation_id.clone(),
        kind: RunKind::Root,
        model,
        prompt: PromptSpec {
            instructions: "continue".into(),
            tools: Vec::new(),
        },
        initial_messages: vec![
            context("initial", "OLD_WORKSPACE"),
            runtime("initial", "ORIGINAL_GOAL"),
        ],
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
        while let Some(event) = session.events.recv().await {
            match event {
                RunEvent::MessagesCommitted(commit) => commit.barrier.complete(Ok(())),
                RunEvent::Ended(_) => break,
                _ => {}
            }
        }
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while provider.requests().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        handle
            .break_messages(
                "live".into(),
                vec![
                    context("live", "NEW_WORKSPACE"),
                    runtime("live", "NEW_REQUEST")
                ]
            )
            .await,
        CommandResult::Applied
    );
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), engine)
            .await
            .unwrap()
            .unwrap(),
        RunOutcome::Completed
    );
    events.await.unwrap();
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    let summary = serde_json::to_string(&requests[2].history).unwrap();
    assert!(summary.contains("EARLIER_GOAL"));
    assert!(!summary.contains("NEW_REQUEST"));
    let continued = &requests[3].history;
    let text = serde_json::to_string(continued).unwrap();
    assert_eq!(text.matches("NEW_REQUEST").count(), 1);
    assert!(text.find("ORIGINAL_GOAL").unwrap() < text.find("NEW_REQUEST").unwrap());
    let contexts = continued
        .iter()
        .filter(|m| m.message_id.starts_with("request-context:"))
        .collect::<Vec<_>>();
    assert_eq!(
        contexts.len(),
        1,
        "compaction must not restore initial context after the newer live snapshot"
    );
    assert_eq!(contexts[0].message_id, "request-context:live");
    let saved = store.load_current_messages(&conversation_id).await.unwrap();
    assert_eq!(
        saved
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .count(),
        1
    );
    assert!(serde_json::to_string(continued)
        .unwrap()
        .contains("NEW_WORKSPACE"));
    assert!(serde_json::to_string(continued)
        .unwrap()
        .contains("ORIGINAL_GOAL"));
}
