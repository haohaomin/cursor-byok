use super::sync::normalize_path;
use super::*;
use crate::store::RepositoryFile;
use semble_core::index::IndexSnapshot;
use semble_core::{embedding::Embedder, SembleConfig};
use std::sync::atomic::{AtomicUsize, Ordering};

struct CountingEmbedder(AtomicUsize);
impl Embedder for CountingEmbedder {
    fn id(&self) -> &str {
        "repository-test-v1"
    }
    fn dimensions(&self) -> usize {
        2
    }
    fn encode(&self, texts: &[String]) -> semble_core::Result<Vec<Vec<f32>>> {
        self.0.fetch_add(texts.len(), Ordering::SeqCst);
        Ok(texts
            .iter()
            .map(|text| vec![if text.contains("invoice") { 1.0 } else { 0.0 }, 1.0])
            .collect())
    }
}
fn repo() -> Repository {
    Repository {
        repo_owner: "local".into(),
        repo_name: "fixture".into(),
        relative_workspace_path: ".".into(),
        workspace_uri: "encrypted".into(),
        num_files: None,
    }
}
async fn call<T: Message + Default>(
    store: &Store,
    method: &str,
    request: &impl Message,
    engine: &Arc<SearchEngine>,
) -> T {
    let response = dispatch(
        store,
        method,
        &request.encode_to_vec(),
        Some(engine.clone()),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), 200);
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    T::decode(bytes).unwrap()
}
fn upload(id: &str, content: &str) -> UpdateRequest {
    UpdateRequest {
        codebase_id: id.into(),
        path: Some(UpdatePath::File(LocalFile {
            file: Some(File {
                path: "encrypted/invoice.rs".into(),
                contents: content.into(),
            }),
            source_path: "src/invoice.rs".into(),
            hash: hex::encode(Sha256::digest(content)),
        })),
        update_type: 1,
        ..Default::default()
    }
}
async fn handshake(store: &Store, engine: &Arc<SearchEngine>, root: &str) -> Codebase {
    let response: HandshakeResponse = call(
        store,
        "FastRepoInitHandshakeV2",
        &HandshakeRequest {
            repository: Some(repo()),
            root_hash: root.into(),
            ..Default::default()
        },
        engine,
    )
    .await;
    assert_eq!(response.status, 2);
    response.codebases.into_iter().next().unwrap()
}
fn query() -> SearchRequest {
    SearchRequest {
        query: "invoice".into(),
        repository: Some(repo()),
        top_k: 5,
        ..Default::default()
    }
}

