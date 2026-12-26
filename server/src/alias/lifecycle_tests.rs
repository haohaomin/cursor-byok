//! Real SQLite + complete Cursor transport/runtime/RunEngine + localhost HTTP.
//! A test-only wrapper delays the old dispatch after real model resolution.
mod bidi;
mod gate;
use crate::{
    alias::{AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportHandle, TransportRegistry,
    },
    model::ModelConfigInput,
    network::NetworkClients,
    plugin::PluginRegistry,
    provider::ProviderRouter,
    store::Store,
};
use axum::{
    body::Body,
    extract::State,
    http::{header, StatusCode},
    response::Response,
    routing::post,
    Json, Router,
};
use bytes::Bytes;
use gate::{GatedRouter, Guard};
use prost::Message;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

#[derive(Default)]
struct HttpFixture {
    primary_calls: AtomicUsize,
    calls: Mutex<Vec<Value>>,
}

async fn answer(State(fake): State<Arc<HttpFixture>>, Json(body): Json<Value>) -> Response {
    fake.calls.lock().unwrap().push(body.clone());
    let primary = body["model"] == "primary";
    let tool_result = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["role"] == "tool");
    if primary && fake.primary_calls.fetch_add(1, Ordering::SeqCst) == 1 {
        return Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .body(Body::from("synthetic failure after the tool result"))
            .unwrap();
    }
    let mut chunks = vec![
        json!({"choices":[{"index":0,"delta":{"content":if primary {"PRIMARY_STARTED"} else {"BACKUP_AFTER_OUTPUT"}},"finish_reason":null}]}),
    ];
    if primary && !tool_result {
        chunks.push(json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"read-once","type":"function","function":{"name":"Read","arguments":"{\"path\":\"/tmp/audit.txt\"}"}}]},"finish_reason":null}]}));
        chunks.push(json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}));
    } else {
        chunks.push(json!({"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}));
    }
    chunks.push(json!({"choices":[],"usage":{"prompt_tokens":12345,"completion_tokens":7,"total_tokens":12352}}));
    let text = chunks
        .into_iter()
        .map(|c| format!("data: {c}\n\n"))
        .collect::<String>()
        + "data: [DONE]\n\n";
    Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream")
        .body(Body::from(text))
        .unwrap()
}

struct Fixture {
    _directory: tempfile::TempDir,
    store: Store,
    registry: TransportRegistry,
    fake: Arc<HttpFixture>,
    http: tokio::task::JoinHandle<()>,
    alias_id: String,
    gate: Arc<Guard>,
    calls: Arc<Mutex<Vec<crate::model::ModelInvocation>>>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.http.abort();
    }
}

impl Fixture {
    async fn new(gated: bool) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("audit.db").display()
        ))
        .await
        .unwrap();
        let fake = Arc::new(HttpFixture::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/v1/chat/completions", post(answer))
            .with_state(fake.clone());
        let http = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let mut targets = Vec::new();
        for name in ["primary", "backup"] {
            let input: ModelConfigInput = serde_json::from_value(json!({
                "display_name":name,"type":"openai","base_url":url,"api_key":"isolated-fake-key","tooltip_data":name,"model_id":name,
                "openai_endpoint":"/v1/chat/completions","context_window_tokens":200000,"max_completion_tokens":8000,
                "supports_images":true,"supports_tools":true
            })).unwrap();
            let model = store.create_model(&input).await.unwrap();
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
                display_name: "audit-alias".into(),
                description: String::new(),
                enabled: true,
                targets,
                sticky: true,
                return_mode: ReturnMode::NewSessions,
            })
            .await
            .unwrap();
        let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
        let router = ProviderRouter::new(
            store.clone(),
            plugins,
            NetworkClients::new(store.clone()),
            Duration::from_secs(5),
            Duration::from_secs(5),
        );
        let gate = Arc::new(Guard::default());
        let calls = Arc::default();
        let provider = GatedRouter {
            router,
            gate: gated.then(|| gate.clone()),
            calls: Arc::clone(&calls),
        };
        let assets = PromptAssets::load(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"),
        )
        .unwrap();
        let registry = TransportRegistry::new(
            store.clone(),
            Arc::new(provider),
            PromptCompiler::new(assets),
        );
        Self {
            _directory: directory,
            store,
            registry,
            fake,
            http,
            alias_id: alias.id,
            gate,
            calls,
        }
    }

    async fn client(&self, request: &str) -> Client {
        let handle = self.registry.get_or_create(request).await.unwrap();
        let output = handle.subscribe();
        Client {
            handle,
            output,
            seq: 0,
            text: String::new(),
            exec_count: 0,
        }
    }
}

