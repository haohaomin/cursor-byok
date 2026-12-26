//! Transactional storage for client-uploaded repositories and their derived indexes.
use super::Store;
use crate::{Error, Result};
use sha2::{Digest, Sha256};
use sqlx::Row;

#[derive(Clone, Debug, sqlx::FromRow)]
pub(crate) struct RepositoryFile {
    pub wire_path: String,
    pub source_path: String,
    pub content: String,
    pub hash: String,
}

/// Match the SQLite wire_key without changing the spelling returned to Cursor.
pub(crate) fn repository_path_key(path: &str) -> String {
    path.strip_prefix("./")
        .or_else(|| path.strip_prefix(".\\"))
        .unwrap_or(path)
        .replace('\\', "/")
}

pub(crate) struct RepositorySnapshot {
    pub sync_id: String,
    pub revision: i64,
    pub indexed_revision: i64,
    pub snapshot_json: Option<String>,
    pub files: Vec<RepositoryFile>,
}

// A new handshake can change the sync ID while retaining the indexed revision.
fn snapshot_checksum(id: &str, revision: i64, json: &str) -> [u8; 32] {
    Sha256::new()
        .chain_update(id.as_bytes())
        .chain_update(revision.to_le_bytes())
        .chain_update(json.as_bytes())
        .finalize()
        .into()
}

pub(crate) enum RepositoryManifest {
    Unavailable,
    Request,
    Files(std::collections::BTreeMap<String, String>),
}

async fn active_repository<'a>(db: impl sqlx::SqliteExecutor<'a>, sync_id: &str) -> Result<String> {
    sqlx::query_scalar("SELECT id FROM repository_indexes WHERE sync_id = ?")
        .bind(sync_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| Error::Protocol("unknown or superseded codebase_id".into()))
}

async fn file_hashes<'a>(
    db: impl sqlx::SqliteExecutor<'a>,
    id: &str,
) -> Result<Vec<(String, String)>> {
    Ok(sqlx::query_as(
        "SELECT wire_path, hash FROM repository_files WHERE repository_id = ? ORDER BY source_path",
    )
    .bind(id)
    .fetch_all(db)
    .await?)
}