#[tokio::test]
async fn upload_index_search_modify_delete_and_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", temp.path().join("repositories.db").display());
    let store = Store::connect(&url).await.unwrap();
    let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        embedder.clone(),
    ));
    let first = handshake(&store, &engine, "root-one").await;
    assert_eq!(first.status, 3);
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&first.codebase_id, "pub fn invoice() { /* first */ }"),
        &engine,
    )
    .await;
    let _: Empty = call(
        &store,
        "EnsureIndexCreated",
        &RepositoryRequest {
            repository: Some(repo()),
        },
        &engine,
    )
    .await;
    let encoded = embedder.0.load(Ordering::SeqCst);
    assert!(encoded > 0);
    let _: Empty = call(
        &store,
        "FastRepoSyncComplete",
        &SyncCompleteRequest {
            codebases: vec![SyncStatus {
                codebase_id: first.codebase_id.clone(),
                status: 1,
                ..Default::default()
            }],
        },
        &engine,
    )
    .await;
    assert_eq!(handshake(&store, &engine, "root-one").await.status, 1);
    assert_eq!(embedder.0.load(Ordering::SeqCst), encoded);
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    let block = result.code_results[0].code_block.as_ref().unwrap();
    assert_eq!(block.path, "encrypted/invoice.rs");
    assert!(block.contents.contains("first"));
    assert_eq!(
        block.range.as_ref().unwrap().start.as_ref().unwrap().line,
        1
    );
    store.pool().close().await;
    let store = Store::connect(&url).await.unwrap();
    assert_eq!(handshake(&store, &engine, "root-one").await.status, 1);
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert!(result.code_results[0]
        .code_block
        .as_ref()
        .unwrap()
        .contents
        .contains("first"));
    let second = handshake(&store, &engine, "root-two").await;
    assert_eq!(second.status, 2);
    assert_ne!(first.codebase_id, second.codebase_id);
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&second.codebase_id, "pub fn invoice() { /* other */ }"),
        &engine,
    )
    .await;
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert!(result.code_results[0]
        .code_block
        .as_ref()
        .unwrap()
        .contents
        .contains("other"));
    let response = dispatch(
        &store,
        "SemSearchFast",
        &SemSearchRequest {
            request: Some(query()),
        }
        .encode_to_vec(),
        Some(engine.clone()),
    )
    .await
    .unwrap();
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/connect+proto"
    );
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(bytes[0], 0);
    let size = u32::from_be_bytes(bytes[1..5].try_into().unwrap()) as usize;
    let frame = SemSearchResponse::decode(&bytes[5..5 + size]).unwrap();
    assert!(!frame.response.unwrap().code_results.is_empty());
    assert_eq!(&bytes[5 + size..], connect::encode_end_stream().as_ref());
    let mut filtered = query();
    filtered.not_glob_filter = Some("encrypted/**".into());
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &filtered, &engine).await;
    assert!(result.code_results.is_empty());
    let deletion = UpdateRequest {
        codebase_id: second.codebase_id.clone(),
        path: Some(UpdatePath::Directory(PartialPath {
            path: ".".into(),
            hash: String::new(),
        })),
        update_type: 2,
        ..Default::default()
    };
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &deletion, &engine).await;
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert!(result.code_results.is_empty());
    let removed: StatusResponse = call(
        &store,
        "RemoveRepositoryV2",
        &RepositoryRequest {
            repository: Some(repo()),
        },
        &engine,
    )
    .await;
    assert_eq!(removed.status, 4);
    assert!(store
        .repository_snapshot(&repository_id(Some(&repo())).unwrap())
        .await
        .is_err());
}

#[tokio::test]
async fn batch_updates_preserve_order_and_reject_invalid_paths_atomically() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let current = handshake(&store, &engine, "batch").await;
    let file = |wire: &str, source: &str, contents: &str| FileUpdate {
        path: Some(BatchPath::File(LocalFile {
            file: Some(File {
                path: wire.into(),
                contents: contents.into(),
            }),
            source_path: source.into(),
            hash: hex::encode(Sha256::digest(contents)),
        })),
        update_type: 1,
        ..Default::default()
    };
    let batch = UpdateRequest {
        codebase_id: current.codebase_id,
        update_type: 4,
        updates: vec![
            file("enc/old.rs", "old.rs", "fn old() {}"),
            FileUpdate {
                path: Some(BatchPath::Directory(PartialPath {
                    path: ".".into(),
                    hash: String::new(),
                })),
                update_type: 2,
                ..Default::default()
            },
            file("enc/invoice.rs", "invoice.rs", "fn invoice() {}"),
        ],
        ..Default::default()
    };
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &batch, &engine).await;
    let id = repository_id(Some(&repo())).unwrap();
    let before = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(before.files.len(), 1);
    assert_eq!(before.files[0].source_path, "invoice.rs");
    let invalid = UpdateRequest {
        updates: vec![
            file("enc/good.rs", "good.rs", "fn good() {}"),
            file("enc/bad.rs", "../bad.rs", "fn bad() {}"),
        ],
        ..batch
    };
    assert!(dispatch(
        &store,
        "FastUpdateFileV2",
        &invalid.encode_to_vec(),
        Some(engine.clone())
    )
    .await
    .is_err());
    let after = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.files.len(), 1);
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert_eq!(
        result.code_results[0].code_block.as_ref().unwrap().path,
        "enc/invoice.rs"
    );
}

#[tokio::test]
async fn native_dot_prefix_and_multi_root_paths_sync_search_and_delete() {
    native_multi_root_paths('/').await;
}

#[tokio::test]
async fn native_windows_multi_root_paths_keep_client_separators() {
    native_multi_root_paths('\\').await;
}

