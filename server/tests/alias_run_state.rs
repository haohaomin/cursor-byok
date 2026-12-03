//! RunEngine owns model binding across tool rounds; a later Run starts fresh.
#[path = "support/fixtures.rs"]
mod fixtures;

use std::sync::{Arc, Mutex};

use cursor_server::{
    model::{
        ConversationId, ModelBinding, ModelInvocation, ModelSpec, PreparedRun, PromptSpec,
        RunAction, RunId, RunKind, ToolDefinition, ToolResult,
    },
    provider::{FinishReason, ModelEvent, Provider, ProviderStream},
    run::{self, CommandResult, RunEngine, RunEvent, RunOutcome},
};
use tokio_util::sync::CancellationToken;

struct InspectProvider(Arc<Mutex<Vec<ModelInvocation>>>);

impl Provider for InspectProvider {
    fn stream(&self, invocation: ModelInvocation, _: CancellationToken) -> ProviderStream {
        let mut calls = self.0.lock().unwrap();
        let is_first_round = invocation.provider_call_index == 0;
        if is_first_round {
            assert!(
                invocation.call_state.run.binding().is_none(),
                "a new Run must not inherit the previous binding"
            );
            invocation
                .call_state
                .run
                .bind(ModelBinding {
                    alias_id: "alias:test".into(),
                    target_id: invocation.run_id.clone(),
                    model: ModelSpec::new("primary"),
                })
                .unwrap();
        } else {
            let previous = calls.last().unwrap();
            assert!(Arc::ptr_eq(
                &previous.call_state.run,
                &invocation.call_state.run
            ));
            assert!(!Arc::ptr_eq(&previous.call_state, &invocation.call_state));
            assert_eq!(
                invocation.call_state.run.binding().unwrap().target_id,
                invocation.run_id
            );
            assert_eq!(previous.request.prompt, invocation.request.prompt);
            assert!(invocation
                .request
                .history
                .starts_with(&previous.request.history));
        }
        calls.push(invocation);
        let events = if is_first_round {
            vec![
                ModelEvent::Start {
                    model_call_id: "model-call".into(),
                },
                ModelEvent::ToolCallStart {
                    index: 0,
                    call_id: "read".into(),
                    name: "Read".into(),
                },
                ModelEvent::ToolCallArgumentsDelta {
                    index: 0,
                    delta: "{\"path\":\"test.txt\"}".into(),
                },
                ModelEvent::ToolCallEnd { index: 0 },
                ModelEvent::Done(FinishReason::ToolUse),
            ]
        } else {
            vec![
                ModelEvent::Start {
                    model_call_id: "answer".into(),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("done".into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::Stop),
            ]
        };
        Box::pin(futures_util::stream::iter(events.into_iter().map(Ok)))
    }
}

#[tokio::test]
async fn tool_rounds_share_binding_but_sequential_runs_do_not() {
    let (_directory, store) = fixtures::temp_store().await;
    let calls = Arc::new(Mutex::new(Vec::new()));
    for run_id in ["first", "second"] {
        let conversation_id = ConversationId::new("same-chat");
        let checkpoint = store.ensure_conversation(&conversation_id).await.unwrap();
        let prepared = PreparedRun {
            run_id: RunId::new(run_id),
            cursor_request_id: None,
            conversation_id,
            base_checkpoint_id: checkpoint,
            kind: RunKind::Root,
            model: ModelSpec::new("test"),
            prompt: PromptSpec {
                instructions: "stable instructions".into(),
                tools: vec![ToolDefinition {
                    name: "Read".into(),
                    description: "read".into(),
                    parameters: serde_json::json!({"type":"object"}),
                }],
            },
            initial_messages: vec![fixtures::user(run_id, "Read the file and answer")],
            action: RunAction::Start,
        };
        let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
        let provider = Arc::new(InspectProvider(calls.clone()));
        let engine = RunEngine::new(store.clone(), provider, None);
        let cancellation = handle.cancellation();
        let task = tokio::spawn(async move { engine.run(prepared, port, cancellation).await });
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                match session.events.recv().await.unwrap() {
                    RunEvent::MessagesCommitted(commit) => commit.barrier.complete(Ok(())),
                    RunEvent::ExecuteToolRound { calls, .. } => {
                        assert_eq!(calls.len(), 1);
                        assert_eq!(
                            handle
                                .tool_result(ToolResult {
                                    call_id: calls[0].call_id.clone(),
                                    content: "fixture".into(),
                                    is_error: false,
                                    image: None,
                                })
                                .await,
                            CommandResult::Applied
                        );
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
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    assert!(!Arc::ptr_eq(
        &calls[0].call_state.run,
        &calls[2].call_state.run
    ));
}
