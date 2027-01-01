//! Coordinates command execution Tool results.
mod glob;
mod grep;
mod output;
mod read;
mod render;

use crate::{
    cursor::{protocol::proto::agent::v1 as pb, tools::codec as interaction},
    model::{ToolCall, ToolResult},
    Error, Result,
};

use super::{mcp_state, FileChange, ToolCompletion, ToolImage};
use crate::cursor::tools::{
    edit,
    runtime::{ExecStage, PendingExec},
};

pub(crate) fn from_exec(
    mut pending: PendingExec,
    wire_result: &pb::exec_client_message::Message,
) -> Result<ToolCompletion> {
    use pb::{exec_client_message::Message, tool_call::Tool};
    let call = &pending.call;
    let mut rendered = match &pending.stage {
        ExecStage::DynamicMcp(definition) => {
            interaction::render_dynamic_mcp(call, definition, false)
        }
        _ => interaction::render_tool_call(call, false)?,
    };
    let mut file_change = None;
    match (rendered.tool.as_mut(), wire_result) {
        (Some(Tool::ShellToolCall(tool)), Message::ShellResult(result))
        | (Some(Tool::ShellToolCall(tool)), Message::MiniSweAgentBashResult(result)) => {
            tool.result = Some(result.clone());
        }
        (Some(Tool::DeleteToolCall(tool)), Message::DeleteResult(result)) => {
            if let Some(pb::delete_result::Result::Success(success)) = &result.result {
                file_change = Some(FileChange {
                    path: success.path.clone(),
                    before: Some(success.prev_content.clone()),
                    before_is_known: success.file_size == 0 || !success.prev_content.is_empty(),
                    after: None,
                });
            }
            tool.result = Some(result.clone());
        }
        (Some(Tool::GrepToolCall(tool)), Message::GrepResult(result)) => {
            tool.result = Some(result.clone());
        }
        (Some(Tool::GlobToolCall(tool)), Message::GrepResult(result)) => {
            let args = tool
                .args
                .as_ref()
                .ok_or_else(|| Error::Protocol("Glob requires arguments".into()))?;
            tool.result = Some(glob::render(result, args)?);
        }
        (Some(Tool::ReadToolCall(tool)), Message::ReadResult(result))
        | (Some(Tool::ReadToolCall(tool)), Message::RedactedReadResult(result)) => {
            let args = tool
                .args
                .as_ref()
                .ok_or_else(|| Error::Protocol("Read requires arguments".into()))?;
            tool.result = Some(read::render(
                result,
                args,
                &pending.context.terminals_folder,
            )?);
        }
        (Some(Tool::ReadLintsToolCall(tool)), Message::DiagnosticsResult(result)) => {
            tool.result = Some(render::diagnostics(result)?);
        }
        (Some(Tool::GetMcpToolsToolCall(tool)), Message::McpStateExecResult(result)) => {
            let ExecStage::McpState(pattern) = pending.stage else {
                return Err(Error::Protocol("unexpected MCP state result".into()));
            };
            let args = tool
                .args
                .take()
                .ok_or_else(|| Error::Protocol("GetMcpTools requires arguments".into()))?;
            return mcp_state::complete(call, pending.started_at_ms, args, pattern, result);
        }
        (Some(Tool::McpToolCall(tool)), Message::McpResult(result)) => {
            if matches!(pending.stage, ExecStage::Direct) {
                tool.args = Some(interaction::mcp_meta_args(
                    call,
                    &pending.context.mcp_routes,
                )?);
            }
            tool.result = Some(render::mcp(result)?);
        }
        (Some(Tool::ReadMcpResourceToolCall(tool)), Message::ReadMcpResourceExecResult(result)) => {
            tool.result = Some(result.clone());
        }
        (Some(Tool::TaskToolCall(tool)), Message::SubagentResult(result)) => {
            tool.result = Some(render::task(result, call, pending.started_at_ms)?);
        }
        (Some(Tool::EditToolCall(tool)), Message::WriteResult(result)) => {
            tool.result = Some(match (&mut pending.stage, result.result.as_ref()) {
                (ExecStage::EditWrite(write), Some(pb::write_result::Result::Success(success))) => {
                    if let Some(after) = &success.file_content_after_write {
                        write.after.clone_from(after);
                    }
                    let card = edit::success(
                        success.path.clone(),
                        write,
                        super::gate::edit_limit(&call.name),
                    );
                    file_change = Some(FileChange {
                        path: success.path.clone(),
                        before: write.before.take(),
                        before_is_known: true,
                        after: Some(std::mem::take(&mut write.after)),
                    });
                    card
                }
                _ => render::write(result)?,
            });
        }
        _ => {
            return Err(Error::Protocol(format!(
                "unexpected Exec result for tool {}",
                call.name
            )));
        }
    }
    let mut tool = rendered.tool.ok_or_else(|| {
        Error::Protocol(format!("tool {} has no Cursor representation", call.name))
    })?;
    let ((mut content, is_error), read_image) = match &mut tool {
        Tool::ReadToolCall(read) => (output::read(read)?, read_image(read)),
        Tool::ShellToolCall(shell) => {
            let mini_swe = matches!(wire_result, Message::MiniSweAgentBashResult(_));
            (output::shell(shell, &mut pending, mini_swe)?, None)
        }
        _ => (output::output(wire_result, call)?, None),
    };
    if let Some(image) = &read_image {
        content = format!("Read image file: {}", image.path);
    }
    let call = &pending.call;
    let mut completion = ToolCompletion::new(
        call,
        pending.started_at_ms,
        ToolResult {
            call_id: call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        tool,
    )
    .with_image(read_image);
    completion.file_change = file_change;
    Ok(completion)
}

fn read_image(read: &pb::ReadToolCall) -> Option<ToolImage> {
    let pb::read_tool_result::Result::Success(success) = read.result.as_ref()?.result.as_ref()?
    else {
        return None;
    };
    let pb::read_tool_success::Output::Data(data) = success.output.as_ref()? else {
        return None;
    };
    Some(ToolImage {
        original: None,
        mime_type: image_mime_type(data)?.into(),
        data: data.clone(),
        path: success.path.clone(),
    })
}

fn image_mime_type(data: &[u8]) -> Option<&'static str> {
    let reader = image::ImageReader::new(std::io::Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    let format = reader.format()?;
    let (width, height) = reader.into_dimensions().ok()?;
    if width == 0 || height == 0 {
        return None;
    }
    match format {
        image::ImageFormat::Png => Some("image/png"),
        image::ImageFormat::Jpeg => Some("image/jpeg"),
        image::ImageFormat::Gif => Some("image/gif"),
        image::ImageFormat::WebP => Some("image/webp"),
        _ => None,
    }
}

pub(crate) fn edit_failure(
    call: &ToolCall,
    started_at_ms: u64,
    error: String,
) -> Result<ToolCompletion> {
    use pb::tool_call::Tool;
    let path = edit::path(call)?;
    let tool = match interaction::render_tool_call(call, false)?.tool {
        Some(Tool::EditToolCall(mut tool)) => {
            tool.result = Some(edit::failure(path, error.clone()));
            Tool::EditToolCall(tool)
        }
        Some(Tool::DeleteToolCall(mut tool)) => {
            tool.result = Some(pb::DeleteResult {
                result: Some(pb::delete_result::Result::PermissionDenied(
                    pb::DeletePermissionDenied {
                        path,
                        client_visible_error: error.clone(),
                        is_readonly: true,
                    },
                )),
            });
            Tool::DeleteToolCall(tool)
        }
        _ => {
            return Err(Error::Protocol(format!(
                "{} is not an edit tool",
                call.name
            )))
        }
    };
    Ok(ToolCompletion::new(
        call,
        started_at_ms,
        ToolResult {
            call_id: call.call_id.clone(),
            content: error,
            is_error: true,
            image: None,
        },
        tool,
    ))
}
