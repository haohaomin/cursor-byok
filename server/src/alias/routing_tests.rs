//! Actual SQLite + ProviderRouter + localhost HTTP; no paid model or account.
mod wire;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::{AliasInput, AliasSource, AliasTargetInput, ReturnMode};
use crate::{
    model::{ModelCallState, ModelInvocation, ModelRequest, ModelRunState, ModelSpec, PromptSpec},
    network::NetworkClients,
    plugin::PluginRegistry,
    provider::{ModelEvent, Provider, ProviderRouter},
    store::Store,
    Error,
};

#[derive(Clone, Debug)]
enum Reply {
    Status(u16),
    RateLimitedWithUsage,
    DelayedStatus(u16, Arc<tokio::sync::Notify>),
    Text(&'static str),
    Partial(&'static str),
    Stall(u16),
}

#[derive(Clone)]
struct Upstream {
    replies: Arc<Mutex<VecDeque<Reply>>>,
    requests: Arc<Mutex<Vec<Value>>>,
}

async fn respond(State(upstream): State<Upstream>, Json(body): Json<Value>) -> Response {
    upstream.requests.lock().unwrap().push(body);
    let reply = upstream
        .replies
        .lock()
        .unwrap()
        .pop_front()
        .expect("unexpected extra HTTP attempt");
    let reply = match reply {
        Reply::DelayedStatus(status, gate) => {
            gate.notified().await;
            Reply::Status(status)
        }
        reply => reply,
    };
    match reply {
        Reply::DelayedStatus(..) => unreachable!(),
        Reply::RateLimitedWithUsage => (
            [("content-type", "text/event-stream")],
            "data: {\"usage\":{\"prompt_tokens\":31,\"completion_tokens\":0},\"error\":{\"code\":\"rate_limit_exceeded\",\"message\":\"busy\"}}\n\n",
        )
            .into_response(),
        Reply::Stall(status) => Response::builder()
            .status(status)
            .header("retry-after", "120")
            .header("content-type", "text/event-stream")
            .body(axum::body::Body::from_stream(
                futures_util::stream::pending::<Result<String, std::io::Error>>(),
            ))
            .unwrap(),
        Reply::Status(status) => (
            StatusCode::from_u16(status).unwrap(),
            Json(
                json!({"error":{"message":"isolated upstream failure mentioning 503 and timeout"}}),
            ),
        )
            .into_response(),
        Reply::Text(text) | Reply::Partial(text) => {
            let delta = json!({"id":"fixture", "choices":[{"index":0,"delta":{"content":text},"finish_reason":null}]});
            let terminal = if matches!(reply, Reply::Partial(_)) {
                "data: {\"error\":{\"message\":\"stream failed after output\"}}\n\n".to_owned()
            } else {
                "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".to_owned()
            };
            (
                [("content-type", "text/event-stream")],
                format!("data: {delta}\n\n{terminal}"),
            )
                .into_response()
        }
    }
}

struct Fixture {
    _directory: tempfile::TempDir,
    store: Store,
    router: ProviderRouter,
    alias: super::Alias,
    upstream: Upstream,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Fixture {
    async fn primary_temperature(&self, temperature: f64) {
        let AliasSource::Api {
            model_hash: Some(hash),
        } = &self.alias.config.targets[0].source
        else {
            panic!()
        };
        let model = self.store.model(hash).await.unwrap().unwrap();
        let mut input: Value = serde_json::to_value(model).unwrap();
        input["openai_extra_params_enabled"] = json!(true);
        input["openai_extra_params"] = json!({"temperature":temperature});
        self.store
            .update_model(hash, &serde_json::from_value(input).unwrap())
            .await
            .unwrap();
    }
    async fn new(replies: Vec<Reply>) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let upstream = Upstream {
            replies: Arc::new(Mutex::new(replies.into())),
            requests: Arc::default(),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new()
            .route("/v1/chat/completions", post(respond))
            .with_state(upstream.clone());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let mut targets = vec![];
        for (name, context, output) in [("primary", 16000, 1024), ("backup", 8000, 512)] {
            let model = store.create_model(&serde_json::from_value(json!({
                "display_name":name,"type":"openai","base_url":format!("http://{address}"),
                "api_key":"test-only", "model_id":name,"tooltip_data":"test", "openai_endpoint":"/v1/chat/completions",
                "context_window_tokens":context, "max_completion_tokens":output
            })).unwrap()).await.unwrap();
            targets.push(AliasTargetInput {
                id: None,
                source: AliasSource::Api {
                    model_hash: Some(model.model_hash),
                },
                enabled: true,
            });
        }
        let alias = store
            .create_alias(&AliasInput {
                display_name: "Test group".into(),
                description: String::new(),
                enabled: true,
                sticky: true,
                return_mode: ReturnMode::NewSessions,
                targets,
            })
            .await
            .unwrap();
        let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
        let router = ProviderRouter::new(
            store.clone(),
            plugins,
            NetworkClients::new(store.clone()),
            Duration::from_secs(3),
            Duration::from_secs(3),
        );
        Self {
            _directory: directory,
            store,
            router,
            alias,
            upstream,
            server,
        }
    }

    fn invocation(&self, run: Arc<ModelRunState>, index: u64) -> ModelInvocation {
        ModelInvocation {
            require_explicit_completion: false,
            call_state: Arc::new(ModelCallState::for_run(run)),
            call_id: format!("run:{index}"),
            run_id: "run".into(),
            conversation_id: "chat".into(),
            prompt_cache_enabled: true,
            provider_call_index: index,
            request: ModelRequest {
                model: ModelSpec::new(&self.alias.id),
                prompt: PromptSpec {
                    instructions: "fixture".into(),
                    tools: vec![],
                },
                history: vec![],
            },
        }
    }

    fn called_models(&self) -> Vec<String> {
        self.upstream
            .requests
            .lock()
            .unwrap()
            .iter()
            .map(|request| request["model"].as_str().unwrap().to_owned())
            .collect()
    }
}

fn text(events: &[crate::Result<ModelEvent>]) -> String {
    events
        .iter()
        .filter_map(|e| match e {
            Ok(ModelEvent::TextDelta(text)) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn pre_output_503_uses_backup_without_leaking_failed_attempt_events() {
    let fixture = Fixture::new(vec![Reply::Status(503), Reply::Text("BACKUP")]).await;
    let run = Arc::new(ModelRunState::default());
    let events = fixture
        .router
        .stream(fixture.invocation(run.clone(), 0), CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert_eq!(text(&events), "BACKUP");
    assert_eq!(fixture.called_models(), ["primary", "backup"]);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event, Ok(ModelEvent::Start { .. })))
            .count(),
        1
    );
    assert_eq!(
        run.binding().unwrap().target_id,
        *fixture.alias.config.targets[1].id.as_ref().unwrap()
    );
    let requests = fixture.upstream.requests.lock().unwrap();
    assert_eq!(requests[0]["max_completion_tokens"], 512);
    assert_eq!(requests[1]["max_completion_tokens"], 512);
}

#[tokio::test]
async fn explicit_auxiliary_options_still_obey_candidate_context_and_output_limits() {
    let fixture = Fixture::new(vec![Reply::Text("SUMMARY")]).await;
    fixture.primary_temperature(0.8).await;
    let mut invocation = fixture.invocation(Arc::default(), 0);
    invocation.call_state = Arc::new(ModelCallState::auxiliary(Arc::default()));
    invocation.request.model.inherit_model_options = false;
    invocation.request.model.max_output_tokens = Some(2048);
    invocation.request.model.extra_params = json!({"temperature": 0.1});
    let resolved = fixture
        .router
        .resolve_model(
            invocation.request.model.clone(),
            "chat",
            &invocation.call_state.run,
        )
        .await
        .unwrap();
    assert_eq!(resolved.context_window_tokens, Some(8000));
    assert_eq!(resolved.max_output_tokens, Some(512));
    invocation.request.model = resolved;
    let events = fixture
        .router
        .stream(invocation, CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    let requests = fixture.upstream.requests.lock().unwrap();
    assert_eq!(requests[0]["max_completion_tokens"], 512);
    assert_eq!(requests[0]["temperature"], 0.1);
}

#[tokio::test]
async fn usage_without_output_counts_for_the_failed_target_and_allows_switching() {
    let fixture = Fixture::new(vec![Reply::RateLimitedWithUsage, Reply::Text("BACKUP")]).await;
    let events = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 0),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert_eq!(text(&events), "BACKUP");
    let usages = events
        .iter()
        .filter(|event| matches!(event, Ok(ModelEvent::Usage(_))));
    assert_eq!(usages.count(), 1, "only the selected model reaches the run");
    let calls = fixture.store.llm_calls(20).await.unwrap();
    let primary = calls
        .iter()
        .find(|call| call.model_id == "primary")
        .unwrap();
    assert_eq!(primary.status, "error");
    assert_eq!(primary.input_tokens, Some(31));
    assert_eq!(primary.output_tokens, Some(0));
    let backup = calls.iter().find(|call| call.model_id == "backup").unwrap();
    let overview = fixture
        .store
        .overview(None, None, None, None)
        .await
        .unwrap();
    assert_eq!(
        overview.metrics.token_usage,
        31 + backup.input_tokens.unwrap()
    );
}

#[tokio::test]
async fn group_attempt_statistics_track_actual_sources_and_survive_group_deletion() {
    let fixture = Fixture::new(vec![
        Reply::Status(503),
        Reply::Text("BACKUP"),
        Reply::Text("DIRECT"),
    ])
    .await;
    let events = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 0),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    let calls = fixture.store.llm_calls(20).await.unwrap();
    assert_eq!(calls.len(), 2);
    let metadata = fixture
        .store
        .alias_calls(
            &calls
                .iter()
                .map(|call| call.call_id.as_str())
                .collect::<Vec<_>>(),
        )
        .await
        .unwrap();
    assert_eq!(metadata.len(), 2);
    for call in &calls {
        let attempt = &metadata[&call.call_id];
        assert_eq!(attempt.group_call_id, "run:0");
        assert_eq!(attempt.alias_id, fixture.alias.id);
        assert_eq!(attempt.attempt_index, u32::from(call.model_id == "backup"));
        assert_ne!(call.model_hash.as_deref(), Some(fixture.alias.id.as_str()));
    }
    let metrics = fixture.store.alias_metrics().await.unwrap();
    assert_eq!(
        (
            metrics[0].calls,
            metrics[0].attempts,
            metrics[0].switches,
            metrics[0].succeeded,
            metrics[0].failed
        ),
        (1, 2, 1, 1, 0)
    );
    let mut direct = fixture.invocation(Arc::default(), 1);
    direct.request.model.model_id = calls
        .iter()
        .find(|call| call.model_id == "backup")
        .unwrap()
        .model_hash
        .clone()
        .unwrap();
    assert!(fixture
        .router
        .stream(direct, CancellationToken::new())
        .collect::<Vec<_>>()
        .await
        .iter()
        .all(Result::is_ok));
    let selected = serde_json::to_string(&[&fixture.alias.id]).unwrap();
    let overview = fixture
        .store
        .overview(None, None, Some(&selected), None)
        .await
        .unwrap();
    assert_eq!(
        overview.metrics.llm_calls, 2,
        "group filter must exclude direct use of the same model"
    );
    assert_eq!(overview.model_usage.len(), 2);
    fixture.store.delete_alias(&fixture.alias.id).await.unwrap();
    assert_eq!(fixture.store.alias_metrics().await.unwrap(), metrics);
    fixture.store.clear_statistics_storage().await.unwrap();
    assert_eq!(
        fixture.store.alias_metrics().await.unwrap(),
        metrics,
        "detail cleanup retains statistics"
    );
    fixture.store.clear_all_statistics_storage().await.unwrap();
    assert!(fixture.store.alias_metrics().await.unwrap().is_empty());
}

#[tokio::test]
async fn management_connectivity_test_exposes_group_attempts_and_actual_call_details() {
    let fixture = Fixture::new(vec![Reply::Status(503), Reply::Text("CONNECTED")]).await;
    let plugins =
        PluginRegistry::for_test(fixture.store.clone(), fixture._directory.path()).unwrap();
    let service = crate::control::ControlService::new(
        fixture.store.clone(),
        Arc::new(fixture.router.clone()),
        plugins.test_runtime(),
        plugins,
        NetworkClients::new(fixture.store.clone()),
    )
    .unwrap();
    let result = service
        .test_model(&fixture.alias.id, "connectivity")
        .await
        .unwrap();
    assert_eq!(result.output, "CONNECTED");
    let calls = service.calls(20).await.unwrap();
    assert_eq!(calls.len(), 2);
    assert!(calls.iter().all(|call| call
        .alias
        .as_ref()
        .is_some_and(|alias| alias.alias_id == fixture.alias.id)));
    let detail = service.call(&calls[0].call.call_id).await.unwrap();
    assert_eq!(detail.call.alias, calls[0].alias);
    let metrics = service.alias_metrics().await.unwrap();
    assert_eq!(
        (metrics[0].calls, metrics[0].attempts, metrics[0].switches),
        (1, 2, 1)
    );
}

#[tokio::test]
async fn a_later_tool_round_does_not_switch_after_primary_output() {
    let fixture = Fixture::new(vec![Reply::Text("PRIMARY"), Reply::Status(503)]).await;
    let run = Arc::new(ModelRunState::default());
    let first = fixture
        .router
        .stream(fixture.invocation(run.clone(), 0), CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&first), "PRIMARY");
    let later = fixture
        .router
        .stream(fixture.invocation(run, 1), CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert!(later.last().is_some_and(Result::is_err));
    assert_eq!(fixture.called_models(), ["primary", "primary"]);
    assert!(text(&later).is_empty());
}

#[tokio::test]
async fn partial_output_and_request_errors_do_not_fall_back() {
    for response in [Reply::Partial("PARTIAL"), Reply::Status(400)] {
        let fixture = Fixture::new(vec![response]).await;
        let events = fixture
            .router
            .stream(
                fixture.invocation(Arc::default(), 0),
                CancellationToken::new(),
            )
            .collect::<Vec<_>>()
            .await;
        assert!(events.last().is_some_and(Result::is_err));
        assert_eq!(fixture.called_models(), ["primary"]);
    }
}

#[tokio::test]
async fn cancelled_group_does_not_start_any_http_attempt() {
    let fixture = Fixture::new(vec![]).await;
    let token = CancellationToken::new();
    token.cancel();
    let events = fixture
        .router
        .stream(fixture.invocation(Arc::default(), 0), token)
        .collect::<Vec<_>>()
        .await;
    assert!(
        matches!(events.last(), Some(Err(Error::Cancelled))),
        "{events:?}"
    );
    assert!(fixture.called_models().is_empty());
}

#[tokio::test]
async fn disabled_and_deleted_sources_do_not_disable_remaining_group() {
    let fixture = Fixture::new(vec![Reply::Text("BACKUP")]).await;
    let AliasSource::Api {
        model_hash: Some(primary),
    } = &fixture.alias.config.targets[0].source
    else {
        panic!()
    };
    fixture.store.delete_model(primary).await.unwrap();
    let events = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 0),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&events), "BACKUP");
    assert_eq!(fixture.called_models(), ["backup"]);
}

