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
    let children = node.children(&mut cursor).collect::<Vec<_>>();
    let mut output = Vec::new();
    let mut index = 0;
    while index < children.len() {
        let child = children[index];
        index += 1;
        if child.end_byte().saturating_sub(child.start_byte()) > desired {
            output.extend(split_node(child, desired, depth + 1));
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
        let boundaries = merge_adjacent(split_node(tree.root_node(), desired, 0), desired);
        assert!(!boundaries.is_empty());
        chunks_from_boundaries(source, path, Some("typescript"), boundaries, |text| {
            text.bytes().filter(|byte| *byte == b'\n').count()
        })
    }

    fn chunk_projection(
        chunks: &[Chunk],
    ) -> Vec<(String, usize, usize, Option<String>, String)> {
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
        for path in ["src/plain.ts", "src/PLAIN.TS", "src/plain.mts", "src/plain.cts"] {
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
                assert!(actual.iter().all(|chunk| chunk.language.as_deref() == language));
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
                assert!(actual.iter().all(|chunk| chunk.language.as_deref() == language));
            }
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
