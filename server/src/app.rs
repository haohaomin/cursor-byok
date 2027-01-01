//! Assembles server dependencies and starts the application services.
use std::{future::IntoFuture, net::SocketAddr, time::Duration};

use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

use crate::{
    api,
    config::{Config, ConsoleSource},
    control,
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        transport::TransportRegistry,
    },
    local_app::CursorHarness,
    plugin::{PluginRegistry, PluginRuntime},
    provider::ProviderRouter,
    search::WebCache,
    store::Store,
    Result,
};

pub struct App {
    config: Config,
    router: axum::Router,
    control_router: axum::Router,
    registry: TransportRegistry,
    control: control::ControlService,
    external_stop: CancellationToken,
    store: Store,
    plugins: PluginRegistry,
}

impl App {
    pub async fn new(mut config: Config) -> Result<Self> {
        let store = Store::connect(&config.database_url).await?;
        if config.use_persisted_ports {
            config
                .listen_addr
                .set_port(store.port_settings().await?.service_port);
        }
        let assets = PromptAssets::embedded()?;
        let prompts = crate::config::compaction::directory()?;
        if let Err(error) = crate::config::compaction::prepare(&prompts) {
            tracing::warn!(%error, "failed to prepare compaction prompt files");
        }
        let compiler = PromptCompiler::with_compaction_prompts_dir(assets, prompts);
        let plugin_runtime = PluginRuntime::managed()?;
        let clients = crate::network::NetworkClients::new(store.clone());
        let plugins = PluginRegistry::managed(
            store.clone(),
            clients.clone(),
            plugin_runtime.clone(),
            config.app_version.clone(),
        )?;
        let provider = std::sync::Arc::new(ProviderRouter::new(
            store.clone(),
            plugins.clone(),
            clients.clone(),
            config.provider_request_timeout,
            config.provider_stream_idle_timeout,
        ));
        let external_stop = CancellationToken::new();
        let byok = api::byok::router(
            store.clone(),
            plugins.clone(),
            provider.clone(),
            Some(api::byok::NativeForwarder::new(
                store.clone(),
                clients.clone(),
                config.provider_request_timeout,
                config.provider_stream_idle_timeout,
            )),
            external_stop.clone(),
        )
        .layer(axum::middleware::map_request_with_state(
            external_stop.clone(),
            interruptible_upload,
        ));
        let registry = TransportRegistry::with_plugins(
            store.clone(),
            provider.clone(),
            compiler,
            WebCache::managed()?,
            plugins.clone(),
            crate::config::managed_data_dir()?.join("rules"),
        );
        let control = control::ControlService::new(
            store.clone(),
            provider,
            plugin_runtime,
            plugins.clone(),
            clients.clone(),
        )?;
        let router = api::router(registry.clone(), clients)?.merge(byok);
        let control_router = match &config.console {
            Some(ConsoleSource::Directory(directory)) => {
                control::web_router(control.clone(), directory)
            }
            Some(ConsoleSource::Proxy(target)) => {
                control::proxy_web_router(control.clone(), target.clone())
            }
            None => control::api_router(control.clone()),
        }
        .layer(axum::Extension(registry.conversations().clone()));
        Ok(Self {
            router,
            control_router,
            registry,
            control,
            external_stop,
            store,
            plugins,
            config,
        })
    }

    pub fn plugin_install_authorizer(&self) -> control::PluginInstallAuthorizer {
        self.control.plugin_install_authorizer()
    }

    /// Adds desktop management routes and frontend assets to the local interface.
    pub fn merge_control_router(mut self, router: axum::Router) -> Self {
        self.control_router = self.control_router.merge(router);
        self
    }

    pub async fn bind(&self) -> Result<TcpListener> {
        let requested = self.config.listen_addr;
        let listener = bind_service_listener(requested, self.config.use_persisted_ports).await?;
        if self.config.use_persisted_ports {
            self.store
                .set_service_port(listener.local_addr()?.port())
                .await?;
        }
        Ok(listener)
    }

    pub fn harness(&self) -> CursorHarness {
        self.control.cursor_harness().clone()
    }

    pub fn store(&self) -> Store {
        self.store.clone()
    }

    pub async fn serve(self) -> Result<()> {
        let listener = self.bind().await?;
        let shutdown = CancellationToken::new();
        let signal_shutdown = shutdown.clone();
        let running = self.serve_on(listener, shutdown);
        tokio::pin!(running);
        tokio::select! {
            result = &mut running => result,
            () = shutdown_signal() => {
                tracing::info!("shutdown signal received; cancelling active runs");
                signal_shutdown.cancel();
                running.await
            }
        }
    }

