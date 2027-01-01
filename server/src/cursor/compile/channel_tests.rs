//! Channel admission is a new-user-turn boundary, never a continuation boundary.
mod plugin_models;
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
) -> crate::Result<CursorRunContext> {
    prepare_for_client(store, request, false, false, None).await
}

async fn prepare_for_client(
    store: &Store,
    request: &pb::AgentRunRequest,
    is_cli: bool,
    can_report: bool,
    plugins: Option<&crate::plugin::PluginRegistry>,
) -> crate::Result<CursorRunContext> {
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let registry = TransportRegistry::new(store.clone(), Arc::new(NoCalls), compiler.clone());
    let handle = registry.get_or_create("channel-compile").await.unwrap();
    handle
        .bind_append(
            None,
            None,
            Some(crate::cursor::transport::RunClient {
                is_cli,
                images: None,
            }),
        )
        .unwrap();
    let sync = BlobSynchronizer::new("channel-compile".into(), store.clone(), handle.clone());
    let context = RequestContextSynchronizer::new(handle, store.clone());
    let mut checkpoint = CheckpointBuilder::new(
        store.clone(),
        sync.clone(),
        request.conversation_state.clone(),
    );
    let mut request = request.clone();
    let inputs = preflight(&mut request, &sync, &context, store, None).await?;
    let result = prepare(
        "channel-compile",
        &mut request,
        inputs,
        PrepareDependencies {
            inherit_user: false,
            can_report,
            parent: None,
            supports_image_generation: false,
            compiler: &compiler,
            store,
            plugins,
            checkpoint: &mut checkpoint,
            blob_sync: &sync,
            local_rules_dir: None,
        },
    )
    .await
    .map(|(_, context)| context);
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
    request.selected_subagent_models.push(pb::RequestedModel {
        model_id: hidden.clone(),
        ..Default::default()
    });
    request
        .selected_subagent_model_details
        .push(pb::ModelDetails {
            model_id: hidden.clone(),
            ..Default::default()
        });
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
            ..Default::default()
        }),
    ] {
        request.action.as_mut().unwrap().action = Some(action);
        let result = prepare_request(&store, &request).await;
        assert!(result.is_ok(), "{:?}", result.err());
    }
    let mut request = user(&hidden);
    let Some(Action::UserMessageAction(action)) = &mut request.action.as_mut().unwrap().action
    else {
        unreachable!()
    };
    let value = b"\xef\xbb\xbf  /summarize\n".to_vec();
    let id = crate::store::BlobId::digest(&value).as_bytes().to_vec();
    let message = action.user_message.as_mut().unwrap();
    message.text.clear();
    message.text_blob_id = Some(id.clone());
    request
        .pre_fetched_blobs
        .push(pb::PreFetchedBlob { id, value });
    assert!(prepare_request(&store, &request).await.unwrap().compacting);
    let mut request = user(&hidden);
    request.subagent_type_name = Some("generalPurpose".into());
    let result = prepare_request(&store, &request).await;
    assert!(result.is_ok(), "{:?}", result.err());
    request = user("alias:independent");
    let result = prepare_request(&store, &request).await;
    assert!(result.is_ok(), "{:?}", result.err());
}

#[tokio::test]
async fn channel_selection_rejects_hidden_client_selected_subagent_models() {
    let (store, hidden) = configured().await;
    let input: ModelChannelInput = serde_json::from_value(serde_json::json!({"name":"Published", "type":"openai", "base_url":"https://example.test", "api_key":"published-key"})).unwrap();
    let channel = store.create_model_channel(&input).await.unwrap();
    let parent = store
        .create_channel_models(&channel.id, &[input.model_input("parent")])
        .await
        .unwrap()
        .remove(0);
    let selection = ModelChannelSelection::Channel {
        channel_id: channel.id,
    };
    for details_only in [false, true] {
        store.select_model_channel(&selection).await.unwrap();
        let mut request = user(&parent.model_hash);
        // Check every selected entry, including IDs supplied only in details.
        request.selected_subagent_models.push(pb::RequestedModel {
            model_id: parent.model_hash.clone(),
            ..Default::default()
        });
        if details_only {
            request
                .selected_subagent_model_details
                .push(pb::ModelDetails {
                    model_id: hidden.clone(),
                    ..Default::default()
                });
        } else {
            request.selected_subagent_models.push(pb::RequestedModel {
                model_id: hidden.clone(),
                ..Default::default()
            });
        }
        let result = prepare_request(&store, &request).await;
        assert!(
            matches!(result, Err(crate::Error::Config(ref reason)) if reason.contains("not published")),
            "hidden subagent accepted (details_only={details_only})"
        );
        store
            .select_model_channel(&ModelChannelSelection::All)
            .await
            .unwrap();
        let result = prepare_request(&store, &request).await;
        assert!(
            result.is_ok(),
            "published selection rejected: {:?}",
            result.err()
        );
    }
}

