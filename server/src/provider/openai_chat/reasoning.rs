//! Collect Chat reasoning_details without treating opaque payloads as display text.
use std::collections::HashMap;

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{model::ProviderReplayState, Error, Result};

const STREAMED_FIELDS: [&str; 4] = ["text", "signature", "summary", "data"];

// A model change or a different gateway must not receive another route's
// signed blocks. Never include a raw request URL in a Cursor checkpoint.
pub(super) fn route(url: &str, model: &str) -> String {
    hex::encode(
        Sha256::new()
            .chain_update(url)
            .chain_update([0])
            .chain_update(model)
            .finalize(),
    )
}

#[derive(Default)]
pub(super) struct Details {
    blocks: Vec<Value>,
    indexes: HashMap<u64, usize>,
    ids: HashMap<String, usize>,
}

impl Details {
    pub(super) fn push(&mut self, delta: &Value) -> Result<()> {
        let Some(parts) = delta.get("reasoning_details").and_then(Value::as_array) else {
            return Ok(());
        };
        for part in parts {
            let Some(fields) = part.as_object() else {
                continue;
            };
            let index = part.get("index").and_then(Value::as_u64);
            let id = part
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let indexed = index.and_then(|i| self.indexes.get(&i).copied());
            let named = id.and_then(|s| self.ids.get(s).copied());
            if matches!((indexed, named), (Some(i), Some(j)) if i != j) {
                return Err(Error::Provider(
                    "conflicting Chat reasoning block identities".into(),
                ));
            }
            // Unkeyed blocks have no evidence of sharing an identity.
            let pos = indexed.or(named).unwrap_or(self.blocks.len());
            if let Some(index) = index {
                self.indexes.insert(index, pos);
            }
            if let Some(id) = id {
                self.ids.insert(id.to_owned(), pos);
            }
            if pos == self.blocks.len() {
                self.blocks.push(part.clone());
                continue;
            }
            let block = &mut self.blocks[pos];
            for (key, value) in fields {
                let stored = &mut block[key];
                if stored.is_null() {
                    *stored = value.clone();
                } else if !value.is_null() {
                    if let (Value::String(text), Some(chunk)) = (&mut *stored, value.as_str()) {
                        if STREAMED_FIELDS.contains(&key.as_str()) {
                            text.push_str(chunk);
                            continue;
                        }
                    }
                    if stored != value {
                        return Err(Error::Provider(
                            "conflicting Chat reasoning block metadata".into(),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) fn finish(
        mut self,
        route: &str,
        text: Option<String>,
    ) -> Option<ProviderReplayState> {
        // Check after assembly, as a block can start with metadata only.
        if !self.blocks.iter().any(|block| {
            STREAMED_FIELDS
                .iter()
                .any(|key| block[*key].as_str().is_some_and(|s| !s.is_empty()))
        }) {
            return text.as_deref().map(ProviderReplayState::openai_chat);
        }
        if self.indexes.len() == self.blocks.len() {
            self.blocks.sort_by_key(|block| block["index"].as_u64());
        }
        Some(ProviderReplayState::chat_details(route, self.blocks, text))
    }
}

pub(super) fn replay<'a>(state: Option<&'a ProviderReplayState>, route: &str) -> Option<&'a Value> {
    let state = state
        .filter(|state| state.provider_kind == "openai_chat" && state.value["route"] == route)?;
    state
        .value
        .get("reasoning_details")
        .filter(|v| v.as_array().is_some_and(|a| !a.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn index_order_and_unkeyed_arrival_order_are_preserved() {
        let a = json!({"type":"reasoning.summary", "index":0, "summary":"one"});
        let b = json!({"type":"reasoning.encrypted", "index":1, "data":"two"});
        let mut details = Details::default();
        details.push(&json!({"reasoning_details":[b,a]})).unwrap();
        let result = details.finish("here", None).unwrap();
        assert_eq!(replay(Some(&result), "here"), Some(&json!([a, b])));
        assert!(replay(Some(&result), "there").is_none());

        let parts =
            json!([{"type":"reasoning.text","text":"a"}, {"type":"reasoning.text","text":"b"}]);
        let mut details = Details::default();
        details.push(&json!({"reasoning_details":parts})).unwrap();
        let result = details.finish("here", None).unwrap();
        assert_eq!(replay(Some(&result), "here"), Some(&parts));
    }

    #[test]
    fn empty_details_do_not_hide_plain_replay_or_create_a_spurious_state() {
        for text in [Some("plain"), Some(""), None] {
            let mut details = Details::default();
            details
                .push(&json!({"reasoning_details":[{}, {"index":0,"type":"reasoning.text","text":"","signature":null}]}))
                .unwrap();
            assert_eq!(
                details.finish("here", text.map(str::to_owned)),
                text.map(ProviderReplayState::openai_chat)
            );
        }
    }

    #[test]
    fn conflicting_ids_and_indices_cannot_attach_a_signature_to_a_different_block() {
        let mut details = Details::default();
        details
            .push(&json!({"reasoning_details":[
                {"type":"reasoning.text", "id":"a","index":0, "text":"A"},
                {"type":"reasoning.text", "id":"b","index":1, "text":"B"}
            ]}))
            .unwrap();
        let error = details
            .push(&json!({"reasoning_details":[
                {"type":"reasoning.text", "id":"a","index":1,"signature":"opaque"}
            ]}))
            .unwrap_err();
        assert!(!error.to_string().contains("opaque"));
    }
}