async fn native_multi_root_paths(separator: char) {
    let wire_path = |path: &str| path.replace('/', &separator.to_string());
    let temp = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", temp.path().join("native-paths.db").display());
    let store = Store::connect(&url).await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let current = handshake(&store, &engine, "native-paths").await;
    for (wire, source) in [
        ("./encryptedA/invoice.rs", "./workspaceA/invoice.rs"),
        ("./encryptedB/invoice.rs", "./workspaceB/invoice.rs"),
    ] {
        let mut request = upload(&current.codebase_id, "fn invoice() {}");
        let Some(UpdatePath::File(local)) = request.path.as_mut() else {
            unreachable!()
        };
        local.file.as_mut().unwrap().path = wire_path(wire);
        local.source_path = wire_path(source);
        let _: StatusResponse = call(&store, "FastUpdateFileV2", &request, &engine).await;
    }
    let id = repository_id(Some(&repo())).unwrap();
    let state = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(state.files.len(), 2);
    assert_eq!(state.files[0].source_path, "workspaceA/invoice.rs");
    let root = merkle_result(
        &PartialPath {
            path: ".".into(),
            hash: String::new(),
        },
        &state.files,
    )
    .unwrap();
    let MerkleValue::Mismatch(root) = root else {
        panic!("root mismatch expected")
    };
    assert_eq!(
        root.children
            .iter()
            .map(|p| p.path.clone())
            .collect::<Vec<_>>(),
        vec![wire_path("./encryptedA"), wire_path("./encryptedB")]
    );
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert_eq!(result.code_results.len(), 2);
    assert!(result.code_results.iter().all(|r| r
        .code_block
        .as_ref()
        .unwrap()
        .path
        .starts_with(&wire_path("./"))));
    let subtree = merkle_result(
        &PartialPath {
            path: wire_path("./encryptedA"),
            hash: String::new(),
        },
        &state.files,
    )
    .unwrap();
    let MerkleValue::Mismatch(subtree) = subtree else {
        panic!("subtree mismatch expected")
    };
    assert_eq!(
        subtree.children[0].path,
        wire_path("./encryptedA/invoice.rs")
    );
    assert_eq!(
        merkle_result(&subtree.children[0], &state.files).unwrap(),
        MerkleValue::Match(true)
    );
    let mut filtered = query();
    filtered.glob_filter = Some("./encryptedA/**".into());
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &filtered, &engine).await;
    assert_eq!(result.code_results.len(), 1);
    assert_eq!(
        result.code_results[0].code_block.as_ref().unwrap().path,
        wire_path("./encryptedA/invoice.rs")
    );
    store.pool().close().await;
    let store = Store::connect(&url).await.unwrap();
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert_eq!(result.code_results.len(), 2);
    let deletion = UpdateRequest {
        codebase_id: current.codebase_id,
        path: Some(UpdatePath::Directory(PartialPath {
            path: wire_path("./encryptedA"),
            hash: String::new(),
        })),
        update_type: 2,
        ..Default::default()
    };
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &deletion, &engine).await;
    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert_eq!(result.code_results.len(), 1);
    assert_eq!(
        result.code_results[0].code_block.as_ref().unwrap().path,
        wire_path("./encryptedB/invoice.rs")
    );
    for path in ["./../bad", "././bad", "./", ".//bad", "./C:/bad"] {
        assert!(normalize_path(path, false).is_err(), "{path}");
    }
}

#[test]
fn native_single_root_merkle_paths_preserve_dot_prefix() {
    let files = vec![RepositoryFile {
        wire_path: "./encrypted.rs".into(),
        source_path: "invoice.rs".into(),
        content: "fn invoice() {}".into(),
        hash: "file-hash".into(),
    }];
    for path in [".", "./"] {
        let MerkleValue::Mismatch(root) = merkle_result(
            &PartialPath {
                path: path.into(),
                hash: String::new(),
            },
            &files,
        )
        .unwrap() else {
            panic!("root mismatch expected")
        };
        assert_eq!(
            root.children,
            vec![PartialPath {
                path: "./encrypted.rs".into(),
                hash: "file-hash".into()
            }]
        );
        assert_eq!(
            merkle_result(&root.children[0], &files).unwrap(),
            MerkleValue::Match(true)
        );
    }
}

