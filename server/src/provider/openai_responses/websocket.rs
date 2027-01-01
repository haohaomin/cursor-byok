//! One leased Responses socket per Run; only validated terminal responses return it.
use futures_util::{SinkExt, StreamExt};
use reqwest_websocket::{Message, RequestBuilderExt, WebSocket};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tokio::sync::{Mutex, OwnedMutexGuard};

use super::continuation::Continuation;
use crate::{config::ProviderConfig, model::ModelRunState, provider::CallRecorder, Error, Result};

#[derive(Clone, Default)]
struct Slot(Arc<Mutex<Option<Session>>>);

struct Session {
    identity: Vec<u8>,
    socket: WebSocket,
    continuation: Continuation,
    opened: tokio::time::Instant,
}

pub(crate) struct Lease {
    slot: OwnedMutexGuard<Option<Session>>,
    session: Option<Session>,
    body: Value,
    recorder: Option<CallRecorder>,
    request_headers: Value,
    ping: tokio::time::Interval,
    response_id: Option<String>,
    may_recover_missing: bool,
}

/// Keep the real upgrade response available to account-aware plugin adapters.
pub(crate) enum OpenResult {
    Connected(Box<Lease>),
    Rejected {
        status: u16,
        headers: reqwest::header::HeaderMap,
        body: String,
    },
}

impl OpenResult {
    pub fn into_lease(self) -> Result<Box<Lease>> {
        match self {
            Self::Connected(lease) => Ok(lease),
            Self::Rejected {
                status,
                headers,
                body,
            } => {
                let retry = crate::provider::failure::retry_after(&headers);
                Err(crate::provider::failure::ProviderFailure::http(
                    status,
                    format!("Responses WebSocket upgrade {status}: {body}"),
                    retry,
                )
                .into())
            }
        }
    }
}

fn error(error: reqwest_websocket::Error) -> Error {
    match error {
        reqwest_websocket::Error::Reqwest(error) => Error::Http(error),
        error => Error::Provider(format!(
            "Responses WebSocket: {error}: {}",
            std::error::Error::source(&error)
                .map(ToString::to_string)
                .unwrap_or_default()
        )),
    }
}

impl Lease {
    pub async fn open(
        client: &reqwest::Client,
        config: &ProviderConfig,
        generation: u64,
        run: &ModelRunState,
        body: Value,
        recorder: Option<CallRecorder>,
        scope: &str,
    ) -> Result<OpenResult> {
        if [
            "previous_response_id",
            "conversation",
            "stream_id",
            "generate",
            "type",
        ]
        .iter()
        .any(|key| body.get(key).is_some())
            || body
                .get("background")
                .is_some_and(|value| value != &Value::Bool(false))
        {
            return Err(Error::Config("Responses WebSocket manages response lineage and foreground generation; remove previous_response_id/conversation/stream_id/generate/type/background overrides".into()));
        }
        let slot = run
            .transports
            .lock()
            .get_or_insert_default::<Slot>()
            .clone();
        let mut slot = slot.0.lock_owned().await;
        // Length-delimited identity includes every credential and configured
        // header, without retaining or printing their plaintext in session keys.
        let mut identity = Sha256::new();
        for value in [scope, &config.request_url, &config.api_key] {
            identity.update(value.len().to_le_bytes());
            identity.update(value.as_bytes());
        }
        for (key, value) in &config.custom_headers {
            identity.update(key.as_str().len().to_le_bytes());
            identity.update(key.as_str());
            identity.update(value.as_bytes().len().to_le_bytes());
            identity.update(value.as_bytes());
        }
        identity.update(generation.to_le_bytes());
        let identity = identity.finalize().to_vec();
        let existing = slot.take().filter(|session| {
            session.identity == identity && session.opened.elapsed() < Duration::from_secs(55 * 60)
        });
        let frame = existing
            .as_ref()
            .map(|session| session.continuation.frame(&body))
            .unwrap_or_else(|| Continuation::default().frame(&body));
        let request_headers = crate::provider::recorder::recorded_headers(config, &[]);
        if let Some(recorder) = &recorder {
            recorder.request(request_headers.clone(), &frame).await?;
        }
        let mut session = match existing {
            Some(session) => session,
            None => {
                let request = client
                    .get(&config.request_url)
                    .version(reqwest::Version::HTTP_11)
                    .bearer_auth(&config.api_key)
                    .headers(config.custom_headers.clone())
                    .timeout(config.request_timeout)
                    .upgrade();
                let response = CallRecorder::send(recorder.as_ref(), request.send())
                    .await
                    .map_err(error)?;
                if let Some(recorder) = &recorder {
                    recorder
                        .response_headers(
                            response.status().as_u16(),
                            crate::provider::failure::retry_after(response.headers()),
                        )
                        .await?;
                }
                if response.status() != reqwest::StatusCode::SWITCHING_PROTOCOLS {
                    let status = response.status().as_u16();
                    let headers = response.headers().clone();
                    // A truncated error body must not erase the upgrade status or Retry-After.
                    let body = response.into_inner().text().await.unwrap_or_else(|error| {
                        format!("could not read upstream error body: {error}")
                    });
                    return Ok(OpenResult::Rejected {
                        status,
                        headers,
                        body,
                    });
                }
                Session {
                    identity,
                    socket: response.into_websocket().await.map_err(error)?,
                    continuation: Continuation::default(),
                    opened: tokio::time::Instant::now(),
                }
            }
        };
        let may_recover_missing = frame.get("previous_response_id").is_some();
        session
            .socket
            .send(Message::Text(frame.to_string()))
            .await
            .map_err(error)?;
        let mut ping = tokio::time::interval_at(
            tokio::time::Instant::now() + Duration::from_secs(15),
            Duration::from_secs(15),
        );
        ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        Ok(OpenResult::Connected(Box::new(Self {
            slot,
            session: Some(session),
            body,
            recorder,
            request_headers,
            ping,
            response_id: None,
            may_recover_missing,
        })))
    }

