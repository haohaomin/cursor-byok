use super::*;
use crate::model::ModelRunState;
use futures_util::{SinkExt, StreamExt};
use hudsucker::tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{Request, Response},
        Message,
    },
};

enum Observed {
    Frame(usize, Value),
    Closed,
}

struct Peer {
    url: String,
    observations: mpsc::UnboundedReceiver<Observed>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Peer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn fixture() -> (tempfile::TempDir, HostContext, Peer) {
    let (directory, mut host) = super::super::network_tests::host().await;
    host.network_hosts = Arc::new(HashSet::from(["127.0.0.1".into()]));
    let certificate = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    host.clients
        .trust_websocket_test_root(
            INVOCATION_TIMEOUT,
            Some(Duration::from_secs(30)),
            reqwest::Certificate::from_pem(certificate.cert.pem().as_bytes()).unwrap(),
        )
        .await;
    use hudsucker::rustls::{crypto::aws_lc_rs, pki_types::PrivateKeyDer, ServerConfig};
    let config = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![certificate.cert.der().clone()],
            PrivateKeyDer::try_from(certificate.signing_key.serialize_der()).unwrap(),
        )
        .unwrap();
    let tls = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("wss://{}/responses", listener.local_addr().unwrap());
    let (sender, observations) = mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        let mut sockets = tokio::task::JoinSet::new();
        let mut connection = 0;
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let (tcp, _) = accepted.unwrap();
                    connection += 1;
                    let tls = tls.clone(); let sender = sender.clone();
                    sockets.spawn(async move {
                        let Ok(tls) = tls.accept(tcp).await else { return };
                        serve(tls, connection, sender).await;
                    });
                }
                result = sockets.join_next(), if !sockets.is_empty() => { result.unwrap().unwrap(); }
            }
        }
    });
    (
        directory,
        host,
        Peer {
            url,
            observations,
            task,
        },
    )
}

