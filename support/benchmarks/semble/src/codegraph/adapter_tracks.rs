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