#[tokio::test]
async fn incomplete_sync_never_marks_repository_up_to_date() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let first = handshake(&store, &engine, "root").await;
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&first.codebase_id, "fn invoice() {}"),
        &engine,
    )
    .await;
    for status in [
        SyncStatus {
            failed_upload_count: 1,
            ..Default::default()
        },
        SyncStatus {
            failed_delete_count: 1,
            ..Default::default()
        },
        SyncStatus {
            failed_subtree_count: 1,
            ..Default::default()
        },
        SyncStatus {
            hit_iteration_limit: true,
            ..Default::default()
        },
    ] {
        let _: Empty = call(
            &store,
            "FastRepoSyncComplete",
            &SyncCompleteRequest {
                codebases: vec![SyncStatus {
                    codebase_id: first.codebase_id.clone(),
                    status: 1,
                    ..status
                }],
            },
            &engine,
        )
        .await;
        assert_eq!(handshake(&store, &engine, "root").await.status, 2);
    }
}

#[test]
fn merkle_children_preserve_encrypted_paths_and_file_hashes() {
    let files = vec![RepositoryFile {
        wire_path: "abc/def.rs".into(),
        source_path: "src/lib.rs".into(),
        content: "fn invoice() {}".into(),
        hash: "hash".into(),
    }];
    assert_eq!(
        merkle_result(
            &PartialPath {
                path: "abc/def.rs".into(),
                hash: "hash".into()
            },
            &files
        )
        .unwrap(),
        MerkleValue::Match(true)
    );
    let MerkleValue::Mismatch(root) = merkle_result(
        &PartialPath {
            path: ".".into(),
            hash: "root".into(),
        },
        &files,
    )
    .unwrap() else {
        panic!("expected children")
    };
    assert_eq!(
        root.children,
        vec![PartialPath {
            path: "abc".into(),
            hash: hex::encode(Sha256::digest("hash"))
        }]
    );
    for path in ["../bad", "/absolute", "a/../b", "a//b", "C:\\file.rs"] {
        assert!(normalize_path(path, false).is_err());
    }
}

#[tokio::test]
async fn subtree_reads_only_paths_and_hashes_from_the_active_sync() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let read = async |sync: &Codebase| {
        let body = MerkleRequest {
            codebase_id: sync.codebase_id.clone(),
            path: Some(PartialPath {
                path: "encrypted".into(),
                hash: String::new(),
            }),
            ..Default::default()
        }
        .encode_to_vec();
        let response = dispatch(&store, "SyncMerkleSubtreeV2", &body, None).await?;
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        Ok::<_, Error>(MerkleResponse::decode(bytes).unwrap().result)
    };
    let first = handshake(&store, &engine, "one").await;
    assert_eq!(
        read(&first).await.unwrap(),
        Some(MerkleValue::Mismatch(MerkleMismatch::default()))
    );
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&first.codebase_id, "text"),
        &engine,
    )
    .await;
    // Reconciliation uses the uploaded hash even when the source cannot be decoded.
    sqlx::query("UPDATE repository_files SET content = CAST(X'FF' AS TEXT)")
        .execute(store.pool())
        .await
        .unwrap();
    let second = handshake(&store, &engine, "two").await;
    assert!(matches!(read(&first).await, Err(Error::Protocol(_))));
    assert_eq!(
        read(&second).await.unwrap(),
        Some(MerkleValue::Mismatch(MerkleMismatch {
            children: vec![PartialPath {
                path: "encrypted/invoice.rs".into(),
                hash: hex::encode(Sha256::digest("text")),
            }]
        }))
    );
}

