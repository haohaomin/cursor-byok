//! Real management routes and SQLite; no provider, account or native operation runs.
mod alias_timing_settings;
mod channel_nullable;
mod commit_settings;
mod conversation_storage;
mod desktop_settings;
mod model_tests;

use std::{path::PathBuf, sync::Arc};

use axum::{
    body::{to_bytes, Body},
    http::{header, HeaderMap, Request, StatusCode},
    Router,
};
use base64::Engine as _;
use serde_json::{json, Value};
use sqlx::Connection;
use tower::ServiceExt;

use crate::{
    model::ModelInvocation,
    network::NetworkClients,
    plugin::PluginRegistry,
    provider::{Provider, ProviderStream},
    store::Store,
};

struct NoProvider;
impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("management tests must not call a model")
    }
}

#[tokio::test]
async fn local_details_follow_the_run_to_its_own_cursor_request() {
    use crate::model::{NewLlmCall, ProviderType};

    let fixture = fixture().await;
    let store = &fixture.store;
    store.set_detailed_logging(true).await.unwrap();
    let mut tx = store.pool().begin().await.unwrap();
    let head = Store::ensure_conversation_tx(&mut tx, &"one".into())
        .await
        .unwrap();
    tx.commit().await.unwrap();
    for (id, owner, route, detailed, visible) in [
        ("first", "one", "local_byok", true, true),
        ("other", "two", "local_byok", true, false),
        ("mixed", "one", "local_byok", true, false),
        ("official", "one", "cursor_official", true, false),
        ("disabled", "one", "local_byok", false, false),
    ] {
        let run = format!("execution-{id}");
        sqlx::query("INSERT INTO runs (run_id,cursor_request_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
            VALUES (?,?,'one',?,?,'root','completed',1,1)")
            .bind(&run).bind(id).bind(head.0).bind(head.0)
            .execute(store.pool()).await.unwrap();
        store
            .start_llm_call(&NewLlmCall {
                alias: None,
                call_id: id.into(),
                run_id: run.clone(),
                conversation_id: "one".into(),
                provider_call_index: 0,
                model_hash: "fixture".into(),
                provider_type: ProviderType::OpenAiChat,
                provider_url: "https://example.invalid".into(),
                request_type: ProviderType::OpenAiChat,
                request_url: "https://example.invalid".into(),
                model_id: "fixture".into(),
                display_name: "Fixture".into(),
                reasoning_effort: None,
                fast: false,
                message_count: 1,
                tool_count: 1,
                detailed,
            })
            .await
            .unwrap();
        store
            .start_cursor_trace_if_detailed(id, Some(owner), route, None)
            .await
            .unwrap();
        store
            .append_cursor_trace_request(
                id,
                "bidi_request",
                "cursor_client",
                id.as_bytes(),
                &json!({"conversation_id": if id == "mixed" {"two"} else {owner}}),
            )
            .await
            .unwrap();
        store.finish_cursor_trace(id, None).await.unwrap();
        let (status, detail) = fixture
            .get(
                &format!("/__byok-api__/api/llm-calls/{id}"),
                HeaderMap::new(),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        let trace = &detail["cursor_trace"];
        if visible {
            assert_eq!(trace["trace"]["request_id"], id);
            assert_eq!(trace["artifacts"][0]["data"], id);
        } else {
            assert!(trace.is_null(), "unexpected trace for {id}");
        }
    }
}

#[tokio::test]
async fn official_calls_preserve_requested_effort_and_fast_in_list_and_detail() {
    use crate::api::cursor::{proxy::CursorProxy, router_with_proxy};
    use crate::cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::proto::{agent::v1 as pb, aiserver::v1 as ai},
        services::knowledge::KnowledgeService,
        transport::TransportRegistry,
    };
    use prost::Message;
    let fixture = fixture().await;
    let store = &fixture.store;
    store.set_detailed_logging(true).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = CursorProxy::test_upstream(
        NetworkClients::new(store.clone()),
        listener.local_addr().unwrap(),
    );
    let peer = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new().fallback(|body: axum::body::Bytes| async move { body }),
        )
        .await
        .unwrap();
    });
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let router = router_with_proxy(
        registry.clone(),
        proxy,
        KnowledgeService::with_root(fixture._directory.path().join("rules")).unwrap(),
    );
    let warm = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::PrewarmRequest(
            pb::PrewarmRequest {
                requested_model: Some(pb::RequestedModel {
                    model_id: "warm-model".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    };
    let warm_request = warm.encode_to_vec();
    let warm = crate::cursor::protocol::connect::encode_message(&warm).unwrap();
    // Unsupported flags, oversized declarations and broken gzip are opaque
    // after routing. Observation must not reject or alter these uploads.
    for (id, suffix) in [
        ("opaque", [7, 0, 0, 0, 0]),
        ("oversized", [0, 4, 0, 0, 1]),
        ("broken-gzip", [1, 0, 0, 0, 0]),
    ] {
        let body = [warm.as_ref(), &suffix].concat();
        let request = Request::post("/agent.v1.AgentService/Run")
            .header("x-request-id", id)
            .header(header::CONTENT_TYPE, "application/connect+proto")
            .header("connect-content-encoding", "gzip")
            .body(Body::from(body.clone()))
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(to_bytes(response.into_body(), 65536).await.unwrap(), body);
    }
    for (id, parameters, effort, fast) in [
        (
            "explicit",
            vec![("effort", "high"), ("fast", "true")],
            json!("high"),
            json!(true),
        ),
        (
            "off",
            vec![("reasoning", "none"), ("fast", "false")],
            json!("none"),
            json!(false),
        ),
        ("absent", vec![], Value::Null, Value::Null),
        (
            "empty-alias",
            vec![("effort", "high"), ("reasoning", " "), ("fast", "false")],
            json!("high"),
            json!(false),
        ),
        (
            "fast-first-on",
            vec![
                ("reasoning", "low"),
                ("effort", "high"),
                ("fast", "true"),
                ("fast", "false"),
            ],
            json!("high"),
            json!(true),
        ),
        (
            "fast-first-off",
            vec![("fast", "false"), ("fast", "true")],
            Value::Null,
            json!(false),
        ),
        (
            "unknown",
            vec![("fast", "auto"), ("effort", "  ")],
            Value::Null,
            Value::Null,
        ),
    ] {
        let run = pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::RunRequest(
                pb::AgentRunRequest {
                    requested_model: Some(pb::RequestedModel {
                        model_id: "grok-4.6".into(),
                        parameters: parameters
                            .into_iter()
                            .map(|(id, value)| pb::requested_model::ModelParameterValue {
                                id: id.into(),
                                value: value.into(),
                            })
                            .collect(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )),
        };
        let split = |seq, data| {
            ai::BidiAppendRequest {
                request_id: Some(ai::BidiRequestId {
                    request_id: id.into(),
                }),
                append_seqno: seq,
                data_binary: data,
                ..Default::default()
            }
            .encode_to_vec()
        };
        // The first real Run selects a different model from the prewarm.
        let prewarmed = id == "empty-alias";
        if prewarmed {
            let body = split(0, warm_request.clone());
            let request = Request::post("/aiserver.v1.BidiService/BidiAppend")
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(body.clone()))
                .unwrap();
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(to_bytes(response.into_body(), 65536).await.unwrap(), body);
        }
        let split = split(i64::from(prewarmed), run.encode_to_vec());
        let duplex = if id == "explicit" {
            gzip_run_with_trailing_frame(run.encode_to_vec())
        } else if id == "empty-alias" {
            let heartbeat = pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ClientHeartbeat(
                    pb::ClientHeartbeat {},
                )),
            };
            let mut body = warm.to_vec();
            body.extend_from_slice(
                &crate::cursor::protocol::connect::encode_message(&heartbeat).unwrap(),
            );
            body.extend_from_slice(&gzip_run_with_trailing_frame(run.encode_to_vec()));
            body
        } else {
            crate::cursor::protocol::connect::encode_message(&run)
                .unwrap()
                .to_vec()
        };
        for (id, path, mime, body) in [
            (
                id.to_string(),
                "/aiserver.v1.BidiService/BidiAppend",
                "application/proto",
                split,
            ),
            (
                format!("duplex-{id}"),
                "/agent.v1.AgentService/Run",
                "application/connect+proto",
                duplex,
            ),
        ] {
            let mut request = Request::post(path)
                .header("x-request-id", &id)
                .header(header::CONTENT_TYPE, mime);
            if matches!(id.as_str(), "duplex-explicit" | "duplex-empty-alias") {
                request = request.header("connect-content-encoding", "gzip");
            }
            let response = router
                .clone()
                .oneshot(request.body(Body::from(body.clone())).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(to_bytes(response.into_body(), 65536).await.unwrap(), body);
            let direct = path.ends_with("/Run");
            let dropped = !direct && id == "explicit";
            if !direct {
                let subscribe = pb::BidiRequestId {
                    request_id: id.clone(),
                }
                .encode_to_vec();
                let open = || {
                    router.clone().oneshot(
                        Request::post("/agent.v1.AgentService/RunSSE")
                            .header(header::CONTENT_TYPE, "application/proto")
                            .body(Body::from(subscribe.clone()))
                            .unwrap(),
                    )
                };
                let first = if id == "off" {
                    Some(open().await.unwrap())
                } else {
                    None
                };
                let response = open().await.unwrap();
                assert_eq!(response.status(), StatusCode::OK);
                drop(first);
                if dropped {
                    drop(response);
                } else {
                    assert_eq!(
                        to_bytes(response.into_body(), 65536).await.unwrap(),
                        subscribe
                    );
                }
            }
            check_official_call(&fixture, &id, direct, dropped, &effort, &fast).await;
        }
    }
    let before = store.official_cursor_traces(100).await.unwrap();
    assert_eq!(before.len(), 14);
    store.clear_statistics_storage().await.unwrap();
    for trace in before {
        let id = &trace.request_id;
        assert!(store.cursor_trace_artifacts(id).await.unwrap().is_empty());
        check_official_call(
            &fixture,
            id,
            trace.duplex,
            trace.status == "error",
            &json!(trace.reasoning_effort),
            &json!(trace.fast),
        )
        .await;
    }
    store.clear_all_statistics_storage().await.unwrap();
    assert!(store.official_cursor_traces(100).await.unwrap().is_empty());

    registry.shutdown().await;
    peer.abort();
}

async fn check_official_call(
    fixture: &Fixture,
    id: &str,
    direct: bool,
    dropped: bool,
    effort: &Value,
    fast: &Value,
) {
    use std::time::Duration;
    let list = "/__byok-api__/api/llm-calls";
    let trace = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(trace) = fixture.store.cursor_trace(id).await.unwrap() {
                if trace.finished_at_ms.is_some() {
                    break trace;
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("missing trace for {id}"));
    if dropped {
        assert_eq!(trace.status, "error");
        assert_eq!(trace.response_bytes, 0);
    } else {
        assert_eq!(trace.status, "completed");
        assert!(trace.response_bytes > 0);
    }
    let call_id = format!("cursor:{id}");
    let (status, calls) = fixture.get(list, HeaderMap::new()).await;
    assert_eq!(status, StatusCode::OK);
    let row = calls
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["call_id"] == call_id)
        .unwrap();
    let (status, detail) = fixture
        .get(&format!("{list}/{call_id}"), HeaderMap::new())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row, &detail["call"]);
    assert_eq!(row["model_id"], "grok-4.6", "{id}");
    assert_eq!(row["display_name"], "grok-4.6", "{id}");
    assert_eq!(&row["reasoning_effort"], effort);
    assert_eq!(&row["fast"], fast);
    assert_eq!(
        row["request_type"],
        if direct {
            "cursor-run"
        } else {
            "cursor-run-sse"
        }
    );
    let endpoint = if direct { "Run" } else { "RunSSE" };
    assert_eq!(
        row["request_url"],
        format!("https://api2.cursor.sh/agent.v1.AgentService/{endpoint}")
    );
}

// Keep unknown protobuf fields, compression and a read-ahead frame intact.
fn gzip_run_with_trailing_frame(mut payload: Vec<u8>) -> Vec<u8> {
    use std::io::Write;
    payload.extend_from_slice(&[0xa0, 0x06, 0x01]);
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(&payload).unwrap();
    let data = gzip.finish().unwrap();
    let mut body = vec![1];
    body.extend_from_slice(&(data.len() as u32).to_be_bytes());
    body.extend_from_slice(&data);
    body.extend_from_slice(&[0, 0, 0, 0, 0]);
    body
}

#[tokio::test]
async fn provider_call_details_find_only_the_linked_cursor_trace() {
    use crate::{
        cursor::compile::execution_run_id,
        model::{
            ConversationId, ModelSpec, NewLlmCall, PreparedRun, PromptSpec, ProviderType,
            RunAction, RunId, RunKind,
        },
    };

    async fn claim_fixture_run(
        store: &Store,
        conversation: &ConversationId,
        request_id: &str,
    ) -> RunId {
        let base_checkpoint_id = store.ensure_conversation(conversation).await.unwrap();
        let run_id = execution_run_id(request_id);
        store
            .claim_run(&PreparedRun {
                run_id: run_id.clone(),
                cursor_request_id: Some(request_id.into()),
                conversation_id: conversation.clone(),
                kind: RunKind::Root,
                model: ModelSpec::new("fixture-model"),
                prompt: PromptSpec {
                    instructions: String::new(),
                    tools: Vec::new(),
                },
                initial_messages: Vec::new(),
                action: RunAction::Start,
                base_checkpoint_id,
            })
            .await
            .unwrap();
        run_id
    }

    let fixture = fixture().await;
    let store = &fixture.store;
    let conversation = ConversationId::new("fixture-conversation");
    store.set_detailed_logging(true).await.unwrap();
    for (request_id, trace_conversation, route) in [
        ("fixture-request", Some(conversation.as_str()), "local_byok"),
        ("fixture-prewarm", None, "local_byok"),
        ("fixture-unassigned", None, "local_byok"),
        (
            "fixture-other",
            Some("fixture-other-conversation"),
            "local_byok",
        ),
        (
            "fixture-official",
            Some(conversation.as_str()),
            "cursor_official",
        ),
    ] {
        assert!(store
            .start_cursor_trace_if_detailed(request_id, trace_conversation, route, None)
            .await
            .unwrap());
        store
            .append_cursor_trace_artifact(
                request_id,
                "bidi_request",
                "cursor_client",
                request_id.as_bytes(),
                &json!({"message_type":"run_request"}),
            )
            .await
            .unwrap();
    }

    claim_fixture_run(
        store,
        &ConversationId::new("fixture-earlier-conversation"),
        "fixture-unassigned",
    )
    .await;

    let root = "/__byok-api__/api/llm-calls";
    for (call_id, request_id, expected) in [
        ("first", Some("fixture-request"), Some("fixture-request")),
        ("resumed", Some("fixture-request"), Some("fixture-request")),
        (
            "prewarmed",
            Some("fixture-prewarm"),
            Some("fixture-prewarm"),
        ),
        ("no-trace", Some("fixture-not-recorded"), None),
        ("external", None, None),
        ("other-conversation", Some("fixture-other"), None),
        ("unassigned-trace", Some("fixture-unassigned"), None),
        ("official", Some("fixture-official"), None),
    ] {
        let run_id = if let Some(request_id) = request_id {
            claim_fixture_run(store, &conversation, request_id).await
        } else {
            RunId::new("external-api:fixture-call")
        };
        store
            .start_llm_call(&NewLlmCall {
                alias: None,
                call_id: call_id.into(),
                run_id: run_id.to_string(),
                conversation_id: conversation.to_string(),
                provider_call_index: 0,
                model_hash: "fixture-model".into(),
                provider_type: ProviderType::OpenAiResponses,
                provider_url: "https://example.invalid".into(),
                request_type: ProviderType::OpenAiResponses,
                request_url: "https://example.invalid".into(),
                model_id: "fixture-model".into(),
                display_name: "Fixture model".into(),
                reasoning_effort: None,
                fast: false,
                message_count: 1,
                tool_count: 0,
                detailed: true,
            })
            .await
            .unwrap();
        let (status, detail) = fixture
            .get(&format!("{root}/{call_id}"), HeaderMap::new())
            .await;
        assert_eq!(status, StatusCode::OK, "{call_id}: {detail}");
        assert_eq!(detail["call"]["run_id"], run_id.as_str());
        if let Some(request_id) = expected {
            assert_eq!(
                detail["cursor_trace"]["trace"]["request_id"], request_id,
                "{call_id}"
            );
            let artifacts = detail["cursor_trace"]["artifacts"].as_array().unwrap();
            assert_eq!(artifacts.len(), 1, "{call_id}");
            assert_eq!(artifacts[0]["data"], request_id, "{call_id}");
        } else {
            assert!(detail["cursor_trace"].is_null(), "{call_id}: {detail}");
        }
    }
    let (status, detail) = fixture
        .get(&format!("{root}/cursor:fixture-official"), HeaderMap::new())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        detail["cursor_trace"]["trace"]["request_id"],
        "fixture-official"
    );
}

