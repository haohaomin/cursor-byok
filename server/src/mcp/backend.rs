//! Bounded SDK client operations; never forward inbound headers to a backend.
use std::{collections::HashSet, future::Future, time::Duration};

use rmcp::{
    model::{
        CallToolRequest, CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig,
        ClientRequest, Implementation, ListToolsRequest, PaginatedRequestParams, ProtocolVersion,
        ServerResult, Tool,
    },
    service::{PeerRequestOptions, RunningService, ServiceError},
    transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    },
    ClientLifecycleMode, ClientServiceExt, Peer, RoleClient,
};
use serde::Serialize;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::{Gateway, CALL_TIMEOUT, LIST_TIMEOUT, MAX_RESULT_BYTES};
use crate::{
    store::{mcp_loopback_url, resolve_backend, McpBackend, McpBackendInput},
    Error, Result,
};

#[derive(Serialize)]
pub struct BackendTools {
    #[serde(rename = "serverName")]
    pub server_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Tool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn failure(message: &str) -> Error {
    Error::Provider(message.into())
}

async fn bounded<T>(
    cancel: &CancellationToken,
    deadline: Instant,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        _ = tokio::time::sleep_until(deadline) => Err(failure("MCP backend operation timed out; no tool call was retried")),
        result = work => result,
    }
}

async fn request(
    peer: &Peer<RoleClient>,
    backend: &str,
    operation: &str,
    params: ClientRequest,
    cancel: &CancellationToken,
    deadline: Instant,
) -> Result<ServerResult> {
    let mut handle = bounded(cancel, deadline, async {
        peer.send_cancellable_request(params, PeerRequestOptions::no_options())
            .await
            .map_err(|error| super::diagnostics::failure(backend, operation, &error))
    })
    .await?;
    let result = bounded(cancel, deadline, async {
        (&mut handle.rx)
            .await
            .unwrap_or(Err(ServiceError::TransportClosed))
            .map_err(|error| super::diagnostics::failure(backend, operation, &error))
    })
    .await;
    if result.is_err() && (cancel.is_cancelled() || Instant::now() >= deadline) {
        // Dropping rmcp's high-level request sends cancellation asynchronously.
        // Await this control POST before closing its transport and deleting the session.
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            handle.cancel(Some("Gateway request ended".into())),
        )
        .await;
    }
    result
}

fn call_result(result: ServerResult) -> Result<CallToolResult> {
    match result {
        ServerResult::CallToolResult(result) => Ok(result),
        // rmcp's untagged ServerResult decodes contentless tools/call replies as
        // these variants; preserve their metadata and complete discriminator.
        ServerResult::EmptyResult(_) | ServerResult::TaskAckResult(_) => Ok(serde_json::from_value(serde_json::to_value(result)?)?),
        ServerResult::CustomResult(value) if value.0.as_object().is_some_and(|object| object.len() == 1 && object.contains_key("_meta")) => Ok(serde_json::from_value(value.0)?),
        _ => Err(failure("Unexpected MCP tools/call response; asynchronous tasks and input requests are not supported")),
    }
}

impl Gateway {
    pub(crate) async fn validate_backend_target(&self, raw: &str) -> Result<()> {
        let url = url::Url::parse(raw.trim())
            .map_err(|_| Error::Config("Invalid MCP backend URL".into()))?;
        let Some(address) = self
            .address
            .filter(|address| url.port_or_known_default() == Some(address.port()))
        else {
            return Ok(());
        };
        let is_self = if mcp_loopback_url(&url) {
            true
        } else if let Some(url::Host::Domain(host)) = url.host() {
            let addresses = tokio::time::timeout(
                Duration::from_secs(3),
                tokio::net::lookup_host((host, address.port())),
            )
            .await
            .map_err(|_| Error::Config("MCP backend DNS resolution timed out".into()))?
            .map_err(|_| Error::Config("MCP backend DNS resolution failed".into()))?;
            addresses
                .into_iter()
                .any(|target| target.ip().to_canonical().is_loopback())
        } else {
            false
        };
        if is_self {
            return Err(Error::Config(
                "The MCP gateway cannot use its own listener as a backend".into(),
            ));
        }
        Ok(())
    }

    async fn connect(
        &self,
        backend: &McpBackend,
    ) -> Result<RunningService<RoleClient, ClientConfig>> {
        let proxy = self.store.proxy_settings_secret().await?;
        let mut builder = mcp_http::Client::builder()
            .tls_backend_native()
            .connect_timeout(Duration::from_secs(20))
            .timeout(CALL_TIMEOUT)
            .redirect(mcp_http::redirect::Policy::none());
        let url = url::Url::parse(&backend.url).map_err(|_| failure("Invalid MCP backend URL"))?;
        self.validate_backend_target(&backend.url).await?;
        let local = mcp_loopback_url(&url);
        // A local MCP server must not be sent through a system or custom proxy.
        if local {
            builder = builder.no_proxy();
        } else if proxy.mode.is_custom() {
            let mut outbound = mcp_http::Proxy::all(&proxy.address)
                .map_err(|_| failure("Invalid outbound MCP proxy"))?;
            if proxy.auth_enabled {
                outbound = outbound.basic_auth(&proxy.username, &proxy.password);
            }
            builder = builder.proxy(outbound);
        }
        let client = builder
            .build()
            .map_err(|_| failure("Could not create MCP HTTP client"))?;
        let mut config = StreamableHttpClientTransportConfig::with_uri(backend.url.clone());
        config.auth_header = (!backend.token.is_empty()).then(|| backend.token.clone());
        config.max_sse_event_size = MAX_RESULT_BYTES;
        config.max_json_response_size = MAX_RESULT_BYTES;
        config.max_error_response_size = 1024;
        config.max_concurrent_requests = 1;
        // Do not replay a side-effecting call after losing its backend session.
        config.reinit_on_expired_session = false;
        let transport = StreamableHttpClientTransport::with_client(client, config);
        let info = ClientConfig::new(
            ClientCapabilities::default(),
            Implementation::new("cursor-byok-mcp-gateway", env!("CARGO_PKG_VERSION")),
        );
        tokio::time::timeout(
            Duration::from_secs(20),
            info.serve_with_lifecycle(
                transport,
                ClientLifecycleMode::Auto {
                    preferred_versions: vec![ProtocolVersion::V_2026_07_28],
                    legacy_version: Some(ProtocolVersion::V_2025_11_25),
                },
            ),
        )
        .await
        .map_err(|_| failure("MCP backend initialization timed out"))?
        .map_err(|error| super::diagnostics::failure(&backend.name, "initialization", &error))
    }

