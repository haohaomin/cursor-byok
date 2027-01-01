//! Synchronizes content-addressed blobs with Cursor.
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};

use parking_lot::Mutex;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::{
    cursor::protocol::{message_ids::MessageIds, proto::agent::v1 as pb},
    cursor::services::observability::CursorTraceRecorder,
    cursor::transport::TransportHandle,
    store::{BlobEdge, BlobId, Store},
    Error, Result,
};

type BlobSetSender = oneshot::Sender<Result<()>>;

const SET_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const GET_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub(in crate::cursor) const MAX_BATCH_BLOBS: usize = 8;
pub(in crate::cursor) const MAX_BATCH_BYTES: usize = 4 * 1024 * 1024;

// An idle transport owns the KV reply loop and cannot wait for a GET.
// Remember only the hashes changed by decoding or path comparison, and
// never use the interpretation of one attachment type for another.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(in crate::cursor) enum ReplayFormat {
    Text,
    NoteText,
    PullRequest,
    Diff,
}

#[derive(Default)]
pub(in crate::cursor) struct ReplayBlobIds {
    aliases: Mutex<HashMap<(ReplayFormat, BlobId), BlobId>>,
}

impl ReplayBlobIds {
    // Each format maps a given ID deterministically for this transport.
    pub(in crate::cursor) fn alias_count(&self) -> usize {
        self.aliases.lock().len()
    }

    fn observe(&self, id: &BlobId, bytes: &[u8]) {
        if let Some(text) = bytes.strip_prefix(b"\xef\xbb\xbf") {
            self.remember(ReplayFormat::Text, id.clone(), BlobId::digest(text));
        }
    }

    pub(in crate::cursor) fn remember(&self, format: ReplayFormat, raw: BlobId, key: BlobId) {
        if raw != key {
            self.aliases.lock().insert((format, raw), key);
        }
    }

    pub(in crate::cursor) fn resolve(&self, format: ReplayFormat, raw: &[u8]) -> Option<BlobId> {
        let id = BlobId::from_bytes(raw).ok()?;
        Some(
            self.aliases
                .lock()
                .get(&(format, id.clone()))
                .cloned()
                .unwrap_or(id),
        )
    }
}

#[derive(Clone)]
pub struct BlobSynchronizer {
    inner: Arc<Inner>,
    // Scoped to the checkpoint worker's clone, never to the whole transport.
    deferred: Option<Arc<CheckpointWrites>>,
}

struct CheckpointWrites {
    superseded: CancellationToken,
    entries: Mutex<Vec<DeferredSet>>,
}

enum DeferredSet {
    Single { id: BlobId, edges: Vec<BlobEdge> },
    Independent(Vec<BlobId>),
}

// Knowing the bytes alone does not establish that this connection has
// received the children of a turn or a summary archive.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::cursor) enum BlobReceipt {
    Bytes,
    Turn,
    Archive,
}

struct Inner {
    request_id: String,
    store: Store,
    handle: TransportHandle,
    // KV replies have their own correlation IDs, separate from exec messages.
    ids: MessageIds,
    set_requests: Mutex<HashMap<u32, PendingSet>>,
    client_blobs: Mutex<HashMap<BlobId, BlobReceipt>>,
    received_blobs: Mutex<HashSet<BlobId>>,
    replay_ids: ReplayBlobIds,
    get_requests: Mutex<HashMap<u32, PendingGet>>,
}

struct PendingSet {
    blob_id: BlobId,
    sent_at: std::time::Instant,
    result: BlobSetSender,
    stop: Option<CancellationToken>,
}

struct PendingGet {
    blob_id: BlobId,
    result: oneshot::Sender<Result<Option<Vec<u8>>>>,
}

// Losing an outer select drops the waiter before its own timeout/error arm
// can run. IDs aren't reused on this transport, so removing this slot cannot
// remove another waiter's reply.
struct PendingBlobRequest<'a, T> {
    requests: &'a Mutex<HashMap<u32, T>>,
    id: u32,
}

impl<'a, T> PendingBlobRequest<'a, T> {
    fn register(requests: &'a Mutex<HashMap<u32, T>>, id: u32, request: T) -> Self {
        requests.lock().insert(id, request);
        Self { requests, id }
    }
}

impl<T> Drop for PendingBlobRequest<'_, T> {
    fn drop(&mut self) {
        self.requests.lock().remove(&self.id);
    }
}

impl BlobSynchronizer {
    pub fn new(request_id: String, store: Store, handle: TransportHandle) -> Self {
        Self {
            deferred: None,
            inner: Arc::new(Inner {
                request_id,
                store,
                handle,
                ids: MessageIds::default(),
                set_requests: Mutex::new(HashMap::new()),
                client_blobs: Mutex::new(HashMap::new()),
                received_blobs: Mutex::new(HashSet::new()),
                replay_ids: ReplayBlobIds::default(),
                get_requests: Mutex::new(HashMap::new()),
            }),
        }
    }

