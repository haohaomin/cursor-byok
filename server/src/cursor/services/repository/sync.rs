//! Validates uploaded paths and reconciles encrypted Merkle tree entries.
use super::proto::*;
use crate::{
    store::{repository_path_key, RepositoryFile, RepositoryManifest},
    Error, Result,
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn normalize_path(path: &str, root: bool) -> Result<String> {
    if root && matches!(path, "." | "./" | ".\\") {
        return Ok(".".into());
    }
    let relative = repository_path_key(path);
    if path.len() > 4096
        || path.contains(['\0', ':'])
        || relative
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(Error::Protocol("invalid repository relative path".into()));
    }
    Ok(relative)
}
pub(super) fn collect_update(
    path: Option<UpdatePath>,
    kind: i32,
    files: &mut Vec<RepositoryFile>,
    deletes: &mut Vec<String>,
) -> Result<()> {
    let path = path.ok_or_else(|| Error::Protocol("update path is required".into()))?;
    if kind == 2 {
        let wire = match path {
            UpdatePath::Directory(p) => p.path,
            UpdatePath::File(f) => {
                f.file
                    .ok_or_else(|| Error::Protocol("file is required".into()))?
                    .path
            }
        };
        let wire = normalize_path(&wire, true)?;
        let prefix = format!("{wire}/");
        files.retain(|file| {
            let path = repository_path_key(&file.wire_path);
            wire != "." && path != wire && !path.starts_with(&prefix)
        });
        deletes.push(wire);
        return Ok(());
    }
    if !matches!(kind, 1 | 3) {
        return Err(Error::Protocol("unsupported update_type".into()));
    }
    if let UpdatePath::File(local) = path {
        let file = local
            .file
            .ok_or_else(|| Error::Protocol("file is required".into()))?;
        if file.contents.len() > 1_000_000 {
            return Err(Error::Protocol(
                "file exceeds 1 MB local index limit".into(),
            ));
        }
        normalize_path(&file.path, false)?;
        files.push(RepositoryFile {
            wire_path: file.path,
            source_path: normalize_path(&local.source_path, false)?,
            content: file.contents,
            hash: local.hash,
        });
    }
    Ok(())
}
fn directory_hash<'a>(children: impl Iterator<Item = &'a str>) -> String {
    let mut hashes: Vec<_> = children.collect();
    if hashes.iter().any(|hash| hash.is_empty()) {
        return String::new();
    }
    hashes.sort_unstable();
    let mut digest = Sha256::new();
    for hash in hashes {
        digest.update(hash.as_bytes());
    }
    hex::encode(digest.finalize())
}

