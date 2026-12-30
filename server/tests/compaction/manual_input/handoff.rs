//! A fresh transport can contain the very input that it inherits from the old one.
use super::*;

#[tokio::test]
async fn replacement_repeats_the_queued_user_as_its_own_input() {
    check_replacement("next", "NEW_GOAL", false, None).await;
}

#[tokio::test]
async fn replacement_prepends_the_queued_user_to_a_new_question() {
    check_replacement("other", "SECOND_GOAL", true, None).await;
}

#[tokio::test]
async fn replacement_keeps_equal_text_with_a_different_id() {
    check_replacement("other", "NEW_GOAL", false, None).await;
}

#[tokio::test]
async fn edited_replacement_uses_the_new_text_for_the_same_id() {
    check_replacement("next", "EDITED_GOAL", false, None).await;
}

#[tokio::test]
async fn replacement_updates_the_queued_note_and_repeats_the_tail() {
    let history = tail("QUEUED_HISTORY");
    check_replacement("next", "NEW_GOAL", true, Some((history, "QUEUED_HISTORY"))).await;
}

#[tokio::test]
async fn empty_replacement_history_keeps_the_queued_history() {
    let empty = pb::ConversationHistory::default();
    check_replacement("next", "NEW_GOAL", true, Some((empty, "QUEUED_HISTORY"))).await;
}

#[tokio::test]
async fn replacement_with_only_history_placeholders_keeps_the_queued_history() {
    let empty = pb::ConversationHistory {
        messages: vec![pb::ConversationHistoryMessage::default()],
        ..Default::default()
    };
    check_replacement("next", "NEW_GOAL", true, Some((empty, "QUEUED_HISTORY"))).await;
}

#[tokio::test]
async fn populated_replacement_history_supersedes_the_queued_history() {
    let updated = tail("UPDATED_HISTORY");
    check_replacement("next", "NEW_GOAL", true, Some((updated, "UPDATED_HISTORY"))).await;
}

fn tail(text: &str) -> pb::ConversationHistory {
    use pb::{conversation_history_message::Message, conversation_history_user_content::Content};
    pb::ConversationHistory {
        messages: vec![pb::ConversationHistoryMessage {
            message: Some(Message::User(pb::ConversationHistoryUserMessage {
                content: vec![pb::ConversationHistoryUserContent {
                    content: Some(Content::Text(pb::ConversationHistoryTextContent {
                        text: text.into(),
                    })),
                }],
            })),
        }],
        ..Default::default()
    }
}

