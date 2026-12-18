use super::*;

fn missing() -> Vec<Message> {
    events([
        json!({"type":"error","error":{"code":"previous_response_not_found","message":"Expired connection cache"}}),
    ])
}

#[tokio::test]
async fn explicit_missing_previous_response_replays_full_input_once() {
    let mut server = scripted_server(|number, round, _| {
        if round == 1 {
            missing()
        } else {
            reply(number, round)
        }
    })
    .await;
    let run = Arc::default();
    collect(
        &provider(&server.url),
        invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
    )
    .await;
    let first = server.frames.recv().await.unwrap();
    collect(
        &provider(&server.url),
        invocation(
            run,
            1,
            vec![
                user("u1", "hello"),
                assistant("reply-0-0"),
                user("u2", "continue"),
            ],
        ),
    )
    .await;
    let incremental = server.frames.recv().await.unwrap();
    let recovered = server.frames.recv().await.unwrap();
    assert_eq!(incremental["previous_response_id"], "resp_0_0");
    assert!(recovered.get("previous_response_id").is_none());
    assert_eq!(recovered["input"].as_array().unwrap().len(), 3);
    assert_eq!(recovered["input"][0], first["input"][0]);
    assert_eq!(server.accepted.load(Ordering::SeqCst), 1);
}

async fn failure(provider: &OpenAiResponsesProvider, invocation: ModelInvocation) -> String {
    tokio::time::timeout(
        Duration::from_secs(5),
        provider
            .stream(invocation, CancellationToken::new())
            .try_collect::<Vec<_>>(),
    )
    .await
    .expect("must finish within deadline")
    .unwrap_err()
    .to_string()
}

