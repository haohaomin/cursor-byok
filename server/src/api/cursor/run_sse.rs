//! Subscribes Cursor RunSSE clients to replayable Transport output.
use axum::{
    body::Body,
    http::{header, HeaderValue, Response, StatusCode},
};
use bytes::Bytes;
use std::convert::Infallible;
use tokio::sync::mpsc;
use tokio_stream::StreamExt;

use crate::{
    cursor::{
        protocol::connect::end_stream_error,
        services::observability::CursorTraceRecorder,
        transport::{TransportHandle, TransportRegistry},
    },
    Result,
};

pub(super) use crate::cursor::protocol::connect::is_end_stream_frame;

pub fn stream(handle: TransportHandle) -> Result<Response<Body>> {
    let guard = LocalRunGuard::new(handle)?;
    let handle = &guard.handle;
    let receiver = handle.subscribe();
    let status = StatusCode::OK.as_u16();
    let trace = if handle.trace_response_started(status) {
        // Split RunSSE replays output into each subscription. The transport
        // records it once, and no subscription can finish another one's trace.
        None
    } else {
        let trace = handle.trace().cloned();
        if let Some(trace) = &trace {
            trace.response_started(status);
        }
        trace
    };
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

pub(super) fn upstream(
    guard: UpstreamRunGuard,
    response: Response<Body>,
    trace: Option<CursorTraceRecorder>,
) -> Response<Body> {
    let (parts, body) = response.into_parts();
    if let Some(trace) = &trace {
        trace.response_started(parts.status.as_u16());
    }
    let stream = async_stream::stream! {
        let _guard = guard;
        let mut trace = TraceStreamSink::new(trace, "cursor_official");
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
        trace.finish(None);
    };
    Response::from_parts(parts, Body::from_stream(stream))
}

enum TraceStreamEvent {
    Chunk(Bytes),
    Finish(Option<String>),
}

struct TraceStreamSink {
    sender: Option<mpsc::UnboundedSender<TraceStreamEvent>>,
}

impl TraceStreamSink {
    fn new(trace: Option<CursorTraceRecorder>, source: &'static str) -> Self {
        let Some(trace) = trace else {
            return Self { sender: None };
        };
        let (sender, mut receiver) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(event) = receiver.recv().await {
                match event {
                    TraceStreamEvent::Chunk(chunk) => {
                        trace.response_chunk(source, chunk);
                    }
                    TraceStreamEvent::Finish(error) => {
                        trace.finish(error.as_deref());
                        return;
                    }
                }
            }
            trace.finish(None);
        });
        Self {
            sender: Some(sender),
        }
    }

    fn chunk(&self, chunk: &Bytes) {
        if let Some(sender) = &self.sender {
            let _ = sender.send(TraceStreamEvent::Chunk(chunk.clone()));
        }
    }

    fn finish(&mut self, error: Option<String>) {
        if let Some(sender) = self.sender.take() {
            let _ = sender.send(TraceStreamEvent::Finish(error));
        }
    }
}

impl Drop for TraceStreamSink {
    fn drop(&mut self) {
        if self.sender.is_some() {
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