    async fn list_backend(
        &self,
        backend: &McpBackend,
        cancel: &CancellationToken,
    ) -> Result<Vec<Tool>> {
        let deadline = Instant::now() + LIST_TIMEOUT;
        let _permit = bounded(cancel, deadline, async {
            self.operations
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| failure("MCP gateway stopped"))
        })
        .await?;
        let mut client = bounded(cancel, deadline, self.connect(backend)).await?;
        let work = async {
            let mut tools = Vec::new();
            let mut cursors = HashSet::new();
            let mut names = HashSet::new();
            let mut cursor = None;
            let mut bytes = 0;
            for _ in 0..64 {
                let page = request(
                    client.peer(),
                    &backend.name,
                    "tools/list",
                    ClientRequest::ListToolsRequest(ListToolsRequest::with_param(
                        PaginatedRequestParams::default().with_cursor(cursor),
                    )),
                    cancel,
                    deadline,
                )
                .await?;
                let ServerResult::ListToolsResult(page) = page else {
                    return Err(failure("Unexpected MCP tools/list response"));
                };
                bytes += serde_json::to_vec(&page)?.len();
                if bytes > MAX_RESULT_BYTES || tools.len() + page.tools.len() > 2048 {
                    return Err(failure(
                        "MCP tool catalog exceeds the 4 MiB / 2048 tool limit",
                    ));
                }
                for tool in page.tools {
                    if !names.insert(tool.name.clone()) {
                        return Err(failure("MCP backend returned duplicate tool names"));
                    }
                    tools.push(tool);
                }
                cursor = page.next_cursor;
                let Some(next) = cursor.as_ref() else {
                    return Ok(tools);
                };
                if !cursors.insert(next.clone()) {
                    return Err(failure("MCP backend repeated a pagination cursor"));
                }
            }
            Err(failure("MCP tool catalog exceeds 64 pages"))
        };
        let result = work.await;
        let _ = client.close_with_timeout(Duration::from_secs(2)).await;
        result
    }

    pub(crate) async fn catalog(
        &self,
        backend: McpBackend,
        cancel: CancellationToken,
    ) -> BackendTools {
        // Keep ownership of cleanup even if a catalog is dropped by its caller.
        let cancel = cancel.child_token();
        let _on_drop = cancel.clone().drop_guard();
        let gateway = self.clone();
        let server_name = backend.name.clone();
        let result = tokio::spawn(async move { gateway.list_backend(&backend, &cancel).await })
            .await
            .unwrap_or_else(|_| Err(failure("MCP backend operation stopped")));
        match result {
            Ok(tools) => BackendTools {
                server_name,
                tools: Some(tools),
                error: None,
            },
            Err(error) => BackendTools {
                server_name,
                tools: None,
                error: Some(error.to_string()),
            },
        }
    }

    pub(crate) async fn call_backend(
        &self,
        backend: McpBackend,
        params: CallToolRequestParams,
        cancel: CancellationToken,
    ) -> Result<CallToolResult> {
        let cancel = cancel.child_token();
        let _on_drop = cancel.clone().drop_guard();
        let gateway = self.clone();
        tokio::spawn(async move { gateway.call_owned(backend, params, cancel).await })
            .await
            .unwrap_or_else(|_| Err(failure("MCP backend operation stopped")))
    }

    async fn call_owned(
        &self,
        backend: McpBackend,
        params: CallToolRequestParams,
        cancel: CancellationToken,
    ) -> Result<CallToolResult> {
        let deadline = Instant::now() + CALL_TIMEOUT;
        let _permit = bounded(&cancel, deadline, async {
            self.operations
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| failure("MCP gateway stopped"))
        })
        .await?;
        let mut client = bounded(&cancel, deadline, self.connect(&backend)).await?;
        let result = request(
            client.peer(),
            &backend.name,
            "tools/call",
            ClientRequest::CallToolRequest(CallToolRequest::new(params)),
            &cancel,
            deadline,
        )
        .await;
        let _ = client.close_with_timeout(Duration::from_secs(2)).await;
        let result = call_result(result?)?;
        if serde_json::to_vec(&result)?.len() > MAX_RESULT_BYTES {
            return Err(failure("MCP tool result exceeds 4 MiB"));
        }
        Ok(result)
    }

    pub async fn test_backend(&self, input: McpBackendInput) -> Result<BackendTools> {
        let config = self.store.mcp_config().await?;
        let backend = resolve_backend(input, &config.backends)?;
        Ok(self.catalog(backend, CancellationToken::new()).await)
    }
}
