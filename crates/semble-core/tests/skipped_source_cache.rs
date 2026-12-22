use std::{
    fs::{self, File, FileTimes},
    sync::Arc,
    time::{Duration, UNIX_EPOCH},
};

use semble_core::{
    cache::CacheLayout, ContentType, Embedder, SearchEngine, SearchRequest, SembleConfig,
};

struct ConstantEmbedder;

impl Embedder for ConstantEmbedder {
    fn id(&self) -> &str {
        "skipped-source-cache"
    }

    fn dimensions(&self) -> usize {
        2
    }

    fn encode(&self, texts: &[String]) -> semble_core::Result<Vec<Vec<f32>>> {
        Ok(vec![vec![1.0, 0.0]; texts.len()])
    }
}

#[test]
fn an_unchanged_unindexed_file_does_not_rewrite_warm_search_caches() {
    let source = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let root = source.path();
    let content = [ContentType::Code];
    fs::write(root.join("keep.rs"), "fn visible() {}\n").unwrap();
    fs::write(root.join("blank.rs"), "   \n").unwrap();
    fs::write(root.join("opaque.rs"), b"not text\0").unwrap();

    let config = SembleConfig::new(cache.path());
    let identity = root.canonicalize().unwrap();
    let layout = CacheLayout::new(
        &config.cache_dir,
        &identity.to_string_lossy(),
        ConstantEmbedder.id(),
        &content,
        config.desired_chunk_bytes,
    );
    let engine = SearchEngine::with_embedder(config, Arc::new(ConstantEmbedder));

    let initial = engine.prepare(root, &content).unwrap();
    assert_eq!(initial.file_count, 1);
    assert_eq!(initial.source_bytes, b"fn visible() {}\n".len() as u64);
    let earlier = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    let mark_cache = || {
        for path in [&layout.snapshot, &layout.runtime] {
            File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(earlier))
                .unwrap();
        }
    };
    let cache_times = || {
        [&layout.snapshot, &layout.runtime]
            .map(|path| fs::metadata(path).unwrap().modified().unwrap())
    };

    mark_cache();
    let marker = cache_times();
    let result = |symbol| engine.search(SearchRequest::new(symbol, root)).unwrap();
    assert_eq!(result("visible").results[0].file_path, "keep.rs");
    let after_search = cache_times();
    mark_cache();
    assert_eq!(engine.refresh(root, &content).unwrap(), initial);
    assert_eq!(
        [after_search, cache_times()],
        [marker; 2],
        "unchanged skipped sources must not cause an index rewrite"
    );

    fs::write(root.join("blank.rs"), "fn now_indexed() {}\n").unwrap();
    assert_eq!(engine.refresh(root, &content).unwrap().file_count, 2);
    assert_eq!(result("now_indexed").results[0].file_path, "blank.rs");
    assert_ne!(cache_times(), marker);

    fs::remove_file(root.join("opaque.rs")).unwrap();
    assert_eq!(engine.refresh(root, &content).unwrap().file_count, 2);
    mark_cache();
    let marker = cache_times();
    assert_eq!(result("visible").results[0].file_path, "keep.rs");
    assert_eq!(cache_times(), marker);
}