#[tokio::test]
async fn first_response_deadline_respects_status_while_error_body_stalls() {
    let fixture = Fixture::new(vec![Reply::Stall(400), Reply::Text("BACKUP")]).await;
    fixture
        .store
        .set_alias_settings(&super::AliasSettings {
            first_token_timeout_seconds: 1,
            ..Default::default()
        })
        .await
        .unwrap();
    let events = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 0),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert_eq!(fixture.called_models(), ["primary"]);
    assert!(
        matches!(events.last(), Some(Err(Error::Upstream(failure))) if failure.kind == crate::provider::failure::FailureKind::Request && failure.message.contains("400")),
        "{events:?}"
    );
}

#[tokio::test]
async fn first_response_timeout_switches_and_a_new_call_observes_cooldown() {
    let fixture = Fixture::new(vec![
        Reply::Stall(200),
        Reply::Text("BACKUP"),
        Reply::Text("STILL_BACKUP"),
    ])
    .await;
    fixture
        .store
        .set_alias_settings(&super::AliasSettings {
            first_token_timeout_seconds: 1,
            ..Default::default()
        })
        .await
        .unwrap();
    for (index, expected) in [(0, "BACKUP"), (1, "STILL_BACKUP")] {
        let events = tokio::time::timeout(
            Duration::from_secs(4),
            fixture
                .router
                .stream(
                    fixture.invocation(Arc::default(), index),
                    CancellationToken::new(),
                )
                .collect::<Vec<_>>(),
        )
        .await
        .unwrap();
        assert!(events.iter().all(Result::is_ok), "{events:?}");
        assert_eq!(text(&events), expected);
    }
    assert_eq!(fixture.called_models(), ["primary", "backup", "backup"]);
}

