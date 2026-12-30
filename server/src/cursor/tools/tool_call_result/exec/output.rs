//! Parses and persists command execution output.
use super::super::gate;
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{runtime::TaskTarget, text::nonblank},
    },
    model::ToolCall,
    Error, Result,
};

pub(super) fn output(
    message: &pb::exec_client_message::Message,
    call: &ToolCall,
) -> Result<(String, bool)> {
    use pb::exec_client_message::Message;
    match message {
        Message::WriteResult(value) => write(value, call),
        Message::DeleteResult(value) => delete(value),
        Message::GrepResult(value) => super::grep::output(value),
        Message::DiagnosticsResult(value) => diagnostics(value, call),
        Message::McpResult(value) => mcp(value),
        Message::ReadMcpResourceExecResult(value) => read_mcp(value),
        Message::SubagentResult(value) => task(value, call),
        _ => Err(Error::Protocol(
            "unsupported terminal ExecClientMessage".into(),
        )),
    }
}

// With a client excerpt the separate streams can contain only their first
// window. Use the same combined preview for the model and the native card.
fn shell_excerpt(result: &pb::ShellResult) -> (bool, bool) {
    use pb::shell_result::Result as R;
    let (head, tail, count) = match &result.result {
        Some(R::Success(r)) => (&r.output_head, &r.output_tail, r.elided_chars),
        Some(R::Failure(r)) => (&r.output_head, &r.output_tail, r.elided_chars),
        _ => return (false, false),
    };
    let omitted = count.is_some_and(|n| n > 0);
    (
        head.is_some() || tail.is_some() || omitted,
        head.as_deref().and_then(nonblank).is_some()
            && tail.as_deref().and_then(nonblank).is_some()
            && omitted,
    )
}

// Only use buffered streams when the client hasn't replaced or shortened them.
fn restore_shell_result(
    pending: &mut super::PendingExec,
    result: &mut pb::ShellResult,
    excerpt: bool,
) {
    use pb::shell_result::Result as R;
    let (out, err, combined) = match &mut result.result {
        Some(R::Success(r)) => {
            // Direct replies and handoffs may supply only the ID and reason.
            // A shell ID alone does not establish that the process is still running.
            if result.is_background.is_none()
                && r.shell_id.is_some()
                && r.background_reason() != pb::ShellBackgroundReason::Unspecified
            {
                result.is_background = Some(true);
            }
            if result.is_background == Some(true)
                && result
                    .terminals_folder
                    .as_deref()
                    .and_then(nonblank)
                    .is_none()
            {
                result.terminals_folder =
                    nonblank(&pending.context.terminals_folder).map(str::to_owned);
            }
            (&mut r.stdout, &mut r.stderr, &mut r.interleaved_output)
        }
        Some(R::Failure(r)) => (&mut r.stdout, &mut r.stderr, &mut r.interleaved_output),
        _ => return,
    };
    if excerpt {
        return;
    }
    if let Some(text) = combined.as_mut().filter(|s| !s.is_empty()) {
        // Progress from the other stream can split a short diagnostic in two.
        // Reuse its event offsets only for an unchanged combined receipt.
        if pending.shell.repeats_long_output(text) && pending.shell.matches(out, err) {
            *text = pending.take_shell_output().2;
        }
    } else if pending.shell.matches(out, err) {
        let (stdout, stderr, interleaved) = pending.take_shell_output();
        *out = stdout;
        *err = stderr;
        *combined = Some(interleaved);
    }
}

