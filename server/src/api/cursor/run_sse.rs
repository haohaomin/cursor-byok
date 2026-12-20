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
        let mut trace = TraceStreamSink::new(trace, "byok_server");
        while let Some(chunk) = receiver.recv().await {
            let terminal = is_end_stream_frame(&chunk);
            trace.chunk(&chunk);
            if terminal {
                guard.complete();
                trace.finish(end_stream_error(&chunk));
            }
            yield Ok::<Bytes, Infallible>(chunk);
            if terminal {
                return;
            }
        }
        guard.complete();
        trace.finish(None);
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

pub(super) async fn upstream(
    guard: Option<UpstreamRunGuard>,
    proxy: CursorProxy,
    request: Request<Body>,
    recorder: CursorTraceRecorder,
) -> Result<Response<Body>> {
    // Own the trace before dispatch. Cancellation can precede the first poll
    // of the response body, including while waiting for upstream headers.
    let mut trace = TraceStreamSink::new(Some(recorder.clone()), "cursor_official");
    let response = match proxy::forward(Extension(proxy), request).await {
        Ok(response) => response,
        Err(error) => {
            trace.finish(Some(error.to_string()));
            return Err(error);
        }
    };
    let (parts, body) = response.into_parts();
    let status = parts.status;
    recorder.response_started(status.as_u16());
    let stream = async_stream::stream! {
        let _guard = guard;
        let mut body = body.into_data_stream();
        while let Some(chunk) = body.next().await {
            match chunk {
                Ok(chunk) => {
                    trace.chunk(&chunk);
                    yield Ok::<Bytes, axum::Error>(chunk);
                }
                Err(error) => {
                    trace.finish(Some(error.to_string()));
                    yield Err(error);
                    return;
                }
            }
        }
        trace.finish((!status.is_success()).then(|| status.to_string()));
    };
    Ok(Response::from_parts(parts, Body::from_stream(stream)))
}

struct TraceStreamSink {
    recorder: Option<CursorTraceRecorder>,
    source: &'static str,
}

impl TraceStreamSink {
    fn new(recorder: Option<CursorTraceRecorder>, source: &'static str) -> Self {
        Self { recorder, source }
    }

    fn chunk(&self, chunk: &Bytes) {
        if let Some(recorder) = &self.recorder {
            recorder.response_chunk(self.source, chunk.clone());
        }
    }

    fn finish(&mut self, error: Option<String>) {
        if let Some(recorder) = self.recorder.take() {
            recorder.finish(error.as_deref());
        }
    }
}

impl Drop for TraceStreamSink {
    fn drop(&mut self) {
        if self.recorder.is_some() {
            self.finish(Some(
                "response stream dropped before completion".to_string(),
            ));
        }
    }
}

/// Own the route from dispatch through the response body, even if never polled.
pub(super) struct UpstreamRunGuard {
    registry: TransportRegistry,
    request_id: String,
    generation: u64,
    phase: Phase,
}

enum Phase {
    Upload,
    Accepted,
    Stream,
}

impl UpstreamRunGuard {
    pub(super) fn upload(registry: &TransportRegistry, request_id: &str) -> Result<Self> {
        let generation = registry.mark_upstream(request_id)?;
        Ok(Self {
            registry: registry.clone(),
            request_id: request_id.into(),
            generation,
            phase: Phase::Upload,
        })
    }

    pub(super) fn subscribe(
        registry: TransportRegistry,
        request_id: String,
        generation: u64,
    ) -> Result<Self> {
        registry.subscribe_upstream(&request_id, generation)?;
        Ok(Self {
            registry,
            request_id,
            generation,
            phase: Phase::Stream,
        })
    }

    pub(super) fn handoff_to_stream(mut self, deadline: std::time::Duration) {
        self.registry
            .accept_upstream(&self.request_id, self.generation, deadline);
        self.phase = Phase::Accepted;
    }
}

impl Drop for UpstreamRunGuard {
    fn drop(&mut self) {
        match self.phase {
            Phase::Upload => self
                .registry
                .reject_upstream(&self.request_id, self.generation),
            Phase::Stream => self
                .registry
                .unsubscribe_upstream(&self.request_id, self.generation),
            Phase::Accepted => {}
        }
    }
}
