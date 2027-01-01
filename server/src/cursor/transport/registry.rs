//! Maps request IDs to active transport handles.

use std::{collections::HashMap, sync::Arc};

use parking_lot::Mutex;
use tokio::sync::{mpsc, Notify};

use crate::{
    cursor::{
        conversation::{ConversationRegistry, TransportCommand},
        prompting::PromptCompiler,
        services::observability::CursorTraceService,
    },
    plugin::PluginRegistry,
    provider::Provider,
    search::WebCache,
    store::Store,
    Result,
};

use super::{OutputHub, TransportHandle, TransportParent, APPEND_WAIT};

#[derive(Clone)]
pub struct TransportRegistry {
    inner: Arc<RegistryInner>,
}

struct RegistryInner {
    routes: Mutex<Routes>,
    shutdown: tokio_util::sync::CancellationToken,
    route_changed: Notify,
    store: Store,
    traces: CursorTraceService,
    conversations: ConversationRegistry,
}

// Claim either destination under one lock. Never hold it over network I/O.
#[derive(Default)]
struct Routes {
    local: HashMap<String, LocalTransport>,
    upstream: HashMap<String, UpstreamRoute>,
    generation: u64,
}

struct UpstreamRoute {
    generation: u64,
    // A stream can outlive all failed uploads. Until one succeeds, a retry
    // still owns this route even if the last subscriber leaves.
    accepted: bool,
    pending_uploads: usize,
    streams: usize,
}

const UPLOAD_FAILED: &str = "official upload failed or was cancelled";