#[tokio::test]
async fn cancellation_during_first_response_does_not_switch_or_cool_source() {
    let fixture = Fixture::new(vec![Reply::Stall(200), Reply::Text("PRIMARY")]).await;
    let token = CancellationToken::new();
    let stream = fixture
        .router
        .stream(fixture.invocation(Arc::default(), 0), token.clone());
    let task = tokio::spawn(stream.collect::<Vec<_>>());
    tokio::time::timeout(Duration::from_secs(2), async {
        while fixture.called_models().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    token.cancel();
    let events = task.await.unwrap();
    assert!(
        matches!(events.last(), Some(Err(Error::Cancelled))),
        "{events:?}"
    );
    assert_eq!(fixture.called_models(), ["primary"]);
    let next = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 1),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&next), "PRIMARY");
    assert_eq!(fixture.called_models(), ["primary", "primary"]);
}

#[tokio::test]
async fn newer_cancelled_attempt_does_not_hide_an_older_rate_limit() {
    let release = Arc::new(tokio::sync::Notify::new());
    let fixture = Fixture::new(vec![
        Reply::DelayedStatus(429, release.clone()),
        Reply::Stall(200),
        Reply::Text("OLDER_BACKUP"),
        Reply::Text("NEXT_BACKUP"),
    ])
    .await;
    let older = tokio::spawn(
        fixture
            .router
            .stream(
                fixture.invocation(Arc::default(), 0),
                CancellationToken::new(),
            )
            .collect::<Vec<_>>(),
    );
    tokio::time::timeout(Duration::from_secs(2), async {
        while fixture.called_models().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let cancellation = CancellationToken::new();
    let newer = tokio::spawn(
        fixture
            .router
            .stream(fixture.invocation(Arc::default(), 1), cancellation.clone())
            .collect::<Vec<_>>(),
    );
    tokio::time::timeout(Duration::from_secs(2), async {
        while fixture.called_models().len() < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    release.notify_one();
    let events = older.await.unwrap();
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert_eq!(text(&events), "OLDER_BACKUP");
    cancellation.cancel();
    assert!(matches!(
        newer.await.unwrap().last(),
        Some(Err(Error::Cancelled))
    ));
    let next = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 2),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&next), "NEXT_BACKUP");
    assert_eq!(
        fixture.called_models(),
        ["primary", "primary", "backup", "backup"]
    );
}

#[tokio::test]
async fn all_targets_failed_is_terminal_and_retains_the_last_failure() {
    let fixture = Fixture::new(vec![Reply::Status(503), Reply::Status(429)]).await;
    let events = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 0),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert!(
        matches!(events.last(), Some(Err(Error::Upstream(failure))) if failure.kind == crate::provider::failure::FailureKind::Exhausted && failure.message.contains("429")),
        "{events:?}"
    );
    assert_eq!(fixture.called_models(), ["primary", "backup"]);
    assert!(text(&events).is_empty());
}