// tungstenite requires its concrete HTTP error response type in this callback.
#[allow(clippy::result_large_err)]
async fn serve<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    stream: S,
    connection: usize,
    sender: mpsc::UnboundedSender<Observed>,
) {
    let socket = accept_hdr_async(stream, |request: &Request, response: Response| {
        assert_eq!(request.headers()["authorization"], "Bearer isolated-key");
        if matches!(request.uri().path(), "/quota" | "/truncated") {
            let mut response = hudsucker::tokio_tungstenite::tungstenite::http::Response::new(
                Some("quota-test".into()),
            );
            *response.status_mut() = 429.try_into().unwrap();
            response
                .headers_mut()
                .insert("retry-after", "37".parse().unwrap());
            if request.uri().path() == "/truncated" {
                response
                    .headers_mut()
                    .insert("content-length", "100".parse().unwrap());
            }
            return Err(response);
        }
        Ok(response)
    })
    .await;
    let Ok(mut socket) = socket else { return };
    let mut turn = 0;
    while let Some(Ok(message)) = socket.next().await {
        let Message::Text(text) = message else {
            continue;
        };
        let body: Value = serde_json::from_str(&text).unwrap();
        sender
            .send(Observed::Frame(connection, body.clone()))
            .unwrap();
        turn += 1;
        let id = format!("response-{connection}-{turn}");
        let mut events = vec![json!({"type":"response.created","response":{"id":id}})];
        if body["model"] == "tool" && turn == 1 {
            let item = json!({"type":"function_call","id":"item-one","call_id":"call-one","name":"read","arguments":"{}"});
            events.push(json!({"type":"response.output_item.done","output_index":0,"item":item}));
            events.push(json!({"type":"response.completed","response":{"id":id,"output":[item]}}));
        } else if body["model"] == "tool" {
            // Only the content part carries the final text after the tool result.
            events.push(json!({"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"已"}));
            events.push(json!({"type":"response.content_part.done","output_index":0,"content_index":0,"part":{"type":"output_text","text":"已读取"}}));
            events.push(json!({"type":"response.completed","response":{"id":id}}));
        } else if body["model"] != "hold" {
            let terminal = if body["model"] == "incomplete" {
                "response.incomplete"
            } else {
                "response.completed"
            };
            events.push(json!({"type":"response.output_text.delta","delta":"one"}));
            events.push(json!({"type":terminal,"response":{"id":id,"output":[{"type":"message","id":"message-id","role":"assistant","content":[{"type":"output_text","text":"one"}]}]}}));
        }
        for event in events {
            if socket
                .send(Message::Text(event.to_string().into()))
                .await
                .is_err()
            {
                break;
            }
        }
    }
    let _ = sender.send(Observed::Closed);
}

fn body() -> Value {
    json!({"model":"probe","instructions":"test","stream":true,"store":false,"input":[{"role":"user","content":[{"type":"input_text","text":"hi"}]}],"tools":[]})
}
fn params(url: &str, body: Value) -> Value {
    json!({"url":url,"method":"POST","headers":{"authorization":"Bearer isolated-key"},"body":body.to_string()})
}

async fn invocation(
    host: &HostContext,
    id: &str,
    run: Arc<ModelRunState>,
    scope: &str,
) -> CancellationToken {
    let cancellation = CancellationToken::new();
    host.invocations.lock().await.insert(
        id.into(),
        Arc::new(InvocationState {
            run: Some(run),
            scope: scope.into(),
            cancellation: cancellation.clone(),
            recorder: None,
            recorder_claimed: AtomicBool::new(false),
        }),
    );
    cancellation
}

async fn finish(host: &HostContext, request_id: &str, stream: &Value) {
    loop {
        let chunk = host
            .call(request_id, "network.stream.read", stream.clone())
            .await
            .unwrap();
        if chunk["lines"][0].as_str().is_some_and(|line| {
            line.contains("response.completed") || line.contains("response.incomplete")
        }) {
            break;
        }
    }
    host.call(request_id, "network.stream.complete", stream.clone())
        .await
        .unwrap();
    host.call(request_id, "network.stream.close", stream.clone())
        .await
        .unwrap();
}

async fn frame(peer: &mut Peer) -> (usize, Value) {
    loop {
        match tokio::time::timeout(Duration::from_secs(10), peer.observations.recv())
            .await
            .unwrap()
            .unwrap()
        {
            Observed::Frame(connection, body) => return (connection, body),
            Observed::Closed => {}
        }
    }
}

#[tokio::test]
async fn responses_reuses_wss_only_after_ack_and_isolates_account_scope_and_runs() {
    let (_directory, host, mut peer) = fixture().await;
    let run = Arc::new(ModelRunState::default());
    invocation(&host, "first", run.clone(), "account-a").await;
    let opened = host
        .call("first", "network.stream.open", params(&peer.url, body()))
        .await
        .unwrap();
    assert_eq!(opened["status"], 101);
    assert!(host
        .call("first", "network.stream.complete", opened.clone())
        .await
        .is_err());
    assert!(host
        .call("other", "network.stream.read", opened.clone())
        .await
        .is_err());
    finish(&host, "first", &opened).await;
    let (first_connection, first) = frame(&mut peer).await;
    assert_eq!(first["type"], "response.create");
    assert!(first.get("stream").is_none());
    let mut next = body();
    next["input"].as_array_mut().unwrap().extend([
        json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"one"}]}),
        json!({"role":"user","content":[{"type":"input_text","text":"next"}]})
    ]);
    invocation(&host, "second", run.clone(), "account-a").await;
    let opened = host
        .call("second", "network.stream.open", params(&peer.url, next))
        .await
        .unwrap();
    finish(&host, "second", &opened).await;
    let (second_connection, second) = frame(&mut peer).await;
    assert_eq!(first_connection, second_connection);
    assert_eq!(
        second["previous_response_id"],
        format!("response-{first_connection}-1")
    );
    assert_eq!(second["input"].as_array().unwrap().len(), 1);
    for (request, run, scope) in [
        ("account-change", run, "account-b"),
        ("new-run", Arc::new(ModelRunState::default()), "account-b"),
    ] {
        invocation(&host, request, run, scope).await;
        let opened = host
            .call(request, "network.stream.open", params(&peer.url, body()))
            .await
            .unwrap();
        finish(&host, request, &opened).await;
        let (connection, body) = frame(&mut peer).await;
        assert_ne!(connection, first_connection);
        assert!(body.get("previous_response_id").is_none());
    }
}

