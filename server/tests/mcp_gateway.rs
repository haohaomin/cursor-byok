//! Real loopback HTTP peers, temporary databases, no Cursor/account configuration.
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use axum::Router;
use cursor_server::{
    mcp::{self, Gateway},
    store::{McpSettingsInput, Store},
};
use rmcp::{
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    transport::{
        streamable_http_client::{
            StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
        },
        streamable_http_server::{
            session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
        },
    },
    ErrorData, RoleServer, ServerHandler, ServiceExt,
};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

struct Fixture {
    _dir: tempfile::TempDir,
    store: Store,
    url: String,
    token: String,
    stop: CancellationToken,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}
impl Fixture {
    async fn new(backends: Value) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            dir.path().join("test.db").display()
        ))
        .await
        .unwrap();
        store
            .set_mcp_settings(
                serde_json::from_value(json!({"enabled":true,"backends":backends})).unwrap(),
            )
            .await
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let stop = CancellationToken::new();
        let router = mcp::router(Gateway::new(store.clone()), address, stop.clone());
        let shutdown = stop.clone();
        tokio::spawn(async move {
            axum::serve(listener, router)
                .with_graceful_shutdown(shutdown.cancelled_owned())
                .await
                .unwrap();
        });
        let url = format!("http://{address}");
        let config: Value = http()
            .get(format!("{url}/__byok-api__/api/mcp/config"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let token = config["mcpServers"]["cursor-byok-gateway"]["headers"]["Authorization"]
            .as_str()
            .unwrap()
            .strip_prefix("Bearer ")
            .unwrap()
            .to_owned();
        Self {
            _dir: dir,
            store,
            url,
            token,
            stop,
        }
    }
    async fn client(&self) -> rmcp::service::RunningService<rmcp::RoleClient, ()> {
        let mut config =
            StreamableHttpClientTransportConfig::with_uri(format!("{}/byok/mcp", self.url));
        config.auth_header = Some(self.token.clone());
        ().serve(StreamableHttpClientTransport::with_client(
            mcp_http::Client::builder().no_proxy().build().unwrap(),
            config,
        ))
        .await
        .unwrap()
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}
fn input(value: Value) -> McpSettingsInput {
    serde_json::from_value(value).unwrap()
}
fn backend(name: &str, url: &str) -> Value {
    json!({"name":name,"url":url,"enabled":true,"token":"backend-only"})
}

#[derive(Clone)]
struct Peer {
    name: &'static str,
    looping: bool,
    calls: Arc<AtomicUsize>,
    started: Arc<tokio::sync::Notify>,
    cancelled: Arc<AtomicUsize>,
}
struct DroppedCall(Arc<AtomicUsize>);
impl Drop for DroppedCall {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}
impl ServerHandler for Peer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(self.name, "1"))
    }
    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let cursor = request.and_then(|r| r.cursor);
        let name = if cursor.is_none() { "echo" } else { "second" };
        let mut result = ListToolsResult::with_all_items(vec![Tool::new(
            name,
            "test",
            json!({"type":"object"}).as_object().unwrap().clone(),
        )]);
        if cursor.is_none() || self.looping {
            result.next_cursor = Some("page2".into());
        }
        Ok(result)
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if request.name == "wait" {
            let _dropped = DroppedCall(self.cancelled.clone());
            self.started.notify_one();
            context.ct.cancelled().await;
        }
        if request.name == "large" {
            return Ok(CallToolResult::success(vec![ContentBlock::text(
                "x".repeat(4 * 1024 * 1024),
            )])
            .into());
        }
        let mut result = CallToolResult::success(vec![ContentBlock::text(self.name)]);
        result.structured_content = Some(json!({"server":self.name,"arguments":request.arguments}));
        result.is_error = Some(request.name == "fail");
        Ok(result.into())
    }
}