#[derive(Clone)]
struct LocalTransport {
    generation: u64,
    mode: LocalMode,
    handle: TransportHandle,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LocalMode {
    Internal,
    Split,
    Duplex,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportRoute {
    Local(u64),
    Upstream(u64),
}

impl TransportRegistry {
    pub fn new(store: Store, provider: Arc<dyn Provider>, compiler: PromptCompiler) -> Self {
        Self::with_web_cache(store, provider, compiler, WebCache::default())
    }

    pub fn with_web_cache(
        store: Store,
        provider: Arc<dyn Provider>,
        compiler: PromptCompiler,
        web_cache: WebCache,
    ) -> Self {
        Self::build(store, provider, compiler, web_cache, None, None)
    }

    /// 附带本地 rules 目录的构造;编译请求上下文时会合并该目录下的 md 规则。
    pub fn with_local_rules(
        store: Store,
        provider: Arc<dyn Provider>,
        compiler: PromptCompiler,
        local_rules_dir: std::path::PathBuf,
    ) -> Self {
        Self::build(
            store,
            provider,
            compiler,
            WebCache::default(),
            None,
            Some(local_rules_dir),
        )
    }

    pub fn with_plugins(
        store: Store,
        provider: Arc<dyn Provider>,
        compiler: PromptCompiler,
        web_cache: WebCache,
        plugins: PluginRegistry,
        local_rules_dir: std::path::PathBuf,
    ) -> Self {
        Self::build(
            store,
            provider,
            compiler,
            web_cache,
            Some(plugins),
            Some(local_rules_dir),
        )
    }

    fn build(
        store: Store,
        provider: Arc<dyn Provider>,
        compiler: PromptCompiler,
        web_cache: WebCache,
        plugins: Option<PluginRegistry>,
        local_rules_dir: Option<std::path::PathBuf>,
    ) -> Self {
        Self {
            inner: Arc::new(RegistryInner {
                routes: Mutex::default(),
                shutdown: Default::default(),
                route_changed: Notify::new(),
                traces: CursorTraceService::new(store.clone()),
                conversations: ConversationRegistry::new(
                    store.clone(),
                    provider,
                    compiler,
                    web_cache,
                    local_rules_dir,
                    plugins,
                ),
                store,
            }),
        }
    }

    pub fn store(&self) -> &Store {
        &self.inner.store
    }

    pub fn trace(
        &self,
        request_id: &str,
    ) -> crate::cursor::services::observability::CursorTraceRecorder {
        self.inner.traces.recorder(request_id)
    }

    pub fn plugins(&self) -> Option<&PluginRegistry> {
        self.inner.conversations.dependencies().plugins.as_ref()
    }

    pub fn conversations(&self) -> &ConversationRegistry {
        &self.inner.conversations
    }

    pub async fn get_or_create(&self, request_id: &str) -> Result<TransportHandle> {
        self.open_local(request_id, LocalMode::Internal, None)
    }

    pub(crate) fn get_or_create_for_append(
        &self,
        request_id: &str,
        parent: Option<&TransportParent>,
    ) -> Result<TransportHandle> {
        self.open_local(request_id, LocalMode::Split, parent)
    }

    pub(crate) fn open_duplex(&self, request_id: &str) -> Result<TransportHandle> {
        self.open_local(request_id, LocalMode::Duplex, None)
    }

    fn open_local(
        &self,
        request_id: &str,
        mode: LocalMode,
        parent: Option<&TransportParent>,
    ) -> Result<TransportHandle> {
        let mut routes = self.inner.routes.lock();
        if self.inner.shutdown.is_cancelled() {
            return Err(crate::Error::Cancelled);
        }
        if routes.upstream.contains_key(request_id) {
            return Err(crate::Error::Protocol(
                "request already routed to Cursor".into(),
            ));
        }
        if let Some(transport) = routes.local.get(request_id) {
            if transport.handle.accepting_appends() || mode == LocalMode::Internal {
                // A direct Run owns its sequence numbers and response exclusively.
                if mode == LocalMode::Duplex || transport.mode == LocalMode::Duplex {
                    return Err(crate::Error::Protocol(
                        "request ID already bound to an active stream".into(),
                    ));
                }
                return Ok(transport.handle.clone());
            }
            if transport
                .handle
                .first_stream
                .as_ref()
                .is_some_and(|first| !first.is_cancelled())
            {
                return Err(crate::Error::Protocol(
                    "request ID is awaiting its first RunSSE".into(),
                ));
            }
        }
        let (commands, receiver) = mpsc::channel(128);
        let trace = self.inner.traces.recorder(request_id);
        let output = Arc::new(match mode {
            LocalMode::Duplex => OutputHub::duplex(),
            LocalMode::Split | LocalMode::Internal => OutputHub::default(),
        });
        // HTTP handlers begin logging once route admission succeeds. A
        // premature resume would disable the handle before its first Run.
        if mode == LocalMode::Internal {
            trace.resume();
        }
        let mut handle = TransportHandle::new(request_id.into(), commands, output, trace);
        if mode == LocalMode::Split {
            // A waiting RunSSE must not claim a conflicting ID between
            // publication of the route and admission of the first upload.
            if let Some(parent) = parent {
                handle.set_parent(parent.clone())?;
            }
            handle.first_stream = Some(self.inner.shutdown.child_token());
        }
        routes.generation += 1;
        let generation = routes.generation;
        routes.local.insert(
            request_id.into(),
            LocalTransport {
                generation,
                mode,
                handle: handle.clone(),
            },
        );
        drop(routes);
        self.inner.route_changed.notify_waiters();
        self.inner
            .conversations
            .bind_transport(handle.clone(), receiver);

        let registry = Arc::downgrade(&self.inner);
        let request_id = request_id.to_string();
        let lifecycle = handle.clone();
        let deadline = tokio::time::Instant::now() + APPEND_WAIT;
        tokio::spawn(async move {
            tokio::select! {
                _ = lifecycle.wait_transport_closed() => {}
                _ = tokio::time::sleep_until(deadline), if mode == LocalMode::Split => {
                    // No RunSSE means no one can acknowledge the checkpoint.
                    // The actor rechecks subscriptions atomically with disconnect.
                    if let Some(first) = &lifecycle.first_stream {
                        first.cancel();
                    }
                    let _ = lifecycle.command(TransportCommand::DisconnectIfUnsubscribed).await;
                    lifecycle.wait_transport_closed().await;
                }
            }
            if let Some(registry) = registry.upgrade() {
                let mut routes = registry.routes.lock();
                if routes
                    .local
                    .get(&request_id)
                    .is_some_and(|transport| transport.generation == generation)
                {
                    routes.local.remove(&request_id);
                }
            }
        });
        Ok(handle)
    }

    pub async fn local(&self, request_id: &str) -> Option<TransportHandle> {
        self.inner
            .routes
            .lock()
            .local
            .get(request_id)
            .map(|transport| transport.handle.clone())
    }

    pub(crate) fn local_at(&self, request_id: &str, generation: u64) -> Result<TransportHandle> {
        self.inner
            .routes
            .lock()
            .local
            .get(request_id)
            .filter(|route| route.generation == generation && route.mode != LocalMode::Duplex)
            .map(|route| route.handle.clone())
            .ok_or_else(|| crate::Error::RunNotFound(request_id.into()))
    }

    pub fn mark_upstream(&self, request_id: &str) -> Result<u64> {
        let mut routes = self.inner.routes.lock();
        if self.inner.shutdown.is_cancelled() {
            return Err(crate::Error::Cancelled);
        }
        if routes.local.contains_key(request_id) {
            return Err(crate::Error::Protocol(
                "request already routed to BYOK".into(),
            ));
        }
        if let Some(route) = routes.upstream.get_mut(request_id) {
            if !route.accepted {
                route.pending_uploads += 1;
            }
            return Ok(route.generation);
        }
        // A late drop from an old stream must never match a newly reused ID.
        routes.generation += 1;
        let generation = routes.generation;
        routes.upstream.insert(
            request_id.into(),
            UpstreamRoute {
                generation,
                accepted: false,
                streams: 0,
                pending_uploads: 1,
            },
        );
        drop(routes);
        self.inner.route_changed.notify_waiters();
        Ok(generation)
    }

    pub fn upstream(&self, request_id: &str) -> bool {
        self.inner.routes.lock().upstream.contains_key(request_id)
    }

    pub(crate) fn route(&self, request_id: &str) -> Option<TransportRoute> {
        let routes = self.inner.routes.lock();
        if let Some(route) = routes.local.get(request_id) {
            return Some(TransportRoute::Local(route.generation));
        }
        routes
            .upstream
            .get(request_id)
            .map(|route| TransportRoute::Upstream(route.generation))
    }

    pub async fn wait_route(&self, request_id: &str) -> Result<TransportRoute> {
        loop {
            let changed = self.inner.route_changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self.inner.shutdown.is_cancelled() {
                return Err(crate::Error::Cancelled);
            }
            if let Some(route) = self.route(request_id) {
                return Ok(route);
            }
            changed.await;
        }
    }

    pub(crate) fn subscribe_upstream(&self, request_id: &str, generation: u64) -> Result<()> {
        let mut routes = self.inner.routes.lock();
        let route = routes
            .upstream
            .get_mut(request_id)
            .filter(|route| route.generation == generation)
            .ok_or_else(|| crate::Error::RunNotFound(request_id.into()))?;
        route.streams += 1;
        Ok(())
    }

    // Arm the deadline only after a successful initial upload. A stream may
    // already have subscribed while the upload was in flight.
    pub(crate) fn accept_upstream(
        &self,
        request_id: &str,
        generation: u64,
        delay: std::time::Duration,
    ) {
        {
            let mut routes = self.inner.routes.lock();
            let Some(route) = routes
                .upstream
                .get_mut(request_id)
                .filter(|route| route.generation == generation && route.pending_uploads > 0)
            else {
                return;
            };
            route.accepted = true;
            route.pending_uploads = 0;
            if route.streams > 0 {
                return;
            }
        }
        let registry = Arc::downgrade(&self.inner);
        let id = request_id.to_owned();
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            if let Some(inner) = registry.upgrade() {
                let mut routes = inner.routes.lock();
                if routes
                    .upstream
                    .get(&id)
                    .is_some_and(|route| route.generation == generation && route.streams == 0)
                {
                    inner
                        .traces
                        .recorder(&id)
                        .finish(Some("timed out waiting for RunSSE"));
                    routes.upstream.remove(&id);
                }
            }
        });
    }

