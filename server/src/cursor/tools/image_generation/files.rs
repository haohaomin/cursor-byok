//! Validate image bytes and construct paths in the client's filesystem, never the server's.
use crate::cursor::services::image_generation::MAX_IMAGE_BYTES;
use crate::{Error, Result};
use image::{ImageFormat, ImageReader, Limits};
use std::io::Cursor;
use typed_path::Utf8TypedPath;

pub(super) fn filename(value: Option<&str>) -> Result<String> {
    let name = value.unwrap_or("generated-image");
    if name.is_empty()
        || name.len() > 160
        || name.starts_with('.')
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "/\\:<>\"|?*".contains(c))
    {
        return Err(Error::Protocol(
            "GenerateImage filename must be a filename without directories or reserved characters"
                .into(),
        ));
    }
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    if stem.is_empty() {
        return Err(Error::Protocol("GenerateImage filename is empty".into()));
    }
    Ok(stem.to_owned())
}

pub(super) fn destination(
    root: &str,
    directory: &str,
    stem: &str,
    extension: &str,
) -> Result<String> {
    let filename = format!("{stem}-{}.{}", uuid::Uuid::new_v4(), extension);
    let remote;
    let root = if root.contains("://") {
        let mut uri = url::Url::parse(root)
            .map_err(|_| Error::Protocol("Invalid client workspace URI".into()))?;
        if uri.query().is_some() || uri.fragment().is_some() {
            return Err(Error::Protocol("Unsupported client workspace URI".into()));
        }
        match uri.scheme() {
            "file" => {
                uri.path_segments_mut()
                    .map_err(|_| Error::Protocol("Client workspace URI has no directory".into()))?
                    .pop_if_empty()
                    .extend(directory.split('/'))
                    .push(&filename);
                return Ok(uri.into());
            }
            "vscode-remote" if uri.has_host() => {
                remote = remote_path(uri.path())?;
                &remote
            }
            _ => return Err(Error::Protocol("Unsupported client workspace URI".into())),
        }
    } else {
        root
    };
    let root = Utf8TypedPath::derive(root);
    if !root.is_absolute() {
        return Err(Error::Protocol(
            "GenerateImage requires an absolute client workspace directory".into(),
        ));
    }
    let mut path = root.to_path_buf();
    for part in directory.split('/') {
        path.push(part);
    }
    path.push(filename);
    Ok(path.to_string())
}

// The remote executor accepts absolute paths. It treats a vscode-remote URI as a relative name.
fn remote_path(path: &str) -> Result<String> {
    let invalid = || Error::Protocol("Invalid remote workspace path".into());
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2f") || lower.contains("%5c") || path.starts_with("//") {
        return Err(invalid());
    }
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .map_err(|_| invalid())?;
    if decoded.contains('\\') || decoded.chars().any(char::is_control) {
        return Err(invalid());
    }
    if matches!(
        decoded.as_bytes(),
        [b'/', b'A'..=b'Z' | b'a'..=b'z', b':', b'/', ..]
    ) {
        Ok(decoded[1..].replace('/', "\\"))
    } else {
        Ok(decoded.into_owned())
    }
}

pub(super) fn decode(
    data: &[u8],
    expected_mime: Option<&str>,
) -> Result<(image::DynamicImage, &'static str, &'static str)> {
    if data.is_empty() || data.len() > MAX_IMAGE_BYTES {
        return Err(Error::Protocol(
            "Image is empty or exceeds the 16 MiB limit".into(),
        ));
    }
    let mut reader = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| Error::Protocol("Cannot identify image format".into()))?;
    let (mime, extension) = match reader.format() {
        Some(ImageFormat::Png) => ("image/png", "png"),
        Some(ImageFormat::Jpeg) => ("image/jpeg", "jpg"),
        Some(ImageFormat::Gif) => ("image/gif", "gif"),
        Some(ImageFormat::WebP) => ("image/webp", "webp"),
        _ => {
            return Err(Error::Protocol(
                "Only PNG, JPEG, GIF and WebP images are supported".into(),
            ))
        }
    };
    if expected_mime.is_some_and(|value| value != mime) {
        return Err(Error::Protocol(
            "Image format does not match the service's MIME type".into(),
        ));
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| {
        Error::Protocol("Image is corrupt or exceeds the decoded size limit".into())
    })?;
    Ok((image, mime, extension))
}

pub(super) fn preview(image: &image::DynamicImage) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    image
        .thumbnail(1024, 1024)
        .write_to(&mut output, ImageFormat::Png)
        .map_err(|_| Error::Protocol("Cannot create image preview".into()))?;
    let data = output.into_inner();
    if data.len() > 5 * 1024 * 1024 {
        return Err(Error::Protocol(
            "Image preview exceeded its size limit".into(),
        ));
    }
    Ok(data)
}
