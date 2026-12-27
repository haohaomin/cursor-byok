//! Project only the directory snapshot attached by the client. Never walk the local filesystem.
use super::{pb, selection_path, xml};

const LISTING_BYTES: usize = 10_000;

pub(super) fn compile(folder: &pb::SelectedFolder) -> String {
    let mut tag = format!(
        "<folder path=\"{}\"{}",
        xml(&folder.path),
        selection_path("relative_path", folder.relative_path.as_deref())
    );
    let Some(root) = &folder.directory_tree else {
        return format!("{tag}/>");
    };
    if !root.abs_path.is_empty() && root.abs_path != folder.path {
        tag.push_str(&selection_path("abs_path", Some(&root.abs_path)));
    }
    let mut listing = String::new();
    if !list(root, 0, true, &mut listing) {
        // Retain top-level siblings when a single deep subtree consumes the budget.
        listing.clear();
        if !list(root, 0, false, &mut listing) {
            listing.push_str("...\n");
        }
    }
    format!("{tag}>\n{listing}</folder>")
}

fn list(node: &pb::LsDirectoryTreeNode, depth: usize, expand: bool, out: &mut String) -> bool {
    let mut entries = node
        .children_files
        .iter()
        .map(|f| (f.name.as_str(), None))
        .chain(node.children_dirs.iter().map(|dir| {
            let name = crate::cursor::client_path::file_name(&dir.abs_path);
            (name, Some(dir))
        }))
        .collect::<Vec<_>>();
    entries.sort_by_key(|(name, _)| *name);
    let indent = "  ".repeat(depth);
    if entries.is_empty() && !node.children_were_processed {
        return append(out, &format!("{indent}{}\n", summary(node)));
    }
    for (name, dir) in entries {
        let mut line = format!("{indent}- {}", xml(name));
        if let Some(child) = dir {
            line.push('/');
            if !expand || !child.children_were_processed {
                line.push_str(&summary(child));
            }
        }
        line.push('\n');
        if !append(out, &line) {
            return false;
        }
        if let Some(child) = dir.filter(|d| expand && d.children_were_processed) {
            if !list(child, depth + 1, true, out) {
                return false;
            }
        }
    }
    true
}

fn append(out: &mut String, line: &str) -> bool {
    if out.len() + line.len() > LISTING_BYTES - "...\n".len() {
        return false;
    }
    out.push_str(line);
    true
}

fn summary(dir: &pb::LsDirectoryTreeNode) -> String {
    let mut counts = dir.full_subtree_extension_counts.iter().collect::<Vec<_>>();
    counts.sort_unstable_by_key(|(ext, n)| (std::cmp::Reverse(**n), *ext));
    let mut hint = "...".to_string();
    if dir.num_files > 0 {
        hint.push_str(&format!(" ({} files)", dir.num_files));
    }
    for (ext, count) in counts.into_iter().take(3) {
        let ext = if ext.is_empty() {
            "no-ext".into()
        } else {
            xml(ext)
        };
        hint.push_str(&format!(" [{count} {ext}]"));
    }
    hint
}

#[cfg(test)]
mod tests {
    use super::*;
    use pb::{ls_directory_tree_node::File, LsDirectoryTreeNode as Node, SelectedFolder};

    fn file(name: &str) -> File {
        File {
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn collapsed_windows_folders_and_counts_are_stable_and_escaped() {
        let mut folder = SelectedFolder {
            path: "src".into(),
            directory_tree: Some(Node {
                abs_path: r"D:\repo\src".into(),
                children_files: vec![file("z</folder>"), file("a.rs")],
                children_dirs: vec![Node {
                    abs_path: r"D:\repo\src\lib&more\".into(),
                    num_files: 17,
                    full_subtree_extension_counts: [
                        (".ts".into(), 8),
                        (".rs".into(), 8),
                        ("".into(), 1),
                    ]
                    .into(),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..Default::default()
        };
        let rendered = compile(&folder);
        assert_eq!(
            rendered,
            concat!(
                "<folder path=\"src\" abs_path=\"D:\\repo\\src\">\n",
                "- a.rs\n- lib&amp;more/... (17 files) [8 .rs] [8 .ts] [1 no-ext]\n",
                "- z&lt;/folder&gt;\n</folder>"
            )
        );
        folder
            .directory_tree
            .as_mut()
            .unwrap()
            .children_files
            .reverse();
        let wire = prost::Message::encode_to_vec(&folder);
        let restored: SelectedFolder = prost::Message::decode(wire.as_slice()).unwrap();
        assert_eq!(compile(&restored), rendered);
    }

    #[test]
    fn posix_folder_listings_keep_literal_backslashes_in_child_names() {
        let folder = SelectedFolder {
            path: "/repo".into(),
            directory_tree: Some(Node {
                children_dirs: [r"/repo/前端\", r"/repo/后端\前端", "/repo/前端"]
                    .into_iter()
                    .map(|path| Node {
                        abs_path: path.into(),
                        children_were_processed: true,
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(
            compile(&folder),
            "<folder path=\"/repo\">\n- 前端/\n- 前端\\/\n- 后端\\前端/\n</folder>"
        );
    }

    #[test]
    fn oversized_trees_preserve_sibling_paths_and_stop_at_complete_lines() {
        let mut folder = SelectedFolder {
            path: "/root".into(),
            directory_tree: Some(Node {
                children_dirs: vec![Node {
                    abs_path: "/root/big".into(),
                    children_were_processed: true,
                    children_files: vec![file("子目录.rs"); 2000],
                    ..Default::default()
                }],
                children_files: vec![file("z.rs")],
                ..Default::default()
            }),
            ..Default::default()
        };
        assert_eq!(
            compile(&folder),
            "<folder path=\"/root\">\n- big/...\n- z.rs\n</folder>"
        );
        let root = folder.directory_tree.as_mut().unwrap();
        root.children_dirs.clear();
        root.children_files = vec![file("代码.rs"); 2000];
        let rendered = compile(&folder);
        let body = rendered
            .strip_prefix("<folder path=\"/root\">\n")
            .unwrap()
            .strip_suffix("</folder>")
            .unwrap();
        assert!(body.len() <= LISTING_BYTES);
        assert!(body.ends_with("- 代码.rs\n...\n"));
    }
}
