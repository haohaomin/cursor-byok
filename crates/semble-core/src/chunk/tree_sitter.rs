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
    let boundaries = language
        .and_then(parser_for)
        .and_then(|mut parser| parser.parse(source, None))
        .map(|tree| merge_adjacent(split_node(tree.root_node(), desired, 0), desired))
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

fn split_node(node: Node<'_>, desired: usize, depth: usize) -> Vec<ChunkBoundary> {
    if node.child_count() == 0
        || depth > MAX_DEPTH
        || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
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
            output.extend(split_node(child, desired, depth + 1));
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

    fn split_node_reference(node: Node<'_>, desired: usize, depth: usize) -> Vec<ChunkBoundary> {
        if node.child_count() == 0
            || depth > MAX_DEPTH
            || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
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
                output.extend(split_node_reference(child, desired, depth + 1));
                continue;
            }
            let start = child.start_byte();
            let mut end = child.end_byte();
            while index < children.len() && children[index].end_byte().saturating_sub(start) <= desired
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
            .map(|tree| merge_adjacent(split_node_reference(tree.root_node(), desired, 0), desired))
            .filter(|items| !items.is_empty())
            .unwrap_or_else(|| line_boundaries(source, desired));
        chunks_from_boundaries(source, file_path, language, boundaries, |text| {
            text.bytes().filter(|byte| *byte == b'\n').count()
        })
    }

    #[test]
    fn streaming_ast_children_preserve_raw_boundaries_and_complete_chunks() {
        let long = "x".repeat(2_100);
        let nested = format!("fn nested() -> i32 {{ {}1{} }}", "(".repeat(48), ")".repeat(48));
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
            if node.child_count() == 0 && node.end_byte().saturating_sub(node.start_byte()) > desired {
                return Some(node);
            }
            let mut cursor = node.walk();
            let found = node.children(&mut cursor).find_map(|child| oversize_leaf(child, desired));
            found
        }
        let desired_sizes = [0, 1, 18, 49, 50, 51, 128, 750, 1_024, 4_096];
        let mut compared = 0_usize;
        let mut saw_long_allowed = false;
        let mut raw_boundaries = 0_usize;
        let mut chunks_compared = 0_usize;
        for (name, lang, source, expected_error) in cases {
            let tree = parser_for(lang).expect("bundled parser")
                .parse(&source, None).expect("synthetic parse");
            let root = tree.root_node();
            assert_eq!(root.has_error(), expected_error, "fixture parse state {name}");
            assert!(root.child_count() > 0, "fixture is a parsed structure {name}");
            for desired in desired_sizes {
                let old = split_node_reference(root, desired, 0);
                let current = split_node(root, desired, 0);
                assert_eq!(current, old, "ordered raw boundaries: {name} desired={desired}");
                raw_boundaries += current.len();
                let witness = if name == "typescript-long-string" && desired == 750 {
                    let leaf = oversize_leaf(root, desired).expect("actual oversized AST leaf");
                    let (start, end) = (leaf.start_byte(), leaf.end_byte());
                    assert_eq!(leaf.kind(), "string_fragment");
                    assert_eq!(&source[start..end], long.as_str());
                    assert!(current.iter().any(|b| b.start <= start && end <= b.end));
                    println!("actual long leaf kind={} span={start}..{end} len={} raw_boundaries={:?}",
                        leaf.kind(), end - start,
                        current.iter().map(|b| (b.start, b.end, b.end - b.start)).collect::<Vec<_>>());
                    Some((start, end))
                } else { None };
                let old = merge_adjacent(old, desired);
                let current = merge_adjacent(current, desired);
                assert_eq!(current, old, "merged boundaries: {name} desired={desired}");
                if let Some((start, end)) = witness {
                    assert!(current.iter().any(|b| b.start <= start && end <= b.end));
                    println!("actual long leaf merged_boundaries={:?}",
                        current.iter().map(|b| (b.start, b.end, b.end - b.start)).collect::<Vec<_>>());
                }
                let path = "synthetic/cards.txt";
                let expected = chunks_from_boundaries(&source, path, Some(lang), old, |text| {
                    text.bytes().filter(|byte| *byte == b'\n').count()
                });
                let actual = chunks_from_boundaries(&source, path, Some(lang), current, |text| {
                    text.bytes().filter(|byte| *byte == b'\n').count()
                });
                assert_eq!(actual, expected, "same-tree complete Chunk fields: {name} desired={desired}");
                let real_old = chunk_source_reference(&source, path, Some(lang), desired);
                let real_current = chunk_source(&source, path, Some(lang), desired);
                assert_eq!(real_current, real_old, "actual chunk_source: {name} desired={desired}");
                assert_eq!(actual, real_current, "same-tree/public result: {name} desired={desired}");
                if let Some((start, end)) = witness {
                    let leaf_text = &source[start..end];
                    println!("actual long leaf Chunk lengths={:?}", actual.iter().map(|chunk| chunk.content.len()).collect::<Vec<_>>());
                    saw_long_allowed = actual.iter().any(|chunk| chunk.content.len() > desired && chunk.content.contains(leaf_text));
                }
                chunks_compared += actual.len();
                compared += 1;
            }
        }
        assert_eq!(compared, 160);
        assert!(saw_long_allowed, "the existing soft size target retains a long leaf");
        for (name, language, source) in [
            ("empty", Some("rust"), ""),
            ("whitespace", Some("typescript"), " \r\n\t\n"),
            ("unsupported", Some("no-bundled-grammar"), "\n中文 café\nalpha beta\n"),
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
            format!("fn cards() -> i32 {{\n    let mut count = 0;\n{}    count\n}}\n",
                (0..n).map(|i| format!("    count += {i};\n")).collect::<String>())
        }
        fn removed_buffers(node: Node<'_>, desired: usize, depth: usize) -> (usize, usize) {
            if node.child_count() == 0 || depth > MAX_DEPTH
                || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
            {
                return (0, 0);
            }
            // Every oversized child is visited independently in the splitter.
            // A child absorbed into a grouped range cannot itself be oversized.
            let mut cursor = node.walk();
            let mut result = (1_usize, node.child_count());
            for child in node.children(&mut cursor) {
                if child.end_byte().saturating_sub(child.start_byte()) > desired {
                    let sub = removed_buffers(child, desired, depth + 1);
                    result.0 += sub.0;
                    result.1 += sub.1;
                }
            }
            result
        }
        fn timed(node: Node<'_>, desired: usize, iterations: usize, reference: bool) -> u128 {
            let start = Instant::now();
            if reference {
                for _ in 0..iterations {
                    black_box(merge_adjacent(split_node_reference(black_box(node), desired, 0), desired));
                }
            } else {
                for _ in 0..iterations {
                    black_box(merge_adjacent(split_node(black_box(node), desired, 0), desired));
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
            let tree = parser_for(lang).expect("bundled parser").parse(&source, None).expect("parse");
            let node = tree.root_node();
            assert_eq!(node.has_error(), expected_error, "{name} parse control");
            let old = split_node_reference(node, desired, 0);
            let current = split_node(node, desired, 0);
            assert_eq!(current, old, "{name} raw");
            assert_eq!(merge_adjacent(current, desired), merge_adjacent(old.clone(), desired), "{name} merged");
            let (buffers, child_slots) = removed_buffers(node, desired, 0);
            let iterations = (320_000 / child_slots.max(1)).clamp(200, 70_000);
            black_box(timed(node, desired, 4, true));
            black_box(timed(node, desired, 4, false));
            let mut old_ns = Vec::new();
            let mut new_ns = Vec::new();
            let mut ratios = Vec::new();
            for round in 0..9 {
                let (a, b) = if round % 2 == 0 {
                    (timed(node, desired, iterations, true), timed(node, desired, iterations, false))
                } else {
                    let b = timed(node, desired, iterations, false);
                    let a = timed(node, desired, iterations, true);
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
