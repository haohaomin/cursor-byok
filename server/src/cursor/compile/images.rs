//! Resolves and persists images and blobs referenced by Cursor inputs.
use crate::{
    cursor::{protocol::proto::agent::v1 as pb, services::blob_sync::BlobSynchronizer},
    model::ContentPart,
    store::BlobId,
    Error, Result,
};

// Task.file_attachments sends a path alone. A declared image (including a
// missing or malformed payload) must still pass the normal image checks.
fn path_only(image: &pb::SelectedImage) -> bool {
    image.data_or_blob_id.is_none()
        && image.mime_type.is_empty()
        && image.uuid.is_empty()
        && image.dimension.is_none()
        && !image.path.trim().is_empty()
}

pub(super) fn embedded(user: &pb::UserMessage) -> impl Iterator<Item = &pb::SelectedImage> {
    user.selected_context
        .iter()
        .flat_map(|selected| &selected.selected_images)
        .filter(|image| !path_only(image))
}

pub(super) fn attachment_paths(selected: &pb::SelectedContext) -> impl Iterator<Item = &str> {
    selected
        .selected_images
        .iter()
        .filter(|image| path_only(image))
        .map(|image| image.path.as_str())
        .chain(
            selected
                .selected_videos
                .iter()
                .filter(|video| video.data_or_blob_id.is_none() && !video.path.trim().is_empty())
                .map(|video| video.path.as_str()),
        )
}

pub async fn parts(
    message: &pb::UserMessage,
    text: String,
    blobs: &BlobSynchronizer,
) -> Result<Vec<ContentPart>> {
    let mut parts = vec![ContentPart::Text { text }];
    for image in embedded(message) {
        parts.push(ContentPart::Image {
            mime_type: image_mime_type(image)?,
            data: image_data(image, blobs).await?,
        });
    }
    Ok(parts)
}

fn image_mime_type(image: &pb::SelectedImage) -> Result<String> {
    let mime_type = image.mime_type.trim();
    if !mime_type.starts_with("image/") || mime_type.len() == "image/".len() {
        return Err(Error::Protocol(format!(
            "selected image has invalid MIME type: {}",
            image.mime_type
        )));
    }
    Ok(mime_type.into())
}

async fn image_data(image: &pb::SelectedImage, blobs: &BlobSynchronizer) -> Result<Vec<u8>> {
    use pb::selected_image::DataOrBlobId;

    let data = match image.data_or_blob_id.as_ref() {
        Some(DataOrBlobId::Data(data)) => data.clone(),
        Some(DataOrBlobId::BlobId(raw_id)) => {
            let id = BlobId::from_bytes(raw_id)?;
            blobs.get(&id).await?.ok_or_else(|| {
                Error::Protocol(format!(
                    "selected image Blob is missing: {}",
                    id.to_base64()
                ))
            })?
        }
        Some(DataOrBlobId::BlobIdWithData(value)) => {
            let id = BlobId::from_bytes(&value.blob_id)?;
            if value.data.is_empty() {
                blobs.get(&id).await?.ok_or_else(|| {
                    Error::Protocol(format!(
                        "selected image Blob is missing: {}",
                        id.to_base64()
                    ))
                })?
            } else {
                blobs.cache_received(&id, &value.data).await?;
                value.data.clone()
            }
        }
        None => {
            return Err(Error::Protocol(
                "selected image is missing data_or_blob_id".into(),
            ))
        }
    };
    if data.is_empty() {
        return Err(Error::Protocol("selected image data is empty".into()));
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_metadata_and_payloads_must_not_be_downgraded_to_path_references() {
        let mut image = pb::SelectedImage::default();
        assert!(!path_only(&image));
        image.path = "test.png".into();
        assert!(path_only(&image));
        image.mime_type = "image/png".into();
        assert!(!path_only(&image));
        image.mime_type.clear();
        image.data_or_blob_id = Some(pb::selected_image::DataOrBlobId::Data(vec![]));
        assert!(!path_only(&image));
        image.data_or_blob_id = Some(pb::selected_image::DataOrBlobId::BlobId(vec![]));
        assert!(!path_only(&image));
    }
}
