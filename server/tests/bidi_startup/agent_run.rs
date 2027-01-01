//! One bidirectional Connect call owns both the upload and the response.
use super::*;
use std::io::Write;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

const LOCAL: &str = "plugin:test/provider/model";

fn run(model: &str) -> Bytes {
    turn(model, "duplex-user")
}

fn turn(model: &str, user: &str) -> Bytes {
    connect::encode_message(&pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("duplex-conversation".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: model.into(),
                    ..Default::default()
                }),
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "test direct Run".into(),
                                message_id: user.into(),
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
    })
    .unwrap()
}

fn request(body: Body) -> Request<Body> {
    Request::post("/agent.v1.AgentService/Run")
        .header(header::CONTENT_TYPE, "application/connect+proto")
        .header("x-request-id", "duplex")
        .header("x-server-upstream-url", "http://invalid.example")
        .body(body)
        .unwrap()
}

fn upload() -> (mpsc::Sender<Bytes>, Body) {
    let (tx, rx) = mpsc::channel(16);
    (
        tx,
        Body::from_stream(ReceiverStream::new(rx).map(Ok::<_, Infallible>)),
    )
}

async fn acknowledge(tx: &mpsc::Sender<Bytes>, kv: pb::KvServerMessage) {
    let ack = pb::KvClientMessage {
        id: kv.id,
        message: Some(pb::kv_client_message::Message::SetBlobResult(
            pb::SetBlobResult { error: None },
        )),
    };
    tx.send(
        connect::encode_message(&pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::KvClientMessage(ack)),
        })
        .unwrap(),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn split_gzip_run_and_live_kv_share_the_same_open_stream() {
    exercise_turns(None, false).await;
}

#[tokio::test]
async fn another_local_turn_can_start_on_the_existing_connection() {
    exercise_turns(Some(LOCAL), false).await;
}

#[tokio::test]
async fn a_local_stream_cannot_switch_to_an_official_model() {
    exercise_turns(Some("official-model"), false).await;
}

