//! Buffers, replays, broadcasts, and atomically closes downstream output.

use bytes::Bytes;
use tokio::sync::mpsc;

use crate::cursor::{protocol::connect, services::observability::CursorTraceRecorder};

#[derive(Default)]
pub struct OutputHub {
    state: parking_lot::Mutex<OutputState>,
    live_only: bool,
    trace: Option<CursorTraceRecorder>,
}

#[derive(Default)]
struct OutputState {
    history: Vec<Bytes>,
    subscribers: Vec<mpsc::UnboundedSender<Bytes>>,
    closed: bool,
    response_started: bool,
}

impl OutputHub {
    // Direct Run subscribes before its first append and owns the only response.
    // Only split streams and internal callers can attach later and need replay.
    pub(super) fn duplex() -> Self {
        Self {
            live_only: true,
            ..Self::default()
        }
    }

    pub(crate) fn with_trace(trace: CursorTraceRecorder) -> Self {
        Self {
            trace: Some(trace),
            ..Self::default()
        }
    }

    // True means that this transport, rather than the HTTP body, owns tracing.
    pub(crate) fn trace_response_started(&self, status: u16) -> bool {
        let Some(trace) = &self.trace else {
            return false;
        };
        let mut state = self.state.lock();
        if !state.response_started && !state.closed {
            state.response_started = true;
            trace.response_started(status);
        }
        true
    }

    pub fn emit(&self, frame: Bytes) -> bool {
        let mut state = self.state.lock();
        if state.closed {
            return false;
        }
        if !self.live_only {
            state.history.push(frame.clone());
        }
        if let Some(trace) = &self.trace {
            // The trace is queued without I/O at the same serialization point as
            // the history, so replays do not change its order or byte count.
            trace.response_chunk("byok_server", frame.clone());
            if connect::is_end_stream_frame(&frame) {
                trace.finish(connect::end_stream_error(&frame).as_deref());
            }
        }
        state
            .subscribers
            .retain(|subscriber| subscriber.send(frame.clone()).is_ok());
        true
    }

    pub fn subscribe(&self) -> mpsc::UnboundedReceiver<Bytes> {
        let (sender, receiver) = mpsc::unbounded_channel();
        let mut state = self.state.lock();
        for frame in &state.history {
            let _ = sender.send(frame.clone());
        }
        if !state.closed {
            state.subscribers.push(sender);
        }
        receiver
    }

    pub fn close(&self) -> bool {
        let mut state = self.state.lock();
        if state.closed {
            return false;
        }
        state.closed = true;
        state.subscribers.clear();
        drop(state);
        true
    }
}
