//! Renders command execution output for Cursor.

use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall, Error, Result};

pub(super) fn write(result: &pb::WriteResult) -> Result<pb::EditResult> {
    use pb::{edit_result::Result as Output, write_result::Result as Input};
    let result = match result.result.as_ref() {
        Some(Input::Success(success)) => Output::Success(pb::EditSuccess {
            path: success.path.clone(),
            after_full_file_content: success.file_content_after_write.clone().unwrap_or_default(),
            ..Default::default()
        }),
        Some(Input::PermissionDenied(value)) => {
            Output::WritePermissionDenied(pb::EditWritePermissionDenied {
                path: value.path.clone(),
                error: value.error.clone(),
                is_readonly: value.is_readonly,
            })
        }
        Some(Input::NoSpace(value)) => edit_error(&value.path, "no space left"),
        Some(Input::Error(value)) => edit_error(&value.path, &value.error),
        Some(Input::Rejected(value)) => Output::Rejected(pb::EditRejected {
            path: value.path.clone(),
            reason: value.reason.clone(),
        }),
        None => return Err(missing("write")),
    };
    Ok(pb::EditResult {
        result: Some(result),
    })
}

fn edit_error(path: &str, message: &str) -> pb::edit_result::Result {
    pb::edit_result::Result::Error(pb::EditError {
        path: path.into(),
        error: message.into(),
        model_visible_error: Some(message.into()),
    })
}

pub(super) fn diagnostics(result: &pb::DiagnosticsResult) -> Result<pb::ReadLintsToolResult> {
    use pb::{diagnostics_result::Result as Input, read_lints_tool_result::Result as Output};
    let result = match result.result.as_ref() {
        Some(Input::Success(success)) => {
            let diagnostics = success
                .diagnostics
                .iter()
                .map(|diagnostic| pb::DiagnosticItem {
                    severity: diagnostic.severity,
                    range: diagnostic.range.as_ref().map(|range| pb::DiagnosticRange {
                        start: range.start,
                        end: range.end,
                    }),
                    message: diagnostic.message.clone(),
                    source: diagnostic.source.clone(),
                    code: diagnostic.code.clone(),
                    is_stale: diagnostic.is_stale,
                })
                .collect::<Vec<_>>();
            Output::Success(pb::ReadLintsToolSuccess {
                file_diagnostics: vec![pb::FileDiagnostics {
                    path: success.path.clone(),
                    diagnostics_count: diagnostics.len() as i32,
                    diagnostics,
                }],
                total_files: 1,
                total_diagnostics: success.total_diagnostics,
            })
        }
        Some(Input::Error(value)) => lint_error(&value.error),
        Some(Input::Rejected(value)) => lint_error(&value.reason),
        Some(Input::FileNotFound(value)) => lint_error(&format!("file not found: {}", value.path)),
        Some(Input::PermissionDenied(value)) => {
            lint_error(&format!("permission denied: {}", value.path))
        }
        None => return Err(missing("diagnostics")),
    };
    Ok(pb::ReadLintsToolResult {
        result: Some(result),
    })
}

fn lint_error(message: &str) -> pb::read_lints_tool_result::Result {
    pb::read_lints_tool_result::Result::Error(pb::ReadLintsToolError {
        error_message: message.into(),
    })
}

pub(super) fn mcp(result: &pb::McpResult) -> Result<pb::McpToolResult> {
    use pb::{mcp_result::Result as Input, mcp_tool_result::Result as Output};
    let result = match result.result.as_ref() {
        Some(Input::Success(value)) => Output::Success(value.clone()),
        Some(Input::Error(value)) => mcp_error(&value.error),
        Some(Input::Rejected(value)) => Output::Rejected(value.clone()),
        Some(Input::PermissionDenied(value)) => Output::PermissionDenied(value.clone()),
        Some(Input::ToolNotFound(value)) => {
            mcp_error(&format!("MCP tool not found: {}", value.name))
        }
        Some(Input::ServerNotFound(value)) => {
            mcp_error(&format!("MCP server not found: {}", value.name))
        }
        Some(Input::Approved(_)) => {
            return Err(Error::Protocol("MCP approval is not terminal".into()))
        }
        None => return Err(missing("MCP")),
    };
    Ok(pb::McpToolResult {
        result: Some(result),
    })
}

