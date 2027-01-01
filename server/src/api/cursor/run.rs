//! Route one bidirectional Connect Run before dispatching either half.
use axum::{
    body::{Body, BodyDataStream, Bytes},
    extract::{Extension, State},
    http::{header, HeaderValue, Request, Response},
};
use bytes::BytesMut;
use futures_util::{stream, StreamExt};

use super::{
    bidi, handlers,
    proxy::{self, CursorProxy},
    run_sse,
};
use crate::{
    cursor::{
        protocol::{
            connect::{self, ConnectCode, ConnectStreamError, MAX_MESSAGE_BYTES},
            proto::agent::v1::agent_client_message::Message,
        },
        services::observability::CursorTraceRecorder,
        transport::{TransportHandle, TransportRegistry, APPEND_WAIT},
    },
    Error, Result,
};

const PROTO: &str = "application/connect+proto";

pub(super) async fn handle(
    State(registry): State<TransportRegistry>,
    Extension(proxy): Extension<CursorProxy>,
    request: Request<Body>,
) -> Result<Response<Body>> {
    if !request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .eq_ignore_ascii_case(PROTO)
        })
    {
        return proxy::forward(Extension(proxy), request).await;
    }
    match route(registry, proxy, request).await {
        Ok(response) => Ok(response),
        Err(error) => {
            let mut response = Response::new(Body::from(error_frame(error)));
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static(PROTO));
            Ok(response)
        }
    }
}

async fn route(
    registry: TransportRegistry,
    proxy: CursorProxy,
    request: Request<Body>,
) -> Result<Response<Body>> {
    let (parts, body) = request.into_parts();
    let id = handlers::header_text(&parts.headers, "x-request-id")?
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut input = Upload {
        body: body.into_data_stream(),
        buffer: BytesMut::new(),
        gzip: parts
            .headers
            .get("connect-content-encoding")
            .is_some_and(|value| value == "gzip"),
    };
    // No transport exists yet to disconnect an incomplete upload at shutdown.
    let (prefix, pending) = tokio::select! {
        biased;
        () = registry.wait_for_shutdown() => return Err(Error::Cancelled),
        result = tokio::time::timeout(APPEND_WAIT, input.initial(&id)) => {
            result.map_err(|_| Error::Protocol("timed out waiting for Agent Run".into()))??
        }
    };
    let local = match pending.last().and_then(|m| m.model_id()) {
        Some(model) if handlers::is_local_model(&registry, model).await? => pending.last(),
        _ => None,
    };
    let Some(first) = local else {
        // Preserve unknown protobuf fields, compression, and any read-ahead bytes.
        let trace = registry.trace(&id);
        let (source, body) = match pending.last().zip(prefix.last()) {
            Some((message, frame))
                if matches!(message.message.message, Some(Message::RunRequest(_))) =>
            {
                record_opening(&trace, frame.clone(), message);
                (run_sse::Upstream::Duplex, input.replay(prefix, None))
            }
            Some((message, _))
                if matches!(message.message.message, Some(Message::PrewarmRequest(_)))
                    && registry.store().detailed_logging().await.unwrap_or(false) =>
            {
                let (sender, receiver) = tokio::sync::oneshot::channel();
                let observer = OpeningRun {
                    sender,
                    trace: trace.clone(),
                    seq: pending.len() as i64,
                    gzip: input.gzip,
                    buffer: BytesMut::new(),
                    remaining: MAX_MESSAGE_BYTES,
                };
                (
                    run_sse::Upstream::Prewarm(receiver),
                    input.replay(prefix, Some(observer)),
                )
            }
            _ => {
                return proxy::forward(
                    Extension(proxy),
                    Request::from_parts(parts, input.replay(prefix, None)),
                )
                .await
            }
        };
        drop(pending);
        return run_sse::upstream(source, proxy, Request::from_parts(parts, body), trace).await;
    };
    let parent = handlers::parent_headers(&parts.headers)?;
    TransportHandle::validate_ids(first.conversation_id(), parent.as_ref())?;
    let client = bidi::run_client(
        proxy,
        &parts.headers,
        registry.store().image_generation_settings().await?,
    );
    let handle = registry.open_duplex(&id)?;
    // A prewarm can select a route before Cursor sends the actual Run. Record
    // only that first Run frame, even if this stream later carries more turns.
    let mut waiting_for_run = matches!(first.message.message, Some(Message::PrewarmRequest(_)));
    if let Some(trace) = handle.trace() {
        trace.begin(first.conversation_id(), "local_byok", first.model_id());
        if !waiting_for_run {
            if let Some(frame) = prefix.last() {
                record_run_frame(trace, frame.clone(), first);
            }
        }
    }
    drop(prefix);
    let (mut headers, output) = run_sse::stream(handle.clone())?.into_parts();
    headers
        .headers
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(PROTO));
    let mut seq = pending.len() as i64;
    for message in pending {
        bidi::append(&handle, message, parent.clone(), Some(client.clone())).await?;
    }
    // Poll both halves together. A dropped or completed response must also drop
    // the upload, even if Cursor never sends another byte or closes its side.
    let upload = async move {
        while let Some(frame) = input.frame().await? {
            let message = input.decode(&id, seq, &frame)?;
            // A later turn may reuse this connection, but it cannot change
            // the destination once the local response has started.
            if let Some(model) = message.model_id() {
                if !handlers::is_local_model(&registry, model).await? {
                    return Err(Error::Protocol(
                        "a local Run cannot switch to Cursor upstream".into(),
                    ));
                }
            }
            if waiting_for_run && matches!(message.message.message, Some(Message::RunRequest(_))) {
                if let Some(trace) = handle.trace() {
                    record_run_frame(trace, frame, &message);
                }
                waiting_for_run = false;
            }
            bidi::append(&handle, message, None, Some(client.clone())).await?;
            seq += 1;
        }
        Ok::<(), Error>(())
    };
    let stream = async_stream::stream! {
        let mut output = output.into_data_stream();
        tokio::pin!(upload);
        let mut reading = true;
        loop {
            tokio::select! {
                result = &mut upload, if reading => {
                    if let Err(error) = result {
                        yield Ok(error_frame(error));
                        break;
                    }
                    reading = false;
                }
                next = output.next() => match next {
                    Some(chunk) => {
                        let terminal = chunk.as_ref().map_or(true,run_sse::is_end_stream_frame);
                        yield chunk;
                        if terminal { break; }
                    }
                    None => break,
                }
            }
        }
    };
    Ok(Response::from_parts(headers, Body::from_stream(stream)))
}

