use super::*;

fn update(codebase: &Codebase, path: &str, contents: &str) -> UpdateRequest {
    let mut request = upload(&codebase.codebase_id, contents);
    let Some(UpdatePath::File(local)) = &mut request.path else {
        unreachable!()
    };
    local.file.as_mut().unwrap().path = path.into();
    request
}

async fn fixture() -> (tempfile::TempDir, Store, Arc<SearchEngine>, Codebase) {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        temp.path().join("paths.db").display()
    ))
    .await
    .unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let current = handshake(&store, &engine, "root").await;
    let _: StatusResponse = call(
        &store,
        "FastUpdateFileV2",
        &update(
            &current,
            r".\encrypted\invoice.rs",
            "fn invoice() { /* old */ }",
        ),
        &engine,
    )
    .await;
    (temp, store, engine, current)
}

#[tokio::test]
async fn renamed_path_style_replaces_the_same_file_across_restart() {
    let (temp, store, engine, current) = fixture().await;
    let _: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        temp.path().join("paths.db").display()
    ))
    .await
    .unwrap();
    for path in [
        "encrypted/invoice.rs",
        "./encrypted/invoice.rs",
        r"encrypted\invoice.rs",
    ] {
        let _: StatusResponse = call(
            &store,
            "FastUpdateFileV2",
            &update(&current, path, "fn invoice() { /* revised */ }"),
            &engine,
        )
        .await;
        let result: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
        assert_eq!(result.code_results.len(), 1);
        let block = result.code_results[0].code_block.as_ref().unwrap();
        assert!(block.contents.contains("revised"));
        assert_eq!(block.path, path);
    }
}

#[tokio::test]
async fn inclusion_and_exclusion_use_the_same_paths_as_the_file_tree() {
    let (_temp, store, engine, _current) = fixture().await;
    for pattern in [
        "encrypted/**",
        "./encrypted/**",
        r"encrypted\**",
        r".\encrypted\**",
    ] {
        let mut request = query();
        request.glob_filter = Some(pattern.into());
        let result: SearchResponse = call(&store, "SearchRepositoryV2", &request, &engine).await;
        assert_eq!(result.code_results.len(), 1, "{pattern}");
        assert_eq!(
            result.code_results[0].code_block.as_ref().unwrap().path,
            r".\encrypted\invoice.rs"
        );
        request.not_glob_filter = request.glob_filter.take();
        let result: SearchResponse = call(&store, "SearchRepositoryV2", &request, &engine).await;
        assert!(result.code_results.is_empty(), "{pattern}");
    }
}

#[tokio::test]
async fn mixed_directory_delete_removes_already_stored_and_queued_files_only_below_the_directory() {
    let (_temp, store, engine, current) = fixture().await;
    let file = |path: &str, source: &str| {
        let Some(UpdatePath::File(mut local)) = update(&current, path, "fn invoice() {}").path
        else {
            unreachable!()
        };
        local.source_path = source.into();
        FileUpdate {
            path: Some(BatchPath::File(local)),
            update_type: 1,
            ..Default::default()
        }
    };
    let batch = UpdateRequest {
        codebase_id: current.codebase_id.clone(),
        update_type: 4,
        updates: vec![
            file("./encrypted/new.rs", "src/new.rs"),
            file("./encrypted-other/keep.rs", "src/keep.rs"),
            FileUpdate {
                path: Some(BatchPath::Directory(PartialPath {
                    path: "encrypted".into(),
                    hash: String::new(),
                })),
                update_type: 2,
                ..Default::default()
            },
            file(r".\encrypted\after.rs", "src/after.rs"),
        ],
        ..Default::default()
    };
    let _: StatusResponse = call(&store, "FastUpdateFileV2", &batch, &engine).await;
    let id = repository_id(Some(&repo())).unwrap();
    let state = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(
        state
            .files
            .iter()
            .map(|f| f.source_path.as_str())
            .collect::<Vec<_>>(),
        ["src/after.rs", "src/keep.rs"]
    );
}
