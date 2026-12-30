//! Validate the external adapter response before including it in a report.
use super::AdapterOutput;

pub(super) fn parse(bytes: &[u8]) -> Result<AdapterOutput, String> {
    let output: AdapterOutput = serde_json::from_slice(bytes)
        .map_err(|error| format!("parse CodeGraph benchmark output: {error}"))?;
    let mut seen = std::collections::HashSet::new();
    for track in &output.tracks {
        let name = track.name.as_str();
        if !crate::TRACKS.contains(&name) {
            return Err(format!(
                "CodeGraph adapter returned unexpected track {name}"
            ));
        }
        if !seen.insert(name) {
            return Err(format!("CodeGraph adapter returned duplicate track {name}"));
        }
    }
    for name in crate::TRACKS {
        if !seen.contains(name) {
            return Err(format!("CodeGraph adapter omitted required track {name}"));
        }
    }
    if !output.load_ms.is_finite() || output.load_ms < 0.0 {
        return Err(
            "CodeGraph adapter returned invalid load timing; expected finite nonnegative milliseconds"
                .into(),
        );
    }
    Ok(output)
}

#[cfg(test)]
mod adapter_track_tests {
    use super::*;

    fn parse(names: &[&str]) -> Result<AdapterOutput, String> {
        let tracks = names
            .iter()
            .map(|name| serde_json::json!({"name":name,"queries":[]}))
            .collect::<Vec<_>>();
        let encoded = serde_json::to_vec(&serde_json::json!({
            "loadMs":0, "stats":{"nodeCount":0,"edgeCount":0,"fileCount":0}, "tracks":tracks
        }))
        .unwrap();
        super::parse(&encoded)
    }

    fn parse_with_load_ms(load_ms: f64, names: &[&str]) -> Result<AdapterOutput, String> {
        let tracks = names
            .iter()
            .map(|name| serde_json::json!({"name":name,"queries":[]}))
            .collect::<Vec<_>>();
        let encoded = serde_json::to_vec(&serde_json::json!({
            "loadMs":load_ms, "stats":{"nodeCount":0,"edgeCount":0,"fileCount":0}, "tracks":tracks
        }))
        .unwrap();
        super::parse(&encoded)
    }

    #[test]
    fn negative_cached_load_timing_is_rejected_before_reporting() {
        let error = parse_with_load_ms(-2.5, &crate::TRACKS)
            .expect_err("negative elapsed load timing must not enter an index report");
        assert_eq!(
            error,
            "CodeGraph adapter returned invalid load timing; expected finite nonnegative milliseconds"
        );
    }

    #[test]
    fn cached_load_timing_keeps_finite_zero_signed_zero_and_positive_values() {
        for value in [-0.0_f64, 0.0, 2.5] {
            let parsed = parse_with_load_ms(value, &crate::TRACKS).unwrap();
            assert_eq!(parsed.load_ms.to_bits(), value.to_bits());
        }
    }

    #[test]
    fn existing_track_diagnostics_precede_invalid_cached_load_timing() {
        for (names, expected) in [
            (
                &["literal", "natural_language"][..],
                "CodeGraph adapter omitted required track symbol",
            ),
            (
                &["symbol", "literal", "natural_language", "symbol"][..],
                "CodeGraph adapter returned duplicate track symbol",
            ),
            (
                &["symbol", "literal", "natural_language", "other"][..],
                "CodeGraph adapter returned unexpected track other",
            ),
        ] {
            let error = parse_with_load_ms(-2.5, names)
                .expect_err("existing track-set diagnostic must still be reported first");
            assert_eq!(error, expected);
        }
    }

    #[test]
    fn incomplete_or_ambiguous_adapter_track_sets_are_rejected() {
        for (names, diagnostic) in [
            (
                vec!["literal", "natural_language"],
                "omitted required track symbol",
            ),
            (
                vec!["symbol", "literal", "natural_language", "symbol"],
                "duplicate track symbol",
            ),
            (
                vec!["symbol", "literal", "natural_language", "other"],
                "unexpected track other",
            ),
        ] {
            let error = parse(&names).unwrap_err();
            assert!(error.contains(diagnostic), "{error}");
        }
    }

    #[test]
    fn each_requested_track_can_be_returned_in_any_order() {
        assert!(parse(&["symbol", "literal", "natural_language"]).is_ok());
    }
}