fn override_for(kind: &str, id: &str) -> pb::SubagentModelOverride {
    use pb::subagent_model_override::Selection;
    pb::SubagentModelOverride {
        subagent_type: kind.into(),
        selection: Some(match id {
            "disabled" => Selection::Disabled(true),
            "inherit" => Selection::Inherit(true),
            _ => Selection::Model(pb::RequestedModel {
                model_id: id.into(),
                ..Default::default()
            }),
        }),
    }
}

fn task(kind: &str) -> crate::model::ToolCall {
    crate::model::ToolCall {
        index: 0,
        call_id: "task".into(),
        model_call_id: "test".into(),
        name: "Task".into(),
        arguments: serde_json::json!({"subagent_type":kind, "prompt":"find", "description":"find"}),
        arguments_text: "{}".into(),
        argument_error: None,
    }
}

fn role_request(selected: Option<&str>) -> pb::AgentRunRequest {
    let mut req = user("parent");
    req.subagent_type_name = selected.map(str::to_owned);
    let action = req.action.as_mut().unwrap();
    action.request_context_parts = None;
    let Some(pb::conversation_action::Action::UserMessageAction(user)) = action.action.as_mut()
    else {
        unreachable!()
    };
    user.request_context = Some(pb::RequestContext {
        custom_subagents: vec![
            pb::CustomSubagent {
                name: "Inspector".into(),
                permission_mode: pb::CustomSubagentPermissionMode::Readonly as i32,
                ..Default::default()
            },
            pb::CustomSubagent {
                name: "inspector".into(),
                permission_mode: pb::CustomSubagentPermissionMode::Default as i32,
                ..Default::default()
            },
        ],
        ..Default::default()
    });
    req
}

#[tokio::test]
async fn readonly_roles_survive_task_dispatch_without_changing_other_roles() {
    use crate::cursor::tools::codec;
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let ctx = prepare_request(&store, &role_request(None)).await.unwrap();
    for (kind, readonly) in [
        ("Inspector", true),
        ("inspector", false),
        ("cursor-guide", true),
        ("generalPurpose", false),
    ] {
        for resume in [None, Some("self"), Some("existing")] {
            let mut call = task(kind);
            if let Some(id) = resume {
                call.arguments["resume"] = serde_json::json!(id);
            }
            call.arguments["readonly"] = serde_json::json!(false);
            let prepared = ctx.exec.prepare_call(&call).unwrap();
            let wire = codec::request(1, &prepared, &ctx.exec).unwrap();
            let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message
            else {
                panic!("missing exec")
            };
            let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
                panic!("missing subagent")
            };
            assert_eq!(args.readonly, readonly, "{kind} {resume:?}");
            assert_eq!(args.subagent_type, kind);
        }
    }
}

#[tokio::test]
async fn readonly_roles_survive_an_incomplete_list_and_clear_on_a_complete_replacement() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut ctx = prepare_request(&store, &role_request(None)).await.unwrap();
    ctx.update_roles(&mut pb::RequestContext {
        custom_subagents_info_complete: Some(false),
        custom_subagents: vec![pb::CustomSubagent {
            name: "new-reader".into(),
            permission_mode: pb::CustomSubagentPermissionMode::Readonly as i32,
            ..Default::default()
        }],
        ..Default::default()
    });
    assert!(ctx.exec.readonly_role("Inspector"));
    assert!(ctx.exec.readonly_role("new-reader"));
    assert!(!ctx.exec.readonly_role("inspector"));
    ctx.update_roles(&mut pb::RequestContext {
        custom_subagents_info_complete: Some(true),
        ..Default::default()
    });
    assert!(!ctx.exec.readonly_role("Inspector"));
    assert!(!ctx.exec.readonly_role("new-reader"));
    assert!(ctx.exec.readonly_role("cursor-guide"));
}

#[tokio::test]
async fn readonly_child_role_cannot_be_overridden_by_agent_input() {
    for (role, readonly) in [
        ("Inspector", true),
        ("inspector", false),
        ("cursor-guide", true),
        ("generalPurpose", false),
    ] {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let ctx = prepare_request(&store, &role_request(Some(role)))
            .await
            .unwrap();
        assert_eq!(
            ctx.exec.edits.validate("/src/main.rs").is_err(),
            readonly,
            "{role}"
        );
        assert_eq!(ctx.exec.edits.delete_denial().is_some(), readonly, "{role}");
        assert_eq!(ctx.mode == pb::AgentMode::Ask as i32, readonly, "{role}");
    }
}