impl Store {
    pub(crate) async fn repository_handshake(
        &self,
        id: &str,
        hash: &str,
        path_key_hash: Option<&str>,
        manifest: RepositoryManifest,
    ) -> Result<(i32, String)> {
        let _guard = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let old: Option<(String, i64, String, String)> = sqlx::query_as(
            "SELECT root_hash, indexed_revision, pending_root_hash, sync_id FROM repository_indexes WHERE id = ? AND path_key_hash IS ?",
        )
        .bind(id)
        .bind(path_key_hash)
        .fetch_optional(&mut *tx)
        .await?;
        let mut changed = false;
        if let RepositoryManifest::Files(files) = &manifest {
            // A delayed second handshake must not replace a different pending
            // root or a repository that has since changed encryption keys.
            if old
                .as_ref()
                .is_none_or(|(_, _, pending, _)| pending != hash)
            {
                return Err(Error::Protocol("superseded repository file tree".into()));
            }
            let stored = file_hashes(&mut *tx, id).await?;
            let count = stored.len();
            let obsolete: Vec<_> = stored
                .into_iter()
                .filter_map(|(wire, digest)| {
                    (files.get(&repository_path_key(&wire)) != Some(&digest)).then_some(wire)
                })
                .collect();
            // Prune only this repository's local copies. Merkle reconciliation
            // can now see the missing leaves even when names alone changed.
            if !obsolete.is_empty() {
                sqlx::query("DELETE FROM repository_files WHERE repository_id = ? AND wire_path IN (SELECT value FROM json_each(?))")
                    .bind(id).bind(serde_json::to_string(&obsolete)?).execute(&mut *tx).await?;
            }
            changed = !obsolete.is_empty()
                || (count != files.len()
                    && old.as_ref().is_some_and(|(root, _, _, _)| root == hash));
            if changed {
                sqlx::query("UPDATE repository_indexes SET revision = revision + 1, root_hash = '' WHERE id = ?")
                    .bind(id).execute(&mut *tx).await?;
            }
        } else if old.is_none() {
            // Encrypted wire paths cannot be reused with a different key, even if
            // the file contents and their Merkle root have not changed.
            sqlx::query("DELETE FROM repository_indexes WHERE id = ? AND path_key_hash IS NOT ?")
                .bind(id)
                .bind(path_key_hash)
                .execute(&mut *tx)
                .await?;
        }
        let sync_id = old
            .as_ref()
            .filter(|(_, _, pending, _)| !changed && pending == hash)
            .map(|(_, _, _, sync)| sync.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        sqlx::query("INSERT INTO repository_indexes (id, sync_id, pending_root_hash, path_key_hash) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET sync_id = excluded.sync_id, pending_root_hash = excluded.pending_root_hash")
            .bind(id).bind(&sync_id).bind(hash).bind(path_key_hash).execute(&mut *tx).await?;
        let status = match old {
            None => 3,
            Some(_) if matches!(manifest, RepositoryManifest::Request) => 4,
            Some((root, indexed, _, _)) if !changed && root == hash && indexed >= 0 => 1,
            _ => 2,
        };
        tx.commit().await?;
        Ok((status, sync_id))
    }

    pub(crate) async fn repository_upload(
        &self,
        id: &str,
        files: &[RepositoryFile],
        deletes: &[String],
    ) -> Result<()> {
        let _guard = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let id = active_repository(&mut *tx, id).await?;
        for path in deletes {
            if path == "." {
                sqlx::query("DELETE FROM repository_files WHERE repository_id = ?")
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                continue;
            }
            // Use a binary range for descendants. The byte after '/' is '0',
            // so "a/b" matches "a" but "a-other" and "a0" do not.
            sqlx::query("DELETE FROM repository_files WHERE repository_id = ? AND wire_key = ?")
                .bind(&id)
                .bind(path)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM repository_files WHERE repository_id = ?1 AND wire_key >= ?2 || '/' AND wire_key < ?2 || '0'")
                .bind(&id).bind(path).execute(&mut *tx).await?;
        }
        for file in files {
            // Replace every spelling of this exact path in the same transaction.
            // A conflicting source path on a different key still aborts the batch.
            sqlx::query("DELETE FROM repository_files WHERE repository_id = ? AND wire_key = ?")
                .bind(&id)
                .bind(repository_path_key(&file.wire_path))
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO repository_files (repository_id, wire_path, source_path, content, hash) VALUES (?, ?, ?, ?, ?)")
                .bind(&id).bind(&file.wire_path).bind(&file.source_path).bind(&file.content).bind(&file.hash).execute(&mut *tx).await?;
        }
        let (count, bytes): (i64, i64) = sqlx::query_as("SELECT count(*), coalesce(sum(length(CAST(content AS BLOB))), 0) FROM repository_files WHERE repository_id = ?")
            .bind(&id).fetch_one(&mut *tx).await?;
        if count > 20_000 || bytes > 16 * 1024 * 1024 {
            return Err(Error::Protocol(
                "local index exceeds 20000 files or 16 MiB source limit".into(),
            ));
        }
        sqlx::query(
            "UPDATE repository_indexes SET revision = revision + 1, root_hash = '' WHERE id = ?",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn repository_snapshot(&self, id: &str) -> Result<RepositorySnapshot> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(
            "SELECT sync_id, revision, indexed_revision, snapshot_json, snapshot_checksum
             FROM repository_indexes WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Error::Protocol("unknown repository".into()))?;
        let files = sqlx::query_as::<_, RepositoryFile>("SELECT wire_path, source_path, content, hash FROM repository_files WHERE repository_id = ? ORDER BY source_path")
            .bind(id).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let indexed_revision = row.try_get("indexed_revision")?;
        let checksum: Option<&[u8]> = row.try_get("snapshot_checksum")?;
        let snapshot_json = row
            .try_get::<Option<&[u8]>, _>("snapshot_json")?
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .filter(|json| {
                checksum.is_some_and(|saved| saved == snapshot_checksum(id, indexed_revision, json))
            })
            .map(str::to_owned);
        Ok(RepositorySnapshot {
            sync_id: row.try_get("sync_id")?,
            revision: row.try_get("revision")?,
            indexed_revision,
            snapshot_json,
            files,
        })
    }

    pub(crate) async fn repository_id_for_sync(&self, sync_id: &str) -> Result<String> {
        active_repository(&self.pool, sync_id).await
    }

    pub(crate) async fn repository_file_hashes(
        &self,
        sync_id: &str,
    ) -> Result<Vec<(String, String)>> {
        // Resolve the sync ID and read its tree in the same snapshot, even for an empty tree.
        let mut tx = self.pool.begin().await?;
        let id = active_repository(&mut *tx, sync_id).await?;
        let files = file_hashes(&mut *tx, &id).await?;
        tx.commit().await?;
        Ok(files)
    }

    pub(crate) async fn repository_save_index(
        &self,
        id: &str,
        revision: i64,
        sync_id: &str,
        json: &str,
    ) -> Result<bool> {
        let checksum = snapshot_checksum(id, revision, json);
        let _guard = self.writes.lock().await;
        let saved = sqlx::query(
            "UPDATE repository_indexes SET snapshot_json = ?, snapshot_checksum = ?, indexed_revision = ?
             WHERE id = ? AND revision = ? AND sync_id = ?",
        )
        .bind(json)
        .bind(checksum.as_slice())
        .bind(revision)
        .bind(id)
        .bind(revision)
        .bind(sync_id)
        .execute(&self.pool)
        .await?;
        Ok(saved.rows_affected() == 1)
    }

    pub(crate) async fn repository_sync_complete(&self, id: &str, success: bool) -> Result<()> {
        let _guard = self.writes.lock().await;
        if success {
            sqlx::query("UPDATE repository_indexes SET root_hash = pending_root_hash WHERE sync_id = ? AND revision = indexed_revision")
                .bind(id).execute(&self.pool).await?;
        }
        Ok(())
    }

    pub(crate) async fn repository_remove(&self, id: &str) -> Result<bool> {
        let _guard = self.writes.lock().await;
        Ok(sqlx::query("DELETE FROM repository_indexes WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected()
            > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(wire: &str, source: &str) -> RepositoryFile {
        RepositoryFile {
            wire_path: wire.into(),
            source_path: source.into(),
            content: "fn invoice() {}".into(),
            hash: "hash".into(),
        }
    }

    #[tokio::test]
    async fn uploads_roll_back_and_stale_index_writes_are_rejected() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let (_, sync_id) = store
            .repository_handshake("repo", "root", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        let initial = store.repository_snapshot("repo").await.unwrap();
        assert_eq!((initial.revision, initial.indexed_revision), (0, -1));
        assert!(initial.snapshot_json.is_none());
        store
            .repository_upload(&sync_id, &[file("enc/a.rs", "src/a.rs")], &[])
            .await
            .unwrap();
        let revision = store.repository_snapshot("repo").await.unwrap().revision;
        assert!(store
            .repository_upload(
                &sync_id,
                &[file("enc/b.rs", "src/a.rs")],
                &["enc/a.rs".into(), "missing".into()]
            )
            .await
            .is_ok());
        assert!(!store
            .repository_save_index("repo", revision, &sync_id, "stale")
            .await
            .unwrap());
        let before = store.repository_snapshot("repo").await.unwrap();
        let batch = [file("enc/c.rs", "src/c.rs"), file("enc/d.rs", "src/a.rs")];
        assert!(store
            .repository_upload(&sync_id, &batch, &[])
            .await
            .is_err());
        let after = store.repository_snapshot("repo").await.unwrap();
        assert_eq!(before.revision, after.revision);
        assert_eq!(after.files.len(), 1);
        assert_eq!(after.files[0].wire_path, "enc/b.rs");
        let big = RepositoryFile {
            content: "a".repeat(16 * 1024 * 1024 + 1),
            ..file("big.rs", "big.rs")
        };
        assert!(store
            .repository_upload(&sync_id, &[big], &[])
            .await
            .is_err());
        assert_eq!(
            store.repository_snapshot("repo").await.unwrap().revision,
            before.revision
        );
        store
            .repository_upload(
                &sync_id,
                &[
                    file("enc/sub/a.rs", "src/sub/a.rs"),
                    file("enc/submarine.rs", "src/submarine.rs"),
                ],
                &[],
            )
            .await
            .unwrap();
        store
            .repository_upload(&sync_id, &[], &["enc/sub".into()])
            .await
            .unwrap();
        assert_eq!(
            store.repository_snapshot("repo").await.unwrap().files.len(),
            2
        );
        assert!(store.repository_remove("repo").await.unwrap());
        let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM repository_files")
            .fetch_one(store.pool())
            .await
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[tokio::test]
    async fn superseded_sync_cannot_upload_or_complete_a_new_handshake() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let (_, first) = store
            .repository_handshake("repo", "one", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        store
            .repository_upload(&first, &[file("a.rs", "a.rs")], &[])
            .await
            .unwrap();
        let revision = store.repository_snapshot("repo").await.unwrap().revision;
        assert!(store
            .repository_save_index("repo", revision, &first, "{}")
            .await
            .unwrap());
        let (_, second) = store
            .repository_handshake("repo", "two", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        assert_ne!(first, second);
        assert!(!store
            .repository_save_index("repo", revision, &first, "obsolete")
            .await
            .unwrap());
        assert_eq!(
            store
                .repository_handshake("repo", "two", None, RepositoryManifest::Unavailable)
                .await
                .unwrap()
                .1,
            second
        );
        assert!(store
            .repository_upload(&first, &[], &[".".into()])
            .await
            .is_err());
        assert!(store.repository_id_for_sync(&first).await.is_err());
        store.repository_sync_complete(&first, true).await.unwrap();
        assert_eq!(
            store
                .repository_handshake("repo", "two", None, RepositoryManifest::Unavailable)
                .await
                .unwrap()
                .0,
            2
        );
        let current = store.repository_snapshot("repo").await.unwrap();
        assert_eq!(current.files.len(), 1);
        assert_eq!(current.revision, revision);
        store.repository_sync_complete(&second, true).await.unwrap();
        assert_eq!(
            store
                .repository_handshake("repo", "two", None, RepositoryManifest::Unavailable)
                .await
                .unwrap()
                .0,
            1
        );
    }

    #[tokio::test]
    async fn deleted_repository_recreation_rejects_old_index_at_same_revision() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let (_, first) = store
            .repository_handshake("repo", "root", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        store.repository_remove("repo").await.unwrap();
        let (_, second) = store
            .repository_handshake("repo", "root", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        assert_ne!(first, second);
        assert!(!store
            .repository_save_index("repo", 0, &first, "obsolete")
            .await
            .unwrap());
        assert!(store
            .repository_snapshot("repo")
            .await
            .unwrap()
            .snapshot_json
            .is_none());
        assert!(store
            .repository_save_index("repo", 0, &second, "current")
            .await
            .unwrap());
    }

    #[tokio::test]
    async fn migration_32_keeps_sources_and_only_reuses_verified_repository_indexes() {
        use sqlx::migrate::Migrator;
        let temp = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            temp.path().join("index.db").display()
        );
        let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
        let all = sqlx::migrate!("./migrations");
        Migrator {
            migrations: std::borrow::Cow::Owned(
                all.iter().filter(|m| m.version <= 31).cloned().collect(),
            ),
            ..Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO repository_indexes (id, sync_id, revision, indexed_revision, snapshot_json) VALUES ('one', 'sync', 8, 8, '{}')")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO repository_files (repository_id, wire_path, source_path, content, hash) VALUES ('one', './enc', 'lib.rs', 'fn main() {}', 'hash')")
            .execute(&pool).await.unwrap();
        pool.close().await;

        let store = Store::connect(&url).await.unwrap();
        let original = store.repository_snapshot("one").await.unwrap();
        assert_eq!(original.files[0].content, "fn main() {}");
        assert_eq!(original.revision, 8);
        assert_eq!(original.sync_id, "sync");
        assert!(original.snapshot_json.is_none());
        assert!(store
            .repository_save_index("one", 8, "sync", "index")
            .await
            .unwrap());
        assert_eq!(
            store
                .repository_snapshot("one")
                .await
                .unwrap()
                .snapshot_json
                .as_deref(),
            Some("index")
        );
        assert!(
            sqlx::query("UPDATE repository_indexes SET snapshot_checksum = X'01'")
                .execute(store.pool())
                .await
                .is_err()
        );

        // Neither another workspace nor another revision can reuse this cache.
        sqlx::query("INSERT INTO repository_indexes (id, sync_id, revision, indexed_revision, snapshot_json, snapshot_checksum)
            SELECT 'two', 'other', revision, indexed_revision, snapshot_json, snapshot_checksum FROM repository_indexes WHERE id = 'one'")
            .execute(store.pool()).await.unwrap();
        assert!(store
            .repository_snapshot("two")
            .await
            .unwrap()
            .snapshot_json
            .is_none());
        sqlx::query("UPDATE repository_indexes SET indexed_revision = 7 WHERE id = 'one'")
            .execute(store.pool())
            .await
            .unwrap();
        assert!(store
            .repository_snapshot("one")
            .await
            .unwrap()
            .snapshot_json
            .is_none());
    }

    #[tokio::test]
    async fn migration_23_preserves_wire_paths_and_only_deletes_matching_descendants() {
        use sqlx::migrate::Migrator;
        let temp = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            temp.path().join("aliases.db").display()
        );
        let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
        let all = sqlx::migrate!("./migrations");
        Migrator {
            migrations: std::borrow::Cow::Owned(
                all.iter().filter(|m| m.version <= 22).cloned().collect(),
            ),
            ..Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        let paths = [
            r".\加_密%\A.rs",
            "./加_密%/b.rs",
            "加_密%0/keep",
            "加_密%-other/a",
            "加X密y/a",
            ".hidden/a",
            "Foo",
            "foo",
        ];
        for repo in ["one", "two"] {
            sqlx::query("INSERT INTO repository_indexes (id, sync_id, revision) VALUES (?, ?, 8)")
                .bind(repo)
                .bind(repo)
                .execute(&pool)
                .await
                .unwrap();
            for path in paths {
                sqlx::query("INSERT INTO repository_files (repository_id, wire_path, source_path, content, hash) VALUES (?, ?, ?, 'body', 'hash')")
                    .bind(repo).bind(path).bind(repository_path_key(path)).execute(&pool).await.unwrap();
            }
        }
        pool.close().await;
        let store = Store::connect(&url).await.unwrap();
        let original = store.repository_snapshot("one").await.unwrap();
        assert_eq!(original.revision, 8);
        assert_eq!(original.files.len(), paths.len());
        for file in &original.files {
            assert!(paths.contains(&file.wire_path.as_str()));
            assert_eq!(file.content, "body");
            assert_eq!(file.hash, "hash");
            let key:String = sqlx::query_scalar("SELECT wire_key FROM repository_files WHERE repository_id = 'one' AND wire_path = ?")
                .bind(&file.wire_path).fetch_one(store.pool()).await.unwrap();
            assert_eq!(key, repository_path_key(&file.wire_path));
        }
        store
            .repository_upload("one", &[], &["加_密%".into(), "Foo".into()])
            .await
            .unwrap();
        let after = store.repository_snapshot("one").await.unwrap();
        assert_eq!(after.revision, 9);
        assert_eq!(after.files.len(), 5);
        for path in [paths[2], paths[3], paths[4], paths[5], paths[7]] {
            assert!(after.files.iter().any(|file| file.wire_path == path));
        }
        assert_eq!(
            store.repository_snapshot("two").await.unwrap().files.len(),
            paths.len()
        );
    }

    #[tokio::test]
    async fn migration_20_keeps_existing_files_until_a_new_path_key_is_supplied() {
        use sqlx::migrate::Migrator;
        use std::borrow::Cow;
        static ALL: Migrator = sqlx::migrate!("./migrations");
        let temp = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            temp.path().join("keys.db").display()
        );
        let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
        Migrator {
            migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 19).cloned().collect()),
            ..Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO repository_indexes (id, sync_id, root_hash, pending_root_hash, indexed_revision) VALUES ('repo', 'old', 'root', 'root', 0)")
            .execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO repository_files (repository_id, wire_path, source_path, content, hash) VALUES ('repo', 'old.rs', 'a.rs', 'fn invoice() {}', 'hash')")
            .execute(&pool).await.unwrap();
        pool.close().await;
        let store = Store::connect(&url).await.unwrap();
        let old = store
            .repository_handshake("repo", "root", None, RepositoryManifest::Unavailable)
            .await
            .unwrap();
        assert_eq!(old, (1, "old".into()));
        assert!(store
            .repository_handshake("repo", "root", Some("bad"), RepositoryManifest::Unavailable)
            .await
            .is_err());
        let unchanged = store.repository_snapshot("repo").await.unwrap();
        assert_eq!(unchanged.sync_id, "old");
        assert_eq!(unchanged.files[0].wire_path, "old.rs");
        let key = "a".repeat(64);
        let fresh = store
            .repository_handshake("repo", "root", Some(&key), RepositoryManifest::Unavailable)
            .await
            .unwrap();
        assert_eq!(fresh.0, 3);
        assert_ne!(fresh.1, old.1);
        assert!(store
            .repository_snapshot("repo")
            .await
            .unwrap()
            .files
            .is_empty());
        assert!(!store
            .repository_save_index("repo", 0, "old", "stale")
            .await
            .unwrap());
        assert!(store
            .repository_upload("old", &[file("old.rs", "a.rs")], &[])
            .await
            .is_err());
        let retry = store
            .repository_handshake("repo", "root", Some(&key), RepositoryManifest::Unavailable)
            .await
            .unwrap();
        assert_eq!(retry, (2, fresh.1));
    }

    #[tokio::test]
    async fn migration_19_preserves_previous_data() {
        use sqlx::migrate::Migrator;
        use std::borrow::Cow;
        static ALL: Migrator = sqlx::migrate!("./migrations");
        let temp = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            temp.path().join("upgrade.db").display()
        );
        let pool = sqlx::SqlitePool::connect(&url).await.unwrap();
        Migrator {
            migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 18).cloned().collect()),
            ..Migrator::DEFAULT
        }
        .run(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO conversations (conversation_id, updated_at_ms) VALUES ('existing', 123)",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;
        let store = Store::connect(&url).await.unwrap();
        let updated: i64 = sqlx::query_scalar(
            "SELECT updated_at_ms FROM conversations WHERE conversation_id = 'existing'",
        )
        .fetch_one(store.pool())
        .await
        .unwrap();
        assert_eq!(updated, 123);
        assert_eq!(
            store
                .repository_handshake("repo", "root", None, RepositoryManifest::Unavailable)
                .await
                .unwrap()
                .0,
            3
        );
        let violations: Vec<(String, i64, String, i64)> =
            sqlx::query_as("PRAGMA foreign_key_check")
                .fetch_all(store.pool())
                .await
                .unwrap();
        assert!(violations.is_empty());
    }
}