fn error_frame(error: Error) -> Bytes {
    let code = match error {
        Error::Protocol(_) | Error::Decode(_) => ConnectCode::InvalidArgument,
        Error::Cancelled => ConnectCode::Canceled,
        Error::Http(_) | Error::Provider(_) => ConnectCode::Unavailable,
        _ => ConnectCode::Internal,
    };
    connect::encode_error_end_stream(&ConnectStreamError {
        code,
        message: error.to_string(),
        details: Vec::new(),
    })
    .expect("serializing a Connect error to bytes")
}

struct Upload {
    body: BodyDataStream,
    buffer: BytesMut,
    gzip: bool,
}

impl Upload {
    async fn frame(&mut self) -> Result<Option<Bytes>> {
        loop {
            if let Some(frame) = take_frame(&mut self.buffer)? {
                return Ok(Some(frame));
            }
            match self.body.next().await {
                Some(Ok(bytes)) => self.buffer.extend_from_slice(&bytes),
                Some(Err(error)) => {
                    return Err(Error::Protocol(format!("read Agent Run: {error}")))
                }
                None if self.buffer.is_empty() => return Ok(None),
                None => return Err(Error::Protocol("truncated Connect frame".into())),
            }
        }
    }

    fn decode(&self, id: &str, seq: i64, frame: &Bytes) -> Result<bidi::DecodedAppend> {
        let payload = connect::request_payload(frame[0], &frame[5..], self.gzip)?;
        bidi::decode_message(id, seq, &payload)
    }

