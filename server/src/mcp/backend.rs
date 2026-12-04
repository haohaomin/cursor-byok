//! Bounded SDK client operations; never forward inbound headers to a backend.
use std::{collections::HashSet, time::Duration};

use rmcp::{
    model::{
        CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig, Implementation,
        PaginatedRequestParams, ProtocolVersion, Tool,
    },
    service::RunningService,
    transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    },
    ClientLifecycleMode, ClientServiceExt, RoleClient,
};
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::{Gateway, CALL_TIMEOUT, LIST_TIMEOUT, MAX_RESULT_BYTES};
use crate::{
    store::{resolve_backend, McpBackend, McpBackendInput},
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

impl Gateway {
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
        let local = match url.host() {
            Some(url::Host::Domain(name)) => {
                name.trim_end_matches('.').eq_ignore_ascii_case("localhost")
            }
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        };
        if local
            && self
                .address
                .is_some_and(|address| url.port_or_known_default() == Some(address.port()))
        {
            return Err(failure(
                "The MCP gateway cannot use its own listener as a backend",
            ));
        }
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
        tokio::time::timeout(Duration::from_secs(20), info.serve_with_lifecycle(transport, ClientLifecycleMode::Auto { preferred_versions: vec![ProtocolVersion::V_2026_07_28], legacy_version: Some(ProtocolVersion::V_2025_11_25) })).await
            .map_err(|_| failure("MCP backend initialization timed out"))?
            .map_err(|_| failure("MCP backend initialization failed; check URL, authentication and Streamable HTTP support"))
    }

    async fn list_backend(
        &self,
        backend: &McpBackend,
        cancel: &CancellationToken,
    ) -> Result<Vec<Tool>> {
        let _permit = self
            .operations
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| failure("MCP gateway stopped"))?;
        let mut client = self.connect(backend).await?;
        let work = async {
            let mut tools = Vec::new();
            let mut cursors = HashSet::new();
            let mut names = HashSet::new();
            let mut cursor = None;
            let mut bytes = 0;
            for _ in 0..64 {
                let page = client
                    .list_tools(Some(PaginatedRequestParams::default().with_cursor(cursor)))
                    .await
                    .map_err(|_| failure("MCP tools/list failed"))?;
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
        let result = tokio::select! {
            _ = cancel.cancelled() => Err(Error::Cancelled),
            result = tokio::time::timeout(LIST_TIMEOUT, work) => result.unwrap_or_else(|_| Err(failure("MCP tool listing timed out"))),
        };
        let _ = client.close_with_timeout(Duration::from_secs(2)).await;
        result
    }

    pub(crate) async fn catalog(
        &self,
        backend: McpBackend,
        cancel: CancellationToken,
    ) -> BackendTools {
        // Includes semaphore wait and initialization, not only tools/list.
        let result = tokio::select! {
            _ = cancel.cancelled() => Err(Error::Cancelled),
            result = tokio::time::timeout(LIST_TIMEOUT, self.list_backend(&backend, &cancel)) => result.unwrap_or_else(|_| Err(failure("MCP tool listing timed out"))),
        };
        match result {
            Ok(tools) => BackendTools {
                server_name: backend.name,
                tools: Some(tools),
                error: None,
            },
            Err(error) => BackendTools {
                server_name: backend.name,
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
        let work = async {
            let _permit = self
                .operations
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| failure("MCP gateway stopped"))?;
            let mut client = self.connect(&backend).await?;
            let result = tokio::select! {
                _ = cancel.cancelled() => Err(Error::Cancelled),
                result = client.call_tool(params) => result.map_err(|_| failure("MCP backend tool call failed; the call was not retried")),
            };
            let _ = client.close_with_timeout(Duration::from_secs(2)).await;
            let result = result?;
            if serde_json::to_vec(&result)?.len() > MAX_RESULT_BYTES {
                return Err(failure("MCP tool result exceeds 4 MiB"));
            }
            Ok(result)
        };
        tokio::select! {
            _ = cancel.cancelled() => Err(Error::Cancelled),
            result = tokio::time::timeout(CALL_TIMEOUT, work) => result.unwrap_or_else(|_| Err(failure("MCP tool call timed out; the call was not retried"))),
        }
    }

    pub async fn test_backend(&self, input: McpBackendInput) -> Result<BackendTools> {
        let config = self.store.mcp_config().await?;
        let backend = resolve_backend(input, &config.backends)?;
        Ok(self.catalog(backend, CancellationToken::new()).await)
    }
}
