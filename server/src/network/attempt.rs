//! Connection observations scoped to one model-group candidate, never to a pool.
use super::ProxyRoute;
use std::{future::Future, sync::Arc, time::Duration};

#[derive(Clone, Copy, Default)]
pub(crate) enum Phase {
    #[default]
    Waiting,
    Connecting,
    Rejected {
        status: u16,
        retry_after: Option<u64>,
    },
}

/// The connection deadline and route belong to one candidate attempt.
/// Capture the route under the same lock as its client, including cache hits.
/// The pool can change again before the request reports a failure.
pub struct ConnectionAttempt {
    pub(crate) timeout: Duration,
    pub(super) route: parking_lot::Mutex<Option<ProxyRoute>>,
    phase: parking_lot::Mutex<Phase>,
}

impl ConnectionAttempt {
    pub fn new(timeout: Duration) -> Self {
        Self {
            timeout,
            route: Default::default(),
            phase: Default::default(),
        }
    }

    pub(crate) fn phase(&self) -> Phase {
        *self.phase.lock()
    }

    pub(crate) fn set_phase(&self, phase: Phase) {
        *self.phase.lock() = phase;
    }

    pub(crate) async fn send<F: Future>(self: &Arc<Self>, send: F) -> F::Output {
        ACTIVE.scope(self.clone(), send).await
    }

    pub(crate) fn route(&self) -> Option<ProxyRoute> {
        *self.route.lock()
    }
}

impl std::fmt::Debug for ConnectionAttempt {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConnectionAttempt")
            .field("timeout", &self.timeout)
            .finish_non_exhaustive()
    }
}

// A pooled client serves concurrent requests. Observe only the connector
// polled by this send, not the time the upstream takes to produce headers.
tokio::task_local! {
    static ACTIVE: Arc<ConnectionAttempt>;
}

async fn track_connect<F: Future>(connect: F) -> F::Output {
    let _ = ACTIVE.try_with(|attempt| attempt.set_phase(Phase::Connecting));
    let result = connect.await;
    let _ = ACTIVE.try_with(|attempt| attempt.set_phase(Phase::Waiting));
    result
}

pub(super) fn configure(
    builder: reqwest::ClientBuilder,
    timeout: Duration,
) -> reqwest::ClientBuilder {
    builder
        .connect_timeout(timeout)
        .connector_layer(tower::util::MapFutureLayer::new(track_connect))
}