#[tokio::test]
async fn incomplete_responses_reuse_the_socket_but_send_full_history_next() {
    let (_directory, host, mut peer) = fixture().await;
    let run = Arc::new(ModelRunState::default());
    let mut next = body();
    next["model"] = "incomplete".into();
    invocation(&host, "first", run.clone(), "account").await;
    let opened = host
        .call(
            "first",
            "network.stream.open",
            params(&peer.url, next.clone()),
        )
        .await
        .unwrap();
    finish(&host, "first", &opened).await;
    let (first_connection, _) = frame(&mut peer).await;
    next["input"].as_array_mut().unwrap().extend([
        json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"one"}]}),
        json!({"role":"user","content":[{"type":"input_text","text":"continue"}]})
    ]);
    invocation(&host, "second", run, "account").await;
    let opened = host
        .call(
            "second",
            "network.stream.open",
            params(&peer.url, next.clone()),
        )
        .await
        .unwrap();
    finish(&host, "second", &opened).await;
    let (second_connection, second) = frame(&mut peer).await;
    assert_eq!(first_connection, second_connection);
    assert!(second.get("previous_response_id").is_none());
    assert_eq!(second["input"], next["input"]);
}

#[tokio::test]
async fn responses_preserves_upgrade_errors_and_rejects_undeclared_or_insecure_hosts() {
    let (_directory, host, peer) = fixture().await;
    invocation(&host, "call", Arc::new(ModelRunState::default()), "account").await;
    for url in [
        "ws://127.0.0.1/",
        "wss://forbidden.invalid/",
        "wss://user:password@127.0.0.1/",
    ] {
        assert!(host
            .call("call", "network.stream.open", params(url, body()))
            .await
            .is_err());
    }
    assert!(host
        .call("unknown", "network.stream.open", params(&peer.url, body()))
        .await
        .is_err());
    let rejected = host
        .call(
            "call",
            "network.stream.open",
            params(&peer.url.replace("/responses", "/quota"), body()),
        )
        .await
        .unwrap();
    assert_eq!(rejected["status"], 429);
    assert_eq!(rejected["headers"]["retry-after"], "37");
    assert_eq!(rejected["body"], "quota-test");
    assert!(rejected["streamId"].is_null());
}

#[tokio::test]
async fn truncated_upgrade_body_preserves_status_and_headers_for_the_plugin() {
    let (_directory, host, peer) = fixture().await;
    invocation(&host, "call", Arc::new(ModelRunState::default()), "account").await;
    let rejected = host
        .call(
            "call",
            "network.stream.open",
            params(&peer.url.replace("/responses", "/truncated"), body()),
        )
        .await
        .unwrap();
    assert_eq!(rejected["status"], 429);
    assert_eq!(rejected["headers"]["retry-after"], "37");
    assert!(rejected["streamId"].is_null());
    let body = rejected["body"].as_str().unwrap();
    assert!(
        body.contains("could not read upstream error body"),
        "{body}"
    );
    assert!(!body.contains("quota-test"));
}

