//! Recursive Tree-sitter boundary selection and public chunk construction.

use tree_sitter::Node;

use crate::{language::parser_for, types::Chunk};

use super::{boundary::merge_adjacent, line_boundaries, ChunkBoundary};

const MAX_DEPTH: usize = 500;
const MIN_CHUNK_BYTES: usize = 50;

pub fn chunk_source(
    source: &str,
    file_path: &str,
    language: Option<&str>,
    desired: usize,
) -> Vec<Chunk> {
    if source.trim().is_empty() {
        return Vec::new();
    }
    let parser_language = if language == Some("typescript")
        && std::path::Path::new(file_path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("tsx"))
    {
        Some("tsx")
    } else {
        language
    };
    let boundaries = parser_language
        .and_then(parser_for)
        .and_then(|mut parser| parser.parse(source, None))
        .map(|tree| {
            merge_adjacent(
                split_node(tree.root_node(), desired, 0, language == Some("rust")),
                desired,
            )
        })
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| line_boundaries(source, desired));
    chunks_from_boundaries(source, file_path, language, boundaries, |text| {
        text.bytes().filter(|byte| *byte == b'\n').count()
    })
}

fn chunks_from_boundaries(
    source: &str,
    file_path: &str,
    language: Option<&str>,
    boundaries: Vec<ChunkBoundary>,
    mut count_newlines: impl FnMut(&str) -> usize,
) -> Vec<Chunk> {
    // Both splitters return spans in source order. Carry the line number
    // forward instead of recounting every preceding line for each chunk.
    let mut previous_start = 0;
    let mut start_line = 1;
    boundaries
        .into_iter()
        .filter_map(|boundary| {
            let content = source.get(boundary.start..boundary.end)?.to_owned();
            start_line += count_newlines(&source[previous_start..boundary.start]);
            previous_start = boundary.start;
            let end_line = start_line + content.lines().count().saturating_sub(1);
            Some(Chunk {
                file_path: file_path.to_owned(),
                start_line,
                end_line,
                language: language.map(str::to_owned),
                content,
            })
        })
        .collect()
}

// The Rust grammar can expose comment delimiters without a body child.
// A documented block with an actual doc_comment body retains the existing
// subdivision; a plain block or line comment retains its parent text.
fn rust_comment_requires_parent(node: Node<'_>) -> bool {
    match node.kind() {
        "line_comment" => true,
        "block_comment" => {
            let mut cursor = node.walk();
            let has_doc_body = node
                .children(&mut cursor)
                .any(|child| child.kind() == "doc_comment");
            !has_doc_body
        }
        _ => false,
    }
}

