//! Compact inverted lexical index and definition-aware symbol lookup.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::Chunk;

use super::{IndexedDefinition, IndexedFile};

static DECLARATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?m)^\s*(?:(?:export|default|async|declare|public|private|protected|static|pub(?:\([^)]*\))?)\s+)*(?:function|func|fn|def|class|struct|enum|trait|interface|type|record|module|namespace|protocol)\s+([A-Za-z_][A-Za-z0-9_]*)",
    )
    .expect("static declaration regex")
});

static BINDING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?m)^\s*(?:(?:export|default|declare|public|private|protected|static|pub(?:\([^)]*\))?)\s+)*(?:const|let|var|static)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=\n]+)?=",
    )
    .expect("static binding regex")
});

pub fn tokenize(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut output = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_alphabetic() && bytes[index] != b'_' {
            index += 1;
            continue;
        }
        let start = index;
        index += 1;
        while index < bytes.len() && (bytes[index].is_ascii_alphanumeric() || bytes[index] == b'_')
        {
            index += 1;
        }
        output.extend(split_identifier(&text[start..index]));
    }
    output
}

fn split_identifier(token: &str) -> Vec<String> {
    let lower = token.to_ascii_lowercase();
    let mut parts = Vec::new();
    if token.contains('_') {
        parts.extend(
            lower
                .split('_')
                .filter(|part| !part.is_empty())
                .map(str::to_owned),
        );
    } else {
        let bytes = token.as_bytes();
        let mut start = 0;
        for index in 1..bytes.len() {
            let previous = bytes[index - 1];
            let current = bytes[index];
            let next = bytes.get(index + 1).copied();
            // All split predicates require ASCII letters. A split index is
            // therefore always the start byte of an ASCII uppercase character,
            // even when the input also contains multi-byte UTF-8 characters.
            if (previous.is_ascii_lowercase() && current.is_ascii_uppercase())
                || (previous.is_ascii_uppercase()
                    && current.is_ascii_uppercase()
                    && next.is_some_and(|value| value.is_ascii_lowercase()))
            {
                parts.push(token[start..index].to_ascii_lowercase());
                start = index;
            }
        }
        if start > 0 {
            parts.push(token[start..].to_ascii_lowercase());
        }
    }
    if parts.len() >= 2 {
        std::iter::once(lower).chain(parts).collect()
    } else {
        vec![lower]
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Definition {
    symbol: String,
    parts: Vec<String>,
    chunk: usize,
    implementation: bool,
}

#[derive(Deserialize, Serialize)]
pub struct SymbolIndex {
    definitions: Vec<Definition>,
    definitions_by_symbol: HashMap<String, Vec<usize>>,
}

impl SymbolIndex {
    pub fn from_files(files: &mut [IndexedFile]) -> Self {
        let mut definitions = Vec::new();
        let mut definitions_by_symbol = HashMap::<String, Vec<usize>>::new();
        let mut chunk_offset = 0;
        for file in files {
            for indexed in std::mem::take(&mut file.definitions) {
                let parts = symbol_parts(&indexed.symbol);
                let mut symbol = indexed.symbol;
                symbol.make_ascii_lowercase();
                let position = definitions.len();
                definitions.push(Definition {
                    symbol: symbol.clone(),
                    parts,
                    chunk: chunk_offset + indexed.chunk,
                    implementation: indexed.implementation,
                });
                definitions_by_symbol
                    .entry(symbol)
                    .or_default()
                    .push(position);
            }
            chunk_offset += file.chunks.len();
        }
        Self {
            definitions,
            definitions_by_symbol,
        }
    }

    pub fn exact_symbol(&self, query: &str, chunks: &[Chunk], limit: usize) -> Vec<(usize, f32)> {
        let symbol = query
            .rsplit([':', '.', '>'])
            .find(|part| !part.is_empty())
            .unwrap_or(query)
            .trim()
            .to_ascii_lowercase();
        self.rank_symbol(&symbol, chunks, limit)
    }

    pub fn inferred_symbols(
        &self,
        query: &str,
        chunks: &[Chunk],
        limit: usize,
    ) -> Vec<(usize, f32)> {
        let raw_terms = tokenize(query).into_iter().collect::<HashSet<_>>();
        let mut query_terms = raw_terms
            .iter()
            .map(|term| normalize_term(term))
            .collect::<HashSet<_>>();
        if query_terms.contains("update") {
            query_terms.insert("set".into());
        }
        let mut symbols = HashMap::<&str, f32>::new();
        for definition in &self.definitions {
            let meaningful = definition
                .parts
                .iter()
                .filter(|part| !is_generic_symbol_part(part))
                .collect::<Vec<_>>();
            let matched = meaningful
                .iter()
                .filter(|part| query_terms.contains(&normalize_term(part)))
                .count();
            let exact = definition.parts.len() > 1 && raw_terms.contains(&definition.symbol);
            let qualifies = exact
                || (meaningful.len() == 1 && matched == 1)
                || (meaningful.len() >= 2 && matched == meaningful.len())
                || (meaningful.len() >= 3 && matched >= 2);
            if !qualifies {
                continue;
            }
            let coverage = matched as f32 / meaningful.len().max(1) as f32;
            let unmatched = meaningful.len().saturating_sub(matched) as f32;
            let action_match = meaningful.iter().any(|part| {
                let normalized = normalize_term(part);
                query_terms.contains(&normalized) && is_action_symbol_part(&normalized)
            });
            let score = if exact { 1.0 } else { 0.0 } + coverage * 5.0 + matched as f32 * 2.0
                - unmatched * 3.0
                - meaningful.len() as f32 * 0.1
                + if action_match { 2.0 } else { 0.0 };
            symbols
                .entry(&definition.symbol)
                .and_modify(|current| *current = current.max(score))
                .or_insert(score);
        }
        let mut symbols = symbols.into_iter().collect::<Vec<_>>();
        symbols.sort_by(|left, right| right.1.total_cmp(&left.1).then_with(|| left.0.cmp(right.0)));
        symbols.truncate(limit.min(6));
        let mut output = Vec::new();
        for (symbol, symbol_score) in symbols {
            for (chunk, source_score) in self.rank_symbol(symbol, chunks, 1) {
                let path_matches = tokenize(&chunks[chunk].file_path)
                    .into_iter()
                    .map(|term| normalize_term(&term))
                    .collect::<HashSet<_>>()
                    .intersection(&query_terms)
                    .count();
                let source_weight = source_priority(&chunks[chunk].file_path, symbol).min(1.0);
                if source_weight < 0.5 {
                    continue;
                }
                output.push((
                    chunk,
                    (symbol_score * 10.0 + path_matches as f32 * 2.0) * source_weight
                        + source_score,
                ));
            }
        }
        output.sort_by(|left, right| {
            right
                .1
                .total_cmp(&left.1)
                .then_with(|| left.0.cmp(&right.0))
        });
        output.dedup_by_key(|item| item.0);
        output.truncate(limit);
        output
    }

    fn rank_symbol(&self, symbol: &str, chunks: &[Chunk], limit: usize) -> Vec<(usize, f32)> {
        let mut output = self
            .definitions_by_symbol
            .get(symbol)
            .into_iter()
            .flatten()
            .map(|&position| {
                let definition = &self.definitions[position];
                let chunk = &chunks[definition.chunk];
                let score = (1.0 + if definition.implementation { 0.5 } else { 0.0 })
                    * source_priority(&chunk.file_path, symbol);
                (definition.chunk, score)
            })
            .collect::<Vec<_>>();
        output.sort_by(|left, right| {
            right
                .1
                .total_cmp(&left.1)
                .then_with(|| chunks[left.0].file_path.cmp(&chunks[right.0].file_path))
                .then_with(|| chunks[right.0].start_line.cmp(&chunks[left.0].start_line))
        });
        // Scores belong to definitions, so hits for the same chunk need not be adjacent.
        let mut seen = HashSet::new();
        output.retain(|(chunk, _)| seen.insert(*chunk));
        output.truncate(limit);
        output
    }

    pub(crate) fn validate(&self, chunks: usize) -> bool {
        if self
            .definitions
            .iter()
            .any(|definition| definition.chunk >= chunks)
        {
            return false;
        }
        let mut seen = vec![false; self.definitions.len()];
        for (symbol, positions) in &self.definitions_by_symbol {
            for &position in positions {
                let Some(definition) = self.definitions.get(position) else {
                    return false;
                };
                if definition.symbol != *symbol || std::mem::replace(&mut seen[position], true) {
                    return false;
                }
            }
        }
        seen.into_iter().all(|value| value)
    }
}

pub fn extract_definitions(chunks: &[Chunk]) -> Vec<IndexedDefinition> {
    let mut definitions = Vec::new();
    for (index, chunk) in chunks.iter().enumerate() {
        for captures in DECLARATION
            .captures_iter(&chunk.content)
            .chain(BINDING.captures_iter(&chunk.content))
        {
            let Some(matched) = captures.get(1) else {
                continue;
            };
            definitions.push(IndexedDefinition {
                symbol: matched.as_str().to_owned(),
                chunk: index,
                implementation: chunk.content[matched.end()..]
                    .lines()
                    .take(12)
                    .any(|line| line.contains('{') || line.trim_end().ends_with("=>")),
            });
        }
    }
    definitions
}

fn symbol_parts(symbol: &str) -> Vec<String> {
    let mut values = split_identifier(symbol);
    if values.len() > 1 {
        values.remove(0);
    }
    values
        .into_iter()
        .map(|part| normalize_term(&part))
        .collect()
}

fn normalize_term(term: &str) -> String {
    let lower = term.to_ascii_lowercase();
    match lower.as_str() {
        "application" | "applications" => "app".into(),
        "listener" | "listeners" | "listening" => "listen".into(),
        "rendered" | "rendering" => "render".into(),
        "hydrated" | "hydrating" => "hydrate".into(),
        "compiled" | "compiling" => "compile".into(),
        "parsed" | "parsing" => "parse".into(),
        "called" | "calling" => "call".into(),
        "cancelled" | "cancelling" | "cancellation" => "cancel".into(),
        "dispatched" | "dispatching" => "dispatch".into(),
        "interrupted" | "interrupting" | "interruption" => "interrupt".into(),
        "started" | "starting" => "start".into(),
        _ if lower.len() > 4 && lower.ends_with('s') => lower[..lower.len() - 1].into(),
        _ => lower,
    }
}

fn is_action_symbol_part(part: &str) -> bool {
    matches!(
        part,
        "build"
            | "call"
            | "cancel"
            | "commit"
            | "compile"
            | "create"
            | "define"
            | "dispatch"
            | "find"
            | "handle"
            | "hydrate"
            | "interrupt"
            | "listen"
            | "load"
            | "mount"
            | "parse"
            | "patch"
            | "persist"
            | "read"
            | "reconcile"
            | "record"
            | "register"
            | "render"
            | "save"
            | "schedule"
            | "search"
            | "send"
            | "set"
            | "start"
            | "store"
            | "update"
            | "watch"
            | "write"
    )
}

fn is_generic_symbol_part(part: &str) -> bool {
    matches!(
        part,
        "all" | "api" | "base" | "impl" | "internal" | "of" | "on" | "the" | "to"
    )
}

fn source_priority(path: &str, symbol: &str) -> f32 {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    let mut score = 1.0;
    let parts = normalized.split('/').collect::<Vec<_>>();
    if parts.contains(&"src") {
        score += 0.35;
    }
    if let Some(packages) = parts.iter().position(|part| *part == "packages") {
        if parts
            .get(packages + 1)
            .is_some_and(|package| !package.contains('-'))
        {
            score += 1.0;
        }
    }
    if normalized
        .rsplit('/')
        .next()
        .and_then(|file| file.rsplit_once('.').map(|(stem, _)| stem))
        .is_some_and(|stem| stem == symbol || stem.ends_with(symbol))
    {
        score += 0.4;
    }
    if normalized.split('/').any(|part| {
        matches!(
            part,
            "test" | "tests" | "__tests__" | "fixtures" | "examples" | "benchmarks"
        )
    }) || normalized.contains(".test.")
        || normalized.contains(".spec.")
        || normalized.contains("dts-test")
    {
        score *= 0.08;
    }
    if normalized
        .split('/')
        .any(|part| matches!(part, "playground" | "demo" | "demos"))
    {
        score *= 0.2;
    }
    score
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(path: &str, content: &str) -> Chunk {
        Chunk {
            file_path: path.into(),
            start_line: 1,
            end_line: 1,
            language: Some("typescript".into()),
            content: content.into(),
        }
    }

    fn tokenize_reference(text: &str) -> Vec<String> {
        let bytes = text.as_bytes();
        let mut output = Vec::new();
        let mut index = 0;
        while index < bytes.len() {
            if !bytes[index].is_ascii_alphabetic() && bytes[index] != b'_' {
                index += 1;
                continue;
            }
            let start = index;
            index += 1;
            while index < bytes.len() && (bytes[index].is_ascii_alphanumeric() || bytes[index] == b'_')
            {
                index += 1;
            }
            output.extend(split_identifier_reference(&text[start..index]));
        }
        output
    }

    fn split_identifier_reference(token: &str) -> Vec<String> {
        let lower = token.to_ascii_lowercase();
        let mut parts = Vec::new();
        if token.contains('_') {
            parts.extend(
                lower
                    .split('_')
                    .filter(|part| !part.is_empty())
                    .map(str::to_owned),
            );
        } else {
            let chars = token.char_indices().collect::<Vec<_>>();
            let mut start = 0;
            for index in 1..chars.len() {
                let previous = chars[index - 1].1;
                let current = chars[index].1;
                let next = chars.get(index + 1).map(|item| item.1);
                if (previous.is_ascii_lowercase() && current.is_ascii_uppercase())
                    || (previous.is_ascii_uppercase()
                        && current.is_ascii_uppercase()
                        && next.is_some_and(|value| value.is_ascii_lowercase()))
                {
                    parts.push(token[start..chars[index].0].to_ascii_lowercase());
                    start = chars[index].0;
                }
            }
            if start > 0 {
                parts.push(token[start..].to_ascii_lowercase());
            }
        }
        if parts.len() >= 2 {
            std::iter::once(lower).chain(parts).collect()
        } else {
            vec![lower]
        }
    }

    #[test]
    fn tokenizer_byte_boundaries_match_exact_char_reference() {
        let alphabet = ['a', 'b', 'A', 'B', '9', '_', 'é', '\u{301}', '中', '😀',
            'İ', 'K', '𐐀', '$', '-', ' ', '\n'];
        fn check(
            prefix: &mut String,
            depth: usize,
            alphabet: &[char],
            checked: &mut usize,
        ) {
            assert_eq!(
                split_identifier(prefix),
                split_identifier_reference(prefix),
                "split mismatch for {prefix:?}"
            );
            assert_eq!(
                tokenize(prefix),
                tokenize_reference(prefix),
                "tokenization mismatch for {prefix:?}"
            );
            *checked += 1;
            if depth == 0 {
                return;
            }
            for &next in alphabet {
                prefix.push(next);
                check(prefix, depth - 1, alphabet, checked);
                prefix.pop();
            }
        }
        let mut checked = 0;
        check(&mut String::new(), 4, &alphabet, &mut checked);
        assert_eq!(checked, 88_741);

        // Preserve the old ASCII/subword contract, not a new Unicode tokenizer.
        for token in [
            "", "__", "_ leading", "HTTPResponse", "ParseURL", "read2D",
            "run$task", "caféHTTPResponse", "XMLHttpRequest", "ABc", "aABb",
            "aéBc", "éABCd", "A中Bc", "ActualHTTP_Parser", "parse_request",
            "parseConfig", "line2", "_A", "__parseConfig__", "élèveHTTP",
            "中文", "😀😀", "\u{301}", "0123456789", "a1B2c", "_",
            "plain", "HTTP", "URLParser2D", "foo_foo",
        ] {
            assert_eq!(split_identifier(token), split_identifier_reference(token), "{token:?}");
            let query = format!("{token} readHTTPResponse {token}");
            assert_eq!(tokenize(&query), tokenize_reference(&query), "{query:?}");
        }

        assert_eq!(
            tokenize("HTTPResponse parse_request parseConfig"),
            vec!["httpresponse", "http", "response", "parse_request", "parse", "request",
                "parseconfig", "parse", "config"]
        );
        assert_eq!(tokenize("2D 3D café 2026 Ａ X"), vec!["d", "d", "caf", "x"]);
        assert_eq!(tokenize("_draw ___ foo_foo"), vec!["_draw", "___", "foo_foo", "foo", "foo"]);
        assert_eq!(split_identifier(""), vec![""]);
        println!("tokenizer exhaustive vectors: {checked} string cases x split and tokenize, plus 31 named controls");
    }

    #[test]
    #[ignore = "paired local optimized tokenizer-stage timing; run explicitly"]
    fn tokenizer_byte_scan_paired_benchmark() {
        use std::{hint::black_box, time::Instant};
        let plain_line = "let card = read item value from list; return card;";
        let camel_line = "let HTTPResponse = readCardList(ParseURL(items)); saveCardRecord(cardValue);";
        let snake_line = "let card_record = read_card_list(parse_url(items)); save_card_record(card_value);";
        let mixed_line = "let café = readHTTPResponse(items); // 中文 😀 A1 B2_อ่าน";
        let natural = "how to draw cards from the list";
        let scenarios = [
            ("empty-control", String::new()),
            ("one-short-query", "cards".to_string()),
            ("normal-query", natural.to_string()),
            ("identifier-query", "HTTPResponse parse_request readCardList URLParser2D".to_string()),
            ("plain-chunk", [plain_line; 14].join("\n")),
            ("camel-chunk", [camel_line; 10].join("\n")),
            ("snake-chunk-control", [snake_line; 9].join("\n")),
            ("mixed-unicode-chunk", [mixed_line; 12].join("\n")),
            ("larger-mixed-text", [plain_line, camel_line, snake_line, mixed_line].repeat(32).join("\n")),
        ];
        fn timed(input: &str, iterations: usize, reference: bool) -> u128 {
            let start = Instant::now();
            if reference {
                for _ in 0..iterations {
                    black_box(tokenize_reference(black_box(input)));
                }
            } else {
                for _ in 0..iterations {
                    black_box(tokenize(black_box(input)));
                }
            }
            start.elapsed().as_nanos()
        }
        for (name, input) in scenarios {
            assert_eq!(tokenize(&input), tokenize_reference(&input), "{name}");
            let iterations = (2_000_000 / input.len().max(1)).clamp(128, 100_000);
            // This is the number of nonempty, non-underscore identifier inputs
            // to the removed temporary vector, not measured allocator calls.
            let (temporary_vectors, char_slots) = input
                .split(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '_'))
                .map(|token| token.trim_start_matches(|ch: char| ch.is_ascii_digit()))
                .filter(|token| !token.is_empty() && !token.contains('_'))
                .fold((0_usize, 0_usize), |(count, slots), token| (count + 1, slots + token.chars().count()));
            black_box(timed(&input, 32, true));
            black_box(timed(&input, 32, false));
            let mut base = Vec::new();
            let mut candidate = Vec::new();
            let mut ratios = Vec::new();
            for round in 0..9 {
                let (a, b) = if round % 2 == 0 {
                    (timed(&input, iterations, true), timed(&input, iterations, false))
                } else {
                    let b = timed(&input, iterations, false);
                    let a = timed(&input, iterations, true);
                    (a, b)
                };
                base.push(a);
                candidate.push(b);
                ratios.push(b as f64 / a.max(1) as f64);
            }
            let paired = ratios.clone();
            ratios.sort_by(f64::total_cmp);
            println!(
                "{name} bytes={} iters={iterations} temporary_vectors={temporary_vectors}->0 char_slots={char_slots}->0 old_ns={base:?} new_ns={candidate:?} paired={paired:?} median_ratio={:.6}",
                input.len(), ratios[4],
            );
        }
    }


    #[test]
    fn tokenizer_preserves_real_lexical_documents_and_bm25_score_bits() {
        use crate::index::{lexical_document, Bm25Index, IndexedLexicalDocument, IndexedTermFrequency};
        use crate::{source::FileStamp, ContentType};
        use std::collections::BTreeMap;
        fn old_document(content: &str) -> IndexedLexicalDocument {
            let tokens = tokenize_reference(content);
            let length = u32::try_from(tokens.len()).unwrap_or(u32::MAX);
            let mut counts = BTreeMap::<String, u32>::new();
            for token in tokens {
                *counts.entry(token).or_default() += 1;
            }
            IndexedLexicalDocument {
                length,
                terms: counts.into_iter().map(|(term, frequency)| IndexedTermFrequency { term, frequency }).collect(),
            }
        }
        fn file(texts: &[String], documents: Vec<IndexedLexicalDocument>) -> IndexedFile {
            IndexedFile {
                path: "src/cards.rs".into(),
                stamp: FileStamp { modified_ns: 1, size: texts.iter().map(|s| s.len() as u64).sum() },
                content_type: ContentType::Code,
                chunks: texts.iter().enumerate().map(|(i, content)| Chunk {
                    file_path: "src/cards.rs".into(), start_line: i + 1, end_line: i + 1,
                    language: Some("rust".into()), content: content.clone(),
                }).collect(),
                definitions: Vec::new(),
                lexical_documents: documents,
                vectors: Vec::new(),
            }
        }
        let templates = [
            "fn parseConfig() { parse_config(); }",
            "fn drawCardList() { readHTTPResponse(); }",
            "HTTP XML JSON HTTPResponse URLParser2D",
            "foo_foo _draw ___ parse_request parse_request",
            "caféHTTPResponse café 中文 😀",
            "a1B2c 2D 3D 2026 draw$card",
            "ABc aABb A中Bc éABCd",
            "plain plain cards values records",
            "中文 😀 1234",
            "",
            "fn draw_card_list() { drawCardList(); }",
            "parseConfig parse_config parseConfig",
        ];
        let queries = [
            "", "中文", "1234", "notInCorpus", "parse config", "parse_config",
            "HTTPResponse", "http response", "HTTP HTTPResponse",
            "foo_foo", "_draw ___", "caféHTTPResponse", "2D 3D",
            "a1B2c", "ABc aABb", "plain plain cards missingTerm",
            "draw card list", "drawCardList readHTTPResponse", "tagA tagB",
        ];
        let mut compared = 0_usize;
        let mut signature = 0xcbf29ce484222325_u64;
        for count in [12, 128, 1024] {
            let texts = (0..count).map(|i| {
                let base = templates[i % templates.len()];
                if i < templates.len() {
                    base.to_owned()
                } else {
                    format!("{base} {}", if i % 2 == 0 { "tagA" } else { "tagB" })
                }
            }).collect::<Vec<_>>();
            let new_documents = texts.iter().map(|text| lexical_document(text)).collect::<Vec<_>>();
            let old_documents = texts.iter().map(|text| old_document(text)).collect::<Vec<_>>();
            for (new, old) in new_documents.iter().zip(&old_documents) {
                assert_eq!(new.length, old.length);
                let view = |doc: &IndexedLexicalDocument| doc.terms.iter()
                    .map(|term| (term.term.clone(), term.frequency)).collect::<Vec<_>>();
                assert_eq!(view(new), view(old));
            }
            let current = Bm25Index::from_files(&mut [file(&texts, new_documents)]);
            let reference = Bm25Index::from_files(&mut [file(&texts, old_documents)]);
            assert!(current.validate(count));
            assert!(reference.validate(count));
            for query in queries {
                // The unchanged BM25 implementation invokes production tokenize
                // for both indexes. Prove that its complete query vector equals
                // the exact pre-change tokenizer, not merely its token set.
                assert_eq!(tokenize(query), tokenize_reference(query));
                for limit in [0, 1, 5, 10, 100, 500, count + 5] {
                    let actual = current.search(query, limit);
                    let expected = reference.search(query, limit);
                    let view = |hits: &[crate::index::Bm25Match]| hits.iter()
                        .map(|hit| (hit.document, hit.score.to_bits(), hit.coverage.to_bits()))
                        .collect::<Vec<_>>();
                    assert_eq!(view(&actual), view(&expected), "count={count} query={query:?} limit={limit}");
                    // Deterministic cross-binary fingerprint of complete actual outputs,
                    // including result lengths and setting-invariant bit fields.
                    let values = std::iter::once(actual.len() as u64)
                        .chain(view(&actual).into_iter().flat_map(|(i, s, c)| [i as u64, u64::from(s), u64::from(c)]));
                    for value in values {
                        for byte in value.to_le_bytes() {
                            signature ^= u64::from(byte);
                            signature = signature.wrapping_mul(0x100000001b3);
                        }
                    }
                    compared += 1;
                }
            }
        }
        assert_eq!(compared, 399);
        println!("real BM25 complete bit-vector comparisons={compared} signature={signature:016x}");
    }

    #[test]
    fn tokenizer_preserves_and_splits_common_identifiers() {
        assert_eq!(
            tokenize("HTTPResponse parse_request"),
            vec![
                "httpresponse",
                "http",
                "response",
                "parse_request",
                "parse",
                "request"
            ]
        );
    }

    #[test]
    fn exact_symbol_prefers_implementations_and_non_test_sources() {
        let chunks = [
            chunk("tests/useState.test.ts", "function useState() {}"),
            chunk("src/hooks.ts", "export function useState<T>(value: T)\n"),
            chunk(
                "src/hooks.ts",
                "export function useState(value: unknown) { return value }",
            ),
        ];
        let index = SymbolIndex::from_files(&mut [IndexedFile {
            path: "fixture.ts".into(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: 1,
            },
            content_type: crate::ContentType::Code,
            definitions: extract_definitions(&chunks),
            lexical_documents: chunks
                .iter()
                .map(|chunk| super::super::lexical_document(&chunk.content))
                .collect(),
            chunks: chunks.to_vec(),
            vectors: vec![0; chunks.len()],
        }]);
        assert_eq!(index.exact_symbol("useState", &chunks, 3)[0].0, 2);
    }

    #[test]
    fn natural_queries_identify_composite_definitions() {
        let chunks = [
            chunk(
                "src/renderer.ts",
                "const patchKeyedChildren = () => { longestIncreasingSubsequence() }",
            ),
            chunk("src/other.ts", "function unrelated() {}"),
        ];
        let index = SymbolIndex::from_files(&mut [IndexedFile {
            path: "fixture.ts".into(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: 1,
            },
            content_type: crate::ContentType::Code,
            definitions: extract_definitions(&chunks),
            lexical_documents: chunks
                .iter()
                .map(|chunk| super::super::lexical_document(&chunk.content))
                .collect(),
            chunks: chunks.to_vec(),
            vectors: vec![0; chunks.len()],
        }]);
        assert_eq!(
            index.inferred_symbols(
                "diff keyed children using the longest increasing subsequence",
                &chunks,
                5,
            )[0]
            .0,
            0
        );
    }

    #[test]
    fn natural_queries_prefer_symbols_that_match_behavior_words() {
        let chunks = [
            chunk("src/runtime.rs", "fn mcp_tool() {}"),
            chunk("src/runtime.rs", "fn built_in() {}"),
            chunk("src/dispatch.rs", "fn call_tool() {}"),
            chunk("tests/dispatch.rs", "fn dispatch_call_tool() {}"),
        ];
        let index = SymbolIndex::from_files(&mut [IndexedFile {
            path: "fixture.ts".into(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: 1,
            },
            content_type: crate::ContentType::Code,
            definitions: extract_definitions(&chunks),
            lexical_documents: chunks
                .iter()
                .map(|chunk| super::super::lexical_document(&chunk.content))
                .collect(),
            chunks: chunks.to_vec(),
            vectors: vec![0; chunks.len()],
        }]);

        assert_eq!(
            index.inferred_symbols(
                "dispatch built-in MCP tool calls to the registered server implementation",
                &chunks,
                5,
            )[0]
            .0,
            2
        );
    }
}