    pub fn reject_upstream(&self, request_id: &str, generation: u64) {
        let mut routes = self.inner.routes.lock();
        if let Some(route) = routes
            .upstream
            .get_mut(request_id)
            .filter(|route| route.generation == generation && route.pending_uploads > 0)
        {
            route.pending_uploads -= 1;
            if route.pending_uploads == 0 && route.streams == 0 {
                self.trace(request_id).finish(Some(UPLOAD_FAILED));
                routes.upstream.remove(request_id);
            }
        }
    }

    pub(crate) fn unsubscribe_upstream(
        &self,
        request_id: &str,
        generation: u64,
        error: Option<&str>,
    ) {
        let mut routes = self.inner.routes.lock();
        if let Some(route) = routes
            .upstream
            .get_mut(request_id)
            .filter(|route| route.generation == generation)
        {
            route.streams -= 1;
            // An in-flight upload still owns the route even if its stream left.
            if route.streams == 0 && route.pending_uploads == 0 {
                self.trace(request_id).finish(if route.accepted {
                    error
                } else {
                    Some(UPLOAD_FAILED)
                });
                routes.upstream.remove(request_id);
            }
        }
    }

    pub(crate) async fn wait_for_shutdown(&self) {
        self.inner.shutdown.cancelled().await;
    }

