//! Definition boosts, path priors, file coherence, and result saturation.

use std::collections::HashMap;

use regex::Regex;

use crate::Chunk;

pub fn is_symbol_query(query: &str) -> bool {
    let value = query.trim();
    !value.contains(char::is_whitespace)
        && (value.contains("::")
            || value.contains("->")
            || value.contains('.')
            || value.starts_with('_')
            || value
                .chars()
                .any(|character| character == '_' || character.is_ascii_uppercase()))
}

pub fn rerank(
    scores: HashMap<usize, f32>,
    chunks: &[Chunk],
    query: &str,
    top_k: usize,
) -> Vec<(usize, f32)> {
    if scores.is_empty() {
        return Vec::new();
    }
    let mut scores = scores;
    let max = scores.values().copied().fold(0.0_f32, f32::max);
    // RRF scores are f32, but summing them in hash iteration order at that
    // precision can turn two equal file-coherence weights into a false tie-break.
    let mut file_sum = HashMap::<&str, f64>::new();
    let mut best = HashMap::<&str, usize>::new();
    for (&index, &score) in &scores {
        *file_sum.entry(&chunks[index].file_path).or_default() += f64::from(score);
        best.entry(&chunks[index].file_path)
            .and_modify(|current| {
                if score > scores[current]
                    || (score == scores[current]
                        && (chunks[index].start_line, index)
                            < (chunks[*current].start_line, *current))
                {
                    *current = index;
                }
            })
            .or_insert(index);
    }
    let max_sum = file_sum
        .values()
        .copied()
        .fold(0.0_f64, f64::max)
        .max(f64::from(f32::EPSILON));
    for (path, index) in best {
        *scores.entry(index).or_default() += max * 0.2 * (file_sum[path] / max_sum) as f32;
    }

    if is_symbol_query(query) {
        let symbol = query
            .rsplit([':', '.', '>'])
            .find(|part| !part.is_empty())
            .unwrap_or(query)
            .trim();
        let pattern = Regex::new(&format!(r"(?m)(?:^|\s)(?:class|def|fn|func|function|struct|enum|trait|interface|type|record|module|namespace|protocol)\s+{}(?:\s|[<({{:\[;]|$)", regex::escape(symbol))).ok();
        if let Some(pattern) = pattern {
            for (&index, score) in &mut scores {
                if pattern.is_match(&chunks[index].content) {
                    *score += max * 3.0;
                }
            }
        }
    }

    let mut ranked = scores
        .into_iter()
        .map(|(index, score)| (index, score * path_penalty(&chunks[index].file_path)))
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .1
            .total_cmp(&left.1)
            .then_with(|| chunks[left.0].file_path.cmp(&chunks[right.0].file_path))
            .then_with(|| chunks[left.0].start_line.cmp(&chunks[right.0].start_line))
            .then_with(|| left.0.cmp(&right.0))
    });
    let mut selected = Vec::new();
    let mut per_file = HashMap::<&str, usize>::new();
    for (index, mut score) in ranked {
        let count = per_file.entry(&chunks[index].file_path).or_default();
        if *count > 0 {
            score *= 0.5_f32.powi(*count as i32);
        }
        *count += 1;
        selected.push((index, score));
    }
    selected.sort_by(|left, right| {
        right
            .1
            .total_cmp(&left.1)
            .then_with(|| chunks[left.0].file_path.cmp(&chunks[right.0].file_path))
            .then_with(|| chunks[left.0].start_line.cmp(&chunks[right.0].start_line))
            .then_with(|| left.0.cmp(&right.0))
    });
    selected.truncate(top_k);
    selected
}

