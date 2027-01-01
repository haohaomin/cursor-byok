//! Checks issue #102 across streamed tool calls, persisted history and Responses replay.
use std::time::Duration;

use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    cursor::checkpoint::messages::{decode, stable_messages},
    model::{
        project_messages, CanonicalMessage, MessageContent, ModelInvocation, ModelRequest,
        ModelSpec, Origin, PromptSpec, Role, ToolCallContent, ToolDefinition, ToolResultContent,
        Usage,
    },
    provider::{
        AnthropicProvider, FinishReason, OpenAiChatProvider, OpenAiResponsesProvider, Provider,
    },
    run::{consume_model_cycle, ModelCycleResult},
    store::Store,
};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

#[path = "responses_tool_history/chat_details.rs"]
mod chat_details;
#[path = "responses_tool_history/chat_finish.rs"]
mod chat_finish;
#[path = "responses_tool_history/deepseek.rs"]
mod deepseek;

const CALL_ID: &str = "call_issue102_read";

struct Endpoint {
    url: String,
    requests: tokio::sync::mpsc::UnboundedReceiver<Value>,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Endpoint {
    async fn new(events: Vec<Value>) -> Self {
        Self::validating(events, None).await
    }

    async fn validating(events: Vec<Value>, expected_reasoning: Option<Vec<String>>) -> Self {
        let sse = events
            .iter()
            .map(|event| format!("data: {event}\n\n"))
            .collect::<String>();
        let (sender, requests) = tokio::sync::mpsc::unbounded_channel();
        let app = Router::new().route(
            "/",
            post(move |Json(body): Json<Value>| {
                let sender = sender.clone();
                let sse = sse.clone();
                let expected_reasoning = expected_reasoning.clone();
                async move {
                    sender.send(body.clone()).unwrap();
                    if let Some(expected) = expected_reasoning {
                        let actual = body["messages"].as_array().unwrap().iter()
                            .filter(|message| message["role"] == "assistant")
                            .map(|message| message["reasoning_content"].as_str().map(str::to_owned))
                            .collect::<Option<Vec<_>>>();
                        if actual.as_ref() != Some(&expected) {
                            return (StatusCode::BAD_REQUEST, Json(json!({"error":{
                                "message":"synthetic DeepSeek: missing or incomplete reasoning_content"
                            }}))).into_response();
                        }
                    }
                    ([("content-type", "text/event-stream")], sse).into_response()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            url,
            requests,
            server,
        }
    }

    fn provider(&self, kind: ProviderKind) -> Box<dyn Provider> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let config = ProviderConfig {
            kind: kind.clone(),
            request_url: self.url.clone(),
            api_key: "test-only".into(),
            custom_headers: Default::default(),
            max_output_tokens: None,
            request_timeout: Duration::from_secs(5),
            allowed_body_fields: None,
        };
        match kind {
            ProviderKind::OpenAiChat => Box::new(OpenAiChatProvider::new(client, config)),
            ProviderKind::OpenAiResponses => Box::new(OpenAiResponsesProvider::new(client, config)),
            ProviderKind::Anthropic => Box::new(AnthropicProvider::new(client, config)),
        }
    }
}

async fn cycle(provider: &dyn Provider, messages: &[CanonicalMessage]) -> ModelCycleResult {
    cycle_model(provider, messages, "gpt-test").await
}

async fn cycle_model(
    provider: &dyn Provider,
    messages: &[CanonicalMessage],
    model: &str,
) -> ModelCycleResult {
    try_cycle_model(provider, messages, model).await.unwrap()
}

async fn try_cycle_model(
    provider: &dyn Provider,
    messages: &[CanonicalMessage],
    model: &str,
) -> Result<ModelCycleResult, Box<cursor_server::run::ModelCycleFailure>> {
    let invocation = ModelInvocation {
        require_explicit_completion: false,
        call_state: Default::default(),
        call_id: "model-call".into(),
        run_id: "run".into(),
        conversation_id: "issue102".into(),
        prompt_cache_enabled: true,
        provider_call_index: 0,
        request: ModelRequest {
            prompt: PromptSpec {
                instructions: "test".into(),
                tools: vec![ToolDefinition {
                    name: "Read".into(),
                    description: "Read a test file".into(),
                    parameters: json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}),
                }],
            },
            model: ModelSpec::new(model),
            history: project_messages(messages).unwrap(),
        },
    };
    let cancel = CancellationToken::new();
    let (sender, _receiver) = tokio::sync::mpsc::channel(64);
    tokio::time::timeout(
        Duration::from_secs(5),
        consume_model_cycle(
            provider.stream(invocation, cancel.clone()),
            &sender,
            &cancel,
            &Default::default(),
        ),
    )
    .await
    .unwrap()
}

fn append_cycle(messages: &mut Vec<CanonicalMessage>, id: &str, cycle: ModelCycleResult) {
    let calls = cycle
        .calls
        .iter()
        .map(|call| ToolCallContent {
            index: call.index,
            call_id: call.call_id.clone(),
            name: call.name.clone(),
            arguments: call.arguments.clone(),
        })
        .collect();
    messages.push(CanonicalMessage {
        message_id: id.into(),
        role: Role::Assistant,
        origin: Origin::Assistant,
        runtime_event_id: None,
        content: MessageContent::Assistant {
            text: cycle.text,
            thinking: cycle.reasoning,
            replay_state: cycle.replay_state,
            tool_round_id: None,
            tool_calls: calls,
        },
    });
    for call in cycle.calls {
        messages.push(CanonicalMessage {
            message_id: format!("result-{}", call.call_id),
            role: Role::Tool,
            origin: Origin::Tool,
            runtime_event_id: None,
            content: MessageContent::ToolResult(ToolResultContent {
                call_id: call.call_id,
                name: call.name,
                content: "file contents".into(),
                is_error: false,
                image: None,
                provider_parts: vec![],
            }),
        });
    }
}

async fn verify_replay(kind: ProviderKind, events: Vec<Value>) {
    let source = Endpoint::new(events).await;
    let result = cycle(source.provider(kind).as_ref(), &[]).await;
    assert_eq!(result.calls.len(), 1);
    let call = &result.calls[0];
    assert_eq!(
        call.call_id, CALL_ID,
        "Responses item id must never replace call_id"
    );
    assert_eq!(call.arguments, json!({"path":"test.txt"}));
    let messages = vec![
        CanonicalMessage::text("user", Role::User, Origin::User, "Read test.txt"),
        CanonicalMessage {
            message_id: "assistant".into(),
            role: Role::Assistant,
            origin: Origin::Assistant,
            runtime_event_id: None,
            content: MessageContent::Assistant {
                text: result.text,
                thinking: result.reasoning,
                tool_round_id: None,
                replay_state: result.replay_state,
                tool_calls: vec![ToolCallContent {
                    index: call.index,
                    call_id: call.call_id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                }],
            },
        },
        CanonicalMessage {
            message_id: "tool-result".into(),
            role: Role::Tool,
            origin: Origin::Tool,
            runtime_event_id: None,
            content: MessageContent::ToolResult(ToolResultContent {
                call_id: call.call_id.clone(),
                name: call.name.clone(),
                content: "file contents".into(),
                is_error: false,
                image: None,
                provider_parts: vec![],
            }),
        },
    ];

    let mut recovered = persist_roundtrip(&messages, "gpt-test").await;

    let mut destination = Endpoint::new(vec![
        json!({"type":"response.output_text.delta","output_index":0,"delta":"accepted"}),
        json!({"type":"response.completed","response":{}}),
    ])
    .await;
    let provider = destination.provider(ProviderKind::OpenAiResponses);
    assert_eq!(cycle(provider.as_ref(), &recovered).await.text, "accepted");
    let first = destination.requests.try_recv().unwrap();
    let input = first["input"].as_array().unwrap();
    let calls = input
        .iter()
        .filter(|item| item["type"] == "function_call")
        .collect::<Vec<_>>();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["call_id"], CALL_ID);
    assert_eq!(calls[0]["name"], "Read");
    assert_eq!(
        serde_json::from_str::<Value>(calls[0]["arguments"].as_str().unwrap()).unwrap(),
        json!({"path":"test.txt"})
    );
    assert!(
        calls[0].get("id").is_none(),
        "never emit a Chat call id as a Responses item id"
    );
    let outputs = input
        .iter()
        .filter(|item| item["type"] == "function_call_output")
        .collect::<Vec<_>>();
    assert_eq!(outputs.len(), 1);
    assert_eq!(outputs[0]["call_id"], CALL_ID);
    assert!(outputs[0].get("id").is_none());
    assert_eq!(outputs[0]["output"], "file contents");

