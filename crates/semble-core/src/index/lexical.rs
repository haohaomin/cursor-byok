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

fn extract_go_receiver_definitions(
    parser: &mut tree_sitter::Parser,
    chunk: &Chunk,
    index: usize,
    definitions: &mut Vec<IndexedDefinition>,
) {
    let Some(tree) = parser.parse(chunk.content.as_str(), None) else {
        return;
    };
    let root = tree.root_node();
    let mut cursor = root.walk();
    // Go methods can only be declared at file scope. A function literal or
    // a comment is not a method_declaration with receiver/name fields.
    for method in root.named_children(&mut cursor) {
        if method.kind() != "method_declaration" {
            continue;
        }
        if !method.child_by_field_name("receiver").is_some_and(|node| !node.is_missing())
            || !method.child_by_field_name("parameters").is_some_and(|node| !node.is_missing())
        {
            continue;
        }
        let Some(name) = method.child_by_field_name("name").filter(|node| !node.is_missing()) else {
            continue;
        };
        let Ok(symbol) = name.utf8_text(chunk.content.as_bytes()) else {
            continue;
        };
        // Preserve the existing ASCII symbol contract. Never truncate a
        // longer Unicode method to an unrelated ASCII prefix.
        let mut bytes = symbol.bytes();
        if !bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
            || !bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            continue;
        }
        let implementation = method.child_by_field_name("body").is_some_and(|body| {
            body.kind() == "block" && !body.is_missing() && body.start_byte() < body.end_byte()
        });
        definitions.push(IndexedDefinition {
            symbol: symbol.to_owned(),
            chunk: index,
            implementation,
        });
    }
}

fn may_have_go_receiver(content: &str) -> bool {
    content.match_indices("func").any(|(offset, keyword)| {
        let tail = &content.as_bytes()[offset + keyword.len()..];
        match tail.iter().copied().find(|byte| !byte.is_ascii_whitespace()) {
            // A plain ASCII function name cannot start a receiver. For a
            // parenthesis, comment prefix or any other uncertain character,
            // let the Go grammar decide (including non-ASCII separators).
            Some(byte) if byte.is_ascii_alphabetic() || byte == b'_' => false,
            Some(_) => true,
            None => false,
        }
    })
}

