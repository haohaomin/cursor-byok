//! Provides deterministic provider streams for integration tests.
#![allow(dead_code)]

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use cursor_server::{
    model::{ModelCallState, ModelInvocation, ModelRequest},
    provider::{ModelEvent, Provider, ProviderStream},
    Error,
};
use futures_util::{stream, StreamExt};
use tokio_util::sync::CancellationToken;

enum FakeResponse {
    Events(Vec<Result<ModelEvent, Error>>),
    Gated {
        ready: Arc<tokio::sync::Notify>,
        events: Vec<Result<ModelEvent, Error>>,
    },
    Pending,
    EventsThenPending(Vec<ModelEvent>),
}

#[derive(Clone, Default)]
pub struct FakeProvider {
    responses: Arc<Mutex<VecDeque<FakeResponse>>>,
    requests: Arc<Mutex<Vec<ModelRequest>>>,
    call_states: Arc<Mutex<Vec<Arc<ModelCallState>>>>,
    cancellations: Arc<Mutex<Vec<CancellationToken>>>,
}

impl FakeProvider {
    pub fn push(&self, events: Vec<ModelEvent>) {
        self.push_results(events.into_iter().map(Ok).collect());
    }
    pub fn push_results(&self, events: Vec<Result<ModelEvent, Error>>) {
        self.responses
            .lock()
            .unwrap()
            .push_back(FakeResponse::Events(events));
    }
    pub fn push_error(&self, error: Error) {
        self.responses
            .lock()
            .unwrap()
            .push_back(FakeResponse::Events(vec![Err(error)]));
    }
    pub fn push_events_then_pending(&self, events: Vec<ModelEvent>) {
        self.responses
            .lock()
            .unwrap()
            .push_back(FakeResponse::EventsThenPending(events));
    }
    pub fn push_pending(&self) {
        self.responses
            .lock()
            .unwrap()
            .push_back(FakeResponse::Pending);
    }
    pub fn push_gated(&self, events: Vec<ModelEvent>) -> Arc<tokio::sync::Notify> {
        self.push_gated_results(events.into_iter().map(Ok).collect())
    }
    pub fn push_gated_results(
        &self,
        events: Vec<Result<ModelEvent, Error>>,
    ) -> Arc<tokio::sync::Notify> {
        let ready = Arc::new(tokio::sync::Notify::new());
        self.responses
            .lock()
            .unwrap()
            .push_back(FakeResponse::Gated {
                ready: ready.clone(),
                events,
            });
        ready
    }
    pub fn call_states(&self) -> Vec<Arc<ModelCallState>> {
        self.call_states.lock().unwrap().clone()
    }
    pub fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap().clone()
    }
    pub fn cancellations(&self) -> Vec<CancellationToken> {
        self.cancellations.lock().unwrap().clone()
    }
}

impl Provider for FakeProvider {
    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        self.call_states.lock().unwrap().push(invocation.call_state);
        self.cancellations.lock().unwrap().push(cancellation);
        self.requests.lock().unwrap().push(invocation.request);
        let events = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("fake response configured");
        match events {
            FakeResponse::Events(events) => Box::pin(stream::iter(events)),
            FakeResponse::Gated { ready, events } => Box::pin(
                stream::once(async move {
                    ready.notified().await;
                    events
                })
                .flat_map(stream::iter),
            ),
            FakeResponse::Pending => Box::pin(stream::pending()),
            FakeResponse::EventsThenPending(events) => {
                Box::pin(stream::iter(events.into_iter().map(Ok)).chain(stream::pending()))
            }
        }
    }
}
