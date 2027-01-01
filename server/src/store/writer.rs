//! Serializes SQLite writes and tracks call records still being finalized.
use tokio::sync::{Mutex, MutexGuard};
use tokio_util::task::TaskTracker;

// SQLite data_version values are comparable only on the same connection.
// Keep one idle handle per outstanding preview, never a read transaction.
pub(crate) struct HistoryPreview {
    pub(super) ticket: uuid::Uuid,
    pub(super) data_version: i64,
    pub(super) db: sqlx::SqliteConnection,
}

#[derive(Default)]
pub(crate) struct WriteCoordinator {
    // A confirmation is valid only until the next coordinated write.
    lock: Mutex<Option<HistoryPreview>>,
    pub(super) interrupted: super::InterruptedRuns,
    pub(crate) pending_call_finishes: TaskTracker,
}

impl WriteCoordinator {
    pub(super) fn new(interrupted: super::InterruptedRuns) -> Self {
        Self {
            interrupted,
            ..Self::default()
        }
    }

    pub(crate) async fn lock(&self) -> MutexGuard<'_, Option<HistoryPreview>> {
        let mut guard = self.lock.lock().await;
        *guard = None;
        guard
    }

    pub(super) async fn confirm_history_cleanup(
        &self,
        ticket: &str,
    ) -> Option<(MutexGuard<'_, Option<HistoryPreview>>, HistoryPreview)> {
        let mut guard = self.lock.lock().await;
        if guard.as_ref()?.ticket != uuid::Uuid::parse_str(ticket).ok()? {
            return None;
        }
        let preview = guard.take()?;
        Some((guard, preview))
    }

    pub(crate) async fn drain_call_finishes(&self) {
        self.pending_call_finishes.close();
        self.pending_call_finishes.wait().await;
    }
}