    recovered.push(CanonicalMessage::text(
        "next-user",
        Role::User,
        Origin::User,
        "Summarize the work",
    ));
    cycle(provider.as_ref(), &recovered).await;
    let next = destination.requests.try_recv().unwrap();
    assert!(next["input"].as_array().unwrap().starts_with(input));
    assert_eq!(next["input"].as_array().unwrap().len(), input.len() + 1);
}

async fn persist_roundtrip(messages: &[CanonicalMessage], model: &str) -> Vec<CanonicalMessage> {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("history.db").display());
    let store = Store::connect(&url).await.unwrap();
    let checkpoint = store
        .import_checkpoint(&"issue102".into(), messages)
        .await
        .unwrap();
    store.pool().close().await;
    let store = Store::connect(&url).await.unwrap();
    let saved = store.load_checkpoint_messages(checkpoint).await.unwrap();
    assert_eq!(saved, messages);
    store.pool().close().await;

    let encoded = stable_messages("", &saved, model).unwrap();
    let recovered = encoded
        .iter()
        .zip(&saved)
        .map(|(bytes, original)| decode(bytes, original.message_id.clone()).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(recovered.len(), messages.len());
    // Cursor carries ordered tool calls, not the provider's transient SSE index.
    // Verify the complete wire history, including replay state and tool pairing.
    assert_eq!(stable_messages("", &recovered, model).unwrap(), encoded);

    recovered
}

#[tokio::test]
async fn chat_tool_id_survives_restart_checkpoint_and_switch_to_responses() {
    verify_replay(ProviderKind::OpenAiChat, vec![
        json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":CALL_ID,"type":"function","function":{"name":"Read","arguments":"{\"path\":\"test.txt\"}"}}]},"finish_reason":null}]}),
        json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}),
    ]).await;
}

fn chat_frame(tool: Value) -> Value {
    json!({"choices":[{"delta":{"tool_calls":[tool]}}]})
}