fn mcp_error(message: &str) -> pb::mcp_tool_result::Result {
    pb::mcp_tool_result::Result::Error(pb::McpToolError {
        error: message.into(),
        read_tool_def_reminder: String::new(),
    })
}

pub(super) fn task(
    result: &pb::SubagentResult,
    call: &ToolCall,
    started_at_ms: u64,
) -> Result<pb::TaskResult> {
    use pb::{subagent_result::Result as Input, task_result::Result as Output};
    let result = match result.result.as_ref() {
        Some(Input::Success(value)) => {
            let is_background = value.background_reason
                != pb::SubagentBackgroundReason::Unspecified as i32
                || call
                    .arguments
                    .get("run_in_background")
                    .and_then(serde_json::Value::as_bool)
                    == Some(true);
            Output::Success(pb::TaskSuccess {
                agent_id: Some(value.agent_id.clone()),
                is_background,
                duration_ms: Some(
                    crate::cursor::tools::runtime::now_ms().saturating_sub(started_at_ms),
                ),
                result_suffix: value.final_message.clone(),
                background_reason: value.background_reason,
                transcript_path: value.transcript_path.clone(),
                ..Default::default()
            })
        }
        Some(Input::Error(value)) => Output::Error(pb::TaskError {
            error: value.error.clone(),
        }),
        None => return Err(missing("subagent")),
    };
    Ok(pb::TaskResult {
        result: Some(result),
    })
}

pub(super) fn glob(result: &pb::GrepResult, args: &pb::GlobToolArgs) -> Result<pb::GlobToolResult> {
    use pb::{glob_tool_result::Result as Output, grep_result::Result as Input};
    let result = match result.result.as_ref() {
        Some(Input::Success(success)) => {
            let mut page = pb::GlobToolSuccess {
                pattern: args.glob_pattern.clone(),
                path: success.path.clone(),
                ..Default::default()
            };
            for (root, scope) in super::grep::scopes(success) {
                let Some(pb::grep_union_result::Result::Files(files)) = &scope.result else {
                    continue;
                };
                let shown = i32::try_from(files.files.len()).unwrap_or(i32::MAX);
                page.total_files = page
                    .total_files
                    .saturating_add(files.total_files.max(shown));
                page.client_truncated |= files.client_truncated;
                page.ripgrep_truncated |= files.ripgrep_truncated;
                page.files.extend(
                    files
                        .files
                        .iter()
                        .map(|file| glob_path(root, &success.path, file)),
                );
            }
            Output::Success(page)
        }
        Some(Input::Error(value)) => Output::Error(pb::GlobToolError {
            error: value.error.clone(),
        }),
        None => return Err(missing("glob")),
    };
    Ok(pb::GlobToolResult {
        result: Some(result),
    })
}

// Paths belong to the client, which may use a different OS. A Glob card
// already displays the search directory, so omit it from matching children.
fn glob_path(root: Option<&str>, search: &str, file: &str) -> String {
    let Some(root) = root.filter(|_| !search.is_empty()) else {
        return file.to_owned();
    };
    let root = typed_path::Utf8TypedPath::derive(root);
    let directory = root.join(search).normalize();
    let full = root.join(file).normalize();
    match full.strip_prefix(directory.as_str()) {
        Ok(relative) if relative.as_str().is_empty() => full.file_name().unwrap_or(file).to_owned(),
        Ok(relative) => relative.as_str().to_owned(),
        Err(_) => file.to_owned(),
    }
}

fn missing(name: &str) -> Error {
    Error::Protocol(format!("{name} returned no result"))
}
