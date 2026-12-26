//! Maintains edit-specific Tool state and projections.
mod diff;
pub(crate) mod plan;
pub(crate) mod policy;
use std::borrow::Cow;

use serde_json::Value;

use crate::{model::ToolCall, Error, Result};

use crate::cursor::protocol::proto::agent::v1 as pb;

#[derive(Clone, Debug)]
pub(crate) struct EditWrite {
    pub before: Option<String>,
    pub after: String,
}

pub(super) fn is_notebook(call: &ToolCall) -> bool {
    normalized(&call.name) == "editnotebook"
}

pub(crate) fn path(call: &ToolCall) -> Result<String> {
    if is_notebook(call) {
        string(call, "target_notebook")
    } else {
        // Claude 系模型常按 Claude Code 习惯输出 file_path/filePath,做别名兼容。
        string_any(call, &["path", "file_path", "filePath"])
    }
}

pub(crate) fn execution_path(call: &ToolCall) -> Result<Option<String>> {
    match normalized(&call.name).as_str() {
        "write" | "strreplace" | "editnotebook" | "delete" => {
            let path = path(call)?;
            if path.trim_matches(super::text::js_whitespace).is_empty() {
                return Err(Error::Protocol(format!(
                    "{} requires a non-blank path",
                    call.name
                )));
            }
            Ok(Some(path))
        }
        _ => Ok(None),
    }
}

pub(super) fn write_contents(call: &ToolCall) -> std::result::Result<&str, String> {
    ["contents", "content"]
        .iter()
        .find_map(|key| call.arguments.get(key).and_then(Value::as_str))
        .ok_or_else(|| format!("{} is missing contents", call.name))
}

pub(crate) fn after_read(
    call: &ToolCall,
    result: &pb::ReadResult,
) -> std::result::Result<EditWrite, String> {
    use super::text::nonblank_or;
    let before = match result.result.as_ref() {
        Some(pb::read_result::Result::Success(success)) => {
            if success.range_applied {
                return Err("cannot edit a partial Read result".into());
            }
            if success.truncated {
                return Err("cannot edit a truncated Read result".into());
            }
            match success.output.as_ref() {
                Some(pb::read_success::Output::Content(content)) => {
                    if super::text::missing_lines(content, success.total_lines) {
                        return Err(
                            "cannot edit a partial Read result: fewer lines than reported".into(),
                        );
                    }
                    Some(content.clone())
                }
                Some(pb::read_success::Output::Data(_)) => {
                    return Err("cannot edit a binary file".into());
                }
                None => return Err("Read result has no file content".into()),
            }
        }
        Some(pb::read_result::Result::FileNotFound(_)) => None,
        Some(pb::read_result::Result::Error(value)) => {
            return Err(nonblank_or(&value.error, "Read failed").into())
        }
        Some(pb::read_result::Result::Rejected(value)) => {
            return Err(nonblank_or(&value.reason, "Read rejected").into())
        }
        Some(pb::read_result::Result::PermissionDenied(_)) => {
            return Err("read permission denied".into());
        }
        Some(pb::read_result::Result::InvalidFile(value)) => {
            return Err(nonblank_or(&value.reason, "Invalid file").into());
        }
        None => return Err("Read result is empty".into()),
    };
    let after = match normalized(&call.name).as_str() {
        "write" => normalize_newlines(write_contents(call)?),
        "strreplace" => replace_string(call, before.as_deref().ok_or("file not found")?)?,
        "editnotebook" => edit_notebook(call, before.as_deref())?,
        _ => return Err(format!("{} is not an edit tool", call.name)),
    };
    Ok(EditWrite { before, after })
}

fn normalized_text(value: &str) -> Cow<'_, str> {
    if value.contains('\r') {
        Cow::Owned(normalize_newlines(value))
    } else {
        Cow::Borrowed(value)
    }
}

