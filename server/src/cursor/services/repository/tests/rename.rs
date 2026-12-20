use super::*;

fn tree(path: &str, children: Vec<LocalCodebaseFileInfo>) -> LocalCodebaseFileInfo {
    let mut hashes = children
        .iter()
        .map(|child| child.hash.as_str())
        .collect::<Vec<_>>();
    hashes.sort_unstable();
    LocalCodebaseFileInfo {
        encrypted_relative_path: path.into(),
        hash: hex::encode(Sha256::digest(hashes.concat())),
        children,
    }
}

fn leaf(path: &str, contents: &str) -> LocalCodebaseFileInfo {
    LocalCodebaseFileInfo {
        encrypted_relative_path: path.into(),
        hash: hex::encode(Sha256::digest(contents)),
        children: vec![],
    }
}

fn request(root: &LocalCodebaseFileInfo, copy: bool) -> HandshakeRequest {
    HandshakeRequest {
        repository: Some(Repository {
            num_files: Some(2),
            ..repo()
        }),
        root_hash: root.hash.clone(),
        path_key_hash: "a".repeat(64),
        path_key_hash_type: 1,
        do_copy: copy,
        local_codebase_root_info: copy.then(|| root.clone()),
    }
}

#[tokio::test]
async fn native_tree_detects_rename_without_reuploading_unchanged_files() {
    exercise_rename(Some(2)).await;
}

#[tokio::test]
async fn native_tree_detects_rename_when_the_optional_count_is_missing() {
    exercise_rename(None).await;
}

async fn exercise_rename(num_files: Option<i32>) {
    let handshake = |tree: &LocalCodebaseFileInfo, copy| {
        let mut input = request(tree, copy);
        input.repository.as_mut().unwrap().num_files = num_files;
        input
    };
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let engine = Arc::new(SearchEngine::with_embedder(
        SembleConfig::new(temp.path()),
        Arc::new(CountingEmbedder(AtomicUsize::new(0))),
    ));
    let method = "FastRepoInitHandshakeV2";
    let contents = "pub fn invoice() {}";
    let root = |name: &str| {
        tree(
            "",
            vec![
                tree("enc", vec![leaf(&format!("enc/{name}"), contents)]),
                leaf("kept.rs", contents),
            ],
        )
    };
    let initial = root("old.rs");
    let renamed = root("new.rs");
    assert_eq!(initial.hash, renamed.hash);
    let fresh: HandshakeResponse = call(&store, method, &handshake(&initial, false), &engine).await;
    assert_eq!(fresh.codebases[0].status, 3);
    let first = &fresh.codebases[0].codebase_id;
    let file = |path: &str| RepositoryFile {
        wire_path: format!("./{path}"),
        source_path: path.into(),
        content: contents.into(),
        hash: leaf(path, contents).hash,
    };
    store
        .repository_upload(first, &[file("enc/old.rs"), file("kept.rs")], &[])
        .await
        .unwrap();
    let id = repository_id(Some(&repo())).unwrap();
    ensure_index(&store, &id, Some(engine.clone()))
        .await
        .unwrap();
    store.repository_sync_complete(first, true).await.unwrap();
    let challenge: HandshakeResponse =
        call(&store, method, &handshake(&renamed, false), &engine).await;
    assert_eq!(challenge.codebases[0].status, 4);
    let mut incomplete = handshake(&renamed, true);
    incomplete
        .local_codebase_root_info
        .as_mut()
        .unwrap()
        .children
        .pop();
    assert!(dispatch(&store, method, &incomplete.encode_to_vec(), None)
        .await
        .is_err());
    let state = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(state.files.len(), 2);
    assert_eq!(&state.sync_id, first);
    let same: HandshakeResponse = call(&store, method, &handshake(&initial, true), &engine).await;
    assert_eq!(same.codebases[0].status, 1);
    let next: HandshakeResponse = call(&store, method, &handshake(&renamed, true), &engine).await;
    assert_eq!(next.codebases[0].status, 2);
    let current = &next.codebases[0].codebase_id;
    assert_ne!(current, first);
    assert!(store
        .repository_upload(first, &[file("enc/old.rs")], &[])
        .await
        .is_err());
    let state = store.repository_snapshot(&id).await.unwrap();
    assert_eq!(state.files.len(), 1);
    assert_eq!(state.files[0].wire_path, "./kept.rs");
    store
        .repository_upload(current, &[file("enc/new.rs")], &[])
        .await
        .unwrap();
    let response: SearchResponse = call(&store, "SearchRepositoryV2", &query(), &engine).await;
    let mut paths = response
        .code_results
        .into_iter()
        .map(|hit| hit.code_block.unwrap().path)
        .collect::<Vec<_>>();
    paths.sort();
    assert_eq!(paths, ["./enc/new.rs", "./kept.rs"]);
}

