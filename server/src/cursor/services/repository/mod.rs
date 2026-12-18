//! Local BYOK RepositoryService upload, indexing, and retrieval lifecycle.
mod indexing;
mod proto;
mod sync;
mod wire;
use indexing::{ensure_index, search};
#[cfg(test)]
use sync::merkle_result;
use sync::{collect_update, MerkleTree};
#[cfg(test)]
mod tests;

use crate::{
    api::cursor::proxy::{self, CursorProxy},
    cursor::{protocol::connect, transport::TransportRegistry},
    store::Store,
    Error, Result,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Extension, State},
    http::{header, Request, Response},
};
use prost::Message;
use proto::*;
use semble_core::SearchEngine;
use sha2::{Digest, Sha256};
use std::sync::Arc;

const PREFIX: &str = "/aiserver.v1.RepositoryService/";

pub async fn handle(
    State(registry): State<TransportRegistry>,
    Extension(upstream): Extension<CursorProxy>,
    request: Request<Body>,
) -> Result<Response<Body>> {
    if !crate::local_app::request_uses_local_cursor_token(request.headers()) {
        return proxy::forward(Extension(upstream), request).await;
    }
    let method = request
        .uri()
        .path()
        .strip_prefix(PREFIX)
        .unwrap_or_default()
        .to_owned();
    let framed = request
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v.as_bytes().starts_with(b"application/connect+proto"));
    let compression = request.headers().get("connect-content-encoding").cloned();
    let body = to_bytes(request.into_body(), wire::BODY_LIMIT)
        .await
        .map_err(|error| Error::Protocol(error.to_string()))?;
    let body = wire::request_body(&body, framed, compression.as_ref())?;
    dispatch(registry.store(), &method, &body, None).await
}

