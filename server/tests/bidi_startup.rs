//! Keep later appends attached to the route selected by the initial upload.
#[path = "bidi_startup/agent_run.rs"]
mod agent_run;
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    body::{to_bytes, Body, Bytes},
    http::{header, Request, StatusCode},
    Router,
};
use cursor_server::{
    api::cursor,
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{
            connect,
            proto::{agent::v1 as pb, aiserver::v1 as ai},
        },
        transport::TransportRegistry,
    },
    model::CursorRunTraceSummary,
    network::NetworkClients,
    provider::{FinishReason, ModelEvent},
};
use futures_util::{stream, StreamExt};
use prost::Message;
use tokio::sync::oneshot;
use tower::ServiceExt;

const BIDI: &str = "/aiserver.v1.BidiService/BidiAppend";
const RUN_SSE: &str = "/agent.v1.AgentService/RunSSE";

#[tokio::test]
async fn partial_split_uploads_do_not_renew_the_startup_deadline() {
    let (_dir, registry, provider, app) = setup().await;
    tokio::time::pause();
    for path in [BIDI, RUN_SSE] {
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, Infallible>>(2);
        let body = Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx));
        let mut waiting = Box::pin(app.clone().oneshot(Request::post(path).body(body).unwrap()));
        assert!(futures_util::poll!(&mut waiting).is_pending());
        tokio::time::advance(Duration::from_secs(29)).await;
        tx.send(Ok(Bytes::from_static(&[0x12, 5]))).await.unwrap();
        assert!(futures_util::poll!(&mut waiting).is_pending());
        tokio::time::advance(Duration::from_secs(2)).await;
        let response = tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("partial split upload reset the deadline")
            .unwrap();
        assert!(tx.is_closed());
        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let error: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(error["code"], "deadline_exceeded");
    }
    tokio::time::resume();
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn a_completed_upload_has_a_separate_wait_for_model_selection() {
    let (_dir, registry, provider, app) = setup().await;
    tokio::time::pause();
    let (tx, rx) = oneshot::channel::<Bytes>();
    let body = Body::from_stream(stream::once(rx));
    let mut waiting = Box::pin(app.oneshot(Request::post(RUN_SSE).body(body).unwrap()));
    assert!(futures_util::poll!(&mut waiting).is_pending());
    tokio::time::advance(Duration::from_secs(29)).await;
    let id = "slow-upload";
    tx.send(
        pb::BidiRequestId {
            request_id: id.into(),
        }
        .encode_to_vec()
        .into(),
    )
    .unwrap();
    assert!(futures_util::poll!(&mut waiting).is_pending());
    tokio::time::advance(Duration::from_secs(5)).await;
    assert!(futures_util::poll!(&mut waiting).is_pending());
    tokio::time::resume();
    registry.get_or_create(id).await.unwrap();
    let response = tokio::time::timeout(Duration::from_secs(1), waiting)
        .await
        .expect("completed upload did not subscribe")
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    drop(response);
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn shutdown_interrupts_incomplete_split_uploads_before_routing() {
    let (_dir, registry, provider, app) = setup().await;
    let mut uploads = Vec::new();
    for path in [BIDI, RUN_SSE] {
        let body = Body::from_stream(stream::pending::<Result<Bytes, Infallible>>());
        let request = Request::post(path)
            .header(header::CONTENT_ENCODING, "gzip")
            .body(body)
            .unwrap();
        let mut waiting = Box::pin(app.clone().oneshot(request));
        assert!(futures_util::poll!(&mut waiting).is_pending());
        uploads.push(waiting);
    }
    registry.shutdown().await;
    for upload in uploads {
        let response = tokio::time::timeout(Duration::from_secs(1), upload)
            .await
            .expect("shutdown left split upload pending")
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
    }
    assert!(provider.requests().is_empty());
}

fn append(message: pb::AgentClientMessage, seqno: i64) -> Vec<u8> {
    append_payload(message.encode_to_vec(), seqno, "overtaken-upload")
}

fn append_payload(data_binary: Vec<u8>, seqno: i64, request_id: &str) -> Vec<u8> {
    ai::BidiAppendRequest {
        request_id: Some(ai::BidiRequestId {
            request_id: request_id.into(),
        }),
        append_seqno: seqno,
        data_binary,
        ..Default::default()
    }
    .encode_to_vec()
}

fn wire_field(number: u32, value: &[u8]) -> Vec<u8> {
    let mut field = Vec::new();
    write_varint(((number as u64) << 3) | 2, &mut field);
    write_varint(value.len() as u64, &mut field);
    field.extend_from_slice(value);
    field
}

fn write_varint(mut value: u64, output: &mut Vec<u8>) {
    while value >= 0x80 {
        output.push((value as u8) | 0x80);
        value >>= 7;
    }
    output.push(value as u8);
}

async fn setup() -> (
    tempfile::TempDir,
    TransportRegistry,
    fake_provider::FakeProvider,
    Router,
) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let router = cursor::router(registry.clone(), NetworkClients::new(store)).unwrap();
    (directory, registry, provider, router)
}