fn split_node(
    node: Node<'_>,
    desired: usize,
    depth: usize,
    preserve_rust_comments: bool,
) -> Vec<ChunkBoundary> {
    if node.child_count() == 0
        || depth > MAX_DEPTH
        || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
        // Retain comment body text as a soft-size leaf where the Rust nodes
        // omit it from their children.
        || (preserve_rust_comments && rust_comment_requires_parent(node))
    {
        return vec![ChunkBoundary {
            start: node.start_byte(),
            end: node.end_byte(),
        }];
    }
    let mut cursor = node.walk();
    let mut children = node.children(&mut cursor).peekable();
    let mut output = Vec::new();
    while let Some(child) = children.next() {
        if child.end_byte().saturating_sub(child.start_byte()) > desired {
            output.extend(split_node(
                child,
                desired,
                depth + 1,
                preserve_rust_comments,
            ));
            continue;
        }
        let start = child.start_byte();
        let mut end = child.end_byte();
        while let Some(next) =
            children.next_if(|next| next.end_byte().saturating_sub(start) <= desired)
        {
            end = next.end_byte();
        }
        output.push(ChunkBoundary { start, end });
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grammar_reference_chunks(
        source: &str,
        path: &str,
        desired: usize,
        grammar: tree_sitter::Language,
        expected_error: bool,
    ) -> Vec<Chunk> {
        let mut parser = tree_sitter::Parser::new();
        parser.set_language(&grammar).unwrap();
        let tree = parser.parse(source, None).unwrap();
        assert_eq!(
            tree.root_node().has_error(),
            expected_error,
            "reference grammar must have the expected parse quality"
        );
        let boundaries = merge_adjacent(split_node(tree.root_node(), desired, 0, false), desired);
        assert!(!boundaries.is_empty());
        chunks_from_boundaries(source, path, Some("typescript"), boundaries, |text| {
            text.bytes().filter(|byte| *byte == b'\n').count()
        })
    }

    fn chunk_projection(chunks: &[Chunk]) -> Vec<(String, usize, usize, Option<String>, String)> {
        chunks
            .iter()
            .map(|chunk| {
                (
                    chunk.file_path.clone(),
                    chunk.start_line,
                    chunk.end_line,
                    chunk.language.clone(),
                    chunk.content.clone(),
                )
            })
            .collect()
    }

    #[test]
    fn ordinary_typescript_paths_keep_typescript_grammar_and_language() {
        // A non-JSX angle bracket type assertion is genuine ordinary TS syntax.
        let source = concat!(
            "export function score(value: unknown) {\n",
            "  const count = <number>value;\n",
            "  const label: string = 'ordinary';\n",
            "  return count + label.length;\n",
            "}\n",
            "export const ordinary = score(7);\n",
        );
        for path in [
            "src/plain.ts",
            "src/PLAIN.TS",
            "src/plain.mts",
            "src/plain.cts",
        ] {
            let language = crate::language::detect_language(std::path::Path::new(path));
            assert_eq!(language, Some("typescript"));
            assert_eq!(
                crate::language::content_type_for_path(std::path::Path::new(path)),
                Some(crate::ContentType::Code)
            );
            for desired in [24, 48, 72, 96, 128] {
                let reference = grammar_reference_chunks(
                    source,
                    path,
                    desired,
                    tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
                    false,
                );
                let actual = chunk_source(source, path, language, desired);
                assert_eq!(
                    chunk_projection(&actual),
                    chunk_projection(&reference),
                    "ordinary TypeScript grammar changed for {path}, desired={desired}"
                );
                assert!(actual
                    .iter()
                    .all(|chunk| chunk.language.as_deref() == language));
            }
        }
    }

    #[test]
    fn valid_tsx_paths_use_tsx_grammar_without_changing_language_metadata() {
        let source = concat!(
            "export function Card(props: { title: string; items: string[] }) {\n",
            "  return (\n",
            "    <section className=\"summary\">\n",
            "      <h1>{props.title}</h1>\n",
            "      <ul>{props.items.map(item => <li key={item}>{item}</li>)}</ul>\n",
            "    </section>\n",
            "  );\n",
            "}\n",
            "export const localValue: number = 7;\n",
        );
        for path in ["src/Card.tsx", "src/Card.TSX"] {
            let language = crate::language::detect_language(std::path::Path::new(path));
            assert_eq!(language, Some("typescript"));
            assert_eq!(
                crate::language::content_type_for_path(std::path::Path::new(path)),
                Some(crate::ContentType::Code)
            );

            // Establish fixture discrimination before asserting the production path.
            let references = [24, 48, 72, 96, 128].map(|desired| {
                let tsx = grammar_reference_chunks(
                    source,
                    path,
                    desired,
                    tree_sitter_typescript::LANGUAGE_TSX.into(),
                    false,
                );
                let plain_ts = grammar_reference_chunks(
                    source,
                    path,
                    desired,
                    tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
                    true,
                );
                (desired, chunk_projection(&tsx), chunk_projection(&plain_ts))
            });
            assert!(
                references.iter().any(|(_, tsx, ts)| tsx != ts),
                "synthetic fixture must materially distinguish the two actual grammar boundaries"
            );
            for (desired, expected, _) in references {
                let actual = chunk_source(source, path, language, desired);
                assert_eq!(
                    chunk_projection(&actual),
                    expected,
                    "valid TSX must use the JSX-aware grammar for {path}, desired={desired}"
                );
                assert!(actual
                    .iter()
                    .all(|chunk| chunk.language.as_deref() == language));
            }
        }
    }

    // Compare traversal strategies under the same comment-retention policy.
    fn split_node_reference(
        node: Node<'_>,
        desired: usize,
        depth: usize,
        rust: bool,
    ) -> Vec<ChunkBoundary> {
        if node.child_count() == 0
            || depth > MAX_DEPTH
            || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
            || (rust && rust_comment_requires_parent(node))
        {
            return vec![ChunkBoundary {
                start: node.start_byte(),
                end: node.end_byte(),
            }];
        }
        let mut cursor = node.walk();
        let children = node.children(&mut cursor).collect::<Vec<_>>();
        let mut output = Vec::new();
        let mut index = 0;
        while index < children.len() {
            let child = children[index];
            index += 1;
            if child.end_byte().saturating_sub(child.start_byte()) > desired {
                output.extend(split_node_reference(child, desired, depth + 1, rust));
                continue;
            }
            let start = child.start_byte();
            let mut end = child.end_byte();
            while index < children.len()
                && children[index].end_byte().saturating_sub(start) <= desired
            {
                end = children[index].end_byte();
                index += 1;
            }
            output.push(ChunkBoundary { start, end });
        }
        output
    }

    fn chunk_source_reference(
        source: &str,
        file_path: &str,
        language: Option<&str>,
        desired: usize,
    ) -> Vec<Chunk> {
        if source.trim().is_empty() {
            return Vec::new();
        }
        let boundaries = language
            .and_then(parser_for)
            .and_then(|mut parser| parser.parse(source, None))
            .map(|tree| {
                merge_adjacent(
                    split_node_reference(tree.root_node(), desired, 0, language == Some("rust")),
                    desired,
                )
            })
            .filter(|items| !items.is_empty())
            .unwrap_or_else(|| line_boundaries(source, desired));
        chunks_from_boundaries(source, file_path, language, boundaries, |text| {
            text.bytes().filter(|byte| *byte == b'\n').count()
        })
    }

    #[test]
    fn streaming_ast_children_preserve_raw_boundaries_and_complete_chunks() {
        let long = "x".repeat(2_100);
        let nested = format!(
            "fn nested() -> i32 {{ {}1{} }}",
            "(".repeat(48),
            ")".repeat(48)
        );
        let rust_large = (0..48).map(|i| format!(
            "fn card_{i}(value: i32) -> i32 {{\n    // 中文 café\n    let next = value + {i};\n    next\n}}\n"
        )).collect::<String>();
        let ts_large = (0..48).map(|i| format!(
            "function card{i}(value: number): number {{\n  const label = '中文 café';\n  return value + {i} + label.length;\n}}\n"
        )).collect::<String>();
        let cases = [
            ("rust-tiny", "rust", "fn one() {}".to_owned(), false),
            ("rust-wide", "rust", rust_large, false),
            ("rust-nested", "rust", nested, false),
            ("rust-long-comment", "rust", format!("// {long}\nfn one() {{}}\n"), false),
            ("rust-malformed", "rust", "fn unfinished( {\n    let item =\n".to_owned(), true),
            ("python", "python", "\n# 中文 café\ndef card(value):\n    if value:\n        return value + 1\n    return 0\n\n".repeat(12), false),
            ("python-malformed", "python", "def unfinished(:\n    return\n".to_owned(), true),
            ("javascript", "javascript", "function card(value) {\n    const label = '中文 café';\n    return value + label.length;\n}\n".repeat(14), false),
            ("typescript-wide", "typescript", ts_large, false),
            ("typescript-malformed", "typescript", "function unfinished(value: number { return value +\n".to_owned(), true),
            ("go", "go", "package cards\n\nfunc Card(value int) int {\n    // 中文 café\n    return value + 1\n}\n".to_owned(), false),
            ("java", "java", "class Cards {\n    static int card(int value) {\n        String label = \"中文 café\";\n        return value + label.length();\n    }\n}\n".to_owned(), false),
            ("c", "c", "/* 中文 café */\nint card(int value) {\n    return value + 1;\n}\n".to_owned(), false),
            ("cpp", "cpp", "/* 中文 café */\nint card(int value) {\n    return value + 1;\n}\n".to_owned(), false),
            ("rust-crlf", "rust", "\r\n// 中文 😀\r\nfn card() {\r\n    let label = \"café\";\r\n}\r\n\r\n".to_owned(), false),
            ("typescript-long-string", "typescript", format!("const label = '{long}';\nfunction card() {{ return label; }}\n"), false),
        ];
        fn oversize_leaf<'tree>(node: Node<'tree>, desired: usize) -> Option<Node<'tree>> {
            if node.child_count() == 0
                && node.end_byte().saturating_sub(node.start_byte()) > desired
            {
                return Some(node);
            }
            let mut cursor = node.walk();
            let found = node
                .children(&mut cursor)
                .find_map(|child| oversize_leaf(child, desired));
            found
        }
        let desired_sizes = [0, 1, 18, 49, 50, 51, 128, 750, 1_024, 4_096];
        let mut compared = 0_usize;
        let mut saw_long_allowed = false;
        let mut raw_boundaries = 0_usize;
        let mut chunks_compared = 0_usize;
        for (name, lang, source, expected_error) in cases {
            let tree = parser_for(lang)
                .expect("bundled parser")
                .parse(&source, None)
                .expect("synthetic parse");
            let root = tree.root_node();
            assert_eq!(
                root.has_error(),
                expected_error,
                "fixture parse state {name}"
            );
            assert!(
                root.child_count() > 0,
                "fixture is a parsed structure {name}"
            );
            for desired in desired_sizes {
                let old = split_node_reference(root, desired, 0, lang == "rust");
                let current = split_node(root, desired, 0, lang == "rust");
                assert_eq!(
                    current, old,
                    "ordered raw boundaries: {name} desired={desired}"
                );
                raw_boundaries += current.len();
                let witness = if name == "typescript-long-string" && desired == 750 {
                    let leaf = oversize_leaf(root, desired).expect("actual oversized AST leaf");
                    let (start, end) = (leaf.start_byte(), leaf.end_byte());
                    assert_eq!(leaf.kind(), "string_fragment");
                    assert_eq!(&source[start..end], long.as_str());
                    assert!(current.iter().any(|b| b.start <= start && end <= b.end));
                    println!(
                        "actual long leaf kind={} span={start}..{end} len={} raw_boundaries={:?}",
                        leaf.kind(),
                        end - start,
                        current
                            .iter()
                            .map(|b| (b.start, b.end, b.end - b.start))
                            .collect::<Vec<_>>()
                    );
                    Some((start, end))
                } else {
                    None
                };
                let old = merge_adjacent(old, desired);
                let current = merge_adjacent(current, desired);
                assert_eq!(current, old, "merged boundaries: {name} desired={desired}");
                if let Some((start, end)) = witness {
                    assert!(current.iter().any(|b| b.start <= start && end <= b.end));
                    println!(
                        "actual long leaf merged_boundaries={:?}",
                        current
                            .iter()
                            .map(|b| (b.start, b.end, b.end - b.start))
                            .collect::<Vec<_>>()
                    );
                }
                let path = "synthetic/cards.txt";
                let expected = chunks_from_boundaries(&source, path, Some(lang), old, |text| {
                    text.bytes().filter(|byte| *byte == b'\n').count()
                });
                let actual = chunks_from_boundaries(&source, path, Some(lang), current, |text| {
                    text.bytes().filter(|byte| *byte == b'\n').count()
                });
                assert_eq!(
                    actual, expected,
                    "same-tree complete Chunk fields: {name} desired={desired}"
                );
                let real_old = chunk_source_reference(&source, path, Some(lang), desired);
                let real_current = chunk_source(&source, path, Some(lang), desired);
                assert_eq!(
                    real_current, real_old,
                    "actual chunk_source: {name} desired={desired}"
                );
                assert_eq!(
                    actual, real_current,
                    "same-tree/public result: {name} desired={desired}"
                );
                if let Some((start, end)) = witness {
                    let leaf_text = &source[start..end];
                    println!(
                        "actual long leaf Chunk lengths={:?}",
                        actual
                            .iter()
                            .map(|chunk| chunk.content.len())
                            .collect::<Vec<_>>()
                    );
                    saw_long_allowed = actual.iter().any(|chunk| {
                        chunk.content.len() > desired && chunk.content.contains(leaf_text)
                    });
                }
                chunks_compared += actual.len();
                compared += 1;
            }
        }
        assert_eq!(compared, 160);
        assert!(
            saw_long_allowed,
            "the existing soft size target retains a long leaf"
        );
        for (name, language, source) in [
            ("empty", Some("rust"), ""),
            ("whitespace", Some("typescript"), " \r\n\t\n"),
            (
                "unsupported",
                Some("no-bundled-grammar"),
                "\n中文 café\nalpha beta\n",
            ),
            ("no grammar", None, "first\n\nsecond\r\nlast"),
        ] {
            for desired in [1, 50, 750] {
                assert_eq!(
                    chunk_source(source, "synthetic/notes.txt", language, desired),
                    chunk_source_reference(source, "synthetic/notes.txt", language, desired),
                    "fallback/empty {name} desired={desired}"
                );
            }
        }
        println!("actual same-tree and public chunk A/B cases={compared} raw_boundaries={raw_boundaries} merged_chunks={chunks_compared} fallback_controls=12");
    }

    #[test]
    #[ignore = "paired local optimized AST-boundary stage timing; run explicitly"]
    fn streaming_ast_children_paired_benchmark() {
        use std::{hint::black_box, time::Instant};
        fn repeated_rust(n: usize) -> String {
            (0..n).map(|i| format!(
                "fn card_{i}(value: i32) -> i32 {{\n    // ordinary card calculation\n    let next = value + {i};\n    next\n}}\n"
            )).collect()
        }
        fn same_body(n: usize) -> String {
            format!(
                "fn cards() -> i32 {{\n    let mut count = 0;\n{}    count\n}}\n",
                (0..n)
                    .map(|i| format!("    count += {i};\n"))
                    .collect::<String>()
            )
        }
        fn removed_buffers(
            node: Node<'_>,
            desired: usize,
            depth: usize,
            rust: bool,
        ) -> (usize, usize) {
            if node.child_count() == 0
                || depth > MAX_DEPTH
                || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
                || (rust && rust_comment_requires_parent(node))
            {
                return (0, 0);
            }
            // Every oversized child is visited independently in the splitter.
            // A child absorbed into a grouped range cannot itself be oversized.
            let mut cursor = node.walk();
            let mut result = (1_usize, node.child_count());
            for child in node.children(&mut cursor) {
                if child.end_byte().saturating_sub(child.start_byte()) > desired {
                    let sub = removed_buffers(child, desired, depth + 1, rust);
                    result.0 += sub.0;
                    result.1 += sub.1;
                }
            }
            result
        }
        fn timed(
            node: Node<'_>,
            desired: usize,
            iterations: usize,
            reference: bool,
            rust: bool,
        ) -> u128 {
            let start = Instant::now();
            if reference {
                for _ in 0..iterations {
                    black_box(merge_adjacent(
                        split_node_reference(black_box(node), desired, 0, rust),
                        desired,
                    ));
                }
            } else {
                for _ in 0..iterations {
                    black_box(merge_adjacent(
                        split_node(black_box(node), desired, 0, rust),
                        desired,
                    ));
                }
            }
            start.elapsed().as_nanos()
        }
        let fixtures = [
            ("tiny-leaf-control", "rust", "fn one() {}".to_owned(), 750, false),
            ("small-rust-default", "rust", repeated_rust(1), 750, false),
            ("ordinary-rust-default", "rust", repeated_rust(12), 750, false),
            ("ordinary-ts-default", "typescript", "function card(value: number): number {\n  const label = '中文 café';\n  return value + label.length;\n}\n".repeat(12), 750, false),
            ("ordinary-python-default", "python", "# ordinary card\ndef card(value):\n    if value:\n        return value + 1\n    return 0\n\n".repeat(12), 750, false),
            ("wide-rust-default", "rust", repeated_rust(256), 750, false),
            ("big-body-default", "rust", same_body(512), 750, false),
            ("wide-rust-small-target", "rust", repeated_rust(128), 64, false),
            ("malformed-default", "rust", format!("{}fn unfinished( {{\n    let item =\n", repeated_rust(63)), 750, true),
            ("long-comment-control", "rust", format!("// {}", "x".repeat(4096)), 750, false),
        ];
        for (name, lang, source, desired, expected_error) in fixtures {
            // Actual same parsed tree; parsing, source generation, equality checks and
            // structural count all excluded from the measured boundary stage.
            let tree = parser_for(lang)
                .expect("bundled parser")
                .parse(&source, None)
                .expect("parse");
            let node = tree.root_node();
            assert_eq!(node.has_error(), expected_error, "{name} parse control");
            let old = split_node_reference(node, desired, 0, lang == "rust");
            let current = split_node(node, desired, 0, lang == "rust");
            assert_eq!(current, old, "{name} raw");
            assert_eq!(
                merge_adjacent(current, desired),
                merge_adjacent(old.clone(), desired),
                "{name} merged"
            );
            let (buffers, child_slots) = removed_buffers(node, desired, 0, lang == "rust");
            let iterations = (320_000 / child_slots.max(1)).clamp(200, 70_000);
            black_box(timed(node, desired, 4, true, lang == "rust"));
            black_box(timed(node, desired, 4, false, lang == "rust"));
            let mut old_ns = Vec::new();
            let mut new_ns = Vec::new();
            let mut ratios = Vec::new();
            for round in 0..9 {
                let (a, b) = if round % 2 == 0 {
                    (
                        timed(node, desired, iterations, true, lang == "rust"),
                        timed(node, desired, iterations, false, lang == "rust"),
                    )
                } else {
                    let b = timed(node, desired, iterations, false, lang == "rust");
                    let a = timed(node, desired, iterations, true, lang == "rust");
                    (a, b)
                };
                old_ns.push(a);
                new_ns.push(b);
                ratios.push(b as f64 / a.max(1) as f64);
            }
            let paired = ratios.clone();
            ratios.sort_by(f64::total_cmp);
            println!("{name} source_bytes={} desired={desired} iters={iterations} raw_boundaries={} temporary_child_vectors={buffers}->0 child_slots={child_slots}->0 old_ns={old_ns:?} new_ns={new_ns:?} pairs={paired:?} median_ratio={:.6}",
                source.len(), old.len(), ratios[4]);
        }
    }

    fn rust_comment_search_sources() -> [(String, String); 2] {
        // Both files have the same legitimate large-comment shape and a small
        // real function. Constant embeddings cannot favor one by semantics.
        let ordinary_words = "ordinary card notes ".repeat(60);
        [
            (
                "src/a.rs".into(),
                format!("// silver meadow {ordinary_words}中文 café golden morning\nfn decoy_card() {{}}\n"),
            ),
            (
                "src/z.rs".into(),
                format!("// amber orchard {ordinary_words}中文 café saffron lantern\nfn target_card() {{}}\n"),
            ),
        ]
    }

    #[test]
    fn rust_long_line_comment_keeps_actual_ordinary_source_text() {
        let sources = rust_comment_search_sources();
        let (path, source) = &sources[1];
        let tree = parser_for("rust")
            .expect("bundled Rust grammar")
            .parse(source, None)
            .expect("virtual ordinary Rust source");
        assert!(
            !tree.root_node().has_error(),
            "valid Rust comment and function"
        );
        let root = tree.root_node();
        let mut cursor = root.walk();
        let comment = root
            .named_children(&mut cursor)
            .find(|node| node.kind() == "line_comment")
            .expect("actual line_comment");
        let text = comment.utf8_text(source.as_bytes()).unwrap();
        assert!(
            text.contains("amber orchard")
                && text.contains("saffron lantern")
                && text.contains("中文 café")
                && text.len() > 750
        );
        let mut children = comment.walk();
        let child_spans = comment
            .children(&mut children)
            .map(|n| (n.kind().to_owned(), n.start_byte(), n.end_byte()))
            .collect::<Vec<_>>();
        assert!(
            !child_spans.is_empty(),
            "actual parser exposes comment subdivision"
        );
        assert!(
            child_spans.iter().map(|(_, _, end)| *end).max().unwrap() < comment.end_byte(),
            "qualify genuine non-child-covered ordinary comment text"
        );

        let chunks = chunk_source(source, path, Some("rust"), 750);
        let geometry = chunks
            .iter()
            .map(|c| (c.start_line, c.end_line, c.content.len()))
            .collect::<Vec<_>>();
        let entire_comment = chunks
            .iter()
            .any(|chunk| chunk.start_line == 1 && chunk.end_line == 1 && chunk.content == text);
        let actual_terms = chunks
            .iter()
            .map(|chunk| crate::index::lexical_document(&chunk.content))
            .collect::<Vec<_>>();
        let terms_retained = ["amber", "orchard", "saffron", "lantern"]
            .iter()
            .all(|wanted| {
                actual_terms.iter().any(|doc| {
                    doc.terms
                        .iter()
                        .any(|term| term.term.as_str() == *wanted && term.frequency > 0)
                })
            });
        let genuine_code = crate::index::extract_definitions(&chunks)
            .iter()
            .any(|definition| definition.symbol == "target_card" && definition.implementation);
        assert!(genuine_code, "neighbor real function remains searchable");
        assert!(chunks
            .iter()
            .any(|c| c.start_line == 2 && c.content.contains("fn target_card()")));

        // Positive controls: ordinary short Rust comment, ordinary Rust code,
        // and the existing non-Rust long unbroken string behavior.
        let short = "// amber orchard\nfn short_card() {}\n";
        let short_chunks = chunk_source(short, "src/short.rs", Some("rust"), 750);
        assert!(short_chunks
            .iter()
            .any(|c| c.content.contains("amber orchard")));
        assert!(crate::index::extract_definitions(&short_chunks)
            .iter()
            .any(|d| d.symbol == "short_card" && d.implementation));
        let long_ts = format!("const label = 'amber orchard {}saffron lantern';\nfunction shortCard() {{ return label; }}\n",
            "ordinary card notes ".repeat(60));
        let ts_tree = parser_for("typescript")
            .expect("TS parser")
            .parse(&long_ts, None)
            .expect("virtual TS source");
        assert!(
            !ts_tree.root_node().has_error(),
            "valid TS long string control"
        );
        let ts_chunks = chunk_source(&long_ts, "src/short.ts", Some("typescript"), 750);
        assert!(
            ts_chunks.iter().any(|c| c.content.contains("amber orchard")
                && c.content.contains("saffron lantern")
                && c.content.len() > 750),
            "existing other-language long leaf behavior retained"
        );
        eprintln!("ordinary Rust comment AST span={:?} child_spans={child_spans:?} chunks={geometry:?} entire={entire_comment} terms={terms_retained} code={genuine_code}",
            (comment.start_byte(),comment.end_byte()));
        assert!(
            entire_comment && terms_retained,
            "actual long Rust documentation text must not be replaced by the comment delimiter"
        );
    }

    #[test]
    fn rust_long_line_comment_is_ordinary_lexical_evidence_in_both_snapshot_entries() {
        use crate::source::SnapshotFile;
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc,
        };

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str {
                "ordinary-rust-comment-text-fixture"
            }
            fn dimensions(&self) -> usize {
                2
            }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
            }
        }
        let sources = rust_comment_search_sources();
        for (path, source) in &sources {
            let tree = parser_for("rust").unwrap().parse(source, None).unwrap();
            assert!(
                !tree.root_node().has_error(),
                "valid virtual source: {path}"
            );
        }
        let files = sources.map(|(path, source)| SnapshotFile {
            relative_path: path,
            bytes: source.into_bytes(),
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-rust-comment-cache"),
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let prepared = engine.prepare_snapshot(&files, None).unwrap();
        assert_eq!(
            calls.load(Ordering::SeqCst),
            2,
            "one virtual source encode per file"
        );
        let target = prepared
            .files
            .iter()
            .find(|f| f.path == "src/z.rs")
            .unwrap();
        let target_docs = target
            .lexical_documents
            .iter()
            .map(|d| {
                d.terms
                    .iter()
                    .map(|t| (t.term.clone(), t.frequency))
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        let target_terms = ["amber", "orchard", "saffron", "lantern"]
            .iter()
            .all(|word| {
                target_docs.iter().any(|doc| {
                    doc.iter()
                        .any(|(term, freq)| term.as_str() == *word && *freq > 0)
                })
            });
        let decoy = prepared
            .files
            .iter()
            .find(|f| f.path == "src/a.rs")
            .unwrap();
        assert_eq!(
            target.chunks.len(),
            decoy.chunks.len(),
            "equal-count virtual semantic file-coherence control"
        );
        assert!(
            prepared
                .files
                .iter()
                .all(|f| f.vectors.chunks_exact(2).all(|v| v == [127, 0])),
            "actual equal-direction vector control"
        );
        assert!(
            target.definitions.iter().any(|d| d.symbol == "target_card"),
            "genuine adjacent code remains indexed"
        );
        let persisted = serde_json::to_string(&prepared).unwrap();
        let loaded =
            crate::index::LoadedIndex::from_snapshot(serde_json::from_str(&persisted).unwrap())
                .unwrap();
        assert!(loaded.validate().is_ok());
        let mut observed = Vec::new();
        for phrase in ["amber orchard", "saffron lantern"] {
            let bm25 = loaded.bm25.search(phrase, 10);
            let bm25_hits = bm25
                .iter()
                .map(|m| {
                    (
                        loaded.chunks[m.document].file_path.clone(),
                        m.score,
                        m.coverage,
                    )
                })
                .collect::<Vec<_>>();
            let bm25_ok = !bm25.is_empty()
                && bm25.iter().all(|m| {
                    loaded.chunks[m.document].file_path == "src/z.rs" && m.coverage > 0.99
                });
            let request = |k| {
                let mut req = SearchRequest::new(phrase, "unused-virtual-repo");
                req.top_k = k;
                req.max_snippet_lines = None;
                req
            };
            for k in [1, 2] {
                let n = calls.load(Ordering::SeqCst);
                let fresh = engine
                    .search_snapshot(request(k), &files, &AtomicBool::new(false))
                    .unwrap();
                assert_eq!(
                    calls.load(Ordering::SeqCst) - n,
                    3,
                    "two virtual files and one ordinary query encoded"
                );
                let n = calls.load(Ordering::SeqCst);
                let roundtrip = engine
                    .search_prepared_snapshot(
                        request(k),
                        serde_json::from_str(&persisted).unwrap(),
                        &files,
                    )
                    .unwrap();
                assert_eq!(
                    calls.load(Ordering::SeqCst) - n,
                    1,
                    "only ordinary query encoded after virtual JSON roundtrip"
                );
                let top_ok = |r: &crate::SearchResponse| {
                    r.results.first().is_some_and(|h| {
                        h.file_path == "src/z.rs"
                            && h.start_line == 1
                            && h.end_line == 1
                            && h.content
                                .as_deref()
                                .is_some_and(|text| text.contains(phrase))
                    })
                };
                let summary = |r: &crate::SearchResponse| {
                    r.results
                        .iter()
                        .map(|h| {
                            (
                                h.file_path.clone(),
                                h.start_line,
                                h.end_line,
                                h.score,
                                h.content.as_ref().is_some_and(|text| text.contains(phrase)),
                            )
                        })
                        .collect::<Vec<_>>()
                };
                observed.push((
                    phrase,
                    k,
                    bm25_hits.clone(),
                    bm25_ok,
                    summary(&fresh),
                    summary(&roundtrip),
                    top_ok(&fresh),
                    top_ok(&roundtrip),
                ));
            }
        }
        eprintln!("ordinary Rust long-comment lexical evidence: persisted_terms={target_terms} observed={observed:?}");
        assert!(target_terms && observed.iter().all(|(_,_,_,bm25_ok,_,_,a,b)| *bm25_ok && *a && *b),
            "ordinary documentation terms must survive lexical indexing and both actual search entries");
    }

    fn rust_block_comment_search_sources() -> [(String, String); 2] {
        let notes = "ordinary card notes ".repeat(60);
        [
            ("src/a.rs".into(), format!(
                "/*\nsilver meadow\n{notes}\n中文 café\ngolden morning\n*/\nfn decoy_card() {{}}\n"
            )),
            ("src/z.rs".into(), format!(
                "/*\namber orchard\n{notes}\n中文 café\nsaffron lantern\n*/\nfn target_card() {{}}\n"
            )),
        ]
    }

    #[test]
    fn rust_long_block_comment_keeps_ordinary_multiline_evidence() {
        let sources = rust_block_comment_search_sources();
        let notes = "ordinary card notes ".repeat(60);
        let doc = format!("/**\n * amber orchard\n * {notes}\n * 中文 café\n * saffron lantern\n */\nfn doc_card() {{}}\n");
        let mut observed = Vec::new();
        for (case, path, source, symbol) in [
            (
                "plain",
                sources[1].0.as_str(),
                sources[1].1.as_str(),
                "target_card",
            ),
            ("outer-doc", "src/doc.rs", doc.as_str(), "doc_card"),
        ] {
            let tree = parser_for("rust")
                .expect("Rust parser")
                .parse(source, None)
                .expect("fictional block-comment source");
            assert!(!tree.root_node().has_error(), "valid source {case}");
            let root = tree.root_node();
            let mut cursor = root.walk();
            let comment = root
                .named_children(&mut cursor)
                .find(|node| node.kind() == "block_comment")
                .expect("actual Rust block_comment syntax");
            let text = comment.utf8_text(source.as_bytes()).unwrap();
            assert!(
                text.len() > 750
                    && text.contains("中文 café")
                    && text.contains("amber orchard")
                    && text.contains("saffron lantern")
            );
            let mut child_cursor = comment.walk();
            let child_spans = comment
                .children(&mut child_cursor)
                .map(|n| (n.kind().to_owned(), n.start_byte(), n.end_byte()))
                .collect::<Vec<_>>();
            // Record phrase coverage, not merely trailing uncovered bytes.
            let phrase_child_coverage = ["amber orchard", "saffron lantern"].map(|phrase| {
                let start = source.find(phrase).expect("actual unique phrase");
                let end = start + phrase.len();
                (
                    phrase,
                    start,
                    end,
                    child_spans.iter().any(|(_, a, b)| *a <= start && end <= *b),
                )
            });
            let chunks = chunk_source(source, path, Some("rust"), 750);
            let geometry = chunks
                .iter()
                .map(|c| (c.start_line, c.end_line, c.content.len()))
                .collect::<Vec<_>>();
            if case == "outer-doc" {
                // This AST already exposes its body; preserve its original
                // subdivision and byte-identical chunks.
                assert_eq!(geometry, vec![(1, 1, 3), (1, 6, 1258), (6, 7, 19)]);
                assert_eq!(
                    chunks
                        .iter()
                        .map(|c| c.content.as_str())
                        .collect::<Vec<_>>(),
                    vec![&source[0..3], &source[3..1261], &source[1261..1280]]
                );
            }
            let docs = chunks
                .iter()
                .map(|c| crate::index::lexical_document(&c.content))
                .collect::<Vec<_>>();
            let terms = ["amber", "orchard", "saffron", "lantern"].map(|word| {
                (
                    word,
                    docs.iter().any(|d| {
                        d.terms
                            .iter()
                            .any(|t| t.term.as_str() == word && t.frequency > 0)
                    }),
                )
            });
            let phrase_chunks =
                [("amber orchard", 2), ("saffron lantern", 5)].map(|(phrase, line)| {
                    (
                        phrase,
                        chunks.iter().any(|c| {
                            c.start_line <= line && line <= c.end_line && c.content.contains(phrase)
                        }),
                    )
                });
            let full_parent = chunks
                .iter()
                .any(|c| c.start_line == 1 && c.end_line == 6 && c.content == text);
            let unicode = chunks
                .iter()
                .any(|c| c.start_line <= 4 && c.end_line >= 4 && c.content.contains("中文 café"));
            assert!(
                crate::index::extract_definitions(&chunks)
                    .iter()
                    .any(|d| d.symbol == symbol && d.implementation),
                "neighbor ordinary function {case}"
            );
            assert!(chunks.iter().any(|c| c.start_line <= 7
                && c.end_line >= 7
                && c.content.contains(&format!("fn {symbol}()"))));
            eprintln!("Rust block-comment case={case} parent={:?} child_spans={child_spans:?} phrase_child_coverage={phrase_child_coverage:?} chunks={geometry:?} terms={terms:?} phrase_chunks={phrase_chunks:?} full_parent={full_parent} unicode={unicode}",
                (comment.start_byte(),comment.end_byte()));
            // Full-parent alone is not a RED. A split preserving evidence is fine.
            observed.push((
                case,
                terms.iter().all(|(_, v)| *v),
                phrase_chunks.iter().all(|(_, v)| *v),
                unicode,
                full_parent,
            ));
        }
        let short = "/* amber orchard */\nfn short_card() {}\n";
        let short_chunks = chunk_source(short, "src/short.rs", Some("rust"), 750);
        assert!(short_chunks
            .iter()
            .any(|c| c.content.contains("amber orchard")));
        assert!(crate::index::extract_definitions(&short_chunks)
            .iter()
            .any(|d| d.symbol == "short_card" && d.implementation));
        let line =
            format!("// amber orchard {notes}中文 café saffron lantern\nfn line_card() {{}}\n");
        assert!(
            chunk_source(&line, "src/line.rs", Some("rust"), 750)
                .iter()
                .any(|c| c.start_line == 1
                    && c.end_line == 1
                    && c.content.contains("amber orchard")
                    && c.content.contains("saffron lantern")
                    && c.content.contains("中文 café")),
            "#630 already-correct line comment control"
        );
        let ts = format!("const value = 'amber orchard {notes}saffron lantern';\n");
        let tree = parser_for("typescript").unwrap().parse(&ts, None).unwrap();
        assert!(!tree.root_node().has_error());
        assert!(
            chunk_source(&ts, "src/line.ts", Some("typescript"), 750)
                .iter()
                .any(|c| c.content.contains("amber orchard")
                    && c.content.contains("saffron lantern")
                    && c.content.len() > 750),
            "unrelated grammar long leaf control"
        );
        eprintln!("Rust block-comment direct observations={observed:?}");
        assert!(observed.iter().all(|(_,terms,phrases,unicode,_)|
            *terms && *phrases && *unicode),
            "legitimate block documentation must retain original ordinary words and matched line ranges");
    }

    #[test]
    fn rust_long_nested_plain_comment_retains_the_outer_body() {
        let source = format!(
            "/* amber orchard {}/* nested ordinary note */\n中文 café saffron lantern */\nfn nested_card() {{}}\n",
            "ordinary card notes ".repeat(60),
        );
        let tree = parser_for("rust").unwrap().parse(&source, None).unwrap();
        assert!(!tree.root_node().has_error());
        let root = tree.root_node();
        let mut cursor = root.walk();
        let comment = root
            .named_children(&mut cursor)
            .find(|n| n.kind() == "block_comment")
            .unwrap();
        let text = comment.utf8_text(source.as_bytes()).unwrap();
        assert!(text.len() > 750);
        let mut cursor = comment.walk();
        let kinds = comment
            .children(&mut cursor)
            .map(|n| n.kind())
            .collect::<Vec<_>>();
        assert!(!kinds.contains(&"doc_comment"));
        assert!(text.contains("/* nested ordinary note */"));
        eprintln!("ordinary nested block children={kinds:?}");
        let chunks = chunk_source(&source, "src/nested.rs", Some("rust"), 750);
        assert!(chunks
            .iter()
            .any(|c| c.start_line == 1 && c.end_line == 2 && c.content == text));
        assert!(chunks
            .iter()
            .any(|c| c.start_line == 3 && c.content.contains("fn nested_card()")));
    }

    #[test]
    fn rust_long_plain_block_comment_is_lexical_evidence_in_both_snapshot_entries() {
        use crate::source::SnapshotFile;
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use std::sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Arc,
        };

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str {
                "ordinary-rust-block-comment-fixture"
            }
            fn dimensions(&self) -> usize {
                2
            }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
            }
        }
        let sources = rust_block_comment_search_sources();
        for (path, source) in &sources {
            let tree = parser_for("rust").unwrap().parse(source, None).unwrap();
            assert!(
                !tree.root_node().has_error(),
                "valid ordinary source: {path}"
            );
        }
        let files = sources.map(|(path, source)| SnapshotFile {
            relative_path: path,
            bytes: source.into_bytes(),
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-rust-block-comment-cache"),
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let prepared = engine.prepare_snapshot(&files, None).unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2, "actual toy source batches");
        let target = prepared
            .files
            .iter()
            .find(|f| f.path == "src/z.rs")
            .unwrap();
        let decoy = prepared
            .files
            .iter()
            .find(|f| f.path == "src/a.rs")
            .unwrap();
        assert_eq!(
            target.chunks.len(),
            decoy.chunks.len(),
            "equal-count ordinary semantic control"
        );
        assert!(
            prepared
                .files
                .iter()
                .all(|f| f.vectors.chunks_exact(2).all(|v| v == [127, 0])),
            "equal actual toy vectors"
        );
        let target_terms = ["amber", "orchard", "saffron", "lantern"].map(|word| {
            (
                word,
                target.lexical_documents.iter().any(|d| {
                    d.terms
                        .iter()
                        .any(|t| t.term.as_str() == word && t.frequency > 0)
                }),
            )
        });
        assert!(target.definitions.iter().any(|d| d.symbol == "target_card"));
        let persisted = serde_json::to_string(&prepared).unwrap();
        let loaded =
            crate::index::LoadedIndex::from_snapshot(serde_json::from_str(&persisted).unwrap())
                .unwrap();
        assert!(loaded.validate().is_ok());
        let mut observed = Vec::new();
        for (phrase, line) in [("amber orchard", 2), ("saffron lantern", 5)] {
            let bm25 = loaded.bm25.search(phrase, 10);
            let bm25_hits = bm25
                .iter()
                .map(|m| {
                    (
                        loaded.chunks[m.document].file_path.clone(),
                        m.score,
                        m.coverage,
                    )
                })
                .collect::<Vec<_>>();
            let bm25_ok = !bm25.is_empty()
                && bm25.iter().all(|m| {
                    loaded.chunks[m.document].file_path == "src/z.rs" && m.coverage > 0.99
                });
            let request = |k| {
                let mut req = SearchRequest::new(phrase, "unused-virtual-repo");
                req.top_k = k;
                req.max_snippet_lines = None;
                req
            };
            for k in [1, 2] {
                let before = calls.load(Ordering::SeqCst);
                let fresh = engine
                    .search_snapshot(request(k), &files, &AtomicBool::new(false))
                    .unwrap();
                assert_eq!(
                    calls.load(Ordering::SeqCst) - before,
                    3,
                    "source and query toy batches"
                );
                let before = calls.load(Ordering::SeqCst);
                let roundtrip = engine
                    .search_prepared_snapshot(
                        request(k),
                        serde_json::from_str(&persisted).unwrap(),
                        &files,
                    )
                    .unwrap();
                assert_eq!(
                    calls.load(Ordering::SeqCst) - before,
                    1,
                    "prepared only query toy batch"
                );
                let top_ok = |r: &crate::SearchResponse| {
                    r.results.first().is_some_and(|h| {
                        h.file_path == "src/z.rs"
                            && h.start_line <= line
                            && line <= h.end_line
                            && h.content
                                .as_deref()
                                .is_some_and(|text| text.contains(phrase))
                    })
                };
                let summary = |r: &crate::SearchResponse| {
                    r.results
                        .iter()
                        .map(|h| {
                            (
                                h.file_path.clone(),
                                h.start_line,
                                h.end_line,
                                h.score,
                                h.content.as_ref().is_some_and(|text| text.contains(phrase)),
                            )
                        })
                        .collect::<Vec<_>>()
                };
                observed.push((
                    phrase,
                    k,
                    bm25_hits.clone(),
                    bm25_ok,
                    summary(&fresh),
                    summary(&roundtrip),
                    top_ok(&fresh),
                    top_ok(&roundtrip),
                ));
            }
        }
        eprintln!("ordinary Rust block-comment actual evidence: target_terms={target_terms:?} observed={observed:?}");
        assert!(
            target_terms.iter().all(|(_, present)| *present)
                && observed
                    .iter()
                    .all(|(_, _, _, bm25, _, _, fresh, prepared)| *bm25 && *fresh && *prepared),
            "ordinary block documentation terms must survive lexical index and both search entries"
        );
    }

    #[test]
    fn rust_chunks_keep_paths_lines_and_source_text() {
        let source =
            "fn first() {\n    println!(\"one\");\n}\n\nfn second() {\n    println!(\"two\");\n}\n";
        let chunks = chunk_source(source, "src/lib.rs", Some("rust"), 48);
        assert!(chunks.len() >= 2);
        assert_eq!(chunks[0].file_path, "src/lib.rs");
        assert_eq!(chunks[0].start_line, 1);
        assert!(chunks.iter().any(|chunk| chunk.content.contains("second")));
        assert!(chunks.iter().all(|chunk| !chunk.content.is_empty()));
    }

    #[test]
    fn unsupported_languages_fall_back_to_line_chunks() {
        let source = "alpha beta gamma\ndelta epsilon\nzeta eta theta\n";
        let chunks = chunk_source(source, "notes.unknown", None, 24);
        assert!(chunks.len() >= 2);
        assert_eq!(chunks[0].start_line, 1);
        assert_eq!(chunks.last().unwrap().end_line, 3);
    }

    #[test]
    fn locating_chunk_starts_scans_each_source_byte_at_most_once() {
        let line = "sample\n";
        let source = line.repeat(256);
        let boundaries = line_boundaries(&source, line.len());
        let mut scanned = 0;
        let chunks = chunks_from_boundaries(&source, "guide.md", None, boundaries, |span| {
            scanned += span.len();
            span.bytes().filter(|byte| *byte == b'\n').count()
        });
        assert_eq!(chunks.len(), 256);
        assert_eq!(chunks.last().unwrap().start_line, 256);
        assert!(
            (source.len() - line.len()..=source.len()).contains(&scanned),
            "scanned {scanned} bytes to locate chunk starts in {} bytes of source",
            source.len(),
        );
    }

    #[test]
    fn line_numbers_follow_source_offsets_across_chunks_and_gaps() {
        for newline in ["\n", "\r\n"] {
            for (file, language, lines) in [
                (
                    "src/lib.rs",
                    Some("rust"),
                    &[
                        "fn first() {",
                        "    let label = \"中文\";",
                        "}",
                        "",
                        "",
                        "",
                        "fn second() {",
                        "    let label = \"café\";",
                        "}",
                    ][..],
                ),
                (
                    "guide.md",
                    None,
                    &["", "第一段", "", "café", "", "末尾"][..],
                ),
            ] {
                for final_newline in ["", newline] {
                    let source = format!("{}{final_newline}", lines.join(newline));
                    let chunks = chunk_source(&source, file, language, 18);
                    assert!(chunks.len() >= 2);
                    let mut cursor = 0;
                    for chunk in chunks {
                        let start = cursor + source[cursor..].find(&chunk.content).unwrap();
                        let end = start + chunk.content.len();
                        let expected_start = 1 + source[..start].matches('\n').count();
                        let expected_end =
                            expected_start + source[start..end].lines().count().saturating_sub(1);
                        assert_eq!(
                            (chunk.start_line, chunk.end_line),
                            (expected_start, expected_end)
                        );
                        cursor = end;
                    }
                }
            }
        }
        for source in ["", "\n\r\n", " \t"] {
            assert!(chunk_source(source, "empty.md", None, 18).is_empty());
        }
    }

    #[test]
    fn multibyte_character_at_a_chunk_boundary_does_not_panic() {
        let source = "// 中文说明。";
        let chunks = chunk_source(source, "src/lib.rs", Some("rust"), 750);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].content, source);
        assert_eq!(chunks[0].start_line, 1);
        assert_eq!(chunks[0].end_line, 1);
    }
}
