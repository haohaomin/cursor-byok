//! One canonical result and one Await card per completed observation.
use super::{super::tool_call_result::ToolCompletion, Wait};
use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{ToolCall, ToolResult},
};

#[allow(clippy::too_many_arguments)]
pub(super) fn complete(
    id: &str,
    runtime_ms: u64,
    path: &str,
    length: u64,
    regex: bool,
    regex_match: Option<String>,
    exit_code: Option<i32>,
) -> pb::await_success::AwaitResult {
    pb::await_success::AwaitResult::Complete(pb::AwaitTaskComplete {
        task_id: id.into(),
        runtime_ms,
        output_file_path: path.into(),
        output_length: length,
        regex_requested: regex,
        regex_match,
        exit_code,
        wake_reason: None,
    })
}

pub(super) fn running(
    id: &str,
    runtime_ms: u64,
    path: &str,
    length: u64,
    regex: bool,
    regex_match: Option<String>,
) -> pb::await_success::AwaitResult {
    pb::await_success::AwaitResult::StillRunning(pb::AwaitTaskStillRunning {
        task_id: id.into(),
        runtime_ms,
        output_file_path: path.into(),
        output_length: length,
        regex_requested: regex,
        regex_match,
        wake_reason: None,
    })
}

fn transcript_length(message: pb::exec_client_message::Message) -> u64 {
    let pb::exec_client_message::Message::ReadResult(pb::ReadResult {
        result: Some(pb::read_result::Result::Success(value)),
    }) = message
    else {
        return 0;
    };
    // Transcript metadata is sufficient even if the client omitted the body.
    // Shell completion, in contrast, needs the entire footer.
    if value.file_size > 0 {
        return value.file_size as u64;
    }
    match value.output {
        Some(pb::read_success::Output::Content(text)) => text.encode_utf16().count() as u64,
        Some(pb::read_success::Output::Data(bytes)) => {
            String::from_utf8_lossy(&bytes).encode_utf16().count() as u64
        }
        None => 0,
    }
}

pub(super) async fn subagent(
    wait: &Wait,
    response: std::result::Result<pb::exec_client_message::Message, String>,
) -> std::result::Result<pb::await_success::AwaitResult, String> {
    let pb::exec_client_message::Message::SubagentAwaitResult(result) = response? else {
        return Err("Expected SubagentAwaitResult from Cursor".into());
    };
    use super::super::text::{nonblank, nonblank_or};
    use pb::subagent_await_result::Result;
    let id = &wait.args.task_id;
    let (path, done) = match result.result {
        Some(Result::Complete(value)) => (value.transcript_path, true),
        Some(Result::StillRunning(value)) => (value.transcript_path, false),
        Some(Result::NotFound(value)) => {
            return Err(format!(
                "Subagent not found: {}",
                nonblank_or(&value.agent_id, id)
            ))
        }
        Some(Result::Error(value)) if nonblank(&value.error).is_none() => {
            return Err(format!("Subagent wait failed: {id}"))
        }
        Some(Result::Error(value)) => return Err(value.error),
        None => return Err("Cursor returned an empty SubagentAwaitResult".into()),
    };
    let path = path.as_deref().and_then(nonblank).unwrap_or_default();
    let length = if path.is_empty() || wait.steer.is_cancelled() {
        0
    } else {
        match wait.read(path).await {
            Ok((message, response)) => {
                wait.queue(message).await;
                tokio::select! {
                    biased;
                    result = wait.receive(response) => result.map(transcript_length).unwrap_or_default(),
                    _ = wait.steer.cancelled() => 0,
                }
            }
            Err(_) => 0,
        }
    };
    let elapsed = wait.started.elapsed().as_millis() as u64;
    Ok(if done {
        complete(id, elapsed, path, length, false, None, None)
    } else {
        running(id, elapsed, path, length, false, None)
    })
}

pub(super) fn completion(
    wait: &Wait,
    result: std::result::Result<pb::await_success::AwaitResult, String>,
    final_message: Option<&str>,
) -> ToolCompletion {
    finish(
        &wait.call,
        wait.started_ms,
        Some(wait.args.wire()),
        result,
        final_message,
    )
}

pub(crate) fn validation_failure(call: &ToolCall, error: String) -> ToolCompletion {
    // Invalid input has no valid typed arguments, but still belongs to Await.
    // Context failures retain the successfully validated arguments.
    finish(
        call,
        super::now_ms(),
        super::arguments(call).ok().map(|args| args.wire()),
        Err(error),
        None,
    )
}

fn finish(
    call: &ToolCall,
    started_ms: u64,
    args: Option<pb::AwaitArgs>,
    result: std::result::Result<pb::await_success::AwaitResult, String>,
    final_message: Option<&str>,
) -> ToolCompletion {
    let (content, is_error, wire) = match result {
        Ok(result) => {
            let mut content = match &result {
                pb::await_success::AwaitResult::Complete(value) => serde_json::json!({
                    "task_id":value.task_id,"status":"completed","runtime_ms":value.runtime_ms,
                    "output_file_path":value.output_file_path,"output_length":value.output_length,
                    "regex_match":value.regex_match,"exit_code":value.exit_code,
                }),
                pb::await_success::AwaitResult::StillRunning(value) => serde_json::json!({
                    "task_id":value.task_id,"status":"still_running","runtime_ms":value.runtime_ms,
                    "output_file_path":value.output_file_path,"output_length":value.output_length,
                    "regex_match":value.regex_match,
                }),
            };
            if let Some(text) = final_message.filter(|s| !s.is_empty()) {
                content["final_message"] = text.into();
            }
            (
                content.to_string(),
                false,
                pb::await_result::Result::Success(pb::AwaitSuccess {
                    await_result: Some(result),
                }),
            )
        }
        Err(error) => (
            error.clone(),
            true,
            pb::await_result::Result::Error(pb::AwaitError { error }),
        ),
    };
    ToolCompletion::new(
        call,
        started_ms,
        ToolResult {
            call_id: call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        pb::tool_call::Tool::AwaitToolCall(pb::AwaitToolCall {
            args,
            result: Some(pb::AwaitResult { result: Some(wire) }),
        }),
    )
}
