//! Incoming history seeds a new conversation once. It never executes old tools.
use super::*;
use pb::{
    conversation_history_assistant_content::Content as Assistant,
    conversation_history_message::Message as Entry,
    conversation_history_tool_result_content::Content as ResultPart,
    conversation_history_user_content::Content as User,
};

fn supplied() -> pb::ConversationHistory {
    let note = |text: &str| pb::ConversationHistoryTextContent { text: text.into() };
    let assistant = |content| {
        Entry::Assistant(pb::ConversationHistoryAssistantMessage {
            content: vec![pb::ConversationHistoryAssistantContent {
                content: Some(content),
            }],
        })
    };
    let messages = [
        Entry::User(pb::ConversationHistoryUserMessage {
            content: vec![pb::ConversationHistoryUserContent {
                content: Some(User::Text(note("old question"))),
            }],
        }),
        assistant(Assistant::ToolCall(pb::ConversationHistoryToolCall {
            tool_call_id: "previous".into(),
            tool_name: "Read".into(),
            args_json: r#"{"path":"prior.rs"}"#.into(),
        })),
        Entry::Tool(pb::ConversationHistoryToolMessage {
            tool_call_id: "previous".into(),
            tool_name: "Read".into(),
            content: vec![pb::ConversationHistoryToolResultContent {
                content: Some(ResultPart::Text(note("previous result"))),
            }],
            ..Default::default()
        }),
        assistant(Assistant::Text(note("prior answer"))),
    ]
    .into_iter()
    .map(|message| pb::ConversationHistoryMessage {
        message: Some(message),
    })
    .collect();
    pb::ConversationHistory {
        messages,
        replace_user_info: None,
    }
}

fn with_history(id: &str) -> pb::AgentRunRequest {
    let mut req = request(user(id, "new question"));
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.conversation_history = Some(supplied());
    req
}

#[tokio::test]
async fn history_seeds_the_selected_branch_once_before_the_first_runtime_event() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store.clone(),
        &provider,
        with_history("first"),
        "first",
        None,
    )
    .await;
    assert_eq!(state.turns.len(), 1);
    let first = provider.requests().remove(0);
    assert_eq!(text(&first.history[0]), "old question");
    let ProjectedContent::Assistant { calls, .. } = &first.history[1].content else {
        panic!()
    };
    assert_eq!(calls[0].arguments["path"], "prior.rs");
    let ProjectedContent::ToolResult(result) = &first.history[2].content else {
        panic!()
    };
    assert_eq!(result.content, "previous result");
    assert_eq!(result.call_id, calls[0].call_id);
    assert!(
        matches!(&first.history[3].content, ProjectedContent::Assistant { text, .. } if text == "prior answer")
    );
    assert!(runtime(&first).contains("new question"));
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let replay = exchange(
        store.clone(),
        &provider,
        with_history("first"),
        "retry",
        None,
    )
    .await;
    assert_eq!(replay.turns.len(), 1);
    let mut next = with_history("next");
    next.conversation_state = Some(replay);
    let next = exchange(store.clone(), &provider, next, "next", None).await;
    assert_eq!(next.turns.len(), 2);
    exchange(store, &provider, with_history("last"), "last", None).await;
    let requests = provider.requests();
    assert_eq!(requests[0].history, requests[1].history);
    for pair in requests.windows(2) {
        assert_eq!(pair[0].prompt, pair[1].prompt);
        assert!(pair[1].history.starts_with(&pair[0].history));
        assert_eq!(
            pair[1]
                .history
                .iter()
                .filter(|m| text(m) == "old question")
                .count(),
            1
        );
    }
}

#[tokio::test]
async fn imported_tool_images_remain_interleaved_across_restart() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = with_history("first");
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let Some(Entry::Tool(tool)) =
        &mut action.conversation_history.as_mut().unwrap().messages[2].message
    else {
        unreachable!()
    };
    let image = |data: &str| {
        ResultPart::Image(pb::ConversationHistoryImageContent {
            data: data.into(),
            mime_type: Some("image/png".into()),
        })
    };
    let caption =
        |text: &str| ResultPart::Text(pb::ConversationHistoryTextContent { text: text.into() });
    tool.content = [
        image("AQI="),
        caption("图一"),
        image("AwQ="),
        image("AQI="),
        caption("图二"),
    ]
    .into_iter()
    .map(|part| pb::ConversationHistoryToolResultContent {
        content: Some(part),
    })
    .collect();
    let mut state = exchange(store.clone(), &provider, req, "images", None).await;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM blobs WHERE data IN (X'0102', X'0304')")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(count, 2);
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let mut next = request(user("second", "follow-up"));
    next.conversation_state = Some(state.clone());
    exchange(store.clone(), &provider, next, "second", None).await;
    state.turns.clear();
    let mut fork = request(user("fork", "roots only"));
    fork.conversation_state = Some(state);
    exchange(store, &provider, fork, "fork", None).await;
    let requests = provider.requests();
    assert!(requests[1].history.starts_with(&requests[0].history));
    let ProjectedContent::ToolResult(result) = &requests[1].history[2].content else {
        panic!()
    };
    assert_eq!(requests[2].history[2], requests[0].history[2]);
    let picture = |data| ContentPart::Image {
        mime_type: "image/png".into(),
        data,
    };
    assert_eq!(result.content, "图一\n图二");
    assert_eq!(
        result.provider_parts,
        [
            picture(vec![1, 2]),
            ContentPart::Text {
                text: "图一".into()
            },
            picture(vec![3, 4]),
            picture(vec![1, 2]),
            ContentPart::Text {
                text: "图二".into()
            }
        ]
    );
}

