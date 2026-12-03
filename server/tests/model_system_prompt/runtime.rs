//! RunEngine + SQLite + actual router/HTTP, including model-group failover.
use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cursor_server::{
    alias::{AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    model::{
        ConversationId, ModelConfigInput, ModelSpec, PreparedRun, PromptSpec, RunAction, RunId,
        RunKind, ToolDefinition, ToolResult,
    },
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
    provider::ProviderRouter,
    run::{self, RunEngine, RunEvent, RunOutcome},
};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

#[tokio::test]
async fn direct_model_keeps_prompt_during_tool_rounds_and_reloads_on_next_run() {
    check(false).await;
}

#[tokio::test]
async fn group_failover_uses_selected_prompt_and_keeps_it_during_tool_rounds() {
    check(true).await;
}

async fn check(group: bool) {
    let (_directory, store) = super::fixtures::temp_store().await;
    let (sender, mut requests) = tokio::sync::mpsc::unbounded_channel();
    let app=Router::new().route("/v1/chat/completions",post(move |Json(body):Json<Value>| {
        let sender=sender.clone();
        async move {
            sender.send(body.clone()).unwrap();
            if body["model"]=="primary" {return (StatusCode::SERVICE_UNAVAILABLE,Json(json!({"error":"isolated failover test"}))).into_response();}
            let tool_completed=body["messages"].as_array().unwrap().iter().any(|m|m["role"]=="tool");
            let (delta,finish)=if !tool_completed {
                (json!({"tool_calls":[{"index":0,"id":"read","type":"function","function":{"name":"Read","arguments":"{\"path\":\"test.txt\"}"}}]}),"tool_calls")
            } else { (json!({"content":"done"}),"stop") };
            let chunk=json!({"choices":[{"delta":delta,"finish_reason":null}]});
            let done=json!({"choices":[{"delta":{},"finish_reason":finish}]});
            ([("content-type","text/event-stream")],format!("data: {chunk}\n\ndata: {done}\n\ndata: [DONE]\n\n")).into_response()
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let input = |name: &str, text: &str| -> ModelConfigInput {
        serde_json::from_value(json!({
        "display_name":name,"type":"openai","base_url":format!("http://{address}/v1"),"api_key":"isolated","tooltip_data":"test","model_id":name,"openai_endpoint":"/v1/chat/completions",
        "system_prompt_enabled":true,"system_prompt":text,"system_prompt_position":"after"
    })).unwrap()
    };
    let primary = store
        .create_model(&input("primary", "WRONG_SOURCE"))
        .await
        .unwrap();
    let mut selected_input = input("selected", "ORIGINAL");
    let selected = store.create_model(&selected_input).await.unwrap();
    let model_id = if group {
        store
            .create_alias(&AliasInput {
                display_name: "test group".into(),
                description: "test".into(),
                enabled: true,
                sticky: false,
                return_mode: ReturnMode::NewSessions,
                targets: vec![&primary, &selected]
                    .into_iter()
                    .map(|m| AliasTargetInput {
                        id: None,
                        source: AliasSource::Api {
                            model_hash: Some(m.model_hash.clone()),
                        },
                        enabled: true,
                    })
                    .collect(),
            })
            .await
            .unwrap()
            .id
    } else {
        selected.model_hash.clone()
    };
    let clients = NetworkClients::new(store.clone());
    let runtime = PluginRuntime::managed().unwrap();
    let plugins =
        PluginRegistry::managed(store.clone(), clients.clone(), runtime, "0.1.0".into()).unwrap();
    let provider = Arc::new(ProviderRouter::new(
        store.clone(),
        plugins,
        clients,
        Duration::from_secs(5),
        Duration::from_secs(5),
    ));
    for (id, expected) in [("first", "ORIGINAL"), ("next", "UPDATED")] {
        let conversation_id = ConversationId::new("same-conversation");
        let checkpoint = store.ensure_conversation(&conversation_id).await.unwrap();
        let prepared = PreparedRun {
            run_id: RunId::new(id),
            cursor_request_id: None,
            conversation_id,
            base_checkpoint_id: checkpoint,
            kind: RunKind::Root,
            model: ModelSpec::new(&model_id),
            prompt: PromptSpec {
                instructions: "BUILTIN".into(),
                tools: vec![ToolDefinition {
                    name: "Read".into(),
                    description: "Read file".into(),
                    parameters: json!({"type":"object"}),
                }],
            },
            initial_messages: vec![super::fixtures::user(id, "read and continue")],
            action: RunAction::Start,
        };
        let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 64);
        let engine = RunEngine::new(store.clone(), provider.clone(), None);
        let cancel = handle.cancellation();
        let task = tokio::spawn(async move { engine.run(prepared, port, cancel).await });
        let mut saw_selection = false;
        tokio::time::timeout(Duration::from_secs(12), async {
            while let Some(event) = session.events.recv().await {
                match event {
                    RunEvent::ModelSystemPrompt(config) => {
                        assert_eq!(config.unwrap().text, expected);
                        saw_selection = true;
                    }
                    RunEvent::MessagesCommitted(commit) => commit.barrier.complete(Ok(())),
                    RunEvent::ExecuteToolRound { calls, .. } => {
                        assert!(
                            !group || saw_selection,
                            "checkpoint configuration must precede tools"
                        );
                        selected_input.system_prompt.text = "UPDATED".into();
                        store
                            .update_model(&selected.model_hash, &selected_input)
                            .await
                            .unwrap();
                        handle
                            .tool_result(ToolResult {
                                call_id: calls[0].call_id.clone(),
                                content: "file contents".into(),
                                is_error: false,
                                image: None,
                            })
                            .await;
                    }
                    RunEvent::Ended(outcome) => {
                        assert_eq!(outcome, RunOutcome::Completed);
                        break;
                    }
                    _ => {}
                }
            }
            assert_eq!(task.await.unwrap(), RunOutcome::Completed);
        })
        .await
        .unwrap();
    }
    let mut bodies = Vec::new();
    while let Ok(body) = requests.try_recv() {
        bodies.push(body);
    }
    if group {
        let failed = bodies.iter().find(|b| b["model"] == "primary").unwrap();
        assert_eq!(failed["messages"][0]["content"], "BUILTIN\n\nWRONG_SOURCE");
    }
    let selected = bodies
        .iter()
        .filter(|b| b["model"] == "selected")
        .collect::<Vec<_>>();
    assert_eq!(selected.len(), 3);
    assert_eq!(selected[0]["messages"][0]["content"], "BUILTIN\n\nORIGINAL");
    assert_eq!(selected[1]["messages"][0]["content"], "BUILTIN\n\nORIGINAL");
    assert_eq!(selected[2]["messages"][0]["content"], "BUILTIN\n\nUPDATED");
    assert!(selected[1]["messages"]
        .as_array()
        .unwrap()
        .starts_with(selected[0]["messages"].as_array().unwrap()));
    let original = &selected[1]["messages"].as_array().unwrap()[1..];
    assert!(
        selected[2]["messages"].as_array().unwrap()[1..].starts_with(original),
        "config changes must not rewrite earlier history"
    );
    server.abort();
}