#[test]
fn manifest_checks_complete_tree_before_pruning() {
    let a = leaf("a", "a");
    let b = leaf("b", "b");
    let root = tree("", vec![a.clone(), b.clone()]);
    let mut partial = request(&root, true);
    partial.repository.as_mut().unwrap().num_files = Some(3);
    assert!(sync::manifest(&partial).is_err());
    let mut wrong_root = request(&root, true);
    wrong_root.root_hash = "f".repeat(64);
    assert!(sync::manifest(&wrong_root).is_err());
    let mut missing = request(&root, false);
    missing.do_copy = true;
    assert!(sync::manifest(&missing).is_err());
    let mut corrupt = tree("dir", vec![leaf("dir/file", "a")]);
    corrupt.hash = b.hash.clone();
    for invalid in [
        tree("", vec![a.clone(), leaf("./a", "b")]),
        tree("", vec![a.clone(), leaf("other/b", "b")]),
        tree("", vec![a.clone(), leaf("../b", "b")]),
        tree("", vec![a.clone(), corrupt]),
        tree(
            "",
            vec![
                a,
                LocalCodebaseFileInfo {
                    hash: "short".into(),
                    ..b
                },
            ],
        ),
    ] {
        assert!(sync::manifest(&request(&invalid, true)).is_err());
    }
}

#[test]
fn single_populated_workspace_inherits_its_validated_digest() {
    let workspace = tree("enc", vec![leaf(r"enc\a", "a"), leaf(r"enc\b", "b")]);
    let mut root = LocalCodebaseFileInfo {
        encrypted_relative_path: String::new(),
        hash: workspace.hash.clone(),
        children: vec![workspace],
    };
    let crate::store::RepositoryManifest::Files(files) =
        sync::manifest(&request(&root, true)).unwrap()
    else {
        panic!()
    };
    assert!(files.contains_key("enc/a"));
    root.children[0].children[0].hash = "0".repeat(64);
    assert!(sync::manifest(&request(&root, true)).is_err());
    let mut empty = request(&tree("", vec![]), true);
    empty.repository.as_mut().unwrap().num_files = Some(0);
    assert!(sync::manifest(&empty).is_ok());
}

#[tokio::test]
async fn stale_file_tree_cannot_remove_files_after_root_or_key_changes() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let root = tree("", vec![leaf("a", "a"), leaf("b", "b")]);
    let method = "FastRepoInitHandshakeV2";
    let id = repository_id(Some(&repo())).unwrap();
    let init = request(&root, false);
    dispatch(&store, method, &init.encode_to_vec(), None)
        .await
        .unwrap();
    let sync_id = store.repository_snapshot(&id).await.unwrap().sync_id;
    let file = RepositoryFile {
        wire_path: r".\current".into(),
        source_path: "current".into(),
        content: "a".into(),
        hash: root.children[0].hash.clone(),
    };
    store
        .repository_upload(&sync_id, &[file], &[])
        .await
        .unwrap();
    let mut other_key = request(&root, true);
    other_key.path_key_hash = "b".repeat(64);
    let other_root = tree("", vec![leaf("a", "a"), leaf("b", "updated")]);
    for stale in [other_key, request(&other_root, true)] {
        assert!(dispatch(&store, method, &stale.encode_to_vec(), None)
            .await
            .is_err());
        let state = store.repository_snapshot(&id).await.unwrap();
        assert_eq!(state.sync_id, sync_id);
        assert_eq!(state.revision, 1);
        assert_eq!(state.files[0].wire_path, r".\current");
    }
}
