//! Incremental index builder that reuses unchanged chunks and embeddings.

use std::{
    collections::HashMap,
    fs,
    num::NonZeroUsize,
    path::{Path, PathBuf},
    sync::Arc,
};

use lru::LruCache;
use parking_lot::Mutex;

use crate::{
    cache::{load_runtime, load_snapshot, save_runtime, save_snapshot, CacheLayout},
    chunk::chunk_source,
    config::{SembleConfig, INDEX_FORMAT_VERSION},
    embedding::Embedder,
    index::extract_definitions,
    language::{content_type_for_path, detect_language},
    source::{discover_files, FileStamp, SnapshotFile, SourceFile},
    ContentType, Error, Result,
};

use super::{lexical_document, IndexSnapshot, IndexedFile, LoadedIndex};

pub struct IndexRepository {
    config: SembleConfig,
    embedder: Arc<dyn Embedder>,
    build_lock: Mutex<()>,
    loaded: Mutex<LruCache<PathBuf, CachedIndex>>,
}

struct CachedIndex {
    index: Arc<LoadedIndex>,
    // Includes unchanged binary and whitespace-only files discovered but not indexed.
    // The order is the same as the path-sorted source inventory.
    source_stamps: Vec<(String, FileStamp)>,
}

impl IndexRepository {
    pub fn new(config: SembleConfig, embedder: Arc<dyn Embedder>) -> Self {
        Self {
            config,
            embedder,
            build_lock: Mutex::new(()),
            loaded: Mutex::new(LruCache::new(
                NonZeroUsize::new(10).expect("non-zero cache size"),
            )),
        }
    }

    fn cache_layout(&self, identity: &str, content: &[ContentType]) -> CacheLayout {
        CacheLayout::new(
            &self.config.cache_dir,
            identity,
            self.embedder.id(),
            content,
            self.config.desired_chunk_bytes,
        )
    }