#[tokio::test]
async fn imported_redacted_reasoning_preserves_signed_boundaries_only_in_the_checkpoint() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = with_history("first");
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let Some(Entry::Assistant(message)) =
        &mut action.conversation_history.as_mut().unwrap().messages[3].message
    else {
        unreachable!()
    };
    let signed = |text: &str, signature: &str| {
        Assistant::Reasoning(pb::ConversationHistoryReasoningContent {
            text: text.into(),
            signature: Some(signature.into()),
        })
    };
    message.content.splice(
        0..0,
        [
            signed("one", "sig-one"),
            Assistant::RedactedReasoning(pb::ConversationHistoryRedactedReasoningContent {
                data: "opaque-data".into(),
            }),
            signed("two", "sig-two"),
        ]
        .into_iter()
        .map(|content| pb::ConversationHistoryAssistantContent {
            content: Some(content),
        }),
    );
    let mut state = exchange(store.clone(), &provider, req, "first", None).await;
    let mut found = false;
    for root in &state.root_prompt_messages_json {
        let bytes = store
            .get_blob(&BlobId::from_bytes(root).unwrap())
            .await
            .unwrap()
            .unwrap();
        let wire: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        if wire["content"][0]["signature"] == "sig-one" {
            assert_eq!(
                wire["content"],
                serde_json::json!([
                    {"type":"reasoning","text":"one","signature":"sig-one"},
                    {"type":"redacted-reasoning","data":"opaque-data"},
                    {"type":"reasoning","text":"two","signature":"sig-two"},
                    {"type":"text","text":"prior answer"}
                ])
            );
            found = true;
        }
    }
    assert!(found);
    state.turns.clear();
    let mut next = request(user("second", "follow-up"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "second", None).await;
    let requests = provider.requests();
    assert_eq!(
        requests[0].history[3].content,
        requests[1].history[3].content
    );
    let ProjectedContent::Assistant {
        text,
        thinking,
        replay_state: Some(state),
        ..
    } = &requests[1].history[3].content
    else {
        panic!()
    };
    assert_eq!(text, "prior answer");
    assert_eq!(thinking, "onetwo");
    assert_eq!(state.provider_kind, "cursor_opaque");
}

#[tokio::test]
async fn supplied_user_info_is_scoped_to_the_imported_input_and_its_retries() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (index, id) in ["first", "first", "next"].into_iter().enumerate() {
        let mut req = with_history(id);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.request_context.as_mut().unwrap().env = Some(pb::RequestContextEnv {
            os_version: "LOCAL_OS".into(),
            agent_transcripts_folder: "/local-transcripts".into(),
            ..Default::default()
        });
        if index == 1 {
            action.conversation_history = None;
        } else {
            let history = action.conversation_history.as_mut().unwrap();
            history.replace_user_info = Some(true);
            let Some(Entry::User(user)) = &mut history.messages[0].message else {
                unreachable!()
            };
            user.content[0].content = Some(User::Text(pb::ConversationHistoryTextContent {
                text: "<user_info>IMPORTED_OS</user_info>".into(),
            }));
        }
        exchange(
            store.clone(),
            &provider,
            req,
            &format!("info-{index}"),
            None,
        )
        .await;
    }
    let requests = provider.requests();
    assert_eq!(requests[0].history, requests[1].history);
    assert!(requests[2].history.starts_with(&requests[0].history));
    for (i, request) in requests.iter().enumerate() {
        let rendered = request
            .history
            .iter()
            .map(text)
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(rendered.matches("IMPORTED_OS").count(), 1);
        assert_eq!(rendered.contains("LOCAL_OS"), i == 2);
        assert!(rendered.contains("/local-transcripts"));
    }
}
