//! Converts completed Tool work into canonical Tool results.
mod cancelled;
mod exec;
mod gate;
mod interaction;
mod local;
mod mcp;
mod mcp_state;
mod search;

use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;
use tokio::sync::mpsc;

use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{ToolCall, ToolImageReference, ToolResult},
    store::BlobId,
    Error, Result,
};

use super::runtime::now_ms;

pub(crate) use cancelled::cancelled;
pub(crate) use exec::{edit_failure, from_exec};
pub(crate) use interaction::{complete_web_fetch, complete_web_search, from_interaction};
pub(crate) use local::{task_failure, task_follow_up, todo_items, todo_write, update_current_step};
pub(crate) use mcp::{dynamic_failure as dynamic_mcp_failure, failure as mcp_failure};
pub(crate) use search::complete as semble;

#[derive(Clone, Debug)]
pub struct ToolCompletion {
    pub(crate) exec_id: Option<u32>,
    pub(crate) mcp_refresh: Option<Box<mcp_state::Refresh>>,
    result: ToolResult,
    tool_call: pb::ToolCall,
    image: Option<ToolImage>,
    pub(crate) file_change: Option<FileChange>,
}

/// Complete client file snapshots; never projected into model-visible results.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct FileChange {
    pub path: String,
    pub before: Option<String>,
    /// False when Delete succeeded without returning the original file text.
    pub before_is_known: bool,
    pub after: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct ToolImage {
    /// Original bytes for the opt-in gallery only. Never projected into the model request.
    pub(crate) original: Option<(String, Vec<u8>)>,
    pub(crate) data: Vec<u8>,
    pub(crate) mime_type: String,
    pub(crate) path: String,
}

impl ToolCompletion {
    pub fn result(&self) -> &ToolResult {
        &self.result
    }

    pub fn tool_call(&self) -> &pb::ToolCall {
        &self.tool_call
    }

    pub(super) fn with_image(mut self, image: Option<ToolImage>) -> Self {
        self.image = image;
        self
    }

    pub(crate) fn with_hook_additional_contexts(
        mut self,
        contexts: Vec<pb::HookAdditionalContext>,
    ) -> Self {
        if contexts.is_empty() {
            return self;
        }
        append_hooks(&mut self.result.content, &contexts);
        self.tool_call.hook_additional_contexts = contexts;
        self
    }

    pub(crate) fn take_image(&mut self) -> Option<ToolImage> {
        self.image.take()
    }

    pub(crate) fn persist_image(&mut self, blob_id: &BlobId, image: &ToolImage) -> Result<()> {
        self.result.image = Some(ToolImageReference {
            blob_id: blob_id.to_base64(),
            mime_type: image.mime_type.clone(),
            path: image.path.clone(),
        });
        if matches!(
            self.tool_call.tool,
            Some(pb::tool_call::Tool::GenerateImageToolCall(_))
        ) {
            // Its already-bounded live preview remains inline in the native card.
            // Canonical/provider history uses the content-addressed image instead.
            return Ok(());
        }
        let Some(pb::tool_call::Tool::ReadToolCall(call)) = self.tool_call.tool.as_mut() else {
            return Err(Error::Protocol(
                "Read image completion has no Read tool state".into(),
            ));
        };
        let Some(pb::read_tool_result::Result::Success(success)) = call
            .result
            .as_mut()
            .and_then(|result| result.result.as_mut())
        else {
            return Err(Error::Protocol(
                "Read image completion has no success state".into(),
            ));
        };
        // Only a complete image reaches this path. The inline preview limit
        // no longer applies once the entire file is available by ID.
        success.exceeded_limit = false;
        success.output = Some(pb::read_tool_success::Output::DataBlobId(
            blob_id.as_bytes().to_vec(),
        ));
        Ok(())
    }

