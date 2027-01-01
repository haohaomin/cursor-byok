//! Initializes and configures SQLite storage.
use std::{str::FromStr, sync::Arc, time::Duration};

use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    Connection, SqlitePool,
};

use crate::Result;

use super::{migrations, writer::WriteCoordinator};

#[derive(Clone)]
pub struct Store {
    pub(crate) pool: SqlitePool,
    pub(crate) writes: Arc<WriteCoordinator>,
}

impl Store {
    pub async fn connect(database_url: &str) -> Result<Self> {
        let options = SqliteConnectOptions::from_str(database_url)?
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full)
            .busy_timeout(Duration::from_secs(5));
        let database_path = options.get_filename().to_owned();
        let interrupted = super::InterruptedRuns::before_open(&options).await;
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .after_release(|connection, _| {
                Box::pin(async move {
                    if connection.is_in_transaction() {
                        // Transaction::drop queues a rollback on SQLite's worker.
                        // Flush it before deciding whether this connection is clean.
                        connection.ping().await?;
                    }
                    // SQLite can roll back automatically while SQLx retains its
                    // depth. A successful ping alone does not detect that state.
                    if connection.is_in_transaction() {
                        tracing::warn!("discarding SQLite connection with unfinished transaction");
                        return Ok(false);
                    }
                    Ok(true)
                })
            })
            .connect_with(options)
            .await?;
        migrations::run(&pool, &database_path).await?;
        Ok(Self {
            pool,
            writes: Arc::new(WriteCoordinator::new(interrupted)),
        })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Keep the WAL open while serving, without holding a transaction or
    /// reducing pool capacity. Even if every idle connection gets recycled,
    /// another server's startup probe must not classify our Runs as interrupted.
    pub(crate) async fn keep_database_open(&self) -> Result<sqlx::SqliteConnection> {
        let mut connection = self.pool.acquire().await?.detach();
        sqlx::query("SELECT 1 FROM sqlite_schema LIMIT 1")
            .execute(&mut connection)
            .await?;
        Ok(connection)
    }

    #[cfg(test)]
    pub(crate) async fn counting_checkouts() -> (Self, impl Fn() -> usize) {
        use std::sync::{
            atomic::{AtomicUsize, Ordering::Relaxed},
            Arc,
        };

        let checkouts = Arc::new(AtomicUsize::new(0));
        let count = checkouts.clone();
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .before_acquire(move |_, _| {
                count.fetch_add(1, Relaxed);
                Box::pin(async { Ok(true) })
            })
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let store = Self {
            pool,
            writes: Default::default(),
        };
        (store, move || checkouts.load(Relaxed))
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
