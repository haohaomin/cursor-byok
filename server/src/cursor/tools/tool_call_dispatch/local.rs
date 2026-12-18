//! Dispatches server-local Tool calls.

use crate::{model::ToolCall, Result};

use super::ToolStart;
use crate::cursor::tools::tool_call_result as result;

pub(super) fn update_current_step(call: &ToolCall, message_index: usize) -> Result<ToolStart> {
    Ok(ToolStart {
        messages: Vec::new(),
        completion: Some(result::update_current_step(call, message_index)?),
    })
}

pub(super) fn task_failure(call: &ToolCall, error: &str) -> Result<ToolStart> {
    Ok(ToolStart {
        messages: Vec::new(),
        completion: Some(result::task_failure(call, error)?),
    })
}