    pub async fn next(&mut self) -> Result<Option<eventsource_stream::Event>> {
        let Some(session) = self.session.as_mut() else {
            return Ok(None);
        };
        loop {
            let message = tokio::select! {
                message = session.socket.next() => message,
                _ = self.ping.tick() => {
                    session.socket.send(Message::Ping(Default::default())).await.map_err(error)?;
                    continue;
                }
            };
            let text = match message.transpose().map_err(error)? {
                Some(Message::Text(text)) => text,
                Some(Message::Ping(_) | Message::Pong(_)) => continue,
                Some(Message::Binary(_)) => {
                    return Err(Error::Provider(
                        "Responses WebSocket returned a binary event".into(),
                    ))
                }
                Some(Message::Close { .. }) | None => {
                    return Err(Error::Provider(
                        "Responses WebSocket closed before the response finished".into(),
                    ))
                }
            };
            if let Some(recorder) = &self.recorder {
                recorder.response_chunk(text.as_bytes()).await?;
            }
            let value: Value = serde_json::from_str(&text)?;
            let kind = value
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if value.get("stream_id").is_some() {
                return Err(Error::Provider(
                    "Responses WebSocket received an event for an unrequested stream".into(),
                ));
            }
            if kind == "error"
                && value.pointer("/error/code").and_then(Value::as_str)
                    == Some("previous_response_not_found")
                && self.response_id.is_none()
                && self.may_recover_missing
            {
                self.may_recover_missing = false;
                session.continuation = Continuation::default();
                let frame = session.continuation.frame(&self.body);
                if let Some(recorder) = &self.recorder {
                    recorder
                        .request(self.request_headers.clone(), &frame)
                        .await?;
                }
                // Recovery is only for an explicit rejected lineage, never an
                // ambiguous disconnect after a generation may have started.
                session
                    .socket
                    .send(Message::Text(frame.to_string()))
                    .await
                    .map_err(error)?;
                continue;
            }
            if kind == "response.created" {
                let id = value
                    .pointer("/response/id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| {
                        Error::Provider(
                            "Responses WebSocket created event has no response ID".into(),
                        )
                    })?;
                if self.response_id.is_some() || session.continuation.id.as_deref() == Some(id) {
                    return Err(Error::Provider(
                        "Responses WebSocket received a duplicate response".into(),
                    ));
                }
                self.response_id = Some(id.into());
            } else if kind != "error" && self.response_id.is_none() {
                return Err(Error::Provider(
                    "Responses WebSocket event arrived before response.created".into(),
                ));
            }
            let event_id = value
                .get("response_id")
                .or_else(|| value.pointer("/response/id"))
                .and_then(Value::as_str);
            if matches!(kind, "response.completed" | "response.incomplete") && event_id.is_none() {
                return Err(Error::Provider(
                    "Responses WebSocket terminal event has no response ID".into(),
                ));
            }
            if let Some(id) = event_id {
                if self.response_id.as_deref() != Some(id) {
                    return Err(Error::Provider(
                        "Responses WebSocket response ID changed within one call".into(),
                    ));
                }
            }
            return Ok(Some(eventsource_stream::Event {
                event: kind.into(),
                data: text,
                id: String::new(),
                retry: None,
            }));
        }
    }

    pub fn complete(&mut self, response: Option<&Value>) {
        if let Some(mut session) = self.session.take() {
            session.continuation = response
                .map(|response| Continuation::completed(&self.body, response))
                .unwrap_or_default();
            *self.slot = Some(session);
        }
    }
}
