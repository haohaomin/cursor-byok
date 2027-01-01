//! One approved image call: client reference reads → official RPC → client write → result.
mod files;
#[cfg(test)]
mod tests;

use super::{
    codec,
    runtime::{CursorToolRuntime, PendingInteraction},
    tool_call_result::{ToolCompletion, ToolImage, ToolResultSender},
};
use crate::{
    cursor::{
        protocol::proto::{agent::v1 as pb, aiserver::v1 as ai},
        services::{
            blob_sync::BlobSynchronizer,
            image_generation::{OfficialImages, MAX_IMAGE_BYTES},
        },
    },
    model::ToolResult,
    store::BlobId,
    Error, Result,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone)]
pub(super) struct ImageExecutor {
    pub service: OfficialImages,
    pub blobs: BlobSynchronizer,
}

pub(crate) fn workspace(env: Option<&pb::RequestContextEnv>, mode: i32) -> Option<String> {
    if !matches!(
        pb::AgentMode::try_from(mode),
        Ok(pb::AgentMode::Agent | pb::AgentMode::Multitask)
    ) {
        return None;
    }
    let env = env?;
    // Cursor's project folder can hold its transcripts outside the opened workspace.
    env.workspace_paths
        .iter()
        .map(String::as_str)
        .chain([env.project_folder.as_str()])
        .chain(env.artifacts_folder.as_deref())
        .find(|path| !path.trim().is_empty())
        .map(str::to_owned)
}

impl ImageExecutor {
    pub(super) async fn start(
        &self,
        runtime: &CursorToolRuntime,
        results: &ToolResultSender,
        pending: PendingInteraction,
        description: String,
    ) {
        let Some(cancelled) = pending.work.clone() else {
            results.send_error(Error::Protocol(
                "Image approval has no execution owner".into(),
            ));
            return;
        };
        if cancelled.load(Ordering::Acquire) {
            return;
        }
        let job = Job {
            executor: self.clone(),
            runtime: runtime.clone(),
            cancelled: cancelled.clone(),
            pending,
        };
        let call_id = job.pending.call.call_id.clone();
        let sender = results.clone();
        let worker = tokio::spawn(async move {
            let outcome = job.run(description).await;
            let completion = complete(&job.pending, outcome);
            job.runtime
                .finish_worker(
                    &job.pending.call.call_id,
                    &job.cancelled,
                    &sender,
                    completion,
                )
                .await;
        });
        runtime
            .attach_worker(&call_id, &cancelled, worker.abort_handle())
            .await;
    }
}

struct Job {
    executor: ImageExecutor,
    runtime: CursorToolRuntime,
    cancelled: Arc<AtomicBool>,
    pending: PendingInteraction,
}

