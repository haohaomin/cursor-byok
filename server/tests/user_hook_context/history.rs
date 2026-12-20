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