fn prewarm(requested: &str, details: &str) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::PrewarmRequest(
            pb::PrewarmRequest {
                conversation_id: Some("duplex-conversation".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: requested.into(),
                    ..Default::default()
                }),
                model_details: Some(pb::ModelDetails {
                    model_id: details.into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    }
}

#[tokio::test]
async fn prewarm_routes_duplex_before_the_first_run_and_does_not_generate() {
    exercise_turns(None, true).await;
}

async fn start_split_prewarm(app: &Router) {
    let response = app
        .clone()
        .oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .header("x-server-upstream-url", "http://invalid.example")
                .body(Body::from(append(prewarm("", LOCAL), 0)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn direct_run_releases_delivered_frames_while_split_streams_can_replay_them() {
    let (_dir, registry, _provider, app) = setup().await;
    let (tx, body) = upload();
    tx.send(connect::encode_message(&prewarm(LOCAL, LOCAL)).unwrap())
        .await
        .unwrap();
    let response = app.clone().oneshot(request(body)).await.unwrap();
    let mut stream = response.into_body().into_data_stream();
    let direct = registry.local("duplex").await.unwrap();
    let frame = connect::encode_message(&pb::AgentServerMessage::default()).unwrap();
    assert!(direct.emit_frame(frame.clone()));
    let delivered = tokio::time::timeout(Duration::from_secs(2), stream.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(delivered, frame);
    drop(delivered);
    // The asynchronous trace sink temporarily shares the delivered frame.
    tokio::time::timeout(Duration::from_secs(2), async {
        while !frame.is_unique() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("direct Run retained a delivered frame");

    drop(stream);
    start_split_prewarm(&app).await;
    let split = registry.local("overtaken-upload").await.unwrap();
    assert!(split.emit_frame(frame.clone()));
    let mut first = split.subscribe();
    assert_eq!(first.try_recv().unwrap(), frame);
    drop(first);
    let last = connect::encode_end_stream();
    assert!(split.emit_frame(last.clone()));
    let second = app.oneshot(run_sse("overtaken-upload")).await.unwrap();
    let replay = tokio::time::timeout(Duration::from_secs(2), to_bytes(second.into_body(), 4096))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(replay, [frame, last].concat());
    registry.shutdown().await;
}

#[tokio::test]
async fn prewarm_without_a_run_releases_the_split_route_even_with_heartbeats() {
    let (_dir, registry, provider, app) = setup().await;
    start_split_prewarm(&app).await;
    let stream = app
        .clone()
        .oneshot(run_sse("overtaken-upload"))
        .await
        .unwrap();
    assert_eq!(stream.status(), StatusCode::OK);
    tokio::task::yield_now().await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(28)).await;
    assert_eq!(
        app.oneshot(heartbeat(1)).await.unwrap().status(),
        StatusCode::OK
    );
    let wire = tokio::time::timeout(Duration::from_secs(4), to_bytes(stream.into_body(), 4096))
        .await
        .expect("heartbeat extended the prewarm deadline")
        .unwrap();
    tokio::time::resume();
    let frames = connect::decode_frames(&wire).unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[1].0, connect::END_STREAM_FLAG);
    assert_eq!(frames[1].1.as_ref(), b"{}");
    tokio::task::yield_now().await;
    assert!(registry.local("overtaken-upload").await.is_none());
    assert!(provider.requests().is_empty());
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runs")
        .fetch_one(registry.store().pool())
        .await
        .unwrap();
    assert_eq!(rows, 0);
    registry.shutdown().await;
}

async fn wait_for_recorded_upload(registry: &TransportRegistry, id: &str) {
    // Advancing Tokio time also advances SQLx's connection timeout. Let the
    // trace worker persist the upload before jumping past the RunSSE deadline.
    let trace = wait_for_trace(registry, id, |trace| trace.request_bytes > 0).await;
    assert!(trace.finished_at_ms.is_none());
}

#[tokio::test]
async fn rejected_official_upload_finishes_without_a_subscriber() {
    let (_dir, registry, _, app) = setup().await;
    registry.store().set_detailed_logging(true).await.unwrap();
    let id = "rejected-official";
    let payload = append_payload(run("official-model")[5..].to_vec(), 0, id);
    let response = app
        .oneshot(
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .header("x-server-upstream-url", "http://invalid.example")
                .body(Body::from(payload.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(!registry.upstream(id));
    let trace = finished_trace(&registry, id).await;
    assert_eq!(trace.status, "error");
    assert_eq!(trace.request_bytes, payload.len() as i64);
    assert_eq!(trace.response_bytes, 0);
    registry.shutdown().await;
}

#[tokio::test]
async fn replacing_a_response_stream_keeps_one_complete_trace() {
    let (_dir, registry, _, app) = setup().await;
    registry.store().set_detailed_logging(true).await.unwrap();
    let id = "shared-trace";
    registry
        .trace(id)
        .begin(Some("conversation"), "local_byok", Some(LOCAL));
    let handle = registry.get_or_create(id).await.unwrap();
    let mut first = app
        .clone()
        .oneshot(run_sse(id))
        .await
        .unwrap()
        .into_body()
        .into_data_stream();
    let frame = connect::encode_message(&pb::AgentServerMessage::default()).unwrap();
    assert!(handle.emit_frame(frame.clone()));
    assert_eq!(first.next().await.unwrap().unwrap(), frame);
    let second = app.oneshot(run_sse(id)).await.unwrap();
    drop(first);
    let end = connect::encode_end_stream();
    assert!(handle.emit_frame(end.clone()));
    let wire = to_bytes(second.into_body(), 4096).await.unwrap();
    assert_eq!(wire, [frame, end].concat());
    let trace = finished_trace(&registry, id).await;
    assert_eq!(trace.status, "completed");
    assert_eq!(trace.response_event_count, 2);
    assert_eq!(trace.response_bytes, wire.len() as i64);
    registry.shutdown().await;
}

#[tokio::test]
async fn split_failure_before_run_sse_is_delivered_until_the_original_deadline() {
    for subscribe in [true, false] {
        let (_dir, registry, provider, app) = setup().await;
        registry.store().set_detailed_logging(true).await.unwrap();
        let id = "early-error";
        let upload = |user| {
            Request::post(BIDI)
                .header(header::CONTENT_TYPE, "application/proto")
                .body(Body::from(append_payload(
                    turn(LOCAL, user)[5..].to_vec(),
                    0,
                    id,
                )))
                .unwrap()
        };
        let response = app.clone().oneshot(upload("")).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        // Observe completion without attaching the HTTP reader.
        let mut output = registry.local(id).await.unwrap().subscribe();
        let terminal = tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(frame) = output.recv().await {
                if frame[0] & connect::END_STREAM_FLAG != 0 {
                    return frame;
                }
            }
            panic!("missing terminal error");
        })
        .await
        .unwrap();
        assert!(String::from_utf8_lossy(&terminal).contains("no message_id"));
        let repeated = app.clone().oneshot(upload("other")).await.unwrap();
        assert_eq!(repeated.status(), StatusCode::BAD_REQUEST);
        wait_for_recorded_upload(&registry, id).await;
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(25)).await;
        assert!(registry.local(id).await.is_some());
        if subscribe {
            let response = app.oneshot(run_sse(id)).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
            assert!(bytes.ends_with(&terminal));
        } else {
            tokio::time::advance(Duration::from_secs(6)).await;
        }
        tokio::time::resume();
        tokio::time::timeout(Duration::from_secs(2), async {
            while registry.local(id).await.is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("completed split route retained");
        let trace = finished_trace(&registry, id).await;
        assert_eq!(trace.status, "error");
        assert_eq!(trace.response_event_count > 0, subscribe);
        assert!(provider.requests().is_empty());
        registry
            .mark_upstream(id)
            .expect("request ID must be reusable");
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn split_upload_without_run_sse_releases_its_id_but_a_live_stream_keeps_it() {
    for subscribe in [false, true] {
        let (_dir, registry, provider, app) = setup().await;
        registry.store().set_detailed_logging(true).await.unwrap();
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "split".into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta("done".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let id = "overtaken-upload";
        let response = app
            .clone()
            .oneshot(
                Request::post(BIDI)
                    .header(header::CONTENT_TYPE, "application/proto")
                    .body(Body::from(append_payload(run(LOCAL)[5..].to_vec(), 0, id)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        // Observe the pending checkpoint without opening an HTTP subscription.
        let mut observer = registry.local(id).await.unwrap().subscribe();
        tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(frame) = observer.recv().await {
                let (_, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
                if matches!(
                    pb::AgentServerMessage::decode(data).unwrap().message,
                    Some(pb::agent_server_message::Message::KvServerMessage(_))
                ) {
                    return;
                }
            }
            panic!("missing checkpoint");
        })
        .await
        .unwrap();
        wait_for_recorded_upload(&registry, id).await;
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(25)).await;
        assert_eq!(
            app.clone().oneshot(heartbeat(1)).await.unwrap().status(),
            StatusCode::OK
        );
        let stream = if subscribe {
            let stream = app.oneshot(run_sse(id)).await.unwrap();
            assert_eq!(stream.status(), StatusCode::OK);
            Some(stream)
        } else {
            None
        };
        tokio::time::advance(Duration::from_secs(10)).await;
        tokio::time::resume();
        if subscribe {
            tokio::time::sleep(Duration::from_millis(80)).await;
            assert!(registry.local(id).await.is_some());
        }
        drop(stream);
        tokio::time::timeout(Duration::from_secs(2), async {
            while registry.local(id).await.is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("split upload retained a route without a subscriber");
        let trace = finished_trace(&registry, id).await;
        assert_eq!(trace.status, "error");
        assert_eq!(trace.response_event_count, 0);
        registry
            .mark_upstream(id)
            .expect("request ID must be reusable");
        registry.shutdown().await;
    }
}

async fn exercise_turns(next: Option<&str>, warm: bool) {
    let (_dir, registry, provider, app) = setup().await;
    registry.store().set_detailed_logging(true).await.unwrap();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "direct".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("direct response".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    if next == Some(LOCAL) {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "next".into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta("next".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
    }
    let mut turns = 0;
    let (tx, body) = upload();
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(&run(LOCAL)[5..]).unwrap();
    let gzip = encoder.finish().unwrap();
    let mut wire = connect::encode_message(&pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ClientHeartbeat(
            pb::ClientHeartbeat {},
        )),
    })
    .unwrap()
    .to_vec();
    let run_offset = wire.len();
    wire.push(1);
    wire.extend_from_slice(&(gzip.len() as u32).to_be_bytes());
    wire.extend(gzip);
    let send_run = || async {
        for chunk in [&wire[..2], &wire[2..11], &wire[11..]] {
            tx.send(Bytes::copy_from_slice(chunk)).await.unwrap();
        }
    };
    if warm {
        tx.send(
            connect::encode_message(&prewarm("plugin:test/provider/warm", "official-model"))
                .unwrap(),
        )
        .await
        .unwrap();
    } else {
        send_run().await;
    }
    let mut req = request(body);
    req.headers_mut()
        .insert("connect-content-encoding", "gzip".parse().unwrap());
    req.headers_mut()
        .insert("x-parent-request-id", "parent".parse().unwrap());
    let response = tokio::time::timeout(Duration::from_secs(5), app.oneshot(req))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/connect+proto"
    );
    if warm {
        assert!(provider.requests().is_empty());
        send_run().await;
    }
    let parent = registry.local("duplex").await.unwrap().parent().unwrap();
    assert_eq!(parent.request_id.as_deref(), Some("parent"));
    let mut stream = response.into_body().into_data_stream();
    let mut text = String::new();
    let mut acks = 0;
    let mut checkpoint = false;
    let mut ended = false;
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(8), stream.next())
        .await
        .unwrap()
    {
        let chunk = chunk.unwrap();
        assert!(!ended);
        let (flags, payload) = connect::decode_frames(&chunk).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            if next == Some("official-model") {
                assert!(String::from_utf8_lossy(&payload).contains("cannot switch"));
            } else {
                assert_eq!(String::from_utf8_lossy(&payload), "{}");
            }
            ended = true;
            continue;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acks += 1;
                acknowledge(&tx, kv).await;
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::TextDelta(delta)) => {
                        text.push_str(&delta.text)
                    }
                    Some(pb::interaction_update::Message::TurnEnded(_)) => {
                        turns += 1;
                        if let (1, Some(model)) = (turns, next) {
                            tx.send(turn(model, "followup")).await.unwrap();
                        }
                    }
                    _ => {}
                }
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(_)) => {
                checkpoint = true
            }
            _ => {}
        }
    }
    assert!(ended && checkpoint && acks > 0 && tx.is_closed());
    let second = next == Some(LOCAL);
    assert_eq!(
        text,
        if second {
            "direct responsenext"
        } else {
            "direct response"
        }
    );
    assert_eq!(turns, 1 + usize::from(second));
    assert_eq!(provider.requests().len(), turns);
    let trace = finished_trace(&registry, "duplex").await;
    assert!(trace.duplex, "local Run misidentified as RunSSE");
    assert_eq!(trace.route, "local_byok");
    assert_eq!(trace.model_id.as_deref(), Some(LOCAL));
    assert_eq!(trace.request_bytes, (wire.len() - run_offset) as i64);
    let artifacts = registry
        .store()
        .cursor_trace_artifacts("duplex")
        .await
        .unwrap();
    let mut requests = artifacts
        .iter()
        .filter(|a| a.artifact_type == "run_request");
    let first = requests.next().unwrap();
    assert_eq!(first.data, wire[run_offset..]);
    assert_eq!(first.metadata["duplex"], true);
    assert!(requests.next().is_none());
    registry.shutdown().await;
}

#[tokio::test]
async fn malformed_or_oversized_runs_fail_before_dispatch() {
    let (_dir, registry, provider, app) = setup().await;
    for bytes in [
        vec![0, 0, 0],
        vec![0, 0, 0, 0, 3, 1],
        vec![0, 4, 0, 0, 1],
        vec![1, 0, 0, 0, 1, 0],
    ] {
        let response = app
            .clone()
            .oneshot(request(Body::from(bytes)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let wire = to_bytes(response.into_body(), 4096).await.unwrap();
        let (flags, data) = connect::decode_frames(&wire).unwrap().pop().unwrap();
        assert_eq!(flags, connect::END_STREAM_FLAG);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&data).unwrap()["error"]["code"],
            "invalid_argument"
        );
    }
    assert!(registry.local("duplex").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn dropping_a_run_stops_the_upload_and_cancels_the_provider() {
    let (_dir, registry, provider, app) = setup().await;
    provider.push_pending();
    let (tx, body) = upload();
    tx.send(run(LOCAL)).await.unwrap();
    let response = app.oneshot(request(body)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut stream = response.into_body().into_data_stream();
    tokio::time::timeout(Duration::from_secs(5), async {
        while provider.cancellations().is_empty() {
            tokio::select! {
                next = stream.next() => {
                    let wire = next.unwrap().unwrap();
                    let (flags, data) = connect::decode_frames(&wire).unwrap().pop().unwrap();
                    assert_eq!(flags,0);
                    if let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
                        pb::AgentServerMessage::decode(data).unwrap().message {
                        acknowledge(&tx,kv).await;
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(10)) => {}
            }
        }
    })
    .await
    .expect("model not started");
    drop(stream);
    tokio::time::timeout(Duration::from_secs(2), tx.closed())
        .await
        .expect("upload remained open");
    tokio::time::timeout(
        Duration::from_secs(3),
        provider.cancellations()[0].cancelled(),
    )
    .await
    .expect("provider was not cancelled");
    registry.shutdown().await;
}

#[tokio::test]
async fn unpolled_run_rejects_competing_uploads_and_releases_its_id_on_drop() {
    let (_dir, registry, provider, app) = setup().await;
    provider.push_pending();
    let (tx, body) = upload();
    tx.send(run(LOCAL)).await.unwrap();
    let response = app.clone().oneshot(request(body)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let other = app
        .clone()
        .oneshot(request(Body::from(run(LOCAL))))
        .await
        .unwrap();
    let wire = to_bytes(other.into_body(), 4096).await.unwrap();
    let (flags, data) = connect::decode_frames(&wire).unwrap().pop().unwrap();
    assert_eq!(flags, connect::END_STREAM_FLAG);
    assert!(String::from_utf8_lossy(&data).contains("already bound"));
    let split = app.oneshot(run_sse("duplex")).await.unwrap();
    assert_eq!(split.status(), StatusCode::NOT_FOUND);
    drop(response);
    tokio::time::timeout(Duration::from_secs(5), async {
        tx.closed().await;
        while registry.local("duplex").await.is_some() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    registry.shutdown().await;
}

#[tokio::test]
async fn malformed_late_frame_ends_only_the_current_run() {
    let (_dir, registry, provider, app) = setup().await;
    provider.push_pending();
    let (tx, body) = upload();
    tx.send(run(LOCAL)).await.unwrap();
    let response = app.oneshot(request(body)).await.unwrap();
    tx.send(Bytes::from_static(&[0, 0, 0, 0, 2, 1]))
        .await
        .unwrap();
    drop(tx);
    let wire = tokio::time::timeout(
        Duration::from_secs(5),
        to_bytes(response.into_body(), 1024 * 1024),
    )
    .await
    .unwrap()
    .unwrap();
    let frames = connect::decode_frames(&wire).unwrap();
    let (flags, data) = frames.last().unwrap();
    assert_eq!(*flags, connect::END_STREAM_FLAG);
    assert_eq!(
        frames
            .iter()
            .filter(|(flag, _)| *flag == connect::END_STREAM_FLAG)
            .count(),
        1
    );
    assert!(String::from_utf8_lossy(data).contains("truncated Connect frame"));
    registry.shutdown().await;
}

#[tokio::test]
async fn shutdown_interrupts_an_incomplete_first_frame() {
    let (_dir, registry, provider, app) = setup().await;
    let (tx, body) = upload();
    tx.send(Bytes::from_static(&[0, 0])).await.unwrap();
    let mut waiting = Box::pin(app.oneshot(request(body)));
    assert!(futures_util::poll!(&mut waiting).is_pending());
    registry.shutdown().await;
    let response = tokio::time::timeout(Duration::from_secs(1), waiting)
        .await
        .expect("shutdown left the initial upload open")
        .unwrap();
    assert!(tx.is_closed() && provider.requests().is_empty());
    let wire = to_bytes(response.into_body(), 4096).await.unwrap();
    let frames = connect::decode_frames(&wire).unwrap();
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].0, connect::END_STREAM_FLAG);
    let error: serde_json::Value = serde_json::from_slice(&frames[0].1).unwrap();
    assert_eq!(error["error"]["code"], "canceled");
}

#[tokio::test]
async fn partial_upload_does_not_extend_the_initial_deadline() {
    let (_dir, registry, provider, app) = setup().await;
    tokio::time::pause();
    let (tx, body) = upload();
    let mut waiting = Box::pin(app.oneshot(request(body)));
    assert!(futures_util::poll!(&mut waiting).is_pending());
    tokio::time::advance(Duration::from_secs(29)).await;
    tx.send(Bytes::from_static(&[0, 0])).await.unwrap();
    assert!(futures_util::poll!(&mut waiting).is_pending());
    tokio::time::advance(Duration::from_secs(2)).await;
    let response = tokio::time::timeout(Duration::from_secs(1), waiting)
        .await
        .expect("partial upload reset the deadline")
        .unwrap();
    tokio::time::resume();
    assert!(tx.is_closed() && provider.requests().is_empty());
    let wire = to_bytes(response.into_body(), 4096).await.unwrap();
    let frames = connect::decode_frames(&wire).unwrap();
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].0, connect::END_STREAM_FLAG);
    assert!(String::from_utf8_lossy(&frames[0].1).contains("timed out"));
    assert!(registry.local("duplex").await.is_none());
    registry.shutdown().await;
}
