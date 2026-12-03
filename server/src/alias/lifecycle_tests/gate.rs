//! Test-only scheduling; every request still uses the real resolver and router.
use crate::{
    model::{ModelInvocation, ModelRunState, ModelSpec},
    provider::{Provider, ProviderRouter, ProviderStream},
    Result,
};
use futures_util::{future::BoxFuture, StreamExt};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct State {
    run: Option<String>,
    cancellation: Option<CancellationToken>,
    released: bool,
}

#[derive(Default)]
pub(super) struct Guard {
    state: Mutex<State>,
    resume: Condvar,
    entered: Notify,
}

impl Guard {
    pub async fn entered(&self) -> String {
        self.entered.notified().await;
        self.state.lock().unwrap().run.clone().unwrap()
    }
    pub async fn cancelled(&self) {
        let token = self.state.lock().unwrap().cancellation.clone().unwrap();
        token.cancelled().await;
    }
    pub fn release(&self) {
        self.state.lock().unwrap().released = true;
        self.resume.notify_all();
    }
    fn before_dispatch(&self, run: &str, cancellation: CancellationToken) {
        let mut state = self.state.lock().unwrap();
        if state.run.is_some() {
            return;
        }
        state.run = Some(run.into());
        state.cancellation = Some(cancellation);
        self.entered.notify_one();
        let (state, _) = self
            .resume
            .wait_timeout_while(state, Duration::from_secs(15), |state| !state.released)
            .unwrap();
        assert!(state.released, "test scheduling gate was not released");
    }
}

pub(super) struct GatedRouter {
    pub router: ProviderRouter,
    pub gate: Option<Arc<Guard>>,
    pub calls: Arc<Mutex<Vec<ModelInvocation>>>,
}

impl Provider for GatedRouter {
    fn resolve_model<'a>(
        &'a self,
        model: ModelSpec,
        conversation: &'a str,
        run: &'a ModelRunState,
    ) -> BoxFuture<'a, Result<ModelSpec>> {
        self.router.resolve_model(model, conversation, run)
    }
    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        self.calls.lock().unwrap().push(invocation.clone());
        let router = self.router.clone();
        let gate = self.gate.clone();
        Box::pin(async_stream::try_stream! {
            if let Some(gate) = gate { gate.before_dispatch(&invocation.run_id, cancellation.clone()); }
            let mut stream = router.stream(invocation, cancellation);
            while let Some(event) = stream.next().await { yield event?; }
        })
    }
}
