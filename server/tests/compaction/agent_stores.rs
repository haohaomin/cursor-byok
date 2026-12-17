//! Real transport/storage with synthetic client context and FakeProvider.
use super::*;

fn registry(
    store: cursor_server::store::Store,
    provider: &fake_provider::FakeProvider,
) -> TransportRegistry {
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    )
}

fn context(path: Option<&str>, read_only: bool) -> pb::RequestContext {
    pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            workspace_paths: vec!["/remote/repo".into()],
            mounted_agent_stores: path
                .into_iter()
                .map(|path| pb::MountedAgentStore {
                    path: path.into(),
                    kind: pb::MountedAgentStoreKind::Self_ as i32,
                    alias: Some("persistent-work".into()),
                    read_only,
                    inherited_from_path: None,
                })
                .collect(),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn with_context(
    mut message: pb::AgentClientMessage,
    context: pb::RequestContext,
    parts: bool,
) -> pb::AgentClientMessage {
    let Some(pb::agent_client_message::Message::RunRequest(request)) = message.message.as_mut()
    else {
        panic!("RunRequest");
    };
    let action = request.action.as_mut().unwrap();
    if parts {
        action.request_context_parts = Some(pb::RequestContextPartReferences {
            dynamic_context: Some(context),
            ..Default::default()
        });
    } else {
        let Some(pb::conversation_action::Action::UserMessageAction(user)) = action.action.as_mut()
        else {
            panic!("UserMessageAction");
        };
        user.request_context = Some(context);
    }
    message
}

fn context_texts(request: &cursor_server::model::ModelRequest) -> Vec<String> {
    request
        .history
        .iter()
        .filter(|message| message.message_id.starts_with("request-context:"))
        .map(|message| {
            let ProjectedContent::Parts(parts) = &message.content else {
                panic!("context parts");
            };
            let [ContentPart::Text { text }] = parts.as_slice() else {
                panic!("context text");
            };
            text.clone()
        })
        .collect()
}

#[tokio::test]
async fn mounted_context_survives_transport_restart_changes_reversion_and_removal() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("stores", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    for i in 0..8 {
        provider.push(text_response(&format!("answer-{i}"), 100, 10));
    }
    let mut checkpoint = None;
    for (index, (path, read_only, parent, parts, expected_count)) in [
        (Some("/remote/store"), false, Some("/parent/a"), false, 1),
        (Some("/remote/store"), false, Some("/parent/a"), true, 1),
        (Some("/remote/store"), false, Some("/parent/b"), true, 2),
        (Some("/remote/store"), false, Some("/parent/a"), false, 3),
        (Some("/remote/store"), false, None, true, 4),
        (Some("/remote/store"), true, None, true, 5),
        (Some("/remote/store"), false, None, false, 6),
        (None, false, None, true, 7),
    ]
    .into_iter()
    .enumerate()
    {
        let registry = registry(store.clone(), &provider);
        let mut mounts = context(path, read_only);
        if let Some(store) = mounts
            .env
            .as_mut()
            .unwrap()
            .mounted_agent_stores
            .first_mut()
        {
            store.inherited_from_path = parent.map(str::to_owned);
        }
        let request = with_context(
            user_request(
                "stores",
                &format!("u{index}"),
                "continue",
                &model.model_hash,
                checkpoint,
            ),
            mounts,
            parts,
        );
        let result = run(&registry, &format!("mount-run-{index}"), request).await;
        assert!(
            matches!(result.end_stream, EndStream::Success {}),
            "{:?}",
            result.end_stream
        );
        checkpoint = result.checkpoints.last().cloned();
        registry.shutdown().await;
        let requests = provider.requests();
        assert_eq!(requests.len(), index + 1);
        let current = &requests[index];
        let contexts = context_texts(current);
        assert_eq!(contexts.len(), expected_count);
        let latest = contexts.last().unwrap();
        if let Some(path) = path {
            assert!(latest.contains(&format!("path=\"{path}\" read_only=\"{read_only}\"")));
        } else {
            assert!(
                latest.contains("No persistent agent stores were reported as mounted by Cursor.")
            );
            assert!(!latest.contains("/remote/store"));
        }
        if let Some(parent) = parent {
            assert!(latest.contains(&format!("inherited_from_path=\"{parent}\"")));
        } else {
            assert!(!latest.contains("inherited_from_path"));
        }
        if index > 0 {
            let previous = &requests[index - 1];
            assert_eq!(previous.history, current.history[..previous.history.len()]);
            assert_eq!(previous.prompt.instructions, current.prompt.instructions);
            assert_eq!(previous.prompt.tools, current.prompt.tools);
        }
        assert!(!current.prompt.instructions.contains("/remote/store"));
        let stored = store
            .load_current_messages(&ConversationId::new("stores"))
            .await
            .unwrap();
        assert_eq!(
            stored
                .iter()
                .filter(|message| message.message_id.starts_with("request-context:"))
                .count(),
            expected_count
        );
    }
}

#[tokio::test]
async fn automatic_compaction_retains_only_latest_mounted_context() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("mount-compaction", Some(100_000)))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response(&"x".repeat(400_000), 150_000, 1_000));
    provider.push(text_response("first summary batch", 80_000, 20));
    provider.push(text_response("durable summary", 30_000, 20));
    provider.push(text_response("continued", 20_000, 20));
    let registry = registry(store, &provider);
    let first = run(
        &registry,
        "mount-first",
        with_context(
            user_request("mount-compaction", "u1", "start", &model.model_hash, None),
            context(Some("/remote/old-store"), false),
            false,
        ),
    )
    .await;
    let mut latest_context = context(Some("/remote/current-store"), true);
    latest_context
        .env
        .as_mut()
        .unwrap()
        .agent_store_dynamic_mount_enabled = Some(true);
    latest_context.env.as_mut().unwrap().mounted_agent_stores[0].inherited_from_path =
        Some("/remote/parent-store".into());
    let second = run(
        &registry,
        "mount-second",
        with_context(
            user_request(
                "mount-compaction",
                "u2",
                "continue",
                &model.model_hash,
                first.checkpoints.last().cloned(),
            ),
            latest_context,
            true,
        ),
    )
    .await;
    assert!(
        matches!(second.end_stream, EndStream::Success {}),
        "{:?}",
        second.end_stream
    );
    assert_eq!(second.summary_completed, 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    let contexts = context_texts(requests.last().unwrap());
    assert_eq!(contexts.len(), 1);
    assert!(contexts[0].contains(r#"path="/remote/current-store" read_only="true""#));
    assert!(contexts[0].contains(r#"inherited_from_path="/remote/parent-store""#));
    assert!(contexts[0].contains("/cursor/stores/&lt;store-id&gt;"));
    assert!(!contexts[0].contains("Omitted stores are unavailable"));
    assert!(!contexts[0].contains("/remote/old-store"));
    registry.shutdown().await;
}

#[tokio::test]
async fn dynamic_mount_capability_survives_restart_and_toggles_without_prefix_changes() {
    let (_directory, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model("dynamic-stores", None))
        .await
        .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let cases = [
        (None, 1),
        (Some(false), 1),
        (Some(true), 2),
        (Some(true), 2),
        (Some(false), 3),
    ];
    for i in 0..cases.len() {
        provider.push(text_response(&format!("answer-{i}"), 100, 10));
    }
    let mut checkpoint = None;
    for (index, (enabled, expected_count)) in cases.into_iter().enumerate() {
        let registry = registry(store.clone(), &provider);
        let mut mounts = context(None, false);
        mounts
            .env
            .as_mut()
            .unwrap()
            .agent_store_dynamic_mount_enabled = enabled;
        let result = run(
            &registry,
            &format!("dynamic-{index}"),
            with_context(
                user_request(
                    "dynamic-stores",
                    &format!("u{index}"),
                    "continue",
                    &model.model_hash,
                    checkpoint,
                ),
                mounts,
                index % 2 == 0,
            ),
        )
        .await;
        assert!(
            matches!(result.end_stream, EndStream::Success {}),
            "{:?}",
            result.end_stream
        );
        checkpoint = result.checkpoints.last().cloned();
        registry.shutdown().await;
        let requests = provider.requests();
        assert_eq!(requests.len(), index + 1);
        let current = &requests[index];
        let contexts = context_texts(current);
        assert_eq!(contexts.len(), expected_count);
        assert_eq!(
            contexts
                .last()
                .unwrap()
                .contains("/cursor/stores/&lt;store-id&gt;"),
            enabled == Some(true)
        );
        if index > 0 {
            let previous = &requests[index - 1];
            assert_eq!(previous.history, current.history[..previous.history.len()]);
            assert_eq!(previous.prompt.instructions, current.prompt.instructions);
            assert_eq!(previous.prompt.tools, current.prompt.tools);
        }
        let stored = store
            .load_current_messages(&ConversationId::new("dynamic-stores"))
            .await
            .unwrap();
        assert_eq!(
            stored
                .iter()
                .filter(|message| message.message_id.starts_with("request-context:"))
                .count(),
            expected_count
        );
    }
}
