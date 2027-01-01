//! Identify interrupted Runs and open traces eligible for a confirmed reset.
use crate::Result;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteLockingMode},
    Connection, SqliteConnection,
};
use std::{collections::HashSet, time::Duration};

// A Run remains resumable after a crash. Remember its exact owner and progress
// without settling it, and only if no other WAL connection could own it.
#[derive(Default)]
pub(crate) struct InterruptedRuns {
    owners: HashSet<Owner>,
    traces: HashSet<(String, i64)>,
}

#[derive(Eq, Hash, PartialEq, sqlx::FromRow)]
struct Owner {
    run_id: String,
    conversation_id: String,
    created_at_ms: i64,
    updated_at_ms: i64,
    head_checkpoint_id: i64,
    provider_call_index: i64,
}

impl InterruptedRuns {
    const OWNERS: &'static str =
        "SELECT r.run_id, r.conversation_id, r.created_at_ms, r.updated_at_ms,
                r.head_checkpoint_id, r.provider_call_index
         FROM conversations c JOIN runs r ON r.run_id = c.active_run_id
         WHERE r.status='running' AND r.conversation_id = c.conversation_id";

    const LINKED_TRACES: &'static str =
        "SELECT t.request_id, t.received_at_ms FROM cursor_run_traces t
         WHERE t.route='local_byok' AND t.finished_at_ms IS NULL AND EXISTS (
             SELECT 1 FROM runs r WHERE r.cursor_request_id=t.request_id
               AND (t.conversation_id IS NULL OR r.conversation_id=t.conversation_id)
         )";

    pub(crate) async fn before_open(options: &SqliteConnectOptions) -> Self {
        if !options.get_filename().is_file() {
            return Self::default();
        }
        // EXCLUSIVE must be set before the first WAL access. Use a separate
        // connection. Allow a closing WAL handle a short grace period without
        // inheriting the normal five-second timeout for every second instance.
        let options = options
            .clone()
            .create_if_missing(false)
            // Sharing a pager within one process bypasses the independent
            // lock check, even with EXCLUSIVE requested.
            .shared_cache(false)
            .locking_mode(SqliteLockingMode::Exclusive)
            .busy_timeout(Duration::from_millis(100));
        let snapshot = async {
            let mut db = SqliteConnection::connect_with(&options).await?;
            let mut tx = db.begin_with("BEGIN EXCLUSIVE").await?;
            let owners = sqlx::query_as::<_, Owner>(Self::OWNERS)
                .fetch_all(&mut *tx)
                .await?;
            let traces = sqlx::query_as::<_, (String, i64)>(Self::LINKED_TRACES)
                .fetch_all(&mut *tx)
                .await?;
            tx.rollback().await?;
            db.close().await?;
            Ok::<_, sqlx::Error>(Self {
                owners: owners.into_iter().collect(),
                traces: traces.into_iter().collect(),
            })
        };
        snapshot.await.unwrap_or_else(|error| {
            tracing::debug!(%error, "retaining all persisted Run owners");
            Self::default()
        })
    }

    pub(super) async fn busy(&self, db: &mut SqliteConnection) -> Result<bool> {
        let (active, running): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(active_run_id), (SELECT COUNT(*) FROM runs WHERE status='running')
             FROM conversations",
        )
        .fetch_one(&mut *db)
        .await?;
        if active != running || active > self.owners.len() as i64 {
            return Ok(true);
        }
        if active == 0 {
            return Ok(false);
        }
        let owners = sqlx::query_as::<_, Owner>(Self::OWNERS)
            .fetch_all(db)
            .await?;
        Ok(
            owners.len() as i64 != active
                || owners.iter().any(|owner| !self.owners.contains(owner)),
        )
    }

    pub(super) async fn finish_traces(&self, db: &mut SqliteConnection) -> Result<bool> {
        // A follow-up may already have cancelled the interrupted Run. Never
        // sever a live trace's last link if we couldn't establish ownership.
        let linked = sqlx::query_as::<_, (String, i64)>(Self::LINKED_TRACES)
            .fetch_all(&mut *db)
            .await?;
        if linked.iter().any(|trace| !self.traces.contains(trace)) {
            return Ok(false);
        }
        let now = crate::store::now_ms();
        for (request, _) in linked {
            sqlx::query(
                "UPDATE cursor_run_traces SET status='error', finished_at_ms=?,
                      error_message='Interrupted trace closed by conversation cleanup'
                 WHERE request_id=?",
            )
            .bind(now)
            .bind(request)
            .execute(&mut *db)
            .await?;
        }
        Ok(true)
    }
}
