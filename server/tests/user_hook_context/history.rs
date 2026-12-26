//! Incoming history seeds a new conversation once. It never executes old tools.
use super::*;
use pb::{
    conversation_history_assistant_content::Content as Assistant,
    conversation_history_message::Message as Entry,
    conversation_history_tool_result_content::Content as ResultPart,
    conversation_history_user_content::Content as User,
};

fn supplied() -> pb::ConversationHistory {
    history_with_read("old question", "previous")
}

fn history_with_read(question: &str, call_id: &str) -> pb::ConversationHistory {
    history_with_tool(question, call_id, "Read", r#"{"path":"prior.rs"}"#)
}

fn history_with_tool(
    question: &str,
    call_id: &str,
    name: &str,
    args: &str,
) -> pb::ConversationHistory {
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
                content: Some(User::Text(note(question))),
            }],
        }),
        assistant(Assistant::ToolCall(pb::ConversationHistoryToolCall {
            tool_call_id: call_id.into(),
            tool_name: name.into(),
            args_json: args.into(),
        })),
        Entry::Tool(pb::ConversationHistoryToolMessage {
            tool_call_id: call_id.into(),
            tool_name: name.into(),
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
async fn a_replacement_checklist_does_not_require_superseded_todo_blobs() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = request(user("after-replace", "continue"));
    let kept = pb::TodoItem {
        id: "keep".into(),
        content: "Keep this".into(),
        status: pb::TodoStatus::Pending as i32,
        ..Default::default()
    }
    .encode_to_vec();
    let kept_id = BlobId::digest(&kept);
    req.conversation_state = Some(pb::ConversationStateStructure {
        todos: vec![
            kept_id.as_bytes().to_vec(),
            BlobId::digest(b"unavailable prior todo")
                .as_bytes()
                .to_vec(),
        ],
        ..Default::default()
    });
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.conversation_history = Some(history_with_tool(
        "new list",
        "replace",
        "TodoWrite",
        r#"{"merge":false,"todos":[
            {"id":"keep","content":"Keep this","status":"pending"},
            {"id":"new","content":"New task","status":"pending"}
        ]}"#,
    ));
    let state = exchange(store.clone(), &provider, req, "after-replace", None).await;
    assert_eq!(state.todos.len(), 2);
    assert_eq!(state.todos[0], kept_id.as_bytes());
    assert_eq!(store.get_blob(&kept_id).await.unwrap(), Some(kept));
    let id = BlobId::from_bytes(&state.todos[1]).unwrap();
    let bytes = store.get_blob(&id).await.unwrap().unwrap();
    let todo = pb::TodoItem::decode(bytes.as_slice()).unwrap();
    assert_eq!(todo.id, "new");
    assert_eq!(todo.content, "New task");
    assert_eq!(provider.requests().len(), 1);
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

fn with_tail(id: &str, tail: pb::ConversationHistory) -> pb::AgentRunRequest {
    let mut req = request(user(id, "new question"));
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.trailing_conversation_history = Some(tail);
    req
}