fn heartbeat(seqno: i64) -> Request<Body> {
    Request::post(BIDI)
        .header(header::CONTENT_TYPE, "application/proto")
        .body(Body::from(append(
            pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ClientHeartbeat(
                    pb::ClientHeartbeat {},
                )),
            },
            seqno,
        )))
        .unwrap()
}

#[tokio::test]
async fn negative_local_sequence_cannot_publish_an_unusable_route() {
    let (_directory, registry, provider, router) = setup().await;
    let run = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("never-runs".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "plugin:test/provider/model".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    };
    let request = Request::post(BIDI)
        .header(header::CONTENT_TYPE, "application/proto")
        .body(Body::from(append(run, -1)))
        .unwrap();
    let response = router.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn heartbeat_overtaking_initial_upload_waits_for_selected_route() {
    let (_directory, registry, provider, router) = setup().await;
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "startup-call".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("startup completed".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let run = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("overtaken-conversation".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "plugin:test/provider/model".into(),
                    ..Default::default()
                }),
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "Wait for my first upload".into(),
                                message_id: "first-user-message".into(),
                                mode: pb::AgentMode::Agent as i32,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    };
    let wire = Bytes::from(append(run, 0));
    let (upload_started, started) = oneshot::channel();
    let (release_upload, released) = oneshot::channel();
    let prefix = wire.slice(..5);
    let remainder = wire.slice(5..);
    let body = Body::from_stream(
        stream::once(async move {
            upload_started.send(()).unwrap();
            Ok::<_, Infallible>(prefix)
        })
        .chain(stream::once(async move {
            released.await.unwrap();
            Ok::<_, Infallible>(remainder)
        })),
    );
    let initial = tokio::spawn(
        router.clone().oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .body(body)
                .unwrap(),
        ),
    );
    started.await.unwrap();
    let heartbeat = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ClientHeartbeat(
            pb::ClientHeartbeat {},
        )),
    };
    let mut later = tokio::spawn(
        router.clone().oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(append(heartbeat, 1)))
                .unwrap(),
        ),
    );
    let early = tokio::time::timeout(Duration::from_millis(100), &mut later).await;
    let waited = early.is_err();
    release_upload.send(()).unwrap();
    let initial = tokio::time::timeout(Duration::from_secs(3), initial)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let response = match early {
        Ok(response) => response.unwrap().unwrap(),
        Err(_) => tokio::time::timeout(Duration::from_secs(3), later)
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
    };
    let status = response.status();
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(initial.status(), StatusCode::OK);
    assert!(
        waited,
        "later append replied before the initial upload selected a route: {status} {}",
        String::from_utf8_lossy(&body)
    );
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    let mut output = registry
        .local("overtaken-upload")
        .await
        .unwrap()
        .subscribe();
    let mut seqno = 2;
    let mut text = String::new();
    let mut ended = false;
    let mut checkpoint = false;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .expect("run output");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let terminal: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(terminal.get("error").is_none(), "{terminal}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::TextDelta(delta)) => {
                        text.push_str(&delta.text)
                    }
                    Some(pb::interaction_update::Message::TurnEnded(_)) => ended = true,
                    _ => {}
                }
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_)) => {
                checkpoint = true
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::SetBlobArgs(_))
                ));
                let response = router
                    .clone()
                    .oneshot(
                        Request::post(BIDI)
                            .header(header::CONTENT_TYPE, "application/proto")
                            .body(Body::from(append(
                                pb::AgentClientMessage {
                                    message: Some(
                                        pb::agent_client_message::Message::KvClientMessage(
                                            pb::KvClientMessage {
                                                id: kv.id,
                                                message: Some(
                                                    pb::kv_client_message::Message::SetBlobResult(
                                                        pb::SetBlobResult { error: None },
                                                    ),
                                                ),
                                            },
                                        ),
                                    ),
                                },
                                seqno,
                            )))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), StatusCode::OK);
                seqno += 1;
            }
            _ => {}
        }
    }
    assert_eq!(text, "startup completed");
    assert!(ended && checkpoint && seqno > 2);
    assert_eq!(
        provider.requests().len(),
        1,
        "must not replay the model call"
    );
    let status: String = sqlx::query_scalar(
        "SELECT status FROM runs WHERE conversation_id = 'overtaken-conversation'",
    )
    .fetch_one(registry.store().pool())
    .await
    .unwrap();
    assert_eq!(status, "completed");
    registry.shutdown().await;
}