    pub(crate) fn is_cli(&self) -> bool {
        self.inner.handle.is_cli()
    }

    pub(crate) fn parent_tool_call_id(&self) -> Option<String> {
        self.inner.handle.parent()?.tool_call_id
    }

    pub fn request_id(&self) -> &str {
        &self.inner.request_id
    }

    pub(crate) fn trace(&self) -> Option<&CursorTraceRecorder> {
        self.inner.handle.trace()
    }

    pub async fn persist(&self, data: &[u8], edges: &[BlobEdge]) -> Result<BlobId> {
        self.persist_until(data, edges, None).await
    }

    // Only the writer knows which siblings cannot refer to each other.
    pub(in crate::cursor) async fn persist_independent(&self, data: &[u8]) -> Result<BlobId> {
        let Some(queue) = &self.deferred else {
            return self.persist(data, &[]).await;
        };
        let id = self.inner.store.put_blob(data, &[]).await?;
        let mut entries = queue.entries.lock();
        if let Some(DeferredSet::Independent(ids)) = entries.last_mut() {
            ids.push(id.clone());
        } else {
            entries.push(DeferredSet::Independent(vec![id.clone()]));
        }
        Ok(id)
    }

    pub(in crate::cursor) async fn publish_archive_roots(&self, ids: &[BlobId]) -> Result<()> {
        if let Some(queue) = &self.deferred {
            queue
                .entries
                .lock()
                .push(DeferredSet::Independent(ids.to_vec()));
            return Ok(());
        }
        for id in ids {
            self.publish_stored(id).await?;
        }
        Ok(())
    }

    // Keep only references until the local checkpoint owning the new turns
    // is durable. Replay SETs in their original child-before-parent order.
    pub(in crate::cursor) fn defer_sets(&mut self, superseded: CancellationToken) {
        self.deferred = Some(Arc::new(CheckpointWrites {
            superseded,
            entries: Mutex::default(),
        }));
    }

    pub(in crate::cursor) fn superseded(&self) -> bool {
        self.deferred
            .as_ref()
            .is_some_and(|writes| writes.superseded.is_cancelled())
    }

    pub(in crate::cursor) async fn publish_deferred(&self) -> Result<()> {
        let Some(queue) = &self.deferred else {
            return Ok(());
        };
        let entries = std::mem::take(&mut *queue.entries.lock());
        tokio::select! {
            biased;
            _ = queue.superseded.cancelled() => Ok(()),
            result = async {
                for entry in entries {
                    match entry {
                        DeferredSet::Single { id, edges } => {
                            if !self.client_has(&id) {
                                let data = self.stored_bytes(&id).await?;
                                self.send_persisted(&id, &data, &edges, None).await?;
                            }
                        }
                        DeferredSet::Independent(ids) => self.send_independent(ids).await?,
                    }
                }
                Ok(())
            } => result,
        }
    }

    // Stored roots have unknown lengths until loaded. Bound both the number
    // and total bytes in flight, and send an oversized blob alone.
    async fn send_independent(&self, ids: Vec<BlobId>) -> Result<()> {
        let mut batch = Vec::with_capacity(MAX_BATCH_BLOBS);
        let mut bytes = 0;
        for id in ids {
            if self.client_has(&id) || batch.iter().any(|(key, _)| key == &id) {
                continue;
            }
            let data = self.stored_bytes(&id).await?;
            if !batch.is_empty() && bytes + data.len() > MAX_BATCH_BYTES {
                self.send_batch(&batch, true).await?;
                batch.clear();
                bytes = 0;
            }
            bytes += data.len();
            batch.push((id, data));
            if batch.len() == MAX_BATCH_BLOBS || bytes >= MAX_BATCH_BYTES {
                self.send_batch(&batch, true).await?;
                batch.clear();
                bytes = 0;
            }
        }
        self.send_batch(&batch, true).await
    }

    async fn stored_bytes(&self, id: &BlobId) -> Result<Vec<u8>> {
        self.inner
            .store
            .get_blob(id)
            .await?
            .ok_or_else(|| Error::Store(format!("missing checkpoint blob {}", id.to_base64())))
    }

