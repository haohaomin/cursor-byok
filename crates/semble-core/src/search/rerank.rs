//! Definition boosts, path priors, file coherence, and result saturation.

use std::collections::HashMap;

use regex::Regex;

use crate::Chunk;
use crate::index::{typescript_block_comment_spans, uses_typescript_comment_parser};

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

fn matches_definition(
    pattern: &Regex,
    chunk: &Chunk,
    typescript_parser: &mut Option<tree_sitter::Parser>,
) -> bool {
    let first_block_opener = uses_typescript_comment_parser(chunk)
        .then(|| chunk.content.find("/*"))
        .flatten();
    let Some(opener) = first_block_opener else {
        return pattern.is_match(&chunk.content);
    };
    let mut captures = pattern.captures_iter(&chunk.content);
    let Some(first) = captures.next() else {
        return false;
    };
    let first = first.get(1).expect("captured definition symbol");
    if opener + 2 > first.start() {
        return true;
    }
    if typescript_parser.is_none() {
        *typescript_parser = crate::language::parser_for("typescript");
    }
    let Some(parser) = typescript_parser.as_mut() else {
        return true;
    };
    let spans = typescript_block_comment_spans(parser, &chunk.content);
    let real = |matched: regex::Match<'_>| {
        !spans.iter().any(|&(start,end)| start <= matched.start() && matched.end() <= end)
    };
    real(first) || captures.any(|capture| real(capture.get(1).expect("captured definition symbol")))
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
        let pattern = Regex::new(&format!(r"(?m)(?:^|\s)(?:class|def|fn|func|function|struct|enum|trait|interface|type|record|module|namespace|protocol)\s+({})(?:\s|[<({{:\[;]|$)", regex::escape(symbol))).ok();
        if let Some(pattern) = pattern {
            let mut typescript_parser = None;
            for (&index, score) in &mut scores {
                if matches_definition(&pattern, &chunks[index], &mut typescript_parser) {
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

    #[test]
    fn typescript_comment_examples_do_not_receive_fallback_definition_bonus() {
        let cases = [
            ("closed-example", "src/a.ts", "typescript",
             "/*\nfunction renderCard(): number { return 1; }\n*/\nexport const sample = 1;", false),
            ("reference", "src/b.ts", "typescript",
             "export const sample = 'renderCard';", false),
            ("real-definition", "src/c.ts", "typescript",
             "export function renderCard(): number { return 2; }", true),
            ("real-after-example", "src/d.ts", "typescript",
             "/*\nfunction renderCard(): number { return 1; }\n*/\nexport function renderCard(): number { return 2; }", true),
            ("string-marker", "src/e.ts", "typescript",
             "const banner = '/*';\nexport function renderCard(): number { return 3; }", true),
            ("two-closed-examples", "src/f.mts", "typescript",
             "/*\nfunction renderCard(): number { return 1; }\n*/\n/*\nfunction renderCard(): number { return 2; }\n*/\nexport const sample = 1;", false),
            ("unreliable-fragment", "src/g.ts", "typescript",
             "const banner = '/*';\nfunction renderCard() {", true),
            ("other-language-unchanged", "src/h.js", "javascript",
             "/*\nfunction renderCard() {}\n*/", true),
            ("tsx-unchanged", "src/i.tsx", "typescript",
             "/*\nfunction renderCard() {}\n*/", true),
        ];
        let mut parser = crate::language::parser_for("typescript").expect("actual TypeScript parser");
        for (name, _, language, source, _) in cases.iter().copied() {
            if language == "typescript" && name != "tsx-unchanged" {
                let tree = parser.parse(source, None).unwrap();
                assert_eq!(tree.root_node().has_error(), name == "unreliable-fragment", "syntax precondition: {name}");
            }
        }
        let chunks = cases.iter().map(|(_, path, language, source, _)| Chunk {
            file_path: (*path).into(), start_line: 1,
            end_line: source.lines().count(), language: Some((*language).into()),
            content: (*source).into(),
        }).collect::<Vec<_>>();
        let scores = HashMap::from_iter((0..chunks.len()).map(|i| (i, 0.5_f32)));
        let neutral = rerank(scores.clone(), &chunks, "plain words", chunks.len())
            .into_iter().collect::<HashMap<_,_>>();
        let actual = rerank(scores, &chunks, "renderCard", chunks.len())
            .into_iter().collect::<HashMap<_,_>>();
        assert_eq!(neutral.len(), chunks.len());
        assert_eq!(actual.len(), chunks.len(), "comment examples must remain searchable");
        let observed = cases.iter().enumerate().map(|(i, &(name, _, _, _, boost))| {
            (name, neutral[&i], actual[&i], neutral[&i] + if boost { 1.5 } else { 0.0 })
        }).collect::<Vec<_>>();
        eprintln!("ordinary TS fallback definition score controls: {observed:?}");
        assert!(observed.iter().all(|(_, _, actual, expected)| actual.to_bits()==expected.to_bits()));
    }

    #[test]
    fn exact_miss_uses_hybrid_fallback_without_comment_definition_bonus() {
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use crate::source::SnapshotFile;
        use std::sync::{Arc, atomic::{AtomicBool, AtomicUsize, Ordering}};

        struct Toy(Arc<AtomicUsize>);
        impl Embedder for Toy {
            fn id(&self) -> &str { "ordinary-ts-fallback-documentation-fixture" }
            fn dimensions(&self) -> usize { 2 }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0,0.0]).collect())
            }
        }
        let sources = [
            ("src/a.ts", "export const reference = 'renderCard';"),
            ("src/z.ts", "/*\nfunction renderCard(): number { return 1; }\n*/\nexport const example = 1;"),
        ];
        let mut parser = crate::language::parser_for("typescript").unwrap();
        for (path, source) in sources {
            let tree = parser.parse(source, None).unwrap();
            assert!(!tree.root_node().has_error(), "ordinary legal TS {path}");
            let chunks=crate::chunk::chunk_source(source,path,Some("typescript"),750);
            assert_eq!(chunks.len(),1,"actual default chunk: {path}");
            assert!(chunks[0].content.contains("renderCard"));
            if path == "src/z.ts" {
                let root=tree.root_node();
                let mut cursor=root.walk();
                let comment=root.named_children(&mut cursor)
                    .find(|node|node.kind()=="comment").expect("actual block comment");
                assert!(comment.utf8_text(source.as_bytes()).unwrap().contains("function renderCard"));
            }
            assert!(!crate::index::extract_definitions(&chunks).iter().any(|d|d.symbol=="renderCard"),
                "#621 exact comment identity must be fixed before testing fallback");
        }
        let files = sources.map(|(path, source)| SnapshotFile {
            relative_path: path.into(), bytes: source.as_bytes().to_vec(),
        });
        let calls=Arc::new(AtomicUsize::new(0));
        let engine=SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-ts-comment-fallback-cache"),
            Arc::new(Toy(Arc::clone(&calls))),
        );
        let request=|| {
            let mut q=SearchRequest::new("renderCard","unused-virtual-repo");
            q.top_k=2; q.max_snippet_lines=None; q
        };
        let before=calls.load(Ordering::SeqCst);
        let prepared=engine.prepare_snapshot(&files,None).unwrap();
        let source_calls=calls.load(Ordering::SeqCst)-before;
        assert_eq!(source_calls,2,"only local toy document encoding");
        assert_eq!(prepared.files.iter().map(|file|file.chunks.len()).sum::<usize>(),2);
        let loaded=crate::index::LoadedIndex::from_snapshot(prepared.clone()).unwrap();
        assert!(loaded.lexical.exact_symbol("renderCard",&loaded.chunks,2).is_empty(),"actual exact miss");
        let bytes=serde_json::to_string(&prepared).unwrap();

        let before=calls.load(Ordering::SeqCst);
        let fresh=engine.search_snapshot(request(),&files,&AtomicBool::new(false)).unwrap();
        let fresh_calls=calls.load(Ordering::SeqCst)-before;
        let before=calls.load(Ordering::SeqCst);
        let roundtrip=engine.search_prepared_snapshot(
            request(),serde_json::from_str(&bytes).unwrap(),&files,
        ).unwrap();
        let roundtrip_calls=calls.load(Ordering::SeqCst)-before;
        assert_eq!(fresh_calls,source_calls+1,"one actual local query encoding after exact miss");
        assert_eq!(roundtrip_calls,1,"prepared local fallback query encoding");

        // RRF K=60: any pre-rerank score <=1/61, and the file-coherence
        // bonus <=0.2*the maximum. One result per file, no path penalties here.
        // With no actual definition, both ordinary scores must remain <=1.2/61.
        let neutral_upper = 1.2_f32 / 61.0 + 1e-6;
        let observed = [("fresh",fresh),("prepared",roundtrip)].into_iter().map(|(name,res)| {
            let both=res.results.len()==2 &&
                res.results.iter().any(|hit|hit.file_path=="src/a.ts") &&
                res.results.iter().any(|hit|hit.file_path=="src/z.ts" &&
                    hit.content.as_deref().is_some_and(|s|s.contains("function renderCard")));
            let scores=res.results.iter().map(|hit|(hit.file_path.clone(),hit.score)).collect::<Vec<_>>();
            let healthy=both && scores.iter().all(|(_,score)|*score>0.0 && *score<=neutral_upper);
            (name,both,scores,healthy)
        }).collect::<Vec<_>>();
        eprintln!("ordinary TS exact miss fallback: fresh_calls={fresh_calls} prepared_calls={roundtrip_calls} results={observed:?}");
        assert!(observed.iter().all(|(_,_,_,healthy)|*healthy));
    }

}
