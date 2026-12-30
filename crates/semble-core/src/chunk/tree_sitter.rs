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

fn split_node(
    node: Node<'_>,
    desired: usize,
    depth: usize,
    preserve_rust_line_comments: bool,
) -> Vec<ChunkBoundary> {
    if node.child_count() == 0
        || depth > MAX_DEPTH
        || node.end_byte().saturating_sub(node.start_byte()) < MIN_CHUNK_BYTES
        // The Rust grammar can expose only the delimiter as a child of a
        // line comment; retain the parent text as a soft-size leaf.
        || (preserve_rust_line_comments && node.kind() == "line_comment")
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
            output.extend(split_node(child, desired, depth + 1, preserve_rust_line_comments));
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
        let tree = parser_for("rust").expect("bundled Rust grammar")
            .parse(source, None).expect("virtual ordinary Rust source");
        assert!(!tree.root_node().has_error(), "valid Rust comment and function");
        let root = tree.root_node();
        let mut cursor = root.walk();
        let comment = root.named_children(&mut cursor)
            .find(|node| node.kind() == "line_comment").expect("actual line_comment");
        let text = comment.utf8_text(source.as_bytes()).unwrap();
        assert!(text.contains("amber orchard") && text.contains("saffron lantern")
            && text.contains("中文 café") && text.len() > 750);
        let mut children = comment.walk();
        let child_spans = comment.children(&mut children)
            .map(|n|(n.kind().to_owned(),n.start_byte(),n.end_byte()))
            .collect::<Vec<_>>();
        assert!(!child_spans.is_empty(), "actual parser exposes comment subdivision");
        assert!(child_spans.iter().map(|(_,_,end)|*end).max().unwrap() < comment.end_byte(),
            "qualify genuine non-child-covered ordinary comment text");

        let chunks = chunk_source(source, path, Some("rust"), 750);
        let geometry = chunks.iter()
            .map(|c|(c.start_line,c.end_line,c.content.len())).collect::<Vec<_>>();
        let entire_comment = chunks.iter().any(|chunk|
            chunk.start_line==1 && chunk.end_line==1 && chunk.content==text);
        let actual_terms = chunks.iter().map(|chunk|
            crate::index::lexical_document(&chunk.content)).collect::<Vec<_>>();
        let terms_retained = ["amber", "orchard", "saffron", "lantern"].iter()
            .all(|wanted| actual_terms.iter().any(|doc| doc.terms.iter()
                .any(|term| term.term.as_str()==*wanted && term.frequency>0)));
        let genuine_code = crate::index::extract_definitions(&chunks).iter().any(|definition|
            definition.symbol=="target_card" && definition.implementation);
        assert!(genuine_code, "neighbor real function remains searchable");
        assert!(chunks.iter().any(|c| c.start_line==2 && c.content.contains("fn target_card()")));

        // Positive controls: ordinary short Rust comment, ordinary Rust code,
        // and the existing non-Rust long unbroken string behavior.
        let short = "// amber orchard\nfn short_card() {}\n";
        let short_chunks = chunk_source(short, "src/short.rs", Some("rust"), 750);
        assert!(short_chunks.iter().any(|c| c.content.contains("amber orchard")));
        assert!(crate::index::extract_definitions(&short_chunks).iter().any(|d|
            d.symbol=="short_card" && d.implementation));
        let long_ts = format!("const label = 'amber orchard {}saffron lantern';\nfunction shortCard() {{ return label; }}\n",
            "ordinary card notes ".repeat(60));
        let ts_tree = parser_for("typescript").expect("TS parser")
            .parse(&long_ts,None).expect("virtual TS source");
        assert!(!ts_tree.root_node().has_error(), "valid TS long string control");
        let ts_chunks = chunk_source(&long_ts,"src/short.ts",Some("typescript"),750);
        assert!(ts_chunks.iter().any(|c| c.content.contains("amber orchard")
            && c.content.contains("saffron lantern") && c.content.len()>750),
            "existing other-language long leaf behavior retained");
        eprintln!("ordinary Rust comment AST span={:?} child_spans={child_spans:?} chunks={geometry:?} entire={entire_comment} terms={terms_retained} code={genuine_code}",
            (comment.start_byte(),comment.end_byte()));
        assert!(entire_comment && terms_retained,
            "actual long Rust documentation text must not be replaced by the comment delimiter");
    }

    #[test]
    fn rust_long_line_comment_is_ordinary_lexical_evidence_in_both_snapshot_entries() {
        use crate::{Embedder, SearchEngine, SearchRequest, SembleConfig};
        use crate::source::SnapshotFile;
        use std::sync::{Arc,atomic::{AtomicBool,AtomicUsize,Ordering}};

        struct FixtureEmbedder(Arc<AtomicUsize>);
        impl Embedder for FixtureEmbedder {
            fn id(&self) -> &str { "ordinary-rust-comment-text-fixture" }
            fn dimensions(&self) -> usize { 2 }
            fn encode(&self, texts: &[String]) -> crate::Result<Vec<Vec<f32>>> {
                self.0.fetch_add(1,Ordering::SeqCst);
                Ok(texts.iter().map(|_| vec![1.0,0.0]).collect())
            }
        }
        let sources = rust_comment_search_sources();
        for (path,source) in &sources {
            let tree = parser_for("rust").unwrap().parse(source,None).unwrap();
            assert!(!tree.root_node().has_error(),"valid virtual source: {path}");
        }
        let files = sources.map(|(path,source)| SnapshotFile {
            relative_path:path, bytes:source.into_bytes(),
        });
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = SearchEngine::with_embedder(
            SembleConfig::new("unused-virtual-rust-comment-cache"),
            Arc::new(FixtureEmbedder(Arc::clone(&calls))),
        );
        let prepared = engine.prepare_snapshot(&files,None).unwrap();
        assert_eq!(calls.load(Ordering::SeqCst),2,"one virtual source encode per file");
        let target = prepared.files.iter().find(|f|f.path=="src/z.rs").unwrap();
        let target_docs = target.lexical_documents.iter().map(|d|
            d.terms.iter().map(|t|(t.term.clone(),t.frequency)).collect::<Vec<_>>())
            .collect::<Vec<_>>();
        let target_terms = ["amber", "orchard", "saffron", "lantern"].iter().all(|word|
            target_docs.iter().any(|doc|doc.iter().any(|(term,freq)|
                term.as_str()==*word && *freq>0)));
        let decoy = prepared.files.iter().find(|f|f.path=="src/a.rs").unwrap();
        assert_eq!(target.chunks.len(),decoy.chunks.len(),
            "equal-count virtual semantic file-coherence control");
        assert!(prepared.files.iter().all(|f|
            f.vectors.chunks_exact(2).all(|v|v==[127,0])),
            "actual equal-direction vector control");
        assert!(target.definitions.iter().any(|d| d.symbol=="target_card"),
            "genuine adjacent code remains indexed");
        let persisted = serde_json::to_string(&prepared).unwrap();
        let loaded = crate::index::LoadedIndex::from_snapshot(
            serde_json::from_str(&persisted).unwrap()
        ).unwrap();
        assert!(loaded.validate().is_ok());
        let mut observed = Vec::new();
        for phrase in ["amber orchard","saffron lantern"] {
            let bm25 = loaded.bm25.search(phrase,10);
            let bm25_hits = bm25.iter().map(|m|
                (loaded.chunks[m.document].file_path.clone(),m.score,m.coverage))
                .collect::<Vec<_>>();
            let bm25_ok = !bm25.is_empty() && bm25.iter().all(|m|
                loaded.chunks[m.document].file_path=="src/z.rs" && m.coverage>0.99);
            let request = |k| {
                let mut req = SearchRequest::new(phrase,"unused-virtual-repo");
                req.top_k=k; req.max_snippet_lines=None; req
            };
            for k in [1,2] {
                let n = calls.load(Ordering::SeqCst);
                let fresh = engine.search_snapshot(request(k), &files, &AtomicBool::new(false)).unwrap();
                assert_eq!(calls.load(Ordering::SeqCst)-n,3,
                    "two virtual files and one ordinary query encoded");
                let n = calls.load(Ordering::SeqCst);
                let roundtrip = engine.search_prepared_snapshot(
                    request(k), serde_json::from_str(&persisted).unwrap(), &files,
                ).unwrap();
                assert_eq!(calls.load(Ordering::SeqCst)-n,1,
                    "only ordinary query encoded after virtual JSON roundtrip");
                let top_ok = |r:&crate::SearchResponse| r.results.first().is_some_and(|h|
                    h.file_path=="src/z.rs" && h.start_line==1 && h.end_line==1
                    && h.content.as_deref().is_some_and(|text|text.contains(phrase)));
                let summary = |r:&crate::SearchResponse| r.results.iter().map(|h|
                    (h.file_path.clone(), h.start_line,h.end_line,h.score,
                     h.content.as_ref().is_some_and(|text|text.contains(phrase))))
                    .collect::<Vec<_>>();
                observed.push((phrase,k,bm25_hits.clone(),bm25_ok,summary(&fresh),
                    summary(&roundtrip),top_ok(&fresh),top_ok(&roundtrip)));
            }
        }
        eprintln!("ordinary Rust long-comment lexical evidence: persisted_terms={target_terms} observed={observed:?}");
        assert!(target_terms && observed.iter().all(|(_,_,_,bm25_ok,_,_,a,b)| *bm25_ok && *a && *b),
            "ordinary documentation terms must survive lexical indexing and both actual search entries");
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
