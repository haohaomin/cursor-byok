//! Restores provider-visible Tool results from persisted data.
use serde_json::Value;

const KIB: usize = 1024;

pub(crate) fn limit_tool_result_text(name: &str, content: &str) -> String {
    let Some(limit) = replay_limit(name) else {
        return content.to_string();
    };
    // Shell output and edit diagnostics are user text, even when they look like
    // structured tool results. Only generated images carry embedded image data.
    if name.trim() == "GenerateImage" {
        if let Some(compact) = compact_generate_image(content) {
            return truncate_replay_text(name, &compact, limit);
        }
    }
    truncate_replay_text(name, content, limit)
}

fn replay_limit(name: &str) -> Option<usize> {
    match name.trim() {
        "GenerateImage" | "WebSearch" => Some(16 * KIB),
        "Read" => Some(64 * KIB),
        "Shell" => Some(128 * KIB),
        "Grep" | "Glob" => Some(32 * KIB),
        "PatchEdit" | "PatchEditLines" | "PatchEditSpan" | "StrReplace" => Some(4 * KIB),
        "Edit" | "EditNotebook" | "Write" | "WebFetch" => Some(32 * KIB),
        "CallMcpTool" | "FetchMcpResource" | "ListMcpResources" | "GetMcpTools"
        | "SembleSearch" | "SembleFindRelated" => Some(32 * KIB),
        _ => None,
    }
}

fn truncate_replay_text(name: &str, content: &str, limit: usize) -> String {
    if content.len() <= limit {
        return content.to_string();
    }
    let original = content.len();
    let mut shown = limit;
    loop {
        let notice = format!(
            "\n\n[truncated: {name} result exceeded {limit} bytes; showing {shown} of {original} bytes]"
        );
        let available = limit.saturating_sub(notice.len());
        let kept = utf8_prefix(content, available);
        if kept.len() == shown {
            return format!("{}{notice}", kept.trim_end_matches('\n'));
        }
        shown = kept.len();
    }
}

fn compact_generate_image(content: &str) -> Option<String> {
    let mut value = serde_json::from_str::<Value>(content.trim()).ok()?;
    if !replace_image_data(&mut value) {
        return None;
    }
    serde_json::to_string(&value).ok()
}

fn replace_image_data(value: &mut Value) -> bool {
    match value {
        Value::Object(object) => {
            let mut changed = false;
            for (key, child) in object.iter_mut() {
                if matches!(key.as_str(), "image_data" | "imageData") {
                    if let Value::String(data) = child {
                        if data.starts_with("[base64 image data omitted from replay; bytes=") {
                            continue;
                        }
                        *child = Value::String(format!(
                            "[base64 image data omitted from replay; bytes={}]",
                            data.trim().len()
                        ));
                        changed = true;
                        continue;
                    }
                }
                changed |= replace_image_data(child);
            }
            changed
        }
        Value::Array(items) => {
            let mut changed = false;
            for item in items {
                changed |= replace_image_data(item);
            }
            changed
        }
        _ => false,
    }
}

fn utf8_prefix(value: &str, limit: usize) -> &str {
    let mut end = limit.min(value.len());
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_generated_image_in_nested_arrays_is_omitted_from_result_text() {
        let original = serde_json::json!({
            "previews": [
                {"imageData": "FIRST", "path": "a.png"},
                [{"image_data": "SECOND", "path": "b.png"}],
                {"imageData": "THIRD", "path": "c.png"},
            ]
        });
        let text = limit_tool_result_text("GenerateImage", &original.to_string());
        assert_eq!(text.matches("base64 image data omitted").count(), 3);
        assert!(!text.contains("FIRST") && !text.contains("SECOND") && !text.contains("THIRD"));
        for path in ["a.png", "b.png", "c.png"] {
            assert!(text.contains(path));
        }
        assert_eq!(limit_tool_result_text("GenerateImage", &text), text);
    }
}
