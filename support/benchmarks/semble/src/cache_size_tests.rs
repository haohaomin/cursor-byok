//! Disk footprint of each real benchmark index must survive cache reuse.
use std::sync::Arc;

use super::*;

struct TinyModel(&'static str);

impl semble_core::Embedder for TinyModel {
    fn id(&self) -> &str {
        self.0
    }
    fn dimensions(&self) -> usize {
        2
    }
    fn encode(&self, input: &[String]) -> semble_core::Result<Vec<Vec<f32>>> {
        Ok(vec![vec![1.0, 0.0]; input.len()])
    }
}

#[test]
fn warm_index_reports_its_own_bytes_with_another_checkout_in_the_cache() {
    let temp = tempfile::tempdir().unwrap();
    let cache = temp.path().join("cache");
    let source_a = temp.path().join("repo-a");
    let source_b = temp.path().join("repo-b");
    for source in [&source_a, &source_b] {
        fs::create_dir(source).unwrap();
        fs::write(source.join("lib.rs"), "pub fn target_symbol() {}\n").unwrap();
    }
    fs::write(source_b.join("extra.rs"), "pub fn distinct_file() {}\n").unwrap();
    let suite: Suite = serde_json::from_value(serde_json::json!({
        "name":"fixture", "repository":"local", "commit":"test",
        "queries":[{"id":"q", "query":"target_symbol", "literal_query":"pub fn target_symbol",
                    "symbol_query":"target_symbol", "expected":[{"path":"lib.rs","line":1}]}]
    }))
    .unwrap();
    let measure = |source: &Path, model| {
        benchmark_semble(&suite, source, 1, || {
            Ok(SearchEngine::with_embedder(
                SembleConfig::new(&cache),
                Arc::new(TinyModel(model)),
            ))
        })
        .unwrap()
        .index
        .persisted_index_bytes
    };
    let cold_a = measure(&source_a, "fixture-A");
    let cold_b = measure(&source_b, "fixture-A");
    let separate_model = measure(&source_a, "fixture-B");
    assert!(separate_model > 0);
    assert!(cold_a > 0 && cold_b > cold_a, "{cold_a}, {cold_b}");
    assert_eq!(
        directory_size(&cache.join("indexes")).unwrap(),
        cold_a + cold_b + separate_model
    );
    let warm_a = measure(&source_a, "fixture-A");
    let warm_b = measure(&source_b, "fixture-A");
    assert_eq!((warm_a, warm_b), (cold_a, cold_b));

    // A valid runtime file alone is enough to load the index. Count the file
    // that exists rather than treating the optional missing snapshot as an error.
    let runtime_only = temp.path().join("runtime-only");
    let identity = fs::canonicalize(&source_a).unwrap();
    let layout = |root: &Path| {
        let config = SembleConfig::new(root);
        semble_core::cache::CacheLayout::new(
            root,
            &identity.to_string_lossy(),
            "fixture-A",
            &[ContentType::Code],
            config.desired_chunk_bytes,
        )
    };
    let from = layout(&cache);
    let to = layout(&runtime_only);
    fs::create_dir_all(to.runtime.parent().unwrap()).unwrap();
    let runtime_size = fs::copy(from.runtime, &to.runtime).unwrap();
    let engine = SearchEngine::with_embedder(
        SembleConfig::new(runtime_only),
        Arc::new(TinyModel("fixture-A")),
    );
    engine.prepare(&source_a, &[ContentType::Code]).unwrap();
    assert!(!to.snapshot.exists());
    assert_eq!(
        engine
            .persisted_local_index_bytes(&source_a, &[ContentType::Code])
            .unwrap(),
        runtime_size
    );
}
