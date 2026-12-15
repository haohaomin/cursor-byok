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
    harness: CursorHarness,
    store: Store,
    plugins: PluginRegistry,
    plugin_install_authorizer: control::PluginInstallAuthorizer,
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
        let prompts_dir = crate::config::compaction_prompts_dir()?;
        match crate::compaction_presets::ensure_prompt_folder(&prompts_dir) {
            Ok(()) => tracing::info!(
                directory = %prompts_dir.display(),
                "compaction prompts folder ready"
            ),
            Err(error) => tracing::warn!(
                %error,
                directory = %prompts_dir.display(),
                "failed to prepare compaction prompts folder"
            ),
        }
        let compiler = PromptCompiler::with_compaction_prompts_dir(assets, prompts_dir.clone());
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
        );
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
        )?
        .with_compaction_prompts_dir(prompts_dir);
        let harness = control.cursor_harness().clone();
        let plugin_install_authorizer = control.plugin_install_authorizer();
        let router = api::router(registry.clone(), clients)?.merge(byok);
        let control_router = match &config.console {
            Some(ConsoleSource::Directory(directory)) => control::web_router(control, directory),
            Some(ConsoleSource::Proxy(target)) => {
                control::proxy_web_router(control, target.clone())
            }
            None => control::api_router(control),
        };
        Ok(Self {
            router,
            control_router,
            registry,
            harness,
            store,
            plugin_install_authorizer,
            plugins,
            config,
        })
    }

    pub fn plugin_install_authorizer(&self) -> control::PluginInstallAuthorizer {
        self.plugin_install_authorizer.clone()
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
        self.harness.clone()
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
        let automation_stop = shutdown.child_token();
        let _automation_guard = automation_stop.clone().drop_guard();
        let automations = tokio::spawn(self.plugins.run_automations(automation_stop.clone()));
        self.harness.set_backend_addr(address);
        tracing::info!(%address, "cursor server listening");
        let registry = self.registry;
        let harness = self.harness;
        let graceful = shutdown.clone();
        let control = self.control_router.merge(crate::mcp::router(
            crate::mcp::Gateway::new(self.store.clone()),
            address,
            shutdown.child_token(),
        ));
        let router = router_for_listener(self.router, control, address);
        let server = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                graceful.cancelled().await;
            })
            .into_future();
        tokio::pin!(server);

        tokio::select! {
            result = &mut server => {
                if let Err(error) = harness.disable().await {
                    tracing::warn!(%error, "failed to disable Cursor harness after server stop");
                }
                result?
            },
            () = shutdown.cancelled() => {
                if let Err(error) = harness.disable().await {
                    tracing::warn!(%error, "failed to disable Cursor harness during shutdown");
                }
                registry.shutdown().await;
                match tokio::time::timeout(Duration::from_secs(10), &mut server).await {
                    Ok(result) => result?,
                    Err(_) => tracing::warn!("graceful shutdown timed out; forcing server close"),
                }
            }
        }
        automation_stop.cancel();
        let _ = automations.await;
        Ok(())
    }
}

// Management APIs have no remote authentication. Decide from the actual bound
// listener, including listeners supplied by the desktop shell via serve_on.
fn router_for_listener(
    router: axum::Router,
    control_router: axum::Router,
    address: SocketAddr,
) -> axum::Router {
    if address.ip().is_loopback() {
        router.merge(control_router)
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