#[tokio::test]
async fn missing_response_recovery_is_bounded_and_failed_socket_is_discarded() {
    let mut server = scripted_server(|number, round, _| {
        if number == 0 && round > 0 {
            missing()
        } else {
            reply(number, round)
        }
    })
    .await;
    let run = Arc::default();
    collect(
        &provider(&server.url),
        invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
    )
    .await;
    let error = failure(
        &provider(&server.url),
        invocation(
            Arc::clone(&run),
            1,
            vec![
                user("u1", "hello"),
                assistant("reply-0-0"),
                user("u2", "continue"),
            ],
        ),
    )
    .await;
    assert!(error.contains("Expired connection cache"), "{error}");
    collect(
        &provider(&server.url),
        invocation(run, 2, vec![user("u3", "new request")]),
    )
    .await;
    let mut frames = Vec::new();
    while let Ok(frame) = server.frames.try_recv() {
        frames.push(frame);
    }
    assert_eq!(frames.len(), 4);
    assert!(frames[2].get("previous_response_id").is_none());
    assert!(frames[3].get("previous_response_id").is_none());
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn ambiguous_disconnect_does_not_replay_or_infer_success_from_finished_item() {
    let mut server = scripted_server(|number, round, _| {
        let mut messages = reply(number, round);
        messages.pop();
        messages.push(Message::Close(None));
        messages
    })
    .await;
    let mut call = invocation(Arc::default(), 0, vec![user("u1", "hello")]);
    call.require_explicit_completion = false;
    let error = failure(&provider(&server.url), call).await;
    assert!(error.contains("closed before"), "{error}");
    assert!(server.frames.try_recv().is_ok());
    assert!(server.frames.try_recv().is_err());
    assert_eq!(server.accepted.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn duplicate_old_completion_cannot_complete_the_next_request() {
    let server = scripted_server(|number, round, _| {
        let mut messages = reply(number, round);
        if number == 0 && round == 0 {
            messages.push(messages.last().unwrap().clone());
        }
        messages
    })
    .await;
    let run = Arc::default();
    collect(
        &provider(&server.url),
        invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
    )
    .await;
    let error = failure(
        &provider(&server.url),
        invocation(Arc::clone(&run), 1, vec![user("u2", "next")]),
    )
    .await;
    assert!(error.contains("before response.created"), "{error}");
    collect(
        &provider(&server.url),
        invocation(run, 2, vec![user("u3", "retry")]),
    )
    .await;
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn cancellation_and_dropping_the_stream_discard_unfinished_sockets() {
    for cancel in [false, true] {
        let mut server = scripted_server(|number, round, _| {
            if number == 0 {
                vec![]
            } else {
                reply(number, round)
            }
        })
        .await;
        let run = Arc::default();
        let cancellation = CancellationToken::new();
        let mut stream = provider(&server.url).stream(
            invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
            cancellation.clone(),
        );
        assert!(matches!(
            stream.next().await.unwrap().unwrap(),
            ModelEvent::Start { .. }
        ));
        tokio::time::timeout(Duration::from_secs(3), server.frames.recv())
            .await
            .unwrap()
            .unwrap();
        if cancel {
            cancellation.cancel();
            assert!(stream.next().await.is_none());
        }
        drop(stream);
        collect(
            &provider(&server.url),
            invocation(run, 1, vec![user("u2", "retry")]),
        )
        .await;
        assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
        assert!(server
            .frames
            .recv()
            .await
            .unwrap()
            .get("previous_response_id")
            .is_none());
    }
}

#[tokio::test]
async fn stalled_response_respects_deadline_and_does_not_poison_the_run() {
    let server = scripted_server(|number, round, _| {
        if number == 0 {
            vec![]
        } else {
            reply(number, round)
        }
    })
    .await;
    let run = Arc::default();
    let mut config = configuration(&server.url);
    config.request_timeout = Duration::from_millis(150);
    let short = OpenAiResponsesProvider::new(
        reqwest::Client::builder().no_proxy().build().unwrap(),
        config,
    );
    let error = failure(
        &short,
        invocation(Arc::clone(&run), 0, vec![user("u1", "hello")]),
    )
    .await;
    assert!(error.contains("timed out"), "{error}");
    collect(
        &provider(&server.url),
        invocation(run, 1, vec![user("u2", "retry")]),
    )
    .await;
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn manual_lineage_and_background_overrides_are_rejected_before_connecting() {
    let server = server().await;
    for (key, value) in [
        ("previous_response_id", json!("foreign")),
        ("conversation", json!("foreign")),
        ("stream_id", json!("foreign")),
        ("generate", json!(false)),
        ("type", json!("other")),
        ("background", json!(true)),
    ] {
        let mut call = invocation(Arc::default(), 0, vec![user("u1", "hello")]);
        call.request.model.extra_params[key] = value;
        assert!(failure(&provider(&server.url), call)
            .await
            .contains("remove previous_response_id"));
    }
    assert_eq!(server.accepted.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn websocket_upgrade_errors_do_not_redirect_or_fall_back_to_http_generation() {
    use axum::{
        http::{header::LOCATION, StatusCode},
        response::IntoResponse,
        Router,
    };
    for status in [
        StatusCode::UNAUTHORIZED,
        StatusCode::TOO_MANY_REQUESTS,
        StatusCode::FOUND,
    ] {
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        let app = Router::new().fallback(move |request: axum::extract::Request| {
            seen.fetch_add(1, Ordering::SeqCst);
            assert_eq!(request.method(), "GET");
            assert_eq!(request.uri().path(), "/v1/responses");
            async move {
                (
                    status,
                    [(LOCATION, "/must-not-follow")],
                    "isolated rejection",
                )
                    .into_response()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/v1/responses", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let error = failure(
            &provider(&url),
            invocation(Arc::default(), 0, vec![user("u1", "hello")]),
        )
        .await;
        task.abort();
        assert!(error.contains(&status.as_u16().to_string()), "{error}");
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn server_ping_is_answered_without_becoming_model_output() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/responses", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = accept_async(tcp).await.unwrap();
        assert!(matches!(
            socket.next().await.unwrap().unwrap(),
            Message::Text(_)
        ));
        socket
            .send(Message::Ping(b"heartbeat".as_slice().into()))
            .await
            .unwrap();
        assert_eq!(
            socket.next().await.unwrap().unwrap(),
            Message::Pong(b"heartbeat".as_slice().into())
        );
        for event in reply(0, 0) {
            socket.send(event).await.unwrap();
        }
    });
    let events = collect(
        &provider(&url),
        invocation(Arc::default(), 0, vec![user("u1", "hello")]),
    )
    .await;
    task.await.unwrap();
    let text: String = events
        .iter()
        .filter_map(|event| match event {
            ModelEvent::TextDelta(text) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "reply-0-0");
}

#[tokio::test]
async fn foreign_streams_and_mismatched_terminal_ids_are_rejected() {
    for invalid in [
        json!({"type":"response.created","stream_id":"foreign","response":{"id":"resp_wrong"}}),
        json!({"type":"response.completed","response":{"id":"resp_wrong","output":[]}}),
        json!({"type":"response.completed","response":{"output":[]}}),
    ] {
        let server = scripted_server(move |_,_,_| events([
            json!({"type":"response.created","response":{"id":"resp_current","status":"in_progress"}}),
            invalid.clone(),
        ])).await;
        let error = failure(
            &provider(&server.url),
            invocation(Arc::default(), 0, vec![user("u1", "hello")]),
        )
        .await;
        assert!(
            error.contains("unrequested stream") || error.contains("response ID"),
            "{error}"
        );
    }
}

#[tokio::test]
async fn wrong_argument_item_discards_the_incremental_socket_and_retries_full_input() {
    let server = scripted_server(|number, round, _| {
        if number != 0 || round != 1 {
            return reply(number, round);
        }
        events([
            json!({"type":"response.created","response":{"id":"resp_bad"}}),
            json!({"type":"response.output_item.added","output_index":0,
                   "item":{"type":"function_call","id":"fc_one","call_id":"call_one","name":"Read"}}),
            json!({"type":"response.function_call_arguments.delta","output_index":0,
                   "item_id":"fc_two","delta":"{\"path\":\"other.txt\"}"}),
            json!({"type":"response.completed","response":{"id":"resp_bad","output":[]}}),
        ])
    }).await;
    assert_full_retry(server, "item_id").await;
}

#[tokio::test]
async fn rejected_tool_completions_drop_the_socket_and_replay_full_history() {
    for (arguments, response) in [
        ("", json!({"status":"completed"})),
        ("{}", json!({"status":"failed"})),
        (
            "{}",
            json!({"status":"completed","error":{"message":"interrupted"}}),
        ),
    ] {
        let server = scripted_server(move |number, round, _| {
            if number != 0 || round != 1 {
                return reply(number, round);
            }
            let mut body = response.clone();
            body["id"] = json!("resp_bad");
            events([
                json!({"type":"response.created","response":{"id":"resp_bad"}}),
                json!({"type":"response.output_item.added","output_index":0,
                    "item":{"type":"function_call","call_id":"bad","name":"Write","arguments":arguments}}),
                json!({"type":"response.completed","response":body}),
            ])
        }).await;
        assert_full_retry(server, "OpenAI Responses").await;
    }
}

async fn assert_full_retry(mut server: Server, reason: &str) {
    let run = Arc::default();
    let provider = provider(&server.url);
    let first = user("u1", "hello");
    collect(
        &provider,
        invocation(Arc::clone(&run), 0, vec![first.clone()]),
    )
    .await;
    let history = vec![first, assistant("reply-0-0"), user("u2", "continue")];
    let error = failure(&provider, invocation(Arc::clone(&run), 1, history.clone())).await;
    assert!(error.contains(reason), "{error}");
    collect(&provider, invocation(run, 2, history)).await;
    let original = server.frames.recv().await.unwrap();
    let partial = server.frames.recv().await.unwrap();
    let retry = server.frames.recv().await.unwrap();
    assert_eq!(partial["previous_response_id"], "resp_0_0");
    assert_eq!(partial["input"].as_array().unwrap().len(), 1);
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
    assert!(retry.get("previous_response_id").is_none());
    assert_eq!(retry["input"].as_array().unwrap().len(), 3);
    assert_eq!(retry["input"][0], original["input"][0]);
    assert_eq!(retry["input"][2], partial["input"][0]);
    assert!(!retry.to_string().contains("other.txt"));
}

#[tokio::test]
async fn invalid_snapshot_tools_do_not_commit_the_websocket() {
    let item = json!({"type":"function_call","call_id":"call_1","name":"Read","arguments":"{}"});
    for (field, bad) in [
        ("type", "message"),
        ("call_id", "call_2"),
        ("name", "TodoWrite"),
        ("arguments", "{\"extra\":1}"),
        ("status", "incomplete"),
    ] {
        let original = item.clone();
        let mut changed = item.clone();
        changed[field] = json!(bad);
        let mut server = scripted_server(move |number, round, _| {
            if number != 0 || round != 0 { return reply(number,round); }
            events([
                json!({"type":"response.created","response":{"id":"resp_bad"}}),
                json!({"type":"response.output_item.done","output_index":0,"item":original}),
                json!({"type":"response.completed","response":{"id":"resp_bad","output":[changed]}}),
            ])
        }).await;
        let run = Arc::default();
        let provider = provider(&server.url);
        let error = failure(
            &provider,
            invocation(Arc::clone(&run), 0, vec![user("u", "read")]),
        )
        .await;
        assert!(error.contains("OpenAI Responses"), "{field}: {error}");
        collect(&provider, invocation(run, 1, vec![user("v", "retry")])).await;
        server.frames.recv().await.unwrap();
        let next = server.frames.recv().await.unwrap();
        assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
        assert!(next.get("previous_response_id").is_none());
    }
}

#[tokio::test]
async fn snapshot_unfinished_tool_followed_by_incomplete_is_length_not_retryable_error() {
    use cursor_server::provider::FinishReason;
    let server = scripted_server(|_, _, _| {
        events([
            json!({"type":"response.created","response":{"id":"resp_cut"}}),
            json!({"type":"response.output_item.done","output_index":0,"item":{
                "type":"function_call","call_id":"partial","name":"Read","status":"incomplete","arguments":"{"}}),
            json!({"type":"response.incomplete","response":{"id":"resp_cut","status":"incomplete",
                "incomplete_details":{"reason":"max_output_tokens"}}}),
        ])
    }).await;
    let result = collect(
        &provider(&server.url),
        invocation(Arc::default(), 0, vec![user("u", "read")]),
    )
    .await;
    assert!(matches!(
        result.last(),
        Some(ModelEvent::Done(FinishReason::Length))
    ));
    assert!(!result
        .iter()
        .any(|event| matches!(event, ModelEvent::ToolCallStart { .. })));
}
