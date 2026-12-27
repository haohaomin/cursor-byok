//! Correlates Tool completion events and gates final result delivery.
use std::collections::BTreeMap;

use super::super::{
    shell_output::{bound_shell_streams, truncate_edges, SHELL_INTERLEAVED_LIMIT},
    text::nonblank,
};
use crate::{cursor::protocol::proto::agent::v1 as pb, model::limit_tool_result_text};

const KIB: usize = 1024;
const READ_CONTENT_LIMIT: usize = 64 * KIB;
const READ_BINARY_LIMIT: usize = 32 * KIB;
const GREP_CONTENT_LIMIT: usize = 32 * KIB;
const GREP_MATCH_LIMIT: usize = 2 * KIB;
const GREP_MATCHES_PER_FILE: usize = 100;
const GREP_TOTAL_MATCHES: usize = 300;
const GREP_LIST_LIMIT: usize = 300;
const EDIT_RESULT_LIMIT: usize = 32 * KIB;
const PATCH_EDIT_RESULT_LIMIT: usize = 4 * KIB;
const MCP_TEXT_LIMIT: usize = 32 * KIB;
const MCP_CONTENT_ITEM_LIMIT: usize = 20;
const MCP_STRUCTURED_LIMIT: usize = 32 * KIB;
const MCP_BINARY_LIMIT: usize = 32 * KIB;
const MCP_RESOURCE_LIMIT: usize = 200;
const MCP_RESOURCE_DESCRIPTION_LIMIT: usize = KIB;
const WEB_FETCH_LIMIT: usize = 32 * KIB;
const WEB_SEARCH_LIMIT: usize = 16 * KIB;
const WEB_SEARCH_TITLE_LIMIT: usize = 512;
const WEB_SEARCH_SNIPPET_LIMIT: usize = 2 * KIB;

pub(super) fn tool_completion(
    tool_name: &str,
    tool: &mut pb::tool_call::Tool,
    content: &mut String,
) {
    use pb::tool_call::Tool;

    match tool {
        Tool::ShellToolCall(tool) => gate_shell(tool),
        Tool::GrepToolCall(tool) => gate_grep(tool),
        Tool::ReadToolCall(tool) => gate_read(tool),
        Tool::EditToolCall(tool) => gate_edit(tool_name, tool),
        Tool::McpToolCall(tool) => gate_mcp(tool),
        Tool::ListMcpResourcesToolCall(tool) => gate_mcp_resources(tool),
        Tool::ReadMcpResourceToolCall(tool) => gate_mcp_resource(tool),
        Tool::GetMcpToolsToolCall(tool) => gate_mcp_tools(tool),
        Tool::WebFetchToolCall(tool) => gate_web_fetch(tool),
        Tool::WebSearchToolCall(tool) => gate_web_search(tool),
        _ => {}
    }
    *content = limit_tool_result_text(tool_name, content);
}

fn gate_shell(tool: &mut pb::ShellToolCall) {
    if let Some(result) = tool.result.as_mut() {
        gate_shell_result(result);
    }
}

pub(super) fn shell_error(text: &str) -> String {
    truncate_edges("Shell error", text, SHELL_INTERLEAVED_LIMIT)
}

// Chat and Responses only receive the text, without the native error variant.
fn shell_diagnostic(text: &mut String, description: &str) {
    if nonblank(text).is_none() {
        *text = description.into();
    } else if text.len() > SHELL_INTERLEAVED_LIMIT {
        *text = shell_error(text);
    }
}

fn bound_shell_field(text: &mut String, name: &str, limit: usize) {
    if text.len() > limit {
        *text = truncate_edges(name, text, limit);
    }
}