#[tokio::test]
async fn explore_override_does_not_select_a_model_for_other_tasks() {
    let (store, _) = configured().await;
    let mut req = user("parent");
    req.subagent_model_overrides = vec![
        override_for("explore", "search"),
        override_for("shell", "shell-id"),
    ];
    for _ in 0..2 {
        let context = prepare_request(&store, &req).await.unwrap();
        for (kind, expected) in [
            ("generalPurpose", "parent"),
            ("explore", "search"),
            ("Explore", "search"),
            ("shell", "shell-id"),
            ("review", "parent"),
        ] {
            let mut call = task(kind);
            for model in [None, Some("inherit"), Some("chosen")] {
                if let Some(id) = model {
                    call.arguments["model"] = serde_json::json!(id);
                }
                assert_eq!(
                    context.exec.prepare_call(&call).unwrap().arguments["model"],
                    if model == Some("chosen") {
                        "chosen"
                    } else {
                        expected
                    },
                    "{kind}"
                );
            }
        }
        req.subagent_model_overrides.reverse();
    }
}

#[tokio::test]
async fn explore_override_disabled_preserves_unrelated_tasks_and_waits() {
    let (store, _) = configured().await;
    let mut req = user("parent");
    req.subagent_model_overrides = vec![override_for("explore", "disabled")];
    let context = prepare_request(&store, &req).await.unwrap();
    let mut explicit = task("explore");
    explicit.arguments["model"] = serde_json::json!("chosen");
    assert!(context.exec.task_disabled(&explicit));
    assert!(!context.exec.task_disabled(&task("generalPurpose")));
    assert!(context.exec.allow_subagents);
    assert!(context
        .checkpoint_prompt
        .tools
        .iter()
        .any(|tool| tool.name == "Task"));
}

#[tokio::test]
async fn channel_selection_checks_every_override() {
    let (store, hidden) = configured().await;
    let mut req = user("parent");
    req.subagent_model_overrides = vec![
        override_for("generalPurpose", "inherit"),
        override_for("explore", &hidden),
    ];
    assert!(
        matches!(prepare_request(&store,&req).await,Err(crate::Error::Config(reason)) if reason.contains("not published"))
    );
}

