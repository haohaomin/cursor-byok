//! Dispatches edit Tool calls.
//! Hidden read phase for file editing tools.

use crate::{model::ToolCall, Result};

use super::ToolStart;
use crate::cursor::tools::{
    codec, edit,
    runtime::{now_ms, CursorToolRuntime, ExecContext},
    tool_call_result,
};

pub(super) async fn start(
    runtime: &CursorToolRuntime,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    let validation = context.edits.validate(&edit::path(call)?).and_then(|()| {
        if super::normalized(&call.name) == "write" {
            edit::write_contents(call)?;
        }
        Ok(())
    });
    if let Err(error) = validation {
        return Ok(ToolStart {
            messages: Vec::new(),
            completion: Some(tool_call_result::edit_failure(call, now_ms(), error)?),
        });
    }
    let id = runtime.reserve_edit_read(call, context).await?;
    Ok(ToolStart {
        messages: vec![codec::edit_read_request(id, call)?],
        completion: None,
    })
}
