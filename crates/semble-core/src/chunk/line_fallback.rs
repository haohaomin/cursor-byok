//! Language-agnostic chunking for unsupported or unparsable source files.

use super::{boundary::merge_adjacent, ChunkBoundary};

pub fn line_boundaries(source: &str, desired: usize) -> Vec<ChunkBoundary> {
    if source.trim().is_empty() {
        return Vec::new();
    }
    let mut offset = 0;
    let boundaries = source.split_inclusive('\n').map(|line| {
        let start = offset;
        offset += line.len();
        ChunkBoundary { start, end: offset }
    });
    merge_adjacent(boundaries, desired)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn merge_adjacent_reference(
        boundaries: Vec<ChunkBoundary>,
        desired: usize,
    ) -> Vec<ChunkBoundary> {
        let mut input = boundaries.into_iter();
        let Some(mut current) = input.next() else {
            return Vec::new();
        };
        let mut output = Vec::new();
        for next in input {
            if next.end.saturating_sub(current.start) <= desired {
                current.end = next.end;
            } else {
                output.push(current);
                current = next;
            }
        }
        output.push(current);
        output
    }

    fn line_boundaries_reference(source: &str, desired: usize) -> Vec<ChunkBoundary> {
        if source.trim().is_empty() {
            return Vec::new();
        }
        let mut offset = 0;
        let boundaries = source
            .split_inclusive('\n')
            .map(|line| {
                let start = offset;
                offset += line.len();
                ChunkBoundary { start, end: offset }
            })
            .collect();
        merge_adjacent_reference(boundaries, desired)
    }

    #[test]
    fn streaming_line_boundaries_match_materialized_reference() {
        let alphabet = ['a', 'b', ' ', '\n', '\r', '\t', 'é', '中', '😀'];
        let sizes = [0, 1, 2, 3, 4, 5, 7, 18, 50, 750];
        fn compare(text: &str, desired: usize) {
            let current = line_boundaries(text, desired);
            let old = line_boundaries_reference(text, desired);
            assert_eq!(current, old, "source={text:?} desired={desired}");
            if text.trim().is_empty() {
                assert!(current.is_empty());
            } else {
                let mut start = 0;
                for boundary in &current {
                    assert_eq!(boundary.start, start);
                    assert!(boundary.end > boundary.start);
                    assert!(text.get(boundary.start..boundary.end).is_some());
                    start = boundary.end;
                }
                assert_eq!(start, text.len(), "no source bytes dropped in fallback");
            }
        }
        fn visit(
            text: &mut String,
            depth: usize,
            alphabet: &[char],
            sizes: &[usize],
            n: &mut usize,
        ) {
            for &desired in sizes {
                compare(text, desired);
                *n += 1;
            }
            if depth == 0 {
                return;
            }
            for &ch in alphabet {
                text.push(ch);
                visit(text, depth - 1, alphabet, sizes, n);
                text.pop();
            }
        }
        let mut exhaustive = 0;
        visit(&mut String::new(), 4, &alphabet, &sizes, &mut exhaustive);
        assert_eq!(exhaustive, 73_810);

        for text in [
            "",
            "\n\n",
            "\r\n\t",
            "\u{3000}\u{a0}",
            "a",
            "a\n",
            "\na",
            "a\n\nb\n",
            "a\r\n\r\nb\r\n",
            "a\rb",
            " \n\t a \n\r",
            "中文😀\r\ncafé\n",
            "😀\u{301}\n\u{3000}\n",
            "first\nlast",
            "\n".repeat(256).as_str(),
            "wide text\n".repeat(128).as_str(),
            "a".repeat(4096).as_str(),
            "中文😀".repeat(1024).as_str(),
        ] {
            for desired in [0, 1, 18, 50, 750, 4_096, usize::MAX] {
                compare(text, desired);
            }
        }
        // Retain ordinary Vec callers, including the actual AST path's ordered
        // boundaries with gaps/zero-length recovery spans. No merge rule change.
        let cases = [
            vec![],
            vec![ChunkBoundary { start: 0, end: 0 }],
            vec![
                ChunkBoundary { start: 1, end: 3 },
                ChunkBoundary { start: 7, end: 10 },
            ],
            vec![
                ChunkBoundary { start: 2, end: 5 },
                ChunkBoundary { start: 5, end: 5 },
                ChunkBoundary { start: 6, end: 8 },
            ],
            vec![
                ChunkBoundary { start: 0, end: 700 },
                ChunkBoundary {
                    start: 702,
                    end: 1_000,
                },
                ChunkBoundary {
                    start: 1_002,
                    end: 1_002,
                },
            ],
        ];
        for spans in cases {
            for desired in [0, 1, 3, 18, 750, usize::MAX] {
                assert_eq!(
                    merge_adjacent(spans.clone(), desired),
                    merge_adjacent_reference(spans.clone(), desired)
                );
            }
        }
        assert_eq!(
            line_boundaries("a\nb\nc", 4),
            vec![
                ChunkBoundary { start: 0, end: 4 },
                ChunkBoundary { start: 4, end: 5 }
            ]
        );
        assert_eq!(
            line_boundaries("😀\n中", 1),
            vec![
                ChunkBoundary { start: 0, end: 5 },
                ChunkBoundary { start: 5, end: 8 }
            ]
        );
        println!("line fallback exact boundary comparisons exhaustive={exhaustive}, named=126, Vec merge controls=30");
    }

    #[test]
    #[ignore = "paired local optimized fallback boundary-stage timing; run explicitly"]
    fn streaming_line_boundaries_paired_benchmark() {
        use std::{hint::black_box, time::Instant};
        let normal_line =
            "This is an ordinary guide line about drawing a card and sorting a value.\n";
        let unicode_line = "中文说明 café 😀 ordinary guide.\r\n";
        let fixtures = [
            ("empty-control", String::new(), 750),
            ("whitespace-control", " \t\r\n".repeat(64), 750),
            ("single-short", "ordinary note\n".to_owned(), 750),
            ("small-default", normal_line.repeat(8), 750),
            ("normal-default", normal_line.repeat(24), 750),
            ("unicode-crlf-default", unicode_line.repeat(128), 750),
            ("many-short-lines-default", "x\n".repeat(4096), 750),
            ("large-default", normal_line.repeat(8192), 750),
            ("small-target", normal_line.repeat(512), 18),
            ("long-unbroken-line", "中文😀".repeat(2048), 750),
            ("everything-merges", unicode_line.repeat(4096), usize::MAX),
        ];
        fn timed(text: &str, desired: usize, iterations: usize, reference: bool) -> u128 {
            let start = Instant::now();
            if reference {
                for _ in 0..iterations {
                    black_box(line_boundaries_reference(black_box(text), desired));
                }
            } else {
                for _ in 0..iterations {
                    black_box(line_boundaries(black_box(text), desired));
                }
            }
            start.elapsed().as_nanos()
        }
        for (name, text, desired) in fixtures {
            let old = line_boundaries_reference(&text, desired);
            let current = line_boundaries(&text, desired);
            assert_eq!(current, old, "{name}");
            let temporary_slots = if text.trim().is_empty() {
                0
            } else {
                text.split_inclusive('\n').count()
            };
            let iterations = (4_000_000 / text.len().max(1)).clamp(32, 100_000);
            black_box(timed(&text, desired, 8, true));
            black_box(timed(&text, desired, 8, false));
            let mut old_ns = Vec::new();
            let mut new_ns = Vec::new();
            let mut ratios = Vec::new();
            for round in 0..9 {
                let (a, b) = if round % 2 == 0 {
                    (
                        timed(&text, desired, iterations, true),
                        timed(&text, desired, iterations, false),
                    )
                } else {
                    let b = timed(&text, desired, iterations, false);
                    let a = timed(&text, desired, iterations, true);
                    (a, b)
                };
                old_ns.push(a);
                new_ns.push(b);
                ratios.push(b as f64 / a.max(1) as f64);
            }
            let paired = ratios.clone();
            ratios.sort_by(f64::total_cmp);
            println!("{name} bytes={} desired={desired} iterations={iterations} output={} old_temporary_line_boundary_slots={temporary_slots}->0 ({:?} structural bytes) old_ns={old_ns:?} new_ns={new_ns:?} paired={paired:?} median_ratio={:.6}",
                text.len(), old.len(), temporary_slots * std::mem::size_of::<ChunkBoundary>(), ratios[4]);
        }
    }

    #[test]
    fn streaming_line_fallback_keeps_actual_public_chunk_fields() {
        use crate::{chunk::chunk_source, types::Chunk};
        for source in [
            "",
            "\n\t\r\n",
            "ordinary note",
            "\nfirst\n\nsecond\n",
            "中文😀\r\ncafé\r\n",
            "a\rb",
            "\r\n A \r\n B\r\n",
            "one\n\n\nlast",
        ] {
            for desired in [0, 1, 18, 50, 750, usize::MAX] {
                let old = line_boundaries_reference(source, desired);
                for language in [None, Some("markdown"), Some("unsupported-fixture-language")] {
                    let path = "synthetic/guide.notes";
                    let expected = old
                        .iter()
                        .map(|b| {
                            let content = source[b.start..b.end].to_owned();
                            let start_line = 1 + source[..b.start]
                                .bytes()
                                .filter(|byte| *byte == b'\n')
                                .count();
                            let end_line = start_line + content.lines().count().saturating_sub(1);
                            Chunk {
                                file_path: path.into(),
                                start_line,
                                end_line,
                                language: language.map(str::to_owned),
                                content,
                            }
                        })
                        .collect::<Vec<_>>();
                    assert_eq!(
                        chunk_source(source, path, language, desired),
                        expected,
                        "public fallback {language:?} source={source:?} desired={desired}"
                    );
                }
            }
        }
        println!("actual public fallback complete fields: 144 comparisons");
    }
}