#[tokio::test]
async fn live_trailing_history_retains_separate_rounds_with_the_same_call_id() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut tail = history_with_read("older read", "shared");
    let second = history_with_tool("later glob", "shared", "Glob", r#"{"glob_pattern":"*.rs"}"#);
    tail.messages.extend(second.messages);
    let follow = with_tail("live", tail).action.unwrap();
    let state = exchange(
        store.clone(),
        &provider,
        with_history("first"),
        "live-rounds",
        Some(follow),
    )
    .await;
    let mut next = request(user("after", "continue"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "check-rounds", None).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    for request in &requests[1..] {
        let results: Vec<_> = request
            .history
            .iter()
            .filter_map(|message| match &message.content {
                ProjectedContent::ToolResult(result) if result.call_id == "shared" => {
                    Some(result.name.as_str())
                }
                _ => None,
            })
            .collect();
        assert_eq!(results, ["Read", "Glob"]);
    }
    assert!(requests[2].history.starts_with(&requests[1].history));
}

#[tokio::test]
async fn live_trailing_history_precedes_its_user_and_survives_retransmission_and_restart() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut tail = history_with_read("live history", "extra");
    tail.messages.splice(0..0, supplied().messages.drain(1..3));
    let mut follow = with_tail("second", tail).action.unwrap();
    let Some(pb::conversation_action::Action::UserMessageAction(action)) = &mut follow.action
    else {
        unreachable!()
    };
    action
        .request_context
        .as_mut()
        .unwrap()
        .hooks_additional_context = Some("LIVE_UPDATE".into());
    let state = exchange(
        store.clone(),
        &provider,
        with_history("first"),
        "live-context",
        Some(follow),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].prompt, requests[1].prompt);
    let added = requests[1]
        .history
        .strip_prefix(requests[0].history.as_slice())
        .unwrap();
    assert_eq!(added.len(), 6);
    assert_eq!(text(&added[0]), "live history");
    assert!(
        matches!(&added[1].content, ProjectedContent::Assistant { calls, .. } if calls.len() == 1 && calls[0].call_id == "extra")
    );
    assert!(
        matches!(&added[2].content, ProjectedContent::ToolResult(result) if result.call_id == "extra" && result.content == "previous result")
    );
    assert!(
        matches!(&added[3].content, ProjectedContent::Assistant { text, .. } if text == "prior answer")
    );
    assert!(text(&added[4]).contains("LIVE_UPDATE"));
    assert!(text(&added[5]).contains("new question"));
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let mut next = request(user("third", "continue"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "after-live", None).await;
    let continued = &provider.requests()[2].history;
    assert!(continued.starts_with(&requests[1].history));
    assert_eq!(
        continued
            .iter()
            .filter(|m| text(m) == "live history")
            .count(),
        1
    );
}

#[tokio::test]
async fn trailing_history_belongs_only_to_the_input_that_imported_it() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let first = exchange(
        store.clone(),
        &provider,
        with_history("first"),
        "first",
        None,
    )
    .await;
    let mut tail = history_with_read("additional context", "extra");
    tail.messages.splice(0..0, supplied().messages.drain(1..3));
    let mut req = with_tail("second", tail);
    req.conversation_state = Some(first.clone());
    let second = exchange(store.clone(), &provider, req, "second", None).await;
    assert_eq!(second.turns.len(), 2);

    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let mut invalid = history_with_read("conflict", "invalid-unfinished");
    invalid.messages.remove(2);
    let mut retry = with_tail("second", invalid);
    retry.conversation_state = Some(first.clone());
    let replay = exchange(store.clone(), &provider, retry, "retry", None).await;
    assert_eq!(replay.turns.len(), 2);
    let mut next = request(user("next", "continue"));
    next.conversation_state = Some(replay);
    exchange(store.clone(), &provider, next, "next", None).await;
    let mut sibling = request(user("sibling", "fork here"));
    sibling.conversation_state = Some(first);
    let fork = exchange(store, &provider, sibling, "sibling", None).await;
    assert_eq!(fork.turns.len(), 2);

    let requests = provider.requests();
    assert_eq!(requests[1].history, requests[2].history);
    for (index, req) in requests.iter().enumerate() {
        let extended = (1..=3).contains(&index);
        assert_eq!(
            req.history
                .iter()
                .filter(|m| text(m) == "additional context")
                .count(),
            usize::from(extended)
        );
        let results = req
            .history
            .iter()
            .filter_map(|m| match &m.content {
                ProjectedContent::ToolResult(result) => Some(result.call_id.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>();
        if extended {
            assert_eq!(results, ["previous", "extra"]);
            let note = req
                .history
                .iter()
                .position(|m| text(m) == "additional context")
                .unwrap();
            assert!(note >= requests[0].history.len());
            assert!(
                matches!(&req.history[note + 1].content, ProjectedContent::Assistant { calls, .. } if calls.len() == 1 && calls[0].call_id == "extra")
            );
            assert!(
                matches!(&req.history[note + 2].content, ProjectedContent::ToolResult(result) if result.call_id == "extra")
            );
        } else {
            assert_eq!(results, ["previous"]);
        }
    }
}
