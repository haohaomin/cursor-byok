//! A new action can arrive before the last receipt or while the transport is settling.
use super::*;

#[tokio::test]
async fn idless_child_redelivery_can_inherit_the_completed_turn_mode() {
    use pb::AgentMode::{Agent, Ask, Plan, Unspecified};
    let instruction = |id: &str, mode| {
        let mut input = action(id, "RETRY_MODE_504");
        let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut input.action
        else {
            unreachable!()
        };
        batch.user_message.as_mut().unwrap().mode = mode as i32;
        input
    };
    for (first, next, id, expected) in [
        (Agent, Unspecified, "", 1),
        (Ask, Unspecified, "", 1),
        (Plan, Unspecified, "", 1),
        (Unspecified, Agent, "", 2),
        (Agent, Ask, "", 2),
        (Ask, Agent, "", 2),
        (Plan, Unspecified, "another", 2),
    ] {
        let provider = fake_provider::FakeProvider::default();
        provider.push(response("first", None));
        provider.push(response("second", None));
        let (_dir, registry, mut client) = setup_run(
            &provider,
            instruction("", first),
            Some("generalPurpose".into()),
        )
        .await;
        client
            .replay_after_turn_end(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ConversationAction(
                    instruction(id, next),
                )),
            })
            .await;
        let requests = provider.requests();
        registry.shutdown().await;
        assert_eq!(requests.len(), expected, "{first:?} to {next:?}, id={id}");
        assert_eq!(client.checkpoint.unwrap().turns.len(), expected);
        assert!(requests
            .last()
            .unwrap()
            .history
            .starts_with(&requests[0].history));
    }
}

#[tokio::test]
async fn immediate_followup_after_resume_keeps_the_just_completed_turn() {
    after_resume(Next::User).await;
}

#[tokio::test]
async fn immediate_child_followup_after_resume_keeps_the_just_completed_turn() {
    after_resume(Next::Child).await;
}

#[tokio::test]
async fn immediate_explicit_request_after_resume_can_select_the_earlier_branch() {
    after_resume(Next::Branch).await;
}

#[tokio::test]
async fn followup_during_final_blob_delivery_keeps_the_committed_answer() {
    after_resume(Next::FinalBlob).await;
}

#[tokio::test]
async fn late_injection_cannot_block_followup_during_final_blob_delivery() {
    after_resume(Next::FinalBlobClaim).await;
}

#[tokio::test]
async fn followup_during_summary_delivery_preserves_the_new_archive() {
    after_resume(Next::Summary).await;
}

enum Next {
    User,
    Child,
    Branch,
    FinalBlob,
    FinalBlobClaim,
    Summary,
}

async fn after_resume(next: Next) {
    let provider = fake_provider::FakeProvider::default();
    let answer = "MIDDLE_ANSWER_504";
    let mut resumed = response("resumed", None);
    for event in &mut resumed {
        if let ModelEvent::TextDelta(text) = event {
            *text = answer.into();
        }
    }
    provider.push(response("initial", None));
    provider.push(resumed);
    provider.push(response("followup", None));
    let child = matches!(next, Next::Child);
    let role = child.then(|| "generalPurpose".to_owned());
    let (_directory, registry, mut first) =
        setup_run(&provider, action("initial", "INITIAL_504"), role.clone()).await;
    first.finish().await;
    let original = first.checkpoint.unwrap();
    let mut client = Client::open(&registry, "resume-504").await;
    let summary = matches!(next, Next::Summary);
    let resumed = if summary {
        pb::ConversationAction {
            action: Some(pb::conversation_action::Action::SummarizeAction(
                Default::default(),
            )),
            ..Default::default()
        }
    } else {
        action(if child { "" } else { "second" }, "RESUMED_504")
    };
    client
        .send(run_request(
            "resume-504",
            resumed,
            Some(original.clone()),
            role,
            vec![],
        ))
        .await;
    let branch = matches!(next, Next::Branch);
    let followup = match next {
        Next::Branch => run_request(
            "resume-504",
            action("third", "NEXT_504"),
            Some(original),
            None,
            vec![],
        ),
        Next::User | Next::FinalBlob | Next::FinalBlobClaim | Next::Summary => {
            runtime_user("third", "NEXT_504")
        }
        Next::Child => runtime_user("", "NEXT_504"),
    };
    if matches!(next, Next::FinalBlob | Next::FinalBlobClaim | Next::Summary) {
        follow_up_before_receipt(
            &mut client,
            followup,
            answer,
            matches!(next, Next::FinalBlobClaim),
        )
        .await;
    } else {
        client.replay_after_turn_end(followup).await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let final_state = client.checkpoint.unwrap();
    assert_eq!(
        final_state.turns.len(),
        if branch || summary { 2 } else { 3 }
    );
    let history = serde_json::to_string(&requests[2].history).unwrap();
    assert_eq!(history.matches(answer).count(), usize::from(!branch));
    assert_eq!(history.matches("NEXT_504").count(), 1);
    if summary {
        assert_eq!(final_state.summary_archives.len(), 1);
        assert!(!history.contains("INITIAL_504"));
    } else {
        assert!(requests[1].history.starts_with(&requests[0].history));
        let base = if branch { &requests[0] } else { &requests[1] };
        assert!(requests[2].history.starts_with(&base.history));
        assert_eq!(base.prompt.instructions, requests[2].prompt.instructions);
        assert_eq!(history.matches("INITIAL_504").count(), 1);
        assert_eq!(history.matches("RESUMED_504").count(), usize::from(!branch));
    }
    registry.shutdown().await;
}

// Withhold exactly the first Blob carrying the answer. The next Run must
// complete the interrupted transfer before it can publish the new turn.
async fn follow_up_before_receipt(
    client: &mut Client,
    followup: pb::AgentClientMessage,
    answer: &str,
    claim: bool,
) {
    let mut followup = Some(followup);
    let mut held = None;
    let mut resent = 0;
    while !client.ended {
        let Some(message) = client.receive(Duration::from_secs(5)).await else {
            assert!(client.ended, "stalled waiting for an abandoned receipt");
            break;
        };
        if let pb::agent_server_message::Message::KvServerMessage(kv) = message {
            let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = kv.message else {
                panic!("unexpected request for stored data");
            };
            if String::from_utf8_lossy(&set.blob_data).contains(answer) {
                if let Some(action) = followup.take() {
                    held = Some(set.blob_id);
                    if claim {
                        client.send(claim_user("second", "RESUMED_504")).await;
                    }
                    client.send(action).await;
                    continue;
                }
            }
            if held.as_ref() == Some(&set.blob_id) {
                resent += 1;
            }
            client.acknowledge(kv.id).await;
        }
    }
    assert_eq!(resent, 1, "the unacknowledged Blob must be sent again");
}