#[tokio::test]
async fn explore_override_automatic_only_uses_selected_cheaper_peers_for_new_searches() {
    use crate::store::{ModelTokenPricing, TokenPricingSettings};
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let input: ModelChannelInput = serde_json::from_value(serde_json::json!({"name":"Same", "type":"openai", "base_url":"https://example.test", "api_key":"synthetic"})).unwrap();
    let channel = store.create_model_channel(&input).await.unwrap();
    let models = store
        .create_channel_models(
            &channel.id,
            &["parent", "bad-cache", "cheaper", "unlisted", "other-price"]
                .map(|id| input.model_input(id)),
        )
        .await
        .unwrap();
    let other = store
        .create_model_channel(&ModelChannelInput {
            name: "Other".into(),
            ..input.clone()
        })
        .await
        .unwrap();
    let outsider = store
        .create_channel_models(&other.id, &[input.model_input("outsider")])
        .await
        .unwrap()
        .remove(0);
    let price = |model: &crate::model::ModelConfig, input, output, read| ModelTokenPricing {
        model_hash: model.model_hash.clone(),
        pricing: TokenPricingSettings {
            input_per_million: input,
            output_per_million: output,
            cache_read_per_million: read,
            cache_write_per_million: 1.,
        },
    };
    let parent = &models[0].model_hash;
    let cheaper = &models[2].model_hash;
    let mut req = user(parent);
    for model in [&models[1], &models[4], &outsider] {
        req.selected_subagent_models.push(pb::RequestedModel {
            model_id: model.model_hash.clone(),
            ..Default::default()
        });
    }
    req.selected_subagent_model_details.push(pb::ModelDetails {
        model_id: cheaper.clone(),
        ..Default::default()
    });
    let mut prices = vec![
        price(&models[0], 10., 20., 1.),
        price(&models[1], 0., 0., 5.),
        price(&models[3], 0., 0., 0.),
        price(&outsider, 0., 0., 0.),
        price(&models[4], 1., 30., 0.),
    ];
    store
        .set_model_pricing_settings(prices.clone())
        .await
        .unwrap();
    let selected = |ctx: &CursorRunContext, call: &crate::model::ToolCall| {
        ctx.exec.prepare_call(call).unwrap().arguments["model"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let search = task("explore");
    store.set_cheaper_explore(true).await.unwrap();
    assert_eq!(
        selected(&prepare_request(&store, &req).await.unwrap(), &search),
        *parent
    );
    prices.push(price(&models[2], 3., 6., 1.));
    store.set_model_pricing_settings(prices).await.unwrap();
    store.set_cheaper_explore(false).await.unwrap();
    assert_eq!(
        selected(&prepare_request(&store, &req).await.unwrap(), &search),
        *parent
    );
    store.set_cheaper_explore(true).await.unwrap();
    let ctx = prepare_request(&store, &req).await.unwrap();
    assert_eq!(selected(&ctx, &search), *cheaper);
    assert!(ctx
        .context_projection
        .subagent_models
        .contains("\"mode\":\"automatic\""));
    assert_eq!(selected(&ctx, &task("shell")), *parent);
    for (key, value, expected) in [
        ("model", "chosen", "chosen"),
        ("model", "inherit", cheaper.as_str()),
        ("resume", "existing", parent.as_str()),
    ] {
        let mut call = search.clone();
        call.arguments[key] = serde_json::json!(value);
        assert_eq!(selected(&ctx, &call), expected);
    }
    for (id, expected) in [("inherit", parent.as_str()), ("chosen", "chosen")] {
        req.subagent_model_overrides = vec![override_for("explore", id)];
        assert_eq!(
            selected(&prepare_request(&store, &req).await.unwrap(), &search),
            expected
        );
    }
    req.subagent_model_overrides = vec![override_for("explore", "disabled")];
    assert!(prepare_request(&store, &req)
        .await
        .unwrap()
        .exec
        .task_disabled(&search));
}

#[test]
fn explore_override_rejects_ambiguous_duplicate_roles() {
    let mut req = user("parent");
    req.subagent_model_overrides = vec![
        override_for("explore", "disabled"),
        override_for("Explore", "chosen"),
    ];
    assert!(model::overrides(&req).is_err());
}

#[tokio::test]
async fn subagent_parameters_survive_the_cursor_wire_by_role_and_final_model() {
    use crate::cursor::tools::codec;
    use pb::requested_model::ModelParameterValue as Param;
    use prost::Message;

    // Independent decode against Cursor 3.34.8's SubagentArgs descriptor.
    #[derive(Clone, PartialEq, Message)]
    struct WireTask {
        #[prost(string, tag = "3")]
        model_id: String,
        #[prost(message, repeated, tag = "21")]
        parameters: Vec<Param>,
    }
    let (store, _) = configured().await;
    let mut req = user("parent");
    let params = |reasoning: &str, fast: &str| {
        vec![
            Param {
                id: "reasoning".into(),
                value: reasoning.into(),
            },
            Param {
                id: "fast".into(),
                value: fast.into(),
            },
        ]
    };
    req.requested_model.as_mut().unwrap().parameters = params("low", "false");
    req.selected_subagent_models = vec![pb::RequestedModel {
        model_id: "alternate".into(),
        parameters: params("medium", "true"),
        ..Default::default()
    }];
    req.subagent_model_overrides = vec![pb::SubagentModelOverride {
        subagent_type: "explore".into(),
        selection: Some(pb::subagent_model_override::Selection::Model(
            pb::RequestedModel {
                model_id: "search".into(),
                parameters: params("xhigh", "false"),
                ..Default::default()
            },
        )),
    }];
    req.selected_subagent_models.push(pb::RequestedModel {
        model_id: "parent".into(),
        parameters: params("high", "true"),
        ..Default::default()
    });
    let ctx = prepare_request(&store, &req).await.unwrap();
    let mut resume = task("explore");
    resume.arguments["resume"] = serde_json::json!("existing");
    let resume = ctx.exec.prepare_call(&resume).unwrap();
    let wire = codec::request(2, &resume, &ctx.exec).unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
        panic!("missing exec")
    };
    let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
        panic!("missing subagent")
    };
    assert!(args.model_parameters.is_empty());
    assert_eq!(args.resume_agent_id.as_deref(), Some("existing"));
    for (kind, explicit, expected, parameters) in [
        ("explore", None, "search", params("xhigh", "false")),
        ("generalPurpose", None, "parent", params("low", "false")),
        (
            "explore",
            Some("alternate"),
            "alternate",
            params("medium", "true"),
        ),
        ("shell", Some("search"), "search", vec![]),
        ("explore", Some("unknown"), "unknown", vec![]),
    ] {
        let mut call = task(kind);
        if let Some(id) = explicit {
            call.arguments["model"] = serde_json::json!(id);
        }
        let prepared = ctx.exec.prepare_call(&call).unwrap();
        let wire = codec::request(1, &prepared, &ctx.exec).unwrap();
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
            panic!("missing exec")
        };
        let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
            panic!("missing subagent")
        };
        let decoded = WireTask::decode(args.encode_to_vec().as_slice()).unwrap();
        assert_eq!(decoded.model_id, expected);
        assert_eq!(
            decoded.parameters, parameters,
            "type={kind}, model={expected}"
        );
    }
}

