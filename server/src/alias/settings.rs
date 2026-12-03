//! Bounded model-group cooldowns and attempt timeouts.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct AliasSettings {
    pub rate_limit_seconds: u64,
    pub transient_seconds: u64,
    pub authorization_seconds: u64,
    pub connect_timeout_seconds: u64,
    pub first_token_timeout_seconds: u64,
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
