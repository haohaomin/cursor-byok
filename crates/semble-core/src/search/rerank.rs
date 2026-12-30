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
    let mut files = HashMap::<&str, (f64, usize, f32)>::new();
    for (&index, &score) in &scores {
        files.entry(&chunks[index].file_path)
            .and_modify(|(sum, current, current_score)| {
                *sum += f64::from(score);
                if score > *current_score
                    || (score == *current_score
                        && (chunks[index].start_line, index)
                            < (chunks[*current].start_line, *current))
                {
                    *current = index;
                    *current_score = score;
                }
            })
            .or_insert_with(|| (0.0_f64 + f64::from(score), index, score));
    }
    let max_sum = files
        .values()
        .map(|(sum, _, _)| *sum)
        .fold(0.0_f64, f64::max)
        .max(f64::from(f32::EPSILON));
    for (sum, index, _) in files.into_values() {
        *scores.entry(index).or_default() += max * 0.2 * (sum / max_sum) as f32;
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
    if value.ends_with("/__init__.py") || value.ends_with("/package-info.java") {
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

    fn rerank_reference(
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

    fn coherence_order(n: usize, mut seed: u64) -> Vec<usize> {
        let mut order = (0..n).collect::<Vec<_>>();
        for i in (1..n).rev() {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            order.swap(i, (seed % (i as u64 + 1)) as usize);
        }
        order
    }

    fn coherence_fixture(k: usize, overlap: usize, distribution: usize, seed: u64)
        -> (HashMap<usize, f32>, Vec<Chunk>)
    {
        let n = k * 5;
        let total = match overlap { 0 => 2*n, 1 => n+n/2, _ => n };
        let order = coherence_order(total, seed);
        let semantic = &order[..n];
        let lexical = match overlap {
            0 => order[n..].to_vec(),
            1 => order[n/2..].to_vec(),
            _ => coherence_order(total, seed ^ 0x9e3779b97f4a7c15),
        };
        assert_eq!(semantic.len(), n);
        assert_eq!(lexical.len(), n);
        let scores = super::super::rrf::fuse(semantic, &lexical, if seed % 2 == 0 {0.3} else {0.5});
        let chunks = (0..total).map(|i| {
            let group = match distribution {
                0 => 0,
                1 => i % total.min(8),
                2 => i,
                _ => if i < total*3/4 { 0 } else { i-total*3/4+1 },
            };
            let prefix = match group % 7 {
                1 => "tests", 2 => "examples", 3 => "compat",
                _ => "src",
            };
            let line = i % 13 + 1;
            Chunk {
                file_path: format!("{prefix}/fictional_{group}.rs"),
                start_line: line, end_line: line,
                language: Some("rust".into()),
                content: if i % 5 == 0 { "fn DrawCard() {}".into() } else { "ordinary card text".into() },
            }
        }).collect::<Vec<_>>();
        (scores, chunks)
    }

    fn coherence_bits(output: Vec<(usize, f32)>) -> Vec<(usize, u32)> {
        output.into_iter().map(|(i,s)| (i,s.to_bits())).collect()
    }

    fn coherence_file_ops(scores: &HashMap<usize,f32>, chunks: &[Chunk]) -> (usize, usize, usize, usize) {
        let n = scores.len();
        let f = scores.keys().map(|&i| chunks[i].file_path.as_str())
            .collect::<std::collections::HashSet<_>>().len();
        // These are structural file-map entry/get method calls, not hash probe counts.
        (n, f, 2*n+f, n)
    }

    #[test]
    fn combined_coherence_accumulator_preserves_complete_ranking_bits() {
        let mut comparisons = 0;
        for k in [1,5,20,100] {
            for overlap in 0..3 {
                for distribution in 0..4 {
                    for seed in [1_u64,2,0x123456789abcdef] {
                        let (scores,chunks) = coherence_fixture(k, overlap, distribution, seed);
                        for query in ["draw cards", "DrawCard"] {
                            for limit in [1,5,k,scores.len()] {
                                let a = scores.clone();
                                let b = scores.clone();
                                // Fail explicitly on a harness iteration-order mismatch; the product
                                // candidate must retain the same original input traversal.
                                assert!(a.keys().eq(b.keys()));
                                let expected = coherence_bits(rerank_reference(a,&chunks,query,limit));
                                let actual = coherence_bits(rerank(b,&chunks,query,limit));
                                assert_eq!(actual,expected,"k={k} overlap={overlap} dist={distribution} seed={seed} query={query} limit={limit}");
                                comparisons += 1;
                            }
                        }
                        let (n,f,before,after) = coherence_file_ops(&scores,&chunks);
                        assert!(n>0 && f>0 && before>after);
                    }
                }
            }
        }
        assert_eq!(comparisons,1152);
        // Empty and signed-zero/tie controls are internal helper compatibility,
        // not a claim that ordinary RRF produces negative or missing scores.
        let (_,chunks) = coherence_fixture(1,0,0,7);
        for scores in [HashMap::new(), HashMap::from([(0,0.0),(1,-0.0),(2,0.0)]),
                       HashMap::from([(0,0.5),(1,0.5),(2,0.25)])] {
            let expected = coherence_bits(rerank_reference(scores.clone(),&chunks,"draw cards",10));
            assert_eq!(coherence_bits(rerank(scores,&chunks,"draw cards",10)),expected);
        }
        eprintln!("complete rerank bit comparisons: {comparisons}; 3 extra empty/signed-zero/tie controls");
    }

    fn coherence_time_batch(
        f: fn(HashMap<usize,f32>, &[Chunk], &str, usize) -> Vec<(usize,f32)>,
        scores: &HashMap<usize,f32>, chunks: &[Chunk], k: usize, iterations: usize,
    ) -> f64 {
        let maps = (0..iterations).map(|_| scores.clone()).collect::<Vec<_>>();
        let start = std::time::Instant::now();
        for map in maps {
            let output = f(std::hint::black_box(map), std::hint::black_box(chunks), "draw cards", k);
            std::hint::black_box(output);
        }
        start.elapsed().as_secs_f64()
    }

    #[test]
    #[ignore = "paired local stage benchmark; run optimized when available"]
    fn combined_coherence_accumulator_paired_benchmark() {
        let scenarios = [
            ("tiny-disjoint",1,0,2), ("default-distinct",5,0,2),
            ("default-grouped",5,1,1), ("default-one-file",5,2,0),
            ("medium-skew",20,1,3), ("large-distinct",100,0,2),
            ("large-grouped",100,0,1), ("large-one-file-overlap",100,2,0),
        ];
        for (name,k,overlap,distribution) in scenarios {
            let (scores,chunks) = coherence_fixture(k, overlap, distribution, 0x123456789abcdef);
            let expected = coherence_bits(rerank_reference(scores.clone(),&chunks,"draw cards",k));
            assert_eq!(coherence_bits(rerank(scores.clone(),&chunks,"draw cards",k)),expected);
            let (n,f,before,after) = coherence_file_ops(&scores,&chunks);
            let iterations = (100_000/n).max(200);
            // Warm both functions outside the recorded paired samples.
            let _ = coherence_time_batch(rerank_reference,&scores,&chunks,k,20);
            let _ = coherence_time_batch(rerank,&scores,&chunks,k,20);
            let mut samples = Vec::new();
            for round in 0..9 {
                let (old,new) = if round%2==0 {
                    let old = coherence_time_batch(rerank_reference,&scores,&chunks,k,iterations);
                    let new = coherence_time_batch(rerank,&scores,&chunks,k,iterations);
                    (old,new)
                } else {
                    let new = coherence_time_batch(rerank,&scores,&chunks,k,iterations);
                    let old = coherence_time_batch(rerank_reference,&scores,&chunks,k,iterations);
                    (old,new)
                };
                samples.push((old,new,new/old));
            }
            let mut ratios = samples.iter().map(|x| x.2).collect::<Vec<_>>();
            ratios.sort_by(f64::total_cmp);
            eprintln!("{name}: n={n} files={f} file_map_calls={before}->{after} iters={iterations} median_ratio={} paired_seconds={samples:?}",ratios[ratios.len()/2]);
        }
    }

}