pub(super) fn shell(
    tool: &mut pb::ShellToolCall,
    pending: &mut super::PendingExec,
    mini_swe: bool,
) -> Result<(String, bool)> {
    let value = tool.result.as_mut().ok_or_else(|| missing("shell"))?;
    let (has_excerpt_fields, complete_excerpt) = shell_excerpt(value);
    restore_shell_result(pending, value, has_excerpt_fields);
    gate::gate_shell_result(value);
    use pb::shell_result::Result as R;
    let output = match value.result.as_mut().ok_or_else(|| missing("shell"))? {
        R::Success(success) => {
            let mut status = String::new();
            let mut path = success
                .output_location
                .as_ref()
                .and_then(|output| nonblank(&output.file_path))
                .map(str::to_owned);
            if value.is_background == Some(true) {
                status.push_str("shell running in background");
                if let Some(id) = success.shell_id {
                    status.push_str(&format!(" shell_id={id}"));
                }
                if let Some(pid) = success.pid.or(value.pid) {
                    status.push_str(&format!(" pid={pid}"));
                }
                if let Some(folder) = value.terminals_folder.as_deref() {
                    status.push_str(&format!(" terminals_folder={folder}"));
                    if let (None, Some(id)) = (&path, success.shell_id) {
                        path = Some(crate::cursor::tools::runtime::terminal_file_path(
                            folder,
                            &id.to_string(),
                        ));
                    }
                }
            }
            return Ok((
                shell_text(
                    status,
                    path.as_deref(),
                    &success.stdout,
                    &success.stderr,
                    success.interleaved_output.as_deref(),
                    complete_excerpt,
                ),
                false,
            ));
        }
        R::Failure(failure) => {
            let mini_swe_abort = mini_swe && failure.aborted;
            if mini_swe_abort {
                append_abort_diagnostic(failure);
            }
            // Chat and Responses replay the text, without a separate tool error flag.
            let status = if failure.aborted {
                match failure.abort_reason() {
                    pb::ShellAbortReason::Timeout => "shell timed out".into(),
                    pb::ShellAbortReason::UserAbort => "shell aborted by user".into(),
                    pb::ShellAbortReason::Unspecified => "shell aborted".into(),
                }
            } else {
                format!("shell failed with exit code {}", failure.exit_code)
            };
            let path = failure
                .output_location
                .as_ref()
                .map(|output| output.file_path.as_str());
            shell_text(
                status,
                path,
                &failure.stdout,
                &failure.stderr,
                failure.interleaved_output.as_deref(),
                complete_excerpt || mini_swe_abort,
            )
        }
        R::Timeout(timeout) => {
            // ShellTimeout has no output fields. Keep the native timeout card intact.
            let mut text = format!(
                "shell timed out after {}ms in {}",
                timeout.timeout_ms, timeout.working_directory
            );
            pending.append_partial_shell_output(&mut text);
            gate::shell_error(&text)
        }
        R::Rejected(rejected) => rejected.reason.clone(),
        R::SpawnError(error) => error.error.clone(),
        R::PermissionDenied(denied) => denied.error.clone(),
    };
    Ok((output, true))
}

// Mini SWE replaces stderr with the exception on abort. Only the combined
// preview still contains the command's own stderr. Both fields are gated.
fn append_abort_diagnostic(failure: &mut pb::ShellFailure) {
    use crate::cursor::tools::shell_output::{truncate_edges, SHELL_INTERLEAVED_LIMIT};

    let Some(output) = failure
        .interleaved_output
        .as_mut()
        .filter(|s| !s.is_empty())
    else {
        return;
    };
    let Some(diagnostic) = nonblank(&failure.stderr) else {
        return;
    };
    if output.contains(diagnostic) {
        return;
    }
    let limit = SHELL_INTERLEAVED_LIMIT - diagnostic.len() - 1;
    if output.len() > limit {
        *output = truncate_edges("Shell interleaved output", output, limit);
    }
    if !output.ends_with('\n') {
        output.push('\n');
    }
    output.push_str(diagnostic);
}

