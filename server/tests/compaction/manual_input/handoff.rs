//! A fresh transport can contain the very input that it inherits from the old one.
use super::*;

#[tokio::test]
async fn replacement_repeats_the_queued_user_as_its_own_input() {
    check_replacement("next", "NEW_GOAL", false).await;
}

#[tokio::test]
async fn replacement_prepends_the_queued_user_to_a_new_question() {
    check_replacement("other", "SECOND_GOAL", true).await;
}

#[tokio::test]
async fn replacement_keeps_equal_text_with_a_different_id() {
    check_replacement("other", "NEW_GOAL", false).await;
}

#[tokio::test]
async fn edited_replacement_uses_the_new_text_for_the_same_id() {
    check_replacement("next", "EDITED_GOAL", false).await;
}

async fn check_replacement(id: &str, text: &str, prepend: bool) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("EARLIER_ANSWER", 100, 10));
    provider.push(text_response("RECENT_ANSWER", 100, 10));
    provider.push_pending();
    provider.push(text_response("FIRST_REPLY", 100, 10));
    provider.push(text_response("LAST_REPLY", 100, 10));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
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
        append(1, follow_up()).await;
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
            text: "NEW_GOAL".into(),
            message_id: "next".into(),
            ..Default::default()
        });
    }
    let other = usize::from(id != "next");
    let count = other + usize::from(text == "NEW_GOAL");
    let after = run(&registry, "replacement", next)
        .await
        .checkpoints
        .pop()
        .unwrap();
    let history = serde_json::to_string(&provider.requests()[3].history).unwrap();
    assert_eq!(history.matches("RECENT_ANSWER").count(), 1);
    assert_eq!(history.matches("NEW_GOAL").count(), count);
    assert!(history.contains(text));
    assert_eq!(after.turns.len(), 3 + other);
    // The transferred input must leave the queue once the replacement is committed.
    let last = run(
        &registry,
        "last",
        user_request(ID, "last", "FINAL_GOAL", MODEL, Some(after)),
    )
    .await;
    assert_eq!(last.checkpoints.last().unwrap().turns.len(), 4 + other);
    let history = serde_json::to_string(&provider.requests()[4].history).unwrap();
    assert_eq!(history.matches("RECENT_ANSWER").count(), 1);
    assert_eq!(history.matches("NEW_GOAL").count(), count);
    assert!(history.contains("FIRST_REPLY"));
}