#[tokio::test]
async fn initial_append_without_model_is_rejected_immediately() {
    let (_directory, registry, provider, router) = setup().await;
    for seqno in [0, -1] {
        let response = tokio::time::timeout(
            Duration::from_secs(2),
            router.clone().oneshot(heartbeat(seqno)),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn bidi_http_accepts_shell_output_with_invalid_utf8() {
    let (_directory, registry, provider, router) = setup().await;
    provider.push_pending();
    let run = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("invalid-shell-utf8-http".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "plugin:test/provider/model".into(),
                    ..Default::default()
                }),
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "Keep the session open for the shell stream.".into(),
                                message_id: "initial-message".into(),
                                mode: pb::AgentMode::Agent as i32,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    };
    let initial = router
        .clone()
        .oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(append_payload(
                    run.encode_to_vec(),
                    0,
                    "invalid-shell-utf8-http",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(initial.status(), StatusCode::OK);

    let stdout = wire_field(1, b"before-\xe4\xb8\xad-\xff-after");
    let shell_stream = wire_field(1, &stdout);
    let exec_message = wire_field(14, &shell_stream);
    let payload = wire_field(2, &exec_message);
    let response = router
        .oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(append_payload(
                    payload,
                    1,
                    "invalid-shell-utf8-http",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(registry.local("invalid-shell-utf8-http").await.is_some());
    registry.shutdown().await;
}

#[tokio::test]
async fn later_append_waits_for_matching_upstream_route() {
    let (_directory, registry, provider, router) = setup().await;
    let mut request = heartbeat(1);
    // An invalid URL exercises upstream dispatch without contacting a service.
    request.headers_mut().insert(
        "x-server-upstream-url",
        "http://invalid.example".parse().unwrap(),
    );
    let mut response = Box::pin(router.oneshot(request));
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut response)
            .await
            .is_err()
    );
    registry.mark_upstream("unrelated-request").unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut response)
            .await
            .is_err()
    );
    registry.mark_upstream("overtaken-upload").unwrap();
    let response = tokio::time::timeout(Duration::from_secs(2), response)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert!(String::from_utf8_lossy(&body).contains("upstream URL must target a Cursor HTTPS host"));
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn orphan_followup_times_out_without_creating_a_transport() {
    let (_directory, registry, provider, router) = setup().await;
    let (append, stream) = tokio::time::timeout(Duration::from_secs(35), async {
        tokio::join!(
            router.clone().oneshot(heartbeat(1)),
            router.oneshot(run_sse("overtaken-upload"))
        )
    })
    .await
    .unwrap();
    for response in [append.unwrap(), stream.unwrap()] {
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        assert!(String::from_utf8_lossy(&body)
            .contains("timed out waiting for the initial BidiAppend model selection"));
    }
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(!registry.upstream("overtaken-upload"));
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn cancelled_wait_does_not_create_or_replay_a_transport() {
    let (_directory, registry, provider, router) = setup().await;
    let mut waiting = Box::pin(router.clone().oneshot(heartbeat(1)));
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut waiting)
            .await
            .is_err()
    );
    drop(waiting);
    registry.mark_upstream("overtaken-upload").unwrap();
    let mut next = heartbeat(1);
    next.headers_mut().insert(
        "x-server-upstream-url",
        "http://invalid.example".parse().unwrap(),
    );
    let response = tokio::time::timeout(Duration::from_secs(2), router.oneshot(next))
        .await
        .unwrap()
        .unwrap();
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert!(String::from_utf8_lossy(&body).contains("upstream URL must target a Cursor HTTPS host"));
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

fn run_sse(id: &str) -> Request<Body> {
    Request::post(RUN_SSE)
        .header(header::CONTENT_TYPE, "application/proto")
        .header("x-server-upstream-url", "http://invalid.example")
        .body(Body::from(
            pb::BidiRequestId {
                request_id: id.into(),
            }
            .encode_to_vec(),
        ))
        .unwrap()
}

#[tokio::test]
async fn run_sse_rejects_empty_id_without_waiting_for_an_append() {
    let (_dir, registry, _, app) = setup().await;
    let response = tokio::time::timeout(Duration::from_secs(1), app.oneshot(run_sse("")))
        .await
        .expect("empty ID waited indefinitely")
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    registry.shutdown().await;
}

#[tokio::test]
async fn orphan_run_sse_stops_waiting_at_shutdown() {
    let (_dir, registry, _, app) = setup().await;
    let mut pending = Box::pin(app.oneshot(run_sse("no-append")));
    assert!(
        tokio::time::timeout(Duration::from_millis(80), &mut pending)
            .await
            .is_err()
    );
    registry.shutdown().await;
    let response = tokio::time::timeout(Duration::from_secs(1), pending)
        .await
        .expect("shutdown left an orphan stream waiting")
        .unwrap();
    assert!(!response.status().is_success());
    assert!(registry.local("no-append").await.is_none());
}

#[tokio::test]
async fn failed_run_sse_dispatch_preserves_a_pending_official_upload() {
    let (_dir, registry, _, app) = setup().await;
    let id = "dispatch-error";
    let generation = registry.mark_upstream(id).unwrap();
    let response = app.oneshot(run_sse(id)).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(registry.upstream(id));
    registry.reject_upstream(id, generation);
    assert!(!registry.upstream(id));
    registry.shutdown().await;
}

#[tokio::test]
async fn dropped_unpolled_run_sse_body_disconnects_the_local_transport() {
    let (_dir, registry, _, app) = setup().await;
    let _handle = registry.get_or_create("dropped").await.unwrap();
    let response = app.oneshot(run_sse("dropped")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    drop(response);
    tokio::time::timeout(Duration::from_secs(1), async {
        while registry.local("dropped").await.is_some() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("dropped response retained its transport");
    registry.shutdown().await;
}

#[tokio::test]
async fn replacing_an_http_stream_does_not_disconnect_its_live_replacement() {
    let (_dir, registry, _, app) = setup().await;
    let handle = registry.get_or_create("shared").await.unwrap();
    let first = app.clone().oneshot(run_sse("shared")).await.unwrap();
    let second = app.oneshot(run_sse("shared")).await.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(second.status(), StatusCode::OK);
    let mut observer = handle.subscribe();
    drop(first);
    assert!(
        tokio::time::timeout(Duration::from_millis(150), observer.recv())
            .await
            .is_err(),
        "the first stream disconnected the shared transport"
    );
    let frame = connect::encode_message(&pb::AgentServerMessage::default()).unwrap();
    assert!(handle.emit_frame(frame.clone()));
    let mut remaining = second.into_body().into_data_stream();
    assert_eq!(remaining.next().await.unwrap().unwrap(), frame);
    drop(remaining);
    tokio::time::timeout(Duration::from_secs(2), async {
        while registry.local("shared").await.is_some() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("last HTTP stream should release the connection");
    registry.shutdown().await;
}

async fn wait_for_trace(
    registry: &TransportRegistry,
    id: &str,
    ready: fn(&CursorRunTraceSummary) -> bool,
) -> CursorRunTraceSummary {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let trace = registry.store().cursor_trace(id).await.unwrap();
            if let Some(trace) = trace.filter(ready) {
                return trace;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("Cursor trace {id} did not reach the expected state"))
}

async fn finished_trace(registry: &TransportRegistry, id: &str) -> CursorRunTraceSummary {
    wait_for_trace(registry, id, |trace| trace.finished_at_ms.is_some()).await
}

#[tokio::test]
async fn replacement_run_sse_records_one_complete_transport_trace() {
    use cursor_server::cursor::protocol::events;

    let (_dir, registry, _, app) = setup().await;
    let id = "trace-replacement";
    let store = registry.store();
    store.set_detailed_logging(true).await.unwrap();
    assert!(store
        .start_cursor_trace_if_detailed(id, Some("fixture"), "local_byok", Some("test"))
        .await
        .unwrap());
    let handle = registry.get_or_create(id).await.unwrap();
    let text_frame = |text: &str| {
        let message = events::response_event(
            &ModelEvent::TextDelta(text.into()),
            "fixture",
            &Default::default(),
        )
        .unwrap()
        .unwrap();
        connect::encode_message(&message).unwrap()
    };
    let first = text_frame("Hello");
    let next = text_frame(" world");
    let end = connect::encode_end_stream();

    let mut old = app
        .clone()
        .oneshot(run_sse(id))
        .await
        .unwrap()
        .into_body()
        .into_data_stream();
    assert!(handle.emit_frame(first.clone()));
    assert_eq!(old.next().await.unwrap().unwrap(), first);
    // Ensure the first chunk reached the trace before its replay. A subscriber-
    // owned trace now either records a duplicate or finishes with a stale error.
    assert_eq!(
        wait_for_trace(&registry, id, |trace| trace.response_event_count > 0)
            .await
            .response_event_count,
        1
    );

    let mut replacement = app
        .oneshot(run_sse(id))
        .await
        .unwrap()
        .into_body()
        .into_data_stream();
    assert_eq!(replacement.next().await.unwrap().unwrap(), first);
    drop(old);

    assert!(handle.emit_frame(next.clone()));
    assert_eq!(replacement.next().await.unwrap().unwrap(), next);
    assert!(handle.emit_frame(end.clone()));
    assert_eq!(replacement.next().await.unwrap().unwrap(), end);
    assert!(replacement.next().await.is_none());

    let trace = finished_trace(&registry, id).await;
    assert_eq!(trace.status, "completed", "{trace:?}");
    assert_eq!(trace.error_message, None);
    assert_eq!(trace.http_status, Some(200));
    assert_eq!(trace.response_event_count, 3);
    let artifacts = store.cursor_trace_artifacts(id).await.unwrap();
    let chunks: Vec<_> = artifacts
        .iter()
        .filter(|artifact| artifact.artifact_type == "run_sse_chunk")
        .map(|artifact| artifact.data.as_slice())
        .collect();
    assert_eq!(chunks, [first.as_ref(), next.as_ref(), end.as_ref()]);
    registry.shutdown().await;
}

#[tokio::test]
async fn dropping_after_the_terminal_frame_does_not_issue_a_disconnect() {
    let (_dir, registry, _, app) = setup().await;
    let handle = registry.get_or_create("terminal").await.unwrap();
    let response = app.oneshot(run_sse("terminal")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body().into_data_stream();
    let end = connect::encode_end_stream();
    assert!(handle.emit_frame(end.clone()));
    assert_eq!(body.next().await.unwrap().unwrap(), end);
    drop(body);
    let mut observer = handle.subscribe();
    assert_eq!(observer.recv().await.unwrap(), end);
    assert!(
        tokio::time::timeout(Duration::from_millis(150), observer.recv())
            .await
            .is_err()
    );
    registry.shutdown().await;
}
