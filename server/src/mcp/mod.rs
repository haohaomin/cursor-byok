//! Local MCP gateway. Each backend operation owns its connection and credentials.
mod backend;
mod diagnostics;
mod handler;
mod http;

use std::{sync::Arc, time::Duration};

use tokio::sync::Semaphore;

use crate::store::Store;

pub use http::router;

pub(crate) const MAX_RESULT_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const LIST_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const CALL_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone)]
pub struct Gateway {
    pub(crate) store: Store,
    operations: Arc<Semaphore>,
    sessions: Arc<Semaphore>,
    requests: Arc<Semaphore>,
    address: Option<std::net::SocketAddr>,
}

impl Gateway {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            operations: Arc::new(Semaphore::new(8)),
            sessions: Arc::new(Semaphore::new(32)),
            requests: Arc::new(Semaphore::new(64)),
            address: None,
        }
    }
}