#[tokio::test]
async fn http_router_keeps_official_identity_on_upstream() {
    use crate::{
        cursor::prompting::{PromptAssets, PromptCompiler},
        model::ModelInvocation,
        provider::{Provider, ProviderStream},
    };
    use axum::{routing::post, Router};
    use tower::ServiceExt;
    struct NoProvider;
    impl Provider for NoProvider {
        fn stream(
            &self,
            _: ModelInvocation,
            _: tokio_util::sync::CancellationToken,
        ) -> ProviderStream {
            panic!("repository RPC must not invoke a chat provider")
        }
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let upstream = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new().route(
                "/aiserver.v1.RepositoryService/FastRepoInitHandshakeV2",
                post(|body: axum::body::Bytes| async move { body }),
            ),
        )
        .await
        .unwrap();
    });
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(assets),
    );
    let clients = crate::network::NetworkClients::new(store.clone());
    let proxy = CursorProxy::test_upstream(clients, address);
    let app = crate::api::cursor::router_with_proxy(
        registry,
        proxy,
        crate::cursor::services::knowledge::KnowledgeService::managed().unwrap(),
    );
    let request = HandshakeRequest {
        repository: Some(repo()),
        root_hash: "http-root".into(),
        ..Default::default()
    };
    for auth in [
        None,
        Some("Bearer official-test".to_string()),
        Some(crate::local_app::local_cursor_authorization()),
    ] {
        let local = auth.as_ref().is_some_and(|a| a != "Bearer official-test");
        let mut builder = Request::post(format!("{PREFIX}FastRepoInitHandshakeV2"))
            .header(header::CONTENT_TYPE, "application/proto");
        if let Some(auth) = auth {
            builder = builder.header(header::AUTHORIZATION, auth);
        }
        let response = app
            .clone()
            .oneshot(builder.body(Body::from(request.encode_to_vec())).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        if local {
            let response = HandshakeResponse::decode(bytes).unwrap();
            assert_eq!(response.codebases[0].status, 3);
        } else {
            assert_eq!(bytes.as_ref(), request.encode_to_vec());
            assert!(store
                .repository_snapshot(&repository_id(Some(&repo())).unwrap())
                .await
                .is_err());
        }
    }
    upstream.abort();
}

#[tokio::test]
#[ignore = "requires cached potion-code-16M-v2 model assets"]
async fn native_repository_protocol_with_real_local_model() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let cache = SembleConfig::default();
    assert!(cache
        .cache_dir
        .join("models/potion-code-16M-v2/model.safetensors")
        .is_file());
    let engine =
        tokio::task::spawn_blocking(move || Arc::new(SearchEngine::load_default(cache).unwrap()))
            .await
            .unwrap();
    let first = handshake(&store, &engine, "real-model").await;
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &upload(&first.codebase_id, "pub fn create_invoice(customer: &str) -> String { format!(\"invoice for {customer}\") }"), &engine).await;
    let result: SearchResponse = call(
        &store,
        "SearchRepositoryV2",
        &SearchRequest {
            query: "create customer billing invoice".into(),
            ..query()
        },
        &engine,
    )
    .await;
    assert_eq!(
        result.code_results[0].code_block.as_ref().unwrap().path,
        "encrypted/invoice.rs"
    );
    assert!(result.code_results[0]
        .code_block
        .as_ref()
        .unwrap()
        .contents
        .contains("create_invoice"));
    let state = store
        .repository_snapshot(&repository_id(Some(&repo())).unwrap())
        .await
        .unwrap();
    let index: IndexSnapshot = serde_json::from_str(&state.snapshot_json.unwrap()).unwrap();
    assert_eq!(index.dimensions, 256);
    assert!(index.model_id.contains("potion"));
    drop(temp);
}

#[test]
fn merkle_directory_hashes_match_native_client_vectors() {
    // Captured from Cursor 3.34.8's native MerkleClient with these exact contents.
    let files = [
        RepositoryFile {
            wire_path: "./enc/b.rs".into(),
            source_path: "b.rs".into(),
            content: "pub fn item() {}".into(),
            hash: "a8bc9e409b925a96391d1425d9cf4f3af26dd8f40433a2329a306563c2fa0b3c".into(),
        },
        RepositoryFile {
            wire_path: "./enc/src/a.rs".into(),
            source_path: "src/a.rs".into(),
            content: "pub fn invoice() {}".into(),
            hash: "36c945d219a10a7d6f6ca7d8c22bf04629851faa9227fa686d938218769226e7".into(),
        },
    ];
    for separator in ['/', '\\'] {
        let files: Vec<_> = files
            .iter()
            .cloned()
            .map(|mut file| {
                file.wire_path = file.wire_path.replace('/', &separator.to_string());
                file
            })
            .collect();
        for (path, hash) in [
            (
                "./enc/src",
                "b823bbbc9343d398f2884784eeccf990f5f07aa6c0ffb34a6076a0eab5918958",
            ),
            (
                "./enc",
                "f380dc6a73ad5fa6a9cb5d279aa791740d91bd224b54424eb22ee552d0f2bde8",
            ),
        ] {
            assert_eq!(
                merkle_result(
                    &PartialPath {
                        path: path.replace('/', &separator.to_string()),
                        hash: hash.into(),
                    },
                    &files
                )
                .unwrap(),
                MerkleValue::Match(true)
            );
        }
        let MerkleValue::Mismatch(root) = merkle_result(
            &PartialPath {
                path: ".".into(),
                hash: "different".into(),
            },
            &files,
        )
        .unwrap() else {
            panic!("root must mismatch");
        };
        assert_eq!(
            root.children[0].hash,
            "f380dc6a73ad5fa6a9cb5d279aa791740d91bd224b54424eb22ee552d0f2bde8"
        );
    }
    // Sorting by child hash, preserving duplicates, differs from sorting names.
    let repeated: Vec<_> = [
        ("one.rs", "same"),
        ("two.rs", "same"),
        ("three.rs", "other"),
    ]
    .into_iter()
    .map(|(name, content)| RepositoryFile {
        wire_path: format!("./{name}"),
        source_path: name.into(),
        content: content.into(),
        hash: hex::encode(Sha256::digest(content)),
    })
    .collect();
    assert_eq!(
        merkle_result(
            &PartialPath {
                path: ".".into(),
                hash: "e781c93cfa3c80d4f156cbe70db39431b39f9bde9e74442f03cc77d317327879".into()
            },
            &repeated
        )
        .unwrap(),
        MerkleValue::Match(true)
    );
}

