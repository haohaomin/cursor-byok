//! Serializes SQLite writes and tracks call records still being finalized.
use std::sync::Arc;

use tokio::sync::{Mutex, MutexGuard};
use tokio_util::task::TaskTracker;

#[derive(Clone, Default)]
pub(crate) struct WriteCoordinator {
    lock: Arc<Mutex<()>>,
    pub(crate) pending_call_finishes: TaskTracker,
}

impl WriteCoordinator {
    pub(crate) async fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().await
    }

    pub(crate) async fn drain_call_finishes(&self) {
        self.pending_call_finishes.close();
        self.pending_call_finishes.wait().await;
    }
}