pub(super) fn gate_shell_result(result: &mut pb::ShellResult) {
    use pb::shell_result::Result;
    let (stdout, stderr, combined, head, tail, omitted) = match result.result.as_mut() {
        Some(Result::Success(r)) => (
            &mut r.stdout,
            &mut r.stderr,
            &mut r.interleaved_output,
            &mut r.output_head,
            &mut r.output_tail,
            r.elided_chars,
        ),
        Some(Result::Failure(r)) => (
            &mut r.stdout,
            &mut r.stderr,
            &mut r.interleaved_output,
            &mut r.output_head,
            &mut r.output_tail,
            r.elided_chars,
        ),
        Some(Result::SpawnError(failure)) => {
            shell_diagnostic(&mut failure.error, "Shell command failed to start");
            return;
        }
        Some(Result::PermissionDenied(denied)) => {
            shell_diagnostic(&mut denied.error, "Shell permission denied");
            return;
        }
        Some(Result::Rejected(rejected)) => {
            shell_diagnostic(&mut rejected.reason, "Shell command rejected");
            return;
        }
        _ => return,
    };
    bound_shell_streams(combined.as_mut(), stdout, stderr);
    // Leave room for the omission marker in the bounded card preview.
    for part in [head.as_mut(), tail.as_mut()].into_iter().flatten() {
        bound_shell_field(part, "Shell excerpt", (SHELL_INTERLEAVED_LIMIT - 128) / 2);
    }
    if combined.as_deref().and_then(nonblank).is_some() {
        return;
    }
    // Cursor prefers any nonempty interleaved string, even a blank one.
    // Only a complete, explicitly elided preview can supersede real streams.
    if combined.as_ref().is_some_and(|text| !text.is_empty()) {
        *combined = None;
    }
    let first = head.as_deref().and_then(nonblank);
    let last = tail.as_deref().and_then(nonblank);
    let count = omitted.filter(|n| *n > 0);
    let complete = first.is_some() && last.is_some() && count.is_some();
    if !complete && (nonblank(stdout).is_some() || nonblank(stderr).is_some()) {
        return;
    }
    let marker = count.map(|n| format!("[truncated: {n} characters omitted]"));
    let preview = [first, marker.as_deref(), last]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    if !preview.is_empty() {
        *combined = Some(preview.join("\n"));
    }
}

