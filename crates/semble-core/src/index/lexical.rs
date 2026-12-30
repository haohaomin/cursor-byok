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

// The lexical index captures ASCII names only. Reject a captured prefix
// if the next character continues a longer identifier (including JS/TS $).
static IDENTIFIER_CONTINUATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[\p{XID_Continue}$\u{200C}\u{200D}]")
        .expect("static identifier continuation regex")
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
        // Distinct inferred symbols can point to the same non-adjacent chunk.
        let mut seen = HashSet::new();
        output.retain(|(chunk, _)| seen.insert(*chunk));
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
        if method
            .child_by_field_name("receiver")
            .is_none_or(|node| node.is_missing())
            || method
                .child_by_field_name("parameters")
                .is_none_or(|node| node.is_missing())
        {
            continue;
        }
        let Some(name) = method
            .child_by_field_name("name")
            .filter(|node| !node.is_missing())
        else {
            continue;
        };
        let Ok(symbol) = name.utf8_text(chunk.content.as_bytes()) else {
            continue;
        };
        // Preserve the existing ASCII symbol contract. Never truncate a
        // longer Unicode method to an unrelated ASCII prefix.
        let mut bytes = symbol.bytes();
        if !bytes
            .next()
            .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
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
        match tail
            .iter()
            .copied()
            .find(|byte| !byte.is_ascii_whitespace())
        {
            // A plain ASCII function name cannot start a receiver. For a
            // parenthesis, comment prefix or any other uncertain character,
            // let the Go grammar decide (including non-ASCII separators).
            Some(byte) if byte.is_ascii_alphabetic() || byte == b'_' => false,
            Some(_) => true,
            None => false,
        }
    })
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
    let mut go_parser = chunks
        .iter()
        .any(|chunk| {
            chunk.language.as_deref() == Some("go") && may_have_go_receiver(&chunk.content)
        })
        .then(|| crate::language::parser_for("go"))
        .flatten();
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
            if IDENTIFIER_CONTINUATION.is_match(&chunk.content[matched.end()..]) {
                continue;
            }
            // A literal opener is only a conservative hint. The real parser
            // distinguishes comment text from a string containing "/*".
            if first_block_opener.is_some_and(|offset| offset + 2 <= matched.start()) {
                let spans = comment_spans.get_or_insert_with(|| {
                    if typescript_parser.is_none() {
                        typescript_parser = crate::language::parser_for("typescript");
                    }
                    typescript_parser
                        .as_mut()
                        .map(|parser| typescript_block_comment_spans(parser, &chunk.content))
                        .unwrap_or_default()
                });
                if spans
                    .iter()
                    .any(|&(start, end)| start <= matched.start() && matched.end() <= end)
                {
                    continue;
                }
            }

            // An explicit TypeScript ambient function has no body. Its return
            // type or a neighboring function must not supply an implementation.
            let explicit_ambient_function = chunk.language.as_deref() == Some("typescript")
                && captures.get(0).is_some_and(|whole| {
                    let mut prefix =
                        chunk.content[whole.start()..matched.start()].split_whitespace();
                    prefix.next_back() == Some("function") && prefix.any(|word| word == "declare")
                });
            definitions.push(IndexedDefinition {
                symbol: matched.as_str().to_owned(),
                chunk: index,
                implementation: !explicit_ambient_function
                    && chunk.content[matched.end()..]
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

    fn lexical_ambient_rank_file(path: &str, source: &str) -> IndexedFile {
        let chunks = crate::chunk::chunk_source(source, path, Some("typescript"), 750);
        IndexedFile {
            path: path.to_owned(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: source.len() as u64,
            },
            content_type: crate::ContentType::Code,
            definitions: extract_definitions(&chunks),
            lexical_documents: chunks
                .iter()
                .map(|entry| super::super::lexical_document(&entry.content))
                .collect(),
            vectors: vec![0; chunks.len()],
            chunks,
        }
    }

    #[test]
    fn explicit_ambient_function_cannot_borrow_neighbor_implementation() {
        let declaration_source = concat!(
            "export declare function renderCard(value: string): string;\n",
            "export function neighbor(value: string): string { return value; }\n",
        );
        let implementation_source = concat!(
            "export function renderCard(value: string): string {\n",
            "    return value.trim();\n",
            "}\n",
        );
        let mut files = [
            lexical_ambient_rank_file("src/a.ts", declaration_source),
            lexical_ambient_rank_file("src/b.ts", implementation_source),
        ];
        // Qualify the witness using the actual language chunker, same desired 750.
        assert_eq!(
            files[0].chunks.len(),
            1,
            "declaration and neighbor must actually share a chunk"
        );
        assert_eq!(files[1].chunks.len(), 1);
        assert!(files[0].chunks[0]
            .content
            .contains("declare function renderCard"));
        assert!(files[0].chunks[0].content.contains("function neighbor"));
        assert_eq!(
            files[0]
                .definitions
                .iter()
                .map(|d| (d.symbol.as_str(), d.chunk))
                .collect::<Vec<_>>(),
            [("renderCard", 0), ("neighbor", 0)]
        );
        assert_eq!(
            files[1]
                .definitions
                .iter()
                .map(|d| (d.symbol.as_str(), d.chunk))
                .collect::<Vec<_>>(),
            [("renderCard", 0)]
        );
        let ambient = files[0].definitions[0].implementation;
        let neighbor = files[0].definitions[1].implementation;
        let concrete = files[1].definitions[0].implementation;
        assert!(
            neighbor && concrete,
            "actual function bodies must remain implementations"
        );
        let chunks = files
            .iter()
            .flat_map(|file| file.chunks.iter().cloned())
            .collect::<Vec<_>>();
        assert_eq!(chunks.len(), 2);
        let index = SymbolIndex::from_files(&mut files);
        let ranked = index.exact_symbol("renderCard", &chunks, 2);
        assert_eq!(ranked.len(), 2);
        eprintln!("ambient neighbor ranking fixture: ambient={ambient} neighbor={neighbor} concrete={concrete} ranked={ranked:?}");
        // Keep both observations in one assertion so true old classification and
        // actual top hit can be captured even if the first criterion fails.
        assert!(
            !ambient && ranked[0].0 == 1 && ranked[1].0 == 0
                && ranked[0].1 > ranked[1].1,
            "ambient declaration must not tie/out-rank actual implementation: ambient={ambient}, hits={ranked:?}",
        );
    }

    #[test]
    fn explicit_ambient_ranking_preserves_ordinary_declarations_and_bodies() {
        let alone = lexical_ambient_rank_file(
            "src/ambient.ts",
            "export declare function renderCard(value: string): string;\n",
        );
        assert_eq!(alone.definitions.len(), 1);
        assert_eq!(alone.definitions[0].symbol, "renderCard");
        assert!(!alone.definitions[0].implementation);

        let typed = lexical_ambient_rank_file(
            "src/typed-ambient.ts",
            "export\tdeclare\tfunction renderCard(): { value: string };\n",
        );
        assert_eq!(typed.definitions.len(), 1);
        assert_eq!(typed.definitions[0].symbol, "renderCard");
        assert!(!typed.definitions[0].implementation);

        let contextual_name = lexical_ambient_rank_file(
            "src/contextual.ts",
            "export function declare(value: string): string { return value; }\n",
        );
        assert_eq!(contextual_name.definitions.len(), 1);
        assert_eq!(contextual_name.definitions[0].symbol, "declare");
        assert!(contextual_name.definitions[0].implementation);

        let concrete = lexical_ambient_rank_file(
            "src/concrete.ts",
            concat!(
                "export function renderCard(\n",
                "    value: string,\n",
                "): string {\n",
                "    return value.trim();\n}\n",
            ),
        );
        assert_eq!(concrete.definitions.len(), 1);
        assert!(concrete.definitions[0].implementation);

        // Preserve valid normal TypeScript overload grouping and real body.
        // A normal overload signature is not an explicit ambient declaration;
        // do not change its existing heuristic flag in this focused fix.
        let mut overload = lexical_ambient_rank_file(
            "src/overload.ts",
            concat!(
                "export function renderCard(value: string): string;\n",
                "export function renderCard(value: number): number;\n",
                "export function renderCard(value: string | number): string | number { return value; }\n",
            ),
        );
        assert_eq!(overload.chunks.len(), 1);
        assert_eq!(overload.definitions.len(), 3);
        assert!(overload
            .definitions
            .iter()
            .all(|d| d.symbol == "renderCard" && d.chunk == 0));
        assert!(
            overload.definitions[2].implementation,
            "ordinary overload concrete body must stay implementation"
        );
        let chunks = overload.chunks.clone();
        let index = SymbolIndex::from_files(std::slice::from_mut(&mut overload));
        let ranked = index.exact_symbol("renderCard", &chunks, 3);
        assert_eq!(
            ranked.len(),
            1,
            "same chunk must not repeat (existing #227 contract)"
        );
        assert_eq!(ranked[0].0, 0);
        // Ordinary body in another spelling remains exact only for its real name.
        assert!(index.exact_symbol("unrelated", &chunks, 3).is_empty());
        assert!(index.exact_symbol("", &chunks, 3).is_empty());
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
            while index < bytes.len()
                && (bytes[index].is_ascii_alphanumeric() || bytes[index] == b'_')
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
        let alphabet = [
            'a', 'b', 'A', 'B', '9', '_', 'é', '\u{301}', '中', '😀', 'İ', 'K', '𐐀', '$', '-', ' ',
            '\n',
        ];
        fn check(prefix: &mut String, depth: usize, alphabet: &[char], checked: &mut usize) {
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
            "",
            "__",
            "_ leading",
            "HTTPResponse",
            "ParseURL",
            "read2D",
            "run$task",
            "caféHTTPResponse",
            "XMLHttpRequest",
            "ABc",
            "aABb",
            "aéBc",
            "éABCd",
            "A中Bc",
            "ActualHTTP_Parser",
            "parse_request",
            "parseConfig",
            "line2",
            "_A",
            "__parseConfig__",
            "élèveHTTP",
            "中文",
            "😀😀",
            "\u{301}",
            "0123456789",
            "a1B2c",
            "_",
            "plain",
            "HTTP",
            "URLParser2D",
            "foo_foo",
        ] {
            assert_eq!(
                split_identifier(token),
                split_identifier_reference(token),
                "{token:?}"
            );
            let query = format!("{token} readHTTPResponse {token}");
            assert_eq!(tokenize(&query), tokenize_reference(&query), "{query:?}");
        }

        assert_eq!(
            tokenize("HTTPResponse parse_request parseConfig"),
            vec![
                "httpresponse",
                "http",
                "response",
                "parse_request",
                "parse",
                "request",
                "parseconfig",
                "parse",
                "config"
            ]
        );
        assert_eq!(tokenize("2D 3D café 2026 Ａ X"), vec!["d", "d", "caf", "x"]);
        assert_eq!(
            tokenize("_draw ___ foo_foo"),
            vec!["_draw", "___", "foo_foo", "foo", "foo"]
        );
        assert_eq!(split_identifier(""), vec![""]);
        println!("tokenizer exhaustive vectors: {checked} string cases x split and tokenize, plus 31 named controls");
    }

    #[test]
    #[ignore = "paired local optimized tokenizer-stage timing; run explicitly"]
    fn tokenizer_byte_scan_paired_benchmark() {
        use std::{hint::black_box, time::Instant};
        let plain_line = "let card = read item value from list; return card;";
        let camel_line =
            "let HTTPResponse = readCardList(ParseURL(items)); saveCardRecord(cardValue);";
        let snake_line =
            "let card_record = read_card_list(parse_url(items)); save_card_record(card_value);";
        let mixed_line = "let café = readHTTPResponse(items); // 中文 😀 A1 B2_อ่าน";
        let natural = "how to draw cards from the list";
        let scenarios = [
            ("empty-control", String::new()),
            ("one-short-query", "cards".to_string()),
            ("normal-query", natural.to_string()),
            (
                "identifier-query",
                "HTTPResponse parse_request readCardList URLParser2D".to_string(),
            ),
            ("plain-chunk", [plain_line; 14].join("\n")),
            ("camel-chunk", [camel_line; 10].join("\n")),
            ("snake-chunk-control", [snake_line; 9].join("\n")),
            ("mixed-unicode-chunk", [mixed_line; 12].join("\n")),
            (
                "larger-mixed-text",
                [plain_line, camel_line, snake_line, mixed_line]
                    .repeat(32)
                    .join("\n"),
            ),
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
                .fold((0_usize, 0_usize), |(count, slots), token| {
                    (count + 1, slots + token.chars().count())
                });
            black_box(timed(&input, 32, true));
            black_box(timed(&input, 32, false));
            let mut base = Vec::new();
            let mut candidate = Vec::new();
            let mut ratios = Vec::new();
            for round in 0..9 {
                let (a, b) = if round % 2 == 0 {
                    (
                        timed(&input, iterations, true),
                        timed(&input, iterations, false),
                    )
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
        use crate::index::{
            lexical_document, Bm25Index, IndexedLexicalDocument, IndexedTermFrequency,
        };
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
                terms: counts
                    .into_iter()
                    .map(|(term, frequency)| IndexedTermFrequency { term, frequency })
                    .collect(),
            }
        }
        fn file(texts: &[String], documents: Vec<IndexedLexicalDocument>) -> IndexedFile {
            IndexedFile {
                path: "src/cards.rs".into(),
                stamp: FileStamp {
                    modified_ns: 1,
                    size: texts.iter().map(|s| s.len() as u64).sum(),
                },
                content_type: ContentType::Code,
                chunks: texts
                    .iter()
                    .enumerate()
                    .map(|(i, content)| Chunk {
                        file_path: "src/cards.rs".into(),
                        start_line: i + 1,
                        end_line: i + 1,
                        language: Some("rust".into()),
                        content: content.clone(),
                    })
                    .collect(),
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
            "",
            "中文",
            "1234",
            "notInCorpus",
            "parse config",
            "parse_config",
            "HTTPResponse",
            "http response",
            "HTTP HTTPResponse",
            "foo_foo",
            "_draw ___",
            "caféHTTPResponse",
            "2D 3D",
            "a1B2c",
            "ABc aABb",
            "plain plain cards missingTerm",
            "draw card list",
            "drawCardList readHTTPResponse",
            "tagA tagB",
        ];
        let mut compared = 0_usize;
        let mut signature = 0xcbf29ce484222325_u64;
        for count in [12, 128, 1024] {
            let texts = (0..count)
                .map(|i| {
                    let base = templates[i % templates.len()];
                    if i < templates.len() {
                        base.to_owned()
                    } else {
                        format!("{base} {}", if i % 2 == 0 { "tagA" } else { "tagB" })
                    }
                })
                .collect::<Vec<_>>();
            let new_documents = texts
                .iter()
                .map(|text| lexical_document(text))
                .collect::<Vec<_>>();
            let old_documents = texts
                .iter()
                .map(|text| old_document(text))
                .collect::<Vec<_>>();
            for (new, old) in new_documents.iter().zip(&old_documents) {
                assert_eq!(new.length, old.length);
                let view = |doc: &IndexedLexicalDocument| {
                    doc.terms
                        .iter()
                        .map(|term| (term.term.clone(), term.frequency))
                        .collect::<Vec<_>>()
                };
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
                    let view = |hits: &[crate::index::Bm25Match]| {
                        hits.iter()
                            .map(|hit| (hit.document, hit.score.to_bits(), hit.coverage.to_bits()))
                            .collect::<Vec<_>>()
                    };
                    assert_eq!(
                        view(&actual),
                        view(&expected),
                        "count={count} query={query:?} limit={limit}"
                    );
                    // Deterministic cross-binary fingerprint of complete actual outputs,
                    // including result lengths and setting-invariant bit fields.
                    let values = std::iter::once(actual.len() as u64).chain(
                        view(&actual)
                            .into_iter()
                            .flat_map(|(i, s, c)| [i as u64, u64::from(s), u64::from(c)]),
                    );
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
    fn inferred_symbols_keep_each_chunk_once_when_symbol_scores_interleave() {
        let mut first = chunk(
            "src/one.ts",
            "function render_card() {}\nfunction color() {}",
        );
        first.end_line = 2;
        let chunks = [first, chunk("src/two.ts", "function parse() {}")];
        let mut files = chunks
            .iter()
            .map(|entry| IndexedFile {
                path: entry.file_path.clone(),
                stamp: crate::source::FileStamp {
                    modified_ns: 1,
                    size: 1,
                },
                content_type: crate::ContentType::Code,
                definitions: extract_definitions(std::slice::from_ref(entry)),
                lexical_documents: vec![super::super::lexical_document(&entry.content)],
                chunks: vec![(*entry).clone()],
                vectors: vec![0],
            })
            .collect::<Vec<_>>();

        assert_eq!(
            files[0]
                .definitions
                .iter()
                .map(|definition| (definition.symbol.as_str(), definition.chunk))
                .collect::<Vec<_>>(),
            [("render_card", 0), ("color", 0)]
        );
        assert_eq!(
            files[1]
                .definitions
                .iter()
                .map(|definition| (definition.symbol.as_str(), definition.chunk))
                .collect::<Vec<_>>(),
            [("parse", 0)]
        );
        let index = SymbolIndex::from_files(&mut files);

        let control = index.inferred_symbols("render card parse", &chunks, 3);
        assert_eq!(control.iter().map(|hit| hit.0).collect::<Vec<_>>(), [0, 1]);
        assert!((control[0].1 - 110.025).abs() < 0.001);
        assert!((control[1].1 - 91.025).abs() < 0.001);
        assert_eq!(
            index.inferred_symbols("render card parse color", &chunks, 1),
            control[..1].to_vec()
        );
        assert!(index
            .inferred_symbols("render card parse color", &chunks, 0)
            .is_empty());

        let actual = index.inferred_symbols("render card parse color", &chunks, 3);
        assert_eq!(
            actual.iter().map(|hit| hit.0).collect::<Vec<_>>(),
            [0, 1],
            "different symbols from one chunk must not survive as duplicate evidence candidates"
        );
        assert_eq!(
            actual, control,
            "retain each chunk's highest original score"
        );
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

    fn lexical_identifier_boundary_file(path: &str, language: &str, source: &str) -> IndexedFile {
        let mut parser =
            crate::language::parser_for(language).expect("supported ordinary language");
        let tree = parser.parse(source, None).expect("virtual source tree");
        assert!(
            !tree.root_node().has_error(),
            "ordinary fixture syntax: {path}"
        );
        let chunks = crate::chunk::chunk_source(source, path, Some(language), 750);
        assert!(!chunks.is_empty(), "actual generated chunks: {path}");
        IndexedFile {
            path: path.to_owned(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: source.len() as u64,
            },
            content_type: crate::ContentType::Code,
            definitions: extract_definitions(&chunks),
            lexical_documents: chunks
                .iter()
                .map(|entry| super::super::lexical_document(&entry.content))
                .collect(),
            vectors: vec![0; chunks.len()],
            chunks,
        }
    }

    #[test]
    fn exact_symbol_must_not_match_truncated_unicode_prefix() {
        let mut files = [
            lexical_identifier_boundary_file(
                "src/a.ts",
                "typescript",
                "export function café(): number { return 1; }\n",
            ),
            lexical_identifier_boundary_file(
                "src/b.ts",
                "typescript",
                "export function caf(): number { return 2; }\n",
            ),
        ];
        assert_eq!(files[0].chunks.len(), 1);
        assert_eq!(files[1].chunks.len(), 1);
        assert!(files[0].chunks[0].content.contains("function café("));
        assert!(files[1].chunks[0].content.contains("function caf("));
        assert_eq!(files[1].definitions.len(), 1);
        assert_eq!(files[1].definitions[0].symbol, "caf");
        assert!(files[1].definitions[0].implementation);
        let fake_prefix = files[0]
            .definitions
            .iter()
            .any(|definition| definition.symbol == "caf");
        let chunks = files
            .iter()
            .flat_map(|file| file.chunks.iter().cloned())
            .collect::<Vec<_>>();
        let index = SymbolIndex::from_files(&mut files);
        let ranked = index.exact_symbol("caf", &chunks, 2);
        eprintln!("identifier boundary fixture: fake_prefix={fake_prefix}, exact={ranked:?}");
        // Do not require any particular representation of the real Unicode name:
        // rejecting its unsupported exact name or correctly indexing it both work,
        // but never fabricate the distinct ASCII identifier "caf" in file A.
        assert!(
            !fake_prefix && ranked.len() == 1 && ranked[0].0 == 1,
            "only genuine ASCII caf should match: fake_prefix={fake_prefix}, ranked={ranked:?}",
        );
    }

    #[test]
    fn declaration_identifier_boundary_preserves_ordinary_controls() {
        let cases = [
            (
                "src/marks.ts",
                "typescript",
                concat!(
                    "export function cafe\u{0301}(): number { return 1; }\n",
                    "export function stable<T>(value: T): T { return value; }\n",
                    "export const stableBinding = () => { return 2; };\n",
                ),
                "cafe",
                "stable",
            ),
            (
                "src/dollar.ts",
                "typescript",
                concat!(
                    "export function run$task(): number { return 1; }\n",
                    "export function plain(): number { return 2; }\n",
                ),
                "run",
                "plain",
            ),
            (
                "src/ordinary.rs",
                "rust",
                concat!("pub fn café() {}\n", "pub fn unchanged() {}\n"),
                "caf",
                "unchanged",
            ),
            (
                "src/ordinary.py",
                "python",
                concat!(
                    "def café():\n    return 1\n",
                    "def plain():\n    return 2\n"
                ),
                "caf",
                "plain",
            ),
        ];
        let mut observed = Vec::new();
        for (path, language, source, fake, genuine) in cases {
            let mut file = lexical_identifier_boundary_file(path, language, source);
            assert!(
                file.definitions.iter().any(|d| d.symbol == genuine),
                "genuine normal declaration captured: {path}"
            );
            if path == "src/marks.ts" {
                assert!(
                    file.definitions.iter().any(|d| d.symbol == "stableBinding"),
                    "ordinary binding capture preserved"
                );
            }
            let fake_definition = file.definitions.iter().any(|d| d.symbol == fake);
            let chunks = file.chunks.clone();
            let index = SymbolIndex::from_files(std::slice::from_mut(&mut file));
            assert!(
                !index.exact_symbol(genuine, &chunks, 5).is_empty(),
                "ordinary literal exact match preserved: {path}"
            );
            assert!(index.exact_symbol("absent_name", &chunks, 5).is_empty());
            let fake_result = !index.exact_symbol(fake, &chunks, 5).is_empty();
            observed.push((path, fake_definition, fake_result));
        }
        eprintln!("identifier continuation controls: {observed:?}");
        assert!(
            observed
                .iter()
                .all(|(_, definition, result)| !definition && !result),
            "a legal longer identifier must never produce a truncated exact name: {observed:?}"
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
        assert!(
            !tree.root_node().has_error(),
            "ordinary receiver fixture valid"
        );
        let chunks = crate::chunk::chunk_source(source, "src/widget.go", Some("go"), 750);
        assert_eq!(
            chunks.len(),
            1,
            "actual default chunk contains virtual methods"
        );
        let definitions = extract_definitions(&chunks);
        let has = |name: &str| {
            definitions
                .iter()
                .any(|d| d.symbol == name && d.implementation)
        };
        assert!(
            has("PlainWidget"),
            "old package-level function control (#268)"
        );
        assert!(
            !definitions.iter().any(|d| d.symbol == "string"),
            "anonymous function literal's return type is not a definition name"
        );
        let observed = ["DrawCard", "ResetCard", "CardTitle"].map(has);
        eprintln!("Go receiver definition flags: {observed:?}");
        assert_eq!(
            observed,
            [true, true, true],
            "normal named value/pointer and unnamed receivers are function definitions"
        );
    }

    #[test]
    fn go_receiver_exact_search_prefers_definition_in_snapshot_and_roundtrip() {
        use crate::source::SnapshotFile;
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc,
        };

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str {
                "ordinary-go-receiver-fixture"
            }
            fn dimensions(&self) -> usize {
                2
            }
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
        let fresh = engine
            .search_snapshot(request("LookupWidget"), &files, &AtomicBool::new(false))
            .unwrap();
        assert_eq!(fresh.results.len(), 1);
        let prepared = engine.prepare_snapshot(&files, None).unwrap();
        let receiver_indexed = prepared
            .files
            .iter()
            .find(|file| file.path == "src/z_definition.go")
            .unwrap()
            .definitions
            .iter()
            .any(|d| d.symbol == "LookupWidget" && d.implementation);
        // Only in-memory bytes. This newly built snapshot is round-tripped to
        // mimic persisted lexical metadata without writing any cache/file.
        let encoded = serde_json::to_string(&prepared).unwrap();
        let search_prepared = |query: &str| {
            engine
                .search_prepared_snapshot(
                    request(query),
                    serde_json::from_str(&encoded).unwrap(),
                    &files,
                )
                .unwrap()
        };
        let before_plain = calls.load(Ordering::SeqCst);
        let plain = search_prepared("PlainWidget");
        assert_eq!(plain.results.len(), 1);
        assert_eq!(plain.results[0].file_path, "src/z_definition.go");
        assert_eq!(
            calls.load(Ordering::SeqCst),
            before_plain,
            "old exact package-level definition requires no query encoding"
        );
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
        assert!(fresh.results[0]
            .content
            .as_deref()
            .is_some_and(|text| text.contains("func (w Widget) LookupWidget")));
        assert!(roundtrip.results[0]
            .content
            .as_deref()
            .is_some_and(|text| text.contains("func (w Widget) LookupWidget")));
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
        assert!(
            !tree.root_node().has_error(),
            "valid Go generic receiver fixture"
        );
        let chunks = crate::chunk::chunk_source(source, "src/generic.go", Some("go"), 750);
        assert_eq!(chunks.len(), 1, "actual default chunk fixture");
        let definitions = extract_definitions(&chunks);
        for name in ["Value", "Caf", "PlainWidget"] {
            let matching = definitions
                .iter()
                .filter(|d| d.symbol == name)
                .collect::<Vec<_>>();
            assert_eq!(matching.len(), 1, "one exact ASCII definition: {name}");
            assert!(matching[0].implementation, "actual complete body: {name}");
        }
        assert!(
            !definitions
                .iter()
                .any(|d| matches!(d.symbol.as_str(), "Imaginary" | "string")),
            "a comment or literal return type is not a method name"
        );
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
        let tree = parser
            .parse(source.as_str(), None)
            .expect("Go large method tree");
        assert!(
            !tree.root_node().has_error(),
            "valid ordinary large Go method"
        );
        let chunks = crate::chunk::chunk_source(&source, "src/large.go", Some("go"), 750);
        assert!(chunks.len() > 1, "actual normal default body splitting");
        let signature = chunks
            .iter()
            .position(|chunk| chunk.content.contains("func (b *Box[T]) Gather()"))
            .expect("complete signature remains together");
        assert!(
            !chunks[signature].content.contains("return b.value"),
            "actual body extends beyond signature chunk"
        );

        // Check real AST recognition and body availability of the actual
        // signature fragment, not an artificial completed method.
        let fragment = parser
            .parse(chunks[signature].content.as_str(), None)
            .expect("actual signature fragment tree");
        let fragment_root = fragment.root_node();
        let mut cursor = fragment_root.walk();
        let method = fragment_root
            .named_children(&mut cursor)
            .find(|node| node.kind() == "method_declaration");
        eprintln!(
            "Go split receiver fragment: chunk={signature}, method_node={}, bytes={}",
            method.is_some(),
            chunks[signature].content.len()
        );
        let method =
            method.expect("actual bundled parser recognizes complete receiver signature fragment");
        let name = method
            .child_by_field_name("name")
            .expect("actual name node");
        assert_eq!(
            name.utf8_text(chunks[signature].content.as_bytes())
                .unwrap(),
            "Gather"
        );
        let fragment_has_body = method.child_by_field_name("body").is_some_and(|body| {
            body.kind() == "block" && !body.is_missing() && body.start_byte() < body.end_byte()
        });

        let definitions = extract_definitions(&chunks);
        let matching = definitions
            .iter()
            .filter(|d| d.symbol == "Gather")
            .collect::<Vec<_>>();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0].chunk, signature);
        assert_eq!(matching[0].implementation, fragment_has_body);
        let mut files = [IndexedFile {
            path: "src/large.go".into(),
            stamp: crate::source::FileStamp {
                modified_ns: 1,
                size: source.len() as u64,
            },
            content_type: crate::ContentType::Code,
            definitions,
            lexical_documents: chunks
                .iter()
                .map(|c| super::super::lexical_document(&c.content))
                .collect(),
            vectors: vec![0; chunks.len()],
            chunks: chunks.clone(),
        }];
        let index = SymbolIndex::from_files(&mut files);
        let hits = index.exact_symbol("Gather", &chunks, 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(
            hits[0].0, signature,
            "exact lookup points at actual method signature chunk"
        );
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
            let tree = parser
                .parse(source.as_str(), None)
                .expect("actual legal syntax");
            assert!(!tree.root_node().has_error(), "fixture syntax: {symbol}");
            let chunks = crate::chunk::chunk_source(&source, "src/method.go", Some("go"), 750);
            assert_eq!(chunks.len(), 1, "actual ordinary method chunk: {symbol}");
            assert!(
                may_have_go_receiver(&chunks[0].content),
                "must parse actual method: {symbol}"
            );
            let old = prior_go_receiver_extract_definitions(&chunks);
            let new = extract_definitions(&chunks);
            assert_eq!(
                old.iter()
                    .map(|d| (d.symbol.as_str(), d.chunk, d.implementation))
                    .collect::<Vec<_>>(),
                new.iter()
                    .map(|d| (d.symbol.as_str(), d.chunk, d.implementation))
                    .collect::<Vec<_>>(),
                "exact prior #614 rows: {symbol}",
            );
            assert!(
                new.iter().any(|d| d.symbol == symbol && d.implementation),
                "actual Go method retained: {symbol}"
            );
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
            assert_eq!(
                may_have_go_receiver(&chunks[0].content),
                expect_parse,
                "{name}"
            );
            let old = prior_go_receiver_extract_definitions(&chunks);
            let new = extract_definitions(&chunks);
            assert_eq!(
                old.iter()
                    .map(|d| (d.symbol.as_str(), d.chunk, d.implementation))
                    .collect::<Vec<_>>(),
                new.iter()
                    .map(|d| (d.symbol.as_str(), d.chunk, d.implementation))
                    .collect::<Vec<_>>(),
                "exact previous #614 controls: {name}",
            );
            assert!(!new
                .iter()
                .any(|d| matches!(d.symbol.as_str(), "Imaginary" | "string")));
        }

        // Predicate-only uncertainty controls, not claims that these partial
        // or unusual inputs are valid complete Go syntax.
        assert!(!may_have_go_receiver("func"));
        assert!(!may_have_go_receiver("func   \n"));
        assert!(!may_have_go_receiver("function foo"));
        assert!(may_have_go_receiver("func\u{00a0}(w Widget) M(){}"));
        assert!(may_have_go_receiver("func\u{000b}(w Widget) M(){}"));
        assert!(may_have_go_receiver(
            "func Plain() {}\nfunc(w Widget) M(){}"
        ));
    }

    #[test]
    fn exact_typescript_symbol_does_not_treat_block_comment_as_definition() {
        use crate::source::SnapshotFile;
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc,
        };

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str {
                "ordinary-ts-comment-symbol-fixture"
            }
            fn dimensions(&self) -> usize {
                2
            }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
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
        assert_eq!(
            source_priority(sources[0].0, "rendercard").to_bits(),
            source_priority(sources[1].0, "rendercard").to_bits()
        );
        let mut fake_definition = false;
        for (position, (path, source)) in sources.iter().copied().enumerate() {
            let mut parser = crate::language::parser_for("typescript").expect("TS parser");
            let tree = parser.parse(source, None).expect("actual TS source");
            assert!(
                !tree.root_node().has_error(),
                "valid virtual source: {path}"
            );
            if position == 0 {
                let root = tree.root_node();
                let mut cursor = root.walk();
                let comment = root
                    .named_children(&mut cursor)
                    .find(|node| node.kind() == "comment")
                    .expect("actual block comment syntax");
                assert!(comment
                    .utf8_text(source.as_bytes())
                    .unwrap()
                    .contains("function renderCard"));
            }
            let chunks = crate::chunk::chunk_source(source, path, Some("typescript"), 750);
            assert_eq!(chunks.len(), 1, "actual default chunk: {path}");
            let defs = extract_definitions(&chunks);
            if position == 0 {
                assert!(chunks[0].content.contains("/*\nfunction renderCard"));
                assert!(
                    defs.iter()
                        .any(|d| d.symbol == "otherCard" && d.implementation),
                    "genuine neighboring code remains a definition"
                );
                fake_definition = defs.iter().any(|d| d.symbol == "renderCard");
            } else {
                assert!(
                    defs.iter()
                        .any(|d| d.symbol == "renderCard" && d.implementation),
                    "genuine real declaration"
                );
            }
        }
        let files = sources.map(|(path, source)| SnapshotFile {
            relative_path: path.to_owned(),
            bytes: source.as_bytes().to_vec(),
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-ts-comment-cache"),
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let request = |k| {
            let mut request = SearchRequest::new("renderCard", "unused-virtual-repo");
            request.top_k = k;
            request.max_snippet_lines = None;
            request
        };
        let before_prepare = calls.load(Ordering::SeqCst);
        let prepared = engine.prepare_snapshot(&files, None).unwrap();
        let prepare_calls = calls.load(Ordering::SeqCst) - before_prepare;
        assert_eq!(prepare_calls, 2, "actual source encoding calls only");
        let persisted_fake = prepared
            .files
            .iter()
            .find(|file| file.path == "src/a.ts")
            .unwrap()
            .definitions
            .iter()
            .any(|d| d.symbol == "renderCard");
        let bytes = serde_json::to_string(&prepared).unwrap();
        let mut observed = Vec::new();
        for k in [1, 2] {
            let before_fresh = calls.load(Ordering::SeqCst);
            let fresh = engine
                .search_snapshot(request(k), &files, &AtomicBool::new(false))
                .unwrap();
            let fresh_delta = calls.load(Ordering::SeqCst) - before_fresh;
            let before_roundtrip = calls.load(Ordering::SeqCst);
            let roundtrip = engine
                .search_prepared_snapshot(request(k), serde_json::from_str(&bytes).unwrap(), &files)
                .unwrap();
            let prepared_delta = calls.load(Ordering::SeqCst) - before_roundtrip;
            assert_eq!(
                fresh_delta, prepare_calls,
                "exact lookup no extra toy query encode"
            );
            assert_eq!(prepared_delta, 0, "prepared exact lookup");
            let fresh_paths = fresh
                .results
                .iter()
                .map(|hit| hit.file_path.clone())
                .collect::<Vec<_>>();
            let persisted_paths = roundtrip
                .results
                .iter()
                .map(|hit| hit.file_path.clone())
                .collect::<Vec<_>>();
            let only_real = |hits: &[crate::SearchResult]| {
                hits.len() == 1
                    && hits[0].file_path == "src/z.ts"
                    && hits[0]
                        .content
                        .as_deref()
                        .is_some_and(|s| s.contains("return 2"))
            };
            observed.push((
                k,
                fresh_paths,
                persisted_paths,
                only_real(&fresh.results),
                only_real(&roundtrip.results),
            ));
        }
        eprintln!("ordinary TS comment exact identity: fake={fake_definition} persisted_fake={persisted_fake} results={observed:?}");
        assert!(
            !fake_definition
                && !persisted_fake
                && observed
                    .iter()
                    .all(|(_, _, _, fresh, prepared)| *fresh && *prepared),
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
        let mut observed = Vec::new();
        for (name, source, real_fn, real_binding) in cases {
            let mut parser = crate::language::parser_for("typescript").expect("TS parser");
            let tree = parser.parse(source, None).expect("actual TS fixture");
            assert!(
                !tree.root_node().has_error(),
                "valid fixture syntax: {name}"
            );
            let chunks =
                crate::chunk::chunk_source(source, "src/control.ts", Some("typescript"), 750);
            let defs = extract_definitions(&chunks);
            assert!(
                defs.iter().any(|d| d.symbol == real_fn && d.implementation),
                "real function: {name}"
            );
            assert!(
                defs.iter()
                    .any(|d| d.symbol == real_binding && d.implementation),
                "real binding: {name}"
            );
            observed.push((
                name,
                defs.iter().any(|d| d.symbol == "imaginaryFn"),
                defs.iter().any(|d| d.symbol == "imaginaryBinding"),
            ));
        }
        eprintln!("ordinary TS actual comment controls: {observed:?}");
        assert!(observed
            .iter()
            .all(|(_, fn_fake, binding_fake)| !fn_fake && !binding_fake));
    }

    #[test]
    fn typescript_closed_comment_spans_handle_long_leaf_and_overlap() {
        let long = format!(
            "/*\n{}function imaginaryLong() {{}}\n*/\nexport function realFn() {{}}\n",
            "ordinary documentation note\n".repeat(60),
        );
        let overlap =
            String::from("/*/\nfunction imaginaryOverlap() {}\n*/\nexport function realFn() {}\n");
        for (name, source, fake) in [
            ("long comment", long, "imaginaryLong"),
            ("overlapping raw opener", overlap, "imaginaryOverlap"),
        ] {
            let mut parser = crate::language::parser_for("typescript").expect("TS parser");
            let tree = parser
                .parse(source.as_str(), None)
                .expect("actual TS fixture");
            assert!(!tree.root_node().has_error(), "valid source: {name}");
            let chunks =
                crate::chunk::chunk_source(&source, "src/control.ts", Some("typescript"), 750);
            let witness = chunks
                .iter()
                .find(|chunk| chunk.content.contains(fake))
                .expect("actual comment example chunk");
            assert!(
                witness.content.contains("/*") && witness.content.contains("*/"),
                "actual chunk retains comment delimiters: {name}"
            );
            let tree = parser
                .parse(witness.content.as_str(), None)
                .expect("actual chunk parse");
            assert!(
                !tree.root_node().has_error(),
                "qualified reliable chunk: {name}"
            );
            let defs = extract_definitions(&chunks);
            assert!(
                defs.iter()
                    .any(|d| d.symbol == "realFn" && d.implementation),
                "real code after comment preserved: {name}"
            );
            assert!(
                !defs.iter().any(|d| d.symbol == fake),
                "real complete comment cannot be a definition: {name}"
            );
        }
    }

    #[test]
    fn typescript_comment_filter_preserves_real_code_near_split_template_markers() {
        let mut actual_controls = 0usize;
        let mut raw_marker_contexts = 0usize;
        let mut split_marker_contexts = 0usize;
        for padding in [80, 620, 700, 740, 750, 760, 900, 1200, 1800] {
            let mut source = String::from("export const generated = `\n");
            // Ordinary code-generation template with interpolation and text
            // that contains comment-looking markers, not actual comments.
            source.push_str(&"x".repeat(padding));
            source.push_str("\n${1}\n/*\n`;\n");
            source.push_str("export function realFn(): number { return 2; }\n");
            source.push_str("export const trailer = `\n*/\n`;\n");

            let mut parser = crate::language::parser_for("typescript").expect("TS parser");
            let whole = parser
                .parse(source.as_str(), None)
                .expect("actual complete source");
            let root = whole.root_node();
            assert!(
                !root.has_error(),
                "ordinary legal template source, padding={padding}"
            );
            let at = source.find("realFn").unwrap();
            let mut node = root.descendant_for_byte_range(at, at + "realFn".len());
            let mut real_definition = false;
            while let Some(current) = node {
                if current.kind() == "function_declaration" {
                    real_definition = current
                        .child_by_field_name("name")
                        .and_then(|name| name.utf8_text(source.as_bytes()).ok())
                        == Some("realFn");
                    break;
                }
                node = current.parent();
            }
            assert!(real_definition, "full-file actual function oracle");

            let chunks =
                crate::chunk::chunk_source(&source, "src/template.ts", Some("typescript"), 750);
            let Some((slot, chunk)) = chunks
                .iter()
                .enumerate()
                .find(|(_, chunk)| chunk.content.contains("function realFn()"))
            else {
                eprintln!("template context padding={padding}: no complete real signature chunk");
                continue;
            };
            let Some(legacy) = DECLARATION
                .captures_iter(&chunk.content)
                .filter_map(|cap| cap.get(1))
                .find(|name| name.as_str() == "realFn")
            else {
                eprintln!("template context padding={padding}: old regex unavailable");
                continue;
            };
            actual_controls += 1;
            let prefix_has_marker = chunk.content[..legacy.start()].contains("/*");
            if prefix_has_marker {
                raw_marker_contexts += 1;
            }
            let relative = parser
                .parse(chunk.content.as_str(), None)
                .expect("actual chunk tree");
            let relative_has_error = relative.root_node().has_error();
            if chunks.len() > 1 && prefix_has_marker {
                split_marker_contexts += 1;
            }
            let definitions = extract_definitions(&chunks);
            let retained = definitions
                .iter()
                .any(|d| d.symbol == "realFn" && d.chunk == slot);
            eprintln!(
                "actual template context padding={padding} chunks={} slot={slot} raw_marker_before={prefix_has_marker} fragment_error={relative_has_error} retained={retained}",
                chunks.len(),
            );
            assert!(retained,"real full-source declaration must not be suppressed after fragment reparse: padding={padding}");
        }
        eprintln!(
            "actual template controls={actual_controls} prefix_marker={raw_marker_contexts} split_marker={split_marker_contexts}",
        );
        assert!(
            actual_controls > 0,
            "at least one actual legacy real-definition control"
        );
        // If split_marker_contexts==0, this suite is only ordinary template
        // context control, NOT a qualified hard fragmented-marker witness.
    }
}
