//! Terminal presentation for one workspace collection Exec, never a model tool call.
use crate::cursor::protocol::{events::server_interaction, proto::agent::v1 as pb};
use crate::search::snapshot::{diagnostic, MAX_DIAGNOSTIC};

use super::{now_ms, ExecContext, ToolCall};

pub(super) struct Collection {
    pub(super) stdout: String,
    pub(super) stderr: String,
    args: pb::ShellArgs,
    started_at_ms: u64,
}

pub(super) enum Stopped<'a> {
    Rejected(&'a pb::ShellRejected),
    PermissionDenied(&'a pb::ShellPermissionDenied),
    Exit {
        code: i32,
        aborted: bool,
        stdout: &'a str,
        stderr: &'a str,
    },
    Timeout(i32),
    SpawnError(String),
}

impl Collection {
    // Only a status-only receipt can reuse the streamed page. Never
    // reconstruct a filtered, redirected or truncated final response.
    pub(super) fn page<'a>(&'a self, receipt: Option<&'a pb::ShellSuccess>) -> &'a str {
        let Some(value) = receipt else {
            return &self.stdout;
        };
        if !value.stdout.is_empty() {
            return &value.stdout;
        }
        if let Some(combined) = value
            .interleaved_output
            .as_deref()
            .filter(|s| !s.is_empty())
        {
            return combined;
        }
        if value.output_head.is_some()
            || value.output_tail.is_some()
            || value.elided_chars.unwrap_or_default() > 0
            || value.output_location.is_some()
            || !value.stderr.is_empty()
        {
            return "";
        }
        &self.stdout
    }

    pub(super) fn new(call: &ToolCall, context: &ExecContext, command: String) -> Self {
        Self {
            stdout: String::new(),
            stderr: String::new(),
            args: pb::ShellArgs {
                command: command.clone(),
                working_directory: call.arguments["repo"].as_str().unwrap_or_default().into(),
                // Cursor resolves terminal review by tool_call_id. The parent
                // Semble card is an MCP card and cannot own a terminal review.
                tool_call_id: uuid::Uuid::new_v4().to_string(),
                simple_commands: vec![command],
                timeout: 30_000,
                hard_timeout: Some(30_000),
                timeout_behavior: pb::TimeoutBehavior::Cancel as i32,
                file_output_threshold_bytes: Some(
                    (crate::search::snapshot::MAX_OUTPUT_BYTES + 1024) as u64,
                ),
                close_stdin: true,
                conversation_id: Some(context.conversation_id.clone()),
                admin_command_denylist: context.admin_command_denylist.clone(),
                description: Some("Collect allowed workspace files for semantic search".into()),
                // Keep Cursor's configured policy, including approval.
                ..Default::default()
            },
            started_at_ms: now_ms(),
        }
    }

    fn card(&self, result: Option<pb::ShellResult>) -> pb::ToolCall {
        pb::ToolCall {
            tool_call_id: Some(self.args.tool_call_id.clone()),
            started_at_ms: Some(self.started_at_ms),
            completed_at_ms: result.as_ref().map(|_| now_ms()),
            tool: Some(pb::tool_call::Tool::ShellToolCall(pb::ShellToolCall {
                args: Some(self.args.clone()),
                result,
                description: self.args.description.clone(),
            })),
            ..Default::default()
        }
    }

    pub(super) fn request(&self, id: u32, model_call_id: &str) -> Vec<pb::AgentServerMessage> {
        vec![
            server_interaction(pb::interaction_update::Message::ToolCallStarted(
                pb::ToolCallStartedUpdate {
                    call_id: self.args.tool_call_id.clone(),
                    tool_call: Some(self.card(None)),
                    model_call_id: model_call_id.into(),
                },
            )),
            pb::AgentServerMessage {
                message: Some(pb::agent_server_message::Message::ExecServerMessage(
                    pb::ExecServerMessage {
                        id,
                        exec_id: uuid::Uuid::new_v4().to_string(),
                        message: Some(pb::exec_server_message::Message::ShellStreamArgs(
                            self.args.clone(),
                        )),
                        ..Default::default()
                    },
                )),
                ..Default::default()
            },
        ]
    }

    pub(super) fn completed(
        &self,
        model_call_id: &str,
        error: Option<&str>,
    ) -> pb::AgentServerMessage {
        // Collector envelopes contain source bodies. Only the search result is
        // model-visible; the auxiliary card reports status, not those bodies.
        let result = match error {
            Some(error) => pb::shell_result::Result::SpawnError(pb::ShellSpawnError {
                command: self.args.command.clone(),
                working_directory: self.args.working_directory.clone(),
                error: error.into(),
            }),
            None => pb::shell_result::Result::Success(pb::ShellSuccess {
                command: self.args.command.clone(),
                working_directory: self.args.working_directory.clone(),
                exit_code: 0,
                stdout: "Workspace collector exited with code 0.".into(),
                ..Default::default()
            }),
        };
        self.finish(model_call_id, result)
    }

    pub(super) fn stopped(
        &self,
        model_call_id: &str,
        reason: Stopped<'_>,
    ) -> (pb::AgentServerMessage, String) {
        use pb::shell_result::Result;
        let command = self.args.command.clone();
        let working_directory = self.args.working_directory.clone();
        let (result, message) = match reason {
            Stopped::Rejected(value) => (
                Result::Rejected(pb::ShellRejected {
                    command,
                    working_directory,
                    reason: value.reason.clone(),
                    is_readonly: value.is_readonly,
                }),
                format!("Workspace collection rejected: {}", value.reason),
            ),
            Stopped::PermissionDenied(value) => (
                Result::PermissionDenied(pb::ShellPermissionDenied {
                    command,
                    working_directory,
                    error: value.error.clone(),
                    is_readonly: value.is_readonly,
                }),
                "Workspace collection permission denied".into(),
            ),
            Stopped::Exit {
                code,
                aborted,
                stdout,
                stderr,
            } => {
                let stdout = if stdout.is_empty() {
                    &self.stdout
                } else {
                    stdout
                };
                let stderr = if stderr.is_empty() {
                    &self.stderr
                } else {
                    stderr
                };
                let reason = diagnostic(stdout);
                let detail = reason
                    .as_deref()
                    .unwrap_or_else(|| stderr[..stderr.floor_char_boundary(MAX_DIAGNOSTIC)].trim());
                let mut message =
                    format!("Workspace collection exited with code {code} (aborted={aborted})");
                if !detail.is_empty() {
                    message.push_str(": ");
                    message.push_str(detail);
                }
                (
                    Result::Failure(pb::ShellFailure {
                        command,
                        working_directory,
                        exit_code: code,
                        aborted,
                        stderr: message.clone(),
                        ..Default::default()
                    }),
                    message,
                )
            }
            Stopped::Timeout(timeout_ms) => (
                Result::Timeout(pb::ShellTimeout {
                    command,
                    working_directory,
                    timeout_ms,
                }),
                format!("Workspace collection timed out after {timeout_ms} ms"),
            ),
            Stopped::SpawnError(mut error) => {
                error.truncate(error.floor_char_boundary(MAX_DIAGNOSTIC));
                (
                    Result::SpawnError(pb::ShellSpawnError {
                        command,
                        working_directory,
                        error: error.clone(),
                    }),
                    error,
                )
            }
        };
        (self.finish(model_call_id, result), message)
    }

    fn finish(
        &self,
        model_call_id: &str,
        result: pb::shell_result::Result,
    ) -> pb::AgentServerMessage {
        server_interaction(pb::interaction_update::Message::ToolCallCompleted(
            pb::ToolCallCompletedUpdate {
                call_id: self.args.tool_call_id.clone(),
                tool_call: Some(self.card(Some(pb::ShellResult {
                    result: Some(result),
                    ..Default::default()
                }))),
                model_call_id: model_call_id.into(),
            },
        ))
    }
}