    pub(crate) fn persisted_bytes(&self, identity: &str, content: &[ContentType]) -> Result<u64> {
        let layout = self.cache_layout(identity, content);
        let size = |path: &Path| match fs::metadata(path) {
            Ok(metadata) => Ok(metadata.len()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
            Err(error) => Err(Error::io(path, error)),
        };
        Ok(size(&layout.snapshot)?.saturating_add(size(&layout.runtime)?))
    }

    pub fn load_or_build(
        &self,
        root: &Path,
        identity: &str,
        content: &[ContentType],
    ) -> Result<Arc<LoadedIndex>> {
        let layout = self.cache_layout(identity, content);
        let files = discover_files(root, content, self.config.max_file_bytes)?;
        if files.is_empty() {
            return Err(Error::EmptyIndex(root.to_path_buf()));
        }
        if let Some(index) = self.checked_if_unchanged(&layout.snapshot, &files) {
            return Ok(index);
        }
        let _guard = self.build_lock.lock();
        if let Some(index) = self.checked_if_unchanged(&layout.snapshot, &files) {
            return Ok(index);
        }
        let runtime = load_runtime(&layout.runtime)
            .ok()
            .flatten()
            .filter(|runtime| {
                runtime.metadata.source_identity == identity
                    && runtime.metadata.model_id == self.embedder.id()
                    && runtime.metadata.desired_chunk_bytes == self.config.desired_chunk_bytes
                    && runtime.metadata.content == content
                    && unchanged_loaded(&files, &runtime.metadata.files)
            });
        if let Some(runtime) = runtime {
            let loaded = Arc::new(runtime);
            self.store_loaded(layout.snapshot, loaded.clone(), files);
            return Ok(loaded);
        }
        let previous = load_snapshot(&layout.snapshot)
            .ok()
            .flatten()
            .filter(|snapshot| {
                snapshot.source_identity == identity
                    && snapshot.model_id == self.embedder.id()
                    && snapshot.desired_chunk_bytes == self.config.desired_chunk_bytes
                    && snapshot.content == content
            });
        let snapshot_is_current = previous.as_ref().is_some_and(|snapshot| {
            let stamps = snapshot
                .files
                .iter()
                .map(|file| (file.path.as_str(), file.stamp))
                .collect::<HashMap<_, _>>();
            files.len() == snapshot.files.len()
                && files
                    .iter()
                    .all(|file| stamps.get(file.relative_path.as_str()) == Some(&file.stamp))
        });
        if snapshot_is_current {
            let snapshot = previous.expect("current snapshot exists");
            let loaded = Arc::new(LoadedIndex::from_snapshot(snapshot)?);
            save_runtime(&layout.runtime, &loaded)?;
            self.store_loaded(layout.snapshot, loaded.clone(), files);
            return Ok(loaded);
        }
        let mut old = previous
            .map(|snapshot| {
                snapshot
                    .files
                    .into_iter()
                    .map(|file| (file.path.clone(), file))
                    .collect::<HashMap<_, _>>()
            })
            .unwrap_or_default();
        let mut indexed = Vec::new();
        for file in &files {
            if let Some(cached) = old
                .remove(&file.relative_path)
                .filter(|cached| cached.stamp == file.stamp)
            {
                indexed.push(cached);
                continue;
            }
            let bytes = fs::read(&file.absolute_path)
                .map_err(|error| Error::io(&file.absolute_path, error))?;
            if let Some(index) =
                self.index_file(&file.relative_path, &bytes, file.stamp, file.content_type)?
            {
                indexed.push(index);
            }
        }
        if indexed.is_empty() {
            return Err(Error::EmptyIndex(root.to_path_buf()));
        }
        let snapshot = IndexSnapshot {
            format_version: INDEX_FORMAT_VERSION,
            source_identity: identity.to_owned(),
            model_id: self.embedder.id().to_owned(),
            dimensions: self.embedder.dimensions(),
            desired_chunk_bytes: self.config.desired_chunk_bytes,
            content: content.to_vec(),
            files: indexed,
        };
        save_snapshot(&layout.snapshot, &snapshot)?;
        let loaded = Arc::new(LoadedIndex::from_snapshot(snapshot)?);
        save_runtime(&layout.runtime, &loaded)?;
        self.store_loaded(layout.snapshot, loaded.clone(), files);
        Ok(loaded)
    }

    /// Build an immutable, request-owned index without reading or writing caches.
    pub(crate) fn build_snapshot(
        &self,
        files: &[SnapshotFile],
        content: &[ContentType],
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<LoadedIndex> {
        check_cancelled(cancelled)?;
        SnapshotFile::validate_all(files, self.config.max_file_bytes)?;
        let mut sorted = files.iter().collect::<Vec<_>>();
        sorted.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
        let mut indexed = Vec::new();
        for file in sorted {
            check_cancelled(cancelled)?;
            let Some(kind) = content_type_for_path(Path::new(&file.relative_path)) else {
                continue;
            };
            if !content.contains(&kind) {
                continue;
            }
            if let Some(index) = self.index_file(
                &file.relative_path,
                &file.bytes,
                FileStamp {
                    modified_ns: 0,
                    size: file.bytes.len() as u64,
                },
                kind,
            )? {
                indexed.push(index);
            }
            check_cancelled(cancelled)?;
        }
        if indexed.is_empty() {
            return Err(Error::EmptyIndex("request snapshot".into()));
        }
        LoadedIndex::from_snapshot(IndexSnapshot {
            format_version: INDEX_FORMAT_VERSION,
            source_identity: "request snapshot (not cached)".into(),
            model_id: self.embedder.id().into(),
            dimensions: self.embedder.dimensions(),
            desired_chunk_bytes: self.config.desired_chunk_bytes,
            content: content.to_vec(),
            files: indexed,
        })
    }

    pub fn snapshot_is_current(&self, snapshot: &IndexSnapshot) -> bool {
        snapshot.validate().is_ok()
            && snapshot.model_id == self.embedder.id()
            && snapshot.dimensions == self.embedder.dimensions()
            && snapshot.desired_chunk_bytes == self.config.desired_chunk_bytes
    }

    /// Index uploaded bodies, reusing vectors only when source bytes and model agree.
    pub fn prepare_snapshot(
        &self,
        files: &[SnapshotFile],
        previous: Option<IndexSnapshot>,
    ) -> Result<IndexSnapshot> {
        use sha2::{Digest, Sha256};
        SnapshotFile::validate_all(files, self.config.max_file_bytes)?;
        let mut old = previous
            .filter(|index| self.snapshot_is_current(index))
            .map(|index| {
                index
                    .files
                    .into_iter()
                    .map(|file| (file.path.clone(), file))
                    .collect::<HashMap<_, _>>()
            })
            .unwrap_or_default();
        let mut indexed = Vec::new();
        for file in files {
            let Some(kind) = content_type_for_path(Path::new(&file.relative_path)) else {
                continue;
            };
            let digest = Sha256::digest(&file.bytes);
            let stamp = FileStamp {
                modified_ns: u128::from_le_bytes(digest[..16].try_into().expect("digest length")),
                size: file.bytes.len() as u64,
            };
            if let Some(cached) = old
                .remove(&file.relative_path)
                .filter(|cached| cached.stamp == stamp)
            {
                indexed.push(cached);
            } else if let Some(file) =
                self.index_file(&file.relative_path, &file.bytes, stamp, kind)?
            {
                indexed.push(file);
            }
        }
        Ok(IndexSnapshot {
            format_version: INDEX_FORMAT_VERSION,
            source_identity: "uploaded snapshot".into(),
            model_id: self.embedder.id().into(),
            dimensions: self.embedder.dimensions(),
            desired_chunk_bytes: self.config.desired_chunk_bytes,
            content: vec![ContentType::Code, ContentType::Docs, ContentType::Config],
            files: indexed,
        })
    }

    fn index_file(
        &self,
        path: &str,
        bytes: &[u8],
        stamp: FileStamp,
        content_type: ContentType,
    ) -> Result<Option<IndexedFile>> {
        if bytes.iter().take(8192).any(|byte| *byte == 0) {
            return Ok(None);
        }
        let source = String::from_utf8_lossy(bytes);
        let chunks = chunk_source(
            &source,
            path,
            detect_language(Path::new(path)),
            self.config.desired_chunk_bytes,
        );
        if chunks.is_empty() {
            return Ok(None);
        }
        let texts = chunks
            .iter()
            .map(|chunk| chunk.content.clone())
            .collect::<Vec<_>>();
        let vectors = quantize_vectors(self.embedder.encode(&texts)?, self.embedder.dimensions())?;
        let lexical_documents = chunks
            .iter()
            .map(|chunk| lexical_document(&chunk.content))
            .collect();
        Ok(Some(IndexedFile {
            path: path.into(),
            stamp,
            content_type,
            definitions: extract_definitions(&chunks),
            lexical_documents,
            chunks,
            vectors,
        }))
    }

    fn store_loaded(&self, snapshot: PathBuf, index: Arc<LoadedIndex>, files: Vec<SourceFile>) {
        let source_stamps = files
            .into_iter()
            .map(|file| (file.relative_path, file.stamp))
            .collect();
        self.loaded.lock().put(
            snapshot,
            CachedIndex {
                index,
                source_stamps,
            },
        );
    }

    fn checked_if_unchanged(
        &self,
        snapshot: &Path,
        files: &[SourceFile],
    ) -> Option<Arc<LoadedIndex>> {
        let mut loaded = self.loaded.lock();
        let cached = loaded.get(snapshot)?;
        if files.len() == cached.source_stamps.len()
            && files
                .iter()
                .zip(&cached.source_stamps)
                .all(|(file, (path, stamp))| file.relative_path == *path && file.stamp == *stamp)
        {
            Some(cached.index.clone())
        } else {
            None
        }
    }

    pub(crate) fn encode(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        self.embedder.encode(texts)
    }
}

pub(crate) fn check_cancelled(cancelled: &std::sync::atomic::AtomicBool) -> Result<()> {
    if cancelled.load(std::sync::atomic::Ordering::Acquire) {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}

fn quantize_vectors(vectors: Vec<Vec<f32>>, dimensions: usize) -> Result<Vec<i8>> {
    if vectors.iter().any(|vector| vector.len() != dimensions) {
        return Err(Error::CorruptIndex(
            "embedder returned an invalid vector shape".into(),
        ));
    }
    Ok(vectors
        .into_iter()
        .flatten()
        .map(|value| (value.clamp(-1.0, 1.0) * 127.0).round() as i8)
        .collect())
}

fn unchanged_loaded(files: &[crate::source::SourceFile], indexed: &[super::LoadedFile]) -> bool {
    if files.len() != indexed.len() {
        return false;
    }
    let stamps = indexed
        .iter()
        .map(|file| (file.path.as_str(), file.stamp))
        .collect::<HashMap<_, _>>();
    files
        .iter()
        .all(|file| stamps.get(file.relative_path.as_str()) == Some(&file.stamp))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    struct CountingEmbedder(AtomicUsize);

    impl Embedder for CountingEmbedder {
        fn id(&self) -> &str {
            "counting-v1"
        }
        fn dimensions(&self) -> usize {
            2
        }
        fn encode(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
            self.0.fetch_add(texts.len(), Ordering::SeqCst);
            Ok(texts
                .iter()
                .map(|text| vec![text.len() as f32, 1.0])
                .collect())
        }
    }

    #[test]
    fn legacy_tsx_chunk_snapshot_rebuilds_before_reusing_current_vectors() {
        let source = concat!(
            "export function Card(props: { title: string; items: string[] }) {\n",
            "  return (\n",
            "    <section className=\"summary\">\n",
            "      <h1>{props.title}</h1>\n",
            "      <ul>{props.items.map(item => <li key={item}>{item}</li>)}</ul>\n",
            "    </section>\n",
            "  );\n",
            "}\n",
            "export const localValue: number = 7;\n",
        );
        let file = |path: &str| SnapshotFile {
            relative_path: path.into(),
            bytes: source.as_bytes().to_vec(),
        };
        let project = |snapshot: &IndexSnapshot| {
            snapshot.files[0]
                .chunks
                .iter()
                .map(|chunk| {
                    (
                        chunk.file_path.clone(),
                        chunk.start_line,
                        chunk.end_line,
                        chunk.language.clone(),
                        chunk.content.clone(),
                    )
                })
                .collect::<Vec<_>>()
        };
        let cache = tempfile::tempdir().unwrap();
        let mut discriminating = 0;
        for desired in [24, 48, 72, 96, 128] {
            let mut config = SembleConfig::new(cache.path());
            config.desired_chunk_bytes = desired;
            let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
            let repository = IndexRepository::new(config, embedder.clone());
            // The former TSX path used the unchanged plain TypeScript grammar.
            let mut legacy = repository
                .prepare_snapshot(&[file("src/Card.ts")], None)
                .unwrap();
            legacy.files[0].path = "src/Card.tsx".into();
            for chunk in &mut legacy.files[0].chunks {
                chunk.file_path = "src/Card.tsx".into();
            }
            legacy.validate().unwrap();
            let files = [file("src/Card.tsx")];
            let fresh = repository.prepare_snapshot(&files, None).unwrap();
            assert_eq!(legacy.files[0].stamp, fresh.files[0].stamp);
            if project(&legacy) == project(&fresh) {
                continue;
            }
            discriminating += 1;
            legacy.format_version = 8;
            let legacy_current = repository.snapshot_is_current(&legacy);
            let count = embedder.0.load(Ordering::SeqCst);
            let migrated = repository.prepare_snapshot(&files, Some(legacy)).unwrap();
            let delta = embedder.0.load(Ordering::SeqCst) - count;
            assert_eq!(
                project(&migrated),
                project(&fresh),
                "legacy_current={legacy_current}, reencoded={delta}, desired={desired}"
            );
            assert!(!legacy_current);
            assert!(delta > 0);
            assert_eq!(migrated.format_version, INDEX_FORMAT_VERSION);
            let count = embedder.0.load(Ordering::SeqCst);
            let reused = repository.prepare_snapshot(&files, Some(migrated)).unwrap();
            assert_eq!(project(&reused), project(&fresh));
            assert_eq!(embedder.0.load(Ordering::SeqCst), count);
        }
        assert!(
            discriminating > 0,
            "fixture must distinguish actual old/plain and fresh/TSX grammar chunks"
        );
    }

    #[test]
    fn uploaded_snapshots_reuse_only_matching_source_and_valid_model() {
        let cache = tempfile::tempdir().unwrap();
        let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        let repository = IndexRepository::new(SembleConfig::new(cache.path()), embedder.clone());
        let files = vec![SnapshotFile {
            relative_path: "lib.rs".into(),
            bytes: b"fn one() {}".to_vec(),
        }];
        let first = repository.prepare_snapshot(&files, None).unwrap();
        let count = embedder.0.load(Ordering::SeqCst);
        assert!(count > 0);
        let same = repository.prepare_snapshot(&files, Some(first)).unwrap();
        assert_eq!(embedder.0.load(Ordering::SeqCst), count);
        let changed = vec![SnapshotFile {
            relative_path: "lib.rs".into(),
            bytes: b"fn two() {}".to_vec(),
        }];
        let mut updated = repository.prepare_snapshot(&changed, Some(same)).unwrap();
        assert!(embedder.0.load(Ordering::SeqCst) > count);
        let count = embedder.0.load(Ordering::SeqCst);
        updated.model_id = "other-model".into();
        let mut updated = repository
            .prepare_snapshot(&changed, Some(updated))
            .unwrap();
        assert!(embedder.0.load(Ordering::SeqCst) > count);
        let count = embedder.0.load(Ordering::SeqCst);
        updated.files[0].vectors.clear();
        let updated = repository
            .prepare_snapshot(&changed, Some(updated))
            .unwrap();
        updated.validate().unwrap();
        assert!(embedder.0.load(Ordering::SeqCst) > count);
        let empty = repository.prepare_snapshot(&[], Some(updated)).unwrap();
        assert!(empty.files.is_empty());
        empty.validate().unwrap();
    }

    #[test]
    fn unchanged_files_reuse_persisted_chunks_and_vectors() {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        fs::write(
            source.path().join("lib.rs"),
            "pub fn one() { println!(\"one\"); }\n",
        )
        .unwrap();
        let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        let repository = IndexRepository::new(SembleConfig::new(cache.path()), embedder.clone());

        let first = repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        let encoded = embedder.0.load(Ordering::SeqCst);
        assert!(encoded > 0);
        let second = repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert_eq!(embedder.0.load(Ordering::SeqCst), encoded);
        assert_eq!(first.chunks.len(), second.chunks.len());

        fs::write(
            source.path().join("lib.rs"),
            "pub fn two() { println!(\"changed and longer\"); }\n",
        )
        .unwrap();
        let changed = repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert!(embedder.0.load(Ordering::SeqCst) > encoded);
        assert!(changed
            .chunks
            .iter()
            .any(|chunk| chunk.content.contains("two")));
    }

    #[test]
    fn a_new_repository_instance_loads_the_same_disk_snapshot() {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        fs::write(source.path().join("lib.rs"), "pub fn persisted() {}\n").unwrap();
        let first_embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        IndexRepository::new(SembleConfig::new(cache.path()), first_embedder)
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        let second_embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        let loaded = IndexRepository::new(SembleConfig::new(cache.path()), second_embedder.clone())
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert_eq!(second_embedder.0.load(Ordering::SeqCst), 0);
        assert_eq!(loaded.chunks[0].file_path, "lib.rs");
    }

    #[test]
    fn cursor_exclusions_rebuild_persisted_indexes_without_reencoding_allowed_files() {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        for name in ["public.rs", "private.rs"] {
            fs::write(
                source.path().join(name),
                format!("pub fn {}() {{}}\n", name.replace('.', "_")),
            )
            .unwrap();
        }
        let config = SembleConfig::new(cache.path());
        IndexRepository::new(
            config.clone(),
            Arc::new(CountingEmbedder(AtomicUsize::new(0))),
        )
        .load_or_build(source.path(), "fixture", &[ContentType::Code])
        .unwrap();
        fs::write(source.path().join(".cursorignore"), "private.rs\n").unwrap();
        let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        let repository = IndexRepository::new(config.clone(), embedder.clone());
        let index = repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert_eq!(
            index
                .metadata
                .files
                .iter()
                .map(|f| f.path.as_str())
                .collect::<Vec<_>>(),
            vec!["public.rs"]
        );
        assert_eq!(embedder.0.load(Ordering::SeqCst), 0);
        let disk = IndexRepository::new(config, embedder.clone())
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert_eq!(disk.metadata.files.len(), 1);
        assert_eq!(disk.metadata.files[0].path, "public.rs");
        assert_eq!(embedder.0.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_new_repository_refreshes_changed_source_instead_of_using_stale_runtime_cache() {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        fs::write(source.path().join("lib.rs"), "pub fn before() {}\n").unwrap();
        IndexRepository::new(
            SembleConfig::new(cache.path()),
            Arc::new(CountingEmbedder(AtomicUsize::new(0))),
        )
        .load_or_build(source.path(), "fixture", &[ContentType::Code])
        .unwrap();

        fs::write(
            source.path().join("lib.rs"),
            "pub fn after() { println!(\"changed and longer\"); }\n",
        )
        .unwrap();
        let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
        let loaded = IndexRepository::new(SembleConfig::new(cache.path()), embedder.clone())
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();

        assert!(embedder.0.load(Ordering::SeqCst) > 0);
        assert!(loaded.chunks[0].content.contains("after"));
    }

    #[test]
    fn warm_index_rechecks_source_before_reusing_vectors() {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        fs::write(source.path().join("lib.rs"), "pub fn before() {}\n").unwrap();
        let repository = IndexRepository::new(
            SembleConfig::new(cache.path()),
            Arc::new(CountingEmbedder(AtomicUsize::new(0))),
        );
        repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        fs::write(source.path().join("lib.rs"), "pub fn after() {}\n").unwrap();

        let refreshed = repository
            .load_or_build(source.path(), "fixture", &[ContentType::Code])
            .unwrap();
        assert!(refreshed.chunks[0].content.contains("after"));
    }
}
