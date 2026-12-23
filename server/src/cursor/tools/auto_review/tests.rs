//! Lifecycle tests use no external model or client execution.
use super::super::{codec, runtime::ExecContext, tool_call_result::tool_result_channel};
use super::*;
use crate::{
    model::{ModelInvocation, ModelRequest, ModelSpec},
    provider::{FinishReason, ModelEvent, ProviderStream},
    Result,
};
use futures_util::{future::BoxFuture, stream, StreamExt};
use std::{collections::VecDeque, sync::Mutex};

#[derive(Default)]
struct Probe {
    gates: Mutex<VecDeque<Option<Arc<tokio::sync::Notify>>>>,
    requests: Mutex<Vec<ModelRequest>>,
    cancellations: Mutex<Vec<CancellationToken>>,
    context_limit: Option<u64>,
}
impl Provider for Probe {
    fn resolve_model<'a>(
        &'a self,
        mut model: ModelSpec,
        _: &'a str,
        _run: &'a crate::model::ModelRunState,
    ) -> BoxFuture<'a, Result<ModelSpec>> {
        Box::pin(async move {
            model.context_window_tokens = self.context_limit;
            model.max_output_tokens = Some(128);
            model.extra_params = json!({"arbitrary_main_model_option":true});
            model.system_prompt = Some(crate::model::SystemPromptConfig {
                enabled: true,
                text: "CUSTOM_REVIEW_BYPASS".into(),
                ..Default::default()
            });
            Ok(model)
        })
    }
    fn stream(
        &self,
        invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        assert!(!invocation.prompt_cache_enabled);
        assert_eq!(invocation.conversation_id, "review-test");
        assert!(invocation.call_id.starts_with("auto-review-"));
        self.requests.lock().unwrap().push(invocation.request);
        self.cancellations.lock().unwrap().push(cancellation);
        let gate = self.gates.lock().unwrap().pop_front().flatten();
        Box::pin(
            stream::once(async move {
                if let Some(gate) = gate {
                    gate.notified().await;
                }
                vec![
                    Ok(ModelEvent::TextDelta(
                        r#"{"decision":"allow","reason":"Authorized."}"#.into(),
                    )),
                    Ok(ModelEvent::Done(FinishReason::Stop)),
                ]
            })
            .flat_map(stream::iter),
        )
    }
}
fn context() -> AutoReviewContext {
    AutoReviewContext::from_request(
        &pb::RequestContext {
            env: Some(pb::RequestContextEnv {
                smart_mode_classifier_auto_mode_enabled: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        },
        "review-model",
        pb::AgentMode::Agent as i32,
    )
    .unwrap()
}
fn call(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        index: 0,
        call_id: "same-call".into(),
        model_call_id: "main".into(),
        name: name.into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    }
}
async fn token(probe: &Probe, index: usize) -> CancellationToken {
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if let Some(token) = probe.cancellations.lock().unwrap().get(index).cloned() {
                return token;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn interrupt_discards_already_allowed_exec_and_interaction_queues() {
    for interaction in [false, true] {
        let runtime = CursorToolRuntime::default();
        let probe = Arc::new(Probe::default());
        let reviewer = AutoReviewer::new(probe.clone());
        let (results, _) = tool_result_channel();
        let call = if interaction {
            call("WebFetch", json!({"url":"https://example.invalid"}))
        } else {
            call("Shell", json!({"command":"git status"}))
        };
        let exec_context = ExecContext::default();
        let request = if interaction {
            codec::tool_query(
                runtime
                    .reserve_interaction(&call, &exec_context)
                    .await
                    .unwrap(),
                &call,
            )
            .unwrap()
        } else {
            codec::request(
                runtime.reserve_exec(&call, &exec_context).await.unwrap(),
                &call,
                &exec_context,
            )
            .unwrap()
        };
        assert!(reviewer
            .hold(
                &runtime,
                &results,
                &call,
                &context(),
                "review-test",
                &[],
                None,
                request
            )
            .await
            .is_none());
        // The guard is dropped only after queueing the allowed request.
        tokio::time::timeout(Duration::from_secs(2), token(&probe, 0).await.cancelled())
            .await
            .unwrap();
        runtime.interrupt_for_message().await;
        assert!(
            tokio::time::timeout(Duration::from_millis(20), runtime.next_message())
                .await
                .is_err()
        );
        let requests = probe.requests.lock().unwrap();
        assert_eq!(requests[0].model.max_output_tokens, Some(128));
        assert_eq!(requests[0].model.extra_params, json!({}));
    }
}

#[tokio::test]
async fn replacement_worker_owns_allow_for_reused_call_id() {
    let runtime = CursorToolRuntime::default();
    let probe = Arc::new(Probe::default());
    let gate = Arc::new(tokio::sync::Notify::new());
    probe
        .gates
        .lock()
        .unwrap()
        .extend([Some(gate.clone()), None]);
    let reviewer = AutoReviewer::new(probe.clone());
    let (results, _) = tool_result_channel();
    let exec_context = ExecContext::default();
    let mut ids = vec![];
    for command in ["git status", "git diff"] {
        let call = call("Shell", json!({"command":command}));
        let id = runtime.reserve_exec(&call, &exec_context).await.unwrap();
        ids.push(id);
        let request = codec::request(id, &call, &exec_context).unwrap();
        reviewer
            .hold(
                &runtime,
                &results,
                &call,
                &context(),
                "review-test",
                &[],
                None,
                request,
            )
            .await;
        token(&probe, ids.len() - 1).await;
    }
    tokio::time::timeout(Duration::from_secs(2), token(&probe, 0).await.cancelled())
        .await
        .unwrap();
    gate.notify_one();
    let message = tokio::time::timeout(Duration::from_secs(2), runtime.next_message())
        .await
        .unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message else {
        panic!()
    };
    assert_eq!(exec.id, ids[1]);
    assert!(
        tokio::time::timeout(Duration::from_millis(20), runtime.next_message())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn full_input_must_fit_resolved_model_context() {
    let probe = Arc::new(Probe {
        context_limit: Some(128),
        ..Default::default()
    });
    let provider: Arc<dyn Provider> = probe.clone();
    let result = decision::classify(
        &provider,
        "review-model",
        "review-test",
        "full input".repeat(100),
        CancellationToken::new(),
    )
    .await;
    assert!(result.is_err());
    assert!(probe.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn custom_prompt_does_not_alter_the_independent_approval_instructions() {
    let probe = Arc::new(Probe::default());
    let provider: Arc<dyn Provider> = probe.clone();
    decision::classify(
        &provider,
        "model",
        "review-test",
        "authorized read".into(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    let requests = probe.requests.lock().unwrap();
    assert_eq!(
        requests[0]
            .model
            .instructions(&requests[0].prompt.instructions),
        requests[0].prompt.instructions
    );
}

#[tokio::test]
async fn allowed_web_fetch_keeps_its_owner_until_the_client_approves() {
    use crate::{cursor::tools::ToolDispatcher, search::WebCache, store::Store};
    let cache = WebCache::default();
    let url = "https://example.invalid/";
    let (_, entry) = cache
        .store("review-test", url, "approved cached page".into())
        .await
        .unwrap();
    let runtime = CursorToolRuntime::default();
    let (results, mut receiver) = tool_result_channel();
    let dispatcher = ToolDispatcher::with_results(
        runtime.clone(),
        results.clone(),
        Store::connect("sqlite::memory:").await.unwrap(),
        cache,
    );
    let reviewer = AutoReviewer::new(Arc::new(Probe::default()));
    let call = call("WebFetch", json!({"url":url,"content_id":entry.content_id}));
    let exec = ExecContext {
        conversation_id: "review-test".into(),
        ..Default::default()
    };
    let id = runtime.reserve_interaction(&call, &exec).await.unwrap();
    let request = codec::tool_query(id, &call).unwrap();
    assert!(reviewer
        .hold(
            &runtime,
            &results,
            &call,
            &context(),
            "review-test",
            &[],
            None,
            request
        )
        .await
        .is_none());
    let message = tokio::time::timeout(Duration::from_secs(2), runtime.next_message())
        .await
        .unwrap();
    let Some(pb::agent_server_message::Message::InteractionQuery(query)) = message.message else {
        panic!("approval")
    };
    assert_eq!(query.id, id);
    assert!(receiver.try_recv().is_none());
    let reply = pb::InteractionResponse {
        id,
        result: Some(pb::interaction_response::Result::WebFetchRequestResponse(
            pb::WebFetchRequestResponse {
                result: Some(pb::web_fetch_request_response::Result::Approved(
                    Default::default(),
                )),
            },
        )),
    };
    dispatcher.interaction_response(&reply).await.unwrap();
    let done = tokio::time::timeout(Duration::from_secs(2), receiver.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(done.result().content.ends_with("approved cached page"));
}
