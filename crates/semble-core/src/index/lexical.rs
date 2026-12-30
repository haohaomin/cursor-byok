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

pub(crate) fn uses_typescript_comment_parser(chunk: &Chunk) -> bool {
    chunk.language.as_deref() == Some("typescript")
        && std::path::Path::new(&chunk.file_path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                ["ts", "mts", "cts"]
                    .iter()
                    .any(|known| extension.eq_ignore_ascii_case(known))
            })
}

pub(crate) fn typescript_block_comment_spans(
    parser: &mut tree_sitter::Parser,
    content: &str,
) -> Vec<(usize, usize)> {
    let Some(tree) = parser.parse(content, None) else {
        return Vec::new();
    };
    // Chunk content may be a syntax fragment, not the complete original file.
    // On an unreliable reparse, retain the previous extraction rather than
    // suppressing a genuine definition based on error-recovery text.
    if tree.root_node().has_error() {
        return Vec::new();
    }
    let mut spans = Vec::new();
    let mut pending = vec![tree.root_node()];
    while let Some(node) = pending.pop() {
        if node.kind() == "comment" {
            if let Ok(text) = node.utf8_text(content.as_bytes()) {
                if text.starts_with("/*") && text.ends_with("*/") {
                    spans.push((node.start_byte(), node.end_byte()));
                }
            }
            continue;
        }
        let mut cursor = node.walk();
        pending.extend(node.named_children(&mut cursor));
    }
    spans
}

