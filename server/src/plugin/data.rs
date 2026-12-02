//! Stores plugin-owned JSON with private permissions and atomic replacement.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};

use parking_lot::Mutex;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::{config, Error, Result};

#[derive(Clone)]
pub struct PluginDataStore {
    root: PathBuf,
    locks: Arc<Mutex<HashMap<String, Arc<AsyncMutex<()>>>>>,
}

impl PluginDataStore {
    pub fn managed() -> Result<Self> {
        Self::new(config::managed_data_dir()?.join("plugins/data"))
    }

    #[cfg(test)]
    pub(super) fn for_test(root: PathBuf) -> Result<Self> {
        Self::new(root)
    }

    fn new(root: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&root)?;
        set_directory_permissions(&root)?;
        Ok(Self {
            root,
            locks: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub async fn read(&self, plugin_id: &str, key: &str) -> Result<serde_json::Value> {
        let path = self.path(plugin_id, key)?;
        let lock = self.lock(plugin_id);
        let guard = lock.lock_owned().await;
        tokio::task::spawn_blocking(move || {
            // A cancelled async read leaves its blocking file IO running too.
            // Keep cleanup and reset waiting until that file handle is closed.
            let _guard = guard;
            match std::fs::read(&path) {
                Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    Ok(serde_json::Value::Null)
                }
                Err(error) => Err(Error::Config(format!(
                    "plugin data read failed at {}: {error}",
                    path.display()
                ))),
            }
        })
        .await
        .expect("plugin data read task panicked")
    }

    pub async fn update(
        &self,
        plugin_id: &str,
        key: &str,
        value: &serde_json::Value,
    ) -> Result<()> {
        let path = self.path(plugin_id, key)?;
        let lock = self.lock(plugin_id);
        let guard = lock.lock_owned().await;
        self.write_locked(&path, key, value, guard)
            .await
            // 带上具体路径,Windows 上的拒绝访问才能定位到是哪一步。
            .map_err(|error| {
                Error::Config(format!(
                    "plugin data write failed at {}: {error}",
                    path.display()
                ))
            })
    }

    /// 全程使用同步 IO 在阻塞线程完成:tokio 异步文件的关闭是延迟的,
    /// 替换前句柄可能仍被本进程持有;同步写入保证替换时句柄已确定关闭。
    async fn write_locked(
        &self,
        path: &Path,
        key: &str,
        value: &serde_json::Value,
        guard: OwnedMutexGuard<()>,
    ) -> Result<()> {
        let directory = path
            .parent()
            .expect("plugin data path has a parent")
            .to_owned();
        let temporary = directory.join(format!(".{key}.{}.tmp", uuid::Uuid::new_v4()));
        let target = path.to_owned();
        let bytes = serde_json::to_vec_pretty(value)?;
        tokio::task::spawn_blocking(move || {
            // Cancelling the caller does not cancel blocking IO. Keep the plugin
            // lock through replacement so later readers, writers and clears wait.
            let _guard = guard;
            // Windows 上杀软或索引器会短暂锁住新建文件,任何一步都可能
            // 拒绝访问,因此把整个序列作为一个整体重试。
            let mut attempts = 0;
            loop {
                match write_once(&directory, &temporary, &target, &bytes) {
                    Ok(()) => return Ok(()),
                    Err((step, error)) if attempts < 20 && transient(&error) => {
                        attempts += 1;
                        tracing::debug!(step, attempts, %error, "retrying plugin data write");
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    Err((step, error)) => {
                        let _ = std::fs::remove_file(&temporary);
                        tracing::warn!(
                            path = %target.display(),
                            step,
                            attempts,
                            %error,
                            "plugin data write failed"
                        );
                        return Err(Error::Config(format!("{step}: {error}")));
                    }
                }
            }
        })
        .await
        .expect("plugin data write task panicked")
    }

    pub async fn clear(&self, plugin_id: &str) -> Result<()> {
        validate_component(plugin_id, "plugin id")?;
        super::manifest::validate_id(plugin_id, "plugin id")?;
        let lock = self.lock(plugin_id);
        let guard = lock.lock_owned().await;
        let path = self.root.join(plugin_id);
        tokio::task::spawn_blocking(move || {
            // Deletion also survives cancellation of the async caller. A newly
            // imported configuration must not race this earlier cleanup.
            let _guard = guard;
            match std::fs::remove_dir_all(&path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(Error::Config(format!(
                    "plugin data cleanup failed at {}: {error}",
                    path.display()
                ))),
            }
        })
        .await
        .expect("plugin data cleanup task panicked")
    }

    fn path(&self, plugin_id: &str, key: &str) -> Result<PathBuf> {
        validate_component(plugin_id, "plugin id")?;
        super::manifest::validate_id(plugin_id, "plugin id")?;
        validate_component(key, "plugin data key")?;
        Ok(self.root.join(plugin_id).join(format!("{key}.json")))
    }

    fn lock(&self, plugin_id: &str) -> Arc<AsyncMutex<()>> {
        self.locks
            .lock()
            .entry(plugin_id.to_owned())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }

    /// The caller must first prevent new operations from registering plugin locks.
    /// Keep these guards through parent-directory removal, including detached IO.
    pub(super) async fn lock_all(&self) -> Vec<OwnedMutexGuard<()>> {
        let locks = self.locks.lock().values().cloned().collect::<Vec<_>>();
        let mut guards = Vec::with_capacity(locks.len());
        for lock in locks {
            guards.push(lock.lock_owned().await);
        }
        guards
    }
}

/// 单次完整写入:建目录、写临时文件、落盘、原子替换。
/// 失败时返回失败步骤的标签,供上层区分重试与报错。
fn write_once(
    directory: &Path,
    temporary: &Path,
    target: &Path,
    bytes: &[u8],
) -> std::result::Result<(), (&'static str, std::io::Error)> {
    use std::io::Write;
    std::fs::create_dir_all(directory).map_err(|error| ("create data directory", error))?;
    let _ = set_directory_permissions(directory);
    let mut file =
        std::fs::File::create(temporary).map_err(|error| ("create temporary file", error))?;
    file.write_all(bytes)
        .map_err(|error| ("write temporary file", error))?;
    file.sync_all()
        .map_err(|error| ("sync temporary file", error))?;
    drop(file);
    let _ = set_file_permissions(temporary);
    // Replace atomically. Never delete the last valid rotated credential before replacement.
    std::fs::rename(temporary, target).map_err(|error| ("replace target file", error))?;
    let _ = set_file_permissions(target);
    Ok(())
}

/// Windows 下拒绝访问(5)与共享冲突(32)通常是杀软或索引器的
/// 瞬时锁定,值得重试;其余错误与其他平台一律直接失败。
fn transient(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        const ACCESS_DENIED: i32 = 5;
        const SHARING_VIOLATION: i32 = 32;
        matches!(
            error.raw_os_error(),
            Some(ACCESS_DENIED | SHARING_VIOLATION)
        )
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

fn validate_component(value: &str, label: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        return Err(Error::Config(format!("invalid {label}: {value}")));
    }
    Ok(())
}

fn set_directory_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

fn set_file_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn plugin_data_paths_reject_noncanonical_plugin_ids() {
        let mut accepted = Vec::new();
        for id in [".", "..", "...", "test.plugin.", "Test.Plugin"] {
            let root = tempfile::tempdir().unwrap();
            let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
            // Check before starting any destructive IO: these IDs must never
            // resolve to a plugin data path in the first place.
            if store.path(id, "tokens").is_ok() {
                accepted.push(id);
                continue;
            }
            assert!(store.read(id, "tokens").await.is_err());
            assert!(store
                .update(id, "tokens", &serde_json::json!("rejected"))
                .await
                .is_err());
            assert!(store.clear(id).await.is_err());
            assert!(store.root.is_dir());
        }
        assert!(
            accepted.is_empty(),
            "accepted invalid plugin IDs: {accepted:?}"
        );
    }

    #[test]
    fn cancelled_read_retains_lock_until_disk_read_finishes() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            store
                .update("test.plugin", "tokens", &serde_json::json!("original"))
                .await
                .unwrap();
            let (release, wait) = std::sync::mpsc::channel();
            let (started, ready) = tokio::sync::oneshot::channel();
            let blocker = tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                let _ = wait.recv();
            });
            ready.await.unwrap();
            let mut read = Box::pin(store.read("test.plugin", "tokens"));
            assert!(futures_util::poll!(&mut read).is_pending());
            drop(read);
            let still_locked = store.lock("test.plugin").try_lock().is_err();
            let mut reset_barrier = Box::pin(store.lock_all());
            let reset_waited = futures_util::poll!(&mut reset_barrier).is_pending();
            drop(reset_barrier);
            release.send(()).unwrap();
            blocker.await.unwrap();
            assert!(
                still_locked,
                "cancelled read released the lock before disk completion"
            );
            assert!(reset_waited, "reset did not wait for the cancelled read");
            assert_eq!(
                store.read("test.plugin", "tokens").await.unwrap(),
                "original"
            );
            store.clear("test.plugin").await.unwrap();
            assert!(store.read("test.plugin", "tokens").await.unwrap().is_null());
        });
    }

    #[test]
    #[cfg(unix)]
    fn cancelled_active_read_retains_lock_until_file_closes() {
        use std::io::Write;

        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let path = store.path("test.plugin", "tokens").unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        assert!(std::process::Command::new("mkfifo")
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (release, wait) = std::sync::mpsc::channel();
            let (opened, ready) = tokio::sync::oneshot::channel();
            let writer = std::thread::spawn(move || {
                // FIFO write-only open completes only once the real reader opens
                // its handle. Keep that handle blocked on data/EOF until released.
                let mut file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
                let _ = opened.send(());
                let _ = wait.recv();
                file.write_all(b"\"finished\"").unwrap();
            });
            let mut read = Box::pin(store.read("test.plugin", "tokens"));
            assert!(futures_util::poll!(&mut read).is_pending());
            tokio::time::timeout(std::time::Duration::from_secs(10), ready)
                .await
                .expect("the real file read did not open its handle")
                .unwrap();
            drop(read);
            let still_locked = store.lock("test.plugin").try_lock().is_err();
            let mut reset_barrier = Box::pin(store.lock_all());
            let reset_waited = futures_util::poll!(&mut reset_barrier).is_pending();
            drop(reset_barrier);
            release.send(()).unwrap();
            writer.join().unwrap();
            assert!(still_locked, "cancelled active read released its data lock");
            assert!(reset_waited, "reset passed an active cancelled read");
            store.clear("test.plugin").await.unwrap();
            assert!(store.read("test.plugin", "tokens").await.unwrap().is_null());
        });
    }

    #[test]
    fn cancelled_clear_retains_lock_until_directory_removal_finishes() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            store
                .update("test.plugin", "tokens", &serde_json::json!("old"))
                .await
                .unwrap();
            let (release, wait) = std::sync::mpsc::channel();
            let (started, ready) = tokio::sync::oneshot::channel();
            let blocker = tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                let _ = wait.recv();
            });
            ready.await.unwrap();
            let mut clear = Box::pin(store.clear("test.plugin"));
            assert!(futures_util::poll!(&mut clear).is_pending());
            drop(clear);
            let still_locked = store.lock("test.plugin").try_lock().is_err();
            release.send(()).unwrap();
            blocker.await.unwrap();
            assert!(
                still_locked,
                "cancelled clear released the lock before directory removal"
            );
            assert!(store.read("test.plugin", "tokens").await.unwrap().is_null());
            // Recreating configuration must wait for old cleanup, never race it.
            store
                .update("test.plugin", "tokens", &serde_json::json!("new"))
                .await
                .unwrap();
            assert_eq!(store.read("test.plugin", "tokens").await.unwrap(), "new");
        });
    }

    #[tokio::test]
    async fn read_errors_release_lock_and_missing_values_remain_null() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        assert!(store.read("test.plugin", "tokens").await.unwrap().is_null());
        store
            .update("test.plugin", "tokens", &serde_json::json!("saved"))
            .await
            .unwrap();
        let path = store.path("test.plugin", "tokens").unwrap();
        std::fs::write(&path, "invalid json").unwrap();
        assert!(store.read("test.plugin", "tokens").await.is_err());
        assert!(store.lock("test.plugin").try_lock().is_ok());
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(store.read("test.plugin", "tokens").await.is_err());
        assert!(store.lock("test.plugin").try_lock().is_ok());
        std::fs::remove_dir(&path).unwrap();
        store
            .update("test.plugin", "tokens", &serde_json::json!("repaired"))
            .await
            .unwrap();
        assert_eq!(
            store.read("test.plugin", "tokens").await.unwrap(),
            "repaired"
        );
    }

    #[tokio::test]
    async fn failed_clear_releases_lock_and_missing_directory_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let path = store.root.join("test.plugin");
        // A regular file is not a plugin data directory on any supported host.
        std::fs::write(&path, "not a directory").unwrap();
        assert!(store.clear("test.plugin").await.is_err());
        assert!(store.lock("test.plugin").try_lock().is_ok());
        std::fs::remove_file(path).unwrap();
        store.clear("test.plugin").await.unwrap();
        store.clear("test.plugin").await.unwrap();
        store
            .update("test.plugin", "tokens", &serde_json::json!("new"))
            .await
            .unwrap();
        assert_eq!(store.read("test.plugin", "tokens").await.unwrap(), "new");
    }

    #[test]
    fn cancelled_update_retains_lock_until_disk_write_finishes() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            // Queue the real update behind one occupied blocking thread. Polling it
            // once reaches spawn_blocking without relying on a timing delay.
            let (release, wait) = std::sync::mpsc::channel();
            let (started, ready) = tokio::sync::oneshot::channel();
            let blocker = tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                let _ = wait.recv();
            });
            ready.await.unwrap();
            let value = serde_json::json!({"refreshToken": "rotated"});
            let mut update = Box::pin(store.update("test.plugin", "tokens", &value));
            assert!(futures_util::poll!(&mut update).is_pending());
            drop(update);

            let lock = store.lock("test.plugin");
            let still_locked = lock.try_lock().is_err();
            // Always release the thread before assertions so a failing baseline
            // cannot leave runtime shutdown waiting on our test barrier.
            release.send(()).unwrap();
            blocker.await.unwrap();
            let stored = store.read("test.plugin", "tokens").await.unwrap();
            assert!(
                still_locked,
                "cancelled update released the lock before disk completion"
            );
            assert_eq!(
                stored, value,
                "the next reader must observe the committed token"
            );

            store
                .update(
                    "test.plugin",
                    "tokens",
                    &serde_json::json!({"refreshToken": "newer"}),
                )
                .await
                .unwrap();
            assert_eq!(
                store.read("test.plugin", "tokens").await.unwrap()["refreshToken"],
                "newer"
            );
            store.clear("test.plugin").await.unwrap();
            assert!(store.read("test.plugin", "tokens").await.unwrap().is_null());
        });
    }

    #[tokio::test]
    async fn failed_replacement_releases_lock_for_the_next_update() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        let path = store.path("test.plugin", "tokens").unwrap();
        // A directory at the target makes atomic replacement fail on every host.
        std::fs::create_dir_all(&path).unwrap();
        let error = store
            .update("test.plugin", "tokens", &serde_json::json!(1))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("replace target file"));
        assert!(store.lock("test.plugin").try_lock().is_ok());
        std::fs::remove_dir(&path).unwrap();
        store
            .update("test.plugin", "tokens", &serde_json::json!(2))
            .await
            .unwrap();
        assert_eq!(store.read("test.plugin", "tokens").await.unwrap(), 2);
    }

    #[tokio::test]
    async fn credential_replacement_has_no_missing_or_partial_file_window() {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::for_test(root.path().join("data")).unwrap();
        store
            .update(
                "test.plugin",
                "tokens",
                &serde_json::json!({"refreshToken":0}),
            )
            .await
            .unwrap();
        let path = store.path("test.plugin", "tokens").unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let reader_done = done.clone();
        let reader = std::thread::spawn(move || {
            while !reader_done.load(Ordering::Relaxed) {
                let bytes =
                    std::fs::read(&path).expect("credentials disappeared during replacement");
                let value: serde_json::Value =
                    serde_json::from_slice(&bytes).expect("partial credential write");
                assert!(value["refreshToken"].is_number());
            }
        });
        for id in 1..100 {
            store
                .update(
                    "test.plugin",
                    "tokens",
                    &serde_json::json!({"refreshToken":id}),
                )
                .await
                .unwrap();
        }
        done.store(true, Ordering::Relaxed);
        reader.join().unwrap();
        assert_eq!(
            store.read("test.plugin", "tokens").await.unwrap()["refreshToken"],
            99
        );
    }
    #[tokio::test]
    async fn writes_reads_and_removes_json() {
        let root = tempfile::tempdir().unwrap();
        let store = PluginDataStore::new(root.path().join("data")).unwrap();
        store
            .update(
                "com.example",
                "state",
                &serde_json::json!({"token":"secret"}),
            )
            .await
            .unwrap();
        assert_eq!(
            store.read("com.example", "state").await.unwrap()["token"],
            "secret"
        );
        store.clear("com.example").await.unwrap();
        assert!(store.read("com.example", "state").await.unwrap().is_null());
    }
}