    pub(crate) fn new(
        call: &ToolCall,
        started_at_ms: u64,
        mut result: ToolResult,
        mut tool: pb::tool_call::Tool,
    ) -> Self {
        // Apply the model-visible size gate once, at the tool completion
        // boundary. Canonical history and every provider projection then
        // carry the same bounded result without reprocessing it.
        gate::tool_completion(&call.name, &mut tool, &mut result.content);
        Self {
            exec_id: None,
            mcp_refresh: None,
            result,
            tool_call: pb::ToolCall {
                tool_call_id: Some(call.call_id.clone()),
                started_at_ms: Some(started_at_ms),
                completed_at_ms: Some(now_ms()),
                tool: Some(tool),
                hook_additional_contexts: Vec::new(),
            },
            image: None,
            file_change: None,
        }
    }

    pub(super) fn from_rendered(
        call: &ToolCall,
        started_at_ms: u64,
        output: String,
        is_error: bool,
        rendered: pb::ToolCall,
    ) -> Result<Self> {
        let tool = rendered.tool.ok_or_else(|| {
            Error::Protocol(format!("tool {} has no Cursor representation", call.name))
        })?;
        Ok(Self::new(
            call,
            started_at_ms,
            ToolResult {
                call_id: call.call_id.clone(),
                content: output,
                is_error,
                image: None,
            },
            tool,
        ))
    }
}

pub(crate) fn append_hooks(output: &mut String, contexts: &[pb::HookAdditionalContext]) {
    let content = contexts
        .iter()
        .map(|context| context.content.trim())
        .filter(|content| !content.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if !content.is_empty() {
        // Hooks have a separate bounded allowance so a full tool result
        // cannot silently erase a conflict notice. Bound inside the wrapper.
        let content =
            gate::truncate_text("Hook context", &neutralize_hook_body(&content), 32 * 1024);
        output.push_str(&format!(
            "\n<system_reminder>\n{content}\n</system_reminder>"
        ));
    }
}

fn neutralize_hook_body(value: &str) -> String {
    static REMINDER_TAG: OnceLock<Regex> = OnceLock::new();
    let regex = REMINDER_TAG.get_or_init(|| {
        Regex::new(r"(?i)<\s*/?\s*system[-_]reminder(?:\s[^>]*|)>")
            .expect("hook reminder regex is valid")
    });
    regex
        .replace_all(value, |matched: &regex::Captures<'_>| {
            format!("&lt;{}", &matched[0][1..])
        })
        .into_owned()
}

#[derive(Clone)]
pub struct ToolResultSender(mpsc::UnboundedSender<Result<ToolCompletion>>);
pub struct ToolResultReceiver(mpsc::UnboundedReceiver<Result<ToolCompletion>>);

pub fn tool_result_channel() -> (ToolResultSender, ToolResultReceiver) {
    let (sender, receiver) = mpsc::unbounded_channel();
    (ToolResultSender(sender), ToolResultReceiver(receiver))
}

impl ToolResultSender {
    pub fn send(&self, result: ToolCompletion) {
        let _ = self.0.send(Ok(result));
    }

    pub fn send_error(&self, error: Error) {
        let _ = self.0.send(Err(error));
    }
}

impl ToolResultReceiver {
    pub(crate) fn try_recv(&mut self) -> Option<Result<ToolCompletion>> {
        self.0.try_recv().ok()
    }
    pub async fn recv(&mut self) -> Option<Result<ToolCompletion>> {
        self.0.recv().await
    }
}

pub(super) fn prost_json(value: &prost_types::Value) -> Value {
    use prost_types::value::Kind;
    match value.kind.as_ref() {
        None | Some(Kind::NullValue(_)) => Value::Null,
        Some(Kind::NumberValue(value)) => serde_json::Number::from_f64(*value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Some(Kind::StringValue(value)) => Value::String(value.clone()),
        Some(Kind::BoolValue(value)) => Value::Bool(*value),
        Some(Kind::StructValue(value)) => Value::Object(
            value
                .fields
                .iter()
                .map(|(key, value)| (key.clone(), prost_json(value)))
                .collect(),
        ),
        Some(Kind::ListValue(value)) => Value::Array(value.values.iter().map(prost_json).collect()),
    }
}

#[cfg(test)]
mod tests;
