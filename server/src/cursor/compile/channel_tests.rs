//! Channel admission is a new-user-turn boundary, never a continuation boundary.
use super::*;
use crate::{
    cursor::{
        checkpoint::CheckpointBuilder,
        prompting::{PromptAssets, PromptCompiler},
        protocol::proto::agent::v1 as pb,
        services::{blob_sync::BlobSynchronizer, context_sync::RequestContextSynchronizer},
        TransportRegistry,
    },
    model::{ModelChannelInput, ModelChannelSelection, ModelInvocation},
    provider::{Provider, ProviderStream},
    store::Store,
};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
struct NoCalls;
impl Provider for NoCalls {
    fn stream(&self, _: ModelInvocation, _: CancellationToken) -> ProviderStream {
        panic!("compile must not invoke a provider")
    }
}
async fn prepare_request(
    store: &Store,
    request: &pb::AgentRunRequest,
) -> crate::Result<crate::model::PreparedRun> {
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let registry = TransportRegistry::new(store.clone(), Arc::new(NoCalls), compiler.clone());
    let handle = registry.get_or_create("channel-compile").await.unwrap();
    let sync = BlobSynchronizer::new("channel-compile".into(), store.clone(), handle.clone());
    let context = RequestContextSynchronizer::new(handle, store.clone());
    let checkpoint = CheckpointBuilder::new(
        store.clone(),
        sync.clone(),
        None,
        request.conversation_state.clone(),
    );
    let result = prepare(
        "channel-compile",
        request,
        PrepareDependencies {
            supports_image_generation: false,
            compiler: &compiler,
            store,
            checkpoint: &checkpoint,
            blob_sync: &sync,
            context_sync: &context,
            local_rules_dir: None,
        },
    )
    .await
    .map(|(run, _)| run);
    registry.shutdown().await;
    result
}
async fn configured() -> (Store, String) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let input: ModelChannelInput = serde_json::from_value(serde_json::json!({"name":"Channel", "type":"openai", "base_url":"https://example.test", "api_key":"synthetic"})).unwrap();
    let model = store
        .create_model(&input.model_input("model"))
        .await
        .unwrap();
    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    (store, model.model_hash)
}
fn user(model: &str) -> pb::AgentRunRequest {
    pb::AgentRunRequest {
        conversation_id: Some("channel-conversation".into()),
        requested_model: Some(pb::RequestedModel {
            model_id: model.into(),
            ..Default::default()
        }),
        action: Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::UserMessageAction(
                pb::UserMessageAction {
                    user_message: Some(pb::UserMessage {
                        text: "hello".into(),
                        message_id: "user-new".into(),
                        mode: pb::AgentMode::Agent as i32,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )),
            request_context_parts: Some(Default::default()),
            ..Default::default()
        }),
        ..Default::default()
    }
}
#[tokio::test]
async fn channel_selection_rejects_hidden_primary_and_effective_subagent_override() {
    let (store, hidden) = configured().await;
    let request = user(&hidden);
    assert!(
        prepare_request(&store, &request).await.is_err(),
        "hidden direct model accepted"
    );
    assert!(store
        .conversation(&crate::model::ConversationId::new("channel-conversation"))
        .await
        .unwrap()
        .is_none());
    let mut request = user("plugin:independent/provider/model");
    request
        .subagent_model_overrides
        .push(pb::SubagentModelOverride {
            subagent_type: "generalPurpose".into(),
            selection: Some(pb::subagent_model_override::Selection::Model(
                pb::RequestedModel {
                    model_id: hidden.clone(),
                    ..Default::default()
                },
            )),
        });
    assert!(
        prepare_request(&store, &request).await.is_err(),
        "hidden override accepted"
    );
    store
        .select_model_channel(&ModelChannelSelection::All)
        .await
        .unwrap();
    let result = prepare_request(&store, &request).await;
    assert!(result.is_ok(), "{:?}", result.err());
}
#[tokio::test]
async fn channel_selection_preserves_automatic_and_subagent_continuations() {
    let (store, hidden) = configured().await;
    use pb::conversation_action::Action;
    let mut request = user(&hidden);
    for action in [
        Action::ResumeAction(Default::default()),
        Action::SummarizeAction(Default::default()),
        Action::BackgroundTaskCompletionAction(pb::BackgroundTaskCompletionAction {
            completions: vec![pb::BackgroundTaskCompletion {
                task_id: "finished".into(),
                title: "Finished isolated command".into(),
                kind: pb::BackgroundTaskKind::Shell as i32,
                status: pb::BackgroundTaskStatus::Aborted as i32,
                reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
                ..Default::default()
            }],
        }),
    ] {
        request.action.as_mut().unwrap().action = Some(action);
        let result = prepare_request(&store, &request).await;
        assert!(result.is_ok(), "{:?}", result.err());
    }
    let mut request = user(&hidden);
    request.subagent_type_name = Some("generalPurpose".into());
    let result = prepare_request(&store, &request).await;
    assert!(result.is_ok(), "{:?}", result.err());
    request = user("alias:independent");
    let result = prepare_request(&store, &request).await;
    assert!(result.is_ok(), "{:?}", result.err());
}
