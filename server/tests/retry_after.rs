//! Tests automatic Run retry timing with a local scripted provider.
#[path = "support/fixtures.rs"]
mod fixtures;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use cursor_server::{
    model::{
        ConversationId, ModelInvocation, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId,
        RunKind,
    },
    provider::{failure::ProviderFailure, Provider, ProviderStream},
    run::{self, RunEngine, RunEvent, RunFailure, RunHandle, RunOutcome, RunSession},
};
use tokio::{sync::mpsc, task::JoinHandle, time};
use tokio_util::sync::CancellationToken;

struct ScriptedProvider {
    first_failure: Mutex<Option<ProviderFailure>>,
    calls: mpsc::UnboundedSender<time::Instant>,
}

impl Provider for ScriptedProvider {
    fn stream(&self, _: ModelInvocation, _: CancellationToken) -> ProviderStream {
        match self.first_failure.lock().unwrap().take() {
            Some(failure) => {
                let calls = self.calls.clone();
                Box::pin(futures_util::stream::once(async move {
                    // Record when the synthetic upstream error becomes available.
                    calls.send(time::Instant::now()).unwrap();
                    Err(failure.into())
                }))
            }
            None => {
                self.calls.send(time::Instant::now()).unwrap();
                Box::pin(futures_util::stream::pending())
            }
        }
    }
}

struct RetryRun {
    _directory: tempfile::TempDir,
    first_failure_at: time::Instant,
    calls: mpsc::UnboundedReceiver<time::Instant>,
    outcome: JoinHandle<RunOutcome>,
    session: RunSession,
    handle: RunHandle,
}

impl RetryRun {
    async fn start(failure: ProviderFailure) -> Self {
        let (_directory, store) = fixtures::temp_store().await;
        let conversation_id = ConversationId::new("retry-after-conversation");
        let base_checkpoint_id = store.ensure_conversation(&conversation_id).await.unwrap();
        let prepared = PreparedRun {
            run_id: RunId::new("retry-after-run"),
            cursor_request_id: None,
            conversation_id,
            kind: RunKind::Root,
            model: ModelSpec::new("fictional-model"),
            prompt: PromptSpec {
                instructions: String::new(),
                tools: vec![],
            },
            initial_messages: Vec::new(),
            action: RunAction::Resume {
                pending_tool_round: None,
            },
            base_checkpoint_id,
        };
        let (tx, mut calls) = mpsc::unbounded_channel();
        let provider = Arc::new(ScriptedProvider {
            first_failure: Mutex::new(Some(failure)),
            calls: tx,
        });
        let (port, session, handle) = run::channel(prepared.run_id.clone(), 32);
        let cancellation = handle.cancellation();
        let outcome = tokio::spawn(async move {
            RunEngine::new(store, provider, None)
                .run(prepared, port, cancellation)
                .await
        });
        let first_failure_at = time::timeout(Duration::from_secs(5), calls.recv())
            .await
            .unwrap()
            .expect("first provider failure was not observed");
        Self {
            _directory,
            first_failure_at,
            calls,
            outcome,
            session,
            handle,
        }
    }

    async fn next_decision(&mut self) -> RunEvent {
        loop {
            let event = time::timeout(Duration::from_secs(5), self.session.events.recv())
                .await
                .unwrap()
                .unwrap();
            match event {
                RunEvent::MessagesCommitted(committed) => committed.barrier.complete(Ok(())),
                RunEvent::ModelAttemptFailed { .. } | RunEvent::Ended(_) => return event,
                _ => {}
            }
        }
    }
}

#[tokio::test]
async fn retry_after_is_the_minimum_delay_for_an_automatic_model_retry() {
    let mut run = RetryRun::start(ProviderFailure::http(429, "busy".into(), Some(30))).await;
    assert!(matches!(
        run.next_decision().await,
        RunEvent::ModelAttemptFailed { attempt: 1, .. }
    ));
    time::pause();
    let early = time::timeout(Duration::from_secs(6), run.calls.recv()).await;
    assert!(
        early.is_err(),
        "the provider was called again while still throttled: {early:?}"
    );
    let second_call_at = time::timeout(Duration::from_secs(26), run.calls.recv())
        .await
        .unwrap()
        .expect("automatic retry was not dispatched within the allowed window");
    let wait = second_call_at.saturating_duration_since(run.first_failure_at);
    assert!(
        wait >= Duration::from_secs(30),
        "provider retried after {wait:?}, before Retry-After elapsed"
    );
    time::resume();
    run.handle.cancellation().cancel();
    assert_eq!(run.outcome.await.unwrap(), RunOutcome::Cancelled);
}

#[tokio::test]
async fn cancelling_an_upstream_wait_does_not_start_another_provider_call() {
    let mut run = RetryRun::start(ProviderFailure::http(503, "busy".into(), Some(30))).await;
    assert!(matches!(
        run.next_decision().await,
        RunEvent::ModelAttemptFailed { attempt: 1, .. }
    ));
    run.handle.cancellation().cancel();
    assert_eq!(
        time::timeout(Duration::from_secs(5), run.outcome)
            .await
            .unwrap()
            .unwrap(),
        RunOutcome::Cancelled
    );
    assert!(run.calls.try_recv().is_err());
}

#[tokio::test]
async fn retry_after_above_the_wait_budget_keeps_the_original_terminal_error() {
    let failure = ProviderFailure::http(503, "maintenance".into(), Some(61));
    let mut run = RetryRun::start(failure.clone()).await;
    let expected = RunOutcome::Failed(RunFailure::Upstream(failure));
    assert!(
        matches!(run.next_decision().await, RunEvent::Ended(ref outcome) if *outcome == expected)
    );
    assert_eq!(run.outcome.await.unwrap(), expected);
    assert!(run.calls.try_recv().is_err());
}