enum Event {
    Other,
    Exec(Box<pb::ExecServerMessage>),
    Terminal(Value),
}
struct Client {
    handle: TransportHandle,
    output: tokio::sync::mpsc::UnboundedReceiver<Bytes>,
    seq: i64,
    text: String,
    exec_count: usize,
}

impl Client {
    async fn send(&mut self, message: pb::AgentClientMessage) {
        self.handle
            .command(TransportCommand::Append {
                seqno: self.seq,
                message: Box::new(message),
            })
            .await
            .unwrap();
        self.seq += 1;
    }

    async fn begin(&mut self, request: &str, conversation: &str, model: &str) {
        self.send(Self::run_request(request, conversation, model))
            .await;
    }

    fn run_request(request: &str, conversation: &str, model: &str) -> pb::AgentClientMessage {
        pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::RunRequest(
                pb::AgentRunRequest {
                    action: Some(pb::ConversationAction {
                        action: Some(pb::conversation_action::Action::UserMessageAction(
                            pb::UserMessageAction {
                                user_message: Some(pb::UserMessage {
                                    text: "Read once".into(),
                                    message_id: format!("user-{request}"),
                                    mode: pb::AgentMode::Agent as i32,
                                    ..Default::default()
                                }),
                                ..Default::default()
                            },
                        )),
                        ..Default::default()
                    }),
                    conversation_id: Some(conversation.into()),
                    run_id: Some(request.into()),
                    requested_model: Some(pb::RequestedModel {
                        model_id: model.into(),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )),
        }
    }

    async fn recv(&mut self) -> Event {
        let frame = tokio::time::timeout(Duration::from_secs(8), self.output.recv())
            .await
            .expect("protocol output timed out")
            .expect("transport closed without a terminal frame");
        let frames = connect::decode_frames(&frame).unwrap();
        assert_eq!(frames.len(), 1);
        let (flags, payload) = &frames[0];
        if flags & connect::END_STREAM_FLAG != 0 {
            return Event::Terminal(serde_json::from_slice(payload).unwrap());
        }
        let message = pb::AgentServerMessage::decode(payload.clone())
            .unwrap()
            .message;
        match message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                self.send(pb::AgentClientMessage {
                    message: Some(pb::agent_client_message::Message::KvClientMessage(
                        pb::KvClientMessage {
                            id: kv.id,
                            message: Some(pb::kv_client_message::Message::SetBlobResult(
                                pb::SetBlobResult { error: None },
                            )),
                        },
                    )),
                })
                .await
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                self.exec_count += 1;
                return Event::Exec(Box::new(exec));
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                match update.message {
                    Some(pb::interaction_update::Message::TextDelta(delta)) => {
                        self.text.push_str(&delta.text)
                    }
                    Some(pb::interaction_update::Message::TurnEnded(_)) => {
                        return Event::Terminal(json!({}))
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        Event::Other
    }

    async fn read_exec(&mut self) -> u32 {
        loop {
            match self.recv().await {
                Event::Exec(exec) => {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ReadArgs(_))
                    ));
                    return exec.id;
                }
                Event::Terminal(value) => {
                    panic!("ended before Read exec: {value}, text={}", self.text)
                }
                Event::Other => {}
            }
        }
    }