    pub(crate) async fn persist_until(
        &self,
        data: &[u8],
        edges: &[BlobEdge],
        stop: Option<&CancellationToken>,
    ) -> Result<BlobId> {
        if stop.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancelled);
        }
        let id = self.inner.store.put_blob(data, edges).await?;
        if let Some(queue) = &self.deferred {
            queue.entries.lock().push(DeferredSet::Single {
                id: id.clone(),
                edges: edges.to_vec(),
            });
        } else {
            self.send_persisted(&id, data, edges, stop).await?;
        }
        Ok(id)
    }

    async fn send_persisted(
        &self,
        id: &BlobId,
        data: &[u8],
        edges: &[BlobEdge],
        stop: Option<&CancellationToken>,
    ) -> Result<()> {
        let result = self.set_until(id, data, stop).await;
        if let Some(trace) = self.inner.handle.trace() {
            trace.linked_blob(
                "blob_set",
                "byok_server",
                id,
                serde_json::json!({
                    "byte_count": data.len(),
                    "status": match &result {
                        Ok(true) => "acknowledged",
                        Ok(false) => "already_present",
                        Err(_) => "error",
                    },
                    "error": result.as_ref().err().map(ToString::to_string),
                    "edges": edges.iter().map(|edge| serde_json::json!({
                        "child_blob_id": edge.child.to_base64(),
                        "field_name": edge.field_name,
                    })).collect::<Vec<_>>(),
                }),
            );
        }
        result.map(|_| ())
    }

    pub(crate) async fn publish_stored(&self, blob_id: &BlobId) -> Result<()> {
        if let Some(queue) = &self.deferred {
            queue.entries.lock().push(DeferredSet::Single {
                id: blob_id.clone(),
                edges: Vec::new(),
            });
            return Ok(());
        }
        let Some(data) = self.inner.store.claim_cached_blob(blob_id).await? else {
            return Err(Error::Store(format!(
                "missing stored blob {}",
                blob_id.to_base64()
            )));
        };
        self.set_until(blob_id, &data, None).await?;
        Ok(())
    }

    // The caller groups independent children only. On rejection, drain the
    // other requests so none can leave a pending waiter or block on timeout.
    pub(in crate::cursor) async fn publish_batch(&self, blobs: &[(BlobId, Vec<u8>)]) -> Result<()> {
        self.send_batch(blobs, false).await
    }

    async fn send_batch(&self, blobs: &[(BlobId, Vec<u8>)], record_writes: bool) -> Result<()> {
        use futures_util::{stream::FuturesUnordered, StreamExt};
        let stop = CancellationToken::new();
        let mut pending = blobs
            .iter()
            .map(|(id, data)| async {
                if record_writes {
                    self.send_persisted(id, data, &[], Some(&stop)).await
                } else {
                    self.set_until(id, data, Some(&stop)).await.map(|_| ())
                }
            })
            .collect::<FuturesUnordered<_>>();
        while let Some(result) = pending.next().await {
            if let Err(error) = result {
                stop.cancel();
                while pending.next().await.is_some() {}
                return Err(error);
            }
        }
        Ok(())
    }

    // Register only the wire checkpoint, before recovery can replace it with
    // locally stored history. Persistence and dependency edges still run.
    pub(in crate::cursor) fn remember_supplied(&self, state: &pb::ConversationStateStructure) {
        let mut blobs = self.inner.client_blobs.lock();
        for raw in state.blob_references() {
            if let Ok(id) = BlobId::from_bytes(raw) {
                blobs.entry(id).or_insert(BlobReceipt::Bytes);
            }
        }
    }

    pub(in crate::cursor) fn client_has(&self, blob_id: &BlobId) -> bool {
        self.received(blob_id) || self.inner.client_blobs.lock().contains_key(blob_id)
    }

    pub(in crate::cursor) fn recovered(&self, id: &BlobId, kind: BlobReceipt) -> bool {
        self.inner.client_blobs.lock().get(id) == Some(&kind)
    }

    pub(in crate::cursor) fn remember_recovered(&self, parents: Vec<(BlobId, BlobReceipt)>) {
        self.inner.client_blobs.lock().extend(parents);
    }

    // True only when this call actually sent a SET and received its receipt.
    async fn set_until(
        &self,
        blob_id: &BlobId,
        data: &[u8],
        stop: Option<&CancellationToken>,
    ) -> Result<bool> {
        if stop.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancelled);
        }
        if self.client_has(blob_id) {
            return Ok(false);
        }
        let id = self.inner.ids.next()?;
        let (sender, mut receiver) = oneshot::channel();
        let _pending = PendingBlobRequest::register(
            &self.inner.set_requests,
            id,
            PendingSet {
                blob_id: blob_id.clone(),
                sent_at: std::time::Instant::now(),
                result: sender,
                stop: stop.cloned(),
            },
        );
        self.inner.handle.emit(&pb::AgentServerMessage {
            ttft_breakdown: None,
            message: Some(pb::agent_server_message::Message::KvServerMessage(
                pb::KvServerMessage {
                    id,
                    span_context: None,
                    message: Some(pb::kv_server_message::Message::SetBlobArgs(
                        pb::SetBlobArgs {
                            blob_id: blob_id.as_bytes().to_vec(),
                            blob_data: data.to_vec(),
                        },
                    )),
                },
            )),
        })?;
        let cancellation = self.inner.handle.disconnect_token();
        tokio::select! {
            result = &mut receiver => result.map_err(|_| Error::Protocol("KV SET response channel closed".into()))?,
            _ = async { if let Some(stop) = stop { stop.cancelled().await } }, if stop.is_some() => {
                // The transport processes KV replies and stop actions in order.
                // Check again even if the receiver was pending earlier in this poll.
                receiver.try_recv().unwrap_or(Err(Error::Cancelled))
            },
            _ = cancellation.cancelled() => Err(Error::Cancelled),
            _ = tokio::time::sleep(SET_TIMEOUT) => Err(Error::Protocol(format!("KV SET timed out: {}", blob_id.to_base64()))),
        }?;
        Ok(true)
    }

    pub(crate) async fn import_prefetched(&self, blobs: &[pb::PreFetchedBlob]) -> Result<()> {
        for blob in blobs {
            self.cache_received(&BlobId::from_bytes(&blob.id)?, &blob.value)
                .await?;
        }
        Ok(())
    }

    pub(crate) async fn hydrate_user_messages(
        &self,
        user: &mut pb::UserMessage,
        notes: &mut [pb::UserMessage],
    ) -> Result<()> {
        // The question and its queued notes can share bytes without sharing
        // an ID, position or hook. Match exact bytes before the first KV GET.
        if !notes.is_empty() {
            let batch = notes.iter().chain(std::iter::once(&*user));
            self.cache_matching(
                batch.clone().filter_map(pb::UserMessage::pending_text_blob),
                batch
                    .filter(|m| !m.text.is_empty())
                    .map(|m| m.text.as_bytes()),
            )
            .await?;
        }
        for message in std::iter::once(user).chain(notes) {
            self.hydrate_user_text(message).await?;
        }
        Ok(())
    }

    pub(crate) async fn hydrate_user_text(&self, user: &mut pb::UserMessage) -> Result<()> {
        let Some(raw) = user.pending_text_blob() else {
            return Ok(());
        };
        let id = BlobId::from_bytes(raw)?;
        let bytes = self.get(&id).await?.ok_or_else(|| {
            Error::Protocol(format!("missing user message text Blob {}", id.to_base64()))
        })?;
        Self::decode_text(user, &bytes);
        Ok(())
    }

    pub(crate) async fn hydrate_cached_text(&self, user: &mut pb::UserMessage) -> Result<bool> {
        let Some(raw) = user.pending_text_blob() else {
            return Ok(true);
        };
        let Some(bytes) = self.cached(&BlobId::from_bytes(raw)?).await? else {
            return Ok(false);
        };
        Self::decode_text(user, &bytes);
        Ok(true)
    }

    fn decode_text(user: &mut pb::UserMessage, bytes: &[u8]) {
        let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
        user.text = String::from_utf8_lossy(bytes).into_owned();
    }

    pub(in crate::cursor) fn replay_ids(&self) -> &ReplayBlobIds {
        &self.inner.replay_ids
    }

    async fn cached(&self, blob_id: &BlobId) -> Result<Option<Vec<u8>>> {
        if let Some(data) = self.inner.store.claim_cached_blob(blob_id).await? {
            self.inner.replay_ids.observe(blob_id, &data);
            if let Some(trace) = self.inner.handle.trace() {
                trace.linked_blob(
                    "blob_get",
                    "byok_server",
                    blob_id,
                    serde_json::json!({
                        "byte_count": data.len(),
                        "source": "local_store",
                        "status": "found",
                    }),
                );
            }
            return Ok(Some(data));
        }
        Ok(None)
    }

    pub async fn get(&self, blob_id: &BlobId) -> Result<Option<Vec<u8>>> {
        if let Some(data) = self.cached(blob_id).await? {
            return Ok(Some(data));
        }
        // A draining checkpoint can still read local data. Never wait on the
        // previous client for bytes it has not supplied.
        if self.superseded() {
            return Err(Error::Cancelled);
        }
        let id = self.inner.ids.next()?;
        let (sender, receiver) = oneshot::channel();
        let _pending = PendingBlobRequest::register(
            &self.inner.get_requests,
            id,
            PendingGet {
                blob_id: blob_id.clone(),
                result: sender,
            },
        );
        self.inner.handle.emit(&pb::AgentServerMessage {
            ttft_breakdown: None,
            message: Some(pb::agent_server_message::Message::KvServerMessage(
                pb::KvServerMessage {
                    id,
                    span_context: None,
                    message: Some(pb::kv_server_message::Message::GetBlobArgs(
                        pb::GetBlobArgs {
                            blob_id: blob_id.as_bytes().to_vec(),
                        },
                    )),
                },
            )),
        })?;
        let cancellation = self.inner.handle.disconnect_token();
        let result = tokio::select! {
            result = receiver => result.map_err(|_| Error::Protocol("KV GET response channel closed".into()))?,
            _ = async { if let Some(queue) = &self.deferred { queue.superseded.cancelled().await } }, if self.deferred.is_some() => Err(Error::Cancelled),
            _ = cancellation.cancelled() => Err(Error::Cancelled),
            _ = tokio::time::sleep(GET_TIMEOUT) => Err(Error::Protocol(format!("KV GET timed out: {}", blob_id.to_base64()))),
        };
        if let Some(trace) = self.inner.handle.trace() {
            match &result {
                Ok(Some(data)) => {
                    trace.linked_blob(
                        "blob_get",
                        "cursor_client",
                        blob_id,
                        serde_json::json!({
                            "byte_count": data.len(),
                            "source": "cursor_client",
                            "status": "found",
                        }),
                    );
                }
                Ok(None) => {
                    trace.artifact(
                        "blob_get",
                        "cursor_client",
                        &[],
                        serde_json::json!({
                            "blob_id": blob_id.to_base64(),
                            "status": "missing",
                        }),
                    );
                }
                Err(error) => {
                    trace.artifact(
                        "blob_get",
                        "cursor_client",
                        &[],
                        serde_json::json!({
                            "blob_id": blob_id.to_base64(),
                            "status": "error",
                            "error": error.to_string(),
                        }),
                    );
                }
            }
        }
        result
    }

    // A checkpoint reference or a local cache hit is not proof that this
    // client supplied an attachment. Only verified input bytes count.
    pub(in crate::cursor) fn received(&self, id: &BlobId) -> bool {
        self.inner.received_blobs.lock().contains(id)
    }

    // The client may send one copy of the bytes for several references.
    // Cache only requested matches, never unrelated inline attachments.
    pub(in crate::cursor) async fn cache_matching<'a>(
        &self,
        references: impl Iterator<Item = &'a [u8]>,
        mut inline: impl Iterator<Item = impl AsRef<[u8]>>,
    ) -> Result<()> {
        let mut missing = HashSet::new();
        for raw in references {
            let id = BlobId::from_bytes(raw)?;
            if !self.received(&id) {
                missing.insert(id);
            }
        }
        // Do not encode another inline message once all references are satisfied.
        while !missing.is_empty() {
            let Some(value) = inline.next() else {
                break;
            };
            let bytes = value.as_ref();
            let id = BlobId::digest(bytes);
            if missing.remove(&id) {
                self.cache_received(&id, bytes).await?;
            }
        }
        Ok(())
    }

    pub(crate) fn verify_received(blob_id: &BlobId, data: &[u8]) -> Result<()> {
        let actual = BlobId::digest(data);
        if actual != *blob_id {
            return Err(Error::Protocol(format!(
                "received Blob hash mismatch: expected {}, got {}",
                blob_id.to_base64(),
                actual.to_base64()
            )));
        }
        Ok(())
    }

    pub async fn cache_received(&self, blob_id: &BlobId, data: &[u8]) -> Result<()> {
        Self::verify_received(blob_id, data)?;
        self.inner.store.put_blob(data, &[]).await?;
        self.inner.received_blobs.lock().insert(blob_id.clone());
        self.inner.replay_ids.observe(blob_id, data);
        Ok(())
    }

    pub async fn handle_client(&self, message: pb::KvClientMessage) -> Result<()> {
        match message.message {
            Some(pb::kv_client_message::Message::SetBlobResult(result)) => {
                let pending = self.inner.set_requests.lock().remove(&message.id);
                if let Some(pending) = pending {
                    if pending
                        .stop
                        .as_ref()
                        .is_some_and(CancellationToken::is_cancelled)
                    {
                        // A late receipt must not turn a cancelled Read into a success.
                        let _ = pending.result.send(Err(Error::Cancelled));
                    } else if let Some(error) = result.error {
                        tracing::error!(
                            request_id = self.request_id(),
                            kv_id = message.id,
                            blob_id = pending.blob_id.to_base64(),
                            error = error.message,
                            "Cursor rejected Blob SET"
                        );
                        let _ = pending.result.send(Err(Error::Protocol(format!(
                            "KV SET {}: {}",
                            pending.blob_id.to_base64(),
                            error.message
                        ))));
                    } else {
                        tracing::debug!(
                            request_id = self.request_id(),
                            kv_id = message.id,
                            blob_id = pending.blob_id.to_base64(),
                            elapsed_ms = pending.sent_at.elapsed().as_millis(),
                            "Cursor acknowledged Blob SET"
                        );
                        self.inner
                            .client_blobs
                            .lock()
                            .entry(pending.blob_id)
                            .or_insert(BlobReceipt::Bytes);
                        let _ = pending.result.send(Ok(()));
                    }
                } else {
                    tracing::warn!(
                        request_id = self.request_id(),
                        kv_id = message.id,
                        "unknown Cursor Blob SET acknowledgement"
                    );
                }
            }
            Some(pb::kv_client_message::Message::GetBlobResult(result)) => {
                let pending = self.inner.get_requests.lock().remove(&message.id);
                if let Some(pending) = pending {
                    let value = if let Some(error) = result.error {
                        Err(Error::Protocol(format!("KV GET: {}", error.message)))
                    } else if let Some(data) = result.blob_data {
                        self.cache_received(&pending.blob_id, &data)
                            .await
                            .map(|()| Some(data))
                    } else {
                        Ok(None)
                    };
                    let _ = pending.result.send(value);
                } else {
                    tracing::warn!(
                        request_id = self.request_id(),
                        kv_id = message.id,
                        "unknown Cursor Blob GET response"
                    );
                }
            }
            None => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn set_timeout_allows_slow_cursor_acknowledgements() {
        assert_eq!(SET_TIMEOUT, Duration::from_secs(30 * 60));
    }

    #[test]
    fn get_timeout_allows_slow_cursor_responses() {
        assert_eq!(GET_TIMEOUT, Duration::from_secs(10 * 60));
    }

    const FIXTURE_BLOB: &[u8] = b"ordinary fixture blob contents";

    #[test]
    fn text_identity_removes_only_one_observed_bom() {
        let ids = ReplayBlobIds::default();
        let plain = BlobId::digest(b"body");
        let once = "\u{feff}body".as_bytes();
        let twice = "\u{feff}\u{feff}body".as_bytes();
        let one = BlobId::digest(once);
        let two = BlobId::digest(twice);
        assert_eq!(
            ids.resolve(ReplayFormat::Text, one.as_bytes()),
            Some(one.clone())
        );
        ids.observe(&one, once);
        ids.observe(&two, twice);
        assert_eq!(ids.resolve(ReplayFormat::Text, one.as_bytes()), Some(plain));
        assert_eq!(
            ids.resolve(ReplayFormat::Diff, one.as_bytes()),
            Some(one.clone())
        );
        assert_eq!(ids.resolve(ReplayFormat::Text, two.as_bytes()), Some(one));
    }

    async fn blob_fixture() -> (
        BlobSynchronizer,
        tokio::sync::mpsc::UnboundedReceiver<bytes::Bytes>,
    ) {
        use crate::cursor::{services::observability::CursorTraceService, transport::OutputHub};
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let id = "blob-receipt-fixture";
        let (commands, _receiver) = tokio::sync::mpsc::channel(1);
        let handle = TransportHandle::new(
            id.into(),
            commands,
            Arc::new(OutputHub::default()),
            CursorTraceService::new(store.clone()).recorder(id),
        );
        let output = handle.subscribe();
        (BlobSynchronizer::new(id.into(), store, handle), output)
    }

    async fn next_blob_request(
        output: &mut tokio::sync::mpsc::UnboundedReceiver<bytes::Bytes>,
    ) -> pb::KvServerMessage {
        use crate::cursor::protocol::connect;
        use prost::Message;
        let frame = tokio::time::timeout(Duration::from_secs(1), output.recv())
            .await
            .expect("local Blob request was not emitted")
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags, 0);
        let Some(pb::agent_server_message::Message::KvServerMessage(request)) =
            pb::AgentServerMessage::decode(payload).unwrap().message
        else {
            panic!("expected a Blob request");
        };
        request
    }

    async fn reply_with_blob(sync: &BlobSynchronizer, id: u32) {
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::GetBlobResult(
                pb::GetBlobResult {
                    blob_data: Some(FIXTURE_BLOB.to_vec()),
                    error: None,
                },
            )),
        })
        .await
        .unwrap();
    }

    async fn acknowledge_blob(sync: &BlobSynchronizer, id: u32) {
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::SetBlobResult(
                pb::SetBlobResult { error: None },
            )),
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn local_kv_hit_preserves_trace_bytes_even_with_logging_off() {
        let (sync, _output) = blob_fixture().await;
        let store = &sync.inner.store;
        store.set_detailed_logging(true).await.unwrap();
        store
            .start_cursor_trace_if_detailed("other", None, "local_byok", None)
            .await
            .unwrap();
        store
            .add_cursor_trace_response_chunk("other", "byok_server", FIXTURE_BLOB)
            .await
            .unwrap();
        store.finish_cursor_trace("other", None).await.unwrap();
        store.set_detailed_logging(false).await.unwrap();
        let id = BlobId::digest(FIXTURE_BLOB);
        assert_eq!(sync.get(&id).await.unwrap().as_deref(), Some(FIXTURE_BLOB));
        store.clear_all_statistics_storage().await.unwrap();
        assert_eq!(
            store.get_blob(&id).await.unwrap().as_deref(),
            Some(FIXTURE_BLOB)
        );
    }

    #[tokio::test]
    async fn supplied_blob_still_persists_its_edges_and_is_sent_on_reconnect() {
        let (sync, mut output) = blob_fixture().await;
        let store = &sync.inner.store;
        let child = store.put_blob(b"child", &[]).await.unwrap();
        let id = BlobId::digest(FIXTURE_BLOB);
        sync.remember_supplied(&pb::ConversationStateStructure {
            turns: vec![id.as_bytes().to_vec()],
            ..Default::default()
        });
        assert!(!sync.client_has(&child));
        assert!(!sync.received(&id));
        let edges = [BlobEdge {
            child: child.clone(),
            field_name: "user_message".into(),
        }];
        let persisted =
            tokio::time::timeout(Duration::from_secs(1), sync.persist(FIXTURE_BLOB, &edges))
                .await
                .unwrap()
                .unwrap();
        assert_eq!(persisted, id);
        assert!(output.is_empty());
        assert_eq!(
            store.get_blob(&id).await.unwrap().as_deref(),
            Some(FIXTURE_BLOB)
        );
        assert!(store
            .blob_closure(&[persisted])
            .await
            .unwrap()
            .contains(&child));

        let next = BlobSynchronizer::new("fresh".into(), store.clone(), sync.inner.handle.clone());
        let resend = async {
            let request = next_blob_request(&mut output).await;
            assert!(!next.client_has(&id));
            acknowledge_blob(&next, request.id).await;
        };
        let (sent, ()) = tokio::join!(next.publish_stored(&id), resend);
        sent.unwrap();
        assert!(next.client_has(&id));
        assert!(!next.received(&id));
    }

    #[tokio::test]
    async fn checkpoint_handoff_stops_a_remote_get_but_keeps_local_reads() {
        let (transport, mut output) = blob_fixture().await;
        let mut worker = transport.clone();
        let stop = CancellationToken::new();
        worker.defer_sets(stop.clone());
        let id = BlobId::digest(FIXTURE_BLOB);
        let cancel = async {
            let request = next_blob_request(&mut output).await;
            assert!(matches!(
                request.message,
                Some(pb::kv_server_message::Message::GetBlobArgs(_))
            ));
            stop.cancel();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(worker.get(&id), cancel)
        })
        .await
        .unwrap();
        assert!(matches!(result, Err(Error::Cancelled)));
        assert!(transport.inner.get_requests.lock().is_empty());
        assert!(!transport.superseded());
        assert!(matches!(worker.get(&id).await, Err(Error::Cancelled)));
        worker.persist(FIXTURE_BLOB, &[]).await.unwrap();
        worker.publish_deferred().await.unwrap();
        assert_eq!(
            worker.get(&id).await.unwrap().as_deref(),
            Some(FIXTURE_BLOB)
        );
        assert!(output.try_recv().is_err());
    }

    #[tokio::test]
    async fn dropping_a_blob_get_releases_only_its_own_pending_request() {
        let (sync, mut output) = blob_fixture().await;
        let blob = BlobId::digest(FIXTURE_BLOB);
        let request = || {
            let sync = sync.clone();
            let blob = blob.clone();
            tokio::spawn(async move { sync.get(&blob).await })
        };

        let abandoned = request();
        let first = next_blob_request(&mut output).await.id;
        let retained = request();
        let second = next_blob_request(&mut output).await.id;
        assert_ne!(first, second);
        abandoned.abort();
        assert!(abandoned.await.unwrap_err().is_cancelled());
        {
            let pending = sync.inner.get_requests.try_lock().unwrap();
            assert!(
                !pending.contains_key(&first),
                "dropped GET left a pending receipt"
            );
            assert!(
                pending.contains_key(&second),
                "the other GET lost its receipt"
            );
        }

        reply_with_blob(&sync, first).await;
        assert!(!sync.received(&blob));
        assert!(sync.inner.store.get_blob(&blob).await.unwrap().is_none());
        assert!(!retained.is_finished());
        reply_with_blob(&sync, second).await;
        assert!(sync.received(&blob));
        assert!(sync.client_has(&blob));
        assert_eq!(
            retained.await.unwrap().unwrap(),
            Some(FIXTURE_BLOB.to_vec())
        );
        assert!(sync.inner.get_requests.try_lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn deferred_siblings_use_bounded_batches_before_the_parent() {
        let (mut sync, mut output) = blob_fixture().await;
        sync.defer_sets(CancellationToken::new());
        let mut children = Vec::new();
        for byte in 0..9 {
            children.push(sync.persist_independent(&[byte]).await.unwrap());
            sync.persist_independent(&[byte]).await.unwrap();
        }
        sync.persist_independent(&[0]).await.unwrap();
        let parent = sync
            .persist(
                b"parent",
                &[BlobEdge {
                    child: children[0].clone(),
                    field_name: "child".into(),
                }],
            )
            .await
            .unwrap();
        assert!(output.is_empty());
        let publisher = sync.clone();
        let job = tokio::spawn(async move { publisher.publish_deferred().await });
        let mut pending = Vec::new();
        for child in &children[..8] {
            let request = next_blob_request(&mut output).await;
            let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = request.message else {
                panic!("expected a SET")
            };
            assert_eq!(set.blob_id, child.as_bytes());
            pending.push(request.id);
        }
        for id in pending.into_iter().rev() {
            assert!(output.is_empty());
            acknowledge_blob(&sync, id).await;
        }
        let last = next_blob_request(&mut output).await;
        assert!(output.is_empty());
        assert!(!sync.client_has(&parent));
        acknowledge_blob(&sync, last.id).await;
        let request = next_blob_request(&mut output).await;
        assert!(children.iter().all(|child| sync.client_has(child)));
        acknowledge_blob(&sync, request.id).await;
        job.await.unwrap().unwrap();
        assert!(sync.client_has(&parent));
        assert!(output.is_empty());
    }

    #[tokio::test]
    async fn stored_roots_respect_the_byte_limit_and_skip_already_held_messages() {
        let (mut sync, mut output) = blob_fixture().await;
        let store = &sync.inner.store;
        let first = store.put_blob(b"first", &[]).await.unwrap();
        let held = store.put_blob(b"held", &[]).await.unwrap();
        let large = store
            .put_blob(&vec![0; MAX_BATCH_BYTES + 1], &[])
            .await
            .unwrap();
        let last = store.put_blob(b"last", &[]).await.unwrap();
        sync.remember_supplied(&pb::ConversationStateStructure {
            root_prompt_messages_json: vec![held.as_bytes().to_vec()],
            ..Default::default()
        });
        sync.defer_sets(CancellationToken::new());
        sync.publish_archive_roots(&[
            first.clone(),
            held,
            large.clone(),
            first.clone(),
            last.clone(),
        ])
        .await
        .unwrap();
        let parent = sync.persist(b"archive", &[]).await.unwrap();
        assert!(output.is_empty());
        let client = async {
            for expected in [first, large, last, parent] {
                let request = next_blob_request(&mut output).await;
                let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = request.message else {
                    panic!("expected a SET")
                };
                assert_eq!(set.blob_id, expected.as_bytes());
                assert!(output.is_empty());
                acknowledge_blob(&sync, request.id).await;
            }
        };
        let (result, ()) = tokio::join!(sync.publish_deferred(), client);
        result.unwrap();
        assert!(output.is_empty());
    }

    #[tokio::test]
    async fn rejected_or_superseded_siblings_do_not_release_the_next_batch() {
        for supersede in [false, true] {
            let (mut sync, mut output) = blob_fixture().await;
            let stop = CancellationToken::new();
            sync.defer_sets(stop.clone());
            let a = sync.persist_independent(b"a").await.unwrap();
            let b = sync.persist_independent(b"b").await.unwrap();
            sync.persist_independent(&vec![0; MAX_BATCH_BYTES])
                .await
                .unwrap();
            sync.persist(b"later", &[]).await.unwrap();
            let publisher = sync.clone();
            let job = tokio::spawn(async move { publisher.publish_deferred().await });
            let first = next_blob_request(&mut output).await;
            let second = next_blob_request(&mut output).await;
            assert!(output.is_empty());
            if supersede {
                stop.cancel();
                job.await.unwrap().unwrap();
            } else {
                sync.handle_client(pb::KvClientMessage {
                    id: second.id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult {
                            error: Some(pb::Error {
                                message: "rejected".into(),
                            }),
                        },
                    )),
                })
                .await
                .unwrap();
                let error = job.await.unwrap().unwrap_err();
                assert!(error.to_string().contains("rejected"));
            }
            assert!(sync.inner.set_requests.lock().is_empty());
            acknowledge_blob(&sync, first.id).await;
            acknowledge_blob(&sync, second.id).await;
            assert!(!sync.client_has(&a) && !sync.client_has(&b));
            assert!(output.is_empty());
        }
    }

    #[tokio::test]
    async fn dropping_a_blob_set_does_not_acknowledge_a_retry() {
        let (sync, mut output) = blob_fixture().await;
        let blob = BlobId::digest(FIXTURE_BLOB);
        let request = || {
            let sync = sync.clone();
            let blob = blob.clone();
            tokio::spawn(async move { sync.set_until(&blob, FIXTURE_BLOB, None).await })
        };

        let abandoned = request();
        let first = next_blob_request(&mut output).await.id;
        abandoned.abort();
        assert!(abandoned.await.unwrap_err().is_cancelled());
        assert!(sync.inner.set_requests.try_lock().unwrap().is_empty());

        acknowledge_blob(&sync, first).await;
        assert!(!sync.client_has(&blob));
        let retry = request();
        let second = next_blob_request(&mut output).await.id;
        assert_ne!(first, second);
        acknowledge_blob(&sync, second).await;
        retry.await.unwrap().unwrap();
        assert!(sync.inner.set_requests.try_lock().unwrap().is_empty());
        assert!(sync.client_has(&blob));
    }
}
