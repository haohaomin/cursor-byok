//! Projects client-reported mounts; mounting and file access belong to Cursor.
use crate::cursor::protocol::proto::agent::v1 as pb;

use super::context::xml;

pub(super) fn compile(stores: &[pb::MountedAgentStore]) -> String {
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
            format!(
                "<agent_store kind=\"{kind}\" path=\"{}\" read_only=\"{}\"{alias} />",
                xml(&store.path),
                store.read_only,
            )
        })
        .collect::<Vec<_>>();
    if entries.is_empty() {
        "<agent_stores>\nNo persistent agent stores were reported as mounted by Cursor.\n</agent_stores>".into()
    } else {
        format!(
            "<agent_stores>\nPersistent agent stores reported as mounted by Cursor. Use normal file tools with the listed client paths. Do not write to stores marked read_only=\"true\". Omitted stores are unavailable; do not invent mount paths.\n{}\n</agent_stores>",
            entries.join("\n")
        )
    }
}