#[test]
fn merkle_unknown_hashes_never_match_directories() {
    let files = [RepositoryFile {
        wire_path: "./src/a.rs".into(),
        source_path: "src/a.rs".into(),
        content: "".into(),
        hash: "".into(),
    }];
    for hash in [
        "",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ] {
        let MerkleValue::Mismatch(root) = merkle_result(
            &PartialPath {
                path: ".".into(),
                hash: hash.into(),
            },
            &files,
        )
        .unwrap() else {
            panic!("unknown hashes must mismatch");
        };
        assert_eq!(root.children[0].hash, "");
    }
}

#[tokio::test]
async fn cached_raw_line_ranges_are_reindexed_without_changing_uploaded_sources() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let counter = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        counter.clone(),
    ));
    let current = handshake(&store, &engine, "original").await;
    let content = "pub fn invoice() {\r    let x = 42;\r}";
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&current.codebase_id, content),
        &engine,
    )
    .await;
    let id = repository_id(Some(&repo())).unwrap();
    let before = store.repository_snapshot(&id).await.unwrap();
    let raw = engine
        .prepare_snapshot(
            &[semble_core::source::SnapshotFile {
                relative_path: before.files[0].source_path.clone(),
                bytes: content.as_bytes().to_vec(),
            }],
            None,
        )
        .unwrap();
    assert!(store
        .repository_save_index(
            &id,
            before.revision,
            &before.sync_id,
            &serde_json::to_string(&raw).unwrap(),
        )
        .await
        .unwrap());

    let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    let block = result.code_results[0].code_block.as_ref().unwrap();
    assert_eq!(block.contents, content.replace('\r', "\n"));
    assert_eq!(block.range.as_ref().unwrap().end.as_ref().unwrap().line, 3);
    let after = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(after.sync_id, before.sync_id);
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.files[0].content, content);
    assert_eq!(after.files[0].hash, before.files[0].hash);
    let encoded = counter.0.load(Ordering::SeqCst);
    ensure_index(&store, &id, Some(engine)).await.unwrap();
    assert_eq!(counter.0.load(Ordering::SeqCst), encoded);
}

#[tokio::test]
async fn search_ranges_include_the_last_line_with_utf16_columns() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let current = handshake(&store, &engine, "ranges").await;
    for contents in [
        "pub fn invoice() { /* 发票😀 */ }",
        "// 发票😀\npub fn invoice() {\n    42;\n} // 末行😀",
        "// 发票😀\r\npub fn invoice() {\r\n    42;\r\n} // 末行😀\r\n",
        "// 发票😀\rpub fn invoice() {\r    42;\r} // 末行😀\r",
        "// 发票😀\rpub fn invoice() {\n    42;\r\n} // 末行😀",
    ] {
        let _: StatusResponse = call(
            &store,
            "FastUpdateFileV2",
            &upload(&current.codebase_id, contents),
            &engine,
        )
        .await;
        let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
        assert!(!result.code_results.is_empty());
        for hit in result.code_results {
            let block = hit.code_block.unwrap();
            let range = block.range.unwrap();
            let start = range.start.unwrap();
            let end = range.end.unwrap();
            let editor = contents.replace("\r\n", "\n").replace('\r', "\n");
            let lines = editor.lines().collect::<Vec<_>>();
            let last_line = lines[end.line as usize - 1];
            assert_eq!(start.column, 1);
            assert_eq!(end.column as usize, last_line.encode_utf16().count() + 1);
            assert_eq!(
                block.contents,
                lines[start.line as usize - 1..end.line as usize].join("\n")
            );
        }
    }
}