#[tokio::test]
async fn model_groups_round_trip_through_management_routes_and_keep_api_authorization() {
    let fixture = fixture().await;
    let prefix = "/__byok-api__/api/aliases";
    let input = json!({
        "display_name":"工作模型", "enabled":true, "targets":[
            {"source":{"type":"plugin","model_id":"plugin:fixture/provider/a"}, "enabled":true},
            {"source":{"type":"plugin","model_id":"plugin:fixture/provider/b"}, "enabled":false}
        ]
    });
    let (status, created) = send(&fixture.router, "POST", prefix, HeaderMap::new(), input).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["display_name"], "工作模型");
    assert_eq!(created["sticky"], true);
    let path = format!("{prefix}/{}", created["id"].as_str().unwrap());
    let (_, listed) = send(&fixture.router, "GET", prefix, HeaderMap::new(), json!({})).await;
    assert_eq!(listed, json!([created]));
    let mut edited = json!({
        "display_name":"Renamed", "enabled":false, "targets":created["targets"],
        "sticky":false, "return_mode":"immediate"
    });
    edited["targets"].as_array_mut().unwrap().reverse();
    let (status, updated) = send(&fixture.router, "PUT", &path, HeaderMap::new(), edited).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["id"], created["id"]);
    assert_eq!(updated["targets"][0]["id"], created["targets"][1]["id"]);
    let (status, _) = send(
        &fixture.router,
        "PUT",
        &format!("{prefix}/order"),
        HeaderMap::new(),
        json!({"ids":[]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/byok/app/v1/aliases",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, settings) = send(
        &fixture.router,
        "GET",
        &format!("{prefix}/settings"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["authorization_seconds"], 600);
    let (status, _) = send(
        &fixture.router,
        "PUT",
        &format!("{prefix}/settings"),
        HeaderMap::new(),
        json!({"first_token_timeout_seconds":0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

struct Fixture {
    router: Router,
    service: super::ControlService,
    store: Store,
    _directory: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    fixture_with_cursor_state_db(None).await
}

async fn fixture_with_cursor_state_db(cursor_state_db: Option<PathBuf>) -> Fixture {
    fixture_with_provider(cursor_state_db, Arc::new(NoProvider)).await
}

async fn fixture_with_provider(
    cursor_state_db: Option<PathBuf>,
    provider: Arc<dyn Provider>,
) -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
    let mut service = super::ControlService::new(
        store.clone(),
        provider,
        plugins.test_runtime(),
        plugins,
        NetworkClients::new(store.clone()),
    )
    .unwrap();
    if let Some(path) = cursor_state_db {
        service = service.with_cursor_state_db(path);
    }
    Fixture {
        router: super::api_router(service.clone()),
        service,
        store,
        _directory: directory,
    }
}

async fn send(
    router: &Router,
    method: &str,
    path: &str,
    headers: HeaderMap,
    body: Value,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json");
    request.headers_mut().unwrap().extend(headers);
    let response = router
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn disabled_application_api_preserves_desktop_access() {
    let fixture = fixture().await;
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/byok/app/v1/models",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/models",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(fixture.store.models().await.unwrap().is_empty());
}

const SETTINGS: &str = "/__byok-api__/api/settings/app-api";
const APP: &str = "/byok/app/v1";

fn headers(name: &str, value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
        value.parse().unwrap(),
    );
    headers
}

impl Fixture {
    async fn configure(&self, input: Value) -> Value {
        let (status, body) = send(&self.router, "PUT", SETTINGS, HeaderMap::new(), input).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.get("api_key").is_none());
        body
    }

    async fn get(&self, path: &str, headers: HeaderMap) -> (StatusCode, Value) {
        send(&self.router, "GET", path, headers, json!({})).await
    }
}

#[tokio::test]
async fn gate_covers_root_unknown_routes_and_methods() {
    let fixture = fixture().await;
    for suffix in ["", "/", "/unknown", "/models"] {
        for method in ["GET", "PUT", "POST", "PATCH", "DELETE"] {
            let (status, _) = send(
                &fixture.router,
                method,
                &format!("{APP}{suffix}"),
                HeaderMap::new(),
                json!({}),
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {suffix}");
        }
    }
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "first-secret"})).await;
    assert_eq!(
        fixture
            .get(&format!("{APP}/unknown"), HeaderMap::new())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/unknown"),
                headers("authorization", "Bearer first-secret")
            )
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn selected_header_rotation_and_disabling_apply_to_new_requests() {
    let fixture = fixture().await;
    let path = format!("{APP}/models");
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "first-secret"})).await;
    for value in [
        HeaderMap::new(),
        headers("authorization", "Bearer wrong"),
        headers("x-api-key", "first-secret"),
        headers("authorization", "Basic first-secret"),
    ] {
        assert_eq!(fixture.get(&path, value).await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(
        fixture
            .get(&path, headers("authorization", "bEaReR first-secret"))
            .await
            .0,
        StatusCode::OK
    );
    let mut duplicate = headers("authorization", "Bearer first-secret");
    duplicate.append(
        header::AUTHORIZATION,
        "Bearer first-secret".parse().unwrap(),
    );
    assert_eq!(
        fixture.get(&path, duplicate).await.0,
        StatusCode::UNAUTHORIZED
    );

    let result = fixture
        .configure(json!({"enabled": true, "auth_required": true, "auth_method": "x_api_key"}))
        .await;
    assert_eq!(result["has_api_key"], true);
    assert_eq!(
        fixture
            .get(&path, headers("authorization", "Bearer first-secret"))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "first-secret"))
            .await
            .0,
        StatusCode::OK
    );
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "x_api_key", "api_key": "second-secret"})).await;
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "first-secret"))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "second-secret"))
            .await
            .0,
        StatusCode::OK
    );
    fixture
        .configure(json!({"enabled": false, "auth_required": true, "auth_method": "x_api_key"}))
        .await;
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "second-secret"))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn settings_redact_secrets_validate_updates_and_persist_after_reopen() {
    let fixture = fixture().await;
    let original = fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "persisted-secret"})).await;
    assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, original);
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/settings/app-api"),
                headers("authorization", "Bearer persisted-secret")
            )
            .await
            .1,
        original
    );
    for patch in [
        json!({"api_key": ""}),
        json!({"api_key": null}),
        json!({"api_key": "has spaces"}),
        json!({"api_key": "中文"}),
        json!({"api_key": "line\nbreak"}),
        json!({"auth_method": "unknown"}),
        json!({"extra": true}),
    ] {
        let mut input = json!({"enabled": true, "auth_required": true, "auth_method": "bearer"});
        input
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let (status, _) = send(&fixture.router, "PUT", SETTINGS, HeaderMap::new(), input).await;
        assert!(status.is_client_error(), "{status}");
        assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, original);
    }
    let (status, _) = send(
        &fixture.router,
        "PUT",
        SETTINGS,
        HeaderMap::new(),
        json!({"enabled":true}),
    )
    .await;
    assert!(status.is_client_error());
    let directory = fixture._directory.path().to_owned();
    fixture.store.pool().close().await;
    let reopened = Store::connect(&format!("sqlite://{}", directory.join("test.db").display()))
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.app_api_settings().await.unwrap()).unwrap(),
        original
    );
    assert_eq!(
        reopened.app_api_config().await.unwrap().api_key,
        "persisted-secret"
    );
    reopened.pool().close().await;
}

