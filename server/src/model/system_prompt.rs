//! Supplemental model instructions, composed once at the provider boundary.
use std::{borrow::Cow, str::FromStr};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const MAX_SYSTEM_PROMPT_BYTES: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SystemPromptPosition {
    Before,
    #[default]
    After,
}

impl SystemPromptPosition {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Before => "before",
            Self::After => "after",
        }
    }
}

impl FromStr for SystemPromptPosition {
    type Err = Error;

    fn from_str(value: &str) -> Result<Self> {
        match value {
            "before" => Ok(Self::Before),
            "after" => Ok(Self::After),
            _ => Err(Error::Config(
                "system prompt position must be before or after".into(),
            )),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct SystemPromptConfig {
    #[serde(default, rename = "system_prompt_enabled")]
    pub enabled: bool,
    #[serde(default, rename = "system_prompt")]
    pub text: String,
    #[serde(default, rename = "system_prompt_position")]
    pub position: SystemPromptPosition,
}

impl SystemPromptConfig {
    pub fn normalized(&self) -> Result<Self> {
        let text = self.text.trim();
        if text.len() > MAX_SYSTEM_PROMPT_BYTES {
            return Err(Error::Config(format!(
                "system prompt exceeds {MAX_SYSTEM_PROMPT_BYTES} UTF-8 bytes"
            )));
        }
        Ok(Self {
            text: text.into(),
            ..self.clone()
        })
    }

    /// Never mutates the built-in prompt or treats a substring as an injection marker.
    pub fn compose<'a>(&self, builtin: &'a str) -> Cow<'a, str> {
        if !self.enabled || self.text.is_empty() {
            return Cow::Borrowed(builtin);
        }
        if builtin.is_empty() {
            return Cow::Owned(self.text.clone());
        }
        Cow::Owned(match self.position {
            SystemPromptPosition::Before => format!("{}\n\n{builtin}", self.text),
            SystemPromptPosition::After => format!("{builtin}\n\n{}", self.text),
        })
    }
}

impl super::ModelSpec {
    pub fn instructions<'a>(&self, builtin: &'a str) -> Cow<'a, str> {
        self.system_prompt
            .as_ref()
            .map_or(Cow::Borrowed(builtin), |config| config.compose(builtin))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalization_counts_utf8_bytes_after_trimming_even_when_disabled() {
        let mut config = SystemPromptConfig {
            text: format!("  {}\n", "中".repeat(10922)),
            ..Default::default()
        };
        assert_eq!(config.normalized().unwrap().text.len(), 32766);
        config.text.push('中');
        assert!(config.normalized().is_err());
        config.text = "x".repeat(MAX_SYSTEM_PROMPT_BYTES);
        assert!(config.normalized().is_ok());
        config.text.push('x');
        assert!(config.normalized().is_err());
    }

    #[test]
    fn composition_is_pure_preserves_builtin_bytes_and_handles_empty_values() {
        let mut config = SystemPromptConfig {
            enabled: true,
            text: "custom".into(),
            ..Default::default()
        };
        let builtin = "  rules\n";
        assert_eq!(config.compose(builtin), "  rules\n\n\ncustom");
        assert_eq!(config.compose(builtin), config.compose(builtin));
        config.position = SystemPromptPosition::Before;
        assert_eq!(config.compose(builtin), "custom\n\n  rules\n");
        assert_eq!(config.compose(""), "custom");
        config.enabled = false;
        assert_eq!(config.compose(builtin), builtin);
        config.enabled = true;
        config.text.clear();
        assert_eq!(config.compose(builtin), builtin);
    }
}