fn shell_text(
    status: String,
    path: Option<&str>,
    stdout: &str,
    stderr: &str,
    combined: Option<&str>,
    prefer_combined: bool,
) -> String {
    let mut parts = Vec::new();
    if !status.is_empty() {
        parts.push(status);
    }
    if let Some(path) = path.and_then(nonblank) {
        parts.push(format!("output_file_path={path}"));
    }
    let no_streams = nonblank(stdout).is_none() && nonblank(stderr).is_none();
    if let Some(text) = combined
        .and_then(nonblank)
        .filter(|_| prefer_combined || no_streams)
    {
        parts.push(text.to_owned());
        return parts.join("\n");
    }
    match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => parts.push(format!("{stdout}\n\n<stderr>\n{stderr}\n</stderr>")),
        (false, true) => parts.push(stdout.into()),
        (true, false) => parts.push(stderr.into()),
        (true, true) if parts.is_empty() => return "shell completed without output".into(),
        (true, true) => {}
    }
    parts.join("\n")
}

pub(super) fn read(value: &pb::ReadToolCall) -> Result<(String, bool)> {
    use pb::{read_tool_result::Result as R, read_tool_success::Output};
    match value
        .result
        .as_ref()
        .and_then(|result| result.result.as_ref())
    {
        Some(R::Success(success)) if success.exceeded_limit => {
            let hint = if matches!(success.output, Some(Output::Content(_))) {
                "Use offset and limit to read fewer lines."
            } else {
                "Request a smaller file."
            };
            Ok((format!("Read was truncated by the client. {hint}"), true))
        }
        Some(R::Success(success)) if success.is_empty => Ok(("File is empty.".into(), false)),
        Some(R::Success(success)) => match success.output.as_ref() {
            Some(Output::Content(text)) => Ok((text.clone(), false)),
            Some(Output::Data(bytes)) => Ok((format!("read binary bytes={}", bytes.len()), false)),
            _ => Err(missing("read output")),
        },
        Some(R::Error(error)) => Ok((error.error_message.clone(), true)),
        None => Err(missing("read")),
    }
}

fn write(value: &pb::WriteResult, call: &ToolCall) -> Result<(String, bool)> {
    use pb::write_result::Result as R;
    match value.result.as_ref().ok_or_else(|| missing("write"))? {
        // The post-write file belongs to Review. Replaying it here sends unrelated
        // content to the model and can truncate the actual change out of the result.
        R::Success(success) if super::edit::is_notebook(call) => {
            let action = if call.arguments["is_new_cell"] == true {
                "Inserted"
            } else {
                "Edited"
            };
            let index = &call.arguments["cell_idx"];
            Ok((format!("{action} cell {index} in {}", success.path), false))
        }
        R::Success(success) if call.name.eq_ignore_ascii_case("Write") => {
            Ok((format!("Wrote contents to {}", success.path), false))
        }
        R::Success(success) => Ok((format!("Updated {}", success.path), false)),
        R::PermissionDenied(value) => Ok((value.error.clone(), true)),
        R::NoSpace(value) => Ok((format!("no space left: {}", value.path), true)),
        R::Error(value) => Ok((value.error.clone(), true)),
        R::Rejected(value) => Ok((value.reason.clone(), true)),
    }
}

fn delete(value: &pb::DeleteResult) -> Result<(String, bool)> {
    use pb::delete_result::Result as R;
    match value.result.as_ref().ok_or_else(|| missing("delete"))? {
        R::Success(value) => Ok((format!("delete success path={}", value.path), false)),
        R::FileNotFound(value) => Ok((format!("file not found: {}", value.path), true)),
        R::NotFile(value) => Ok((format!("not file: {}", value.path), true)),
        R::PermissionDenied(value) => Ok((value.client_visible_error.clone(), true)),
        R::FileBusy(value) => Ok((format!("file busy: {}", value.path), true)),
        R::Rejected(value) => Ok((value.reason.clone(), true)),
        R::Error(value) => Ok((value.error.clone(), true)),
    }
}

