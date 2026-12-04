//! Transport boundary: HTTP/SSE or a Run-owned WebSocket, one common event decoder.
use eventsource_stream::{Event, Eventsource};
use futures_util::{Stream, StreamExt};
use serde_json::Value;
use std::{pin::Pin, sync::Arc};
use tokio_util::sync::CancellationToken;

use super::websocket::Lease;
use crate::{config::ProviderConfig, model::ModelRunState, provider::CallRecorder, Error, Result};

pub(super) enum Events {
    Http(Pin<Box<dyn Stream<Item = Result<Event>> + Send>>),
    WebSocket(Box<Lease>, tokio::time::Instant),
}

impl Events {
    pub async fn open(
        client: &reqwest::Client,
        config: &ProviderConfig,
        generation: u64,
        run: Arc<ModelRunState>,
        body: Value,
        cancellation: &CancellationToken,
        recorder: Option<CallRecorder>,
    ) -> Result<Option<Self>> {
        let websocket = crate::network::is_websocket_url(&config.request_url);
        if websocket {
            let deadline = tokio::time::Instant::now() + config.request_timeout;
            return tokio::select! {
                biased;
                _ = cancellation.cancelled() => Ok(None),
                result = tokio::time::timeout_at(deadline, Lease::open(client,config,generation,&run,body,recorder,"native")) => {
                    let lease = result.map_err(|_|Error::Provider("Responses WebSocket request timed out".into()))??.into_lease()?;
                    Ok(Some(Self::WebSocket(lease,deadline)))
                }
            };
        }
        if let Some(recorder) = &recorder {
            recorder
                .request(
                    crate::provider::recorder::recorded_headers(
                        config,
                        &[("content-type", "application/json")],
                    ),
                    &body,
                )
                .await?;
        }
        let attempt = crate::provider::attempt::send_once(
            "OpenAI Responses",
            || {
                client
                    .post(&config.request_url)
                    .bearer_auth(&config.api_key)
                    .headers(config.custom_headers.clone())
                    .json(&body)
            },
            cancellation,
            recorder.as_ref(),
        )
        .await?;
        let crate::provider::attempt::Attempt::Response(response) = attempt else {
            return Ok(None);
        };
        let chunks = response
            .bytes_stream()
            .map(|chunk| chunk.map_err(Error::from))
            .then(move |chunk| {
                let recorder = recorder.clone();
                async move {
                    let chunk = chunk?;
                    if let Some(recorder) = recorder {
                        recorder.response_chunk(&chunk).await?;
                    }
                    Ok::<_, Error>(chunk)
                }
            });
        Ok(Some(Self::Http(Box::pin(chunks.eventsource().map(
            |event| {
                event.map_err(|error| crate::provider::map_sse_error("OpenAI Responses", error))
            },
        )))))
    }

    pub async fn next(&mut self) -> Option<Result<Event>> {
        match self {
            Self::Http(stream) => stream.next().await,
            Self::WebSocket(lease, deadline) => {
                match tokio::time::timeout_at(*deadline, lease.next()).await {
                    Ok(result) => result.transpose(),
                    Err(_) => Some(Err(Error::Provider(
                        "Responses WebSocket request timed out".into(),
                    ))),
                }
            }
        }
    }

    pub fn complete(&mut self, response: Option<&Value>) {
        if let Self::WebSocket(lease, _) = self {
            lease.complete(response);
        }
    }
}