#[tokio::test]
async fn chat_fragmented_tool_identity_survives_checkpoint_and_responses_replay() {
    for (id, name) in [("issue102_read", "ad"), (CALL_ID, "Read")] {
        verify_replay(ProviderKind::OpenAiChat, vec![
            chat_frame(json!({"index":0,"id":"call_","function":{"name":"Re","arguments":""}})),
            chat_frame(json!({"index":0,"id":id,"function":{"name":name,"arguments":"{\"path\":"}})),
            chat_frame(json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"\"test.txt\"}"}})),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
        ]).await;
    }
}

#[tokio::test]
async fn null_identity_placeholders_in_argument_deltas_keep_the_original_call() {
    verify_replay(
        ProviderKind::OpenAiChat,
        vec![
            chat_frame(
                json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{\"path\":"}}),
            ),
            chat_frame(
                json!({"index":0,"id":null,"function":{"name":null,"arguments":"\"test.txt\"}"}}),
            ),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
        ],
    )
    .await;

    let mut header = snapshot_call();
    header["arguments"] = json!("");
    header["status"] = json!("in_progress");
    verify_replay(ProviderKind::OpenAiResponses, vec![
        json!({"type":"response.output_item.added","output_index":0,"item":header}),
        json!({"type":"response.function_call_arguments.delta","output_index":0,"item_id":null,"delta":snapshot_call()["arguments"]}),
        json!({"type":"response.completed","response":{"output":[snapshot_call()]}}),
    ]).await;
}

#[tokio::test]
async fn chat_parallel_headers_with_a_shared_prefix_keep_argumentless_calls() {
    let source = Endpoint::new(vec![
        json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"call_","function":{"name":"Li","arguments":""}},
            {"index":1,"id":"call_","function":{"name":"Re"}}
        ]}}]}),
        chat_frame(json!({"index":1,"id":"read","function":{"name":"ad","arguments":"{}"}})),
        chat_frame(json!({"index":0,"id":"list","function":{"name":"st"}})),
        json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
    ])
    .await;
    let cycle = cycle(source.provider(ProviderKind::OpenAiChat).as_ref(), &[]).await;
    assert_eq!(cycle.calls.len(), 2);
    for (call, (id, name)) in cycle
        .calls
        .iter()
        .zip([("call_list", "List"), ("call_read", "Read")])
    {
        assert_eq!(call.call_id, id);
        assert_eq!(call.name, name);
        assert_eq!(call.arguments, json!({}));
    }
}