fn diagnostics(value: &pb::DiagnosticsResult, call: &ToolCall) -> Result<(String, bool)> {
    use pb::diagnostics_result::Result as R;
    match value
        .result
        .as_ref()
        .ok_or_else(|| missing("diagnostics"))?
    {
        R::Success(value) => Ok((diagnostics_success(value, call), false)),
        R::Error(value) => Ok((value.error.clone(), true)),
        R::Rejected(value) => Ok((value.reason.clone(), true)),
        R::FileNotFound(value) => Ok((format!("file not found: {}", value.path), true)),
        R::PermissionDenied(value) => Ok((format!("permission denied: {}", value.path), true)),
    }
}

/// `codec::request` encodes only `paths[0]` into the `DiagnosticsArgs` exec, and
/// `DiagnosticsSuccess` carries a single `path`, so a multi-path ReadLints call
/// only ever inspects the first entry. Name the rest instead of letting a clean
/// result for one file read as a clean bill of health for all of them.
fn unchecked_lint_paths(call: &ToolCall) -> Vec<&str> {
    call.arguments
        .get("paths")
        .and_then(serde_json::Value::as_array)
        .map(|paths| {
            paths
                .iter()
                .skip(1)
                .filter_map(serde_json::Value::as_str)
                .filter(|path| !path.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn diagnostics_success(value: &pb::DiagnosticsSuccess, call: &ToolCall) -> String {
    let unchecked = unchecked_lint_paths(call);
    let notice = (!unchecked.is_empty()).then(|| {
        format!(
            "[Only {} was checked; ReadLints reads one path per call. Not checked: {}]",
            value.path,
            unchecked.join(", ")
        )
    });
    if value.diagnostics.is_empty() {
        let clean = format!("No diagnostics found in {}", value.path);
        return match notice {
            Some(notice) => format!("{clean}\n{notice}"),
            None => clean,
        };
    }
    let mut lines = value
        .diagnostics
        .iter()
        .map(|diagnostic| {
            let location = diagnostic_location(&value.path, diagnostic.range.as_ref());
            let mut labels = vec![diagnostic_severity(diagnostic.severity)];
            if !diagnostic.source.is_empty() {
                labels.push(diagnostic.source.as_str());
            }
            if !diagnostic.code.is_empty() {
                labels.push(diagnostic.code.as_str());
            }
            if diagnostic.is_stale {
                labels.push("stale");
            }
            format!(
                "{}: [{}] {}",
                location,
                labels.join(" "),
                diagnostic.message
            )
        })
        .collect::<Vec<_>>();
    if value.total_diagnostics != value.diagnostics.len() as i32 {
        lines.push(format!(
            "[Reported {} diagnostics; received {} details]",
            value.total_diagnostics,
            value.diagnostics.len()
        ));
    }
    lines.extend(notice);
    lines.join("\n")
}

fn diagnostic_location(path: &str, range: Option<&pb::Range>) -> String {
    let Some(range) = range else {
        return path.into();
    };
    let Some(start) = &range.start else {
        return path.into();
    };
    let mut location = format!(
        "{}:{}:{}",
        path,
        start.line.saturating_add(1),
        start.column.saturating_add(1)
    );
    if let Some(end) = &range.end {
        location.push_str(&format!(
            "-{}:{}",
            end.line.saturating_add(1),
            end.column.saturating_add(1)
        ));
    }
    location
}

fn diagnostic_severity(value: i32) -> &'static str {
    match pb::DiagnosticSeverity::try_from(value) {
        Ok(pb::DiagnosticSeverity::Error) => "error",
        Ok(pb::DiagnosticSeverity::Warning) => "warning",
        Ok(pb::DiagnosticSeverity::Information) => "information",
        Ok(pb::DiagnosticSeverity::Hint) => "hint",
        Ok(pb::DiagnosticSeverity::Unspecified) | Err(_) => "diagnostic",
    }
}

fn mcp(value: &pb::McpResult) -> Result<(String, bool)> {
    use pb::mcp_result::Result as R;
    match value.result.as_ref().ok_or_else(|| missing("mcp"))? {
        R::Success(value) => Ok((mcp_content(value)?, value.is_error)),
        R::Error(value) => Ok((value.error.clone(), true)),
        R::Rejected(value) => Ok((value.reason.clone(), true)),
        R::PermissionDenied(value) => Ok((value.error.clone(), true)),
        R::ToolNotFound(value) => Ok((format!("MCP tool not found: {}", value.name), true)),
        R::ServerNotFound(value) => Ok((format!("MCP server not found: {}", value.name), true)),
        R::Approved(_) => Err(Error::Protocol("MCP approval is not terminal".into())),
    }
}

fn mcp_content(success: &pb::McpSuccess) -> Result<String> {
    let mut content = Vec::new();
    for item in &success.content {
        match item.content.as_ref() {
            Some(pb::mcp_tool_result_content_item::Content::Text(text)) => {
                if !text.text.is_empty() {
                    content.push(text.text.clone());
                }
                if let Some(location) = &text.output_location {
                    content.push(format!(
                        "MCP output file: {} ({} bytes, {} lines)",
                        location.file_path, location.size_bytes, location.line_count
                    ));
                }
            }
            Some(pb::mcp_tool_result_content_item::Content::Image(image)) => content.push(format!(
                "MCP image: {} ({} bytes)",
                image.mime_type,
                image.data.len()
            )),
            None => {}
        }
    }
    if let Some(structured) = &success.structured_content {
        let value = serde_json::Value::Object(
            structured
                .fields
                .iter()
                .map(|(key, value)| (key.clone(), super::super::prost_json(value)))
                .collect(),
        );
        content.push(serde_json::to_string_pretty(&value)?);
    }
    Ok(if content.is_empty() {
        "MCP tool completed without content".into()
    } else {
        content.join("\n\n")
    })
}

fn read_mcp(value: &pb::ReadMcpResourceExecResult) -> Result<(String, bool)> {
    use pb::read_mcp_resource_exec_result::Result as R;
    match value
        .result
        .as_ref()
        .ok_or_else(|| missing("read MCP resource"))?
    {
        R::Success(value) => Ok((
            match value.content.as_ref() {
                Some(pb::read_mcp_resource_success::Content::Text(text)) => text.clone(),
                Some(pb::read_mcp_resource_success::Content::Blob(blob)) => {
                    format!("read MCP resource blob={}", blob.len())
                }
                None => format!("read MCP resource uri={}", value.uri),
            },
            false,
        )),
        R::Error(value) => Ok((value.error.clone(), true)),
        R::Rejected(value) => Ok((value.reason.clone(), true)),
        R::NotFound(value) => Ok((format!("MCP resource not found: {}", value.uri), true)),
    }
}

fn task(value: &pb::SubagentResult, call: &ToolCall) -> Result<(String, bool)> {
    use pb::subagent_result::Result as R;
    match value.result.as_ref().ok_or_else(|| missing("subagent"))? {
        R::Success(value) if !matches!(TaskTarget::from_call(call)?, TaskTarget::Resume(_)) => {
            let name = call
                .arguments
                .get("description")
                .and_then(serde_json::Value::as_str)
                .filter(|name| !name.is_empty())
                .ok_or_else(|| Error::Protocol("Task call is missing description".into()))?;
            if value.agent_id.trim().is_empty() {
                return Err(Error::Protocol("Task result is missing agent_id".into()));
            }
            let identity = format!("Subagent name: {name}\nSubagent ID: {}", value.agent_id);
            let content = value
                .final_message
                .as_deref()
                .filter(|message| !message.is_empty())
                .map_or(identity.clone(), |message| {
                    format!("{identity}\n\n{message}")
                });
            Ok((content, false))
        }
        R::Success(value)
            if super::render::background_task(value, call)
                && value.final_message.as_deref().is_none_or(str::is_empty) =>
        {
            if value.agent_id.trim().is_empty() {
                return Err(Error::Protocol("Task result is missing agent_id".into()));
            }
            Ok((format!("Subagent ID: {}", value.agent_id), false))
        }
        R::Success(value) => Ok((value.final_message.clone().unwrap_or_default(), false)),
        R::Error(value) => Ok((value.error.clone(), true)),
    }
}

fn missing(name: &str) -> Error {
    Error::Protocol(format!("{name} returned no result"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn background_resume_returns_a_waitable_id_instead_of_empty_output() {
        let call = ToolCall {
            index: 0,
            call_id: "resume".into(),
            model_call_id: "model:0".into(),
            name: "Task".into(),
            arguments_text: String::new(),
            arguments: json!({"resume":"agent", "run_in_background":true}),
            argument_error: None,
        };
        let result = pb::SubagentResult {
            result: Some(pb::subagent_result::Result::Success(pb::SubagentSuccess {
                agent_id: "agent".into(),
                ..Default::default()
            })),
        };
        assert_eq!(
            task(&result, &call).unwrap(),
            ("Subagent ID: agent".into(), false)
        );
    }

    fn read_lints(paths: serde_json::Value) -> ToolCall {
        ToolCall {
            index: 0,
            call_id: "lints".into(),
            model_call_id: "model:0".into(),
            name: "ReadLints".into(),
            arguments_text: String::new(),
            arguments: json!({ "paths": paths }),
            argument_error: None,
        }
    }

    fn clean_result(path: &str) -> pb::exec_client_message::Message {
        pb::exec_client_message::Message::DiagnosticsResult(pb::DiagnosticsResult {
            result: Some(pb::diagnostics_result::Result::Success(
                pb::DiagnosticsSuccess {
                    path: path.into(),
                    diagnostics: Vec::new(),
                    total_diagnostics: 0,
                },
            )),
        })
    }

    /// The codec encodes only `paths[0]` into the DiagnosticsArgs exec, so a
    /// clean result for that one path must not read as "these files are all
    /// clean" for the paths that were never looked at.
    #[test]
    fn read_lints_names_the_paths_it_did_not_check() {
        let call = read_lints(json!(["a.ts", "b.ts", "c.ts"]));
        let (content, is_error) = output(&clean_result("a.ts"), &call).unwrap();
        assert!(!is_error);
        assert!(content.contains("a.ts"));
        assert!(
            content.contains("b.ts") && content.contains("c.ts"),
            "unchecked paths must be reported, got: {content}"
        );
    }

    /// The overwhelmingly common single-path call must be byte-for-byte
    /// unchanged.
    #[test]
    fn read_lints_single_path_result_is_unchanged() {
        let call = read_lints(json!(["a.ts"]));
        let (content, _) = output(&clean_result("a.ts"), &call).unwrap();
        assert_eq!(content, "No diagnostics found in a.ts");
    }

    /// The notice belongs on a result that did report diagnostics too: those
    /// diagnostics are still only a.ts's.
    #[test]
    fn read_lints_reports_unchecked_paths_alongside_diagnostics() {
        let call = read_lints(json!(["a.ts", "b.ts"]));
        let message = pb::exec_client_message::Message::DiagnosticsResult(pb::DiagnosticsResult {
            result: Some(pb::diagnostics_result::Result::Success(
                pb::DiagnosticsSuccess {
                    path: "a.ts".into(),
                    diagnostics: vec![pb::Diagnostic {
                        message: "unused import".into(),
                        severity: pb::DiagnosticSeverity::Warning as i32,
                        ..Default::default()
                    }],
                    total_diagnostics: 1,
                },
            )),
        });
        let (content, _) = output(&message, &call).unwrap();
        assert!(content.contains("unused import"));
        assert!(
            content.contains("Not checked: b.ts"),
            "unchecked paths must be reported, got: {content}"
        );
    }
}
