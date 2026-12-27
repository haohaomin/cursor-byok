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

pub(super) async fn parts<'a>(
    images: impl Iterator<Item = &'a pb::SelectedImage>,
    text: String,
    blobs: &BlobSynchronizer,
) -> Result<Vec<ContentPart>> {
    let mut parts = vec![ContentPart::Text { text }];
    for (mime_type, source) in sources(images, blobs).await? {
        let data = match source {
            Source::Inline(bytes) | Source::Supplied(_, bytes) => bytes.to_vec(),
            Source::Blob(id) => referenced_image(&id, blobs).await?,
        };
        parts.push(ContentPart::Image {
            mime_type: mime_type.into(),
            data,
        });
    }
    Ok(parts)
}

fn image_mime_type(image: &pb::SelectedImage) -> Result<&str> {
    let mime_type = image.mime_type.trim();
    if !mime_type.starts_with("image/") || mime_type.len() == "image/".len() {
        return Err(Error::Protocol(format!(
            "selected image has invalid MIME type: {}",
            image.mime_type
        )));
    }
    Ok(mime_type)
}

enum Source<'a> {
    Inline(&'a [u8]),
    Blob(BlobId),
    Supplied(BlobId, &'a [u8]),
}

fn source(image: &pb::SelectedImage) -> Result<Source<'_>> {
    use pb::selected_image::DataOrBlobId;

    match image.data_or_blob_id.as_ref() {
        Some(DataOrBlobId::Data(data)) if data.is_empty() => {
            Err(Error::Protocol("selected image data is empty".into()))
        }
        Some(DataOrBlobId::Data(data)) => Ok(Source::Inline(data)),
        Some(DataOrBlobId::BlobId(raw_id)) => Ok(Source::Blob(BlobId::from_bytes(raw_id)?)),
        Some(DataOrBlobId::BlobIdWithData(value)) => {
            let id = BlobId::from_bytes(&value.blob_id)?;
            if value.data.is_empty() {
                Ok(Source::Blob(id))
            } else {
                Ok(Source::Supplied(id, &value.data))
            }
        }
        None => Err(Error::Protocol(
            "selected image is missing data_or_blob_id".into(),
        )),
    }
}

pub(super) async fn cache_copies(
    owner: &pb::SelectedContext,
    copies: &[pb::SelectedContext],
    blobs: &BlobSynchronizer,
) -> Result<()> {
    use pb::selected_image::DataOrBlobId as Image;
    let references =
        owner
            .selected_images
            .iter()
            .filter_map(|image| match &image.data_or_blob_id {
                Some(Image::BlobId(id)) => Some(id.as_slice()),
                Some(Image::BlobIdWithData(pair)) if pair.data.is_empty() => {
                    Some(pair.blob_id.as_slice())
                }
                _ => None,
            });
    let inline = copies
        .iter()
        .flat_map(|copy| &copy.selected_images)
        .filter_map(|image| match source(image).ok()? {
            Source::Inline(bytes) => Some(bytes),
            Source::Supplied(id, bytes)
                if BlobSynchronizer::verify_received(&id, bytes).is_ok() =>
            {
                Some(bytes)
            }
            _ => None,
        });
    blobs.cache_matching(references, inline).await
}

// Cursor can supply the bytes once in any bubble of this action. Process
// these pairs before requesting an image from the client, in either order.
async fn sources<'a>(
    images: impl Iterator<Item = &'a pb::SelectedImage>,
    blobs: &BlobSynchronizer,
) -> Result<Vec<(&'a str, Source<'a>)>> {
    let mut sources = Vec::new();
    for image in images {
        let mime = image_mime_type(image)?;
        let source = source(image)?;
        if let Source::Supplied(id, data) = &source {
            if blobs.received(id) {
                BlobSynchronizer::verify_received(id, data)?;
            } else {
                blobs.cache_received(id, data).await?;
            }
        }
        sources.push((mime, source));
    }
    let references = sources.iter().filter_map(|(_, source)| match source {
        Source::Blob(id) => Some(id.as_bytes().as_slice()),
        _ => None,
    });
    let inline = sources.iter().filter_map(|(_, source)| match source {
        Source::Inline(bytes) => Some(*bytes),
        _ => None,
    });
    blobs.cache_matching(references, inline).await?;
    Ok(sources)
}

pub(super) async fn validate(
    action: &pb::UserMessageAction,
    blobs: &BlobSynchronizer,
) -> Result<()> {
    let images = action
        .prepend_user_messages
        .iter()
        .chain(&action.user_message)
        .flat_map(embedded);
    for (_, source) in sources(images, blobs).await? {
        if let Source::Blob(id) = source {
            referenced_image(&id, blobs).await?;
        }
    }
    Ok(())
}

pub(super) fn identity(image: &pb::SelectedImage) -> Result<(&str, String)> {
    let id = match source(image)? {
        Source::Inline(data) => BlobId::digest(data),
        Source::Blob(id) | Source::Supplied(id, _) => id,
    };
    Ok((image.mime_type.trim(), id.to_base64()))
}

async fn referenced_image(id: &BlobId, blobs: &BlobSynchronizer) -> Result<Vec<u8>> {
    let data = blobs.get(id).await?.ok_or_else(|| {
        Error::Protocol(format!(
            "selected image Blob is missing: {}",
            id.to_base64()
        ))
    })?;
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