#[tokio::test]
async fn chat_wrong_argument_types_cannot_create_empty_or_reuse_prior_calls() {
    let call = |args: Value| {
        chat_frame(json!({
            "index":0, "id":CALL_ID, "function":{"name":"Write","arguments":args}
        }))
    };
    let stop = json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]});
    for bad in [
        json!({"contents":"private-replacement"}),
        json!([]),
        Value::Null,
        json!(42),
    ] {
        for prefix in [
            None,
            Some(call(json!(r#"{"path":"test","contents":"stale"}"#))),
        ] {
            let frames = prefix
                .into_iter()
                .chain([call(bad.clone()), stop.clone()])
                .collect();
            let source = Endpoint::new(frames).await;
            let error = try_cycle_model(
                source.provider(ProviderKind::OpenAiChat).as_ref(),
                &[],
                "test",
            )
            .await
            .unwrap_err();
            let reason = format!("{:?}", error.failure);
            assert!(reason.contains("arguments"), "{reason}");
            assert!(!reason.contains("private-replacement"));
        }
    }
}

#[tokio::test]
async fn chat_malformed_tool_identity_cannot_authorize_an_earlier_call() {
    for change in [
        json!({"index":0,"id":{"value":"private-id"}}),
        json!({"index":0,"function":{"name":["private-id"]}}),
        json!({"index":0,"function":42}),
    ] {
        let source = Endpoint::new(vec![
            chat_frame(json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{}"}})),
            chat_frame(change),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
        ])
        .await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiChat).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        let reason = format!("{:?}", error.failure);
        assert!(reason.contains("tool"), "{reason}");
        assert!(!reason.contains("private-id"));
    }
}

#[tokio::test]
async fn chat_identity_changes_after_arguments_cannot_execute_the_original_call() {
    for change in [
        json!({"index":0,"id":"other"}),
        json!({"index":0,"function":{"name":"Write"}}),
    ] {
        let source = Endpoint::new(vec![
            chat_frame(json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{}"}})),
            chat_frame(change),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
        ])
        .await;
        let failure = try_cycle_model(
            source.provider(ProviderKind::OpenAiChat).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(
            format!("{:?}", failure.failure).contains("tool identity"),
            "{failure:?}"
        );
    }
}

#[tokio::test]
async fn responses_item_id_is_distinct_from_call_id_through_history_replay() {
    verify_replay(ProviderKind::OpenAiResponses, vec![
        json!({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_issue102_item","call_id":CALL_ID,"name":"Read","arguments":""}}),
        json!({"type":"response.function_call_arguments.delta","output_index":0,"item_id":"fc_issue102_item","delta":"{\"path\":\"test.txt\"}"}),
        json!({"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_issue102_item","call_id":CALL_ID,"name":"Read","arguments":"{\"path\":\"test.txt\"}"}}),
        json!({"type":"response.completed","response":{}}),
    ]).await;
}

fn snapshot_call() -> Value {
    json!({"type":"function_call","id":"fc_issue102_item","call_id":CALL_ID,"name":"Read",
        "arguments":"{\"path\":\"test.txt\"}","status":"completed"})
}

#[tokio::test]
async fn repeated_call_id_in_item_metadata_is_never_replayed_as_an_item_id() {
    let mut item = snapshot_call();
    item["id"] = json!(CALL_ID);
    let mut added = item.clone();
    added["arguments"] = json!("");
    added["status"] = json!("in_progress");
    verify_replay(
        ProviderKind::OpenAiResponses,
        vec![
            json!({"type":"response.output_item.added","output_index":0,"item":added}),
            json!({"type":"response.function_call_arguments.done","output_index":0,
                "item_id":CALL_ID,"arguments":item["arguments"]}),
            json!({"type":"response.output_item.done","output_index":0,"item":item}),
            json!({"type":"response.completed","response":{"output":[item]}}),
        ],
    )
    .await;
}

#[tokio::test]
async fn responses_conflicting_item_ids_cannot_deliver_another_calls_arguments() {
    let added = json!({"type":"response.output_item.added","output_index":0,
        "item":{"type":"function_call","id":"fc_issue102_item","call_id":CALL_ID,"name":"Read"}});
    let delta = json!({"type":"response.function_call_arguments.delta","output_index":0,
        "item_id":"fc_other","delta":"{\"path\":\"test.txt\"}"});
    let done = json!({"type":"response.function_call_arguments.done","output_index":0,
        "item_id":"fc_other","arguments":"{\"path\":\"test.txt\"}"});
    let mut other = snapshot_call();
    other["id"] = json!("fc_other");
    let completed = json!({"type":"response.completed","response":{"output":[snapshot_call()]}});
    for frames in [
        vec![added.clone(), delta.clone(), completed.clone()],
        vec![added.clone(), done.clone(), completed.clone()],
        vec![delta, completed.clone()],
        vec![done, completed.clone()],
        vec![
            added.clone(),
            json!({"type":"response.output_item.done","output_index":0,"item":other}),
            completed,
        ],
        vec![
            added,
            json!({"type":"response.completed","response":{"output":[other]}}),
        ],
    ] {
        let source = Endpoint::new(frames).await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(
            format!("{:?}", error.failure).contains("item_id"),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn responses_tool_cannot_move_or_change_kind_during_stream() {
    let first = snapshot_call();
    let mut second = snapshot_call();
    second["call_id"] = json!("call_second");
    let message = json!({"type":"message","content":[{"type":"output_text","text":"only text"}]});
    let mut same_id = message.clone();
    same_id["id"] = first["id"].clone();
    let unindexed =
        json!({"type":"response.output_text.delta","item_id":first["id"],"delta":"only"});
    let done = |index: usize, item: &Value| json!({"type":"response.output_item.done","output_index":index,"item":item});
    let complete =
        |output: Value| json!({"type":"response.completed","response":{"output":output}});
    for frames in [
        vec![complete(json!([same_id, first]))],
        vec![complete(json!([first, same_id]))],
        vec![done(1, &same_id), done(0, &first)],
        vec![done(0, &first), done(1, &same_id)],
        vec![unindexed.clone(), done(0, &first)],
        vec![done(0, &first), unindexed],
        vec![complete(json!([first, second]))],
        vec![done(0, &first), done(1, &second)],
        vec![done(0, &first), complete(json!([message]))],
        vec![done(0, &message), complete(json!([first]))],
        vec![
            json!({"type":"response.output_text.delta","output_index":0,"delta":"only"}),
            done(0, &first),
        ],
        vec![
            done(0, &first),
            json!({"type":"response.output_text.done","output_index":0,"text":"only"}),
        ],
        vec![
            json!({"type":"response.content_part.added","output_index":0,"part":{"type":"output_text","text":""}}),
            done(0, &first),
        ],
        vec![
            done(0, &first),
            json!({"type":"response.content_part.done","output_index":0,"part":{"type":"output_text","text":"only"}}),
        ],
        vec![
            json!({"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"thinking"}),
            done(0, &first),
        ],
        vec![
            done(0, &first),
            json!({"type":"response.reasoning_text.done","output_index":0,"text":"thinking"}),
        ],
        vec![
            json!({"type":"response.reasoning_text.delta","output_index":0,"delta":"thinking"}),
            complete(json!([first])),
        ],
        vec![
            done(0, &first),
            json!({"type":"response.reasoning_summary_text.done","output_index":0,"text":"thinking"}),
        ],
    ] {
        let snapshot = frames.len() == 1;
        let source = Endpoint::new(frames).await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        if snapshot {
            assert!(error.partial_text.is_empty(), "{error:?}");
        }
        assert!(
            format!("{:?}", error.failure).contains("OpenAI Responses"),
            "{error:?}"
        );
    }
    let source = Endpoint::new(vec![
        json!({"type":"response.reasoning_summary_text.delta","output_index":0,"item_id":CALL_ID,"delta":"thinking"}),
        json!({"type":"response.reasoning_summary_text.done","output_index":0,"text":"thinking"}),
        done(1, &first),
        complete(json!([])),
    ])
    .await;
    let accepted = cycle(source.provider(ProviderKind::OpenAiResponses).as_ref(), &[]).await;
    assert_eq!(accepted.reasoning, "thinking");
    assert_eq!(accepted.calls.len(), 1);
    assert_eq!(accepted.calls[0].call_id, CALL_ID);
    assert_eq!(accepted.calls[0].index, 1);
}

#[tokio::test]
async fn responses_reformatted_arguments_replay_once_without_changing_the_call() {
    let item = snapshot_call();
    let mut header = item.clone();
    header["arguments"] = json!("");
    header["status"] = json!("in_progress");
    verify_replay(
        ProviderKind::OpenAiResponses,
        vec![
            json!({"type":"response.output_item.added","output_index":0,"item":header}),
            json!({"type":"response.function_call_arguments.delta","output_index":0,
                "item_id":item["id"],"delta":"{\"path\":"}),
            json!({"type":"response.function_call_arguments.delta","output_index":0,
                "item_id":item["id"],"delta":" \"test.txt\"}"}),
            json!({"type":"response.function_call_arguments.done","output_index":0,
                "item_id":item["id"],"arguments":item["arguments"]}),
            json!({"type":"response.output_item.done","output_index":0,"item":item}),
            json!({"type":"response.completed","response":{"output":[item]}}),
        ],
    )
    .await;
}

#[tokio::test]
async fn responses_reformatted_arguments_must_preserve_every_json_token() {
    for (delta, final_args) in [
        (r#"{"path": "a b"}"#, r#"{"path":"ab"}"#),
        (r#"{"path": "a\" b"}"#, r#"{"path":"a\"b"}"#),
        (r#"{"n": 9007199254740993}"#, r#"{"n":9007199254740992}"#),
        (r#"{"n": 0,"n":1}"#, r#"{"n":1}"#),
        (r#"{"n": 1 2}"#, r#"{"n":12}"#),
        (r#"{"n": 1}"#, r#"{"n": 1 0}"#),
    ] {
        let mut item = snapshot_call();
        item["arguments"] = json!(final_args);
        let source = Endpoint::new(vec![
            json!({"type":"response.function_call_arguments.delta","output_index":0,"delta":delta}),
            json!({"type":"response.completed","response":{"output":[item]}}),
        ])
        .await;
        let failure = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(format!("{:?}", failure.failure).contains("arguments"));
    }
}

#[tokio::test]
async fn responses_argument_completion_is_final_even_before_call_metadata() {
    let item = snapshot_call();
    let mut header = item.clone();
    header["status"] = json!("in_progress");
    let added = json!({"type":"response.output_item.added","output_index":0,"item":header});
    let done = |args: &str| {
        json!({"type":"response.function_call_arguments.done",
        "output_index":0,"item_id":item["id"],"arguments":args})
    };
    let args = item["arguments"].as_str().unwrap();
    let prefix = done(&args[..args.len() - 1]);
    let delta = json!({"type":"response.function_call_arguments.delta",
        "output_index":0,"item_id":item["id"],"delta":"}"});
    let complete = json!({"type":"response.completed","response":{"output":[item]}});
    for frames in [
        vec![added.clone(), done(""), complete.clone()],
        vec![
            added.clone(),
            json!({"type":"response.function_call_arguments.done","output_index":0}),
            complete.clone(),
        ],
        vec![
            added.clone(),
            json!({"type":"response.function_call_arguments.delta","output_index":0}),
            complete.clone(),
        ],
        vec![prefix.clone(), delta.clone(), complete.clone()],
        vec![prefix, complete.clone()],
        vec![added, done(args), delta, complete.clone()],
    ] {
        let source = Endpoint::new(frames).await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(format!("{:?}", error.failure).contains("arguments"));
    }
    let source = Endpoint::new(vec![done(args), done(args), complete]).await;
    let result = cycle(source.provider(ProviderKind::OpenAiResponses).as_ref(), &[]).await;
    assert_eq!(result.calls.len(), 1);
    assert_eq!(result.calls[0].arguments, json!({"path":"test.txt"}));
}

#[tokio::test]
async fn responses_malformed_tool_identity_cannot_authorize_an_earlier_call() {
    let item = snapshot_call();
    let added = json!({"type":"response.output_item.added","output_index":0,"item":item});
    let complete = json!({"type":"response.completed","response":{"output":[item]}});
    let mut cases = vec![
        vec![
            added.clone(),
            json!({"type":"response.function_call_arguments.delta",
            "output_index":0,"item_id":false,"delta":""}),
            complete.clone(),
        ],
        vec![
            added.clone(),
            json!({"type":"response.function_call_arguments.done",
            "output_index":0,"item_id":42,"arguments":item["arguments"]}),
            complete.clone(),
        ],
    ];
    for field in ["id", "call_id", "name"] {
        let mut changed = item.clone();
        changed[field] = json!({"value":"private-id"});
        cases.push(vec![
            added.clone(),
            json!({"type":"response.output_item.done",
            "output_index":0,"item":changed}),
            complete.clone(),
        ]);
        cases.push(vec![
            added.clone(),
            json!({"type":"response.completed","response":{"output":[changed]}}),
        ]);
    }
    for frames in cases {
        let source = Endpoint::new(frames).await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        let reason = format!("{:?}", error.failure);
        assert!(reason.contains("tool"), "{reason}");
        assert!(!reason.contains("private-id"));
    }
}

#[tokio::test]
async fn responses_malformed_arguments_cannot_authorize_an_earlier_snapshot() {
    let item = snapshot_call();
    let added = json!({"type":"response.output_item.added","output_index":0,"item":item});
    let complete = json!({"type":"response.completed","response":{"output":[item]}});
    for bad in [
        json!({"path":"private-replacement"}),
        json!([]),
        Value::Null,
        json!(42),
    ] {
        let mut changed = item.clone();
        changed["arguments"] = bad.clone();
        for frames in [
            vec![
                json!({"type":"response.output_item.added","output_index":0,"item":changed}),
                complete.clone(),
            ],
            vec![
                added.clone(),
                json!({"type":"response.function_call_arguments.delta","output_index":0,"delta":bad}),
                complete.clone(),
            ],
            vec![
                added.clone(),
                json!({"type":"response.output_item.done","output_index":0,"item":changed}),
                complete.clone(),
            ],
            vec![
                added.clone(),
                json!({"type":"response.completed","response":{"output":[changed]}}),
            ],
        ] {
            let source = Endpoint::new(frames).await;
            let error = try_cycle_model(
                source.provider(ProviderKind::OpenAiResponses).as_ref(),
                &[],
                "test",
            )
            .await
            .unwrap_err();
            let reason = format!("{:?}", error.failure);
            assert!(reason.contains("arguments"), "{reason}");
            assert!(!reason.contains("private-replacement"));
        }
    }
}

#[tokio::test]
async fn responses_headers_alone_cannot_finish_a_tool_with_empty_arguments() {
    let mut header = snapshot_call();
    header["status"] = json!("in_progress");
    header["arguments"] = json!("");
    let added = json!({"type":"response.output_item.added","output_index":0,"item":header});
    let mut missing = snapshot_call();
    missing.as_object_mut().unwrap().remove("arguments");
    let empty = json!({"type":"response.completed","response":{}});
    for frames in [
        vec![added.clone(), empty.clone()],
        vec![
            added.clone(),
            json!({"type":"response.completed","response":{"output":[missing]}}),
        ],
        vec![
            added.clone(),
            json!({"type":"response.output_item.done","output_index":0,"item":missing}),
        ],
        vec![
            added.clone(),
            json!({"type":"response.function_call_arguments.done","output_index":0,"arguments":"  "}),
            empty.clone(),
        ],
    ] {
        let source = Endpoint::new(frames).await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(format!("{:?}", error.failure).contains("missing arguments"));
    }
    let source = Endpoint::new(vec![
        added,
        json!({"type":"response.function_call_arguments.delta","output_index":0,"delta":"{}"}),
        empty,
    ])
    .await;
    let result = cycle(source.provider(ProviderKind::OpenAiResponses).as_ref(), &[]).await;
    assert_eq!(result.calls[0].arguments, json!({}));
}

#[tokio::test]
async fn responses_completed_cannot_override_a_failed_response_body() {
    for mut response in [
        json!({"status":"failed"}),
        json!({"status":"incomplete"}),
        json!({"status":"cancelled"}),
        json!({"status":"completed","error":{"code":"server_error","message":"interrupted"}}),
    ] {
        response["output"] = json!([snapshot_call()]);
        let source = Endpoint::new(vec![
            json!({"type":"response.completed","response":response}),
        ])
        .await;
        let error = try_cycle_model(
            source.provider(ProviderKind::OpenAiResponses).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(format!("{:?}", error.failure).contains("OpenAI Responses"));
    }
}

#[tokio::test]
async fn responses_final_snapshot_cannot_authorize_tools_with_unfinished_siblings() {
    for kind in ["message", "reasoning"] {
        for status in ["incomplete", "in_progress", "failed"] {
            let sibling = json!({"type":kind,"status":status,"content":[]});
            let complete = |output: Value| {
                json!({"type":"response.completed",
                "response":{"status":"completed","usage":{"output_tokens":7},"output":output}})
            };
            for frames in [
                vec![complete(json!([snapshot_call(), sibling]))],
                vec![
                    json!({"type":"response.output_item.done","output_index":1,"item":sibling}),
                    complete(json!([snapshot_call()])),
                ],
            ] {
                let source = Endpoint::new(frames).await;
                let error = try_cycle_model(
                    source.provider(ProviderKind::OpenAiResponses).as_ref(),
                    &[],
                    "test",
                )
                .await
                .expect_err("a partial snapshot cannot authorize a tool");
                assert!(format!("{:?}", error.failure).contains("incomplete item"));
                assert_eq!(error.usage.unwrap().output_tokens, Some(7));
            }
        }
    }
}

#[tokio::test]
async fn responses_incomplete_keeps_reported_usage_without_retrying() {
    let reported = json!({
        "input_tokens": 20,
        "input_tokens_details": {"cached_tokens": 8},
        "output_tokens": 6,
        "output_tokens_details": {"reasoning_tokens": 2},
        "total_tokens": 26,
    });
    let expected = Usage {
        input_tokens: Some(20),
        context_input_tokens: Some(20),
        output_tokens: Some(6),
        total_tokens: Some(26),
        cache_read_tokens: Some(8),
        cache_write_tokens: None,
        reasoning_tokens: Some(2),
    };

    for (usage, expected) in [
        (Some(reported), Some(expected)),
        (None, None),
        (Some(Value::Null), None),
    ] {
        let mut response = json!({
            "status": "incomplete",
            "incomplete_details": {"reason": "max_output_tokens"},
        });
        if let Some(usage) = usage {
            response["usage"] = usage;
        }
        let source = Endpoint::new(vec![
            json!({
                "type": "response.output_text.delta",
                "output_index": 0,
                "content_index": 0,
                "delta": "partial text",
            }),
            json!({"type": "response.incomplete", "response": response}),
        ])
        .await;
        let provider = source.provider(ProviderKind::OpenAiResponses);
        let failure = try_cycle_model(provider.as_ref(), &[], "test")
            .await
            .expect_err("an incomplete response must still fail the model cycle");
        assert_eq!(failure.partial_text, "partial text");
        assert_eq!(failure.finish_reason, Some(FinishReason::Length));
        assert!(!failure.retryable);
        assert_eq!(failure.usage, expected);
    }
}

#[tokio::test]
async fn responses_added_arguments_reach_history_once() {
    let added = |arguments: &str| {
        let mut item = snapshot_call();
        item["status"] = json!("in_progress");
        item["arguments"] = json!(arguments);
        json!({"type":"response.output_item.added","output_index":0,"item":item})
    };
    let full = added(r#"{"path":"test.txt"}"#);
    let complete = json!({"type":"response.completed","response":{}});
    let mut header = snapshot_call();
    header.as_object_mut().unwrap().remove("arguments");
    for frames in [
        vec![full.clone(), complete.clone()],
        vec![
            full.clone(),
            json!({"type":"response.completed","response":{"output":[header]}}),
        ],
        vec![
            added(r#"{"path":"#),
            json!({"type":"response.function_call_arguments.delta",
             "output_index":0,"item_id":"fc_issue102_item","delta":"\"test.txt\"}"}),
            complete,
        ],
        vec![
            full,
            json!({"type":"response.completed","response":{"output":[snapshot_call()]}}),
        ],
    ] {
        verify_replay(ProviderKind::OpenAiResponses, frames).await;
    }
}

#[tokio::test]
async fn snapshot_only_tool_survives_checkpoint_and_http_replay() {
    verify_replay(
        ProviderKind::OpenAiResponses,
        vec![json!({"type":"response.completed","response":{"output":[
            {"type":"reasoning","id":"rs_snapshot","summary":[]}, snapshot_call()
        ]}})],
    )
    .await;
}

#[tokio::test]
async fn snapshot_completes_partial_arguments_and_appends_only_new_calls() {
    let mut added = snapshot_call();
    added["arguments"] = json!("");
    added["status"] = json!("in_progress");
    let todo = json!({"merge":true,"todos":[{"id":"check","status":"completed"}]});
    let source = Endpoint::new(vec![
        json!({"type":"response.output_item.added","output_index":0,"item":added}),
        json!({"type":"response.function_call_arguments.delta","output_index":0,"delta":"{\"path\":"}),
        json!({"type":"response.completed","response":{"output":[snapshot_call(),
           {"type":"message","content":[{"type":"output_text","text":"Updating"}]},
           {"type":"function_call","call_id":"call_todo","name":"TodoWrite","arguments":todo.to_string()}
        ]}}),
    ]).await;
    let result = cycle(source.provider(ProviderKind::OpenAiResponses).as_ref(), &[]).await;
    assert_eq!(result.text, "Updating");
    assert_eq!(result.calls[0].arguments, json!({"path":"test.txt"}));
    assert_eq!(result.calls.len(), 2);
    assert_eq!(result.calls[1].index, 2);
    assert_eq!(result.calls[1].name, "TodoWrite");
    assert_eq!(result.calls[1].arguments, todo);
    assert_eq!(
        result.finish_reason,
        cursor_server::provider::FinishReason::ToolUse
    );
}

#[tokio::test]
async fn snapshot_supplies_missing_metadata_after_argument_events() {
    verify_replay(ProviderKind::OpenAiResponses, vec![
        json!({"type":"response.function_call_arguments.done","output_index":0,"item_id":"fc_issue102_item","arguments":"{\"path\":\"test.txt\"}"}),
        json!({"type":"response.completed","response":{"output":[snapshot_call()]}}),
    ]).await;
}

#[tokio::test]
async fn chat_tool_cannot_be_revived_by_a_second_finish_reason() {
    for (reason, name) in [
        ("content_filter", "Read"),
        ("length", "Read"),
        ("length", ""),
    ] {
        let source = Endpoint::new(vec![
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":CALL_ID,"type":"function",
                "function":{"name":name,"arguments":"{\"path\":\"test.txt\"}"}}]}}]}),
            json!({"choices":[{"delta":{},"finish_reason":reason}]}),
            json!({"choices":[{"delta":{},"finish_reason":"stop"}]}),
        ])
        .await;
        let result = try_cycle_model(
            source.provider(ProviderKind::OpenAiChat).as_ref(),
            &[],
            "test",
        )
        .await;
        let failure = result.unwrap_err();
        assert!(!failure.retryable, "{reason}: {failure:?}");
        if reason == "length" {
            assert_eq!(
                failure.finish_reason,
                Some(cursor_server::provider::FinishReason::Length)
            );
        } else {
            assert!(matches!(
                failure.failure,
                cursor_server::run::RunFailure::ProviderRefusal(_)
            ));
        }
    }
}

#[tokio::test]
async fn streamed_request_errors_identify_the_rejected_tool_without_exposing_its_schema() {
    for (kind, event) in [
        (
            ProviderKind::OpenAiResponses,
            json!({"type":"response.failed","response":{
                "instructions":"private", "error":{"type":"invalid_request_error","code":"custom","param":"tools.0","message":"Invalid input"}
            }}),
        ),
        (
            ProviderKind::OpenAiChat,
            json!({"error":{"type":"invalid_request_error","param":"tools[0].function.parameters","message":"Invalid input"}}),
        ),
        (
            ProviderKind::Anthropic,
            json!({"type":"error","status":422,"error":{"param":"tools.0.input_schema","message":"Invalid input"}}),
        ),
    ] {
        let source = Endpoint::new(vec![event.clone()]).await;
        let result = try_cycle_model(source.provider(kind).as_ref(), &[], "test")
            .await
            .unwrap_err();
        let cursor_server::run::RunFailure::Upstream(failure) = &result.failure else {
            panic!("{event}: {result:?}")
        };
        assert!(!result.retryable);
        assert_eq!(
            failure.kind,
            cursor_server::provider::failure::FailureKind::Request
        );
        assert!(failure.message.ends_with("Invalid input"));
        assert_eq!(
            failure.to_string(),
            format!("{} (tool Read)", failure.message)
        );
        assert!(!failure.message.contains("private"));
        assert!(!failure.message.contains("Read a test file"));
    }
}

#[tokio::test]
async fn structured_stream_error_keeps_reported_usage_without_accepting_output() {
    let error = json!({"code":"server_error","message":"busy"});
    for (kind, events) in [
        (
            ProviderKind::OpenAiChat,
            vec![
                json!({"choices":[],"usage":{"prompt_tokens":31,"completion_tokens":1}}),
                json!({"error":error,"usage":{"completion_tokens":7,"total_tokens":38},
                       "choices":[{"delta":{"content":"ignored"},"finish_reason":"stop"}]}),
            ],
        ),
        (
            ProviderKind::OpenAiResponses,
            vec![json!({"type":"response.failed","response":{"error":error,
                "usage":{"input_tokens":31,"output_tokens":7,"total_tokens":38},
                "output":[{"type":"message","content":[{"type":"output_text","text":"ignored"}]}]}})],
        ),
        (
            ProviderKind::Anthropic,
            vec![
                json!({"type":"message_start","message":{"usage":{"input_tokens":31,"output_tokens":0}}}),
                json!({"type":"message_delta","usage":{"output_tokens":7}}),
                json!({"type":"error","error":error}),
            ],
        ),
    ] {
        let source = Endpoint::new(events).await;
        let result = try_cycle_model(source.provider(kind.clone()).as_ref(), &[], "test")
            .await
            .unwrap_err();
        assert!(
            result.retryable && result.partial_text.is_empty(),
            "{result:?}"
        );
        assert_eq!(
            result.usage,
            Some(Usage {
                input_tokens: Some(31),
                context_input_tokens: Some(31),
                output_tokens: Some(7),
                total_tokens: Some(38),
                ..Default::default()
            }),
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn structured_stream_error_preserves_request_and_retry_classification() {
    use cursor_server::provider::failure::FailureKind::*;
    for (kind, event, expected) in [
        (
            ProviderKind::OpenAiChat,
            json!({"error":{"code":null,"type":"invalid_request_error","message":"503 timeout"}}),
            Request,
        ),
        (
            ProviderKind::OpenAiChat,
            json!({"error":{"code":"unknown_field","type":"invalid_request_error","message":"429"}}),
            Request,
        ),
        (
            ProviderKind::OpenAiResponses,
            json!({"type":"error","code":"rate_limit_exceeded","message":"400","param":"tools.0"}),
            RateLimit,
        ),
        (
            ProviderKind::OpenAiResponses,
            json!({"type":"error","status":400,"code":"server_error","message":"503"}),
            Request,
        ),
        (
            ProviderKind::OpenAiResponses,
            json!({"type":"response.failed","error":null,"response":{"error":{"code":"server_error","message":"400","param":"tools.0"}}}),
            Transient,
        ),
        (
            ProviderKind::OpenAiResponses,
            json!({"type":"response.failed","response":{"error":{"code":"invalid_prompt","message":"503","param":"tools.10"}}}),
            Request,
        ),
        (
            ProviderKind::OpenAiChat,
            json!({"error":{"type":"invalid_request_error","message":"400","param":"tools[0]x"}}),
            Request,
        ),
    ] {
        let source = Endpoint::new(vec![event.clone()]).await;
        let result = try_cycle_model(source.provider(kind).as_ref(), &[], "test")
            .await
            .unwrap_err();
        let cursor_server::run::RunFailure::Upstream(failure) = &result.failure else {
            panic!("{event}: {result:?}")
        };
        assert_eq!(failure.kind, expected, "{event}");
        assert_eq!(result.usage, None, "{event}");
        assert_eq!(failure.to_string(), failure.message, "{event}");
        assert_eq!(result.retryable, matches!(expected, RateLimit | Transient));
    }
}
