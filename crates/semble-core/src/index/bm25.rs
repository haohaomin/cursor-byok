//! Incremental BM25 document data and a compact runtime inverted index.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use super::{IndexedFile, IndexedLexicalDocument, IndexedTermFrequency};
use crate::index::tokenize;

const K1: f32 = 1.5;
const B: f32 = 0.75;

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Posting {
    document: usize,
    frequency: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Bm25Match {
    pub document: usize,
    pub score: f32,
    pub coverage: f32,
}

#[derive(Deserialize, Serialize)]
pub struct Bm25Index {
    document_lengths: Vec<u32>,
    average_document_length: f32,
    postings: HashMap<String, Vec<Posting>>,
}

impl Bm25Index {
    pub fn from_files(files: &mut [IndexedFile]) -> Self {
        let document_count = files
            .iter()
            .map(|file| file.lexical_documents.len())
            .sum::<usize>();
        let mut document_lengths = Vec::with_capacity(document_count);
        let mut postings = HashMap::<String, Vec<Posting>>::new();
        for file in files {
            for document in std::mem::take(&mut file.lexical_documents) {
                let position = document_lengths.len();
                document_lengths.push(document.length);
                for term in document.terms {
                    let posting = Posting {
                        document: position,
                        frequency: term.frequency,
                    };
                    postings.entry(term.term).or_default().push(posting);
                }
            }
        }
        let total_length = document_lengths
            .iter()
            .map(|length| u64::from(*length))
            .sum::<u64>();
        let average_document_length = if document_lengths.is_empty() {
            0.0
        } else {
            total_length as f32 / document_lengths.len() as f32
        };
        Self {
            document_lengths,
            average_document_length,
            postings,
        }
    }

    pub(crate) fn search(&self, query: &str, limit: usize) -> Vec<Bm25Match> {
        if limit == 0 || self.document_lengths.is_empty() {
            return Vec::new();
        }
        // A stable term order and wide accumulators keep tied documents tied;
        // a one-ULP drift can otherwise switch the top result after rank fusion.
        let mut query_terms = BTreeMap::<String, u32>::new();
        for term in tokenize(query) {
            *query_terms.entry(term).or_default() += 1;
        }
        let corpus_size = self.document_lengths.len() as f32;
        let average_length = self.average_document_length.max(f32::EPSILON);
        let mut matches = HashMap::<usize, (f64, f64)>::new();
        let mut query_weight = 0.0;
        for (term, query_frequency) in query_terms {
            let postings = self.postings.get(&term);
            let document_frequency = postings.map_or(0.0, |values| values.len() as f32);
            let inverse_document_frequency = f64::from(
                (1.0 + (corpus_size - document_frequency + 0.5) / (document_frequency + 0.5)).ln(),
            );
            query_weight += inverse_document_frequency;
            let Some(postings) = postings else {
                continue;
            };
            for posting in postings {
                let term_frequency = posting.frequency as f32;
                let document_length = self.document_lengths[posting.document] as f32;
                let normalized_frequency = term_frequency
                    / (K1 * (1.0 - B + B * document_length / average_length) + term_frequency);
                let (score, matched_weight) = matches.entry(posting.document).or_default();
                *score += f64::from(query_frequency)
                    * inverse_document_frequency
                    * f64::from(normalized_frequency);
                *matched_weight += inverse_document_frequency;
            }
        }
        let mut ranked = matches
            .into_iter()
            .filter(|(_, (score, _))| *score > 0.0)
            .map(|(document, (score, matched_weight))| Bm25Match {
                document,
                score: score as f32,
                coverage: (matched_weight / query_weight.max(f64::from(f32::EPSILON))) as f32,
            })
            .collect::<Vec<_>>();
        rank_bm25_prefix(&mut ranked, limit, |left, right| {
            right
                .score
                .total_cmp(&left.score)
                .then_with(|| left.document.cmp(&right.document))
        });
        ranked
    }

    pub(crate) fn validate(&self, chunks: usize) -> bool {
        self.document_lengths.len() == chunks
            && self
                .postings
                .values()
                .flatten()
                .all(|posting| posting.document < chunks && posting.frequency > 0)
    }
}

fn rank_bm25_prefix(
    ranked: &mut Vec<Bm25Match>,
    limit: usize,
    mut compare: impl FnMut(&Bm25Match, &Bm25Match) -> std::cmp::Ordering,
) {
    use std::cmp::Ordering::Greater;
    if limit == 0 {
        ranked.clear();
        return;
    }
    if ranked.len() < 2 {
        return;
    }
    // Keep adaptive original stable sort for likely ordered inputs and
    // when most or all matched rows are requested.
    if limit >= ranked.len() || ranked.len() < 128 || limit >= ranked.len() / 4 {
        ranked.sort_by(compare);
        ranked.truncate(limit);
        return;
    }
    let pairs = ranked.len() - 1;
    let forward = (0..32)
        .filter(|&i| {
            let left = (pairs / 32) * i + ((pairs % 32) * i) / 32;
            compare(&ranked[left], &ranked[left + 1]) != Greater
        })
        .count();
    if forward >= 24 || forward <= 8 {
        ranked.sort_by(compare);
        ranked.truncate(limit);
        return;
    }
    ranked.select_nth_unstable_by(limit, &mut compare);
    ranked.truncate(limit);
    ranked.sort_unstable_by(compare);
}

pub fn lexical_document(content: &str) -> IndexedLexicalDocument {
    let tokens = tokenize(content);
    let length = u32::try_from(tokens.len()).unwrap_or(u32::MAX);
    let mut counts = HashMap::<String, u32>::new();
    for token in tokens {
        *counts.entry(token).or_default() += 1;
    }
    let mut terms = counts
        .into_iter()
        .map(|(term, frequency)| IndexedTermFrequency { term, frequency })
        .collect::<Vec<_>>();
    terms.sort_by(|left, right| left.term.cmp(&right.term));
    IndexedLexicalDocument { length, terms }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{source::FileStamp, Chunk, ContentType};

    fn indexed_file(contents: &[&str]) -> IndexedFile {
        let chunks = contents
            .iter()
            .enumerate()
            .map(|(index, content)| Chunk {
                file_path: "src/lib.rs".into(),
                start_line: index + 1,
                end_line: index + 1,
                language: Some("rust".into()),
                content: (*content).into(),
            })
            .collect::<Vec<_>>();
        IndexedFile {
            path: "src/lib.rs".into(),
            stamp: FileStamp {
                modified_ns: 1,
                size: 1,
            },
            content_type: ContentType::Code,
            lexical_documents: chunks
                .iter()
                .map(|chunk| lexical_document(&chunk.content))
                .collect(),
            chunks,
            definitions: Vec::new(),
            vectors: Vec::new(),
        }
    }

    fn ordinary_bm25_rank_fixture(n: usize, uniform: bool) -> Bm25Index {
        let contents = (0..n)
            .map(|i| {
                if uniform {
                    return "catalog render note".to_owned();
                }
                let mut words = Vec::new();
                words.extend(std::iter::repeat_n("catalog", 1 + i % 5));
                if i % 7 != 0 {
                    words.extend(std::iter::repeat_n("render", 1 + i % 3));
                }
                words.extend(std::iter::repeat_n("note", 1 + (i * 17) % 19));
                if i % 127 == 0 {
                    words.push("scarce");
                }
                words.join(" ")
            })
            .collect::<Vec<_>>();
        let refs = contents.iter().map(String::as_str).collect::<Vec<_>>();
        Bm25Index::from_files(&mut [indexed_file(&refs)])
    }

    #[test]
    fn bm25_bounded_prefix_preserves_actual_match_rows() {
        const N: usize = 8192;
        let index = ordinary_bm25_rank_fixture(N, false);
        let equal = ordinary_bm25_rank_fixture(N, true);
        let cases = [
            ("broad", &index, "catalog render", N),
            ("broad-partly-unknown", &index, "catalog absentword", N),
            ("selective", &index, "scarce", N.div_ceil(127)),
            ("equal-score", &equal, "catalog render", N),
            ("missing", &index, "absentword", 0),
            ("empty", &index, "", 0),
        ];
        for (name, corpus, query, expected_len) in cases {
            // Full ranked output exercises the original stable-sort branch.
            let reference = corpus.search(query, usize::MAX);
            assert_eq!(reference.len(), expected_len, "{name}");
            assert!(
                reference.iter().all(|row| row.score.is_finite()
                    && row.score > 0.0
                    && row.coverage.is_finite()
                    && (0.0..=1.0).contains(&row.coverage)),
                "{name}"
            );
            assert!(
                reference.windows(2).all(|pair| {
                    let left = &pair[0];
                    let right = &pair[1];
                    right
                        .score
                        .total_cmp(&left.score)
                        .then_with(|| left.document.cmp(&right.document))
                        .is_le()
                }),
                "{name}"
            );
            if name == "equal-score" {
                assert!(reference.iter().enumerate().all(|(i, row)| {
                    row.document == i
                        && row.score.to_bits() == reference[0].score.to_bits()
                        && row.coverage.to_bits() == reference[0].coverage.to_bits()
                }));
            }
            if name == "broad-partly-unknown" {
                assert!(reference.iter().all(|row| row.coverage < 1.0));
            }
            for limit in [0, 1, 5, 25, 100, 500, N - 1, N, N + 1] {
                let actual = corpus.search(query, limit);
                let expected = &reference[..limit.min(reference.len())];
                assert_eq!(actual.as_slice(), expected, "{name} limit={limit}");
                assert!(
                    actual.iter().zip(expected).all(|(a, b)| {
                        a.document == b.document
                            && a.score.to_bits() == b.score.to_bits()
                            && a.coverage.to_bits() == b.coverage.to_bits()
                    }),
                    "{name} limit={limit}"
                );
            }
        }
    }

    fn shuffle_bm25_rows(rows: &mut [Bm25Match]) {
        let mut state = 0x4f39_126d_u32;
        for i in (1..rows.len()).rev() {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            rows.swap(i, state as usize % (i + 1));
        }
    }

    #[test]
    fn bm25_bounded_prefix_counts_actual_match_comparisons() {
        const N: usize = 8192;
        let varied = ordinary_bm25_rank_fixture(N, false);
        let equal = ordinary_bm25_rank_fixture(N, true);
        let sorted = varied.search("catalog render", usize::MAX);
        assert_eq!(sorted.len(), N);
        let mut shuffled = sorted.clone();
        shuffle_bm25_rows(&mut shuffled);
        let mut equal_shuffled = equal.search("catalog", usize::MAX);
        assert_eq!(equal_shuffled.len(), N);
        shuffle_bm25_rows(&mut equal_shuffled);
        let reversed = sorted.iter().rev().copied().collect::<Vec<_>>();
        let mut near = sorted.clone();
        near.swap(N - 2, N - 1);
        let small = varied.search("scarce", usize::MAX);
        for (case, source) in [
            ("shuffled-real-score-rows", shuffled),
            ("same-score-shuffled-docs", equal_shuffled),
            ("ordered", sorted),
            ("reverse-total-order", reversed),
            ("one-late-swap", near),
            ("selective-small", small),
        ] {
            for limit in [1, 5, 100, 500, source.len()] {
                let mut old_count = 0usize;
                let mut old = source.clone();
                old.sort_by(|left, right| {
                    old_count += 1;
                    right
                        .score
                        .total_cmp(&left.score)
                        .then_with(|| left.document.cmp(&right.document))
                });
                old.truncate(limit);
                let mut actual_count = 0usize;
                let mut actual = source.clone();
                rank_bm25_prefix(&mut actual, limit, |left, right| {
                    actual_count += 1;
                    right
                        .score
                        .total_cmp(&left.score)
                        .then_with(|| left.document.cmp(&right.document))
                });
                assert_eq!(actual, old, "{case}, k={limit}");
                eprintln!("bm25_rank_prefix_comparisons {case} n={} k={limit} old={old_count} selected={actual_count}", source.len());
            }
        }
    }

    impl Bm25Index {
        fn search_dual_accumulator_reference(&self, query: &str, limit: usize) -> Vec<Bm25Match> {
            if limit == 0 || self.document_lengths.is_empty() {
                return Vec::new();
            }
            // A stable term order and wide accumulators keep tied documents tied;
            // a one-ULP drift can otherwise switch the top result after rank fusion.
            let mut query_terms = BTreeMap::<String, u32>::new();
            for term in tokenize(query) {
                *query_terms.entry(term).or_default() += 1;
            }
            let corpus_size = self.document_lengths.len() as f32;
            let average_length = self.average_document_length.max(f32::EPSILON);
            let mut scores = HashMap::<usize, f64>::new();
            let mut matched_weight = HashMap::<usize, f64>::new();
            let mut query_weight = 0.0;
            for (term, query_frequency) in query_terms {
                let postings = self.postings.get(&term);
                let document_frequency = postings.map_or(0.0, |values| values.len() as f32);
                let inverse_document_frequency = f64::from(
                    (1.0 + (corpus_size - document_frequency + 0.5) / (document_frequency + 0.5))
                        .ln(),
                );
                query_weight += inverse_document_frequency;
                let Some(postings) = postings else {
                    continue;
                };
                for posting in postings {
                    let term_frequency = posting.frequency as f32;
                    let document_length = self.document_lengths[posting.document] as f32;
                    let normalized_frequency = term_frequency
                        / (K1 * (1.0 - B + B * document_length / average_length) + term_frequency);
                    *scores.entry(posting.document).or_default() += f64::from(query_frequency)
                        * inverse_document_frequency
                        * f64::from(normalized_frequency);
                    *matched_weight.entry(posting.document).or_default() +=
                        inverse_document_frequency;
                }
            }
            let mut ranked = scores
                .into_iter()
                .filter(|(_, score)| *score > 0.0)
                .map(|(document, score)| Bm25Match {
                    document,
                    score: score as f32,
                    coverage: (matched_weight.get(&document).copied().unwrap_or_default()
                        / query_weight.max(f64::from(f32::EPSILON)))
                        as f32,
                })
                .collect::<Vec<_>>();
            ranked.sort_by(|left, right| {
                right
                    .score
                    .total_cmp(&left.score)
                    .then_with(|| left.document.cmp(&right.document))
            });
            ranked.truncate(limit.min(ranked.len()));
            ranked
        }
    }

    fn bm25_accumulator_fixture(n: usize) -> Bm25Index {
        let contents = (0..n)
            .map(|i| {
                let mut words = Vec::new();
                words.extend(std::iter::repeat_n("catalog", 1 + i % 5));
                if i % 7 != 0 {
                    words.extend(std::iter::repeat_n("render", 1 + i % 3));
                }
                if i % 3 != 0 {
                    words.extend(std::iter::repeat_n("layout", 1 + i % 4));
                }
                words.extend(std::iter::repeat_n("note", 1 + (i * 17) % 19));
                if i % 127 == 0 {
                    words.push("scarce");
                }
                words.join(" ")
            })
            .collect::<Vec<_>>();
        let refs = contents.iter().map(String::as_str).collect::<Vec<_>>();
        Bm25Index::from_files(&mut [indexed_file(&refs)])
    }

    #[test]
    fn bm25_shared_accumulator_preserves_score_and_coverage_bits() {
        use std::collections::{BTreeSet, HashSet};
        const N: usize = 8192;
        let corpus = bm25_accumulator_fixture(N);
        let empty = Bm25Index::from_files(&mut []);
        let uniform = Bm25Index::from_files(&mut [indexed_file(&["catalog render"; 128])]);
        let zero_tokens = Bm25Index::from_files(&mut [indexed_file(&["", " ", "catalog"])]);

        let cases = [
            (&corpus, "catalog render layout note", 28_866, 8192),
            (&corpus, "catalog catalog render absentword", 15_213, 8192),
            (&corpus, "scarce", 65, 65),
            (&corpus, "layout render", 12_482, 7801),
            (&corpus, "absentword", 0, 0),
            (&corpus, "", 0, 0),
            (&empty, "catalog render", 0, 0),
            (&uniform, "catalog render catalog", 256, 128),
            (&zero_tokens, "catalog absentword", 1, 1),
        ];
        for (index, query, expected_postings, expected_docs) in cases {
            let unique = tokenize(query).into_iter().collect::<BTreeSet<_>>();
            let mut posting_visits = 0;
            let mut matched = HashSet::new();
            for term in unique {
                if let Some(postings) = index.postings.get(&term) {
                    posting_visits += postings.len();
                    matched.extend(postings.iter().map(|posting| posting.document));
                }
            }
            assert_eq!(posting_visits, expected_postings, "query={query:?}");
            assert_eq!(matched.len(), expected_docs, "query={query:?}");
            let full_reference = index.search_dual_accumulator_reference(query, usize::MAX);
            assert_eq!(full_reference.len(), expected_docs, "query={query:?}");
            eprintln!("bm25_accumulator_map_call_model q={query:?} postings={posting_visits} docs={} dual={} single={posting_visits}", matched.len(), 2*posting_visits + full_reference.len());
            for limit in [0, 1, 5, 500, N, usize::MAX] {
                let original = index.search_dual_accumulator_reference(query, limit);
                let actual = index.search(query, limit);
                assert_eq!(actual.len(), original.len(), "query={query:?}, k={limit}");
                for (a, b) in actual.iter().zip(&original) {
                    assert_eq!(a.document, b.document, "query={query:?}, k={limit}");
                    assert_eq!(
                        a.score.to_bits(),
                        b.score.to_bits(),
                        "query={query:?}, k={limit}, doc={}",
                        a.document
                    );
                    assert_eq!(
                        a.coverage.to_bits(),
                        b.coverage.to_bits(),
                        "query={query:?}, k={limit}, doc={}",
                        a.document
                    );
                }
            }
        }
    }

    #[test]
    fn ranks_identifier_aware_lexical_matches_and_excludes_zero_scores() {
        let file = indexed_file(&[
            "fn parseConfig() { parse_config(); }",
            "fn authenticate() { verify_token(); }",
            "fn parse_document() {}",
        ]);
        let index = Bm25Index::from_files(&mut [file]);
        let matches = index.search("parse config", 3);
        assert_eq!(
            matches
                .iter()
                .map(|matched| matched.document)
                .collect::<Vec<_>>(),
            vec![0, 2]
        );
        assert_eq!(matches[0].coverage, 1.0);
        assert!(matches[1].coverage < matches[0].coverage);
        assert!(index.search("missing_identifier", 3).is_empty());
    }

    #[test]
    fn symmetric_term_frequencies_have_equal_scores_and_stable_document_order() {
        // Each term has identical document frequency. Every seven-token document
        // has the same frequency multiset, regardless of the order terms are visited.
        let file = indexed_file(&[
            "alpha alpha alpha alpha beta gamma delta",
            "alpha beta beta beta beta gamma delta",
            "alpha beta gamma gamma gamma gamma delta",
            "alpha beta gamma delta delta delta delta",
        ]);
        let index = Bm25Index::from_files(&mut [file]);
        for query in [
            "alpha beta gamma delta",
            "delta gamma beta alpha",
            "alpha_beta_gamma_delta",
        ] {
            let hits = index.search(query, 4);
            assert_eq!(hits.len(), 4);
            for hit in &hits {
                assert_eq!(hit.score, hits[0].score);
                assert_eq!(hit.coverage, hits[0].coverage);
            }
            assert_eq!(
                hits.iter().map(|hit| hit.document).collect::<Vec<_>>(),
                [0, 1, 2, 3]
            );
        }
    }

    #[test]
    fn lexical_documents_store_sorted_term_frequencies() {
        let document = lexical_document("parseConfig parse_config");
        assert_eq!(document.length, 6);
        assert!(document
            .terms
            .windows(2)
            .all(|terms| terms[0].term < terms[1].term));
        assert_eq!(
            document
                .terms
                .iter()
                .find(|term| term.term == "parse")
                .map(|term| term.frequency),
            Some(2)
        );
    }
}