pub(crate) fn success(path: String, write: &EditWrite, limit: usize) -> pb::EditResult {
    // Compare like Cursor Review, keeping both snapshots byte-for-byte intact.
    let before = normalized_text(write.before.as_deref().unwrap_or_default());
    let after = normalized_text(&write.after);
    let (added, removed, preview) = diff::summary(&before, &after, limit);
    pb::EditResult {
        result: Some(pb::edit_result::Result::Success(pb::EditSuccess {
            path,
            lines_added: Some(added),
            lines_removed: Some(removed),
            diff_string: Some(preview),
            ..Default::default()
        })),
    }
}

pub(crate) fn failure(path: String, error: impl Into<String>) -> pb::EditResult {
    let error = error.into();
    pb::EditResult {
        result: Some(pb::edit_result::Result::Error(pb::EditError {
            path,
            error: error.clone(),
            model_visible_error: Some(error),
        })),
    }
}

pub(crate) fn normalize_newlines(value: &str) -> String {
    let normalized = value.replace("\r\n", "\n");
    normalized.replace('\r', "\n")
}

fn replace_string(call: &ToolCall, before: &str) -> std::result::Result<String, String> {
    let old = normalize_newlines(&string(call, "old_string").map_err(|error| error.to_string())?);
    let new = normalize_newlines(&string(call, "new_string").map_err(|error| error.to_string())?);
    if old.is_empty() {
        return Err("old_string must not be empty".into());
    }
    let text = normalized_text(before);
    let matches = text.match_indices(&old);
    let occurrences = matches.clone().count();
    let replace_all = call
        .arguments
        .get("replace_all")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if occurrences == 0 {
        return Err("old_string was not found".into());
    }
    if !replace_all && occurrences > 1 {
        return Err(format!(
            "old_string is not unique; found {occurrences} occurrences"
        ));
    }
    if matches!(text, Cow::Borrowed(_)) {
        return Ok(before.replace(&old, &new));
    }

    // Match normalized text, but copy untouched bytes from the original.
    // Only CRLF shortens during normalization. Both boundaries advance in order.
    let mut pairs = before.match_indices("\r\n").peekable();
    let mut extra = 0;
    let mut original_offset = |offset: usize| {
        while pairs.next_if(|(i, _)| *i < offset + extra).is_some() {
            extra += 1;
        }
        offset + extra
    };
    let mut result = String::with_capacity(before.len());
    let mut cursor = 0;
    let default_ending = first_ending(before).unwrap_or("\n");
    for (index, _) in matches {
        let start = original_offset(index);
        let end = original_offset(index + old.len());
        result.push_str(&before[cursor..start]);
        let ending = first_ending(&before[start..end]).unwrap_or(default_ending);
        if ending == "\n" || !new.contains('\n') {
            result.push_str(&new);
        } else {
            result.push_str(&new.replace('\n', ending));
        }
        cursor = end;
    }
    result.push_str(&before[cursor..]);
    Ok(result)
}

fn first_ending(text: &str) -> Option<&str> {
    let i = text.find(['\r', '\n'])?;
    Some(if text[i..].starts_with("\r\n") {
        "\r\n"
    } else {
        &text[i..i + 1]
    })
}