#[tokio::test]
async fn mixed_review_tasks_keep_their_distinct_model_ids_and_parameters() {
    use crate::cursor::tools::codec;
    let (store, local) = configured().await;
    store
        .select_model_channel(&ModelChannelSelection::All)
        .await
        .unwrap();
    let mut req = user("parent");
    let official = "composer-2.5-fast";
    let selected = |id: &str, value: &str| pb::RequestedModel {
        model_id: id.to_owned(),
        parameters: vec![pb::requested_model::ModelParameterValue {
            id: "fast".into(),
            value: value.into(),
        }],
        ..Default::default()
    };
    req.selected_subagent_models = vec![selected(official, "true"), selected(&local, "false")];
    req.subagent_model_overrides = vec![override_for("generalPurpose", "different-default")];
    let context = prepare_request(&store, &req).await.unwrap();
    for (index, model) in req.selected_subagent_models.iter().enumerate() {
        let mut review = task("generalPurpose");
        review.call_id = format!("review-{index}");
        review.arguments["model"] = serde_json::json!(model.model_id);
        let prepared = context.exec.prepare_call(&review).unwrap();
        let wire = codec::request(index as u32 + 1, &prepared, &context.exec).unwrap();
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
            panic!("missing review execution")
        };
        let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
            panic!("missing review Task")
        };
        assert_eq!(args.model_id, model.model_id);
        assert_eq!(args.model_parameters, model.parameters);
    }
}

#[tokio::test]
async fn incomplete_live_environment_keeps_only_same_project_metadata() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut ctx = prepare_request(&store, &user("parent")).await.unwrap();
    let old = pb::RequestContextEnv {
        workspace_paths: vec!["/repo".into()],
        project_folder: "/project".into(),
        terminals_folder: "/project/terminals".into(),
        shell: "zsh".into(),
        smart_mode_classifier_auto_mode_enabled: Some(true),
        mounted_agent_stores: vec![Default::default()],
        ..Default::default()
    };
    ctx.refresh_workspace(
        Some(&pb::RequestContext {
            env: Some(old.clone()),
            ..Default::default()
        }),
        pb::AgentMode::Agent as i32,
        true,
    );
    for (project, complete, expected) in [
        ("", false, "/project/terminals"),
        ("/project", false, "/project/terminals"),
        ("/other", false, ""),
        ("", true, ""),
    ] {
        let mut update = pb::RequestContext {
            env: Some(pb::RequestContextEnv {
                workspace_paths: old.workspace_paths.clone(),
                project_folder: project.into(),
                shell: "fish".into(),
                ..Default::default()
            }),
            env_info_complete: Some(complete),
            ..Default::default()
        };
        ctx.complete_live_environment(&mut update);
        let env = update.env.unwrap();
        assert_eq!(env.terminals_folder, expected);
        assert_eq!(env.shell, "fish");
        assert!(env.mounted_agent_stores.is_empty());
        assert_eq!(env.smart_mode_classifier_auto_mode_enabled, None);
    }
}

#[tokio::test]
async fn incomplete_live_environment_recognizes_the_same_windows_roots_in_order() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut ctx = prepare_request(&store, &user("parent")).await.unwrap();
    let terminals = r"C:\project\terminals";
    let old = pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            workspace_paths: vec![r"C:\项目".into(), r"D:\src".into()],
            project_folder: r"C:\project".into(),
            terminals_folder: terminals.into(),
            os_version: "Windows".into(),
            ..Default::default()
        }),
        ..Default::default()
    };
    ctx.refresh_workspace(Some(&old), pb::AgentMode::Agent as i32, true);
    for (roots, project, expected) in [
        (["c:/项目", "D:/src"], "c:/project", terminals),
        (["C:/项目", "d:/src"], "", terminals),
        (["C:/项目", "d:/src"], "c:/Project", ""),
        (["C:/项目", "d:/Src"], "C:/project", ""),
        (["D:/src", "C:/项目"], "", ""),
        (["C:/项目", "E:/src"], "", ""),
        (["/mnt/c/项目", "/mnt/d/src"], "", ""),
    ] {
        let mut update = pb::RequestContext {
            env_info_complete: Some(false),
            env: Some(pb::RequestContextEnv {
                workspace_paths: roots.map(str::to_owned).into(),
                project_folder: project.into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        ctx.complete_live_environment(&mut update);
        let env = update.env.unwrap();
        assert_eq!(env.terminals_folder, expected, "{roots:?}, {project}");
        assert_eq!(env.workspace_paths, roots);
    }
}

#[tokio::test]
async fn live_image_workspace_follows_snapshots_and_mode() {
    use pb::AgentMode::{Agent, Ask, Debug, Plan};
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut ctx = prepare_request(&store, &user("parent")).await.unwrap();
    let snapshot = |root: &str| pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            workspace_paths: vec![root.into()],
            ..Default::default()
        }),
        ..Default::default()
    };
    let agent = Agent as i32;
    for root in ["/first", "/second"] {
        ctx.refresh_workspace(Some(&snapshot(root)), agent, true);
        assert_eq!(ctx.exec.image_directory.as_deref(), Some(root));
        ctx.refresh_workspace(None, agent, true);
        assert_eq!(ctx.exec.image_directory.as_deref(), Some(root));
    }
    for mode in [Ask, Plan, Debug] {
        let mut restricted = ctx.clone();
        restricted.refresh_workspace(None, mode as i32, true);
        assert!(restricted.exec.image_directory.is_none());
    }
    ctx.refresh_workspace(None, agent, false);
    assert!(ctx.exec.image_directory.is_none());
    ctx.refresh_workspace(Some(&pb::RequestContext::default()), agent, true);
    ctx.refresh_workspace(None, agent, true);
    assert!(ctx.exec.image_directory.is_none());
}

