//! Resolving configuration must preserve committed inputs and remain cancellable.
use super::*;
use cursor_server::{
    model::{
        ConversationId, ModelInvocation, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId,
        RunKind,
    },
    provider::{Provider, ProviderStream},
    run::{self, CommitCause, RunEngine, RunEvent, RunOutcome},
};
use futures_util::future::BoxFuture;
use tokio::{
    sync::Notify,
    time::{timeout, Duration},
};
use tokio_util::sync::CancellationToken;

struct ResolvingProvider {
    started: Arc<Notify>,
    fail: bool,
}

impl Provider for ResolvingProvider {
    fn resolve_model<'a>(
        &'a self,
        _: ModelSpec,
        _: &'a str,
        _run: &'a cursor_server::model::ModelRunState,
    ) -> BoxFuture<'a, cursor_server::Result<ModelSpec>> {
        Box::pin(async move {
            self.started.notify_one();
            if self.fail {
                return Err(Error::Config("invalid output limit".into()));
            }
            std::future::pending().await
        })
    }

    fn stream(&self, _: ModelInvocation, _: CancellationToken) -> ProviderStream {
        panic!("unresolved configuration must not dispatch a model call")
    }
}

#[tokio::test]
async fn failed_resolution_keeps_the_initial_checkpoint() {
    check(true).await;
}

#[tokio::test]
async fn pending_resolution_can_be_cancelled_without_losing_input() {
    check(false).await;
}

async fn check(fail: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let conversation_id = ConversationId::new("resolution");
    let base_checkpoint_id = store.ensure_conversation(&conversation_id).await.unwrap();
    let user = fixtures::user("user", "keep this input");
    let prepared = PreparedRun {
        run_id: RunId::new("run"),
        cursor_request_id: None,
        conversation_id: conversation_id.clone(),
        kind: RunKind::Root,
        model: ModelSpec::new("model"),
        prompt: PromptSpec {
            instructions: String::new(),
            tools: Vec::new(),
        },
        initial_messages: vec![user.clone()],
        action: RunAction::Start,
        base_checkpoint_id,
    };
    let started = Arc::new(Notify::new());
    let provider = Arc::new(ResolvingProvider {
        started: started.clone(),
        fail,
    });
    let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
    let cancellation = handle.cancellation();
    let task = tokio::spawn({
        let store = store.clone();
        async move {
            RunEngine::new(store, provider, None)
                .run(prepared, port, cancellation)
                .await
        }
    });
    let event = timeout(Duration::from_secs(5), session.events.recv())
        .await
        .unwrap()
        .unwrap();
    let RunEvent::MessagesCommitted(committed) = event else {
        panic!("input must commit first")
    };
    assert_eq!(committed.cause, CommitCause::InitialMessages);
    committed.barrier.complete(Ok(()));
    timeout(Duration::from_secs(5), started.notified())
        .await
        .unwrap();
    if !fail {
        handle.cancellation().cancel();
    }
    let outcome = timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
    if fail {
        assert!(matches!(outcome, RunOutcome::Failed(_)));
    } else {
        assert_eq!(outcome, RunOutcome::Cancelled);
    }
    assert_eq!(
        store.load_current_messages(&conversation_id).await.unwrap(),
        vec![user]
    );
}
