//! Local console only. Scope every lookup to the conversation of a recorded BYOK call.
use super::ControlService;
use crate::{Error, Result};
use axum::{
    body::Body,
    extract::{Path, State},
    http::header,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use std::io::{Seek, Write};
use tokio_util::io::ReaderStream;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

pub(crate) fn routes(service: ControlService) -> Router {
    Router::new()
        .route("/llm-calls/{call_id}/images", get(list))
        .route("/llm-calls/{call_id}/images/{image_id}", get(image))
        .route("/llm-calls/{call_id}/images.zip", get(archive))
        .with_state(service)
}

impl ControlService {
    async fn gallery_conversation(&self, call_id: &str) -> Result<String> {
        self.store
            .llm_call(call_id)
            .await?
            .map(|call| call.conversation_id)
            .ok_or_else(|| Error::RunNotFound(format!("call {call_id}")))
    }
}

async fn list(
    State(service): State<ControlService>,
    Path(call_id): Path<String>,
) -> Result<Response> {
    let conversation = service.gallery_conversation(&call_id).await?;
    let ids = service.store.generated_image_ids(&conversation).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(ids)).into_response())
}

async fn image(
    State(service): State<ControlService>,
    Path((call_id, image_id)): Path<(String, i64)>,
) -> Result<Response> {
    let conversation = service.gallery_conversation(&call_id).await?;
    let (mime, bytes) = service
        .store
        .generated_image(&conversation, image_id)
        .await?;
    Ok((
        [
            (header::CONTENT_TYPE, mime.as_str()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}

async fn archive(
    State(service): State<ControlService>,
    Path(call_id): Path<String>,
) -> Result<Response> {
    let conversation = service.gallery_conversation(&call_id).await?;
    let ids = service.store.generated_image_ids(&conversation).await?;
    if ids.is_empty() {
        return Err(Error::RunNotFound("generated images".into()));
    }
    // Keep at most one original in memory. Finish the archive before returning success,
    // so cleanup during assembly cannot silently produce a partial download.
    let mut zip = ZipWriter::new(tempfile::tempfile()?);
    for (index, id) in ids.into_iter().enumerate() {
        let (mime, bytes) = service.store.generated_image(&conversation, id).await?;
        let extension = match mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            _ => return Err(Error::Store("unknown generated image type".into())),
        };
        zip = tokio::task::spawn_blocking(move || -> std::io::Result<_> {
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file(format!("image-{:04}.{extension}", index + 1), options)?;
            zip.write_all(&bytes)?;
            Ok(zip)
        })
        .await
        .map_err(std::io::Error::other)??;
    }
    let file = tokio::task::spawn_blocking(move || -> std::io::Result<_> {
        let mut file = zip.finish()?;
        file.rewind()?;
        Ok(file)
    })
    .await
    .map_err(std::io::Error::other)??;
    let stream = ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"generated-images.zip\"",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}