pub(super) fn path_penalty(path: &str) -> f32 {
    let value = path.replace('\\', "/").to_ascii_lowercase();
    let mut penalty = 1.0;
    if value
        .split('/')
        .any(|part| matches!(part, "test" | "tests" | "__tests__" | "spec" | "testing"))
        || value.contains(".test.")
        || value.contains(".spec.")
        || value.ends_with("_test.rs")
        || value.ends_with("_test.go")
    {
        penalty *= 0.3;
    }
    if value.split('/').any(|part| {
        matches!(
            part,
            "compat" | "_compat" | "legacy" | "example" | "examples"
        )
    }) {
        penalty *= 0.3;
    }
    if value.ends_with(".d.ts") {
        penalty *= 0.7;
    }
    if matches!(value.rsplit('/').next(), Some("__init__.py" | "package-info.java")) {
        penalty *= 0.5;
    }
    penalty
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_boost_breaks_ties_by_source_position_not_hash_order() {
        let scores = HashMap::from([(0, 0.5), (1, 0.5)]);
        // Put the later match first in the map's iteration order so this test
        // reproduces the wrong boost regardless of the process's hash seed.
        let later = *scores.keys().next().unwrap();
        let earlier = 1 - later;
        let chunks = [0, 1].map(|index| {
            let line = if index == earlier { 1 } else { 20 };
            Chunk {
                file_path: "src/lib.rs".into(),
                start_line: line,
                end_line: line,
                language: None,
                content: String::new(),
            }
        });
        assert_eq!(rerank(scores, &chunks, "words", 1)[0].0, earlier);

        let unequal = HashMap::from([(earlier, 0.25), (later, 0.5)]);
        assert_eq!(rerank(unequal, &chunks, "words", 1)[0].0, later);
    }

    #[test]
    fn recognizes_symbols_and_penalizes_tests() {
        assert!(is_symbol_query("SearchEngine"));
        assert!(!is_symbol_query("find the search engine"));
        assert!(path_penalty("tests/search_test.rs") < path_penalty("src/search.rs"));
    }

    #[test]
    fn special_basename_prior_is_independent_of_path_depth() {
        for path in ["__init__.py", "package-info.java", "__INIT__.PY", "PACKAGE-INFO.JAVA", "src/__init__.py", "src\\PACKAGE-INFO.JAVA"] {
            assert_eq!(path_penalty(path), 0.5, "{path}");
        }
        for path in ["other__init__.py", "package-info.java.bak", "normal.py"] {
            assert_eq!(path_penalty(path), 1.0, "{path}");
        }
        assert_eq!(path_penalty("tests/__init__.py"), 0.3_f32 * 0.5_f32);
    }

    #[test]
    fn equal_evidence_ranks_regular_file_before_special_basename() {
        for path in ["__init__.py", "package-info.java", "src/__init__.py", "src/package-info.java"] {
            let chunks = [path, "z.py"].map(|name| Chunk {
                file_path: name.into(),
                start_line: 1,
                end_line: 1,
                language: None,
                content: String::new(),
            });
            let ranked = rerank(HashMap::from([(0, 0.01_f32), (1, 0.01_f32)]), &chunks, "ordinary words", 2);
            assert_eq!(ranked[0].0, 1, "{path}");
            assert_eq!(ranked[1].0, 0, "{path}");
            assert_eq!(ranked[1].1 * 2.0, ranked[0].1, "{path}");
        }
    }

    #[test]
    fn equal_file_evidence_is_independent_of_score_map_iteration_order() {
        // Equal reciprocal-rank multisets for two files; each file gets a
        // different traversal order, specified independently of the hash seed.
        let n = 24;
        let weights: Vec<f32> = (0..n)
            .map(|r| 0.5 / (61 + r) as f32 + 0.5 / (61 + 2 * n - 1 - r) as f32)
            .collect();
        let mut scores: HashMap<usize, f32> = (0..2 * n).map(|index| (index, 0.0)).collect();
        let order = scores.keys().copied().collect::<Vec<_>>();
        let mut chunks = (0..2 * n)
            .map(|_| Chunk {
                file_path: String::new(),
                start_line: 1,
                end_line: 1,
                language: None,
                content: String::new(),
            })
            .collect::<Vec<_>>();
        for (i, &key) in order.iter().enumerate() {
            let (file, rotation) = if i < n { ("a.sh", 10) } else { ("b.sh", 18) };
            let rank = (i % n + rotation) % n;
            chunks[key].file_path = file.into();
            chunks[key].start_line = rank + 1;
            chunks[key].end_line = rank + 1;
            *scores.get_mut(&key).unwrap() = weights[rank];
        }
        let best = rerank(scores, &chunks, "read records", 2);
        assert_eq!(chunks[best[0].0].file_path, "a.sh");
        assert_eq!(chunks[best[1].0].file_path, "b.sh");
        assert_eq!(best[0].1, best[1].1);
    }
}