async fn check_replacement(
    id: &str,
    text: &str,
    prepend: bool,
    replacement: Option<(pb::ConversationHistory, &str)>,
) {
    let expected = replacement
        .as_ref()
        .map_or("QUEUED_HISTORY", |(_, tag)| *tag);
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("EARLIER_ANSWER", 100, 10));
    provider.push(text_response("RECENT_ANSWER", 100, 10));
    provider.push_pending();
    provider.push(text_response("FIRST_REPLY", 100, 10));
    provider.push(text_response("LAST_REPLY", 100, 10));
    let open = || {
        TransportRegistry::new(
            store.clone(),
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        )
    };
    let registry = open();
    // The new connection is one checkpoint behind the owner it replaces.
    let previous = run(
        &registry,
        "first",
        user_request(ID, "initial", "OLD_GOAL", MODEL, None),
    )
    .await
    .checkpoints
    .pop()
    .unwrap();
    let state = run(
        &registry,
        "recent",
        user_request(ID, "recent", "RECENT_GOAL", MODEL, Some(previous.clone())),
    )
    .await
    .checkpoints
    .pop()
    .unwrap();
    let handle = registry.get_or_create("previous").await.unwrap();
    let mut rx = handle.subscribe();
    let append = async |seqno, message| {
        handle
            .command(TransportCommand::Append {
                seqno,
                message: Box::new(message),
            })
            .await
            .unwrap();
    };
    append(0, summary_request(ID, MODEL, state.clone())).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while provider.requests().len() != 3 {
            tokio::task::yield_now().await;
        }
        let mut queued = follow_up();
        let Some(Client::ConversationAction(pb::ConversationAction {
            action: Some(Action::UserMessageAction(action)),
            ..
        })) = &mut queued.message
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: "prior-note".into(),
            text: "UNCONFIRMED_NOTE".into(),
            ..Default::default()
        });
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: "following-note".into(),
            text: "FOLLOWING_NOTE".into(),
            ..Default::default()
        });
        action.trailing_conversation_history = Some(tail("QUEUED_HISTORY"));
        append(1, queued).await;
        loop {
            let frame = rx.recv().await.unwrap();
            let (_, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if let Some(Server::InteractionUpdate(update)) =
                pb::AgentServerMessage::decode(payload).unwrap().message
            {
                if let Some(Update::ContextInjectionState(receipt)) = update.message {
                    assert!(matches!(
                        receipt.state.unwrap().state,
                        Some(State::Queued(_))
                    ));
                    break;
                }
            }
        }
    })
    .await
    .expect("summary received the live input");
    let mut next = user_request(ID, id, text, MODEL, Some(previous));
    if prepend {
        let Some(Client::RunRequest(run)) = &mut next.message else {
            unreachable!()
        };
        let Some(Action::UserMessageAction(action)) = &mut run.action.as_mut().unwrap().action
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(pb::UserMessage {
            text: "STALE_NOTE".into(),
            message_id: "recent".into(),
            ..Default::default()
        });
        if id == "next" {
            action.prepend_user_messages.push(pb::UserMessage {
                text: "EDITED_NOTE".into(),
                message_id: "prior-note".into(),
                ..Default::default()
            });
            action.trailing_conversation_history = replacement.map(|(history, _)| history);
        } else {
            action.prepend_user_messages.push(pb::UserMessage {
                text: "NEW_GOAL".into(),
                message_id: "next".into(),
                ..Default::default()
            });
        }
    }
    let other = usize::from(id != "next");
    let count = other + usize::from(text == "NEW_GOAL");
    let after = run(&registry, "replacement", next)
        .await
        .checkpoints
        .pop()
        .unwrap();
    let history = serde_json::to_string(&provider.requests()[3].history).unwrap();
    let edited = prepend && id == "next";
    let check_context = |history: &str| {
        assert!(!history.contains("STALE_NOTE"));
        assert_eq!(history.matches("FOLLOWING_NOTE").count(), 1);
        let first = if edited {
            "EDITED_NOTE"
        } else {
            "UNCONFIRMED_NOTE"
        };
        assert!(history.find(first).unwrap() < history.find("FOLLOWING_NOTE").unwrap());
        for tag in ["QUEUED_HISTORY", "UPDATED_HISTORY"] {
            assert_eq!(
                history.matches(tag).count(),
                usize::from(tag == expected),
                "{tag}"
            );
        }
        assert_eq!(
            history.matches("UNCONFIRMED_NOTE").count(),
            usize::from(!edited)
        );
        assert_eq!(history.matches("EDITED_NOTE").count(), usize::from(edited));
        assert_eq!(history.matches("RECENT_ANSWER").count(), 1);
        assert!(history.find("RECENT_ANSWER").unwrap() < history.find(expected).unwrap());
    };
    check_context(&history);
    assert_eq!(history.matches("NEW_GOAL").count(), count);
    assert!(history.contains(text));
    assert_eq!(after.turns.len(), 3 + other);
    // The transferred input must leave the queue once the replacement is committed.
    registry.shutdown().await;
    let registry = open();
    let last = run(
        &registry,
        "last",
        user_request(ID, "last", "FINAL_GOAL", MODEL, Some(after)),
    )
    .await;
    assert_eq!(last.checkpoints.last().unwrap().turns.len(), 4 + other);
    let history = serde_json::to_string(&provider.requests()[4].history).unwrap();
    check_context(&history);
    assert!(provider.requests()[4]
        .history
        .starts_with(&provider.requests()[3].history));
    assert_eq!(history.matches("NEW_GOAL").count(), count);
    assert!(history.contains("FIRST_REPLY"));
    registry.shutdown().await;
}