async fn dispatch(
    store: &Store,
    method: &str,
    body: &[u8],
    engine: Option<Arc<SearchEngine>>,
) -> Result<Response<Body>> {
    match method {
        "FastRepoInitHandshakeV2" => {
            let request: HandshakeRequest = connect::decode_unary(body)?;
            let id = repository_id(request.repository.as_ref())?;
            if request.root_hash.is_empty() {
                return Err(Error::Protocol("root_hash is required".into()));
            }
            let path_key_hash = match (request.path_key_hash_type, request.path_key_hash.as_str()) {
                (0, "") => None,
                (1, hash) if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) => {
                    Some(hash.to_ascii_lowercase())
                }
                _ => return Err(Error::Protocol("invalid path key hash".into())),
            };
            let (status, sync_id) = store
                .repository_handshake(
                    &id,
                    &request.root_hash,
                    path_key_hash.as_deref(),
                    sync::manifest(&request)?,
                )
                .await?;
            unary(&HandshakeResponse {
                status: 2,
                codebases: vec![Codebase {
                    codebase_id: sync_id,
                    status,
                }],
            })
        }
        "FastUpdateFileV2" => {
            let request: UpdateRequest = connect::decode_unary(body)?;
            validate_id(&request.codebase_id)?;
            let mut files = Vec::new();
            let mut deletes = Vec::new();
            if request.update_type == 4 {
                if request.path.is_some() {
                    return Err(Error::Protocol("batch cannot contain a single path".into()));
                }
                for update in request.updates {
                    let path = update.path.map(|path| match path {
                        BatchPath::Directory(p) => UpdatePath::Directory(p),
                        BatchPath::File(f) => UpdatePath::File(f),
                    });
                    collect_update(path, update.update_type, &mut files, &mut deletes)?;
                }
            } else {
                if !request.updates.is_empty() {
                    return Err(Error::Protocol("file_updates requires BATCH".into()));
                }
                collect_update(request.path, request.update_type, &mut files, &mut deletes)?;
            }
            store
                .repository_upload(&request.codebase_id, &files, &deletes)
                .await?;
            unary(&StatusResponse { status: 1 })
        }
        "SyncMerkleSubtreeV2" => {
            let request: MerkleRequest = connect::decode_unary(body)?;
            validate_id(&request.codebase_id)?;
            let id = store.repository_id_for_sync(&request.codebase_id).await?;
            let snapshot = store.repository_snapshot(&id).await?;
            let tree = MerkleTree::new(&snapshot.files);
            let results = request
                .paths
                .iter()
                .map(|path| tree.result(path))
                .collect::<Result<Vec<_>>>()?;
            let result = request
                .path
                .as_ref()
                .map(|path| tree.result(path))
                .transpose()?;
            unary(&MerkleResponse {
                result,
                results: results
                    .into_iter()
                    .map(|result| MerkleResult {
                        result: Some(result),
                    })
                    .collect(),
            })
        }
        "EnsureIndexCreated" => {
            let request: RepositoryRequest = connect::decode_unary(body)?;
            let id = repository_id(request.repository.as_ref())?;
            ensure_index(store, &id, engine).await?;
            unary(&Empty {})
        }
        "FastRepoSyncComplete" => {
            let request: SyncCompleteRequest = connect::decode_unary(body)?;
            for codebase in request.codebases {
                validate_id(&codebase.codebase_id)?;
                if codebase.status == 1
                    && codebase.failed_upload_count == 0
                    && codebase.failed_delete_count == 0
                    && codebase.failed_subtree_count == 0
                    && !codebase.hit_iteration_limit
                {
                    let id = store.repository_id_for_sync(&codebase.codebase_id).await?;
                    ensure_index(store, &id, engine.clone()).await?;
                    store
                        .repository_sync_complete(&codebase.codebase_id, true)
                        .await?;
                }
            }
            unary(&Empty {})
        }
        "SemSearch" | "SemSearchFast" | "SearchRepositoryV2" => {
            let request = if method == "SearchRepositoryV2" {
                connect::decode_unary::<SearchRequest>(body)?
            } else {
                connect::decode_unary::<SemSearchRequest>(body)?
                    .request
                    .ok_or_else(|| Error::Protocol("search request is required".into()))?
            };
            let response = search(store, request, engine).await?;
            if method == "SearchRepositoryV2" {
                unary(&response)
            } else {
                streaming(&SemSearchResponse {
                    response: Some(response),
                })
            }
        }
        "RemoveRepositoryV2" => {
            let request: RepositoryRequest = connect::decode_unary(body)?;
            let id = repository_id(request.repository.as_ref())?;
            let removed = store.repository_remove(&id).await?;
            unary(&StatusResponse {
                status: if removed { 4 } else { 1 },
            })
        }
        "GetUploadLimits" => {
            connect::decode_unary::<RepositoryRequest>(body)?;
            unary(&UploadLimits {
                soft_limit: 20_000,
                hard_limit: 20_000,
            })
        }
        "GetAvailableChunkingStrategies" => {
            connect::decode_unary::<RepositoryRequest>(body)?;
            unary(&Empty {})
        }
        _ => Err(Error::Protocol(format!(
            "local RepositoryService does not implement {method}"
        ))),
    }
}

fn repository_id(repository: Option<&Repository>) -> Result<String> {
    let repository = repository.ok_or_else(|| Error::Protocol("repository is required".into()))?;
    if repository.repo_name.is_empty() || repository.repo_owner.is_empty() {
        return Err(Error::Protocol(
            "repo_name and repo_owner are required".into(),
        ));
    }
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(&(
        &repository.repo_owner,
        &repository.repo_name,
        &repository.relative_workspace_path,
    ))?)))
}
fn validate_id(id: &str) -> Result<()> {
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Error::Protocol("invalid codebase_id".into()));
    }
    Ok(())
}
fn unary(message: &impl Message) -> Result<Response<Body>> {
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/proto")
        .body(Body::from(message.encode_to_vec()))
        .expect("valid response"))
}
fn streaming(message: &impl Message) -> Result<Response<Body>> {
    let mut bytes = connect::encode_message(message)?.to_vec();
    bytes.extend_from_slice(&connect::encode_end_stream());
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/connect+proto")
        .body(Body::from(bytes))
        .expect("valid response"))
}
