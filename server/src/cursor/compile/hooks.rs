//! Projects client-supplied user hooks into their own runtime event.
use std::{borrow::Cow, sync::OnceLock};

use regex::Regex;

use crate::cursor::protocol::proto::agent::v1 as pb;

fn visible_body(content: &str) -> Option<Cow<'_, str>> {
    // Cursor's user-hook renderer trims ECMAScript whitespace and rejects
    // bodies over 10,000 UTF-16 code units. Tool-result hooks have a separate
    // contract; do not apply their byte truncation policy here.
    let content = content.trim_matches(|ch| {
        matches!(ch,
            '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}' |
            '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
            '\u{205f}' | '\u{3000}' | '\u{feff}')
    });
    if content.is_empty() || content.encode_utf16().take(10_001).count() > 10_000 {
        return None;
    }
    static REMINDER_TAG: OnceLock<Regex> = OnceLock::new();
    let regex = REMINDER_TAG.get_or_init(|| {
        let space = r"[\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";
        Regex::new(&format!(r"<({space}*(?:/{space}*)?(?i-u:system[-_]reminder))(_?)"))
            .expect("user hook reminder regex is valid")
    });
    // The trailing capture expresses the native (?!_) without look-around:
    // an already-neutralized tag must not gain another underscore on replay.
    Some(regex.replace_all(content, |matched: &regex::Captures<'_>| {
        if matched[2].is_empty() {
            format!("<{}_", &matched[1])
        } else {
            matched[0].to_owned()
        }
    }))
}

// Compare the same bodies that reach the model. The event name and the
// original bytes stay on the user's checkpoint, not on this comparison copy.
pub(in crate::cursor) fn normalize_replay_hooks(contexts: &mut Vec<pb::HookAdditionalContext>) {
    contexts.retain_mut(|hook| {
        let Some(body) = visible_body(&hook.content) else {
            return false;
        };
        hook.hook_event_name.clear();
        if body != hook.content {
            hook.content = body.into_owned();
        }
        true
    });
}

pub(super) fn append(mut text: String, contexts: &[pb::HookAdditionalContext]) -> String {
    for content in contexts
        .iter()
        .filter_map(|hook| visible_body(&hook.content))
    {
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&format!("<system_reminder>\n{content}\n</system_reminder>"));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_user_hook_contract() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/user_hook_contract.json"
        ))
        .unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let content = case["content"].as_str().unwrap();
            let rendered = append(
                String::new(),
                &[pb::HookAdditionalContext {
                    hook_event_name: "agentStoreConflict".into(),
                    content: content.into(),
                }],
            );
            assert_eq!(rendered, case["expected"].as_str().unwrap(), "{content:?}");
        }
    }
}
