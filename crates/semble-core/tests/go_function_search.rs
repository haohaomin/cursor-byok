use std::{
    fs,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};

use semble_core::{source::SnapshotFile, Embedder, SearchEngine, SearchRequest, SembleConfig};

struct ConstantEmbedder(Arc<AtomicUsize>);

impl Embedder for ConstantEmbedder {
    fn id(&self) -> &str {
        "go-function-search-fixture"
    }

    fn dimensions(&self) -> usize {
        2
    }

    fn encode(&self, texts: &[String]) -> semble_core::Result<Vec<Vec<f32>>> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
    }
}

#[test]
fn go_function_definition_stays_first_when_opening_the_persisted_index() {
    let workspace = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let source = workspace.path();
    fs::write(
        source.join("a_calls.go"),
        "package fixture\n\nfunc useWidget() {\n    LookupWidget()\n    LookupWidget()\n    LookupWidget()\n}\n",
    )
    .unwrap();
    fs::write(
        source.join("z_definition.go"),
        "package fixture\n\nfunc LookupWidget() {}\n",
    )
    .unwrap();

    let config = SembleConfig::new(cache.path());
    let run = |calls: &Arc<AtomicUsize>| {
        SearchEngine::with_embedder(
            config.clone(),
            Arc::new(ConstantEmbedder(Arc::clone(calls))),
        )
        .search(SearchRequest {
            query: "LookupWidget".into(),
            repo: source.into(),
            top_k: 1,
            max_snippet_lines: None,
            content: vec![],
        })
        .unwrap()
        .results
        .pop()
        .unwrap()
    };

    let first = run(&Arc::new(AtomicUsize::new(0)));
    assert_eq!(first.file_path, "z_definition.go");

    let persisted_calls = Arc::new(AtomicUsize::new(0));
    let reopened = run(&persisted_calls);
    assert_eq!(reopened.file_path, "z_definition.go");
    assert!(reopened
        .content
        .as_deref()
        .is_some_and(|text| text.contains("func LookupWidget()")));
    // The new engine can answer directly from the persisted definition index.
    assert_eq!(persisted_calls.load(Ordering::SeqCst), 0);
}

#[test]
fn an_uploaded_index_without_go_definitions_is_rebuilt_from_the_old_version() {
    let cache = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let engine = SearchEngine::with_embedder(
        SembleConfig::new(cache.path()),
        Arc::new(ConstantEmbedder(Arc::clone(&calls))),
    );
    let files = [SnapshotFile {
        relative_path: "widget.go".into(),
        bytes: b"package fixture\n\nfunc LookupWidget() {}\n".to_vec(),
    }];
    let mut old = engine.prepare_snapshot(&files, None).unwrap();
    old.format_version = 7;
    old.files[0].definitions.clear();
    assert!(!engine.snapshot_is_current(&old));
    let prior_calls = calls.load(Ordering::SeqCst);
    let updated = engine.prepare_snapshot(&files, Some(old)).unwrap();
    assert!(engine.snapshot_is_current(&updated));
    assert!(calls.load(Ordering::SeqCst) > prior_calls);
    assert!(updated.files[0]
        .definitions
        .iter()
        .any(|def| def.symbol == "LookupWidget"));
}
