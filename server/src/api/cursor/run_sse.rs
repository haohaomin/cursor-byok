//! Subscribes Cursor RunSSE clients to replayable Transport output.
use axum::{
    body::Body,
    extract::Extension,
    http::{header, HeaderValue, Request, Response, StatusCode},
};
use bytes::Bytes;
use std::convert::Infallible;
use tokio::sync::mpsc;
use tokio_stream::StreamExt;

use super::proxy::{self, CursorProxy};
use crate::{
    cursor::{
        protocol::connect::{self, END_STREAM_FLAG},
        services::observability::CursorTraceRecorder,
        transport::{TransportHandle, TransportRegistry},
    },
    Result,
};

pub fn stream(handle: TransportHandle) -> Result<Response<Body>> {
    let guard = LocalRunGuard::new(handle)?;
    let handle = &guard.handle;
    let receiver = handle.subscribe();
    let trace = handle.trace().cloned();
    if let Some(trace) = &trace {
        trace.response_started(StatusCode::OK.as_u16());
    }
    let body_stream = local_body_stream(receiver, guard, trace);
    let mut response = Response::new(Body::from_stream(body_stream));
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
        .headers_mut()
        .insert("connect-protocol-version", HeaderValue::from_static("1"));
    Ok(response)
}

fn local_body_stream(
    mut receiver: mpsc::UnboundedReceiver<Bytes>,
    mut guard: LocalRunGuard,
    trace: Option<CursorTraceRecorder>,
) -> impl tokio_stream::Stream<Item = std::result::Result<Bytes, Infallible>> {
    async_stream::stream! {
        let mut position = 0;
        while let Some(chunk) = receiver.recv().await {
            let terminal = is_end_stream_frame(&chunk);
            guard.handle.trace_delivery(position, &chunk);
            position += 1;
            if terminal {
                guard.complete();
                if let Some(trace) = &trace {
                    trace.finish(end_stream_error(&chunk).as_deref());
                }
            }
            yield Ok::<Bytes, Infallible>(chunk);
            if terminal {
                return;
            }
        }
        guard.complete();
        if let Some(trace) = &trace {
            trace.finish(None);
        }
    }
}

pub(super) fn is_end_stream_frame(frame: &Bytes) -> bool {
    frame
        .first()
        .is_some_and(|flags| flags & END_STREAM_FLAG != 0)
}

fn end_stream_error(frame: &Bytes) -> Option<String> {
    connect::decode_frames(frame)
        .ok()?
        .into_iter()
        .find_map(|(flags, payload)| {
            if flags & END_STREAM_FLAG == 0 {
                return None;
            }
            let value = serde_json::from_slice::<serde_json::Value>(&payload).ok()?;
            let error = value.get("error")?;
            let code = error.get("code").and_then(serde_json::Value::as_str);
            let message = error
                .get("message")
                .and_then(serde_json::Value::as_str)
                .filter(|message| !message.is_empty());
            Some(match (code, message) {
                (Some(code), Some(message)) => format!("{code}: {message}"),
                (Some(code), None) => code.to_string(),
                (None, Some(message)) => message.to_string(),
                (None, None) => error.to_string(),
            })
        })
}

struct LocalRunGuard {
    handle: TransportHandle,
    completed: bool,
}

impl LocalRunGuard {
    fn new(handle: TransportHandle) -> Result<Self> {
        handle.attach_stream()?;
        Ok(Self {
            handle,
            completed: false,
        })
    }

    fn complete(&mut self) {
        self.completed = true;
    }
}

impl Drop for LocalRunGuard {
    fn drop(&mut self) {
        self.handle.detach_stream(self.completed);
    }
}

pub(super) enum Upstream {
    Split(TransportRegistry, u64),
    Duplex,
    Prewarm(tokio::sync::oneshot::Receiver<()>),
}

pub(super) async fn upstream(
    route: Upstream,
    proxy: CursorProxy,
    request: Request<Body>,
    recorder: CursorTraceRecorder,
) -> Result<Response<Body>> {
    // Own the trace before dispatch. Cancellation can precede the first poll
    // of the response body, including while waiting for upstream headers.
    if let Upstream::Split(registry, generation) = &route {
        registry.subscribe_upstream(recorder.request_id(), *generation)?;
    }
    let mut trace = UpstreamTrace {
        recorder,
        route,
        status: None,
        error: Some("response stream dropped before completion".into()),
    };
    let response = match proxy::forward(Extension(proxy), request).await {
        Ok(response) => response,
        Err(error) => {
            trace.error = Some(error.to_string());
            return Err(error);
        }
    };
    let (parts, body) = response.into_parts();
    let status = parts.status;
    trace.status = Some(status.as_u16());
    trace.ready();
    let stream = async_stream::stream! {
        let mut body = body.into_data_stream();
        while let Some(chunk) = body.next().await {
            match chunk {
                Ok(chunk) => {
                    if trace.ready() {
                        trace.recorder.response_chunk("cursor_official", chunk.clone());
                    }
                    yield Ok::<Bytes, axum::Error>(chunk);
                }
                Err(error) => {
                    trace.error = Some(error.to_string());
                    drop(trace);
                    yield Err(error);
                    return;
                }
            }
        }
        trace.error = (!status.is_success()).then(|| status.to_string());
        drop(trace);
    };
    Ok(Response::from_parts(parts, Body::from_stream(stream)))
}

struct UpstreamTrace {
    recorder: CursorTraceRecorder,
    route: Upstream,
    status: Option<u16>,
    error: Option<String>,
}

impl UpstreamTrace {
    // HTTP/2 may deliver headers or heartbeats before the first real turn.
    // Wait for the upload to enqueue the Run before recording its response.
    fn ready(&mut self) -> bool {
        if let Upstream::Prewarm(receiver) = &mut self.route {
            if receiver.try_recv().is_err() {
                return false;
            }
            self.route = Upstream::Duplex;
        }
        if let Some(status) = self.status.take() {
            self.recorder.response_started(status);
        }
        true
    }
}

impl Drop for UpstreamTrace {
    fn drop(&mut self) {
        // Once closed, a racing upload must finish its own trace.
        if let Upstream::Prewarm(receiver) = &mut self.route {
            receiver.close();
        }
        if !self.ready() {
            return;
        }
        if let Upstream::Split(registry, generation) = &self.route {
            registry.unsubscribe_upstream(
                self.recorder.request_id(),
                *generation,
                self.error.as_deref(),
            );
        } else {
            self.recorder.finish(self.error.as_deref());
        }
    }
}

/// A cancelled upload releases only its own pending route.
pub(super) struct UpstreamUpload {
    registry: TransportRegistry,
    request_id: String,
    generation: u64,
    accepted: bool,
}

impl UpstreamUpload {
    pub(super) fn new(registry: &TransportRegistry, request_id: &str) -> Result<Self> {
        let generation = registry.mark_upstream(request_id)?;
        Ok(Self {
            registry: registry.clone(),
            request_id: request_id.into(),
            generation,
            accepted: false,
        })
    }

    pub(super) fn handoff_to_stream(mut self, deadline: std::time::Duration) {
        self.registry
            .accept_upstream(&self.request_id, self.generation, deadline);
        self.accepted = true;
    }
}

impl Drop for UpstreamUpload {
    fn drop(&mut self) {
        if !self.accepted {
            self.registry
                .reject_upstream(&self.request_id, self.generation);
        }
    }
}
