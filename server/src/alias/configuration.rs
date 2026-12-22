//! Stable model-group and member identities, with ordered source configuration.
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const ALIAS_ID_PREFIX: &str = "alias:";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum AliasSource {
    /// NULL means a previously configured API source has been deleted.
    Api {
        model_hash: Option<String>,
    },
    Plugin {
        model_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct AliasTargetInput {
    /// Omit for a new member; retain when toggling or reordering an existing one.
    pub id: Option<String>,
    pub source: AliasSource,
    pub enabled: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ReturnMode {
    #[default]
    NewSessions,
    Immediate,
}

impl ReturnMode {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::NewSessions => "new_sessions",
            Self::Immediate => "immediate",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct AliasInput {
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub sticky: bool,
    #[serde(default)]
    pub return_mode: ReturnMode,
    pub targets: Vec<AliasTargetInput>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Alias {
    pub id: String,
    #[serde(flatten)]
    pub config: AliasInput,
    pub sort_order: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

pub(crate) fn normalize(input: &AliasInput) -> Result<AliasInput> {
    let mut input = input.clone();
    input.display_name = input.display_name.trim().to_owned();
    if input.display_name.is_empty() || input.display_name.chars().count() > 128 {
        return Err(Error::Config(
            "model group name must contain 1–128 characters".into(),
        ));
    }
    let mut ids = HashSet::new();
    let mut sources = HashSet::new();
    for target in &input.targets {
        if let Some(id) = &target.id {
            if uuid::Uuid::parse_str(id).is_err() || !ids.insert(id) {
                return Err(Error::Config(
                    "model group member IDs must be unique UUIDs".into(),
                ));
            }
        }
        match &target.source {
            AliasSource::Api {
                model_hash: Some(hash),
            } => {
                // Migration 0004 preserves the old eight-digit model key.
                // The store still requires exact source identity/existence in its
                // write transaction; this only validates its shape.
                if !matches!(hash.len(), 8 | 16)
                    || !hash
                        .bytes()
                        .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                {
                    return Err(Error::Config("invalid API model identity".into()));
                }
            }
            AliasSource::Api { model_hash: None } => {
                if target.id.is_none() {
                    return Err(Error::Config(
                        "new group members require an existing source".into(),
                    ));
                }
                // Several independently deleted API members can coexist.
                continue;
            }
            AliasSource::Plugin { model_id } => {
                if crate::plugin::parse_model_id(model_id).is_none()
                    || model_id.chars().any(char::is_whitespace)
                {
                    return Err(Error::Config("invalid plugin model identity".into()));
                }
            }
        }
        if !sources.insert(&target.source) {
            return Err(Error::Config(
                "model group sources must be unique, including disabled members".into(),
            ));
        }
    }
    if input.targets.is_empty() {
        input.enabled = false;
    }
    Ok(input)
}

fn default_true() -> bool {
    true
}