fn edit_notebook(call: &ToolCall, before: Option<&str>) -> std::result::Result<String, String> {
    let index = call
        .arguments
        .get("cell_idx")
        .and_then(Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
        .ok_or_else(|| "EditNotebook is missing cell_idx".to_string())?;
    let insert = call.arguments["is_new_cell"] == true;
    let mut notebook: Value = match before {
        Some(text) => {
            serde_json::from_str(text).map_err(|error| format!("invalid notebook JSON: {error}"))?
        }
        None if insert && index == 0 => serde_json::json!({
            "nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": []
        }),
        None => {
            return Err(
                "file not found: create the first cell with is_new_cell=true and cell_idx=0".into(),
            )
        }
    };
    let needs_id = notebook["nbformat"] == 4
        && notebook["nbformat_minor"]
            .as_u64()
            .is_some_and(|minor| minor >= 5);
    let cells = notebook
        .get_mut("cells")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "notebook has no cells array".to_string())?;
    let new = normalize_newlines(&string(call, "new_string").map_err(|error| error.to_string())?);
    if insert {
        if call.arguments["old_string"] != "" {
            return Err("old_string must be empty when creating a new cell".into());
        }
        if index > cells.len() {
            return Err(format!("cell_idx {index} is past the end of the notebook"));
        }
        let language = string(call, "cell_language").map_err(|error| error.to_string())?;
        let cell_type = match language.as_str() {
            "markdown" | "raw" => language.as_str(),
            "python" | "javascript" | "typescript" | "r" | "sql" | "shell" | "other" => "code",
            _ => return Err("invalid EditNotebook cell_language".into()),
        };
        let mut cell = serde_json::json!({
            "cell_type": cell_type,
            "metadata": {},
            "source": source_lines(&new),
        });
        if needs_id {
            cell["id"] = Value::String(uuid::Uuid::new_v4().simple().to_string());
        }
        if cell_type == "code" {
            cell["execution_count"] = Value::Null;
            cell["outputs"] = Value::Array(Vec::new());
        }
        cells.insert(index, cell);
    } else {
        let cell = cells
            .get_mut(index)
            .ok_or_else(|| format!("cell_idx {index} does not exist"))?;
        let source = cell
            .get("source")
            .map(notebook_source)
            .transpose()?
            .unwrap_or_default();
        let old =
            normalize_newlines(&string(call, "old_string").map_err(|error| error.to_string())?);
        if old.is_empty() {
            return Err("old_string must not be empty".into());
        }
        let occurrences = source.match_indices(&old).count();
        let edited = match occurrences {
            0 => return Err("old_string was not found in the notebook cell".into()),
            1 => source.replacen(&old, &new, 1),
            count => {
                return Err(format!(
                    "old_string is not unique in the notebook cell; found {count} occurrences"
                ))
            }
        };
        cell["source"] = Value::Array(source_lines(&edited));
    }
    serde_json::to_string_pretty(&notebook)
        .map(|value| format!("{value}\n"))
        .map_err(|error| error.to_string())
}

fn notebook_source(value: &Value) -> std::result::Result<String, String> {
    match value {
        Value::String(value) => Ok(normalize_newlines(value)),
        Value::Array(lines) => lines
            .iter()
            .map(|line| {
                line.as_str()
                    .ok_or_else(|| "notebook cell source contains a non-string".to_string())
            })
            .collect::<std::result::Result<Vec<_>, _>>()
            .map(|lines| normalize_newlines(&lines.concat())),
        _ => Err("notebook cell source is not text".into()),
    }
}

fn source_lines(value: &str) -> Vec<Value> {
    if value.is_empty() {
        Vec::new()
    } else {
        value
            .split_inclusive('\n')
            .map(|line| Value::String(line.to_string()))
            .collect()
    }
}

fn string(call: &ToolCall, field: &str) -> Result<String> {
    string_any(call, &[field])
}

fn string_any(call: &ToolCall, fields: &[&str]) -> Result<String> {
    for field in fields {
        if let Some(value) = call.arguments.get(field).and_then(Value::as_str) {
            return Ok(value.to_owned());
        }
    }
    Err(Error::Protocol(format!(
        "{} is missing {}",
        call.name, fields[0]
    )))
}