    pub async fn serve_on(self, listener: TcpListener, shutdown: CancellationToken) -> Result<()> {
        let address = listener.local_addr()?;
        let _database = self.store.keep_database_open().await?;
        let automation_stop = shutdown.child_token();
        let _automation_guard = automation_stop.clone().drop_guard();
        let automations = tokio::spawn(self.plugins.run_automations(automation_stop.clone()));
        let harness = self.control.cursor_harness();
        harness.set_backend_addr(address);
        tracing::info!(%address, "cursor server listening");
        let registry = self.registry;
        let graceful = shutdown.clone();
        let control = self.control_router.merge(crate::mcp::router(
            crate::mcp::Gateway::new(self.store.clone()),
            address,
            shutdown.child_token(),
        ));
        let router = router_for_listener(self.router, control, address, shutdown.clone());
        let server = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                graceful.cancelled().await;
            })
            .into_future();
        tokio::pin!(server);

        let stopped = tokio::select! {
            result = &mut server => Some(result),
            () = shutdown.cancelled() => None,
        };
        self.external_stop.cancel();
        self.control.stop_model_checks();
        if let Err(error) = harness.shutdown().await {
            tracing::warn!(%error, "failed to disable Cursor harness during shutdown");
        }
        // The HTTP listener can stop first when only split uploads remain.
        // Close their transports before draining the last trace events.
        registry.shutdown().await;
        let result = match stopped {
            Some(result) => result,
            None => tokio::time::timeout(Duration::from_secs(10), &mut server)
                .await
                .unwrap_or_else(|_| {
                    tracing::warn!("graceful shutdown timed out; forcing server close");
                    Ok(())
                }),
        };
        let flush = async {
            tokio::join!(
                registry.shutdown_traces(),
                self.store.writes.drain_call_finishes()
            );
        };
        if tokio::time::timeout(Duration::from_secs(2), flush)
            .await
            .is_err()
        {
            tracing::warn!("timed out flushing Cursor traces and model calls");
        }
        automation_stop.cancel();
        let _ = automations.await;
        result?;
        Ok(())
    }
}

// Management APIs have no remote authentication. Decide from the actual bound
// listener, including listeners supplied by the desktop shell via serve_on.
fn router_for_listener(
    router: axum::Router,
    control_router: axum::Router,
    address: SocketAddr,
    shutdown: CancellationToken,
) -> axum::Router {
    // A saved TAB target can become this listener after a port change.
    let router = router.layer(axum::Extension(address));
    if address.ip().is_loopback() {
        router.merge(
            control_router.layer(axum::middleware::map_request_with_state(
                shutdown,
                interruptible_upload,
            )),
        )
    } else {
        tracing::warn!(%address, "control API and console disabled on a non-loopback listener");
        // Reserve both namespaces so management requests cannot reach the Cursor proxy.
        router
            .route("/byok/mcp", axum::routing::any(control_unavailable))
            .route("/byok/mcp/{*path}", axum::routing::any(control_unavailable))
            .route("/byok/app/v1", axum::routing::any(control_unavailable))
            .route("/byok/app/v1/", axum::routing::any(control_unavailable))
            .route(
                "/byok/app/v1/{*path}",
                axum::routing::any(control_unavailable),
            )
            .route("/__byok-api__", axum::routing::any(control_unavailable))
            .route("/__byok-api__/", axum::routing::any(control_unavailable))
            .route(
                "/__byok-api__/{*path}",
                axum::routing::any(control_unavailable),
            )
    }
}

// Stop waiting for unfinished external and control uploads on quit without cancelling
// handlers that have already started saving settings. An unfinished upload can
// already contain valid JSON, so report an error instead of EOF on a missing frame.
async fn interruptible_upload(
    axum::extract::State(shutdown): axum::extract::State<CancellationToken>,
    request: axum::extract::Request,
) -> axum::extract::Request {
    use axum::body::{Body, HttpBody};
    use http_body_util::{BodyExt, StreamBody};

    request.map(|mut body| {
        if body.is_end_stream() {
            return body;
        }
        Body::new(StreamBody::new(async_stream::stream! {
            loop {
                tokio::select! {
                    biased;
                    frame = body.frame() => match frame {
                        Some(frame) => yield frame,
                        None => break,
                    },
                    () = shutdown.cancelled() => {
                        yield Err(axum::Error::new("server shut down during upload"));
                        break;
                    }
                }
            }
        }))
    })
}

async fn control_unavailable() -> axum::http::StatusCode {
    axum::http::StatusCode::FORBIDDEN
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;

async fn bind_service_listener(
    requested: SocketAddr,
    allow_random_fallback: bool,
) -> Result<TcpListener> {
    match TcpListener::bind(requested).await {
        Ok(listener) => Ok(listener),
        Err(error) if allow_random_fallback && requested.port() != 0 => {
            tracing::warn!(%requested, %error, "configured service port unavailable; selecting a random port");
            Ok(TcpListener::bind(SocketAddr::new(requested.ip(), 0)).await?)
        }
        Err(error) => Err(error.into()),
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = terminate => {} }
}
