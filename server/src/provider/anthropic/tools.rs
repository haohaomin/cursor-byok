//! Resolve streamed tool inputs before the model cycle can authorize execution.
use std::collections::HashMap;

use serde_json::Value;

use crate::{provider::FinishReason, Error, Result};

#[derive(Default)]
pub(super) struct ToolInputs {
    pub(super) seen: bool,
    malformed: bool,
    inline: HashMap<usize, InlineInput>,
}

struct InlineInput {
    initial: Value,
    repeated: String,
}

impl ToolInputs {
    // Defer failure so a subsequent refusal or token limit remains terminal.
    pub(super) fn conflict(&mut self, tool: bool) {
        self.seen |= tool;
        self.malformed = true;
    }

    pub(super) fn identity<'a>(&mut self, block: &'a Value) -> Option<(&'a str, &'a str)> {
        self.seen = true;
        let field = |key: &str| {
            block
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
        };
        let identity = field("id").zip(field("name"));
        self.malformed |= identity.is_none();
        identity
    }

    /// An empty object starts a normal stream. A complete object in the
    /// first frame is delivered once, even if a gateway later repeats it.
    pub(super) fn start(&mut self, index: usize, block: &Value) -> Option<String> {
        let input = block.get("input")?;
        let Some(object) = input.as_object() else {
            self.malformed = true;
            return None;
        };
        if object.is_empty() {
            return None;
        }
        self.inline.insert(
            index,
            InlineInput {
                initial: input.clone(),
                repeated: String::new(),
            },
        );
        Some(input.to_string())
    }

    pub(super) fn delta(&mut self, index: usize, delta: &Value, open: bool) -> Option<String> {
        let Some(text) = delta
            .get("partial_json")
            .and_then(Value::as_str)
            .filter(|_| open)
        else {
            self.malformed = true;
            return None;
        };
        if let Some(input) = self.inline.get_mut(&index) {
            input.repeated.push_str(text);
            return None;
        }
        Some(text.to_owned())
    }

    pub(super) fn finish(
        &self,
        finish: Option<FinishReason>,
        refused: bool,
    ) -> Result<FinishReason> {
        // A refusal or token limit must remain terminal even with bad input.
        let reason = super::collapse_anthropic_finish(finish, self.seen, refused)?;
        if reason != FinishReason::Length
            && !refused
            && (self.malformed
                || self.inline.values().any(|input| {
                    !input.repeated.trim().is_empty()
                        && !serde_json::from_str::<Value>(&input.repeated)
                            .is_ok_and(|v| v == input.initial)
                }))
        {
            return Err(Error::Provider(
                "Anthropic invalid or conflicting tool input".into(),
            ));
        }
        Ok(reason)
    }
}
