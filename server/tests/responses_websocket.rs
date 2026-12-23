//! Real loopback WebSocket framing through the production Responses adapter.
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use std::time::Duration;

use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    model::{
        ContentPart, ModelCallState, ModelInvocation, ModelLatency, ModelRequest, ModelRunState,
        ModelSpec, ProjectedContent, ProjectedMessage, PromptSpec, Role,
    },
    provider::{ModelEvent, OpenAiResponsesProvider, Provider},
};
use futures_util::{SinkExt, StreamExt, TryStreamExt};
use hudsucker::tokio_tungstenite::{accept_async, tungstenite::Message};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

struct Server {
    url: String,
    accepted: Arc<AtomicUsize>,
    frames: mpsc::UnboundedReceiver<Value>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn server() -> Server {
    scripted_server(|number, round, _| reply(number, round)).await
}

fn reply(number: usize, round: usize) -> Vec<Message> {
    let text = format!("reply-{number}-{round}");
    let item = json!({"type":"message","id":format!("msg_{number}_{round}"),"role":"assistant","status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]});
    events([
        json!({"type":"response.created","response":{"id":format!("resp_{number}_{round}"),"status":"in_progress"}}),
        json!({"type":"response.output_text.delta","output_index":0,"delta":text}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"id":format!("resp_{number}_{round}"),"status":"completed","output":[item],"usage":{"input_tokens":3,"output_tokens":2}}}),
    ])
}

fn events(values: impl IntoIterator<Item = Value>) -> Vec<Message> {
    values
        .into_iter()
        .map(|value| Message::Text(value.to_string().into()))
        .collect()
}

async fn scripted_server(
    script: impl Fn(usize, usize, &Value) -> Vec<Message> + Send + Sync + 'static,
) -> Server {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/responses", listener.local_addr().unwrap());
    let accepted = Arc::new(AtomicUsize::new(0));
    let count = accepted.clone();
    let (frames, receiver) = mpsc::unbounded_channel();
    let script = Arc::new(script);
    let task = tokio::spawn(async move {
        let mut peers = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                peer = listener.accept() => {
                    let (peer, _) = peer.unwrap();
                    let number = count.fetch_add(1, Ordering::SeqCst);
                    let frames = frames.clone();
                    let script = script.clone();
                    peers.spawn(async move {
                        let Ok(mut socket) = accept_async(peer).await else { return };
                        let mut round = 0;
                        while let Some(Ok(message)) = socket.next().await {
                            let Message::Text(text) = message else { continue };
                            let frame: Value = serde_json::from_str(&text).unwrap();
                            if frames.send(frame.clone()).is_err() { return }
                            for event in script(number, round, &frame) {
                                if socket.send(event).await.is_err() { return }
                            }
                            round += 1;
                        }
                    });
                }
                _ = peers.join_next(), if !peers.is_empty() => {}
            }
        }
    });
    Server {
        url,
        accepted,
        frames: receiver,
        task,
    }
}

fn provider(url: &str) -> OpenAiResponsesProvider {
    OpenAiResponsesProvider::new(
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        configuration(url),
    )
}

fn configuration(url: &str) -> ProviderConfig {
    ProviderConfig {
        kind: ProviderKind::OpenAiResponses,
        request_url: url.into(),
        api_key: "isolated-test".into(),
        custom_headers: Default::default(),
        max_output_tokens: None,
        request_timeout: Duration::from_secs(5),
        allowed_body_fields: None,
    }
}

fn user(id: &str, text: &str) -> ProjectedMessage {
    ProjectedMessage {
        message_id: id.into(),
        role: Role::User,
        content: ProjectedContent::Parts(vec![ContentPart::Text { text: text.into() }]),
    }
}

fn assistant(text: &str) -> ProjectedMessage {
    ProjectedMessage {
        message_id: "assistant-1".into(),
        role: Role::Assistant,
        content: ProjectedContent::Assistant {
            text: text.into(),
            thinking: String::new(),
            replay_state: None,
            calls: vec![],
        },
    }
}

fn invocation(
    run: Arc<ModelRunState>,
    index: u64,
    history: Vec<ProjectedMessage>,
) -> ModelInvocation {
    let mut model = ModelSpec::new("test-model");
    model.max_output_tokens = Some(512);
    model.latency = ModelLatency::Fast;
    model.extra_params = json!({"metadata":{"test":"retained"},"store":false});
    ModelInvocation {
        require_explicit_completion: true,
        call_state: Arc::new(ModelCallState::for_run(run)),
        call_id: format!("call-{index}"),
        run_id: "run-1".into(),
        conversation_id: "conversation-1".into(),
        prompt_cache_enabled: true,
        provider_call_index: index,
        request: ModelRequest {
            prompt: PromptSpec {
                instructions: "Stable instructions".into(),
                tools: vec![],
            },
            model,
            history,
        },
    }
}