#[test]
fn transcoded_uploads_preserve_native_merkle_hashes() {
    // Cursor 3.34.8 hashes its UTF-8 replacement text before legacy transcoding.
    // These hashes were captured from its decoder and native MerkleClient.
    let fixtures = [
        (
            "utf16le",
            "// invoice 你好 café Привет κόσμε\nexport function invoice_total() { return 29; }\n",
            "dd72622e5c9c63297e93d6bf3ca76f77cca8d5dd0b506e6166a19d65c4466bd6",
        ),
        (
            "windows1251",
            "// invoice Привет мир, проверка текста и стоимости счёта\nexport function invoice_total() { return 29; }\n",
            "4190512a2bf6208ea505b2a819b0f6fbcab3eb6f5c5feb01853b8070637dca48",
        ),
        (
            "gb18030",
            "// invoice 你好世界，这是用于验证账单计算和文件编码的测试。\nexport function invoice_total() { return 29; }\n",
            "3dbd1f85023f4c5bea5c54d611b8833a9c3e2a4b857064cc201af1cf09584eff",
        ),
    ];
    for (name, contents, hash) in fixtures {
        assert_ne!(hex::encode(Sha256::digest(contents)), hash);
        let mut files = Vec::new();
        super::sync::collect_update(
            Some(UpdatePath::File(LocalFile {
                file: Some(File {
                    path: format!("./encrypted/{name}.ts"),
                    contents: contents.into(),
                }),
                source_path: format!("./src/{name}.ts"),
                hash: hash.into(),
            })),
            1,
            &mut files,
            &mut Vec::new(),
        )
        .unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].content, contents);
        assert_eq!(files[0].hash, hash);
        assert_eq!(files[0].source_path, format!("src/{name}.ts"));
        assert_eq!(
            merkle_result(
                &PartialPath {
                    path: files[0].wire_path.clone(),
                    hash: hash.into(),
                },
                &files,
            )
            .unwrap(),
            MerkleValue::Match(true),
        );
    }
}

#[tokio::test]
async fn path_key_change_replaces_obsolete_wire_paths_even_with_unchanged_content() {
    let temp = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", temp.path().join("keys.db").display());
    let store = Store::connect(&url).await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let request = |key: &str| HandshakeRequest {
        repository: Some(repo()),
        root_hash: "same-content".into(),
        path_key_hash: hex::encode(Sha256::digest(key)),
        path_key_hash_type: 1,
        ..Default::default()
    };
    let method = "FastRepoInitHandshakeV2";
    let initial: HandshakeResponse = call(&store, method, &request("first"), &engine).await;
    let first = &initial.codebases[0].codebase_id;
    let contents = "pub fn invoice() {}";
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(first, contents),
        &engine,
    )
    .await;
    let _: Empty = call(
        &store,
        "FastRepoSyncComplete",
        &SyncCompleteRequest {
            codebases: vec![SyncStatus {
                codebase_id: first.clone(),
                status: 1,
                ..Default::default()
            }],
        },
        &engine,
    )
    .await;
    store.pool().close().await;
    let store = Store::connect(&url).await.unwrap();
    let same: HandshakeResponse = call(&store, method, &request("first"), &engine).await;
    assert_eq!(same.codebases[0].status, 1);
    for (kind, hash) in [
        (0, "a".repeat(64)),
        (1, "x".repeat(64)),
        (1, String::new()),
        (2, "a".repeat(64)),
    ] {
        let invalid = HandshakeRequest {
            path_key_hash_type: kind,
            path_key_hash: hash,
            ..request("first")
        };
        assert!(dispatch(
            &store,
            method,
            &invalid.encode_to_vec(),
            Some(engine.clone())
        )
        .await
        .is_err());
    }
    let mut uppercase = request("first");
    uppercase.path_key_hash.make_ascii_uppercase();
    let kept: HandshakeResponse = call(&store, method, &uppercase, &engine).await;
    assert_eq!(kept.codebases[0].status, 1);
    assert_eq!(&kept.codebases[0].codebase_id, first);
    let changed: HandshakeResponse = call(&store, method, &request("second"), &engine).await;
    assert_eq!(changed.codebases[0].status, 3);
    let second = &changed.codebases[0].codebase_id;
    assert_ne!(first, second);
    assert!(store.repository_id_for_sync(first).await.is_err());
    let id = repository_id(Some(&repo())).unwrap();
    let reset = store.repository_snapshot(&id).await.unwrap();
    assert!(reset.files.is_empty());
    assert!(reset.snapshot_json.is_none());
    let mut updated = upload(second, contents);
    let Some(UpdatePath::File(file)) = &mut updated.path else {
        unreachable!()
    };
    file.file.as_mut().unwrap().path = "new/encrypted.rs".into();
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &updated, &engine).await;
    let response: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    assert_eq!(response.code_results.len(), 1);
    assert_eq!(
        response.code_results[0].code_block.as_ref().unwrap().path,
        "new/encrypted.rs"
    );
}