#[tokio::test]
async fn open_mode_and_explicit_key_clearing_are_supported() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "old-secret"})).await;
    let cleared = fixture.configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer", "api_key": ""})).await;
    assert_eq!(cleared["has_api_key"], false);
    assert_eq!(
        fixture
            .get(&format!("{APP}/models"), HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
    let (status, _) = send(
        &fixture.router,
        "PUT",
        SETTINGS,
        HeaderMap::new(),
        json!({"enabled": true, "auth_required": true, "auth_method": "bearer"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, cleared);
}

#[tokio::test]
async fn malformed_persisted_settings_fail_closed_without_echoing_the_secret() {
    let fixture = fixture().await;
    fixture
        .configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer"}))
        .await;
    for value in [
        "{broken-secret",
        r#"{"enabled":true,"auth_required":true,"auth_method":"bearer","api_key":""}"#,
        r#"{"enabled":true,"api_key":"hidden-secret"}"#,
    ] {
        sqlx::query("UPDATE service_settings SET value_json = ? WHERE setting_key = 'app_api'")
            .bind(value)
            .execute(fixture.store.pool())
            .await
            .unwrap();
        for path in [SETTINGS, "/byok/app/v1/models"] {
            let (status, body) = fixture.get(path, HeaderMap::new()).await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert!(!body.to_string().contains("secret"));
        }
    }
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
    // A complete, valid replacement can repair corrupt settings via the desktop.
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"replacement-secret"})).await;
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/models"),
                headers("authorization", "Bearer replacement-secret")
            )
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn app_api_uses_the_same_crud_and_settings_handlers() {
    let fixture = fixture().await;
    fixture
        .configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer"}))
        .await;
    let mut model = json!({"display_name":"Local test", "type":"openai", "base_url":"https://example.invalid", "api_key":"fake-model-key", "tooltip_data":"Isolated fixture", "model_id":"test"});
    let (status, created) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/models"),
        HeaderMap::new(),
        json!({"models":[model]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .1,
        created
    );
    let hash = created[0]["model_hash"].as_str().unwrap();
    model["display_name"] = json!("Updated test");
    let (status, updated) = send(
        &fixture.router,
        "PUT",
        &format!("{APP}/models/{hash}"),
        HeaderMap::new(),
        model,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let hash = updated["model_hash"].as_str().unwrap();
    assert_eq!(
        fixture.store.models().await.unwrap()[0].display_name,
        "Updated test"
    );
    let (status, settings) = send(
        &fixture.router,
        "PATCH",
        &format!("{APP}/settings/compaction"),
        HeaderMap::new(),
        json!({"auto_compaction_timeout_secs":300}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["auto_compaction_timeout_secs"], 300);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &format!("{APP}/models/{hash}"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(fixture.store.models().await.unwrap().is_empty());
    assert_eq!(
        fixture
            .get(&format!("{APP}/llm-calls?limit=1"), HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn app_api_cannot_bypass_native_plugin_install_authorization() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"app-secret"})).await;
    let mut credentials = headers("authorization", "Bearer app-secret");
    credentials.insert(header::HOST, "127.0.0.1:3000".parse().unwrap());
    credentials.insert(header::ORIGIN, "http://127.0.0.1:3000".parse().unwrap());
    let path = fixture._directory.path().join("not-a-plugin");
    let (status, _) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/plugins/install"),
        credentials,
        json!({"path":path,"ticket":"forged"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!path.exists());
}

#[tokio::test]
async fn concurrent_settings_updates_do_not_restore_a_rotated_key() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"old-key"})).await;
    let rotate = serde_json::from_value(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"new-key"})).unwrap();
    let toggle = serde_json::from_value(
        json!({"enabled": false, "auth_required": true, "auth_method": "bearer"}),
    )
    .unwrap();
    let (first, second) = tokio::join!(
        fixture.store.set_app_api_settings(rotate),
        fixture.store.set_app_api_settings(toggle)
    );
    first.unwrap();
    second.unwrap();
    assert_eq!(
        fixture.store.app_api_config().await.unwrap().api_key,
        "new-key"
    );
}