    async fn initial(&mut self, id: &str) -> Result<(Vec<Bytes>, Vec<bidi::DecodedAppend>)> {
        let mut prefix = Vec::new();
        let mut pending = Vec::new();
        let mut remaining = MAX_MESSAGE_BYTES;
        while let Some(frame) = self.frame().await? {
            let message =
                decode_preamble(id, pending.len() as i64, self.gzip, &frame, &mut remaining)?;
            // A prewarm with an explicit model can open the stream before Cursor
            // sends the turn. A model-less preamble must still wait for Run.
            let selected = message.model_id().is_some()
                || matches!(message.message.message, Some(Message::RunRequest(_)));
            pending.push(message);
            prefix.push(frame);
            if selected {
                break;
            }
        }
        Ok((prefix, pending))
    }

    // Forward the prewarm immediately, including any partial next frame.
    // A failed observation must never modify or interrupt the upload.
    fn replay(self, prefix: Vec<Bytes>, mut pending: Option<OpeningRun>) -> Body {
        let buffered = (!self.buffer.is_empty()).then(|| Ok(self.buffer.freeze()));
        let tail = stream::iter(buffered)
            .chain(self.body)
            .inspect(move |chunk| {
                if let (Some(mut observer), Ok(bytes)) = (pending.take(), chunk) {
                    match observer.read(bytes) {
                        Ok(Some((frame, message))) => {
                            record_opening(&observer.trace, frame, &message);
                            if observer.sender.send(()).is_err() {
                                observer.trace.finish(Some("response closed during upload"));
                            }
                        }
                        Ok(None) => pending = Some(observer),
                        Err(_) => {}
                    }
                }
            });
        Body::from_stream(stream::iter(prefix.into_iter().map(Ok::<_, axum::Error>)).chain(tail))
    }
}

fn record_opening(trace: &CursorTraceRecorder, frame: Bytes, message: &bidi::DecodedAppend) {
    trace.begin(
        message.conversation_id(),
        "cursor_official",
        message.model_id(),
    );
    record_run_frame(trace, frame, message);
}

fn record_run_frame(trace: &CursorTraceRecorder, frame: Bytes, message: &bidi::DecodedAppend) {
    let mut metadata = message.trace_metadata();
    metadata["duplex"] = true.into();
    trace.request("run_request", frame, metadata);
}

fn decode_preamble(
    id: &str,
    seq: i64,
    gzip: bool,
    frame: &Bytes,
    remaining: &mut usize,
) -> Result<bidi::DecodedAppend> {
    let payload = connect::request_payload(frame[0], &frame[5..], gzip)?;
    let cost = payload
        .len()
        .max(frame.len() - 5)
        .max(std::mem::size_of::<bidi::DecodedAppend>());
    *remaining = remaining
        .checked_sub(cost)
        .ok_or_else(|| Error::Protocol("Agent Run preamble exceeds 64 MiB".into()))?;
    bidi::decode_message(id, seq, &payload)
}

fn take_frame(buffer: &mut BytesMut) -> Result<Option<Bytes>> {
    if buffer.len() < 5 {
        return Ok(None);
    }
    let len = u32::from_be_bytes(buffer[1..5].try_into().unwrap()) as usize;
    if len > MAX_MESSAGE_BYTES {
        return Err(Error::Protocol("Connect message exceeds 64 MiB".into()));
    }
    Ok((buffer.len() >= len + 5).then(|| buffer.split_to(len + 5).freeze()))
}

struct OpeningRun {
    sender: tokio::sync::oneshot::Sender<()>,
    trace: CursorTraceRecorder,
    seq: i64,
    gzip: bool,
    buffer: BytesMut,
    remaining: usize,
}

impl OpeningRun {
    fn read(&mut self, chunk: &Bytes) -> Result<Option<(Bytes, bidi::DecodedAppend)>> {
        let len = chunk.len().min(self.remaining + 5 - self.buffer.len());
        self.buffer.extend_from_slice(&chunk[..len]);
        while let Some(frame) = take_frame(&mut self.buffer)? {
            let message = decode_preamble(
                self.trace.request_id(),
                self.seq,
                self.gzip,
                &frame,
                &mut self.remaining,
            )?;
            if matches!(message.message.message, Some(Message::RunRequest(_))) {
                return Ok(Some((frame, message)));
            }
            self.seq += 1;
        }
        if len < chunk.len() || self.buffer.len() > self.remaining + 5 {
            return Err(Error::Protocol("Agent Run preamble exceeds 64 MiB".into()));
        }
        Ok(None)
    }
}
