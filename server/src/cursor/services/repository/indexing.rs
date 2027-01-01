//! Builds persisted local embeddings and retrieves source from a consistent revision.
use super::{proto::*, repository_id};
use crate::{
    store::{repository_path_key, RepositoryFile, Store},
    Error, Result,
};
use globset::Glob;
use semble_core::{index::IndexSnapshot, source::SnapshotFile, SearchEngine};
use std::{collections::BTreeMap, sync::Arc};

const INDEX_SOURCE: &str = "Cursor editor lines";

async fn load_engine(
    store: &Store,
    engine: Option<Arc<SearchEngine>>,
) -> Result<Arc<SearchEngine>> {
    match engine {
        Some(engine) => Ok(engine),
        None => crate::search::search_provider::engine(Some(store.clone())).await,
    }
}
fn bodies(files: &[RepositoryFile]) -> Vec<SnapshotFile> {
    files
        .iter()
        .map(|file| {
            // Semble recognizes LF and CRLF. Cursor also starts a line at a
            // lone CR. Keep the uploaded bytes and native sync hash intact.
            let mut bytes = file.content.as_bytes().to_vec();
            for (i, _) in file.content.match_indices('\r') {
                if bytes.get(i + 1) != Some(&b'\n') {
                    bytes[i] = b'\n';
                }
            }
            SnapshotFile {
                relative_path: file.source_path.clone(),
                bytes,
            }
        })
        .collect()
}
pub(super) async fn ensure_index(
    store: &Store,
    id: &str,
    engine: Option<Arc<SearchEngine>>,
) -> Result<(Vec<RepositoryFile>, IndexSnapshot)> {
    let engine = load_engine(store, engine).await?;
    for _ in 0..3 {
        let state = store.repository_snapshot(id).await?;
        // Source files are authoritative. A torn or obsolete derived snapshot
        // must not prevent a rebuild from the same transactional revision.
        let cached = state
            .snapshot_json
            .map(|json| serde_json::from_str::<IndexSnapshot>(&json))
            .transpose();
        let previous = match cached {
            Ok(Some(snapshot))
                if state.revision == state.indexed_revision
                    && snapshot.source_identity == INDEX_SOURCE
                    && engine.snapshot_is_current(&snapshot) =>
            {
                return Ok((state.files, snapshot));
            }
            Ok(previous) => previous,
            Err(_) => {
                tracing::warn!("rebuilding unreadable local repository index");
                None
            }
        };
        let source = bodies(&state.files);
        let worker = engine.clone();
        let mut snapshot =
            tokio::task::spawn_blocking(move || worker.prepare_snapshot(&source, previous))
                .await
                .map_err(|error| Error::Store(format!("index worker failed: {error}")))?
                .map_err(|error| Error::Store(format!("build local repository index: {error}")))?;
        snapshot.source_identity = INDEX_SOURCE.into();
        let json = serde_json::to_string(&snapshot)?;
        if store
            .repository_save_index(id, state.revision, &state.sync_id, &json)
            .await?
        {
            return Ok((state.files, snapshot));
        }
    }
    Err(Error::Protocol(
        "repository changed during index creation; retry after uploads complete".into(),
    ))
}
pub(super) async fn search(
    store: &Store,
    request: SearchRequest,
    engine: Option<Arc<SearchEngine>>,
) -> Result<SearchResponse> {
    if request.query.trim().is_empty() || !(1..=100).contains(&request.top_k) {
        return Err(Error::Protocol(
            "query and top_k in 1..100 are required".into(),
        ));
    }
    let id = repository_id(request.repository.as_ref())?;
    let engine = load_engine(store, engine).await?;
    let (files, mut snapshot) = ensure_index(store, &id, Some(engine.clone())).await?;
    let filter = |pattern: Option<&str>| -> Result<_> {
        pattern
            .filter(|p| !p.is_empty())
            .map(|p| {
                Glob::new(&repository_path_key(p))
                    .map(|glob| glob.compile_matcher())
                    .map_err(|error| Error::Protocol(format!("invalid search glob: {error}")))
            })
            .transpose()
    };
    let include = filter(request.glob_filter.as_deref())?;
    let exclude = filter(request.not_glob_filter.as_deref())?;
    let wire_paths = files
        .iter()
        .map(|file| (file.source_path.as_str(), file.wire_path.as_str()))
        .collect::<BTreeMap<_, _>>();
    snapshot.files.retain(|file| {
        wire_paths.get(file.path.as_str()).is_some_and(|path| {
            if include.is_none() && exclude.is_none() {
                return true;
            }
            let key = repository_path_key(path);
            include.as_ref().is_none_or(|glob| glob.is_match(&key))
                && exclude.as_ref().is_none_or(|glob| !glob.is_match(&key))
        })
    });
    if snapshot.files.is_empty() {
        return Ok(SearchResponse::default());
    }
    let source = bodies(&files);
    let result = tokio::task::spawn_blocking(move || {
        engine.search_prepared_snapshot(
            semble_core::SearchRequest {
                query: request.query,
                repo: id.into(),
                top_k: request.top_k as usize,
                max_snippet_lines: None,
                content: vec![],
            },
            snapshot,
            &source,
        )
    })
    .await
    .map_err(|error| Error::Store(format!("search worker failed: {error}")))?
    .map_err(|error| Error::Store(format!("local repository search: {error}")))?;
    let results = result
        .results
        .into_iter()
        .map(|hit| {
            let contents = hit.content.unwrap_or_default();
            // Cursor reads a 1-based, UTF-16 range with an exclusive end column.
            let end_column = contents
                .rsplit('\n')
                .next()
                .map_or(1, |line| line.encode_utf16().count() + 1)
                as i32;
            CodeResult {
                code_block: Some(CodeBlock {
                    path: wire_paths[hit.file_path.as_str()].into(),
                    range: Some(Range {
                        start: Some(Position {
                            line: hit.start_line as i32,
                            column: 1,
                        }),
                        end: Some(Position {
                            line: hit.end_line as i32,
                            column: end_column,
                        }),
                    }),
                    contents,
                }),
                score: hit.score,
            }
        })
        .collect();
    Ok(SearchResponse {
        code_results: results,
    })
}