fn normalized(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use similar::TextDiff;

    use super::{edit_notebook, pb, success, EditWrite};
    use crate::model::ToolCall;

    #[test]
    fn diff_preserves_final_newline_changes_in_both_directions() {
        for (before, after) in [("one\r\ntwo", "one\ntwo\n"), ("one\ntwo\r", "one\r\ntwo")] {
            let write = EditWrite {
                before: Some(before.into()),
                after: after.into(),
            };
            let Some(pb::edit_result::Result::Success(card)) =
                success("file".into(), &write, 4096).result
            else {
                panic!("expected edit success")
            };
            assert_eq!((card.lines_added, card.lines_removed), (Some(1), Some(1)));
            assert!(card
                .diff_string
                .unwrap()
                .contains("No newline at end of file"));
        }
    }

    #[test]
    fn change_around_repeated_blank_lines_reports_the_actual_hunk_range() {
        let write = EditWrite {
            before: Some("XYZ\n\n函数\n".into()),
            after: "\n\n  }\n".into(),
        };
        let Some(pb::edit_result::Result::Success(card)) =
            success("file".into(), &write, 4096).result
        else {
            panic!("expected edit success");
        };
        assert_eq!((card.lines_added, card.lines_removed), (Some(2), Some(2)));
        assert!(card.diff_string.unwrap().starts_with("@@ -1,3 +1,3 @@\n"));
    }

    #[test]
    fn large_edits_keep_shared_lines_and_both_sides_of_the_preview() {
        for (step, shift) in [(4, 0), (5, 1), (50, 0), (50, 7), (8_001, 0)] {
            let file = |label: &str| {
                (0..8_001)
                    .map(|line| {
                        if line % step == step / 2 {
                            "}\n".to_owned()
                        } else {
                            format!("{label}-{line}\n")
                        }
                    })
                    .collect::<String>()
            };
            let write = EditWrite {
                before: Some(file("old")),
                after: "inserted\n".repeat(shift) + &file("new"),
            };
            let Some(pb::edit_result::Result::Success(card)) =
                success("file".into(), &write, 4096).result
            else {
                panic!("expected edit success")
            };
            let changed = 8_001 - 8_001 / step;
            assert_eq!(card.lines_added, Some(changed + shift as i32));
            assert_eq!(card.lines_removed, Some(changed));
            let diff = card.diff_string.unwrap();
            assert!(diff.len() <= 4096 && diff.contains("[truncated"));
            assert!(diff.contains("-old-0") && diff.contains("+new-0"));
        }
    }

    #[test]
    fn full_replacements_keep_context_and_shared_lines_match_the_regular_diff() {
        let samples = [
            "",
            "x",
            "x\n",
            "x\nx\n",
            "y\n",
            "x\ny\n",
            "y\nx\n",
            "head\nx\nx\ntail\n",
            "head\ny\ny\ntail\n",
            "head\nx\ny\nx\ntail\n",
        ];
        let mut samples = samples.map(str::to_owned).to_vec();
        for bits in 1..32_u32 {
            samples.push(
                (0..bits.ilog2())
                    .map(|i| if bits & (1 << i) == 0 { "a\n" } else { "b\n" })
                    .collect(),
            );
        }
        for before in &samples {
            for after in &samples {
                let write = EditWrite {
                    before: Some(before.clone()),
                    after: after.clone(),
                };
                let Some(pb::edit_result::Result::Success(card)) =
                    success("file".into(), &write, 4096).result
                else {
                    panic!("expected edit success")
                };
                let expected = TextDiff::from_lines(before, after)
                    .unified_diff()
                    .to_string();
                assert_eq!(
                    card.diff_string.as_deref(),
                    Some(expected.as_str()),
                    "{before:?} -> {after:?}"
                );
            }
        }
    }

    fn notebook_call(old_string: &str) -> ToolCall {
        ToolCall {
            index: 0,
            call_id: "call".into(),
            model_call_id: "model".into(),
            name: "EditNotebook".into(),
            arguments_text: String::new(),
            arguments: json!({
                "target_notebook": "/notebook.ipynb",
                "cell_idx": 0,
                "old_string": old_string,
                "new_string": "replacement",
            }),
            argument_error: None,
        }
    }

    fn single_cell_notebook() -> String {
        json!({
            "cells": [{"cell_type": "code", "source": ["print('hi')\n"]}],
        })
        .to_string()
    }

    #[test]
    fn edit_notebook_rejects_empty_old_string() {
        // StrReplace rejects an empty old_string; EditNotebook must do the same
        // instead of prepending new_string (empty cell) or reporting a
        // misleading "not unique" error (non-empty cell).
        let error = edit_notebook(&notebook_call(""), Some(&single_cell_notebook())).unwrap_err();
        assert_eq!(error, "old_string must not be empty");
    }

    #[test]
    fn edit_notebook_replaces_a_unique_old_string() {
        let edited = edit_notebook(&notebook_call("hi"), Some(&single_cell_notebook())).unwrap();
        assert!(edited.contains("print('replacement')"));
    }
}