#[tokio::test]
async fn cursor_prompt_editor_validates_documents_and_persists_exact_bytes() {
    let fixture = fixture().await;
    let path = "/__byok-api__/api/settings/cursor-prompts";
    let (status, defaults) = send(&fixture.router, "GET", path, HeaderMap::new(), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        defaults["settings"],
        json!({"enabled":false,"common_prefix":"","modes":{}})
    );
    assert_eq!(defaults["defaults"].as_object().unwrap().len(), 7);
    let saved = json!({"enabled":true,"common_prefix":"\n 前缀 \n","modes":{"agent":"","plan":"\n保留空白\n","compaction":"summary"}});
    let (status, result) = send(
        &fixture.router,
        "PUT",
        path,
        HeaderMap::new(),
        saved.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["settings"], saved);
    for invalid in [
        json!({"enabled":true,"common_prefix":"","modes":{"obsolete":"x"}}),
        json!({"enabled":true,"common_prefix":"中".repeat(21_846),"modes":{}}),
        json!({"enabled":false,"common_prefix":"","modes":{"agent":"x".repeat(65_537)}}),
        json!({"enabled":true,"common_prefix":"","modes":{},"runtime":"x"}),
    ] {
        let (status, _) = send(&fixture.router, "PUT", path, HeaderMap::new(), invalid).await;
        assert!(status.is_client_error());
        let (_, after) = send(&fixture.router, "GET", path, HeaderMap::new(), json!({})).await;
        assert_eq!(after["settings"], saved);
    }
    fixture.store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        fixture._directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.cursor_prompt_settings().await.unwrap()).unwrap(),
        saved
    );
    let mut disabled = reopened.cursor_prompt_settings().await.unwrap();
    disabled.enabled = false;
    reopened
        .set_cursor_prompt_settings(disabled.clone())
        .await
        .unwrap();
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
    let mut invalid = disabled.clone();
    invalid
        .modes
        .insert(crate::cursor::prompting::Mode::Agent, "x".repeat(65_537));
    assert!(reopened.set_cursor_prompt_settings(invalid).await.is_err());
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
    sqlx::query("CREATE TRIGGER reject_prompts BEFORE UPDATE ON service_settings WHEN NEW.setting_key = 'cursor_prompts' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END").execute(reopened.pool()).await.unwrap();
    assert!(reopened
        .set_cursor_prompt_settings(Default::default())
        .await
        .is_err());
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
}

