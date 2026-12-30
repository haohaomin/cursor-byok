//! Cached index lifecycle and semantic, lexical, and related-code queries.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
};

use parking_lot::Mutex;

use crate::{
    embedding::{Embedder, ModelAssets, StaticEmbedder},
    index::{check_cancelled, tokenize, Bm25Match, IndexRepository, LoadedIndex},
    source::{canonical_source_root, RemoteRepository, SnapshotFile},
    types::snippet,
    ContentType, Error, FindRelatedRequest, IndexStats, Result, SearchRequest, SearchResponse,
    SearchResult, SembleConfig,
};

use super::{
    rerank::{is_symbol_query, path_penalty, rerank},
    rrf,
};

const NATURAL_LANGUAGE_SEMANTIC_WEIGHT: f32 = 0.5;
const SYMBOL_SEMANTIC_WEIGHT: f32 = 0.3;

pub struct SearchEngine {
    config: SembleConfig,
    repository: IndexRepository,
}

static EMBEDDERS: LazyLock<Mutex<HashMap<PathBuf, Arc<StaticEmbedder>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

impl SearchEngine {
    pub fn load_default(config: SembleConfig) -> Result<Self> {
        let client = reqwest::blocking::Client::builder()
            .http1_only()
            .build()
            .map_err(|error| Error::ModelAsset(error.to_string()))?;
        Self::load_default_with_client(config, &client)
    }

    pub fn load_default_with_client(
        config: SembleConfig,
        client: &reqwest::blocking::Client,
    ) -> Result<Self> {
        let model_path = ModelAssets::model_path(&config.cache_dir);
        let cached = { EMBEDDERS.lock().get(&model_path).cloned() };
        let embedder = if let Some(embedder) = cached {
            embedder
        } else {
            let assets = ModelAssets::ensure_with_client(&config.cache_dir, client)?;
            let embedder = Arc::new(StaticEmbedder::load(&assets.model, &assets.tokenizer)?);
            EMBEDDERS
                .lock()
                .insert(assets.model.clone(), embedder.clone());
            embedder
        };
        Ok(Self::with_embedder(config, embedder))
    }

    pub fn with_embedder(config: SembleConfig, embedder: Arc<dyn Embedder>) -> Self {
        let repository = IndexRepository::new(config.clone(), embedder);
        Self { config, repository }
    }

    /// Opens a prepared index and incrementally refreshes changed source files.
    pub fn prepare(&self, repo: &Path, content: &[ContentType]) -> Result<IndexStats> {
        let (root, identity) = self.resolve_source(repo)?;
        let content = normalize_content(content);
        let index = self.repository.load_or_build(&root, &identity, &content)?;
        Ok(index_stats(&index))
    }

    /// Bytes in the snapshot and runtime files of this prepared local index only.
    pub fn persisted_local_index_bytes(&self, repo: &Path, content: &[ContentType]) -> Result<u64> {
        let root = canonical_source_root(repo)?;
        self.repository
            .persisted_bytes(&root.to_string_lossy(), &normalize_content(content))
    }

    /// Rescans source stamps and incrementally refreshes a prepared index.
    pub fn refresh(&self, repo: &Path, content: &[ContentType]) -> Result<IndexStats> {
        let (root, identity) = self.resolve_source(repo)?;
        let content = normalize_content(content);
        let index = self.repository.load_or_build(&root, &identity, &content)?;
        Ok(index_stats(&index))
    }

    pub fn search(&self, request: SearchRequest) -> Result<SearchResponse> {
        validate_query(&request.query, request.top_k)?;
        let (root, identity) = self.resolve_source(&request.repo)?;
        let content = normalize_content(&request.content);
        let index = self.repository.load_or_build(&root, &identity, &content)?;
        self.search_index(&request, &index, SnippetSource::Local(&root))
    }

