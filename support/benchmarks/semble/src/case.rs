//! Version-pinned benchmark suites and hand-labelled implementation locations.

use std::{collections::HashSet, fs, path::Path};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Suite {
    pub name: String,
    pub repository: String,
    pub commit: String,
    pub queries: Vec<QueryCase>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct QueryCase {
    pub id: String,
    pub query: String,
    pub literal_query: String,
    pub symbol_query: String,
    pub expected: Vec<ExpectedLocation>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ExpectedLocation {
    pub path: String,
    pub line: usize,
}

pub fn load_suites(directory: &Path) -> Result<Vec<Suite>, String> {
    let mut paths = fs::read_dir(directory)
        .map_err(|error| format!("read cases directory {}: {error}", directory.display()))?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .collect::<Vec<_>>();
    paths.sort();
    let mut suites = Vec::with_capacity(paths.len());
    // Source checkouts and their lookup map are both keyed by the suite name.
    let mut first_by_name = std::collections::HashMap::<String, usize>::new();
    for path in paths {
        let bytes = fs::read(&path)
            .map_err(|error| format!("read benchmark suite {}: {error}", path.display()))?;
        let suite = serde_json::from_slice::<Suite>(&bytes)
            .map_err(|error| format!("parse benchmark suite {}: {error}", path.display()))?;
        validate_suite(&suite)?;
        if let Some(&first) = first_by_name.get(&suite.name) {
            let prior: &Suite = &suites[first];
            if prior.repository != suite.repository || prior.commit != suite.commit {
                return Err(format!(
                    "suite name {:?} has conflicting sources; use distinct names for different repositories or commits",
                    suite.name
                ));
            }
        } else {
            first_by_name.insert(suite.name.clone(), suites.len());
        }
        suites.push(suite);
    }
    if suites.is_empty() {
        return Err(format!(
            "no benchmark suites found in {}",
            directory.display()
        ));
    }
    Ok(suites)
}

fn validate_suite(suite: &Suite) -> Result<(), String> {
    if suite.name.trim().is_empty()
        || suite.repository.trim().is_empty()
        || suite.commit.trim().is_empty()
        || suite.queries.is_empty()
    {
        return Err(format!("suite {:?} is missing required fields", suite.name));
    }
    let mut ids = HashSet::with_capacity(suite.queries.len());
    for query in &suite.queries {
        if query.id.trim().is_empty()
            || query.query.trim().is_empty()
            || query.literal_query.trim().is_empty()
            || query.symbol_query.trim().is_empty()
            || query.expected.is_empty()
        {
            return Err(format!(
                "suite {} contains an incomplete query case",
                suite.name
            ));
        }
        if !ids.insert(query.id.as_str()) {
            return Err(format!(
                "suite {} contains duplicate query id {:?}",
                suite.name, query.id
            ));
        }
        if query
            .expected
            .iter()
            .any(|location| location.path.trim().is_empty() || location.line == 0)
        {
            return Err(format!(
                "suite {} query {} contains an invalid expected location",
                suite.name, query.id
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_case(dir: &Path, file: &str, name: &str, repository: &str, commit: &str) {
        let suite = serde_json::json!({
            "name": name, "repository": repository, "commit": commit,
            "queries": [{
                "id": file, "query": "marker", "literal_query": "revision marker",
                "symbol_query": "revision_marker", "expected": [{"path": "marker.rs", "line": 1}],
            }],
        });
        fs::write(dir.join(file), serde_json::to_vec(&suite).unwrap()).unwrap();
    }

    #[test]
    fn one_suite_name_cannot_select_conflicting_sources() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        write_case(dir, "a.json", "fixture", "local-source", "first-pin");
        for (repository, pin) in [
            ("local-source", "second-pin"),
            ("other-source", "first-pin"),
        ] {
            write_case(dir, "b.json", "fixture", repository, pin);
            let message = load_suites(dir).expect_err("a source directory cannot hold both pins");
            assert!(message.contains("fixture"), "{message}");
            assert!(message.contains("conflicting"), "{message}");
        }
    }

    #[test]
    fn different_names_and_supplemental_cases_on_one_pin_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        write_case(dir, "a.json", "alpha", "local-source", "first-pin");
        write_case(dir, "b.json", "beta", "local-source", "second-pin");
        write_case(dir, "c.json", "alpha", "local-source", "first-pin");
        let suites = load_suites(dir).unwrap();
        assert_eq!(suites.len(), 3);
        assert_eq!(suites[0].name, "alpha");
        assert_eq!(suites[1].name, "beta");
        assert_eq!(suites[2].queries[0].id, "c.json");
    }

    #[test]
    fn rejects_locations_without_a_line_number() {
        let suite = Suite {
            name: "fixture".into(),
            repository: "https://example.test/repo".into(),
            commit: "abc".into(),
            queries: vec![QueryCase {
                id: "q1".into(),
                query: "find it".into(),
                literal_query: "find_it result value".into(),
                symbol_query: "findIt".into(),
                expected: vec![ExpectedLocation {
                    path: "src/lib.rs".into(),
                    line: 0,
                }],
            }],
        };
        assert!(validate_suite(&suite).is_err());
    }

    #[test]
    fn query_ids_must_be_unique_within_each_suite() {
        let query = |id: &str, path: &str| QueryCase {
            id: id.into(),
            query: format!("find {path}"),
            literal_query: "find impl".into(),
            symbol_query: "find".into(),
            expected: vec![ExpectedLocation {
                path: path.into(),
                line: 1,
            }],
        };
        let mut suite = Suite {
            name: "fixture".into(),
            repository: "https://example.test/repo".into(),
            commit: "abc".into(),
            queries: vec![query("q1", "one.rs"), query("q1", "two.rs")],
        };
        let error = validate_suite(&suite).unwrap_err();
        assert!(error.contains("fixture") && error.contains("q1"));
        suite.queries[1].id = "Q1".into();
        assert!(validate_suite(&suite).is_ok());
    }
}