#[tokio::test]
async fn generated_images_are_scoped_to_one_conversation_and_cleared_with_details() {
    use crate::model::{NewLlmCall, ProviderType};
    use std::io::Read;
    let f = fixture().await;
    let store = &f.store;
    for id in ["first", "other"] {
        sqlx::query("INSERT INTO conversations(conversation_id, updated_at_ms) VALUES (?, 1)")
            .bind(id)
            .execute(store.pool())
            .await
            .unwrap();
    }
    for (call, conversation) in [("a", "first"), ("b", "other"), ("c", "first")] {
        store
            .start_llm_call(&NewLlmCall {
                alias: None,
                call_id: call.into(),
                run_id: call.into(),
                conversation_id: conversation.into(),
                provider_call_index: 0,
                model_hash: "fixture".into(),
                provider_type: ProviderType::OpenAiChat,
                provider_url: "https://example.invalid".into(),
                request_type: ProviderType::OpenAiChat,
                request_url: "https://example.invalid".into(),
                model_id: "fixture".into(),
                display_name: "Fixture".into(),
                reasoning_effort: None,
                fast: false,
                message_count: 1,
                tool_count: 1,
                detailed: false,
            })
            .await
            .unwrap();
    }
    assert!(store
        .save_generated_image("missing", "image/png", b"1")
        .await
        .is_err());
    assert!(store
        .save_generated_image("first", "text/html", b"1")
        .await
        .is_err());
    assert!(store
        .save_generated_image("first", "image/png", b"")
        .await
        .is_err());
    store
        .save_generated_image("first", "image/png", b"one")
        .await
        .unwrap();
    store
        .save_generated_image("other", "image/gif", b"other")
        .await
        .unwrap();
    store
        .save_generated_image("first", "image/jpeg", b"two")
        .await
        .unwrap();
    let root = "/__byok-api__/api/llm-calls";
    for (call, expected) in [
        ("a", json!([1, 3])),
        ("b", json!([2])),
        ("c", json!([1, 3])),
    ] {
        assert_eq!(
            f.get(&format!("{root}/{call}/images"), HeaderMap::new())
                .await,
            (StatusCode::OK, expected)
        );
    }
    f.configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer"}))
        .await;
    for path in [
        format!("{root}/a/images/2"),
        format!("{root}/missing/images.zip"),
        format!("{APP}/llm-calls/a/images"),
    ] {
        assert_eq!(
            f.get(&path, HeaderMap::new()).await.0,
            StatusCode::NOT_FOUND
        );
    }
    let download = |suffix: &str| {
        f.router.clone().oneshot(
            Request::get(format!("{root}/a/images{suffix}"))
                .body(Body::empty())
                .unwrap(),
        )
    };
    let photo = download("/3").await.unwrap();
    assert_eq!(photo.headers()[header::CONTENT_TYPE], "image/jpeg");
    assert_eq!(photo.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        &to_bytes(photo.into_body(), 1024).await.unwrap()[..],
        b"two"
    );
    let archive = download(".zip").await.unwrap();
    assert_eq!(archive.headers()[header::CONTENT_TYPE], "application/zip");
    let bytes = to_bytes(archive.into_body(), 4096).await.unwrap();
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    assert_eq!(zip.len(), 2);
    for (name, contents) in [("image-0001.png", "one"), ("image-0002.jpg", "two")] {
        let mut actual = String::new();
        zip.by_name(name)
            .unwrap()
            .read_to_string(&mut actual)
            .unwrap();
        assert_eq!(actual, contents);
    }
    store.clear_statistics_storage().await.unwrap();
    assert_eq!(
        download(".zip").await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        download("/1").await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    store
        .save_generated_image("first", "image/png", b"fresh")
        .await
        .unwrap();
    assert_eq!(
        download("/1").await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    store.clear_all_statistics_storage().await.unwrap();
    assert!(store.generated_image_ids("first").await.unwrap().is_empty());
}

#[tokio::test]
async fn cheaper_explore_defaults_off_and_changes_only_on_valid_updates() {
    let f = fixture().await;
    let path = "/__byok-api__/api/settings/cheaper-explore";
    assert_eq!(
        f.get(path, HeaderMap::new()).await,
        (StatusCode::OK, json!(false))
    );
    assert_eq!(
        send(&f.router, "PUT", path, HeaderMap::new(), json!(true)).await,
        (StatusCode::OK, json!(true))
    );
    assert!(
        !send(&f.router, "PUT", path, HeaderMap::new(), json!("false"))
            .await
            .0
            .is_success()
    );
    assert_eq!(
        f.get(path, HeaderMap::new()).await,
        (StatusCode::OK, json!(true))
    );
}

async fn create_cursor_state_db(path: &std::path::Path, request_id: &str, include_state: bool) {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = sqlx::SqliteConnection::connect_with(&options)
        .await
        .unwrap();
    sqlx::query("CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)")
        .execute(&mut connection)
        .await
        .unwrap();
    let headers = vec![
        json!({"bubbleId": "u1", "type": 1, "createdAt": "2026-12-15T08:00:00.000Z"}),
        json!({"bubbleId": "u1/s:0", "type": 2, "createdAt": "2026-12-15T08:00:01.000Z"}),
        json!({"bubbleId": "u1/t:call_a", "type": 2, "createdAt": "2026-12-15T08:00:01.500Z",
               "grouping": {"toolCallId": "call_a"}}),
        json!({"bubbleId": "u2", "type": 1, "createdAt": "2026-12-15T08:00:09.000Z"}),
    ];
    let mut composer = json!({
        "composerId": "conv-1",
        "fullConversationHeadersOnly": headers.clone()
    });
    if include_state {
        let user_hash = "0000000000000000000000000000000000000000000000000000000000000000";
        let assistant_hash = "1111111111111111111111111111111111111111111111111111111111111111";
        let raw = {
            let mut bytes = Vec::new();
            for hash in [0x00_u8, 0x11] {
                bytes.extend([0x0a, 32]);
                bytes.extend([hash; 32]);
            }
            base64::engine::general_purpose::STANDARD.encode(bytes)
        };
        composer["conversationState"] = json!(format!("~{raw}"));
        let user_blob = json!({
            "role": "user",
            "id": "u1",
            "content": [{"type": "text", "text": "question"}]
        });
        let blob = json!({
            "role": "assistant",
            "id": "1",
            "content": [
                {"type": "reasoning", "text": "why"},
                {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {"cmd": "ls"}},
                {"type": "text", "text": "answer"}
            ]
        });
        for (hash, value) in [(user_hash, user_blob), (assistant_hash, blob)] {
            sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
                .bind(format!("agentKv:blob:{hash}"))
                .bind(serde_json::to_vec(&value).unwrap())
                .execute(&mut connection)
                .await
                .unwrap();
        }
    }
    sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
        .bind("composerData:conv-1")
        .bind(serde_json::to_vec(&composer).unwrap())
        .execute(&mut connection)
        .await
        .unwrap();
    let bubbles = [
        (
            "u1",
            json!({
                "type": 1,
                "bubbleId": "u1",
                "requestId": request_id,
                "text": "question",
                "modelInfo": {"modelName": "model-hash"}
            }),
        ),
        (
            "u1/s:0",
            json!({"type": 2, "bubbleId": "u1/s:0", "thinking": {"text": "why"}, "text": "answer"}),
        ),
        (
            "u1/t:call_a",
            json!({
                "type": 2,
                "bubbleId": "u1/t:call_a",
                "capabilityType": 15,
                "toolFormerData": {"toolCallId": "call_a", "name": "run_terminal_command_v2", "params": "{\"cmd\":\"ls\"}"}
            }),
        ),
    ];
    for (id, value) in bubbles {
        sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
            .bind(format!("bubbleId:conv-1:{id}"))
            .bind(serde_json::to_vec(&value).unwrap())
            .execute(&mut connection)
            .await
            .unwrap();
    }
}

async fn insert_provider_call(
    store: &Store,
    call_id: &str,
    run_id: &str,
    provider_call_index: i64,
    created_at_ms: i64,
    cursor_request_id: Option<&str>,
    detailed: bool,
) {
    let mut connection = store.pool().acquire().await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *connection)
        .await
        .unwrap();
    sqlx::query(
        "INSERT OR IGNORE INTO runs
         (run_id, cursor_request_id, conversation_id, base_checkpoint_id, head_checkpoint_id,
          run_kind, status, created_at_ms, updated_at_ms)
         VALUES (?, ?, 'conv-1', 0, 0, 'root', 'completed', ?, ?)",
    )
    .bind(run_id)
    .bind(cursor_request_id)
    .bind(created_at_ms)
    .bind(created_at_ms)
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO llm_calls
         (call_id, run_id, conversation_id, provider_call_index, model_hash, provider_type,
          provider_url, request_type, request_url, model_id, display_name, status,
          created_at_ms, request_started_at_ms, message_count, tool_count, detailed)
         VALUES (?, ?, 'conv-1', ?, 'model-hash', 'openai', 'https://one.example/v1',
                 'openai', 'https://one.example/v1', 'model-id', 'Model', 'completed',
                 ?, ?, 1, 0, ?)",
    )
    .bind(call_id)
    .bind(run_id)
    .bind(provider_call_index)
    .bind(created_at_ms)
    .bind(created_at_ms)
    .bind(detailed)
    .execute(&mut *connection)
    .await
    .unwrap();
}