impl Job {
    async fn request(
        &self,
        message: pb::exec_server_message::Message,
    ) -> Result<pb::exec_client_message::Message> {
        let (id, receiver) = self
            .runtime
            .reserve_await(&self.pending.call, &self.pending.context, &self.cancelled)
            .await?;
        self.runtime
            .queue_exec(
                id,
                pb::AgentServerMessage {
                    message: Some(pb::agent_server_message::Message::ExecServerMessage(
                        pb::ExecServerMessage {
                            id,
                            exec_id: format!("image-{}-{id}", self.pending.call.call_id),
                            message: Some(message),
                            accept_hook_additional_contexts: Some(false),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                },
            )
            .await;
        receiver
            .await
            .map_err(|_| Error::Protocol("Image file operation was cancelled".into()))?
            .map_err(Error::Protocol)
    }

    async fn read(&self, path: &str) -> Result<Vec<u8>> {
        let response = self
            .request(pb::exec_server_message::Message::ReadArgs(pb::ReadArgs {
                path: path.into(),
                tool_call_id: self.pending.call.call_id.clone(),
                ..Default::default()
            }))
            .await?;
        let pb::exec_client_message::Message::ReadResult(result) = response else {
            return Err(Error::Protocol(
                "Cursor did not return an unredacted reference image".into(),
            ));
        };
        let Some(pb::read_result::Result::Success(read)) = result.result else {
            return Err(Error::Protocol(
                "Cursor could not read the reference image or permission was denied".into(),
            ));
        };
        if read.truncated || read.range_applied || read.file_size > MAX_IMAGE_BYTES as i64 {
            return Err(Error::Protocol(
                "Reference image is incomplete or exceeds the size limit".into(),
            ));
        }
        if let Some(pb::read_success::Output::Data(data)) = read.output {
            return Ok(data);
        }
        if let Some(id) = read.output_blob_id {
            return self
                .executor
                .blobs
                .get(&BlobId::from_bytes(&id)?)
                .await?
                .ok_or_else(|| Error::Protocol("Reference image blob is unavailable".into()));
        }
        Err(Error::Protocol(
            "Reference image did not contain binary image data".into(),
        ))
    }

    async fn run(&self, description: String) -> Result<ToolImage> {
        if description.trim().is_empty() {
            return Err(Error::Protocol(
                "Approved image description is empty".into(),
            ));
        }
        let root = self
            .pending
            .context
            .image_directory
            .as_deref()
            .ok_or_else(|| {
                Error::Protocol("Image generation requires a writable Agent workspace".into())
            })?;
        let args = &self.pending.call.arguments;
        let stem = files::filename(args.get("filename").and_then(serde_json::Value::as_str))?;
        // Reject invalid destinations before sending any reference or prompt to Cursor.
        let directory = self.executor.service.output_directory();
        files::destination(root, directory, &stem, "png")?;
        let paths: Vec<String> = match args.get("reference_image_paths") {
            None => Vec::new(),
            Some(value) => serde_json::from_value(value.clone())?,
        };
        if paths.len() > 8 || paths.iter().any(|path| path.trim().is_empty()) {
            return Err(Error::Protocol(
                "GenerateImage supports up to eight nonempty reference image paths".into(),
            ));
        }
        let mut references = Vec::new();
        let mut total = 0usize;
        for path in paths {
            let data = self.read(&path).await?;
            total = total.saturating_add(data.len());
            if total > MAX_IMAGE_BYTES {
                return Err(Error::Protocol(
                    "Reference images exceed the combined 16 MiB limit".into(),
                ));
            }
            let (_, mime, _) = files::decode(&data, None)?;
            references.push(ai::GenerateImageReferenceImage {
                data: STANDARD.encode(data),
                mime_type: mime.into(),
            });
        }
        if self.cancelled.load(Ordering::Acquire) {
            return Err(Error::Protocol("Image generation was cancelled".into()));
        }
        let aspect_ratio = args
            .get("aspect_ratio")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned);
        let generated = self
            .executor
            .service
            .generate(description, references, aspect_ratio)
            .await?;
        let (image, mime, extension) = files::decode(&generated.data, Some(&generated.mime_type))?;
        let path = files::destination(root, directory, &stem, extension)?;
        let preview = files::preview(&image)?;
        let original = self
            .executor
            .service
            .keep_originals()
            .then(|| (mime.to_owned(), generated.data.clone()));
        let response = self
            .request(pb::exec_server_message::Message::WriteArgs(pb::WriteArgs {
                path: path.clone(),
                file_bytes: generated.data,
                confine_to_workspace: true,
                tool_call_id: self.pending.call.call_id.clone(),
                ..Default::default()
            }))
            .await?;
        let path = match response {
            pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                result: Some(pb::write_result::Result::Success(saved)),
            }) => super::text::nonblank_or(&saved.path, &path).to_owned(),
            pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                result: Some(pb::write_result::Result::NoSpace(_)),
            }) => {
                return Err(Error::Protocol(
                    "Cursor could not save the image: no space left".into(),
                ))
            }
            pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                result: Some(pb::write_result::Result::Rejected(_)),
            }) => {
                return Err(Error::Protocol(
                    "Saving the generated image was rejected".into(),
                ))
            }
            pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                result: Some(pb::write_result::Result::PermissionDenied(_)),
            }) => {
                return Err(Error::Protocol(
                    "Cursor has no permission to save the generated image".into(),
                ))
            }
            _ => {
                return Err(Error::Protocol(
                    "Cursor did not confirm saving the generated image".into(),
                ))
            }
        };
        Ok(ToolImage {
            original,
            data: preview,
            mime_type: "image/png".into(),
            path,
        })
    }
}

fn complete(pending: &PendingInteraction, outcome: Result<ToolImage>) -> Result<ToolCompletion> {
    let mut rendered = codec::render_tool_call(&pending.call, false)?;
    let Some(pb::tool_call::Tool::GenerateImageToolCall(card)) = rendered.tool.as_mut() else {
        return Err(Error::Protocol(
            "Image executor received another tool".into(),
        ));
    };
    let (result, content, image, is_error) = match outcome {
        Ok(image) => (
            pb::generate_image_result::Result::Success(pb::GenerateImageSuccess {
                file_path: image.path.clone(),
                image_data: STANDARD.encode(&image.data),
            }),
            format!("Generated image saved to {}", image.path),
            Some(image),
            false,
        ),
        Err(error) => {
            let text = error.to_string();
            (
                pb::generate_image_result::Result::Error(pb::GenerateImageError {
                    error: text.clone(),
                }),
                text,
                None,
                true,
            )
        }
    };
    card.result = Some(pb::GenerateImageResult {
        result: Some(result),
    });
    Ok(ToolCompletion::new(
        &pending.call,
        pending.started_at_ms,
        ToolResult {
            call_id: pending.call.call_id.clone(),
            content,
            is_error,
            image: None,
        },
        rendered.tool.expect("image card"),
    )
    .with_image(image))
}
