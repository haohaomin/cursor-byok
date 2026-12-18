//! Decodes bounded unary and gzip-compressed Connect request envelopes.
use crate::{cursor::protocol::connect, Error, Result};
use axum::http::HeaderValue;
use std::borrow::Cow;

pub(super) use connect::MAX_MESSAGE_BYTES as BODY_LIMIT;

pub(super) fn request_body<'a>(
    body: &'a [u8],
    framed: bool,
    compression: Option<&HeaderValue>,
) -> Result<Cow<'a, [u8]>> {
    if !framed {
        return Ok(Cow::Borrowed(body));
    }
    let frames = connect::decode_frames(body)?;
    let [(flags, payload)] = frames.as_slice() else {
        return Err(Error::Protocol(
            "expected one Connect request message".into(),
        ));
    };
    connect::request_payload(*flags, payload, compression.is_some_and(|v| v == "gzip"))
        .map(|bytes| Cow::Owned(bytes.into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn frame(flags: u8, payload: &[u8]) -> Vec<u8> {
        let mut bytes = vec![flags];
        bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    #[test]
    fn requests_decode_raw_uncompressed_and_gzip_with_strict_envelopes() {
        let bytes = b"protobuf payload";
        assert_eq!(request_body(bytes, false, None).unwrap().as_ref(), bytes);
        assert_eq!(
            request_body(&frame(0, bytes), true, None).unwrap().as_ref(),
            bytes
        );
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(bytes).unwrap();
        let compressed = frame(1, &gzip.finish().unwrap());
        let encoding = HeaderValue::from_static("gzip");
        assert_eq!(
            request_body(&compressed, true, Some(&encoding))
                .unwrap()
                .as_ref(),
            bytes
        );
        assert!(request_body(&compressed, true, None).is_err());
        assert!(request_body(&frame(1, bytes), true, Some(&encoding)).is_err());
        assert!(request_body(&frame(2, b"{}"), true, None).is_err());
        assert!(request_body(&frame(4, bytes), true, None).is_err());
        assert!(request_body(&compressed[..compressed.len() - 1], true, Some(&encoding)).is_err());
        let mut double = frame(0, bytes);
        double.extend(frame(0, bytes));
        assert!(request_body(&double, true, None).is_err());
    }

    #[test]
    fn decompressed_request_size_is_bounded() {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let block = vec![b'a'; 1024 * 1024];
        for _ in 0..65 {
            gzip.write_all(&block).unwrap();
        }
        let encoding = HeaderValue::from_static("gzip");
        assert!(request_body(&frame(1, &gzip.finish().unwrap()), true, Some(&encoding)).is_err());
    }
}