fn gate_read(tool: &mut pb::ReadToolCall) {
    let Some(pb::read_tool_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    let Some(output) = success.output.as_mut() else {
        return;
    };
    match output {
        pb::read_tool_success::Output::Content(value) => {
            let next = truncate_text("Read", value, READ_CONTENT_LIMIT);
            if next != *value {
                *value = next;
                success.exceeded_limit = true;
            }
        }
        pb::read_tool_success::Output::Data(value) if value.len() > READ_BINARY_LIMIT => {
            let notice = truncation_notice("Read binary data", READ_BINARY_LIMIT, 0, value.len());
            success.output = Some(pb::read_tool_success::Output::Content(notice));
            success.exceeded_limit = true;
        }
        _ => {}
    }
}

fn gate_grep(tool: &mut pb::GrepToolCall) {
    let Some(pb::grep_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    let mut budget = GrepBudget {
        content_bytes: GREP_CONTENT_LIMIT,
        matches: GREP_TOTAL_MATCHES,
    };
    let mut workspace_names = success
        .workspace_results
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    workspace_names.sort_unstable();
    for name in workspace_names {
        if let Some(result) = success.workspace_results.get_mut(&name) {
            gate_grep_union(result, &mut budget);
        }
    }
    if let Some(result) = success.active_editor_result.as_mut() {
        gate_grep_union(result, &mut budget);
    }
}

struct GrepBudget {
    content_bytes: usize,
    matches: usize,
}

fn gate_grep_union(result: &mut pb::GrepUnionResult, budget: &mut GrepBudget) {
    use pb::grep_union_result::Result;
    match result.result.as_mut() {
        Some(Result::Content(content)) => gate_grep_content(content, budget),
        Some(Result::Files(files)) => {
            let original = files.files.len();
            if original > GREP_LIST_LIMIT {
                files.files.truncate(GREP_LIST_LIMIT);
                files.client_truncated = true;
            }
            if files.total_files <= 0 {
                files.total_files = original as i32;
            }
        }
        Some(Result::Count(counts)) => {
            let original = counts.counts.len();
            if original > GREP_LIST_LIMIT {
                counts.counts.truncate(GREP_LIST_LIMIT);
                counts.client_truncated = true;
            }
            if counts.total_files <= 0 {
                counts.total_files = original as i32;
            }
        }
        None => {}
    }
}

fn gate_grep_content(content: &mut pb::GrepContentResult, budget: &mut GrepBudget) {
    // A blank line can be a match or context. Count it against the line
    // limit even when it consumes no bytes. Report omissions on the scope
    // itself instead of injecting a fake file or a match at line zero.
    let mut truncated = false;
    content.matches.retain_mut(|file| {
        let limit = GREP_MATCHES_PER_FILE.min(budget.matches);
        if file.matches.len() > limit {
            file.matches.truncate(limit);
            truncated = true;
        }
        file.matches.retain_mut(|line| {
            if budget.content_bytes == 0 {
                truncated = true;
                return false;
            }
            let available = GREP_MATCH_LIMIT.min(budget.content_bytes);
            if line.content.len() > available {
                let label = if available == GREP_MATCH_LIMIT {
                    "Grep match"
                } else {
                    "Grep"
                };
                line.content = truncate_text(label, &line.content, available);
                truncated = true;
                line.content_truncated = true;
                if line.content.is_empty() {
                    budget.content_bytes = 0;
                    return false;
                }
            }
            budget.content_bytes -= line.content.len();
            budget.matches -= 1;
            true
        });
        !file.matches.is_empty()
    });
    content.client_truncated |= truncated;
}

pub(super) fn edit_limit(tool_name: &str) -> usize {
    match tool_name.trim() {
        "PatchEdit" | "PatchEditLines" | "PatchEditSpan" | "StrReplace" => PATCH_EDIT_RESULT_LIMIT,
        _ => EDIT_RESULT_LIMIT,
    }
}

fn gate_edit(tool_name: &str, tool: &mut pb::EditToolCall) {
    let Some(pb::edit_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    let limit = edit_limit(tool_name);
    if let Some(diff) = success.diff_string.as_mut() {
        // The completed diff supersedes the streaming source. Cursor otherwise
        // interprets raw +/- lines as changes when the actual diff is empty.
        if let Some(args) = &mut tool.args {
            args.stream_content = None;
        }
        if diff.len() > limit {
            *diff = truncate_text(tool_name, diff, limit);
        }
        success.before_full_file_content = None;
        success.after_full_file_content.clear();
    } else {
        success.before_full_file_content = None;
        success.after_full_file_content =
            truncate_text(tool_name, &success.after_full_file_content, limit);
    }
}

fn gate_mcp(tool: &mut pb::McpToolCall) {
    let Some(pb::mcp_tool_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    if success.content.iter().any(is_mcp_notice) {
        return;
    }
    let mut notices = Vec::new();
    if structured_json_len(&success.structured_content) > MCP_STRUCTURED_LIMIT {
        let original = structured_json_len(&success.structured_content);
        success.structured_content = truncated_struct(original, MCP_STRUCTURED_LIMIT);
        notices.push(truncation_notice(
            "MCP structured_content",
            MCP_STRUCTURED_LIMIT,
            0,
            original,
        ));
    }
    let original_items = success.content.len();
    if original_items > MCP_CONTENT_ITEM_LIMIT {
        success.content.truncate(MCP_CONTENT_ITEM_LIMIT);
        notices.push(format!(
            "[truncated: MCP content items exceeded {MCP_CONTENT_ITEM_LIMIT} items; showing {MCP_CONTENT_ITEM_LIMIT} of {original_items} items]"
        ));
    }
    let original_text_bytes = success.content.iter().fold(0usize, |total, item| {
        let bytes = match item.content.as_ref() {
            Some(pb::mcp_tool_result_content_item::Content::Text(text)) => text.text.len(),
            _ => 0,
        };
        total.saturating_add(bytes)
    });
    let mut remaining_text = MCP_TEXT_LIMIT;
    let mut text_truncated = false;
    let mut content = Vec::with_capacity(success.content.len() + notices.len());
    for mut item in std::mem::take(&mut success.content) {
        // MCP images are sent to the client as inline binary data. Truncating
        // an encoded image at an arbitrary byte boundary corrupts the image
        // and makes the client's image/screenshot fallback fail. The model
        // receives only the textual MCP summary below, which is bounded by
        // MCP_TEXT_LIMIT, so the image does not need this text-result gate.
        if let Some(pb::mcp_tool_result_content_item::Content::Text(text)) = item.content.as_mut() {
            let original = text.text.clone();
            let next = truncate_text("MCP content item", &original, MCP_TEXT_LIMIT);
            if remaining_text == 0 {
                text_truncated |= !next.is_empty();
                continue;
            }
            text.text = truncate_text("MCP text", &next, remaining_text);
            text_truncated |= text.text != next;
            remaining_text = remaining_text.saturating_sub(text.text.len());
        }
        content.push(item);
    }
    if text_truncated {
        notices.push(truncation_notice(
            "MCP text",
            MCP_TEXT_LIMIT,
            MCP_TEXT_LIMIT.saturating_sub(remaining_text),
            original_text_bytes,
        ));
    }
    content.extend(notices.into_iter().map(mcp_notice));
    success.content = content;
}

fn mcp_notice(text: String) -> pb::McpToolResultContentItem {
    pb::McpToolResultContentItem {
        content: Some(pb::mcp_tool_result_content_item::Content::Text(
            pb::McpTextContent {
                text,
                output_location: None,
            },
        )),
    }
}

fn is_mcp_notice(item: &pb::McpToolResultContentItem) -> bool {
    matches!(
        item.content.as_ref(),
        Some(pb::mcp_tool_result_content_item::Content::Text(text))
            if text.text.starts_with("[truncated:")
    )
}

fn structured_json_len(value: &Option<prost_types::Struct>) -> usize {
    value
        .as_ref()
        .and_then(|value| {
            serde_json::to_vec(&serde_json::Value::Object(
                value
                    .fields
                    .iter()
                    .map(|(key, value)| (key.clone(), super::prost_json(value)))
                    .collect(),
            ))
            .ok()
        })
        .map_or(0, |value| value.len())
}

fn truncated_struct(original: usize, limit: usize) -> Option<prost_types::Struct> {
    Some(prost_types::Struct {
        fields: BTreeMap::from([
            ("_truncated".into(), prost_bool(true)),
            ("original_json_bytes".into(), prost_number(original as f64)),
            ("limit_bytes".into(), prost_number(limit as f64)),
        ]),
    })
}

fn prost_bool(value: bool) -> prost_types::Value {
    prost_types::Value {
        kind: Some(prost_types::value::Kind::BoolValue(value)),
    }
}

fn prost_number(value: f64) -> prost_types::Value {
    prost_types::Value {
        kind: Some(prost_types::value::Kind::NumberValue(value)),
    }
}

fn gate_mcp_resources(tool: &mut pb::ListMcpResourcesToolCall) {
    let Some(pb::list_mcp_resources_exec_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    if success
        .resources
        .iter()
        .any(|resource| resource.uri == "truncated:list-mcp-resources")
    {
        return;
    }
    let original = success.resources.len();
    success.resources.truncate(MCP_RESOURCE_LIMIT);
    for resource in &mut success.resources {
        if let Some(description) = resource.description.as_mut() {
            *description = truncate_text(
                "MCP resource description",
                description,
                MCP_RESOURCE_DESCRIPTION_LIMIT,
            );
        }
    }
    if success.resources.len() < original {
        success
            .resources
            .push(pb::list_mcp_resources_exec_result::McpResource {
                uri: "truncated:list-mcp-resources".into(),
                name: Some("truncated".into()),
                description: Some(format!(
                    "[truncated: ListMcpResources result exceeded {MCP_RESOURCE_LIMIT} resources; showing {} of {original} resources]",
                    success.resources.len()
                )),
                ..Default::default()
            });
    }
}

fn gate_mcp_resource(tool: &mut pb::ReadMcpResourceToolCall) {
    let Some(pb::read_mcp_resource_exec_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    match success.content.as_mut() {
        Some(pb::read_mcp_resource_success::Content::Text(text)) => {
            *text = truncate_text("FetchMcpResource", text, MCP_TEXT_LIMIT);
        }
        Some(pb::read_mcp_resource_success::Content::Blob(blob))
            if blob.len() > MCP_BINARY_LIMIT =>
        {
            let notice =
                truncation_notice("FetchMcpResource blob", MCP_BINARY_LIMIT, 0, blob.len());
            success.content = Some(pb::read_mcp_resource_success::Content::Text(notice));
        }
        _ => {}
    }
}

fn gate_mcp_tools(tool: &mut pb::GetMcpToolsToolCall) {
    let Some(pb::get_mcp_tools_agent_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    success.content = truncate_text("GetMcpTools", &success.content, MCP_TEXT_LIMIT);
}

fn gate_web_fetch(tool: &mut pb::WebFetchToolCall) {
    let Some(pb::web_fetch_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    success.markdown = truncate_text("WebFetch", &success.markdown, WEB_FETCH_LIMIT);
}

fn gate_web_search(tool: &mut pb::WebSearchToolCall) {
    let Some(pb::web_search_result::Result::Success(success)) = tool
        .result
        .as_mut()
        .and_then(|result| result.result.as_mut())
    else {
        return;
    };
    for reference in &mut success.references {
        reference.title =
            truncate_text("WebSearch title", &reference.title, WEB_SEARCH_TITLE_LIMIT);
        reference.chunk = truncate_text(
            "WebSearch snippet",
            &reference.chunk,
            WEB_SEARCH_SNIPPET_LIMIT,
        );
    }
    let original = web_search_bytes(&success.references);
    while success.references.len() > 1 && web_search_bytes(&success.references) > WEB_SEARCH_LIMIT {
        success.references.pop();
    }
    if original > WEB_SEARCH_LIMIT {
        let total = web_search_bytes(&success.references);
        if let Some(reference) = success.references.last_mut() {
            let other = total.saturating_sub(reference.chunk.len());
            let notice = truncation_notice(
                "WebSearch",
                WEB_SEARCH_LIMIT,
                WEB_SEARCH_LIMIT.saturating_sub(other),
                original,
            );
            let available = WEB_SEARCH_LIMIT.saturating_sub(other + notice.len() + 2);
            reference.chunk = format!(
                "{}\n\n{notice}",
                utf8_prefix(&reference.chunk, available).trim_end_matches('\n')
            );
        }
    }
}

fn web_search_bytes(references: &[pb::WebSearchReference]) -> usize {
    references
        .iter()
        .map(|reference| reference.title.len() + reference.url.len() + reference.chunk.len())
        .sum()
}

pub(super) fn truncate_text(tool_name: &str, content: &str, limit: usize) -> String {
    if content.len() <= limit {
        return content.to_string();
    }
    let original = content.len();
    let mut shown = limit;
    let mut previous = None;
    loop {
        let notice = format!(
            "\n\n[truncated: {tool_name} result exceeded {limit} bytes; showing {shown} of {original} bytes]"
        );
        if notice.len() >= limit {
            // The notice alone would blow the budget; keep a plain prefix so the
            // result never costs more than `limit` bytes.
            return utf8_prefix(content, limit).to_string();
        }
        let kept = utf8_prefix(content, limit - notice.len());
        // `notice.len()` grows with the digit count of `shown`, so `kept.len()`
        // can alternate between two values across a power-of-ten boundary.
        if kept.len() == shown || previous == Some(kept.len()) {
            return truncated_prefix_with_notice(tool_name, content, limit, original, kept.len());
        }
        previous = Some(shown);
        shown = kept.len();
    }
}

fn truncated_prefix_with_notice(
    tool_name: &str,
    content: &str,
    limit: usize,
    original: usize,
    initial_cap: usize,
) -> String {
    let mut cap = initial_cap;
    loop {
        let kept = utf8_prefix(content, cap).trim_end_matches('\n');
        let notice = format!(
            "\n\n[truncated: {tool_name} result exceeded {limit} bytes; showing {} of {original} bytes]",
            kept.len()
        );
        if notice.len() >= limit {
            return utf8_prefix(content, limit).to_string();
        }
        let available = limit - notice.len();
        if kept.len() <= available {
            return format!("{kept}{notice}");
        }
        cap = available;
    }
}

fn truncation_notice(tool_name: &str, limit: usize, shown: usize, original: usize) -> String {
    format!(
        "[truncated: {tool_name} result exceeded {limit} bytes; showing {shown} of {original} bytes]"
    )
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
    fn shell_preview_keeps_the_only_available_excerpt_without_guessing_a_count() {
        for (head, tail, omitted, expected) in [
            (Some("中文"), None, None, "中文"),
            (None, Some("结果"), Some(0), "结果"),
            (None, None, Some(123), "[truncated: 123 characters omitted]"),
            (
                Some("前"),
                Some("后"),
                Some(16),
                "前\n[truncated: 16 characters omitted]\n后",
            ),
        ] {
            let mut result = pb::ShellResult {
                result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                    output_head: head.map(str::to_owned),
                    output_tail: tail.map(str::to_owned),
                    elided_chars: omitted,
                    interleaved_output: Some("\u{feff}\r\n".into()),
                    ..Default::default()
                })),
                ..Default::default()
            };
            gate_shell_result(&mut result);
            let once = result.clone();
            gate_shell_result(&mut result);
            assert_eq!(result, once);
            let Some(pb::shell_result::Result::Success(r)) = result.result else {
                unreachable!()
            };
            assert_eq!(r.interleaved_output.as_deref(), Some(expected));
        }
    }

    #[test]
    fn combined_shell_preview_checks_long_diagnostics_before_bounding_the_streams() {
        use crate::cursor::tools::shell_output::SHELL_STREAM_LIMIT;

        let edge = "日志🙂".repeat(2500);
        let diagnostic = format!("诊断开始{}诊断结束", "内容🙂".repeat(4200));
        for included in [true, false] {
            let middle = if included { diagnostic.as_str() } else { "" };
            let mut result = pb::ShellResult {
                result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                    stdout: format!("{edge}{edge}"),
                    stderr: diagnostic.clone(),
                    interleaved_output: Some(format!("BEGIN{edge}{middle}{edge}END")),
                    ..Default::default()
                })),
                ..Default::default()
            };
            gate_shell_result(&mut result);
            let once = result.clone();
            gate_shell_result(&mut result);
            assert_eq!(result, once);
            let Some(pb::shell_result::Result::Success(r)) = result.result else {
                unreachable!()
            };
            let preview = r.interleaved_output.unwrap();
            assert!(r.stderr.len() <= SHELL_STREAM_LIMIT);
            assert!(preview.len() <= SHELL_INTERLEAVED_LIMIT);
            assert!(preview.starts_with("BEGIN") && preview.ends_with("END"));
            for marker in ["诊断开始", "诊断结束"] {
                assert_eq!(r.stderr.matches(marker).count(), 1);
                assert_eq!(preview.matches(marker).count(), usize::from(included));
            }
        }
    }

    #[test]
    fn shell_excerpt_is_bounded_once_and_never_replaces_combined_output() {
        let mut result = pb::ShellResult {
            result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                output_head: Some(format!("BEGIN{}", "中🙂".repeat(5000))),
                output_tail: Some(format!("{}END", "界".repeat(10000))),
                elided_chars: Some(100_000),
                ..Default::default()
            })),
            ..Default::default()
        };
        gate_shell_result(&mut result);
        let once = result.clone();
        gate_shell_result(&mut result);
        assert_eq!(result, once);
        let Some(pb::shell_result::Result::Success(r)) = &mut result.result else {
            panic!("expected success")
        };
        let preview = r.interleaved_output.as_deref().unwrap();
        assert!(preview.len() <= SHELL_INTERLEAVED_LIMIT);
        assert!(preview.starts_with("BEGIN") && preview.ends_with("END"));
        assert!(preview.contains("100000 characters omitted"));
        r.interleaved_output = Some("complete output".into());
        let supplied = result.clone();
        gate_shell_result(&mut result);
        assert_eq!(result, supplied);
    }

    fn grep_tool(matches: Vec<String>) -> pb::tool_call::Tool {
        pb::tool_call::Tool::GrepToolCall(pb::GrepToolCall {
            args: None,
            result: Some(pb::GrepResult {
                result: Some(pb::grep_result::Result::Success(pb::GrepSuccess {
                    active_editor_result: Some(pb::GrepUnionResult {
                        result: Some(pb::grep_union_result::Result::Content(
                            pb::GrepContentResult {
                                matches: vec![pb::GrepFileMatch {
                                    file: "src/lib.rs".into(),
                                    matches: matches
                                        .into_iter()
                                        .enumerate()
                                        .map(|(index, content)| pb::GrepContentMatch {
                                            line_number: index as i32 + 1,
                                            content,
                                            ..Default::default()
                                        })
                                        .collect(),
                                }],
                                ..Default::default()
                            },
                        )),
                    }),
                    ..Default::default()
                })),
            }),
        })
    }

    fn mcp_tool(texts: Vec<String>) -> pb::McpToolCall {
        pb::McpToolCall {
            args: None,
            result: Some(pb::McpToolResult {
                result: Some(pb::mcp_tool_result::Result::Success(pb::McpSuccess {
                    content: texts
                        .into_iter()
                        .map(|text| pb::McpToolResultContentItem {
                            content: Some(pb::mcp_tool_result_content_item::Content::Text(
                                pb::McpTextContent {
                                    text,
                                    output_location: None,
                                },
                            )),
                        })
                        .collect(),
                    is_error: false,
                    structured_content: None,
                })),
            }),
            description: None,
        }
    }

    #[test]
    fn truncate_text_never_exceeds_its_limit() {
        let content = "b".repeat(200);
        for limit in 1..=250 {
            let output = truncate_text("Grep", &content, limit);
            assert!(
                output.len() <= limit,
                "limit {limit} produced {} bytes",
                output.len()
            );
        }
    }

    #[test]
    fn truncate_text_terminates_when_the_notice_length_oscillates() {
        // `limit` values where the notice grows and shrinks with the digit count
        // of the reported byte count, so the fixed point is never reached.
        assert!(truncate_text("Grep", &"b".repeat(200), 78).len() <= 78);
        assert!(truncate_text("Grep", &"b".repeat(200), 170).len() <= 170);
        assert!(truncate_text("MCP text", &"b".repeat(500), 82).len() <= 82);
    }

    #[test]
    fn truncate_text_reports_the_actual_utf8_prefix_size() {
        let content = "😀".repeat(1_000);
        let output = truncate_text("Grep", &content, 81);
        let (kept, notice) = output
            .split_once("\n\n[truncated:")
            .expect("the truncation notice fits");
        assert!(
            notice.contains(&format!("showing {} of", kept.len())),
            "notice must report the actual UTF-8 prefix size: {output}"
        );
        assert!(output.len() <= 81);
    }

    #[test]
    fn mcp_total_text_truncation_always_adds_a_notice() {
        let mut tool = mcp_tool(vec!["a".repeat(MCP_TEXT_LIMIT - 8), "b".repeat(100)]);
        gate_mcp(&mut tool);
        let success = match tool.result.unwrap().result.unwrap() {
            pb::mcp_tool_result::Result::Success(success) => success,
            _ => panic!("expected MCP success"),
        };
        assert_eq!(success.content.len(), 3);
        assert!(is_mcp_notice(success.content.last().unwrap()));
    }

    #[test]
    fn grep_blank_lines_do_not_hide_following_matches() {
        let mut tool = grep_tool(vec![
            "".into(),
            "  \t".into(),
            "needle".into(),
            "\r\n".into(),
        ]);
        let original = tool.clone();
        tool_completion("Grep", &mut tool, &mut String::new());
        assert_eq!(tool, original);
    }

    #[test]
    fn grep_scopes_share_one_content_budget_without_fake_matches() {
        let mut tool = grep_tool(vec!["a".repeat(GREP_MATCH_LIMIT); 16]);
        let pb::tool_call::Tool::GrepToolCall(grep) = &mut tool else {
            unreachable!()
        };
        let Some(pb::grep_result::Result::Success(success)) = grep
            .result
            .as_mut()
            .and_then(|result| result.result.as_mut())
        else {
            unreachable!()
        };
        let scope = success.active_editor_result.clone().unwrap();
        for name in ["first", "second", "third"] {
            success.workspace_results.insert(name.into(), scope.clone());
        }
        gate_grep(grep);
        let Some(pb::grep_result::Result::Success(success)) = grep
            .result
            .as_ref()
            .and_then(|result| result.result.as_ref())
        else {
            unreachable!()
        };
        let mut bytes = 0;
        for (name, scope) in success
            .workspace_results
            .iter()
            .map(|(k, v)| (k.as_str(), v))
            .chain([("editor", success.active_editor_result.as_ref().unwrap())])
        {
            let Some(pb::grep_union_result::Result::Content(content)) = &scope.result else {
                unreachable!()
            };
            assert_eq!(content.client_truncated, name != "first");
            assert_eq!(content.matches.is_empty(), name != "first");
            for file in &content.matches {
                bytes += file
                    .matches
                    .iter()
                    .map(|line| line.content.len())
                    .sum::<usize>();
            }
        }
        assert_eq!(bytes, GREP_CONTENT_LIMIT);
        let gated = grep.clone();
        gate_grep(grep);
        assert_eq!(*grep, gated);
    }

    #[test]
    fn grep_content_gate_survives_a_nearly_exhausted_byte_budget() {
        // 16 matches leave 16 bytes of the 32 KiB content budget, which is less
        // than the truncation notice for the 17th match.
        let mut matches = vec!["a".repeat(2047); 16];
        matches.push("b".repeat(100));
        let mut tool = grep_tool(matches);
        let mut content = String::new();
        tool_completion("Grep", &mut tool, &mut content);
    }

    #[test]
    fn grep_content_gate_terminates_on_an_oscillating_remaining_budget() {
        // The same path, tuned so the remaining budget lands on a `limit` where
        // the truncation notice length oscillates.
        let mut matches = vec!["a".repeat(2043); 15];
        matches.push("a".repeat(2045));
        matches.push("b".repeat(200));
        let mut tool = grep_tool(matches);
        let mut content = String::new();
        tool_completion("Grep", &mut tool, &mut content);
    }

    #[test]
    fn list_mcp_resources_reports_the_cap_it_actually_applied() {
        let resources = (0..MCP_RESOURCE_LIMIT + 50)
            .map(|index| pb::list_mcp_resources_exec_result::McpResource {
                uri: format!("mcp://resource/{index}"),
                ..Default::default()
            })
            .collect();
        let mut tool = pb::ListMcpResourcesToolCall {
            args: None,
            result: Some(pb::ListMcpResourcesExecResult {
                result: Some(pb::list_mcp_resources_exec_result::Result::Success(
                    pb::ListMcpResourcesSuccess { resources },
                )),
            }),
        };

        gate_mcp_resources(&mut tool);

        let pb::list_mcp_resources_exec_result::Result::Success(success) =
            tool.result.unwrap().result.unwrap()
        else {
            panic!("expected a successful result");
        };
        let notice = success.resources.last().unwrap();
        assert_eq!(notice.uri, "truncated:list-mcp-resources");
        assert_eq!(
            notice.description.as_deref(),
            Some(
                "[truncated: ListMcpResources result exceeded 200 resources; \
                 showing 200 of 250 resources]"
            )
        );
    }
}