#[tokio::test]
async fn new_custom_tasks_use_the_selected_role_model_and_its_parameters() {
    use crate::cursor::tools::codec;
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let mut req = role_request(None);
    let alternate = pb::RequestedModel {
        model_id: "writer".into(),
        parameters: vec![pb::requested_model::ModelParameterValue {
            id: "fast".into(),
            value: "false".into(),
        }],
        ..Default::default()
    };
    req.selected_subagent_models.push(alternate.clone());
    let Some(pb::conversation_action::Action::UserMessageAction(user)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let snapshot = user.request_context.as_mut().unwrap();
    snapshot.custom_subagents[0].model = "writer".into();
    snapshot.custom_subagents[1].model = "not-selected".into();
    let mut ctx = prepare_request(&store, &req).await.unwrap();
    let dispatch =
        |ctx: &CursorRunContext, kind: &str, model: Option<&str>, resume: Option<&str>| {
            let mut call = task(kind);
            if let Some(id) = model {
                call.arguments["model"] = id.into();
            }
            if let Some(id) = resume {
                call.arguments["resume"] = id.into();
            }
            let prepared = ctx.exec.prepare_call(&call).unwrap();
            let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
                codec::request(1, &prepared, &ctx.exec).unwrap().message
            else {
                panic!("missing exec")
            };
            let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
                panic!("missing subagent")
            };
            args
        };
    for model in [
        None,
        Some(""),
        Some(" \t "),
        Some("\u{feff}"),
        Some("inherit"),
        Some(" INHERIT "),
    ] {
        let args = dispatch(&ctx, "Inspector", model, None);
        assert_eq!(args.model_id, "writer");
        assert_eq!(args.model_parameters, alternate.parameters);
        assert!(args.readonly);
    }
    assert_eq!(dispatch(&ctx, "inspector", None, None).model_id, "parent");
    for kind in [" Inspector ", "\u{feff}Inspector\t"] {
        let args = dispatch(&ctx, kind, None, None);
        assert_eq!(args.subagent_type, "Inspector");
        assert_eq!(args.model_id, "writer");
        assert_eq!(args.model_parameters, alternate.parameters);
        assert!(args.readonly);
    }
    let distinct = dispatch(&ctx, " inspector ", None, None);
    assert_eq!(distinct.subagent_type, "inspector");
    assert!(!distinct.readonly);
    assert_eq!(
        dispatch(&ctx, "Inspector", Some("chosen"), None).model_id,
        "chosen"
    );
    for target in ["self", "existing"] {
        let args = dispatch(&ctx, "Inspector", None, Some(target));
        assert_eq!(args.model_id, "parent");
        assert!(args.model_parameters.is_empty());
    }
    ctx.update_roles(&mut pb::RequestContext {
        custom_subagents_info_complete: Some(false),
        ..Default::default()
    });
    assert_eq!(dispatch(&ctx, "Inspector", None, None).model_id, "writer");
    let mut forced = pb::RequestContext {
        custom_subagents: vec![pb::CustomSubagent {
            name: "Inspector".into(),
            model: "writer".into(),
            force_default_model: true,
            ..Default::default()
        }],
        ..Default::default()
    };
    ctx.update_roles(&mut forced);
    assert_eq!(
        dispatch(&ctx, "Inspector", Some("chosen"), None).model_id,
        "writer"
    );
    assert!(!dispatch(&ctx, "Inspector", None, None).readonly);
    for (setting, expected) in [("override", "override"), ("inherit", "parent")] {
        req.subagent_model_overrides = vec![override_for("Inspector", setting)];
        let configured = prepare_request(&store, &req).await.unwrap();
        assert_eq!(
            dispatch(&configured, "Inspector", None, None).model_id,
            expected
        );
    }
    req.subagent_model_overrides = vec![override_for("Inspector", "disabled")];
    let disabled = prepare_request(&store, &req).await.unwrap();
    assert!(disabled.exec.task_disabled(&task("Inspector")));
    let padded = task(" Inspector ");
    assert!(disabled.exec.task_disabled(&padded));
    let prepared = disabled.exec.prepare_call(&padded).unwrap();
    assert!(disabled.exec.task_disabled(&prepared));
    assert_eq!(padded.arguments["subagent_type"], " Inspector ");
    ctx.update_roles(&mut pb::RequestContext {
        custom_subagents: vec![pb::CustomSubagent {
            name: " Inspector ".into(),
            permission_mode: pb::CustomSubagentPermissionMode::Readonly as i32,
            ..Default::default()
        }],
        ..Default::default()
    });
    let exact = dispatch(&ctx, " Inspector ", None, None);
    assert_eq!(exact.subagent_type, " Inspector ");
    assert!(exact.readonly);
    ctx.update_roles(&mut pb::RequestContext::default());
    assert_eq!(dispatch(&ctx, "Inspector", None, None).model_id, "parent");
}

