//! Match the filesystem path accepted by ground-truth validation in both scorers.

use std::{fs, sync::Arc};

use super::*;

struct FixtureEmbedding;

impl semble_core::Embedder for FixtureEmbedding {
    fn id(&self) -> &str {
        "benchmark-path-test"
    }
    fn dimensions(&self) -> usize {
        2
    }
    fn encode(&self, input: &[String]) -> semble_core::Result<Vec<Vec<f32>>> {
        Ok(vec![vec![1.0, 0.0]; input.len()])
    }
}

#[test]
fn valid_relative_label_matches_the_retrieved_source() {
    let tmp = tempfile::tempdir().unwrap();
    let suites = tmp.path().join("suites");
    let source = tmp.path().join("repo");
    fs::create_dir(&suites).unwrap();
    fs::create_dir_all(source.join("src")).unwrap();
    fs::write(source.join("src/lib.rs"), "pub fn path_probe() {}\n").unwrap();
    let data = serde_json::json!({
        "name": "tiny", "repository": "fixture", "commit": "test",
        "queries": [{"id":"q", "query":"path_probe", "literal_query":"pub fn path_probe",
                     "symbol_query":"path_probe", "expected":[{"path":"./src//./lib.rs","line":1}]}]
    });
    fs::write(suites.join("tiny.json"), data.to_string()).unwrap();
    let suite = case::load_suites(&suites).unwrap().remove(0);
    validate_ground_truth(&suite, &source).unwrap();

    let engine = SearchEngine::with_embedder(
        SembleConfig::new(tmp.path().join("cache")),
        Arc::new(FixtureEmbedding),
    );
    let case = &suite.queries[0];
    let (report, _) =
        benchmark_semble_query(&engine, &source, case, &case.symbol_query, 1).unwrap();
    assert_eq!(report.results[0].path, "src/lib.rs");
    assert_eq!(report.first_relevant_rank, Some(1));
}

#[test]
fn codegraph_numbered_lines_and_ranges_apply_the_same_path_rules() {
    let expected = [ExpectedLocation {
        path: "./src//lib.rs".into(),
        line: 2,
    }];
    let mut result = AdapterResult {
        path: "src/lib.rs".into(),
        start_line: 1,
        end_line: 3,
        score: 1.0,
        lines: None,
    };
    assert!(summarize_codegraph(1, &result, &expected).relevant);
    result.lines = Some(vec![1, 2, 3]);
    assert!(summarize_codegraph(1, &result, &expected).relevant);
    result.lines = Some(vec![1, 3]);
    assert!(!summarize_codegraph(1, &result, &expected).relevant);
    result.lines = Some(vec![2]);
    result.path = "other/lib.rs".into();
    assert!(!summarize_codegraph(1, &result, &expected).relevant);
}