#[tokio::test]
async fn model_options_are_resolved_before_budgeting_and_refresh_in_a_new_run() {
    let fixture = Fixture::new(vec![Reply::Text("FIRST"), Reply::Text("NEXT")]).await;
    fixture.primary_temperature(0.2).await;
    let mut invocation = fixture.invocation(Arc::default(), 0);
    invocation.request.model = fixture
        .router
        .resolve_model(invocation.request.model, "chat", &invocation.call_state.run)
        .await
        .unwrap();
    fixture.primary_temperature(0.8).await;
    let events = fixture
        .router
        .stream(invocation, CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&events), "FIRST");
    let next = fixture
        .router
        .stream(
            fixture.invocation(Arc::default(), 1),
            CancellationToken::new(),
        )
        .collect::<Vec<_>>()
        .await;
    assert_eq!(text(&next), "NEXT");
    let requests = fixture.upstream.requests.lock().unwrap();
    assert_eq!(
        requests[0]["temperature"], 0.2,
        "dispatch must use the inference options resolved before the context budget"
    );
    assert_eq!(
        requests[1]["temperature"], 0.8,
        "a fresh Run should observe updated configuration"
    );
}

#[tokio::test]
async fn custom_prompt_can_be_explicitly_disabled_for_group_approval_after_resolution() {
    let fixture = Fixture::new(vec![Reply::Text("APPROVED")]).await;
    let configured = fixture
        .store
        .models()
        .await
        .unwrap()
        .into_iter()
        .find(|m| m.model_id == "primary")
        .unwrap();
    let mut input: crate::model::ModelConfigInput =
        serde_json::from_value(serde_json::to_value(&configured).unwrap()).unwrap();
    input.system_prompt = crate::model::SystemPromptConfig {
        enabled: true,
        text: "CUSTOM_REVIEW_BYPASS".into(),
        ..Default::default()
    };
    fixture
        .store
        .update_model(&configured.model_hash, &input)
        .await
        .unwrap();
    let run = Arc::new(ModelRunState::default());
    let mut invocation = fixture.invocation(run.clone(), 0);
    invocation.request.model = fixture
        .router
        .resolve_model(invocation.request.model, "chat", &run)
        .await
        .unwrap();
    invocation.request.model.system_prompt = Some(Default::default());
    invocation.call_state = Arc::new(ModelCallState::auxiliary(run));
    let events = fixture
        .router
        .stream(invocation, CancellationToken::new())
        .collect::<Vec<_>>()
        .await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert!(!fixture.upstream.requests.lock().unwrap()[0]
        .to_string()
        .contains("CUSTOM_REVIEW_BYPASS"));
}
