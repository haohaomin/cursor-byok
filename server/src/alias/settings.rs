//! Bounded model-group cooldowns and attempt timeouts.
use crate::{Error, Result};
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct AliasSettings {
    pub rate_limit_seconds: u64,
    pub transient_seconds: u64,
    pub authorization_seconds: u64,
    pub connect_timeout_seconds: u64,
    pub first_token_timeout_seconds: u64,
}

/// Values deliberately edited by the caller; an omitted value is left alone.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AliasSettingsPatch {
    #[serde(default, deserialize_with = "present_seconds")]
    rate_limit_seconds: Option<u64>,
    #[serde(default, deserialize_with = "present_seconds")]
    transient_seconds: Option<u64>,
    #[serde(default, deserialize_with = "present_seconds")]
    authorization_seconds: Option<u64>,
    #[serde(default, deserialize_with = "present_seconds")]
    connect_timeout_seconds: Option<u64>,
    #[serde(default, deserialize_with = "present_seconds")]
    first_token_timeout_seconds: Option<u64>,
}

fn present_seconds<'de, D>(deserializer: D) -> std::result::Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    u64::deserialize(deserializer).map(Some)
}

impl AliasSettingsPatch {
    pub(crate) fn merge(self, current: &AliasSettings) -> AliasSettings {
        AliasSettings {
            rate_limit_seconds: self
                .rate_limit_seconds
                .unwrap_or(current.rate_limit_seconds),
            transient_seconds: self.transient_seconds.unwrap_or(current.transient_seconds),
            authorization_seconds: self
                .authorization_seconds
                .unwrap_or(current.authorization_seconds),
            connect_timeout_seconds: self
                .connect_timeout_seconds
                .unwrap_or(current.connect_timeout_seconds),
            first_token_timeout_seconds: self
                .first_token_timeout_seconds
                .unwrap_or(current.first_token_timeout_seconds),
        }
    }
}

impl Default for AliasSettings {
    fn default() -> Self {
        Self {
            rate_limit_seconds: 60,
            transient_seconds: 30,
            authorization_seconds: 600,
            connect_timeout_seconds: 10,
            first_token_timeout_seconds: 60,
        }
    }
}

impl AliasSettings {
    pub fn validate(&self) -> Result<()> {
        if !(1..=2_592_000).contains(&self.rate_limit_seconds)
            || !(1..=2_592_000).contains(&self.transient_seconds)
            || !(600..=2_592_000).contains(&self.authorization_seconds)
        {
            return Err(Error::Config("model group cooldowns must be 1 second–30 days; authorization requires at least 600 seconds".into()));
        }
        if !(1..=86_400).contains(&self.connect_timeout_seconds)
            || !(1..=86_400).contains(&self.first_token_timeout_seconds)
        {
            return Err(Error::Config(
                "model group timeouts must be 1–86400 seconds".into(),
            ));
        }
        Ok(())
    }
}
