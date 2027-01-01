//! A pending official request must not receive or block local model-group turns.
use super::*;
use crate::{
    api::cursor::{proxy::CursorProxy, router_with_proxy},
    cursor::{protocol::proto::aiserver::v1 as ai, services::knowledge::KnowledgeService},
};
use axum::http::Request;
use tokio::sync::Notify;
use tower::ServiceExt;

const PATH: &str = "/aiserver.v1.BidiService/BidiAppend";

fn append(id: &str, model: &str) -> Request<Body> {
    let payload = ai::BidiAppendRequest {
        request_id: Some(ai::BidiRequestId {
            request_id: id.into(),
        }),
        data_binary: Client::run_request(id, &format!("{id}-conversation"), model).encode_to_vec(),
        ..Default::default()
    };
    Request::post(PATH)
        .header(header::CONTENT_TYPE, "application/proto")
        .body(Body::from(payload.encode_to_vec()))
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pending_official_request_and_model_group_use_separate_routes() {
    let f = Fixture::new(false).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = CursorProxy::test_upstream(
        NetworkClients::new(f.store.clone()),
        listener.local_addr().unwrap(),
    );
    let app = router_with_proxy(
        f.registry.clone(),
        proxy,
        KnowledgeService::with_root(f._directory.path().join("rules")).unwrap(),
    );
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let (started, ready) = (entered.clone(), release.clone());
    let upstream = Router::new().route(
        PATH,
        post(move |body: Bytes| async move {
            let req = ai::BidiAppendRequest::decode(body).unwrap();
            if req.request_id.unwrap().request_id != "official" {
                return StatusCode::BAD_REQUEST;
            }
            started.notify_one();
            ready.notified().await;
            StatusCode::ACCEPTED
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let official = tokio::spawn(app.clone().oneshot(append("official", "official-model")));
    tokio::time::timeout(Duration::from_secs(5), entered.notified())
        .await
        .unwrap();
    assert!(f.registry.upstream("official"));
    let response = app
        .clone()
        .oneshot(append("group", &f.alias_id))
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "group reached the official upstream"
    );
    assert!(!f.registry.upstream("group"));
    let mut client = f.client("group").await;
    client.seq = 1;
    let exec = client.read_exec().await;
    let result = client.finish_read(exec).await;
    assert!(!official.is_finished());
    let stale = app.oneshot(append("stale", "alias:deleted")).await.unwrap();
    assert_eq!(stale.status(), StatusCode::OK);
    assert!(!f.registry.upstream("stale"));
    release.notify_one();
    assert_eq!(
        official.await.unwrap().unwrap().status(),
        StatusCode::ACCEPTED
    );
    server.abort();
    assert_no_switch(&f, &client, result).await;
}

#[tokio::test]
async fn rejected_cancelled_and_unread_official_requests_release_their_routes() {
    let f = Fixture::new(false).await;
    f.store.set_detailed_logging(true).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = CursorProxy::test_upstream(
        NetworkClients::new(f.store.clone()),
        listener.local_addr().unwrap(),
    );
    let app = router_with_proxy(
        f.registry.clone(),
        proxy,
        KnowledgeService::with_root(f._directory.path().join("rules")).unwrap(),
    );
    let entered = Arc::new(Notify::new());
    let ready = entered.clone();
    const RUN: &str = "/agent.v1.AgentService/RunSSE";
    let upstream = Router::new()
        .route(
            PATH,
            post(move |body: Bytes| async move {
                let req = ai::BidiAppendRequest::decode(body).unwrap();
                match req.request_id.unwrap().request_id.as_str() {
                    "reject" => StatusCode::BAD_REQUEST,
                    "cancel" => {
                        ready.notify_one();
                        std::future::pending().await
                    }
                    _ => StatusCode::OK,
                }
            }),
        )
        .route(
            RUN,
            post(|body: Bytes| async move {
                // Only the downstream response is left unread. The upstream
                // must consume the upload before the next pooled request.
                let request = pb::BidiRequestId::decode(body).unwrap();
                assert_eq!(request.request_id, "unread");
                "unread response"
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let rejected = app
        .clone()
        .oneshot(append("reject", "official-model"))
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
    assert!(!f.registry.upstream("reject"));
    let cancelled = tokio::spawn(app.clone().oneshot(append("cancel", "official-model")));
    tokio::time::timeout(Duration::from_secs(5), entered.notified())
        .await
        .unwrap();
    assert!(f.registry.upstream("cancel"));
    cancelled.abort();
    assert!(cancelled.await.unwrap_err().is_cancelled());
    assert!(!f.registry.upstream("cancel"));

    let abandoned = app
        .clone()
        .oneshot(append("abandoned", "official-model"))
        .await
        .unwrap();
    assert_eq!(abandoned.status(), StatusCode::OK);
    assert!(f.registry.upstream("abandoned"));

    let accepted = app
        .clone()
        .oneshot(append("unread", "official-model"))
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::OK);
    assert!(f.registry.upstream("unread"));
    let sse = || {
        Request::post(RUN)
            .header(header::CONTENT_TYPE, "application/proto")
            .body(Body::from(
                pb::BidiRequestId {
                    request_id: "unread".into(),
                }
                .encode_to_vec(),
            ))
            .unwrap()
    };
    let duplicate = app.clone().oneshot(sse()).await.unwrap();
    assert_eq!(duplicate.status(), StatusCode::OK);
    let response = app.clone().oneshot(sse()).await.unwrap();
    let active = f.registry.wait_route("unread").await.unwrap();
    let retry = app
        .clone()
        .oneshot(append("unread", "official-model"))
        .await
        .unwrap();
    assert_eq!(retry.status(), StatusCode::OK);
    assert_eq!(
        active,
        f.registry.wait_route("unread").await.unwrap(),
        "a retried upload detached the active stream"
    );
    let conflict = app
        .clone()
        .oneshot(append("unread", &f.alias_id))
        .await
        .unwrap();
    assert_eq!(conflict.status(), StatusCode::BAD_REQUEST);
    assert!(f.registry.local("unread").await.is_none());
    assert_eq!(response.status(), StatusCode::OK);
    assert!(f.registry.upstream("unread"));
    tokio::time::timeout(Duration::from_secs(35), async {
        while f.registry.upstream("abandoned") {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("accepted request never subscribed to RunSSE retained its route");
    assert!(
        f.registry.upstream("unread"),
        "active response lost its route"
    );
    drop(duplicate);
    assert!(
        f.registry.upstream("unread"),
        "a second live stream still owns the route"
    );
    drop(response);
    assert!(!f.registry.upstream("unread"));
    assert!(f.fake.calls.lock().unwrap().is_empty());
    let stopping = app
        .oneshot(append("stopping", "official-model"))
        .await
        .unwrap();
    assert_eq!(stopping.status(), StatusCode::OK);
    server.abort();
    f.registry.shutdown().await;
    for id in ["reject", "cancel", "abandoned", "unread", "stopping"] {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(trace) = f.store.cursor_trace(id).await.unwrap() {
                    if trace.finished_at_ms.is_some() {
                        assert_eq!(trace.route, "cursor_official");
                        assert_eq!(trace.status, "error");
                        assert!(trace.request_bytes > 0);
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("orphaned official trace: {id}"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn review_siblings_can_use_official_and_local_models_under_one_parent() {
    let f = Fixture::new(false).await;
    let local = f
        .store
        .models()
        .await
        .unwrap()
        .into_iter()
        .find(|model| model.model_id == "primary")
        .unwrap();
    let review = |id: &str, model: &str| {
        let mut msg = Client::run_request(id, &format!("{id}-conversation"), model);
        let Some(pb::agent_client_message::Message::RunRequest(run)) = msg.message.as_mut() else {
            unreachable!()
        };
        run.subagent_type_name = Some("generalPurpose".into());
        let payload = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: id.into(),
            }),
            data_binary: msg.encode_to_vec(),
            ..Default::default()
        };
        Request::post(PATH)
            .header(header::CONTENT_TYPE, "application/proto")
            .header("x-parent-request-id", "review")
            .header("x-parent-agent-tool-call-id", id)
            .body(Body::from(payload.encode_to_vec()))
            .unwrap()
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let app = router_with_proxy(
        f.registry.clone(),
        CursorProxy::test_upstream(
            NetworkClients::new(f.store.clone()),
            listener.local_addr().unwrap(),
        ),
        KnowledgeService::with_root(f._directory.path().join("rules")).unwrap(),
    );
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let (started, ready) = (entered.clone(), release.clone());
    let upstream = Router::new().route(
        PATH,
        post(move |headers: axum::http::HeaderMap, body: Bytes| {
            let (started, ready) = (started.clone(), ready.clone());
            async move {
                let req = ai::BidiAppendRequest::decode(body).unwrap();
                assert_eq!(req.request_id.unwrap().request_id, "remote");
                assert_eq!(headers["x-parent-request-id"], "review");
                assert_eq!(headers["x-parent-agent-tool-call-id"], "remote");
                started.notify_one();
                ready.notified().await;
                StatusCode::ACCEPTED
            }
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let official = tokio::spawn(app.clone().oneshot(review("remote", "official-model")));
    tokio::time::timeout(Duration::from_secs(5), entered.notified())
        .await
        .unwrap();
    let response = app
        .oneshot(review("local", &local.model_hash))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut client = f.client("local").await;
    let parent = client.handle.parent().unwrap();
    assert_eq!(parent.request_id.as_deref(), Some("review"));
    assert_eq!(parent.tool_call_id.as_deref(), Some("local"));
    client.seq = 1;
    let exec = client.read_exec().await;
    let result = client.finish_read(exec).await;
    assert!(result.get("error").is_none(), "{result}");
    assert_eq!(client.exec_count, 1);
    assert!(!official.is_finished());
    release.notify_one();
    assert_eq!(
        official.await.unwrap().unwrap().status(),
        StatusCode::ACCEPTED
    );
    server.abort();
    f.registry.shutdown().await;
}

#[tokio::test]
async fn failed_initial_upload_cannot_detach_a_live_official_stream() {
    let f = Fixture::new(false).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let app = router_with_proxy(
        f.registry.clone(),
        CursorProxy::test_upstream(
            NetworkClients::new(f.store.clone()),
            listener.local_addr().unwrap(),
        ),
        KnowledgeService::with_root(f._directory.path().join("rules")).unwrap(),
    );
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let (started, ready) = (entered.clone(), release.clone());
    let upstream = Router::new()
        .route(
            PATH,
            post(move |body: Bytes| {
                let (started, ready) = (started.clone(), ready.clone());
                async move {
                    let req = ai::BidiAppendRequest::decode(body).unwrap();
                    if req.append_seqno > 0 {
                        return StatusCode::ACCEPTED;
                    }
                    started.notify_one();
                    if req.request_id.unwrap().request_id == "cancel-upload" {
                        std::future::pending::<()>().await;
                    }
                    ready.notified().await;
                    StatusCode::SERVICE_UNAVAILABLE
                }
            }),
        )
        .route(
            "/agent.v1.AgentService/RunSSE",
            post(|_: Bytes| async { "response" }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    for id in ["cancel-upload", "reject-upload"] {
        let initial = tokio::spawn(app.clone().oneshot(append(id, "official-model")));
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        let subscription = Request::post("/agent.v1.AgentService/RunSSE")
            .body(Body::from(
                pb::BidiRequestId {
                    request_id: id.into(),
                }
                .encode_to_vec(),
            ))
            .unwrap();
        let stream = app.clone().oneshot(subscription).await.unwrap();
        assert_eq!(stream.status(), StatusCode::OK);
        if id == "cancel-upload" {
            initial.abort();
            assert!(initial.await.unwrap_err().is_cancelled());
        } else {
            release.notify_one();
            assert_eq!(
                initial.await.unwrap().unwrap().status(),
                StatusCode::SERVICE_UNAVAILABLE
            );
        }

        let follow_up = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: id.into(),
            }),
            append_seqno: 1,
            data_binary: pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ClientHeartbeat(
                    Default::default(),
                )),
            }
            .encode_to_vec(),
            ..Default::default()
        };
        let request = Request::post(PATH)
            .body(Body::from(follow_up.encode_to_vec()))
            .unwrap();
        let response = tokio::time::timeout(Duration::from_secs(3), app.clone().oneshot(request))
            .await
            .expect("follow-up lost its active upstream route")
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let conflict = app.clone().oneshot(append(id, &f.alias_id)).await.unwrap();
        assert_eq!(conflict.status(), StatusCode::BAD_REQUEST, "{id}");
        drop(stream);
        assert!(!f.registry.upstream(id));
        let reused = app.clone().oneshot(append(id, &f.alias_id)).await.unwrap();
        assert_eq!(reused.status(), StatusCode::OK);
        assert!(f.registry.local(id).await.is_some());
    }
    server.abort();
    assert!(f.fake.calls.lock().unwrap().is_empty());
    f.registry.shutdown().await;
}