    async fn finish_read(&mut self, id: u32) -> Value {
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                pb::ExecClientMessage {
                    id,
                    message: Some(pb::exec_client_message::Message::ReadResult(
                        pb::ReadResult {
                            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                                path: "/tmp/audit.txt".into(),
                                total_lines: 1,
                                file_size: 2,
                                output: Some(pb::read_success::Output::Content("ok".into())),
                                ..Default::default()
                            })),
                        },
                    )),
                    ..Default::default()
                },
            )),
        })
        .await;
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ExecClientControlMessage(
                pb::ExecClientControlMessage {
                    message: Some(pb::exec_client_control_message::Message::StreamClose(
                        pb::ExecClientStreamClose { id },
                    )),
                },
            )),
        })
        .await;
        self.terminal().await
    }

    async fn terminal(&mut self) -> Value {
        loop {
            match self.recv().await {
                Event::Terminal(value) => return value,
                Event::Exec(_) => panic!("unexpected repeated tool execution"),
                Event::Other => {}
            }
        }
    }
}

async fn reach_gate(client: &mut Client, gate: &Guard) -> String {
    tokio::time::timeout(Duration::from_secs(8),async {
        loop { tokio::select! {
            run=gate.entered() => return run,
            event=client.recv() => assert!(matches!(event,Event::Other),"old request emitted output before audit gate")
        } }
    }).await.expect("old request did not reach the real settings-read boundary")
}