pub fn extract_definitions(chunks: &[Chunk]) -> Vec<IndexedDefinition> {
    let mut definitions = Vec::new();
    let mut go_parser = chunks
        .iter()
        .any(|chunk| chunk.language.as_deref() == Some("go") && may_have_go_receiver(&chunk.content))
        .then(|| crate::language::parser_for("go"))
        .flatten();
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
        if chunk.language.as_deref() == Some("go") && may_have_go_receiver(&chunk.content) {
            if let Some(parser) = go_parser.as_mut() {
                extract_go_receiver_definitions(parser, chunk, index, &mut definitions);
            }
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
    fn go_receiver_methods_have_exact_definition_names() {
        let source = concat!(
            "package fixture\n",
            "type Widget struct{}\n",
            "func (w Widget) DrawCard() {}\n",
            "func (w *Widget) ResetCard() {}\n",
            "func (Widget) CardTitle() string { return \"title\" }\n",
            "func PlainWidget() {}\n",
            "var formatCard =\n",
            "    func(w Widget) string { return \"value\" }\n",
        );
        let mut parser = crate::language::parser_for("go").expect("Go parser");
        let tree = parser.parse(source, None).expect("actual Go syntax tree");
        assert!(!tree.root_node().has_error(), "ordinary receiver fixture valid");
        let chunks = crate::chunk::chunk_source(source, "src/widget.go", Some("go"), 750);
        assert_eq!(chunks.len(), 1, "actual default chunk contains virtual methods");
        let definitions = extract_definitions(&chunks);
        let has = |name: &str| definitions.iter().any(|d| d.symbol == name && d.implementation);
        assert!(has("PlainWidget"), "old package-level function control (#268)");
        assert!(!definitions.iter().any(|d| d.symbol == "string"),
            "anonymous function literal's return type is not a definition name");
        let observed = ["DrawCard", "ResetCard", "CardTitle"].map(has);
        eprintln!("Go receiver definition flags: {observed:?}");
        assert_eq!(observed, [true, true, true],
            "normal named value/pointer and unnamed receivers are function definitions");
    }

    #[test]
    fn go_receiver_exact_search_prefers_definition_in_snapshot_and_roundtrip() {
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use crate::source::SnapshotFile;
        use std::sync::{Arc, atomic::{AtomicBool, AtomicUsize, Ordering}};

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str { "ordinary-go-receiver-fixture" }
            fn dimensions(&self) -> usize { 2 }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
            }
        }
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-go-cache"), // request-memory APIs never access this path
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let sources = [
            (
                "src/a_calls.go",
                concat!(
                    "package fixture\n\n",
                    "func useWidget(w Widget) {\n",
                    "    w.LookupWidget()\n",
                    "    w.LookupWidget()\n",
                    "    w.LookupWidget()\n",
                    "}\n",
                ),
            ),
            (
                "src/z_definition.go",
                concat!(
                    "package fixture\n\n",
                    "type Widget struct{}\n\n",
                    "func (w Widget) LookupWidget() {}\n",
                    "func PlainWidget() {}\n",
                ),
            ),
        ];
        for (path, source) in sources {
            let mut parser = crate::language::parser_for("go").expect("Go parser");
            let tree = parser.parse(source, None).expect("actual Go fixture");
            assert!(!tree.root_node().has_error(), "syntax {path}");
            let chunks = crate::chunk::chunk_source(source, path, Some("go"), 750);
            assert_eq!(chunks.len(), 1, "default chunk witness {path}");
        }
        let files = sources.map(|(path, source)| SnapshotFile {
            relative_path: path.to_owned(),
            bytes: source.as_bytes().to_vec(),
        });
        let request = |query: &str| {
            let mut request = SearchRequest::new(query, "unused-virtual-repo");
            request.top_k = 1;
            request
        };
        let fresh = engine.search_snapshot(
            request("LookupWidget"), &files, &AtomicBool::new(false),
        ).unwrap();
        assert_eq!(fresh.results.len(), 1);
        let prepared = engine.prepare_snapshot(&files, None).unwrap();
        let receiver_indexed = prepared.files.iter()
            .find(|file| file.path == "src/z_definition.go").unwrap().definitions.iter()
            .any(|d| d.symbol == "LookupWidget" && d.implementation);
        // Only in-memory bytes. This newly built snapshot is round-tripped to
        // mimic persisted lexical metadata without writing any cache/file.
        let encoded = serde_json::to_string(&prepared).unwrap();
        let search_prepared = |query: &str| {
            engine.search_prepared_snapshot(
                request(query), serde_json::from_str(&encoded).unwrap(), &files,
            ).unwrap()
        };
        let before_plain = calls.load(Ordering::SeqCst);
        let plain = search_prepared("PlainWidget");
        assert_eq!(plain.results.len(), 1);
        assert_eq!(plain.results[0].file_path, "src/z_definition.go");
        assert_eq!(calls.load(Ordering::SeqCst), before_plain,
            "old exact package-level definition requires no query encoding");
        let before_receiver = calls.load(Ordering::SeqCst);
        let roundtrip = search_prepared("LookupWidget");
        let receiver_query_calls = calls.load(Ordering::SeqCst) - before_receiver;
        assert_eq!(roundtrip.results.len(), 1);
        eprintln!(
            "Go receiver search: indexed={receiver_indexed}, fresh={:?}, roundtrip={:?}, fake_query_encodes={receiver_query_calls}",
            fresh.results[0].file_path, roundtrip.results[0].file_path,
        );
        assert!(
            receiver_indexed
                && fresh.results[0].file_path == "src/z_definition.go"
                && roundtrip.results[0].file_path == "src/z_definition.go"
                && receiver_query_calls == 0,
            "ordinary method exact lookup must use definition rather than call-heavy fallback",
        );
        assert!(fresh.results[0].content.as_deref().is_some_and(|text| text.contains("func (w Widget) LookupWidget")));
        assert!(roundtrip.results[0].content.as_deref().is_some_and(|text| text.contains("func (w Widget) LookupWidget")));
    }


    #[test]
    fn go_generic_receiver_ast_does_not_index_literals_comments_or_prefixes() {
        let source = concat!(
            "package fixture\n",
            "type Box[T any] struct { value T }\n",
            "func (b *Box[T]) Value() T { return b.value }\n",
            "func (b Box[T]) Café() T { return b.value }\n",
            "func (b Box[T]) Caf() T { return b.value }\n",
            "func PlainWidget() {}\n",
            "var format = func(b Box[int]) string { return \"value\" }\n",
            "/* func (b Box[int]) Imaginary() {} */\n",
        );
        let mut parser = crate::language::parser_for("go").expect("Go parser");
        let tree = parser.parse(source, None).expect("Go generic fixture tree");
        assert!(!tree.root_node().has_error(), "valid Go generic receiver fixture");
        let chunks = crate::chunk::chunk_source(source, "src/generic.go", Some("go"), 750);
        assert_eq!(chunks.len(), 1, "actual default chunk fixture");
        let definitions = extract_definitions(&chunks);
        for name in ["Value", "Caf", "PlainWidget"] {
            let matching = definitions.iter().filter(|d| d.symbol == name).collect::<Vec<_>>();
            assert_eq!(matching.len(), 1, "one exact ASCII definition: {name}");
            assert!(matching[0].implementation, "actual complete body: {name}");
        }
        assert!(!definitions.iter().any(|d| matches!(d.symbol.as_str(), "Imaginary" | "string")),
            "a comment or literal return type is not a method name");
        // Unicode method Caf+é and genuine ASCII Caf coexist: only exactly
        // genuine ASCII identifier can occupy that definition. The full
        // Unicode support itself is not a goal of this PR.
        assert_eq!(definitions.iter().filter(|d| d.symbol == "Caf").count(), 1);
    }

    #[test]
    fn go_receiver_definition_stays_with_actual_split_signature_chunk() {
        let mut source = String::from(concat!(
            "package fixture\n\n",
            "type Box[T any] struct { value T }\n\n",
            "func (b *Box[T]) Gather() T {\n",
        ));
        for _ in 0..125 {
            source.push_str("    _ = b.value\n");
        }
        source.push_str("    return b.value\n}\n");
        let mut parser = crate::language::parser_for("go").expect("Go parser");
        let tree = parser.parse(source.as_str(), None).expect("Go large method tree");
        assert!(!tree.root_node().has_error(), "valid ordinary large Go method");
        let chunks = crate::chunk::chunk_source(&source, "src/large.go", Some("go"), 750);
        assert!(chunks.len() > 1, "actual normal default body splitting");
        let signature = chunks.iter().position(|chunk| {
            chunk.content.contains("func (b *Box[T]) Gather()")
        }).expect("complete signature remains together");
        assert!(!chunks[signature].content.contains("return b.value"),
            "actual body extends beyond signature chunk");

        // Check real AST recognition and body availability of the actual
        // signature fragment, not an artificial completed method.
        let fragment = parser.parse(chunks[signature].content.as_str(), None)
            .expect("actual signature fragment tree");
        let fragment_root = fragment.root_node();
        let mut cursor = fragment_root.walk();
        let method = fragment_root.named_children(&mut cursor)
            .find(|node| node.kind() == "method_declaration");
        eprintln!("Go split receiver fragment: chunk={signature}, method_node={}, bytes={}",
            method.is_some(), chunks[signature].content.len());
        let method = method.expect("actual bundled parser recognizes complete receiver signature fragment");
        let name = method.child_by_field_name("name").expect("actual name node");
        assert_eq!(name.utf8_text(chunks[signature].content.as_bytes()).unwrap(), "Gather");
        let fragment_has_body = method.child_by_field_name("body").is_some_and(|body| {
            body.kind() == "block" && !body.is_missing() && body.start_byte() < body.end_byte()
        });

        let definitions = extract_definitions(&chunks);
        let matching = definitions.iter().filter(|d| d.symbol == "Gather").collect::<Vec<_>>();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0].chunk, signature);
        assert_eq!(matching[0].implementation, fragment_has_body);
        let mut files = [IndexedFile {
            path: "src/large.go".into(),
            stamp: crate::source::FileStamp { modified_ns: 1, size: source.len() as u64 },
            content_type: crate::ContentType::Code,
            definitions,
            lexical_documents: chunks.iter().map(|c| super::super::lexical_document(&c.content)).collect(),
            vectors: vec![0; chunks.len()],
            chunks: chunks.clone(),
        }];
        let index = SymbolIndex::from_files(&mut files);
        let hits = index.exact_symbol("Gather", &chunks, 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0, signature, "exact lookup points at actual method signature chunk");
    }


    fn prior_go_receiver_extract_definitions(chunks: &[Chunk]) -> Vec<IndexedDefinition> {
        let mut definitions = Vec::new();
        let mut go_parser = chunks
            .iter()
            .any(|chunk| chunk.language.as_deref() == Some("go") && chunk.content.contains("func"))
            .then(|| crate::language::parser_for("go"))
            .flatten();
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
            if chunk.language.as_deref() == Some("go") && chunk.content.contains("func") {
                if let Some(parser) = go_parser.as_mut() {
                    extract_go_receiver_definitions(parser, chunk, index, &mut definitions);
                }
            }
        }
        definitions
    }

    #[test]
    fn go_receiver_prefilter_preserves_legal_whitespace_and_comment_forms() {
        let methods = [
            ("NoSpace", "func(w Widget)NoSpace() {}"),
            ("Spaces", "func   (w Widget)   Spaces() {}"),
            ("Tabs", "func\t(w *Widget)\tTabs() {}"),
            ("Lf", "func\n(w Widget) Lf() {}"),
            ("CrLf", "func\r\n(w Widget) CrLf() {}"),
            ("Block", "func/* gap */(w Widget) Block() {}"),
            ("Line", "func// gap\n(w Widget) Line() {}"),
            ("Inside", "func (/* receiver */ w Widget) Inside() {}"),
            ("Unnamed", "func (Widget) Unnamed() {}"),
        ];
        let mut parser = crate::language::parser_for("go").expect("Go parser");
        for (symbol, declaration) in methods {
            let source = format!("package fixture\ntype Widget struct{{}}\n{declaration}\n");
            let tree = parser.parse(source.as_str(), None).expect("actual legal syntax");
            assert!(!tree.root_node().has_error(), "fixture syntax: {symbol}");
            let chunks = crate::chunk::chunk_source(&source, "src/method.go", Some("go"), 750);
            assert_eq!(chunks.len(), 1, "actual ordinary method chunk: {symbol}");
            assert!(may_have_go_receiver(&chunks[0].content), "must parse actual method: {symbol}");
            let old = prior_go_receiver_extract_definitions(&chunks);
            let new = extract_definitions(&chunks);
            assert_eq!(
                old.iter().map(|d| (d.symbol.as_str(),d.chunk,d.implementation)).collect::<Vec<_>>(),
                new.iter().map(|d| (d.symbol.as_str(),d.chunk,d.implementation)).collect::<Vec<_>>(),
                "exact prior #614 rows: {symbol}",
            );
            assert!(new.iter().any(|d| d.symbol == symbol && d.implementation),
                "actual Go method retained: {symbol}");
        }

        let controls = [
            (
                "ordinary plain functions",
                "package fixture\nfunc Plain() {}\nfunc\tAnother(value int) int { return value }\n",
                false,
            ),
            (
                "commented ordinary function conservative parse",
                "package fixture\nfunc/* gap */Plain() {}\n",
                true,
            ),
            (
                "anonymous literal conservative parse",
                "package fixture\nvar f = func(value int) string { return \"value\" }\n",
                true,
            ),
            (
                "method text in comment conservative parse",
                "package fixture\n/* func (w Widget) Imaginary() {} */\nfunc Plain() {}\n",
                true,
            ),
            (
                "non-ASCII ordinary function name conservative parse",
                "package fixture\nfunc Élan() {}\n",
                true,
            ),
        ];
        for (name, source, expect_parse) in controls {
            let tree = parser.parse(source, None).expect("actual ordinary syntax");
            assert!(!tree.root_node().has_error(), "fixture syntax: {name}");
            let chunks = crate::chunk::chunk_source(source, "src/control.go", Some("go"), 750);
            assert_eq!(chunks.len(), 1);
            assert_eq!(may_have_go_receiver(&chunks[0].content),expect_parse,"{name}");
            let old=prior_go_receiver_extract_definitions(&chunks);
            let new=extract_definitions(&chunks);
            assert_eq!(
                old.iter().map(|d| (d.symbol.as_str(),d.chunk,d.implementation)).collect::<Vec<_>>(),
                new.iter().map(|d| (d.symbol.as_str(),d.chunk,d.implementation)).collect::<Vec<_>>(),
                "exact previous #614 controls: {name}",
            );
            assert!(!new.iter().any(|d| matches!(d.symbol.as_str(),"Imaginary"|"string")));
        }

        // Predicate-only uncertainty controls, not claims that these partial
        // or unusual inputs are valid complete Go syntax.
        assert!(!may_have_go_receiver("func"));
        assert!(!may_have_go_receiver("func   \n"));
        assert!(!may_have_go_receiver("function foo"));
        assert!(may_have_go_receiver("func\u{00a0}(w Widget) M(){}"));
        assert!(may_have_go_receiver("func\u{000b}(w Widget) M(){}"));
        assert!(may_have_go_receiver("func Plain() {}\nfunc(w Widget) M(){}"));
    }

}
