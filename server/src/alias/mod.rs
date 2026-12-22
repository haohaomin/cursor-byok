//! Named model groups; configuration is independent of provider execution.
pub mod catalog;
mod configuration;
mod health;
pub(crate) use health::AliasHealth;
mod settings;

pub use configuration::*;
pub use settings::AliasSettings;
pub(crate) use settings::AliasSettingsPatch;

#[cfg(test)]
mod routing_tests;

#[cfg(test)]
mod lifecycle_tests;