    /// Query already-filtered, immutable bodies owned by this request.
    /// This path neither resolves `repo` on the server nor persists the index.
    pub fn search_snapshot(
        &self,
        request: SearchRequest,
        files: &[SnapshotFile],
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<SearchResponse> {
        validate_query(&request.query, request.top_k)?;
        let content = normalize_content(&request.content);
        let index = self.repository.build_snapshot(files, &content, cancelled)?;
        check_cancelled(cancelled)?;
        let result = self.search_index(&request, &index, SnippetSource::InMemory)?;
        check_cancelled(cancelled)?;
        Ok(result)
    }

    pub fn snapshot_is_current(&self, snapshot: &crate::index::IndexSnapshot) -> bool {
        self.repository.snapshot_is_current(snapshot)
    }

    /// Prepare client-uploaded bodies without reading a server filesystem path.
    pub fn prepare_snapshot(
        &self,
        files: &[SnapshotFile],
        previous: Option<crate::index::IndexSnapshot>,
    ) -> Result<crate::index::IndexSnapshot> {
        self.repository.prepare_snapshot(files, previous)
    }

    /// Search a persisted upload index with source bodies from the same revision.
    /// An empty content selection keeps all types present in the prepared index.
    pub fn search_prepared_snapshot(
        &self,
        request: SearchRequest,
        mut snapshot: crate::index::IndexSnapshot,
        files: &[SnapshotFile],
    ) -> Result<SearchResponse> {
        validate_query(&request.query, request.top_k)?;
        SnapshotFile::validate_all(files, self.config.max_file_bytes)?;
        if !self.snapshot_is_current(&snapshot) {
            return Err(Error::CorruptIndex(
                "upload index model or configuration differs".into(),
            ));
        }
        if !request.content.is_empty() {
            snapshot
                .files
                .retain(|file| request.content.contains(&file.content_type));
        }
        let mut index = LoadedIndex::from_snapshot(snapshot)?;
        let bodies = files
            .iter()
            .map(|file| (file.relative_path.as_str(), file))
            .collect::<HashMap<_, _>>();
        restore_prepared_contents(&mut index.chunks, |path| {
            bodies
                .get(path)
                .map(|file| file.bytes.as_slice())
                .ok_or_else(|| Error::CorruptIndex("uploaded source body is missing".into()))
        })?;
        self.search_index(&request, &index, SnippetSource::InMemory)
    }

    fn search_index(
        &self,
        request: &SearchRequest,
        index: &LoadedIndex,
        source: SnippetSource<'_>,
    ) -> Result<SearchResponse> {
        let trimmed = request.query.trim();
        if !trimmed.contains(char::is_whitespace) {
            let exact = index
                .lexical
                .exact_symbol(trimmed, &index.chunks, request.top_k);
            if !exact.is_empty() {
                return response(
                    &request.query,
                    exact,
                    index,
                    source,
                    request.max_snippet_lines,
                );
            }
        }
        let query_vector = quantize_query(self.encode_query(index, &request.query)?);
        let candidate_count = request.top_k.saturating_mul(5).max(request.top_k);
        let semantic = rank_semantic(
            &query_vector,
            &index.vectors,
            index.metadata.dimensions,
            candidate_count,
        );
        let lexical = index.bm25.search(&request.query, candidate_count);
        let lexical_ranking = lexical
            .iter()
            .map(|matched| matched.document)
            .collect::<Vec<_>>();
        let symbol_query = is_symbol_query(&request.query);
        let semantic_weight = if symbol_query {
            SYMBOL_SEMANTIC_WEIGHT
        } else {
            NATURAL_LANGUAGE_SEMANTIC_WEIGHT
        };
        let fused = rrf::fuse(&semantic, &lexical_ranking, semantic_weight);
        let definitions = if !symbol_query {
            index
                .lexical
                .inferred_symbols(&request.query, &index.chunks, request.top_k)
        } else {
            Vec::new()
        };
        let strong_lexical = if symbol_query || !is_literal_query(&request.query) {
            Vec::new()
        } else {
            strong_lexical_matches(
                &lexical,
                &index.chunks,
                &request.query,
                source,
                request.top_k.min(3),
            )?
        };
        let ranked = prioritize_evidence(
            strong_lexical,
            definitions,
            rerank(fused, &index.chunks, &request.query, request.top_k),
            request.top_k,
        );
        response(
            &request.query,
            ranked,
            index,
            source,
            request.max_snippet_lines,
        )
    }

    pub fn find_related(&self, request: FindRelatedRequest) -> Result<SearchResponse> {
        if request.line == 0 || request.top_k == 0 {
            return Err(Error::InvalidRequest(
                "line and top_k must be greater than zero".into(),
            ));
        }
        let (root, identity) = self.resolve_source(&request.repo)?;
        let content = normalize_content(&request.content);
        let index = self.repository.load_or_build(&root, &identity, &content)?;
        self.related_index(&request, &index, SnippetSource::Local(&root))
    }

    pub fn find_related_snapshot(
        &self,
        request: FindRelatedRequest,
        files: &[SnapshotFile],
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<SearchResponse> {
        if request.line == 0 || request.top_k == 0 {
            return Err(Error::InvalidRequest(
                "line and top_k must be greater than zero".into(),
            ));
        }
        let content = normalize_content(&request.content);
        let index = self.repository.build_snapshot(files, &content, cancelled)?;
        check_cancelled(cancelled)?;
        let result = self.related_index(&request, &index, SnippetSource::InMemory)?;
        check_cancelled(cancelled)?;
        Ok(result)
    }

    fn related_index(
        &self,
        request: &FindRelatedRequest,
        index: &LoadedIndex,
        source: SnippetSource<'_>,
    ) -> Result<SearchResponse> {
        let normalized = request.file_path.replace('\\', "/");
        let source_position = index
            .chunks
            .iter()
            .position(|chunk| {
                chunk.file_path == normalized
                    && chunk.start_line <= request.line
                    && request.line <= chunk.end_line
            })
            .ok_or_else(|| {
                Error::InvalidRequest(format!(
                    "no indexed chunk contains {}:{}",
                    request.file_path, request.line
                ))
            })?;
        let dimensions = index.metadata.dimensions;
        let source_start = source_position * dimensions;
        let source_vector = &index.vectors[source_start..source_start + dimensions];
        // Rounding unit vectors to i8 changes their lengths. Rank by the same
        // cosine that is reported instead of dropping candidates by raw dot product.
        let source_squared = source_vector.iter().map(|&v| i64::from(v).pow(2)).sum();
        let scores = index
            .vectors
            .chunks_exact(dimensions)
            .map(|candidate| quantized_cosine(source_vector, source_squared, candidate))
            .collect::<Vec<_>>();
        let ranked = rank_scores(&scores, request.top_k.saturating_add(1), false)
            .into_iter()
            .filter(|&position| position != source_position)
            .take(request.top_k)
            .map(|position| (position, scores[position]))
            .collect();
        response(
            &format!("Chunks related to {}:{}", request.file_path, request.line),
            ranked,
            index,
            source,
            request.max_snippet_lines,
        )
    }

    fn resolve_source(&self, source: &Path) -> Result<(PathBuf, String)> {
        let value = source.to_string_lossy();
        if value.starts_with("https://") || value.starts_with("http://") {
            let remote = RemoteRepository::acquire(&value, &self.config.cache_dir)?;
            Ok((remote.path, remote.identity))
        } else {
            let root = canonical_source_root(source)?;
            let identity = root.to_string_lossy().into_owned();
            Ok((root, identity))
        }
    }

    fn encode_query(&self, _index: &LoadedIndex, query: &str) -> Result<Vec<f32>> {
        self.repository
            .encode(&[query.to_owned()])
            .map(|mut values| values.remove(0))
    }
}

fn restore_prepared_contents<'a>(
    chunks: &mut [crate::Chunk],
    mut read_body: impl FnMut(&str) -> Result<&'a [u8]>,
) -> Result<()> {
    // LoadedIndex flattens chunks one file at a time. Index its lines once,
    // rather than decoding the same body and skipping its prefix for every chunk.
    for group in chunks.chunk_by_mut(|a, b| a.file_path == b.file_path) {
        let body = String::from_utf8_lossy(read_body(&group[0].file_path)?);
        let lines = body.lines().collect::<Vec<_>>();
        for chunk in group {
            let start = chunk.start_line.saturating_sub(1);
            let rest = lines.get(start..).unwrap_or_default();
            let count = chunk
                .end_line
                .saturating_sub(chunk.start_line)
                .saturating_add(1);
            chunk.content = rest[..count.min(rest.len())].join("\n");
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum SnippetSource<'a> {
    Local(&'a Path),
    InMemory,
}

impl SnippetSource<'_> {
    fn read(self, relative_path: &str) -> Result<String> {
        match self {
            Self::Local(root) => {
                let path = root.join(relative_path);
                let bytes = std::fs::read(&path).map_err(|error| Error::io(path, error))?;
                // Rehydrate text with the same replacement policy used during indexing.
                Ok(String::from_utf8(bytes)
                    .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned()))
            }
            Self::InMemory => Err(Error::CorruptIndex(
                "request snapshot chunk is missing its source body".into(),
            )),
        }
    }
}

fn validate_query(query: &str, top_k: usize) -> Result<()> {
    if query.trim().is_empty() {
        return Err(Error::InvalidRequest("query must not be empty".into()));
    }
    if top_k == 0 || top_k > 100 {
        return Err(Error::InvalidRequest(
            "top_k must be between 1 and 100".into(),
        ));
    }
    Ok(())
}

fn index_stats(index: &LoadedIndex) -> IndexStats {
    IndexStats {
        file_count: index.metadata.files.len(),
        chunk_count: index.chunks.len(),
        source_bytes: index
            .metadata
            .files
            .iter()
            .map(|file| file.stamp.size)
            .sum(),
        dimensions: index.metadata.dimensions,
    }
}

fn strong_lexical_matches(
    lexical: &[Bm25Match],
    chunks: &[crate::Chunk],
    query: &str,
    source: SnippetSource<'_>,
    limit: usize,
) -> Result<Vec<(usize, f32)>> {
    let query_terms = tokenize(query).into_iter().collect::<HashSet<_>>();
    if query_terms.len() < 2 || lexical.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let top_score = lexical[0].score.max(f32::EPSILON);
    let mut files = HashMap::<String, String>::new();
    let mut strong = Vec::new();
    for matched in lexical {
        let score_ratio = matched.score / top_score;
        let phrase = if matched.coverage >= 0.5 {
            let content = indexed_chunk_text(&chunks[matched.document], source, &mut files)?;
            if path_penalty(&chunks[matched.document].file_path) < 0.5
                || content.trim_start().starts_with("#[cfg(test)]")
            {
                continue;
            }
            contains_normalized_phrase(query, &content)
        } else {
            false
        };
        if !phrase && (matched.coverage < 0.8 || score_ratio < 0.7) {
            continue;
        }
        let strength = (score_ratio + matched.coverage + if phrase { 2.0 } else { 0.0 })
            * path_penalty(&chunks[matched.document].file_path);
        strong.push((matched.document, strength));
    }
    strong.sort_by(|left, right| {
        right
            .1
            .total_cmp(&left.1)
            .then_with(|| chunks[left.0].file_path.cmp(&chunks[right.0].file_path))
            .then_with(|| chunks[left.0].start_line.cmp(&chunks[right.0].start_line))
    });
    strong.truncate(limit);
    Ok(strong)
}

fn is_literal_query(query: &str) -> bool {
    let lower = query.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if [
        "not found",
        "permission denied",
        "access denied",
        "unauthorized",
        "forbidden",
        "invalid argument",
        "missing ",
        "failed to",
        "panic",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
        || lower
            .chars()
            .any(|character| matches!(character, '`' | '"' | '\'' | '{' | '}' | '='))
    {
        return true;
    }
    let terms = lower.split_whitespace().collect::<Vec<_>>();
    if !(2..=8).contains(&terms.len()) {
        return false;
    }
    let natural_connectors = [
        "a", "an", "and", "as", "at", "by", "for", "from", "how", "in", "into", "is", "of", "on",
        "the", "to", "using", "when", "where", "while", "with",
    ];
    let behavior_verbs = [
        "build",
        "call",
        "compile",
        "create",
        "define",
        "dispatch",
        "find",
        "handle",
        "hydrate",
        "implement",
        "load",
        "parse",
        "persist",
        "read",
        "record",
        "register",
        "render",
        "save",
        "schedule",
        "search",
        "send",
        "store",
        "update",
        "watch",
        "write",
    ];
    !terms.iter().any(|term| natural_connectors.contains(term))
        && !behavior_verbs.contains(&terms[0])
}

fn indexed_chunk_text(
    chunk: &crate::Chunk,
    source: SnippetSource<'_>,
    files: &mut HashMap<String, String>,
) -> Result<String> {
    if !chunk.content.is_empty() {
        return Ok(chunk.content.clone());
    }
    if !files.contains_key(&chunk.file_path) {
        files.insert(chunk.file_path.clone(), source.read(&chunk.file_path)?);
    }
    Ok(files[&chunk.file_path]
        .lines()
        .skip(chunk.start_line.saturating_sub(1))
        .take(chunk.end_line.saturating_sub(chunk.start_line) + 1)
        .collect::<Vec<_>>()
        .join("\n"))
}

fn contains_normalized_phrase(query: &str, content: &str) -> bool {
    let phrase = query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    let source = content
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    !phrase.is_empty() && source.contains(&phrase)
}

fn prioritize_evidence(
    strong_lexical: Vec<(usize, f32)>,
    definitions: Vec<(usize, f32)>,
    ranked: Vec<(usize, f32)>,
    top_k: usize,
) -> Vec<(usize, f32)> {
    let mut output = strong_lexical;
    for candidate in definitions.into_iter().chain(ranked) {
        if !output.iter().any(|existing| existing.0 == candidate.0) {
            output.push(candidate);
        }
    }
    output.truncate(top_k);
    output
}

fn normalize_content(content: &[ContentType]) -> Vec<ContentType> {
    let mut output = if content.is_empty() {
        vec![ContentType::Code]
    } else {
        content.to_vec()
    };
    output.sort_by_key(|item| *item as u8);
    output.dedup();
    output
}

fn rank_semantic(query: &[i8], vectors: &[i8], dimensions: usize, limit: usize) -> Vec<usize> {
    let scores = vectors
        .chunks_exact(dimensions)
        .map(|vector| quantized_dot(query, vector))
        .collect::<Vec<_>>();
    rank_scores(&scores, limit, false)
}

fn rank_scores(scores: &[f32], limit: usize, exclude_zero: bool) -> Vec<usize> {
    if limit == 0 {
        return Vec::new();
    }
    let mut indices = (0..scores.len())
        .filter(|index| !exclude_zero || scores[*index] > 0.0)
        .collect::<Vec<_>>();
    sort_ranked_prefix(&mut indices, limit, |left, right| {
        scores[*right]
            .total_cmp(&scores[*left])
            .then_with(|| left.cmp(right))
    });
    indices
}

fn sort_ranked_prefix(
    indices: &mut Vec<usize>,
    limit: usize,
    mut compare: impl FnMut(&usize, &usize) -> std::cmp::Ordering,
) {
    use std::cmp::Ordering::Greater;
    if limit == 0 {
        indices.clear();
        return;
    }
    if indices.len() < 2 {
        return;
    }
    // Preserve the adaptive stable sort for likely ordered inputs and when
    // most of the ranking is requested. The probe only chooses an algorithm;
    // both paths use the same total order.
    if limit >= indices.len() || indices.len() < 128 || limit >= indices.len() / 4 {
        indices.sort_by(compare);
        indices.truncate(limit);
        return;
    }
    let pairs = indices.len() - 1;
    // Sample distinct adjacent pairs with overflow-safe arithmetic.
    let forward = (0..32)
        .filter(|&i| {
            let left = (pairs / 32) * i + ((pairs % 32) * i) / 32;
            compare(&indices[left], &indices[left + 1]) != Greater
        })
        .count();
    if forward >= 24 || forward <= 8 {
        indices.sort_by(compare);
        indices.truncate(limit);
        return;
    }

    indices.select_nth_unstable_by(limit, &mut compare);
    indices.truncate(limit);
    indices.sort_unstable_by(compare);
}

fn quantized_dot(left: &[i8], right: &[i8]) -> f32 {
    left.iter()
        .zip(right)
        .map(|(left, right)| i64::from(*left) * i64::from(*right))
        .sum::<i64>() as f32
}

fn quantized_cosine(left: &[i8], left_squared: i64, right: &[i8]) -> f32 {
    if left_squared == 0 {
        return 0.0;
    }
    let (dot, right_squared) =
        left.iter()
            .zip(right)
            .fold((0_i64, 0_i64), |(dot, norm), (&a, &b)| {
                let b = i64::from(b);
                (dot + i64::from(a) * b, norm + b * b)
            });
    if right_squared == 0 {
        return 0.0;
    }
    (dot as f64 / ((left_squared as f64) * (right_squared as f64)).sqrt()).clamp(-1.0, 1.0) as f32
}

fn quantize_query(vector: Vec<f32>) -> Vec<i8> {
    vector
        .into_iter()
        .map(|value| (value.clamp(-1.0, 1.0) * 127.0).round() as i8)
        .collect()
}

fn response(
    query: &str,
    ranked: Vec<(usize, f32)>,
    index: &LoadedIndex,
    source: SnippetSource<'_>,
    max_lines: Option<usize>,
) -> Result<SearchResponse> {
    Ok(SearchResponse {
        query: query.to_owned(),
        results: collect_hits(ranked, &index.chunks, max_lines, |path| source.read(path))?,
    })
}

fn collect_hits(
    ranked: Vec<(usize, f32)>,
    chunks: &[crate::Chunk],
    max_lines: Option<usize>,
    mut read_file: impl FnMut(&str) -> Result<String>,
) -> Result<Vec<SearchResult>> {
    let mut results = Vec::with_capacity(ranked.len());
    let mut pending = Vec::new();
    for (position, score) in ranked {
        let chunk = &chunks[position];
        let content = if chunk.content.is_empty() {
            if max_lines != Some(0) {
                pending.push((
                    chunk.file_path.as_str(),
                    chunk.start_line.max(1),
                    results.len(),
                ));
            }
            None
        } else {
            snippet(&chunk.content, max_lines)
        };
        results.push(SearchResult {
            file_path: chunk.file_path.clone(),
            start_line: chunk.start_line,
            end_line: chunk.end_line,
            score,
            content,
        });
    }

    // Read each file once, keep only that file in memory, and walk forward
    // through its requested starts. Write snippets back at their original rank.
    pending.sort_unstable();
    for group in pending.chunk_by(|a, b| a.0 == b.0) {
        let body = read_file(group[0].0)?;
        let mut lines = body.lines();
        let mut at = 1;
        for &(_, start, slot) in group {
            if start > at {
                lines.nth(start - at - 1);
                at = start;
            }
            let hit = &mut results[slot];
            let available = hit
                .end_line
                .saturating_sub(hit.start_line)
                .saturating_add(1);
            let count = max_lines.unwrap_or(available).min(available);
            hit.content = Some(lines.clone().take(count).collect::<Vec<_>>().join("\n"));
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn ranked_prefix_counts_comparisons_on_finite_fixture() {
        let n = 32_768;
        let asc = (0..n)
            .map(|i| i as f32 - n as f32 / 2.0)
            .collect::<Vec<_>>();
        let desc = asc.iter().rev().copied().collect::<Vec<_>>();
        let asc_repeated = asc.iter().map(|&x| (x / 8.0).floor()).collect::<Vec<_>>();
        let desc_repeated = asc_repeated.iter().rev().copied().collect::<Vec<_>>();
        let shuffled = finite_rank_fixture(n);
        let mut cases = vec![
            ("shuffled".to_owned(), shuffled.clone()),
            ("all-equal".to_owned(), vec![1.0; n]),
            ("ascending".to_owned(), asc.clone()),
            ("descending".to_owned(), desc.clone()),
            ("ascending-repeated-8".to_owned(), asc_repeated),
            ("descending-repeated-8".to_owned(), desc_repeated),
        ];
        for distinct in [2, 8, 128] {
            cases.push((
                format!("shuffled-repeated-{distinct}"),
                shuffled
                    .iter()
                    .map(|&v| (v as i32).rem_euclid(distinct) as f32)
                    .collect(),
            ));
        }
        for (label, at) in [("early", 1), ("middle", n / 2 - 1), ("late", n - 2)] {
            for (base_label, base) in [("ascending", &asc), ("descending", &desc)] {
                let mut values = base.to_vec();
                values.swap(at, at + 1);
                cases.push((format!("{base_label}-one-swap-{label}"), values));
            }
        }
        let mut runs = desc.clone();
        for at in (31..n - 1).step_by(64) {
            runs.swap(at, at + 1);
        }
        cases.push(("descending-sparse-swaps".to_owned(), runs));
        for (name, scores) in cases {
            for limit in [1, 5, 100, 500, n] {
                let mut old_comparisons = 0usize;
                let mut old = (0..scores.len()).collect::<Vec<_>>();
                old.sort_by(|left, right| {
                    old_comparisons += 1;
                    scores[*right]
                        .total_cmp(&scores[*left])
                        .then_with(|| left.cmp(right))
                });
                old.truncate(limit);
                let mut new_comparisons = 0usize;
                let mut candidate = (0..scores.len()).collect::<Vec<_>>();
                sort_ranked_prefix(&mut candidate, limit, |left, right| {
                    new_comparisons += 1;
                    scores[*right]
                        .total_cmp(&scores[*left])
                        .then_with(|| left.cmp(right))
                });
                assert_eq!(candidate, old, "{name}, limit={limit}");
                assert_eq!(candidate, rank_scores(&scores, limit, false));
                eprintln!(
                    "rank_prefix_comparisons {name} n={} k={limit} old={old_comparisons} selected={new_comparisons}",
                    scores.len(),
                );
                // Comparison counts are diagnostics, not a cross-toolchain
                // assertion about the standard library's sorting algorithms.
            }
        }
    }

    fn rank_scores_full_sort_reference(
        scores: &[f32],
        limit: usize,
        exclude_zero: bool,
    ) -> Vec<usize> {
        let mut indices = (0..scores.len())
            .filter(|index| !exclude_zero || scores[*index] > 0.0)
            .collect::<Vec<_>>();
        indices.sort_by(|left, right| {
            scores[*right]
                .total_cmp(&scores[*left])
                .then_with(|| left.cmp(right))
        });
        indices.truncate(limit.min(indices.len()));
        indices
    }

    fn finite_rank_fixture(n: usize) -> Vec<f32> {
        // Deterministically shuffled finite score sequence, unique for this n.
        let mut order = (0..n).collect::<Vec<_>>();
        let mut state = 0x4f39_126d_u32;
        for index in (1..n).rev() {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            order.swap(index, state as usize % (index + 1));
        }
        order
            .into_iter()
            .map(|index| index as f32 - n as f32 / 2.0)
            .collect()
    }

    #[test]
    fn ranked_prefix_matches_full_total_order() {
        let special = vec![
            f32::from_bits(0xffc0_0001),
            f32::NEG_INFINITY,
            -2.5,
            -0.0,
            0.0,
            2.5,
            f32::INFINITY,
            f32::from_bits(0x7fc0_0001),
            f32::from_bits(0x7fc0_0002),
            2.5,
            -0.0,
            0.0,
            f32::from_bits(0x7fc0_0001),
        ];
        let mut cases = vec![
            vec![],
            vec![0.0],
            vec![1.0, -2.0, 1.0, 0.0, 3.0, -2.0],
            vec![4.0; 2000],
            special,
            (0..1024).map(|i| i as f32 - 512.0).collect(),
            (0..1024).rev().map(|i| i as f32 - 512.0).collect(),
        ];
        for n in [2, 3, 17, 101, 501, 1001, 8192] {
            let values = finite_rank_fixture(n);
            cases.push(values.iter().map(|v| (*v as i32 % 9) as f32).collect());
            cases.push(values);
        }
        for (case, scores) in cases.iter().enumerate() {
            for limit in [
                0,
                1,
                2,
                5,
                100,
                500,
                scores.len() / 2,
                scores.len().saturating_sub(1),
                scores.len(),
                scores.len().saturating_add(3),
                usize::MAX,
            ] {
                for exclude_zero in [false, true] {
                    assert_eq!(
                        rank_scores(scores, limit, exclude_zero),
                        rank_scores_full_sort_reference(scores, limit, exclude_zero),
                        "case={case} limit={limit} positive_only={exclude_zero}",
                    );
                }
            }
        }
        assert_eq!(
            rank_scores(&[0.0, -0.0, 0.0, -0.0], 4, false),
            vec![0, 2, 1, 3]
        );
        assert_eq!(rank_scores(&[4.0, 4.0, 4.0, 3.0], 2, false), vec![0, 1]);
        assert_eq!(
            rank_scores(&[0.0, -0.0, -1.0, 1.0, f32::NAN], 5, true),
            vec![3]
        );
    }

    #[test]
    fn restores_overlapping_chunk_lines_with_one_source_read_per_file() {
        let chunk = |file: &str, start_line, end_line| crate::Chunk {
            file_path: file.into(),
            start_line,
            end_line,
            language: None,
            content: String::new(),
        };
        let mut chunks = [
            chunk("a.sh", 1, 2),
            chunk("a.sh", 2, 4),
            chunk("b.sh", 1, 1),
            chunk("b.sh", 2, 2),
        ];
        let mut reads = Vec::new();
        restore_prepared_contents(&mut chunks, |name| {
            reads.push(name.to_owned());
            Ok(match name {
                "a.sh" => "start\r\n中文\r\n\r\nlast".as_bytes(),
                "b.sh" => b"old_\xff\r\nend\n",
                _ => unreachable!(),
            })
        })
        .unwrap();
        assert_eq!(
            chunks.map(|chunk| chunk.content),
            ["start\n中文", "中文\n\nlast", "old_�", "end"],
        );
        assert_eq!(reads, ["a.sh", "b.sh"]);
    }

    struct KeywordEmbedder;

    impl Embedder for KeywordEmbedder {
        fn id(&self) -> &str {
            "keyword-v1"
        }
        fn dimensions(&self) -> usize {
            3
        }
        fn encode(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
            Ok(texts
                .iter()
                .map(|text| {
                    let text = text.to_ascii_lowercase();
                    let mut vector = vec![
                        usize::from(text.contains("auth")) as f32,
                        usize::from(text.contains("invoice")) as f32,
                        usize::from(text.contains("parse")) as f32,
                    ];
                    let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
                    if norm > 0.0 {
                        vector.iter_mut().for_each(|value| *value /= norm);
                    }
                    vector
                })
                .collect())
        }
    }

    fn fixture() -> (tempfile::TempDir, tempfile::TempDir, SearchEngine) {
        let source = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        fs::create_dir_all(source.path().join("src")).unwrap();
        fs::write(
            source.path().join("src/auth.rs"),
            "pub fn authenticate_request() {\n    verify_token();\n}\n",
        )
        .unwrap();
        fs::write(
            source.path().join("src/billing.rs"),
            "pub fn create_invoice() {\n    charge_customer();\n}\n",
        )
        .unwrap();
        let engine =
            SearchEngine::with_embedder(SembleConfig::new(cache.path()), Arc::new(KeywordEmbedder));
        (source, cache, engine)
    }

    #[test]
    fn legal_wide_quantized_vectors_accumulate_and_rank_without_narrow_overflow() {
        // Ordinary existing arithmetic, same score ordering and explicit zero controls.
        assert_eq!(quantized_dot(&[127, -2, 0], &[1, 3, 127]), 121.0);
        assert_eq!(quantized_dot(&[0, 0], &[127, -127]), 0.0);
        let small_query = [1_i8, 0];
        let small_vectors = [1_i8, 0, 1, 0, 0, 0, -1, 0];
        assert_eq!(
            rank_semantic(&small_query, &small_vectors, 2, 4),
            vec![0, 1, 2, 3]
        );
        assert_eq!(
            rank_semantic(&small_query, &small_vectors, 2, 2),
            vec![0, 1]
        );
        assert!(rank_semantic(&small_query, &small_vectors, 2, 0).is_empty());
        assert_eq!(quantized_cosine(&[0, 0], 0, &[1, 0]), 0.0);
        assert_eq!(quantized_cosine(&[1, 0], 1, &[0, 0]), 0.0);
        assert_eq!(quantized_cosine(&[1, 0], 1, &[-1, 0]), -1.0);

        const DIMENSIONS: usize = 133_145;
        let query = vec![127_i8; DIMENSIONS];
        let mut packed = vec![127_i8; DIMENSIONS];
        packed.extend(vec![1_i8; DIMENSIONS]);
        let exact = DIMENSIONS as i64 * 127_i64 * 127_i64;
        let lower = DIMENSIONS as i64 * 127_i64;
        assert_eq!(exact, 2_147_495_705);
        assert_eq!(lower, 16_909_415);
        assert!(exact > i64::from(i32::MAX));
        assert_eq!(packed.len(), 2 * DIMENSIONS);
        assert_eq!(quantized_dot(&query, &packed[..DIMENSIONS]), exact as f32);
        assert_eq!(quantized_dot(&query, &packed[DIMENSIONS..]), lower as f32);
        assert_eq!(rank_semantic(&query, &packed, DIMENSIONS, 2), vec![0, 1]);
        assert_eq!(rank_semantic(&query, &packed, DIMENSIONS, 1), vec![0]);
    }

    #[test]
    fn surrounding_whitespace_preserves_exact_symbol_results() {
        let (source, _cache, engine) = fixture();
        let search = |query| {
            engine
                .search(SearchRequest::new(query, source.path()))
                .unwrap()
        };
        let exact = search("authenticate_request");
        assert_eq!(exact.results.len(), 1);
        assert_eq!(exact.results[0].file_path, "src/auth.rs");
        for query in [
            " authenticate_request",
            "authenticate_request\t",
            "\nmodule::authenticate_request\u{a0}",
        ] {
            let padded = search(query);
            assert_eq!(padded.query, query);
            assert_eq!(padded.results, exact.results);
        }
        assert!(search("authenticate request").results.len() > 1);
    }

    #[test]
    fn hybrid_search_returns_locations_and_bounded_snippets() {
        let (source, _cache, engine) = fixture();
        let response = engine
            .search(SearchRequest {
                query: "authenticate request".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(1),
                content: vec![ContentType::Code],
            })
            .unwrap();
        assert_eq!(response.results[0].file_path, "src/auth.rs");
        assert_eq!(
            response.results[0].content.as_deref(),
            Some("pub fn authenticate_request() {")
        );
    }

    #[test]
    fn cursor_exclusions_refresh_warm_search_and_related_queries_immediately() {
        let (source, cache, engine) = fixture();
        let query = || SearchRequest::new("authenticate_request", source.path());
        assert!(engine
            .search(query())
            .unwrap()
            .results
            .iter()
            .any(|r| r.file_path == "src/auth.rs"));
        fs::write(source.path().join(".cursorignore"), "src/auth.rs\n").unwrap();
        assert!(engine
            .search(query())
            .unwrap()
            .results
            .iter()
            .all(|r| r.file_path != "src/auth.rs"));
        assert!(engine
            .find_related(FindRelatedRequest {
                repo: source.path().into(),
                file_path: "src/auth.rs".into(),
                line: 1,
                top_k: 5,
                max_snippet_lines: Some(10),
                content: vec![ContentType::Code],
            })
            .is_err());
        let reloaded =
            SearchEngine::with_embedder(SembleConfig::new(cache.path()), Arc::new(KeywordEmbedder));
        assert!(reloaded
            .search(query())
            .unwrap()
            .results
            .iter()
            .all(|r| r.file_path != "src/auth.rs"));
        fs::remove_file(source.path().join(".cursorignore")).unwrap();
        assert!(engine
            .search(query())
            .unwrap()
            .results
            .iter()
            .any(|r| r.file_path == "src/auth.rs"));
        fs::write(source.path().join(".cursorignore"), "*\n").unwrap();
        assert!(matches!(engine.search(query()), Err(Error::EmptyIndex(_))));
    }

    #[test]
    fn bm25_recovers_lexical_matches_when_semantic_scores_are_tied() {
        let (source, _cache, engine) = fixture();
        fs::write(
            source.path().join("src/tracing.rs"),
            "pub fn write_record() {\n    let description = \"quasar chronicle telemetry durable\";\n}\n",
        )
        .unwrap();

        let response = engine
            .search(SearchRequest {
                query: "quasar chronicle telemetry durable".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .unwrap();

        assert_eq!(response.results[0].file_path, "src/tracing.rs");
    }

    #[test]
    fn complete_multi_term_matches_rank_ahead_of_inferred_definitions() {
        let (source, cache, engine) = fixture();
        fs::write(
            source.path().join("src/definitions.rs"),
            "pub fn quasar_chronicle() {}\npub fn telemetry_durable() {}\n",
        )
        .unwrap();
        fs::write(
            source.path().join("src/literal.rs"),
            "pub fn diagnostic() {\n    let message = \"quasar chronicle telemetry durable\";\n}\n",
        )
        .unwrap();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        drop(engine);
        let engine =
            SearchEngine::with_embedder(SembleConfig::new(cache.path()), Arc::new(KeywordEmbedder));

        let response = engine
            .search(SearchRequest {
                query: "quasar chronicle telemetry durable".into(),
                repo: source.path().into(),
                top_k: 5,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .unwrap();

        assert_eq!(response.results[0].file_path, "src/literal.rs");
        assert!(response
            .results
            .iter()
            .any(|result| result.file_path == "src/definitions.rs"));
    }

    #[test]
    fn prepare_reports_the_persisted_index_shape() {
        let (source, _cache, engine) = fixture();
        let stats = engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        assert_eq!(stats.file_count, 2);
        assert_eq!(stats.chunk_count, 2);
        assert!(stats.source_bytes > 0);
        assert_eq!(stats.dimensions, 3);
    }

    #[test]
    fn cached_snippets_match_fresh_search_for_legacy_text() {
        for (note, expected) in [
            (&b"caf\xc3\xa9"[..], "café"),
            (&b"caf\xe9"[..], "caf\u{fffd}"),
        ] {
            let (source, cache, engine) = fixture();
            let path = source.path().join("src/billing.rs");
            let bytes = [
                &b"pub fn billing_label() {\r\n    // "[..],
                note,
                b"\r\n}\r\n",
            ]
            .concat();
            fs::write(&path, &bytes).unwrap();
            let search = |engine: &SearchEngine| {
                let mut request = SearchRequest::new("billing_label", source.path());
                request.top_k = 1;
                engine.search(request).unwrap().results.remove(0)
            };
            let fresh = search(&engine);
            assert_eq!(fresh.file_path, "src/billing.rs");
            assert_eq!((fresh.start_line, fresh.end_line), (1, 3));
            assert_eq!(
                fresh.content,
                Some(format!("pub fn billing_label() {{\n    // {expected}\n}}"))
            );
            drop(engine);
            let reopened = SearchEngine::with_embedder(
                SembleConfig::new(cache.path()),
                Arc::new(KeywordEmbedder),
            );
            assert_eq!(search(&reopened), fresh);
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
    }

    #[test]
    fn disk_loaded_indexes_read_result_snippets_from_source() {
        let (source, cache, engine) = fixture();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        drop(engine);
        let reloaded =
            SearchEngine::with_embedder(SembleConfig::new(cache.path()), Arc::new(KeywordEmbedder));
        let response = reloaded
            .search(SearchRequest {
                query: "authenticate request".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(1),
                content: vec![ContentType::Code],
            })
            .unwrap();
        assert_eq!(
            response.results[0].content.as_deref(),
            Some("pub fn authenticate_request() {")
        );
    }

    #[test]
    fn disk_loaded_indexes_retain_bm25_search() {
        let (source, cache, engine) = fixture();
        fs::write(
            source.path().join("src/tracing.rs"),
            "pub fn write_record() {\n    let description = \"quasar chronicle telemetry durable\";\n}\n",
        )
        .unwrap();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        drop(engine);
        let reloaded =
            SearchEngine::with_embedder(SembleConfig::new(cache.path()), Arc::new(KeywordEmbedder));

        let response = reloaded
            .search(SearchRequest {
                query: "quasar chronicle telemetry durable".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .unwrap();

        assert_eq!(response.results[0].file_path, "src/tracing.rs");
    }

    #[test]
    fn warm_search_discovers_a_new_file_without_an_explicit_refresh() {
        let (source, _cache, engine) = fixture();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        fs::write(
            source.path().join("src/fresh_probe.rs"),
            "pub fn freshly_added_probe() {}\n",
        )
        .unwrap();
        let response = engine
            .search(SearchRequest::new("freshly_added_probe", source.path()))
            .unwrap();
        assert_eq!(response.results[0].file_path, "src/fresh_probe.rs");
    }

    #[test]
    fn warm_search_sees_modified_files_without_an_explicit_refresh() {
        let (source, _cache, engine) = fixture();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        fs::write(
            source.path().join("src/auth.rs"),
            "pub fn parse_request() {\n    parse_payload();\n    validate_fields();\n}\n",
        )
        .unwrap();

        let fresh = engine
            .search(SearchRequest {
                query: "parse_request".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(3),
                content: vec![ContentType::Code],
            })
            .unwrap();
        assert!(fresh.results[0]
            .content
            .as_deref()
            .unwrap_or_default()
            .contains("parse_request"));

        engine.refresh(source.path(), &[ContentType::Code]).unwrap();
        let response = engine
            .search(SearchRequest {
                query: "parse_request".into(),
                repo: source.path().into(),
                top_k: 1,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .unwrap();

        assert_eq!(response.results[0].file_path, "src/auth.rs");
        assert!(response.results[0].score >= 1.0);
    }

    #[test]
    fn explicit_refresh_makes_new_files_available_to_related_search() {
        let (source, _cache, engine) = fixture();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        fs::write(
            source.path().join("src/parser.rs"),
            "pub fn parse_document() {\n    parse_payload();\n}\n",
        )
        .unwrap();
        engine.refresh(source.path(), &[ContentType::Code]).unwrap();

        let response = engine
            .find_related(FindRelatedRequest {
                repo: source.path().into(),
                file_path: "src/parser.rs".into(),
                line: 1,
                top_k: 1,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .unwrap();

        assert_eq!(response.results.len(), 1);
        assert_ne!(response.results[0].file_path, "src/parser.rs");
    }

    #[test]
    fn prepare_removes_deleted_files_from_the_index() {
        let (source, _cache, engine) = fixture();
        engine.prepare(source.path(), &[ContentType::Code]).unwrap();
        fs::remove_file(source.path().join("src/auth.rs")).unwrap();

        let stats = engine.prepare(source.path(), &[ContentType::Code]).unwrap();

        assert_eq!(stats.file_count, 1);
        assert_eq!(stats.chunk_count, 1);
    }

    #[test]
    fn related_search_excludes_the_source_chunk() {
        let (source, _cache, engine) = fixture();
        let response = engine
            .find_related(FindRelatedRequest {
                repo: source.path().into(),
                file_path: "src/auth.rs".into(),
                line: 1,
                top_k: 1,
                max_snippet_lines: Some(2),
                content: vec![ContentType::Code],
            })
            .unwrap();
        assert_eq!(response.results.len(), 1);
        assert_ne!(response.results[0].file_path, "src/auth.rs");
    }

    #[test]
    fn disk_snippets_read_each_file_once_without_reordering_ranked_hits() {
        let chunk = |path: &str, start_line, end_line, content: &str| crate::Chunk {
            file_path: path.into(),
            start_line,
            end_line,
            language: None,
            content: content.into(),
        };
        let chunks = [
            chunk("a.rs", 3, 4, ""),
            chunk("b.rs", 2, 3, ""),
            chunk("a.rs", 2, 3, ""),
            chunk("resident.rs", 1, 2, "first\nsecond"),
            chunk("a.rs", 6, 8, ""),
        ];
        let ranking = vec![(0, 5.0), (1, 4.0), (2, 3.0), (3, 2.0), (4, 1.0)];
        for (limit, expected) in [
            (
                None,
                ["three\nfour", "β\n", "two\nthree", "first\nsecond", ""],
            ),
            (Some(1), ["three", "β", "two", "first", ""]),
        ] {
            let mut reads = Vec::new();
            let hits = collect_hits(ranking.clone(), &chunks, limit, |path| {
                reads.push(path.to_owned());
                Ok(match path {
                    "a.rs" => "one\r\ntwo\r\nthree\r\nfour",
                    "b.rs" => "α\nβ\n\n",
                    _ => panic!("resident chunk unexpectedly read"),
                }
                .into())
            })
            .unwrap();
            assert_eq!(
                hits.iter()
                    .map(|hit| hit.content.as_deref().unwrap())
                    .collect::<Vec<_>>(),
                expected
            );
            assert_eq!(
                hits.iter().map(|hit| hit.score).collect::<Vec<_>>(),
                [5.0, 4.0, 3.0, 2.0, 1.0]
            );
            reads.sort();
            assert_eq!(reads, ["a.rs", "b.rs"]);
        }
        let hidden = collect_hits(ranking, &chunks, Some(0), |_| {
            panic!("unrequested file read")
        })
        .unwrap();
        assert!(hidden.iter().all(|hit| hit.content.is_none()));
    }

    #[test]
    fn invalid_queries_fail_before_indexing() {
        let (_source, _cache, engine) = fixture();
        let request = SearchRequest::new("", "/missing");
        assert!(matches!(
            engine.search(request),
            Err(Error::InvalidRequest(_))
        ));
    }

    #[test]
    fn distinguishes_literal_fragments_from_behavior_queries() {
        assert!(is_literal_query("Semble Code Search"));
        assert!(is_literal_query(
            "MCP tool not found server not found permission denied"
        ));
        assert!(!is_literal_query(
            "dispatch built-in MCP tool calls to the registered server implementation"
        ));
        assert!(!is_literal_query("create a concurrent React DOM root"));
    }
}