#[tokio::test]
async fn cancelling_a_pending_responses_read_drops_the_socket_and_never_commits() {
    let (_directory, host, mut peer) = fixture().await;
    let cancellation =
        invocation(&host, "call", Arc::new(ModelRunState::default()), "account").await;
    let mut request = body();
    request["model"] = "hold".into();
    let opened = host
        .call("call", "network.stream.open", params(&peer.url, request))
        .await
        .unwrap();
    let _ = frame(&mut peer).await;
    host.call("call", "network.stream.read", opened.clone())
        .await
        .unwrap();
    cancellation.cancel();
    assert!(matches!(
        host.call("call", "network.stream.read", opened.clone())
            .await,
        Err(Error::Cancelled)
    ));
    assert!(host
        .call("call", "network.stream.complete", opened)
        .await
        .is_err());
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), peer.observations.recv())
            .await
            .unwrap(),
        Some(Observed::Closed)
    ));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn real_worker_sdk_reuses_a_tls_responses_connection_across_tool_rounds() {
    let (directory, host, mut peer) = fixture().await;
    let executable =
        PathBuf::from(std::env::var_os("DENO_TEST_EXECUTABLE").expect("set DENO_TEST_EXECUTABLE"));
    let plugin_dir = directory.path().join("plugin");
    std::fs::create_dir(&plugin_dir).unwrap();
    let source = format!(
        r#"
import {{ defineProviderPlugin }} from 'cursor-byok:plugin';
import {{ streamOpenAiResponses }} from 'cursor-byok:protocol/openai-responses';
export default defineProviderPlugin({{providers:[{{id:'probe',displayName:'Probe',providerType:'openai',
async invoke(input,output,context) {{
 await streamOpenAiResponses({{url:{},model:input.model.id,request:input.request,headers:{{authorization:'Bearer isolated-key'}},extraBody:{{store:false}}}},output,context);
 return {{status:'completed'}};
}}}}]}});
"#,
        json!(peer.url)
    );
    std::fs::write(plugin_dir.join("main.ts"), source).unwrap();
    let entry = crate::plugin::catalog::PluginEntry {
        directory: plugin_dir.clone(), entry: plugin_dir.join("main.ts"), icon: String::new(),
        definition: serde_json::from_value(json!({"providers":[]})).unwrap(),
        manifest: serde_json::from_value(json!({"apiVersion":2,"id":"dev.websocket-test","name":"Test","version":"0.1.0","entry":"main.ts","icon":"icon.svg","permissions":{"network":["127.0.0.1"]}})).unwrap(),
    };
    let loader = PluginDefinitionLoader::for_test(directory.path()).unwrap();
    let worker = PluginWorker::new(&entry, executable, loader, host.clients.clone());
    let run = Arc::new(ModelRunState::default());
    let mut messages = vec![json!({"role":"user","content":[{"type":"text","text":"hi"}]})];
    let mut connections = Vec::new();
    for turn in 0..2 {
        let params = json!({"providerId":"probe","model":{"id":"tool"},"resource":{"id":"account-a"},"request":{
            "instructions":"test","messages":messages,"tools":[],"reasoning":{"enabled":false,"effort":null},"latency":"standard","maxOutputTokens":null,"cacheKey":null
        }});
        let mut items = worker
            .invoke_streaming(
                "provider.invoke",
                params,
                CancellationToken::new(),
                None,
                Some(run.clone()),
            )
            .await
            .unwrap();
        let mut done = false;
        let mut text = String::new();
        loop {
            match tokio::time::timeout(Duration::from_secs(20), items.recv())
                .await
                .unwrap()
                .unwrap()
            {
                WorkerStreamItem::Event(event) => {
                    if event["type"] == "text-delta" {
                        text.push_str(event["text"].as_str().unwrap());
                    }
                    if event["type"] == "done" {
                        done = true;
                    }
                }
                WorkerStreamItem::Result(result) => {
                    assert_eq!(result.unwrap()["status"], "completed");
                    assert!(done);
                    break;
                }
            }
        }
        let (connection, frame) = frame(&mut peer).await;
        connections.push(connection);
        if turn == 1 {
            assert!(frame.get("previous_response_id").is_some());
            assert_eq!(
                frame["input"],
                json!([{"type":"function_call_output","call_id":"call-one","output":"data"}])
            );
            assert_eq!(text, "已读取");
        }
        messages.extend([json!({"role":"assistant","text":"","thinking":"","replayState":null,"toolCalls":[{"index":0,"callId":"call-one","name":"read","arguments":{}}]}),json!({"role":"tool","callId":"call-one","name":"read","content":"data","isError":false,"parts":[]})]);
    }
    assert_eq!(connections[0], connections[1]);
    let pending = worker.invoke_streaming("provider.invoke", json!({
        "providerId":"probe","model":{"id":"hold"},"resource":{"id":"account-a"},"request":{
            "instructions":"test","messages":messages,"tools":[],"reasoning":{"enabled":false,"effort":null},
            "latency":"standard","maxOutputTokens":null,"cacheKey":null
        }
    }), CancellationToken::new(), None, Some(run)).await.unwrap();
    let _ = frame(&mut peer).await;
    drop(pending);
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), peer.observations.recv())
            .await
            .unwrap(),
        Some(Observed::Closed)
    ));
    assert!(worker.inner.host.responses.0.lock().await.is_empty());
    worker.stop().await;
}
