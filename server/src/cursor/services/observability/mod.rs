//! Records Cursor request traces without blocking request or runtime paths.

mod event;
mod worker;

use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Arc,
};

use bytes::Bytes;
use tokio::sync::{mpsc, oneshot};
use tokio_util::task::TaskTracker;

use crate::store::{BlobId, Store};

use event::{TraceEvent, TRACE_DISABLED, TRACE_UNKNOWN};

const TRACE_QUEUE_CAPACITY: usize = 512;

enum QueueItem {
    Event(TraceEvent),
    Shutdown(oneshot::Sender<()>),
}

#[derive(Clone)]
pub struct CursorTraceService {
    sender: mpsc::Sender<QueueItem>,
    runtime: tokio::runtime::Handle,
    pending_finishes: TaskTracker,
}

impl CursorTraceService {
    pub fn new(store: Store) -> Self {
        let (sender, receiver) = mpsc::channel(TRACE_QUEUE_CAPACITY);
        let runtime = tokio::runtime::Handle::current();
        runtime.spawn(worker::run(store, receiver));
        Self {
            sender,
            runtime,
            pending_finishes: TaskTracker::new(),
        }
    }

    /// Called after the transports and HTTP readers have stopped producing events.
    pub(crate) async fn shutdown(&self) {
        self.pending_finishes.close();
        self.pending_finishes.wait().await;
        let (done, drained) = oneshot::channel();
        if self.sender.send(QueueItem::Shutdown(done)).await.is_ok() {
            let _ = drained.await;
        }
    }

    pub fn recorder(&self, request_id: &str) -> CursorTraceRecorder {
        CursorTraceRecorder {
            request_id: Arc::from(request_id),
            service: self.clone(),
            finished: Arc::new(AtomicBool::new(false)),
            activation: Arc::new(AtomicU8::new(TRACE_UNKNOWN)),
        }
    }
}

#[derive(Clone)]
pub struct CursorTraceRecorder {
    request_id: Arc<str>,
    service: CursorTraceService,
    finished: Arc<AtomicBool>,
    activation: Arc<AtomicU8>,
}

impl CursorTraceRecorder {
    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    pub fn begin(&self, conversation_id: Option<&str>, route: &str, model_id: Option<&str>) {
        self.send_control(TraceEvent::Begin {
            request_id: self.request_id.to_string(),
            activation: self.activation.clone(),
            conversation_id: conversation_id.map(str::to_owned),
            route: route.to_owned(),
            model_id: model_id.map(str::to_owned),
        });
    }

    pub fn resume(&self) {
        self.send_control(TraceEvent::Resume {
            request_id: self.request_id.to_string(),
            activation: self.activation.clone(),
        });
    }

    pub fn request(&self, artifact_type: &str, data: Bytes, metadata: serde_json::Value) {
        self.send(TraceEvent::Request {
            request_id: self.request_id.to_string(),
            artifact_type: artifact_type.to_owned(),
            data,
            metadata,
        });
    }

    pub fn artifact(
        &self,
        artifact_type: &str,
        source: &str,
        data: &[u8],
        metadata: serde_json::Value,
    ) {
        self.send(TraceEvent::Artifact {
            request_id: self.request_id.to_string(),
            artifact_type: artifact_type.to_owned(),
            source: source.to_owned(),
            data: Bytes::copy_from_slice(data),
            metadata,
        });
    }

    pub fn linked_blob(
        &self,
        artifact_type: &str,
        source: &str,
        blob_id: &BlobId,
        metadata: serde_json::Value,
    ) {
        self.send(TraceEvent::LinkedBlob {
            request_id: self.request_id.to_string(),
            artifact_type: artifact_type.to_owned(),
            source: source.to_owned(),
            blob_id: blob_id.clone(),
            metadata,
        });
    }

    pub fn response_started(&self, status: u16) {
        if self.finished.load(Ordering::Acquire) {
            return;
        }
        self.send(TraceEvent::ResponseStarted {
            request_id: self.request_id.to_string(),
            status,
        });
    }

    pub fn response_chunk(&self, source: &str, data: Bytes) {
        if self.finished.load(Ordering::Acquire) {
            return;
        }
        self.send(TraceEvent::ResponseChunk {
            request_id: self.request_id.to_string(),
            source: source.to_owned(),
            data,
        });
    }

    pub fn finish(&self, error: Option<&str>) {
        if self.finished.swap(true, Ordering::AcqRel) {
            return;
        }
        self.send_control(TraceEvent::Finish {
            request_id: self.request_id.to_string(),
            error: error.map(str::to_owned),
        });
    }

    fn send(&self, event: TraceEvent) {
        if self.activation.load(Ordering::Acquire) == TRACE_DISABLED {
            return;
        }
        self.send_control(event);
    }

    fn send_control(&self, event: TraceEvent) {
        match self.service.sender.try_send(QueueItem::Event(event)) {
            // Only the terminal marker waits for capacity. Keep it behind
            // accepted frames, even when a response is dropped off-runtime.
            Err(mpsc::error::TrySendError::Full(
                event @ QueueItem::Event(TraceEvent::Finish { .. }),
            )) => {
                let sender = self.service.sender.clone();
                self.service.pending_finishes.spawn_on(
                    async move {
                        let _ = sender.send(event).await;
                    },
                    &self.service.runtime,
                );
            }
            Err(error) => tracing::warn!(
                request_id = %self.request_id,
                %error,
                "dropping Cursor trace event"
            ),
            Ok(()) => {}
        }
    }
}
