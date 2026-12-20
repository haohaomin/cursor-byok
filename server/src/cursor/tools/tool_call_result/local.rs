//! Converts server-local Tool completions into Tool results.
use serde_json::Value;

use crate::{
    cursor::{
        prompting::apply_todo_write, protocol::proto::agent::v1 as pb, tools::codec as interaction,
    },
    model::{ToolCall, ToolResult},
    Error, Result,
};

use super::{now_ms, ToolCompletion};

pub(crate) fn task_failure(call: &ToolCall, error: &str) -> Result<ToolCompletion> {
    let mut rendered = interaction::render_tool_call(call, false)?;
    let Some(pb::tool_call::Tool::TaskToolCall(tool)) = rendered.tool.as_mut() else {
        return Err(Error::Protocol("Task has no Cursor representation".into()));
    };
    tool.result = Some(pb::TaskResult {
        result: Some(pb::task_result::Result::Error(pb::TaskError {
            error: error.into(),
        })),
    });
    let tool = rendered
        .tool
        .ok_or_else(|| Error::Protocol("Task has no Cursor representation".into()))?;
    Ok(ToolCompletion::new(
        call,
        now_ms(),
        ToolResult {
            call_id: call.call_id.clone(),
            content: error.into(),
            is_error: true,
            image: None,
        },
        tool,
    ))
}

pub(crate) fn task_follow_up(
    call: &ToolCall,
    started: u64,
    answer: Option<&str>,
) -> Result<ToolCompletion> {
    let mut rendered = interaction::render_tool_call(call, false)?;
    let Some(pb::tool_call::Tool::TaskToolCall(tool)) = rendered.tool.as_mut() else {
        return Err(Error::Protocol("Task has no Cursor representation".into()));
    };
    let agent = call.arguments["resume"].as_str().expect("resume target");
    let text = answer.unwrap_or("Follow-up delivered to the running subagent. Use Await with the original ID for the final reply.");
    tool.result = Some(pb::TaskResult {
        result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
            agent_id: Some(agent.into()),
            is_background: answer.is_none(),
            result_suffix: Some(text.into()),
            background_reason: pb::SubagentBackgroundReason::QueuedFollowUp as i32,
            ..Default::default()
        })),
    });
    ToolCompletion::from_rendered(
        call,
        started,
        format!("Subagent ID: {agent}\n{text}"),
        false,
        rendered,
    )
}

/// Validate the full list before publishing a completion. Only the card shows
/// the previous and next lists. A successful model result retains the patch.
pub(crate) fn todo_write(call: &ToolCall, state: &mut Value) -> ToolCompletion {
    use pb::update_todos_result::Result as Outcome;
    let started = now_ms();
    let merge = call.arguments["merge"] == true;
    let args = pb::UpdateTodosArgs {
        todos: todo_items(state),
        merge,
    };
    let outcome = match apply_edit(state, &call.arguments) {
        Ok(todos) => Outcome::Success(pb::UpdateTodosSuccess {
            total_count: todos.len() as i32,
            todos,
            was_merge: merge,
        }),
        Err(error) => Outcome::Error(pb::UpdateTodosError { error }),
    };
    let (content, is_error) = match &outcome {
        Outcome::Success(_) => (call.arguments.to_string(), false),
        Outcome::Error(e) => (e.error.clone(), true),
    };
    ToolCompletion::new(
        call,
        started,
        ToolResult {
            call_id: call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        pb::tool_call::Tool::UpdateTodosToolCall(pb::UpdateTodosToolCall {
            args: Some(args),
            result: Some(pb::UpdateTodosResult {
                result: Some(outcome),
            }),
        }),
    )
}

fn apply_edit(state: &mut Value, edit: &Value) -> std::result::Result<Vec<pb::TodoItem>, String> {
    let merge = edit
        .get("merge")
        .and_then(Value::as_bool)
        .ok_or("TodoWrite requires a boolean merge flag")?;
    if merge {
        // Check patch keys before folding so duplicate ids cannot mask each other.
        crate::cursor::todos::entries(edit)?;
    }
    let next = apply_todo_write(Some(state.clone()), edit.clone());
    let todos = crate::cursor::todos::checked_items(&next)?;
    *state = next;
    Ok(todos)
}

pub(crate) fn update_current_step(call: &ToolCall, message_index: usize) -> Result<ToolCompletion> {
    let current_step = call
        .arguments
        .get("current_step")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let mut rendered = interaction::render_tool_call(call, false)?;
    let Some(pb::tool_call::Tool::CommunicateUpdateToolCall(tool)) = rendered.tool.as_mut() else {
        return Err(Error::Protocol(
            "UpdateCurrentStep has no Cursor representation".into(),
        ));
    };
    let message_index = u32::try_from(message_index)
        .map_err(|_| Error::Protocol("Cursor message index space exhausted".into()))?;
    tool.result = Some(pb::CommunicateUpdateResult {
        result: Some(pb::communicate_update_result::Result::Success(
            pb::CommunicateUpdateSuccess {
                current_step: current_step.clone(),
                message_index,
            },
        )),
    });
    let tool = rendered
        .tool
        .ok_or_else(|| Error::Protocol("UpdateCurrentStep has no Cursor representation".into()))?;
    Ok(ToolCompletion::new(
        call,
        now_ms(),
        ToolResult {
            call_id: call.call_id.clone(),
            content: serde_json::json!({
                "success": {
                    "current_step": current_step,
                    "message_index": message_index,
                }
            })
            .to_string(),
            is_error: false,
            image: None,
        },
        tool,
    ))
}

pub(crate) fn todo_items(arguments: &Value) -> Vec<pb::TodoItem> {
    arguments
        .get("todos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|todo| pb::TodoItem {
            id: text(todo, "id"),
            content: text(todo, "content"),
            status: match todo
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("pending")
            {
                "in_progress" => pb::TodoStatus::InProgress as i32,
                "completed" => pb::TodoStatus::Completed as i32,
                "cancelled" => pb::TodoStatus::Cancelled as i32,
                _ => pb::TodoStatus::Pending as i32,
            },
            created_at: 0,
            updated_at: 0,
            dependencies: todo
                .get("dependencies")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        })
        .collect()
}

fn text(value: &Value, name: &str) -> String {
    value
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .into()
}