    pub(crate) async fn shutdown_traces(&self) {
        self.inner.traces.shutdown().await;
    }

    pub async fn shutdown(&self) {
        self.inner.shutdown.cancel();
        self.inner.route_changed.notify_waiters();
        self.inner.conversations.shutdown().await;
        let handles = {
            let mut routes = self.inner.routes.lock();
            for (id, _) in routes.upstream.drain() {
                self.trace(&id)
                    .finish(Some("server shut down before RunSSE completed"));
            }
            std::mem::take(&mut routes.local)
        };
        for transport in handles.into_values() {
            transport.handle.disconnect().await;
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                transport.handle.wait_transport_closed(),
            )
            .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        cursor::{prompting::PromptAssets, transport::APPEND_WAIT},
        model::ModelInvocation,
        provider::ProviderStream,
    };

    use tokio_util::sync::CancellationToken;

    struct NoProvider;
    impl Provider for NoProvider {
        fn stream(&self, _: ModelInvocation, _: CancellationToken) -> ProviderStream {
            panic!("route state must not call a model")
        }
    }

    #[tokio::test]
    async fn published_split_route_already_owns_the_first_uploads_parent_id() {
        let registry = TransportRegistry::new(
            Store::connect("sqlite::memory:").await.unwrap(),
            Arc::new(NoProvider),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let first = TransportParent {
            request_id: Some("parent".into()),
            tool_call_id: None,
        };
        let id = "split-child";
        let upload = registry.get_or_create_for_append(id, Some(&first)).unwrap();
        // Observe the route before bidi::append gets to enqueue sequence zero.
        let TransportRoute::Local(generation) = registry.wait_route(id).await.unwrap() else {
            panic!("expected a local route");
        };
        let subscriber = registry.local_at(id, generation).unwrap();
        assert!(subscriber
            .bind_subscription(TransportParent {
                request_id: Some("other".into()),
                tool_call_id: Some("wrong-task".into()),
            })
            .await
            .is_err());
        assert_eq!(upload.parent(), Some(first));
        registry.shutdown().await;
    }

    #[tokio::test]
    async fn upstream_stream_can_rejoin_after_dropping_during_upload() {
        let registry = TransportRegistry::new(
            Store::connect("sqlite::memory:").await.unwrap(),
            Arc::new(NoProvider),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let id = "official-reconnect";
        let generation = registry.mark_upstream(id).unwrap();
        registry.subscribe_upstream(id, generation).unwrap();
        registry.unsubscribe_upstream(id, generation, None);
        assert_eq!(
            registry.route(id),
            Some(TransportRoute::Upstream(generation))
        );

        registry.accept_upstream(id, generation, APPEND_WAIT);
        registry.subscribe_upstream(id, generation).unwrap();
        registry.unsubscribe_upstream(id, generation, None);
        assert!(!registry.upstream(id));
        registry.shutdown().await;
    }

    #[tokio::test]
    async fn an_upload_retry_outlives_the_first_stream_after_initial_failure() {
        let registry = TransportRegistry::new(
            Store::connect("sqlite::memory:").await.unwrap(),
            Arc::new(NoProvider),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let id = "official-upload-retry";
        let first = registry.mark_upstream(id).unwrap();
        registry.subscribe_upstream(id, first).unwrap();
        registry.reject_upstream(id, first);
        let retry = registry.mark_upstream(id).unwrap();
        assert_eq!(retry, first);
        registry.unsubscribe_upstream(id, first, None);
        assert!(registry.upstream(id));
        registry.accept_upstream(id, retry, APPEND_WAIT);
        registry.subscribe_upstream(id, retry).unwrap();
        registry.unsubscribe_upstream(id, retry, None);
        assert!(!registry.upstream(id));
        registry.shutdown().await;
    }
}