#[tokio::test]
async fn only_cli_user_runs_without_a_snapshot_request_workspace_context() {
    use crate::cursor::{protocol::connect, transport::RunClient};
    use prost::Message;

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let registry = TransportRegistry::new(store.clone(), Arc::new(NoCalls), compiler);
    let handle = registry.get_or_create("cli").await.unwrap();
    let mut output = handle.subscribe();
    let blobs = BlobSynchronizer::new("cli".into(), store.clone(), handle.clone());
    let sync = RequestContextSynchronizer::new(handle.clone(), store);
    let mut req = user("model");
    req.action.as_mut().unwrap().request_context_parts = None;
    // A GUI run missing context must not wait for an executor response.
    assert_eq!(
        context::hydrate(&req, &sync, &blobs).await.unwrap(),
        pb::RequestContext::default()
    );
    handle
        .bind_append(
            None,
            None,
            Some(RunClient {
                is_cli: true,
                images: None,
            }),
        )
        .unwrap();
    for supplied in [
        user("model"),
        role_request(None),
        pb::AgentRunRequest {
            exclude_workspace_context: Some(true),
            ..req.clone()
        },
    ] {
        let expected = context::request_context(&supplied)
            .cloned()
            .unwrap_or_default();
        assert_eq!(
            context::hydrate(&supplied, &sync, &blobs).await.unwrap(),
            expected
        );
    }
    assert!(output.try_recv().is_err());

    let mut loading = std::pin::pin!(context::hydrate(&req, &sync, &blobs));
    assert!(futures_util::poll!(&mut loading).is_pending());
    let frame = output.try_recv().unwrap();
    let (_, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
        pb::AgentServerMessage::decode(payload).unwrap().message
    else {
        panic!("expected context request")
    };
    assert!(matches!(
        exec.message,
        Some(pb::exec_server_message::Message::RequestContextArgs(_))
    ));
    let snapshot = pb::RequestContext {
        agent_skills: vec![pb::AgentSkill {
            full_path: "/workspace/.agents/skills/probe/SKILL.md".into(),
            description: "cli skill".into(),
            ..Default::default()
        }],
        rules: vec![pb::CursorRule {
            content: "cli rule".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let reply = pb::RequestContextResult {
        result: Some(pb::request_context_result::Result::Success(
            pb::RequestContextSuccess {
                request_context: Some(snapshot.clone()),
                served_from_disk_cache: Some(false),
            },
        )),
    };
    assert!(
        sync.handle_client(&pb::ExecClientMessage {
            id: exec.id,
            message: Some(pb::exec_client_message::Message::RequestContextResult(
                reply
            )),
            ..Default::default()
        })
        .await
    );
    assert_eq!(loading.await.unwrap(), snapshot);
    registry.shutdown().await;
}

#[test]
fn cli_resume_uses_the_selected_branch_and_only_available_models() {
    use crate::cursor::tools::runtime::ExecContext;
    let exec = ExecContext {
        default_subagent_model: "parent".into(),
        model_parameters: ["reader", "writer"].map(|id| (id.into(), vec![])).into(),
        ..Default::default()
    };
    let branch = |id: &str| {
        std::collections::HashMap::from([(
            "child".into(),
            pb::SubagentPersistedState {
                model_id: Some(id.into()),
                ..Default::default()
            },
        )])
    };
    let reader = branch("reader");
    let writer = branch("writer");
    let dispatch = |states: &_, target: &str, explicit: Option<&str>| {
        let mut call = task("Inspector");
        call.arguments["resume"] = target.into();
        if let Some(model) = explicit {
            call.arguments["model"] = model.into();
        }
        exec.prepare_cli_task(&mut call, states);
        exec.prepare_call(&call).unwrap().arguments["model"].clone()
    };
    assert_eq!(dispatch(&reader, "child", None), "reader");
    assert_eq!(dispatch(&writer, "child", None), "writer");
    assert_eq!(dispatch(&writer, " \u{feff}child\t", None), "writer");
    assert_eq!(dispatch(&reader, "child", Some("")), "reader");
    assert_eq!(dispatch(&writer, "child", Some(" \t ")), "writer");
    assert_eq!(dispatch(&reader, "child", Some("inherit")), "reader");
    assert_eq!(dispatch(&reader, "child", Some("writer")), "writer");
    assert_eq!(dispatch(&branch("removed"), "child", None), "parent");
    for target in ["other", "self", ""] {
        assert_eq!(dispatch(&reader, target, None), "parent");
    }
}

#[tokio::test]
async fn cli_optional_task_type_defaults_on_create_and_restores_the_role_on_resume() {
    use crate::cursor::tools::codec;
    use pb::subagent_type::Type;
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let ctx = prepare_request(&store, &role_request(None)).await.unwrap();
    let state = |kind| pb::SubagentPersistedState {
        subagent_type: Some(pb::SubagentType { r#type: Some(kind) }),
        ..Default::default()
    };
    let states = std::collections::HashMap::from([
        (
            "agent".into(),
            state(Type::Custom(pb::SubagentTypeCustom {
                name: "Inspector".into(),
            })),
        ),
        (
            "guide".into(),
            state(Type::CursorGuide(pb::SubagentTypeCursorGuide {})),
        ),
        (
            "search".into(),
            state(Type::Explore(pb::SubagentTypeExplore {})),
        ),
    ]);
    for (target, explicit, kind, readonly) in [
        ("", None, "generalPurpose", false),
        ("self", None, "generalPurpose", false),
        ("agent", None, "Inspector", true),
        (" \u{feff}agent\n", None, "Inspector", true),
        ("agent", Some(""), "Inspector", true),
        ("agent", Some("  \t"), "Inspector", true),
        ("agent", Some("\u{feff}"), "Inspector", true),
        ("", Some("  "), "generalPurpose", false),
        ("guide", None, "cursor-guide", true),
        ("search", None, "explore", false),
        ("search", Some("Inspector"), "Inspector", true),
    ] {
        let mut call = task("");
        call.arguments["resume"] = target.into();
        call.arguments["model"] = "chosen".into();
        if let Some(name) = explicit {
            call.arguments["subagent_type"] = name.into();
        } else {
            call.arguments
                .as_object_mut()
                .unwrap()
                .remove("subagent_type");
        }
        ctx.exec.prepare_cli_task(&mut call, &states);
        let prepared = ctx.exec.prepare_call(&call).unwrap();
        let wire = codec::request(1, &prepared, &ctx.exec).unwrap();
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
            panic!("missing exec")
        };
        let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
            panic!("missing subagent")
        };
        assert_eq!(args.subagent_type, kind, "{target}");
        assert_eq!(args.readonly, readonly, "{target}");
        if kind == "Inspector" && explicit.is_none() {
            assert_eq!(args.resume_agent_id.as_deref(), Some("agent"));
            assert_eq!(prepared.arguments["resume"], "agent");
            assert_eq!(call.arguments["resume"], target);
        }
        if target != "self" {
            assert_eq!(args.model_id, "chosen");
        }
    }
}

#[tokio::test]
async fn cli_agent_messages_distinguish_delegation_and_bound_workers() {
    use pb::AgentMode::*;
    for (is_cli, role, mode, expected) in [
        (false, None, Agent, false),
        (true, Some("explore"), Agent, false),
        (true, None, Ask, false),
        (true, None, Plan, false),
        (true, None, Agent, true),
        (true, None, Debug, true),
        (true, None, Multitask, true),
    ] {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let mut req = role_request(role);
        let Some(pb::conversation_action::Action::UserMessageAction(user)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            panic!()
        };
        user.user_message.as_mut().unwrap().mode = mode as i32;
        let ctx = prepare_for_client(&store, &req, is_cli, false, None)
            .await
            .unwrap();
        let tools = &ctx.checkpoint_prompt.tools;
        assert_eq!(
            tools.iter().filter(|t| t.name == "SendToAgent").count(),
            usize::from(expected),
            "{mode:?} {role:?} CLI={is_cli}"
        );
    }

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let ctx = prepare_for_client(&store, &role_request(Some("explore")), true, true, None)
        .await
        .unwrap();
    let tool = ctx
        .checkpoint_prompt
        .tools
        .iter()
        .find(|t| t.name == "SendToAgent")
        .unwrap();
    assert_eq!(
        tool.parameters["properties"]["agent_id"]["enum"],
        serde_json::json!(["parent"])
    );
    assert!(!ctx.exec.allow_subagents);
}