async fn collect(
    provider: &OpenAiResponsesProvider,
    invocation: ModelInvocation,
) -> Vec<ModelEvent> {
    tokio::time::timeout(
        Duration::from_secs(5),
        provider
            .stream(invocation, CancellationToken::new())
            .try_collect::<Vec<_>>(),
    )
    .await
    .expect("completed frame must finish without waiting for socket close")
    .expect("Responses WebSocket request must succeed")
}

#[tokio::test]
async fn websocket_tool_errors_name_only_the_rejected_outbound_definition() {
    let mut server = scripted_server(|_, _, _| {
        events([json!({"type":"error","status":400,"param":"tools.18","message":"Invalid input"})])
    })
    .await;
    for send_tools in [false, true] {
        let mut config = configuration(&server.url);
        if !send_tools {
            config.allowed_body_fields = Some(["model".into(), "input".into()].into());
        }
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let provider = OpenAiResponsesProvider::new(client, config);
        let mut input = invocation(Arc::default(), 0, vec![user("u1", "hello")]);
        input.request.prompt.tools = (0..20)
            .map(|index| cursor_server::model::ToolDefinition {
                name: format!("tool_{index}"),
                description: "private".into(),
                parameters: json!({"type":"object","properties":{}}),
            })
            .collect();
        let failure = provider
            .stream(input, CancellationToken::new())
            .try_collect::<Vec<_>>()
            .await
            .unwrap_err();
        let cursor_server::Error::Upstream(failure) = failure else {
            panic!("{failure:?}")
        };
        let frame = server.frames.recv().await.unwrap();
        assert_eq!(frame.get("tools").is_some(), send_tools);
        let hint = if send_tools {
            assert_eq!(frame["tools"][18]["name"], "tool_18");
            " (tool tool_18)"
        } else {
            ""
        };
        assert_eq!(
            failure.to_string(),
            format!("OpenAI Responses error: Invalid input{hint}")
        );
        assert!(!failure.is_retryable());
    }
}

#[tokio::test]
async fn websocket_uses_response_create_without_deleting_api_options() {
    let mut server = server().await;
    let events = collect(
        &provider(&server.url),
        invocation(Arc::default(), 0, vec![user("u1", "hello")]),
    )
    .await;
    assert!(events
        .iter()
        .any(|e| matches!(e, ModelEvent::TextDelta(text) if text == "reply-0-0")));
    assert!(events
        .iter()
        .any(|e| matches!(e, ModelEvent::Usage(usage) if usage.output_tokens == Some(2))));
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(e, ModelEvent::Done(_)))
            .count(),
        1
    );
    let frame = server.frames.recv().await.unwrap();
    assert_eq!(frame["type"], "response.create");
    assert_eq!(frame["max_output_tokens"], 512);
    assert_eq!(frame["metadata"], json!({"test":"retained"}));
    assert_eq!(frame["service_tier"], "fast");
    assert_eq!(frame["instructions"], "Stable instructions");
    assert_eq!(frame["store"], false);
    assert!(frame.get("stream").is_none());
    assert!(frame.get("background").is_none());
}

#[tokio::test]
async fn same_run_reuses_socket_and_sends_only_new_input() {
    let mut server = server().await;
    let run = Arc::new(ModelRunState::default());
    let first = user("u1", "hello");
    collect(
        &provider(&server.url),
        invocation(run.clone(), 0, vec![first.clone()]),
    )
    .await;
    let first_frame = server.frames.recv().await.unwrap();
    // Router instances can change between tool rounds; ownership is the Run.
    collect(
        &provider(&server.url),
        invocation(
            run,
            1,
            vec![first, assistant("reply-0-0"), user("u2", "continue")],
        ),
    )
    .await;
    let second_frame = server.frames.recv().await.unwrap();
    assert_eq!(server.accepted.load(Ordering::SeqCst), 1);
    assert_eq!(second_frame["previous_response_id"], "resp_0_0");
    assert_eq!(
        second_frame["input"],
        json!([{"type":"message","role":"user","content":[{"type":"input_text","text":"continue"}]}])
    );
    assert_eq!(first_frame["instructions"], second_frame["instructions"]);
}

#[tokio::test]
async fn distinct_runs_do_not_share_server_history_even_with_same_public_ids() {
    let mut server = server().await;
    let provider = provider(&server.url);
    for index in 0..2 {
        collect(
            &provider,
            invocation(Arc::default(), index, vec![user("u1", "hello")]),
        )
        .await;
        let frame = server.frames.recv().await.unwrap();
        assert!(frame.get("previous_response_id").is_none());
        assert_eq!(frame["input"].as_array().unwrap().len(), 1);
    }
    assert_eq!(server.accepted.load(Ordering::SeqCst), 2);
}

#[path = "responses_websocket/history.rs"]
mod history;
#[path = "responses_websocket/recovery.rs"]
mod recovery;