struct Backend {
    url: String,
    peer: Peer,
    stop: CancellationToken,
}
impl Drop for Backend {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}
impl Backend {
    async fn new(name: &'static str, looping: bool) -> Self {
        let peer = Peer {
            name,
            looping,
            calls: Arc::new(AtomicUsize::new(0)),
            started: Arc::new(tokio::sync::Notify::new()),
            cancelled: Arc::new(AtomicUsize::new(0)),
        };
        let stop = CancellationToken::new();
        let factory = peer.clone();
        let service = StreamableHttpService::new(
            move || Ok(factory.clone()),
            LocalSessionManager::default().into(),
            StreamableHttpServerConfig::default().with_cancellation_token(stop.clone()),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let shutdown = stop.clone();
        let auth = axum::middleware::from_fn(
            |request: axum::extract::Request, next: axum::middleware::Next| async move {
                use axum::response::IntoResponse;
                if request
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    != Some("Bearer backend-only")
                {
                    return axum::http::StatusCode::UNAUTHORIZED.into_response();
                }
                next.run(request).await
            },
        );
        tokio::spawn(async move {
            axum::serve(
                listener,
                Router::new().route_service("/mcp", service).layer(auth),
            )
            .with_graceful_shutdown(shutdown.cancelled_owned())
            .await
            .unwrap();
        });
        Self { url, peer, stop }
    }
}

#[tokio::test]
async fn gateway_requires_its_key_and_rejects_foreign_host_origin_and_duplicate_auth() {
    let f = Fixture::new(json!([])).await;
    let endpoint = format!("{}/byok/mcp", f.url);
    assert_eq!(http().get(&endpoint).send().await.unwrap().status(), 401);
    for (name, value) in [
        ("host", "foreign.example"),
        ("origin", "https://foreign.example"),
        ("origin", "null"),
    ] {
        let response = http()
            .get(&endpoint)
            .bearer_auth(&f.token)
            .header(name, value)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 403, "{name}={value}");
    }
    let response = http()
        .get(&endpoint)
        .bearer_auth(&f.token)
        .header("authorization", "Bearer second")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 401);
    let response = http()
        .get(format!("{}/__byok-api__/api/mcp/config", f.url))
        .header("origin", "https://foreign.example")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 403);
    let client = f.client().await;
    let tools = client.list_all_tools().await.unwrap();
    assert_eq!(
        tools.iter().map(|t| t.name.as_ref()).collect::<Vec<_>>(),
        ["list-all-tools", "call-tool"]
    );
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn aggregates_all_pages_and_routes_same_tool_names_without_losing_result_semantics() {
    let a = Backend::new("alpha", false).await;
    let b = Backend::new("beta", false).await;
    let f = Fixture::new(json!([backend("alpha", &a.url), backend("beta", &b.url)])).await;
    let client = f.client().await;
    let result = client
        .call_tool(CallToolRequestParams::new("list-all-tools"))
        .await
        .unwrap();
    let catalog: Value = serde_json::from_str(
        serde_json::to_value(result).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(catalog[0]["serverName"], "alpha");
    assert_eq!(catalog[1]["tools"].as_array().unwrap().len(), 2);
    let result = client
        .call_tool(
            CallToolRequestParams::new("call-tool").with_arguments(
                json!({"serverName":"beta","toolName":"fail","toolArgs":{"value":42}})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(true));
    assert_eq!(
        result.structured_content,
        Some(json!({"server":"beta","arguments":{"value":42}}))
    );
    assert_eq!(a.peer.calls.load(Ordering::SeqCst), 0);
    assert_eq!(b.peer.calls.load(Ordering::SeqCst), 1);
    let result = client
        .call_tool(
            CallToolRequestParams::new("call-tool").with_arguments(
                json!({"serverName":"Beta","toolName":"echo"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(true));
    assert_eq!(b.peer.calls.load(Ordering::SeqCst), 1);
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn repeated_cursor_is_reported_without_hiding_healthy_backends() {
    let bad = Backend::new("loop", true).await;
    let good = Backend::new("good", false).await;
    let f = Fixture::new(json!([
        backend("loop", &bad.url),
        backend("good", &good.url)
    ]))
    .await;
    let client = f.client().await;
    let result = client
        .call_tool(CallToolRequestParams::new("list-all-tools"))
        .await
        .unwrap();
    let value = serde_json::to_value(result).unwrap();
    let catalog: Value =
        serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
    assert!(catalog[0]["error"]
        .as_str()
        .unwrap()
        .contains("pagination cursor"));
    assert_eq!(catalog[1]["tools"].as_array().unwrap().len(), 2);
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn settings_are_atomic_write_only_and_revoke_old_gateway_key() {
    let f = Fixture::new(json!([{ "name":"local", "url":"http://127.0.0.1:9/mcp", "enabled":true, "token":"backend-secret" }])).await;
    let saved = f.store.mcp_settings().await.unwrap();
    let id = &saved.backends[0].id;
    let view = serde_json::to_string(&saved).unwrap();
    assert!(!view.contains("backend-secret"));
    assert!(!view.contains(&f.token));
    assert!(saved.backends[0].has_token);
    let backend = json!({"id":id,"name":"renamed","url":"http://127.0.0.1:9/mcp","enabled":false});
    let saved = f
        .store
        .set_mcp_settings(input(json!({"enabled":true,"backends":[backend.clone()]})))
        .await
        .unwrap();
    assert!(saved.backends[0].has_token);
    assert!(f
        .store
        .set_mcp_settings(input(
            json!({"enabled":false,"backends":[backend.clone(),backend.clone()]})
        ))
        .await
        .is_err());
    assert!(f.store.mcp_settings().await.unwrap().enabled);
    let mut changed_url = backend.clone();
    changed_url["url"] = json!("https://new.example/mcp");
    assert!(f
        .store
        .set_mcp_settings(input(
            json!({"enabled":true,"backends":[changed_url.clone()]})
        ))
        .await
        .is_err());
    changed_url["token"] = json!("");
    let cleared = f
        .store
        .set_mcp_settings(input(
            json!({"enabled":true,"rotate_token":true,"backends":[changed_url]}),
        ))
        .await
        .unwrap();
    assert!(!cleared.backends[0].has_token);
    assert_eq!(
        http()
            .get(format!("{}/byok/mcp", f.url))
            .bearer_auth(&f.token)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
}

#[tokio::test]
async fn cancelling_one_call_releases_backend_and_does_not_repeat_it() {
    let b = Backend::new("waiting", false).await;
    let f = Fixture::new(json!([backend("waiting", &b.url)])).await;
    let client = f.client().await;
    let peer = client.peer().clone();
    let call = tokio::spawn(async move {
        peer.call_tool(
            CallToolRequestParams::new("call-tool").with_arguments(
                json!({"serverName":"waiting","toolName":"wait"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(3), b.peer.started.notified())
        .await
        .unwrap();
    call.abort();
    let _ = call.await;
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while b.peer.cancelled.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("backend call must stop after caller cancellation");
    assert_eq!(b.peer.calls.load(Ordering::SeqCst), 1);
    let result = client
        .call_tool(
            CallToolRequestParams::new("call-tool").with_arguments(
                json!({"serverName":"waiting","toolName":"echo"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    assert_ne!(result.is_error, Some(true));
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn oversized_backend_results_are_rejected_and_connection_testing_never_calls_tools() {
    let b = Backend::new("bounded", false).await;
    let f = Fixture::new(json!([backend("bounded", &b.url)])).await;
    let result: Value = http()
        .post(format!("{}/__byok-api__/api/mcp/test", f.url))
        .json(&backend("draft", &b.url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(result["tools"].as_array().unwrap().len(), 2);
    assert_eq!(b.peer.calls.load(Ordering::SeqCst), 0);
    let client = f.client().await;
    let result = client
        .call_tool(
            CallToolRequestParams::new("call-tool").with_arguments(
                json!({"serverName":"bounded","toolName":"large"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
        )
        .await
        .unwrap();
    assert_eq!(result.is_error, Some(true));
    assert!(serde_json::to_vec(&result).unwrap().len() < 1024);
    assert_eq!(b.peer.calls.load(Ordering::SeqCst), 1);
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn modern_discovery_works_and_gateway_does_not_recurse_into_its_listener() {
    use rmcp::{
        model::{ClientConfig, ProtocolVersion},
        ClientLifecycleMode, ClientServiceExt,
    };
    let f = Fixture::new(json!([])).await;
    let mut config = StreamableHttpClientTransportConfig::with_uri(format!("{}/byok/mcp", f.url));
    config.auth_header = Some(f.token.clone());
    let client = ClientConfig::default()
        .serve_with_lifecycle(
            StreamableHttpClientTransport::with_client(
                mcp_http::Client::builder().no_proxy().build().unwrap(),
                config,
            ),
            ClientLifecycleMode::Discover {
                preferred_versions: vec![ProtocolVersion::V_2026_07_28],
            },
        )
        .await
        .unwrap();
    assert_eq!(client.list_all_tools().await.unwrap().len(), 2);
    let url = format!("{}/byok/mcp", f.url).replace("127.0.0.1", "localhost");
    let result: Value = http()
        .post(format!("{}/__byok-api__/api/mcp/test", f.url))
        .json(&backend("self", &url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(result["error"].as_str().unwrap().contains("own listener"));
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn inbound_body_limit_and_disable_apply_before_dispatch_and_settings_survive_reopen() {
    let f = Fixture::new(json!([])).await;
    let response = http()
        .post(format!("{}/byok/mcp", f.url))
        .bearer_auth(&f.token)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .body(" ".repeat(1024 * 1024 + 1))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 413);
    let client = f.client().await;
    assert_eq!(client.list_all_tools().await.unwrap().len(), 2);
    let saved = f
        .store
        .set_mcp_settings(input(
            json!({"enabled":false,"backends":[backend("one", "http://127.0.0.1:9/mcp")]}),
        ))
        .await
        .unwrap();
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        f._dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.mcp_settings().await.unwrap()).unwrap(),
        serde_json::to_value(saved).unwrap()
    );
    assert_eq!(
        http()
            .get(format!("{}/byok/mcp", f.url))
            .bearer_auth(&f.token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let duplicate = input(
        json!({"enabled":true,"backends":[backend("same", "https://a.example/mcp"), backend("SAME", "https://b.example/mcp")]}),
    );
    assert!(f.store.set_mcp_settings(duplicate).await.is_err());
    assert!(!f.store.mcp_settings().await.unwrap().enabled);
    let export = http()
        .get(format!("{}/__byok-api__/api/mcp/config", f.url))
        .send()
        .await
        .unwrap();
    assert_eq!(export.headers()["cache-control"], "no-store");
    client.cancel().await.unwrap();
}