async fn assert_no_switch(f: &Fixture, client: &Client, result: Value) {
    f.registry.shutdown().await;
    let last = f.calls.lock().unwrap().last().unwrap().clone();
    let request = &last.request;
    let anchor = f
        .store
        .context_usage(&last.conversation_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(anchor.context_input_tokens, 12345);
    let group_digest =
        crate::model::context_usage_digest(&request.prompt, &request.model, &request.history)
            .unwrap();
    let binding = last.call_state.run.binding().unwrap();
    let actual_digest =
        crate::model::context_usage_source_digest(group_digest, Some(&binding.model)).unwrap();
    assert_eq!(anchor.request_digest, actual_digest);
    assert_ne!(
        anchor.request_digest, group_digest,
        "stable group identity cannot identify a provider usage measurement"
    );
    assert_eq!(
        f.store
            .alias_preference(&last.conversation_id, &f.alias_id)
            .await
            .unwrap()
            .as_deref(),
        Some(binding.target_id.as_str())
    );
    let calls = f
        .fake
        .calls
        .lock()
        .unwrap()
        .iter()
        .map(|v| v["model"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    let rows = f.store.llm_calls(10).await.unwrap();
    println!(
        "targets={calls:?}; output={:?}; exec_count={}; terminal={result}; recorded_switches={:?}",
        client.text,
        client.exec_count,
        rows.iter()
            .map(|r| (r.model_id.as_str(), r.status.as_str()))
            .collect::<Vec<_>>()
    );
    assert_eq!(client.exec_count, 1, "tool must execute exactly once");
    assert_eq!(
        calls,
        ["primary", "primary", "primary"],
        "a Run that already emitted primary output must not invoke backup in its next tool round"
    );
    assert!(
        result.get("error").is_none(),
        "a transient retry may complete only on the already bound model"
    );
    let requests = f.fake.calls.lock().unwrap();
    let first_messages = requests[0]["messages"].as_array().unwrap();
    assert!(requests[1]["messages"]
        .as_array()
        .unwrap()
        .starts_with(first_messages));
    assert_eq!(
        requests[1], requests[2],
        "retry preserves the entire provider request"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_group_run_can_bind_member_instructions_after_the_initial_checkpoint() {
    let f = Fixture::new(false).await;
    let primary = f
        .store
        .models()
        .await
        .unwrap()
        .into_iter()
        .find(|model| model.model_id == "primary")
        .unwrap();
    let mut input = primary.to_input();
    input.system_prompt.enabled = true;
    input.system_prompt.text = "MEMBER_ONLY_INSTRUCTION".into();
    f.store
        .update_model(&primary.model_hash, &input)
        .await
        .unwrap();

    let mut client = f.client("member-prompt").await;
    client.begin("member-prompt", "fresh", &f.alias_id).await;
    let exec = client.read_exec().await;
    let result = client.finish_read(exec).await;
    assert_no_switch(&f, &client, result).await;

    let head = f
        .store
        .ensure_conversation(&crate::model::ConversationId::new("fresh"))
        .await
        .unwrap();
    let bytes = f.store.cursor_checkpoint(head).await.unwrap().unwrap();
    let state = pb::ConversationStateStructure::decode(bytes.as_slice()).unwrap();
    let system = crate::store::BlobId::from_bytes(&state.root_prompt_messages_json[0]).unwrap();
    let bytes = f.store.get_blob(&system).await.unwrap().unwrap();
    let root: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        root.to_string().matches("MEMBER_ONLY_INSTRUCTION").count(),
        1
    );
    for request in f.fake.calls.lock().unwrap().iter() {
        assert_eq!(
            request["messages"][0]
                .to_string()
                .matches("MEMBER_ONLY_INSTRUCTION")
                .count(),
            1
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ordinary_tool_round_does_not_switch_after_output() {
    let f = Fixture::new(false).await;
    let mut client = f.client("ordinary").await;
    client
        .begin("ordinary", "ordinary-conversation", &f.alias_id)
        .await;
    let exec = client.read_exec().await;
    assert!(client.text.contains("PRIMARY_STARTED"));
    let result = client.finish_read(exec).await;
    assert_no_switch(&f, &client, result).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cross_transport_replacement_serializes_output_binding() {
    let f = Fixture::new(true).await;
    let gate = &f.gate;
    let mut old = f.client("old-transport").await;
    old.begin("old-transport", "shared-conversation", &f.alias_id)
        .await;
    let old_run = reach_gate(&mut old, gate).await;
    let mut new = f.client("new-transport").await;
    new.begin("new-transport", "shared-conversation", &f.alias_id)
        .await;
    tokio::time::timeout(Duration::from_secs(3), gate.cancelled())
        .await
        .unwrap();
    assert!(
        f.fake.calls.lock().unwrap().is_empty(),
        "replacement must wait for the old Run's final writes and output cleanup"
    );
    let active: Option<String> = sqlx::query_scalar(
        "SELECT active_run_id FROM conversations WHERE conversation_id='shared-conversation'",
    )
    .fetch_one(f.store.pool())
    .await
    .unwrap();
    assert_eq!(active.as_deref(), Some(old_run.as_str()));
    gate.release();
    let cancelled = old.terminal().await;
    assert_eq!(cancelled["error"]["code"], "canceled");
    let old_status: String = sqlx::query_scalar("SELECT status FROM runs WHERE run_id=?")
        .bind(&old_run)
        .fetch_one(f.store.pool())
        .await
        .unwrap();
    assert_eq!(old_status, "cancelled");
    let exec = new.read_exec().await;
    assert!(new.text.contains("PRIMARY_STARTED"));
    let result = new.finish_read(exec).await;
    assert_no_switch(&f, &new, result).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn same_transport_replacement_serializes_the_old_and_new_runs() {
    let f = Fixture::new(true).await;
    let gate = &f.gate;
    let mut client = f.client("serial-transport").await;
    client
        .begin("serial-old", "serial-conversation", &f.alias_id)
        .await;
    let old_run = reach_gate(&mut client, gate).await;
    client
        .begin("serial-new", "serial-conversation", &f.alias_id)
        .await;
    tokio::time::timeout(Duration::from_secs(3), gate.cancelled())
        .await
        .unwrap();
    assert!(
        f.fake.calls.lock().unwrap().is_empty(),
        "replacement must wait for the old Run to exit"
    );
    let active: Option<String> = sqlx::query_scalar(
        "SELECT active_run_id FROM conversations WHERE conversation_id='serial-conversation'",
    )
    .fetch_one(f.store.pool())
    .await
    .unwrap();
    assert_eq!(active.as_deref(), Some(old_run.as_str()));
    gate.release();
    let exec = client.read_exec().await;
    assert!(client.text.contains("PRIMARY_STARTED"));
    let result = client.finish_read(exec).await;
    assert_no_switch(&f, &client, result).await;
}