pub fn extract_definitions(chunks: &[Chunk]) -> Vec<IndexedDefinition> {
    let mut definitions = Vec::new();
    let mut typescript_parser = None;
    for (index, chunk) in chunks.iter().enumerate() {
        let first_block_opener = uses_typescript_comment_parser(chunk)
            .then(|| chunk.content.find("/*"))
            .flatten();
        let mut comment_spans = None;
        for captures in DECLARATION
            .captures_iter(&chunk.content)
            .chain(BINDING.captures_iter(&chunk.content))
        {
            let Some(matched) = captures.get(1) else {
                continue;
            };
            // A literal opener is only a conservative hint. The real parser
            // distinguishes comment text from a string containing "/*".
            if first_block_opener.is_some_and(|offset| offset + 2 <= matched.start()) {
                let spans = comment_spans.get_or_insert_with(|| {
                    if typescript_parser.is_none() {
                        typescript_parser = crate::language::parser_for("typescript");
                    }
                    typescript_parser.as_mut().map(|parser| {
                        typescript_block_comment_spans(parser, &chunk.content)
                    }).unwrap_or_default()
                });
                if spans.iter().any(|&(start, end)| {
                    start <= matched.start() && matched.end() <= end
                }) {
                    continue;
                }
            }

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

    #[test]
    fn exact_typescript_symbol_does_not_treat_block_comment_as_definition() {
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use crate::source::SnapshotFile;
        use std::sync::{Arc, atomic::{AtomicBool, AtomicUsize, Ordering}};

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str { "ordinary-ts-comment-symbol-fixture" }
            fn dimensions(&self) -> usize { 2 }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0,0.0]).collect())
            }
        }
        let sources = [
            (
                "src/a.ts",
                concat!(
                    "/*\n",
                    "function renderCard(): number { return 1; }\n",
                    "*/\n",
                    "export function otherCard(): number { return 0; }\n",
                ),
            ),
            (
                "src/z.ts",
                "export function renderCard(): number { return 2; }\n",
            ),
        ];
        assert_eq!(source_priority(sources[0].0,"rendercard").to_bits(),
            source_priority(sources[1].0,"rendercard").to_bits());
        let mut fake_definition = false;
        for (position,(path,source)) in sources.iter().copied().enumerate() {
            let mut parser=crate::language::parser_for("typescript").expect("TS parser");
            let tree=parser.parse(source,None).expect("actual TS source");
            assert!(!tree.root_node().has_error(),"valid virtual source: {path}");
            if position==0 {
                let root=tree.root_node();
                let mut cursor=root.walk();
                let comment=root.named_children(&mut cursor)
                    .find(|node| node.kind()=="comment").expect("actual block comment syntax");
                assert!(comment.utf8_text(source.as_bytes()).unwrap().contains("function renderCard"));
            }
            let chunks=crate::chunk::chunk_source(source,path,Some("typescript"),750);
            assert_eq!(chunks.len(),1,"actual default chunk: {path}");
            let defs=extract_definitions(&chunks);
            if position==0 {
                assert!(chunks[0].content.contains("/*\nfunction renderCard"));
                assert!(defs.iter().any(|d|d.symbol=="otherCard" && d.implementation),
                    "genuine neighboring code remains a definition");
                fake_definition=defs.iter().any(|d|d.symbol=="renderCard");
            } else {
                assert!(defs.iter().any(|d|d.symbol=="renderCard" && d.implementation),
                    "genuine real declaration");
            }
        }
        let files=sources.map(|(path,source)|SnapshotFile {
            relative_path:path.to_owned(), bytes:source.as_bytes().to_vec(),
        });
        let calls=Arc::new(AtomicUsize::new(0));
        let engine=SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-ts-comment-cache"),
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let request=|k| {
            let mut request=SearchRequest::new("renderCard","unused-virtual-repo");
            request.top_k=k; request.max_snippet_lines=None; request
        };
        let before_prepare=calls.load(Ordering::SeqCst);
        let prepared=engine.prepare_snapshot(&files,None).unwrap();
        let prepare_calls=calls.load(Ordering::SeqCst)-before_prepare;
        assert_eq!(prepare_calls,2,"actual source encoding calls only");
        let persisted_fake=prepared.files.iter().find(|file|file.path=="src/a.ts").unwrap()
            .definitions.iter().any(|d|d.symbol=="renderCard");
        let bytes=serde_json::to_string(&prepared).unwrap();
        let mut observed=Vec::new();
        for k in [1,2] {
            let before_fresh=calls.load(Ordering::SeqCst);
            let fresh=engine.search_snapshot(request(k),&files,&AtomicBool::new(false)).unwrap();
            let fresh_delta=calls.load(Ordering::SeqCst)-before_fresh;
            let before_roundtrip=calls.load(Ordering::SeqCst);
            let roundtrip=engine.search_prepared_snapshot(
                request(k),serde_json::from_str(&bytes).unwrap(),&files,
            ).unwrap();
            let prepared_delta=calls.load(Ordering::SeqCst)-before_roundtrip;
            assert_eq!(fresh_delta,prepare_calls,"exact lookup no extra toy query encode");
            assert_eq!(prepared_delta,0,"prepared exact lookup");
            let fresh_paths=fresh.results.iter().map(|hit|hit.file_path.clone()).collect::<Vec<_>>();
            let persisted_paths=roundtrip.results.iter().map(|hit|hit.file_path.clone()).collect::<Vec<_>>();
            let only_real = |hits: &[crate::SearchResult]| hits.len()==1
                && hits[0].file_path=="src/z.ts"
                && hits[0].content.as_deref().is_some_and(|s| s.contains("return 2"));
            observed.push((k,fresh_paths,persisted_paths,only_real(&fresh.results),only_real(&roundtrip.results)));
        }
        eprintln!("ordinary TS comment exact identity: fake={fake_definition} persisted_fake={persisted_fake} results={observed:?}");
        assert!(
            !fake_definition && !persisted_fake
                && observed.iter().all(|(_,_,_,fresh,prepared)| *fresh && *prepared),
            "a comment example must not replace or masquerade as the true exact declaration",
        );
    }

    #[test]
    fn typescript_comment_symbol_filter_preserves_real_names_and_string_markers() {
        let cases = [
            (
                "actual block comment declaration and binding examples",
                concat!(
                    "/*\nfunction imaginaryFn() {}\nconst imaginaryBinding = () => {};\n*/\n",
                    "export function realFn() {}\n",
                    "export const realBinding = () => {};\n",
                ),
                "realFn",
                "realBinding",
            ),
            (
                "comment-looking marker inside a normal string",
                concat!(
                    "export const marker = \"/*\";\n",
                    "export function realFn() {}\n",
                    "export const realBinding = () => {};\n",
                ),
                "realFn",
                "realBinding",
            ),
            (
                "normal code following a closed comment",
                concat!(
                    "/* ordinary documented example */\n",
                    "export function realFn() {}\n",
                    "export const realBinding = () => {};\n",
                ),
                "realFn",
                "realBinding",
            ),
        ];
        let mut observed=Vec::new();
        for (name,source,real_fn,real_binding) in cases {
            let mut parser=crate::language::parser_for("typescript").expect("TS parser");
            let tree=parser.parse(source,None).expect("actual TS fixture");
            assert!(!tree.root_node().has_error(),"valid fixture syntax: {name}");
            let chunks=crate::chunk::chunk_source(source,"src/control.ts",Some("typescript"),750);
            let defs=extract_definitions(&chunks);
            assert!(defs.iter().any(|d|d.symbol==real_fn && d.implementation),"real function: {name}");
            assert!(defs.iter().any(|d|d.symbol==real_binding && d.implementation),"real binding: {name}");
            observed.push((name,defs.iter().any(|d|d.symbol=="imaginaryFn"),
                defs.iter().any(|d|d.symbol=="imaginaryBinding")));
        }
        eprintln!("ordinary TS actual comment controls: {observed:?}");
        assert!(observed.iter().all(|(_,fn_fake,binding_fake)| !fn_fake && !binding_fake));
    }


    #[test]
    fn typescript_closed_comment_spans_handle_long_leaf_and_overlap() {
        let long = format!(
            "/*\n{}function imaginaryLong() {{}}\n*/\nexport function realFn() {{}}\n",
            "ordinary documentation note\n".repeat(60),
        );
        let overlap = String::from(
            "/*/\nfunction imaginaryOverlap() {}\n*/\nexport function realFn() {}\n",
        );
        for (name, source, fake) in [
            ("long comment",long,"imaginaryLong"),
            ("overlapping raw opener", overlap,"imaginaryOverlap"),
        ] {
            let mut parser=crate::language::parser_for("typescript").expect("TS parser");
            let tree=parser.parse(source.as_str(),None).expect("actual TS fixture");
            assert!(!tree.root_node().has_error(),"valid source: {name}");
            let chunks=crate::chunk::chunk_source(&source,"src/control.ts",Some("typescript"),750);
            let witness=chunks.iter().find(|chunk| chunk.content.contains(fake))
                .expect("actual comment example chunk");
            assert!(witness.content.contains("/*") && witness.content.contains("*/"),
                "actual chunk retains comment delimiters: {name}");
            let tree=parser.parse(witness.content.as_str(),None).expect("actual chunk parse");
            assert!(!tree.root_node().has_error(),"qualified reliable chunk: {name}");
            let defs=extract_definitions(&chunks);
            assert!(defs.iter().any(|d|d.symbol=="realFn" && d.implementation),
                "real code after comment preserved: {name}");
            assert!(!defs.iter().any(|d|d.symbol==fake),
                "real complete comment cannot be a definition: {name}");
        }
    }


    #[test]
    fn typescript_comment_filter_preserves_real_code_near_split_template_markers() {
        let mut actual_controls=0usize;
        let mut raw_marker_contexts=0usize;
        let mut split_marker_contexts=0usize;
        for padding in [80, 620, 700, 740, 750, 760, 900, 1200, 1800] {
            let mut source=String::from("export const generated = `\n");
            // Ordinary code-generation template with interpolation and text
            // that contains comment-looking markers, not actual comments.
            source.push_str(&"x".repeat(padding));
            source.push_str("\n${1}\n/*\n`;\n");
            source.push_str("export function realFn(): number { return 2; }\n");
            source.push_str("export const trailer = `\n*/\n`;\n");

            let mut parser=crate::language::parser_for("typescript").expect("TS parser");
            let whole=parser.parse(source.as_str(),None).expect("actual complete source");
            let root=whole.root_node();
            assert!(!root.has_error(),"ordinary legal template source, padding={padding}");
            let at=source.find("realFn").unwrap();
            let mut node=root.descendant_for_byte_range(at,at+"realFn".len());
            let mut real_definition=false;
            while let Some(current)=node {
                if current.kind()=="function_declaration" {
                    real_definition=current.child_by_field_name("name")
                        .and_then(|name|name.utf8_text(source.as_bytes()).ok())
                        == Some("realFn");
                    break;
                }
                node=current.parent();
            }
            assert!(real_definition,"full-file actual function oracle");

            let chunks=crate::chunk::chunk_source(&source,"src/template.ts",Some("typescript"),750);
            let Some((slot,chunk))=chunks.iter().enumerate().find(|(_,chunk)| {
                chunk.content.contains("function realFn()")
            }) else {
                eprintln!("template context padding={padding}: no complete real signature chunk");
                continue;
            };
            let Some(legacy)=DECLARATION.captures_iter(&chunk.content)
                .filter_map(|cap|cap.get(1))
                .find(|name|name.as_str()=="realFn") else {
                eprintln!("template context padding={padding}: old regex unavailable");
                continue;
            };
            actual_controls+=1;
            let prefix_has_marker=chunk.content[..legacy.start()].contains("/*");
            if prefix_has_marker { raw_marker_contexts+=1; }
            let relative=parser.parse(chunk.content.as_str(),None).expect("actual chunk tree");
            let relative_has_error=relative.root_node().has_error();
            if chunks.len()>1 && prefix_has_marker { split_marker_contexts+=1; }
            let definitions=extract_definitions(&chunks);
            let retained=definitions.iter().any(|d|d.symbol=="realFn" && d.chunk==slot);
            eprintln!(
                "actual template context padding={padding} chunks={} slot={slot} raw_marker_before={prefix_has_marker} fragment_error={relative_has_error} retained={retained}",
                chunks.len(),
            );
            assert!(retained,"real full-source declaration must not be suppressed after fragment reparse: padding={padding}");
        }
        eprintln!(
            "actual template controls={actual_controls} prefix_marker={raw_marker_contexts} split_marker={split_marker_contexts}",
        );
        assert!(actual_controls>0,"at least one actual legacy real-definition control");
        // If split_marker_contexts==0, this suite is only ordinary template
        // context control, NOT a qualified hard fragmented-marker witness.
    }

}