fn is_tree_digest(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

// Native Merkle roots omit file names. The copy handshake supplies encrypted
// paths without the leading dot used by file uploads. num_files is optional,
// so a verifiable root alone also needs the path comparison.
pub(super) fn manifest(request: &HandshakeRequest) -> Result<RepositoryManifest> {
    let count = request.repository.as_ref().and_then(|repo| repo.num_files);
    let invalid = || Error::Protocol("invalid repository file tree".into());
    if count.is_some_and(|n| !(0..=20_000).contains(&n)) {
        return Err(invalid());
    }
    if !request.do_copy && request.local_codebase_root_info.is_none() {
        return Ok(if count.is_some() || is_tree_digest(&request.root_hash) {
            RepositoryManifest::Request
        } else {
            RepositoryManifest::Unavailable
        });
    }
    let root = request
        .local_codebase_root_info
        .as_ref()
        .ok_or_else(invalid)?;
    if !request.do_copy
        || !root.encrypted_relative_path.is_empty()
        || root.hash != request.root_hash
    {
        return Err(invalid());
    }
    let mut files = BTreeMap::new();
    let mut pending = vec![(String::new(), root)];
    while let Some((parent, directory)) = pending.pop() {
        // With only one populated workspace, the native multi-root wrapper
        // carries that workspace's digest. Validate the child normally below.
        let single_workspace = parent.is_empty()
            && matches!(directory.children.as_slice(), [child]
                if !child.children.is_empty() && child.hash == directory.hash);
        if !single_workspace
            && directory.hash
                != directory_hash(directory.children.iter().map(|node| node.hash.as_str()))
        {
            return Err(invalid());
        }
        let mut siblings = BTreeSet::new();
        for node in &directory.children {
            let path = normalize_path(&node.encrypted_relative_path, false)?;
            if path.rsplit_once('/').map_or("", |(prefix, _)| prefix) != parent
                || !siblings.insert(path.to_owned())
                || !is_tree_digest(&node.hash)
            {
                return Err(invalid());
            }
            if node.children.is_empty() {
                files.insert(path, node.hash.clone());
                if files.len() > 20_000 {
                    return Err(invalid());
                }
            } else {
                pending.push((path, node));
            }
        }
    }
    if count.is_some_and(|n| n as usize != files.len()) {
        return Err(invalid());
    }
    Ok(RepositoryManifest::Files(files))
}

// Built once per request from the same transactional file snapshot.
// Native MerkleClient hashes the sorted child hash strings, including duplicates.
#[derive(Default)]
struct MerkleNode {
    wire_path: String,
    hash: String,
    children: BTreeSet<String>,
}
pub(super) struct MerkleTree(BTreeMap<String, MerkleNode>);
impl MerkleTree {
    pub(super) fn new(files: &[(String, String)]) -> Self {
        let mut nodes = BTreeMap::<String, MerkleNode>::new();
        nodes.insert(String::new(), MerkleNode::default());
        for (wire_path, hash) in files {
            let key = repository_path_key(wire_path);
            let parts: Vec<_> = key.split('/').collect();
            let leading = if wire_path.starts_with("./") || wire_path.starts_with(".\\") {
                "./"
            } else {
                ""
            };
            let mut parent = String::new();
            for (index, part) in parts.iter().enumerate() {
                let key = if parent.is_empty() {
                    (*part).to_owned()
                } else {
                    format!("{parent}/{part}")
                };
                nodes
                    .get_mut(&parent)
                    .expect("parent was inserted")
                    .children
                    .insert(key.clone());
                let node = nodes.entry(key.clone()).or_default();
                node.wire_path = format!("{leading}{key}");
                if wire_path.contains('\\') {
                    node.wire_path = node.wire_path.replace('/', "\\");
                }
                if index + 1 == parts.len() {
                    node.hash = hash.clone();
                }
                parent = key;
            }
        }
        let mut paths: Vec<_> = nodes.keys().cloned().collect();
        paths.sort_by_key(|path| std::cmp::Reverse(path.len()));
        for path in paths {
            let node = &nodes[&path];
            if node.children.is_empty() {
                continue;
            }
            let hash = directory_hash(node.children.iter().map(|child| nodes[child].hash.as_str()));
            nodes.get_mut(&path).expect("node exists").hash = hash;
        }
        Self(nodes)
    }
    pub(super) fn result(&self, path: &PartialPath) -> Result<MerkleValue> {
        let normalized = normalize_path(&path.path, true)?;
        let key = if normalized == "." { "" } else { &normalized };
        let node = self.0.get(key);
        if node.is_some_and(|node| !path.hash.is_empty() && node.hash == path.hash) {
            return Ok(MerkleValue::Match(true));
        }
        let children = node
            .into_iter()
            .flat_map(|node| node.children.iter())
            .map(|key| {
                let child = &self.0[key];
                PartialPath {
                    path: child.wire_path.clone(),
                    hash: child.hash.clone(),
                }
            })
            .collect();
        Ok(MerkleValue::Mismatch(MerkleMismatch { children }))
    }
}
#[cfg(test)]
pub(super) fn merkle_result(path: &PartialPath, files: &[RepositoryFile]) -> Result<MerkleValue> {
    let hashes = files
        .iter()
        .map(|f| (f.wire_path.clone(), f.hash.clone()))
        .collect::<Vec<_>>();
    MerkleTree::new(&hashes).result(path)
}
