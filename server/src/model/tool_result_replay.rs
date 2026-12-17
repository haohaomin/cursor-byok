//! Restores provider-visible Tool results from persisted data.
use serde_json::Value;

const KIB: usize = 1024;

pub(crate) fn limit_tool_result_text(name: &str, content: &str) -> String {
    let Some(limit) = replay_limit(name) else {
        return content.to_string();
    };
    // Shell streams are already bounded on their typed fields. JSON printed
    // by the command is user data, even when it contains a "stdout" key.
    let content = match name.trim() {
        "GenerateImage" => compact_generate_image(content),
        "PatchEdit" | "PatchEditLines" | "PatchEditSpan" | "StrReplace" | "Edit" | "Write" => {
            compact_edit(name, content)
        }
        _ => None,
    }
    .unwrap_or_else(|| content.to_string());
    truncate_replay_text(name, &content, limit)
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

fn compact_edit(name: &str, content: &str) -> Option<String> {
    let value = serde_json::from_str::<Value>(content.trim()).ok()?;
    let success = value.get("success")?.as_object()?;
    let diff = success
        .get("diff_string")
        .or_else(|| success.get("diffString"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(|text| truncate_replay_text(name, text, edit_limit(name)));
    if let Some(diff) = diff {
        return Some(serde_json::json!({"success": {"diff_string": diff}}).to_string());
    }
    let after = success
        .get("after_full_file_content")
        .or_else(|| success.get("afterFullFileContent"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(|text| truncate_replay_text(name, text, edit_limit(name)));
    after
        .map(|after| serde_json::json!({"success": {"after_full_file_content": after}}).to_string())
}

fn edit_limit(name: &str) -> usize {
    match name.trim() {
        "PatchEdit" | "PatchEditLines" | "PatchEditSpan" | "StrReplace" => 4 * KIB,
        _ => 32 * KIB,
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
