//! Ordinary in-memory elapsed-time values only; no external adapter or files.
use super::*;

fn fixture_track(durations_ms: Vec<f64>) -> AdapterTrack {
    AdapterTrack {
        name: "symbol".into(),
        queries: vec![codegraph::AdapterQuery {
            id: "sample".into(),
            query: "ordinary text".into(),
            durations_ms,
            results: Vec::new(),
        }],
    }
}

fn score_timing_track(track: AdapterTrack, repetitions: usize) -> Result<TrackReport, String> {
    let suite = Suite {
        name: "timing-fixture".into(),
        repository: "fixture".into(),
        commit: "fixture".into(),
        queries: vec![QueryCase {
            id: "sample".into(),
            query: "ordinary text".into(),
            literal_query: "ordinary text".into(),
            symbol_query: "ordinary_text".into(),
            expected: vec![ExpectedLocation {
                path: "example.rs".into(),
                line: 1,
            }],
        }],
    };
    codegraph_track(&track, &suite, repetitions)
}

fn assert_invalid_sample(track: AdapterTrack) {
    let error = score_timing_track(track, 2)
        .expect_err("invalid elapsed sample must not enter a benchmark report");
    assert_eq!(
        error,
        "CodeGraph track symbol returned invalid timing sample 2 for query \"sample\"; expected finite nonnegative milliseconds"
    );
}

#[test]
fn negative_json_timing_sample_is_rejected_before_latency_aggregation() {
    let track: AdapterTrack = serde_json::from_str(
        r#"{"name":"symbol","queries":[{"id":"sample","query":"ordinary text","durationsMs":[0.0,-1.25],"results":[]}]}"#,
    )
    .unwrap();
    assert_eq!(track.queries[0].durations_ms, vec![0.0, -1.25]);
    assert_invalid_sample(track);
}

#[test]
fn nonfinite_typed_samples_are_rejected_before_latency_aggregation() {
    // JSON does not represent these float values. This is a direct internal
    // record contract control, not a claim of a malformed JSON decoder.
    for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_invalid_sample(fixture_track(vec![0.0, value]));
    }
}

#[test]
fn finite_zero_signed_zero_and_positive_elapsed_samples_keep_scored_misses() {
    let track = fixture_track(vec![-0.0, 0.0, 2.5]);
    assert!(track.queries[0].durations_ms[0].is_sign_negative());
    let report = score_timing_track(track, 3).unwrap();
    assert_eq!(report.effect.query_count, 1);
    assert_eq!(report.effect.recall_at_10, 0.0);
    assert_eq!(report.queries[0].first_relevant_rank, None);
    for latency in [&report.query_latency, &report.queries[0].latency] {
        assert_eq!(latency.samples, 3);
        assert_eq!(latency.min_ms, 0.0);
        assert_eq!(latency.max_ms, 2.5);
        assert_eq!(latency.mean_ms, 2.5 / 3.0);
        assert_eq!(latency.p50_ms, 0.0);
        assert_eq!(latency.p95_ms, 2.5);
    }
}
