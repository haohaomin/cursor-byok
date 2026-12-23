//! Official image RPCs use only the identity of the originating Cursor transport.
use crate::{
    api::cursor::proxy::{self, CursorProxy},
    cursor::protocol::{connect, proto::aiserver::v1 as ai},
    local_app,
    store::ImageGenerationSettings,
    Error, Result,
};
use axum::{
    body::{to_bytes, Body},
    extract::Extension,
    http::{header, HeaderMap, HeaderValue, Request},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use prost::Message;
use std::{sync::Arc, time::Duration};
use tokio::sync::OnceCell;

pub(crate) const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_RPC_BYTES: usize = 24 * 1024 * 1024;

#[cfg(test)]
mod tests;

#[derive(Clone)]
pub struct OfficialImages(Arc<Session>);

struct Session {
    proxy: CursorProxy,
    settings: ImageGenerationSettings,
    headers: HeaderMap,
    model: OnceCell<ai::GetDefaultModelResponse>,
}

pub(crate) struct GeneratedImage {
    pub data: Vec<u8>,
    pub mime_type: String,
}

impl OfficialImages {
    pub(crate) fn from_request(
        proxy: CursorProxy,
        headers: &HeaderMap,
        settings: ImageGenerationSettings,
    ) -> Option<Self> {
        if local_app::request_uses_local_cursor_token(headers) {
            return None;
        }
        let authorization = headers.get(header::AUTHORIZATION)?;
        let value = authorization.to_str().ok()?;
        if value
            .strip_prefix("Bearer ")
            .is_none_or(|token| token.trim().is_empty())
        {
            return None;
        }
        // Bidi body metadata, provider keys, cookies, proxy credentials and arbitrary
        // caller headers are not image RPC credentials. Preserve Cursor's own client
        // metadata plus the official Bearer identity; never serialize this object.
        let mut forwarded = HeaderMap::new();
        for (name, value) in headers {
            if name == header::AUTHORIZATION
                || name.as_str().starts_with("x-cursor-")
                || matches!(
                    name.as_str(),
                    "x-client-key" | "x-session-id" | "x-ghost-mode"
                )
            {
                forwarded.insert(name.clone(), value.clone());
            }
        }
        Some(Self(Arc::new(Session {
            proxy,
            settings,
            headers: forwarded,
            model: OnceCell::new(),
        })))
    }

    pub(crate) fn enabled(&self) -> bool {
        self.0.settings.enabled
    }

    pub(crate) fn keep_originals(&self) -> bool {
        self.0.settings.keep_originals
    }

    pub(crate) fn output_directory(&self) -> &str {
        &self.0.settings.output_directory
    }

    pub(crate) fn same_identity(&self, other: &Self) -> bool {
        self.0.headers.get(header::AUTHORIZATION) == other.0.headers.get(header::AUTHORIZATION)
    }

    async fn rpc<Q: Message, R: Message + Default>(
        &self,
        path: &'static str,
        input: Q,
        timeout: Duration,
    ) -> Result<R> {
        let mut request = Request::post(path)
            .body(Body::from(input.encode_to_vec()))
            .map_err(|_| Error::Protocol("Cannot construct Cursor image request".into()))?;
        *request.headers_mut() = self.0.headers.clone();
        request.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/proto"),
        );
        request.headers_mut().insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("identity"),
        );
        request
            .headers_mut()
            .insert("connect-protocol-version", HeaderValue::from_static("1"));
        let request = async {
            let response = proxy::forward(Extension(self.0.proxy.clone()), request)
                .await
                .map_err(|_| Error::Provider("Cursor image service connection failed".into()))?;
            if !response.status().is_success() {
                return Err(Error::Provider(format!("Cursor image service returned HTTP {}. Check the current Cursor login and account access.", response.status().as_u16())));
            }
            let bytes = to_bytes(response.into_body(), MAX_RPC_BYTES)
                .await
                .map_err(|_| {
                    Error::Provider(
                        "Cursor image response was interrupted or exceeded the size limit".into(),
                    )
                })?;
            connect::decode_unary(&bytes).map_err(|_| {
                Error::Provider("Cursor image service returned an invalid response".into())
            })
        };
        tokio::time::timeout(timeout, request).await.map_err(|_| {
            Error::Provider("Cursor image service timed out; the request was cancelled".into())
        })?
    }

    pub(crate) async fn generate(
        &self,
        description: String,
        references: Vec<ai::GenerateImageReferenceImage>,
        aspect_ratio: Option<String>,
    ) -> Result<GeneratedImage> {
        if !self.0.settings.enabled {
            return Err(Error::Protocol(
                "Official image generation is disabled".into(),
            ));
        }
        let model = self
            .0
            .model
            .get_or_try_init(|| async {
                let model: ai::GetDefaultModelResponse = self
                    .rpc(
                        "/aiserver.v1.AiService/GetDefaultModel",
                        ai::GetDefaultModelRequest {},
                        Duration::from_secs(30),
                    )
                    .await?;
                if model.model.trim().is_empty() {
                    return Err(Error::Provider(
                        "Cursor did not supply an official default model for image generation"
                            .into(),
                    ));
                }
                Ok(model)
            })
            .await?;
        let response: ai::RunGenerateImageResponse = self
            .rpc(
                "/aiserver.v1.AiService/RunGenerateImage",
                ai::RunGenerateImageRequest {
                    description,
                    reference_images: references,
                    model_id: model.model.clone(),
                    max_mode: model.max_mode,
                    aspect_ratio,
                },
                Duration::from_secs(180),
            )
            .await?;
        match response.result {
            Some(ai::run_generate_image_response::Result::Success(success)) => {
                let encoded = success
                    .image_data
                    .strip_prefix("data:")
                    .and_then(|s| s.split_once(";base64,").map(|(_, data)| data))
                    .unwrap_or(&success.image_data);
                let data = STANDARD
                    .decode(encoded)
                    .map_err(|_| Error::Provider("Cursor returned invalid image data".into()))?;
                if data.is_empty() || data.len() > MAX_IMAGE_BYTES {
                    return Err(Error::Provider(
                        "Cursor returned an empty or oversized image".into(),
                    ));
                }
                Ok(GeneratedImage {
                    data,
                    mime_type: success.mime_type,
                })
            }
            Some(ai::run_generate_image_response::Result::Error(error)) => {
                let message = if error.model_restricted {
                    "The official Cursor model is not permitted to generate images for this account"
                } else if error.content_safety_blocked {
                    "Cursor declined image generation because of its content policy"
                } else {
                    "Cursor could not generate the image"
                };
                // Do not copy an upstream body into model history: it can contain
                // prompts, account identifiers or credentials from a failed relay.
                Err(Error::Provider(match error.provider_status_code {
                    Some(code) => format!("{message} (provider HTTP {code})"),
                    None => message.into(),
                }))
            }
            None => Err(Error::Provider(
                "Cursor image service returned no result".into(),
            )),
        }
    }
}
