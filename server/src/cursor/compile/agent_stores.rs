//! Projects client-reported mounts; mounting and file access belong to Cursor.
use crate::cursor::protocol::proto::agent::v1 as pb;

use super::context::xml;

const DYNAMIC_MOUNT: &str = "For a store ID that has been provided to you, use /cursor/stores/&lt;store-id&gt; with normal file tools. Cursor mounts it on first access only when authorized; unauthorized paths do not exist. Access changes can take up to ten minutes to appear. Do not guess store IDs.";

pub(super) fn compile(stores: &[pb::MountedAgentStore], dynamic_mount_enabled: bool) -> String {
    let entries = stores
        .iter()
        .filter(|store| !store.path.trim().is_empty())
        .map(|store| {
            use pb::MountedAgentStoreKind as Kind;
            let kind = match Kind::try_from(store.kind) {
                Ok(Kind::Self_) => "self",
                Ok(Kind::Peer) => "peer",
                Ok(Kind::Share) => "share",
                Ok(Kind::Principal) => "principal",
                Ok(Kind::Unspecified) | Err(_) => "unspecified",
            };
            let alias = store
                .alias
                .as_deref()
                .filter(|alias| !alias.is_empty())
                .map(|alias| format!(" alias=\"{}\"", xml(alias)))
                .unwrap_or_default();
            let inherited = store
                .inherited_from_path
                .as_deref()
                .map(|path| format!(" inherited_from_path=\"{}\"", xml(path)))
                .unwrap_or_default();
            format!(
                "<agent_store kind=\"{kind}\" path=\"{}\" read_only=\"{}\"{alias}{inherited} />",
                xml(&store.path),
                store.read_only,
            )
        })
        .collect::<Vec<_>>();
    if entries.is_empty() {
        let dynamic = if dynamic_mount_enabled {
            format!("\n{DYNAMIC_MOUNT}")
        } else {
            String::new()
        };
        format!("<agent_stores>\nNo persistent agent stores were reported as mounted by Cursor.{dynamic}\n</agent_stores>")
    } else {
        let inheritance = if stores
            .iter()
            .any(|store| !store.path.trim().is_empty() && store.inherited_from_path.is_some())
        {
            " inherited_from_path identifies a client-reported symlink target; a self store with this attribute shares the parent agent's store rather than an independent copy."
        } else {
            ""
        };
        let access = if dynamic_mount_enabled {
            DYNAMIC_MOUNT
        } else {
            "Omitted stores are unavailable; do not invent mount paths."
        };
        format!(
            "<agent_stores>\nPersistent agent stores reported as mounted by Cursor. Use normal file tools with the listed client paths. Do not write to stores marked read_only=\"true\". {access}{inheritance}\n{}\n</agent_stores>",
            entries.join("\n")
        )
    }
}