#[tokio::test]
async fn cursor_history_fills_only_missing_sides_and_keeps_byok_priority() {
    let directory = tempfile::tempdir().unwrap();
    let cursor_path = directory.path().join("state.vscdb");
    create_cursor_state_db(&cursor_path, "req-1", false).await;
    let fixture = fixture_with_cursor_state_db(Some(cursor_path)).await;
    let created_at_ms = chrono::DateTime::parse_from_rfc3339("2026-12-15T08:00:00.500Z")
        .unwrap()
        .timestamp_millis();

    insert_provider_call(
        &fixture.store,
        "fallback-call",
        "run-1",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let path = "/__byok-api__/api/llm-calls/fallback-call/cursor-history";
    assert_eq!(
        send(&fixture.router, "GET", path, HeaderMap::new(), json!({}))
            .await
            .0,
        StatusCode::METHOD_NOT_ALLOWED
    );
    let (status, body) = send(&fixture.router, "POST", path, HeaderMap::new(), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "matched");
    assert_eq!(body["match_kind"], "request_id");
    assert_eq!(body["request"]["reconstructed_from"], "user_bubble");
    assert_eq!(body["request"]["messages"][0]["content"], "question");
    assert_eq!(body["response"]["reconstructed_from"], "assistant_bubbles");
    assert_eq!(
        body["response"]["parts"],
        json!([
            {"type": "thinking", "text": "why"},
            {"type": "text", "text": "answer"},
            {"type": "tool_call", "id": "call_a", "name": "run_terminal_command_v2", "arguments": {"cmd": "ls"}}
        ])
    );

    // A call with full BYOK detail must keep its own request and chunks.
    insert_provider_call(
        &fixture.store,
        "detailed-call",
        "run-2",
        0,
        created_at_ms,
        Some("req-1"),
        true,
    )
    .await;
    sqlx::query(
        "INSERT INTO llm_call_requests(call_id, headers_json, body_json, byte_count)
         VALUES('detailed-call', '{\"x\":\"1\"}', '{\"model\":\"byok\"}', 10)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO llm_call_response_chunks(call_id, seq, received_offset_ms, data, byte_count)
         VALUES('detailed-call', 1, 5, '{\"delta\":\"x\"}', 7)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    let (status, body) = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/detailed-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "byok_available");
    assert!(body["request"].is_null());
    assert!(body["response"].is_null());
    let (status, detail) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/detailed-call",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["request"]["body"]["model"], "byok");
    assert_eq!(detail["response_chunks"][0]["data"], "{\"delta\":\"x\"}");

    // Only the missing side is returned when BYOK already saved the request.
    insert_provider_call(
        &fixture.store,
        "partial-call",
        "run-3",
        0,
        created_at_ms,
        Some("req-1"),
        true,
    )
    .await;
    sqlx::query(
        "INSERT INTO llm_call_requests(call_id, headers_json, body_json, byte_count)
         VALUES('partial-call', '{\"x\":\"1\"}', '{\"model\":\"byok\"}', 10)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    let (_, body) = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/partial-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "matched");
    assert!(body["request"].is_null());
    assert!(body["response"].is_null());
    assert_eq!(body["reason"], "call_mapping_ambiguous");

    let (status, _) = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/not-a-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn cursor_history_reports_missing_history_and_missing_database() {
    let directory = tempfile::tempdir().unwrap();
    let cursor_path = directory.path().join("state.vscdb");
    create_cursor_state_db(&cursor_path, "req-1", true).await;
    let fixture = fixture_with_cursor_state_db(Some(cursor_path)).await;
    let created_at_ms = chrono::DateTime::parse_from_rfc3339("2026-12-15T08:00:00.500Z")
        .unwrap()
        .timestamp_millis();

    insert_provider_call(
        &fixture.store,
        "matched-call",
        "run-4",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let (_, body) = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/matched-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "matched");
    assert_eq!(body["request"]["reconstructed_from"], "conversation_state");
    assert_eq!(body["request"]["messages"][0]["content"], "question");
    assert_eq!(body["response"]["reconstructed_from"], "conversation_state");
    assert_eq!(body["response"]["parts"][0]["text"], "why");
    assert_eq!(body["response"]["parts"][1]["type"], "tool_call");
    assert_eq!(body["response"]["parts"][2]["text"], "answer");

    insert_provider_call(
        &fixture.store,
        "unknown-request-call",
        "run-5",
        0,
        created_at_ms,
        Some("req-other"),
        false,
    )
    .await;
    let (_, body) = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/unknown-request-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "not_found");
    assert_eq!(body["reason"], "request_id_not_found");

    let missing_fixture =
        fixture_with_cursor_state_db(Some(directory.path().join("missing.vscdb"))).await;
    insert_provider_call(
        &missing_fixture.store,
        "missing-db-call",
        "run-6",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let (_, body) = send(
        &missing_fixture.router,
        "POST",
        "/__byok-api__/api/llm-calls/missing-db-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "unavailable");
    assert_eq!(body["reason"], "database_missing");
}