#[tokio::test]
async fn damaged_cache_rebuilds_from_persisted_files_without_reupload() {
    let temp = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", temp.path().join("cache.db").display());
    let store = Store::connect(&url).await.unwrap();
    let embedder = Arc::new(CountingEmbedder(AtomicUsize::new(0)));
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        embedder.clone(),
    ));
    let current = handshake(&store, &engine, "root").await;
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &upload(&current.codebase_id, "pub fn invoice() {}"),
        &engine,
    )
    .await;
    let id = repository_id(Some(&repo())).unwrap();
    ensure_index(&store, &id, Some(engine.clone()))
        .await
        .unwrap();
    store
        .repository_sync_complete(&current.codebase_id, true)
        .await
        .unwrap();
    let state = store.repository_snapshot(&id).await.unwrap();
    let initial = state.snapshot_json.unwrap();
    let altered = |change: fn(&mut IndexSnapshot)| {
        let mut snapshot = serde_json::from_str(&initial).unwrap();
        change(&mut snapshot);
        serde_json::to_string(&snapshot).unwrap()
    };
    for broken in [
        altered(|cache| cache.model_id = "different-model-with-same-dimensions".into()),
        altered(|cache| cache.files[0].vectors.clear()),
        altered(|cache| cache.files[0].vectors[0] ^= 1),
        altered(|cache| cache.files[0].chunks[0].end_line = 1000),
        altered(|cache| cache.files[0].chunks[0].file_path = "other.rs".into()),
        altered(|cache| cache.files.clear()),
        initial[..initial.len() - 1].to_string(),
        "{}".to_owned(),
    ]
    .into_iter()
    .map(String::into_bytes)
    .chain([vec![b'{', 0xff, b'}']])
    {
        sqlx::query("UPDATE repository_indexes SET snapshot_json = CAST(? AS TEXT) WHERE id = ?")
            .bind(broken)
            .bind(&id)
            .execute(store.pool())
            .await
            .unwrap();
        let before = embedder.0.load(Ordering::SeqCst);
        let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
        assert_eq!(result.code_results.len(), 1);
        assert_eq!(
            result.code_results[0].code_block.as_ref().unwrap().contents,
            "pub fn invoice() {}"
        );
        let rebuilt = store.repository_snapshot(&id).await.unwrap();
        assert_eq!(rebuilt.revision, state.revision);
        assert_eq!(rebuilt.indexed_revision, state.revision);
        assert_eq!(rebuilt.sync_id, current.codebase_id);
        assert_eq!(rebuilt.snapshot_json.as_ref(), Some(&initial));
        // "invoice" is an exact symbol hit, so only rebuilding requires an embedding.
        assert!(embedder.0.load(Ordering::SeqCst) > before);
    }
    store.pool().close().await;
    let store = Store::connect(&url).await.unwrap();
    let before = embedder.0.load(Ordering::SeqCst);
    ensure_index(&store, &id, Some(engine.clone()))
        .await
        .unwrap();
    assert_eq!(embedder.0.load(Ordering::SeqCst), before);
    assert_eq!(handshake(&store, &engine, "root").await.status, 1);
}

mod paths;
mod rename;
