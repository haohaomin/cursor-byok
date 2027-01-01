//! Separates Issue #504 input redelivery, checkpoint history, and Write arguments.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use std::{sync::Arc, time::Duration};

use bytes::Bytes;
use cursor_server::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportHandle, TransportRegistry,
    },
    model::ProjectedContent,
    provider::{FinishReason, ModelEvent},
};
use prost::Message;
use tokio::sync::mpsc::UnboundedReceiver;

struct Client {
    handle: TransportHandle,
    output: UnboundedReceiver<Bytes>,
    seq: i64,
    ended: bool,
    checkpoint: Option<pb::ConversationStateStructure>,
}

impl Client {
    async fn open(registry: &TransportRegistry, id: &str) -> Self {
        let handle = registry.get_or_create(id).await.unwrap();
        Self {
            output: handle.subscribe(),
            handle,
            seq: 0,
            ended: false,
            checkpoint: None,
        }
    }

    async fn send(&mut self, message: pb::AgentClientMessage) {
        self.handle
            .command(TransportCommand::Append {
                seqno: self.seq,
                message: Box::new(message),
            })
            .await
            .unwrap();
        self.seq += 1;
    }

    async fn receive(&mut self, timeout: Duration) -> Option<pb::agent_server_message::Message> {
        let frame = tokio::time::timeout(timeout, self.output.recv())
            .await
            .ok()?
            .expect("transport closed without EndStream");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(
                payload.as_ref(),
                b"{}",
                "{}",
                String::from_utf8_lossy(&payload)
            );
            self.ended = true;
            return None;
        }
        let message = pb::AgentServerMessage::decode(payload).unwrap().message;
        if let Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) =
            &message
        {
            self.checkpoint = Some(state.clone());
        }
        message
    }

    async fn acknowledge(&mut self, id: u32) {
        self.send(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::KvClientMessage(
                pb::KvClientMessage {
                    id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult::default(),
                    )),
                },
            )),
        })
        .await;
    }

    async fn next(&mut self, timeout: Duration) -> Option<pb::agent_server_message::Message> {
        let message = self.receive(timeout).await?;
        if let pb::agent_server_message::Message::KvServerMessage(kv) = &message {
            self.acknowledge(kv.id).await;
        }
        Some(message)
    }

    async fn wait_for_call(&mut self, provider: &fake_provider::FakeProvider) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while provider.requests().is_empty() {
            assert!(!self.ended && tokio::time::Instant::now() < deadline);
            self.next(Duration::from_millis(20)).await;
        }
    }

    async fn wait_for_exec(&mut self) -> pb::ExecServerMessage {
        loop {
            if let pb::agent_server_message::Message::ExecServerMessage(exec) = self
                .next(Duration::from_secs(5))
                .await
                .expect("expected Exec")
            {
                return exec;
            }
        }
    }

    async fn wait_for_read(&mut self) -> u32 {
        let exec = self.wait_for_exec().await;
        assert!(matches!(
            exec.message,
            Some(pb::exec_server_message::Message::ReadArgs(_))
        ));
        exec.id
    }

    async fn replay_after_turn_end(&mut self, replay: pb::AgentClientMessage) {
        loop {
            let message = self
                .next(Duration::from_secs(5))
                .await
                .expect("child ended before the retransmission");
            if let pb::agent_server_message::Message::InteractionUpdate(update) = message {
                if matches!(
                    update.message,
                    Some(pb::interaction_update::Message::TurnEnded(_))
                ) {
                    self.send(replay).await;
                    self.finish().await;
                    return;
                }
            }
        }
    }

    async fn finish(&mut self) {
        while !self.ended {
            let message = self.next(Duration::from_secs(5)).await;
            assert!(self.ended || message.is_some(), "run stalled");
            assert!(
                !matches!(
                    message,
                    Some(pb::agent_server_message::Message::ExecServerMessage(_))
                ),
                "unexpected tool rerun"
            );
        }
    }
}

fn action(id: &str, text: &str) -> pb::ConversationAction {
    pb::ConversationAction {
        action: Some(pb::conversation_action::Action::UserMessageAction(
            pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    message_id: id.into(),
                    text: text.into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
        ..Default::default()
    }
}

fn runtime_user(id: &str, text: &str) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(
            action(id, text),
        )),
    }
}

fn response(model_id: &str, tool: Option<(&str, &str)>) -> Vec<ModelEvent> {
    let mut events = vec![ModelEvent::Start {
        model_call_id: model_id.into(),
    }];
    if let Some((name, args)) = tool {
        events.extend([
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "read-once".into(),
                name: name.into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: args.into(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
    } else {
        events.extend([
            ModelEvent::TextStart,
            ModelEvent::TextDelta("DONE".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
    }
    events
}

async fn setup(
    provider: &fake_provider::FakeProvider,
) -> (tempfile::TempDir, TransportRegistry, Client) {
    setup_run(provider, action("initial", "INITIAL_504"), None).await
}

async fn setup_run(
    provider: &fake_provider::FakeProvider,
    initial: pb::ConversationAction,
    subagent_type_name: Option<String>,
) -> (tempfile::TempDir, TransportRegistry, Client) {
    setup_input(provider, initial, subagent_type_name, vec![]).await
}

async fn setup_input(
    provider: &fake_provider::FakeProvider,
    initial: pb::ConversationAction,
    subagent_type_name: Option<String>,
    pre_fetched_blobs: Vec<pb::PreFetchedBlob>,
) -> (tempfile::TempDir, TransportRegistry, Client) {
    let (directory, store) = fixtures::temp_store().await;
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let mut client = Client::open(&registry, "delivery-504").await;
    client
        .send(run_request(
            "delivery-504",
            initial,
            None,
            subagent_type_name,
            pre_fetched_blobs,
        ))
        .await;
    (directory, registry, client)
}

fn run_request(
    id: &str,
    initial: pb::ConversationAction,
    conversation_state: Option<pb::ConversationStateStructure>,
    subagent_type_name: Option<String>,
    pre_fetched_blobs: Vec<pb::PreFetchedBlob>,
) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                action: Some(initial),
                conversation_state,
                subagent_type_name,
                pre_fetched_blobs,
                conversation_id: Some("conversation-504".into()),
                run_id: Some(id.into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "test-model".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    }
}

fn read_success(id: u32) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(
            pb::ExecClientMessage {
                id,
                message: Some(pb::exec_client_message::Message::ReadResult(
                    pb::ReadResult {
                        result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                            path: "/synthetic/once.txt".into(),
                            output: Some(pb::read_success::Output::Content("RESULT_504".into())),
                            ..Default::default()
                        })),
                    },
                )),
                ..Default::default()
            },
        )),
    }
}

#[tokio::test]
async fn duplicate_runtime_user_message_does_not_abort_the_active_tool() {
    duplicate_input(Replay::FollowUp).await;
}

#[tokio::test]
async fn redelivery_of_the_initial_user_message_does_not_abort_the_active_tool() {
    duplicate_input(Replay::Initial).await;
}

#[tokio::test]
async fn windows_attachment_replay_during_read_preserves_the_tool_result() {
    duplicate_input(Replay::WindowsSelection).await;
}

#[tokio::test]
async fn idless_child_kickoff_replayed_as_live_input_keeps_the_active_read() {
    duplicate_input(Replay::IdlessChild).await;
}

#[tokio::test]
async fn idless_child_kickoff_replayed_as_injection_confirms_without_aborting_read() {
    duplicate_input(Replay::IdlessChildClaim).await;
}

#[tokio::test]
async fn child_after_turn_end_ignores_replayed_kickoff() {
    child_after_end(None, "").await;
}

#[tokio::test]
async fn child_after_turn_end_ignores_replayed_steer() {
    child_after_end(Some(runtime_user("", "STEER_504")), "").await;
}

#[tokio::test]
async fn child_after_turn_end_counts_only_notes_that_reached_the_model() {
    for (hook, turns) in [(" \u{feff}\n", 1), ("NEW_HOOK_504", 2)] {
        let provider = fake_provider::FakeProvider::default();
        provider.push(response("done", None));
        provider.push(response("next", None));
        let initial = action("", "RETRY_504");
        let mut replay = initial.clone();
        let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut replay.action
        else {
            unreachable!()
        };
        batch.prepend_user_messages.push(pb::UserMessage {
            message_id: "extra".into(),
            text: " \n".into(),
            hook_additional_contexts: vec![pb::HookAdditionalContext {
                content: hook.into(),
                ..Default::default()
            }],
            ..Default::default()
        });
        let (_dir, registry, mut client) =
            setup_run(&provider, initial, Some("generalPurpose".into())).await;
        client
            .replay_after_turn_end(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ConversationAction(
                    replay,
                )),
            })
            .await;
        let requests = provider.requests();
        let history = &requests.last().unwrap().history;
        assert!(history.starts_with(&requests[0].history));
        assert_eq!(requests.len(), turns, "hook={hook:?}");
        assert_eq!(client.checkpoint.unwrap().turns.len(), turns);
        let text = serde_json::to_string(history).unwrap();
        assert_eq!(text.matches("NEW_HOOK_504").count(), turns - 1);
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn child_after_turn_end_uses_the_same_thread_fork_and_history_as_startup() {
    for (thread, fork, turns) in [
        (" thread ", "", 1),
        ("other", "", 2),
        ("thread", "new branch", 2),
    ] {
        let provider = fake_provider::FakeProvider::default();
        provider.push(response("done", None));
        provider.push(response("next", None));
        let prompt = |thread: &str, fork: Option<&str>| {
            let mut prompt = action("", "RETRY_504");
            let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) =
                prompt.action
            else {
                unreachable!()
            };
            let user = batch.user_message.as_mut().unwrap();
            user.thread_id = Some(thread.into());
            user.forked_context = fork.map(str::to_owned);
            batch.trailing_conversation_history = fork.map(|_| pb::ConversationHistory {
                messages: vec![pb::ConversationHistoryMessage::default()],
                ..Default::default()
            });
            prompt
        };
        let (_dir, registry, mut client) = setup_run(
            &provider,
            prompt("thread", None),
            Some("generalPurpose".into()),
        )
        .await;
        client
            .replay_after_turn_end(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ConversationAction(
                    prompt(thread, Some(fork)),
                )),
            })
            .await;
        let requests = provider.requests();
        assert_eq!(requests.len(), turns, "thread={thread:?} fork={fork:?}");
        assert_eq!(client.checkpoint.unwrap().turns.len(), turns);
        assert!(requests
            .last()
            .unwrap()
            .history
            .starts_with(&requests[0].history));
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn child_replay_can_omit_a_blank_note_first_resolved_while_running() {
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let (_dir, registry, mut client) = setup_run(
        &provider,
        action("kickoff", "KICKOFF_504"),
        Some("generalPurpose".into()),
    )
    .await;
    client.wait_for_call(&provider).await;
    let id = registry.store().put_blob(b" \n", &[]).await.unwrap();
    let mut follow = runtime_user("", "STEER_504");
    let Some(pb::agent_client_message::Message::ConversationAction(prompt)) = &mut follow.message
    else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut prompt.action else {
        unreachable!()
    };
    batch.prepend_user_messages.push(pb::UserMessage {
        message_id: "note".into(),
        text_blob_id: Some(id.as_bytes().to_vec()),
        ..Default::default()
    });
    client.send(follow).await;
    client
        .replay_after_turn_end(runtime_user("", "STEER_504"))
        .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    assert_eq!(client.checkpoint.unwrap().turns.len(), 2);
    registry.shutdown().await;
}

#[tokio::test]
async fn child_after_turn_end_matches_text_first_decoded_during_a_live_followup() {
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let (_directory, registry, mut client) = setup_run(
        &provider,
        action("kickoff", "KICKOFF_504"),
        Some("generalPurpose".into()),
    )
    .await;
    client.wait_for_call(&provider).await;
    // These blobs were not part of the kickoff or a prefetch. Their BOMs
    // become known only when the follow-up is resolved.
    let mut follow = action("", "");
    let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) = follow.action
    else {
        unreachable!()
    };
    batch.prepend_user_messages.push(pb::UserMessage {
        message_id: "note".into(),
        ..Default::default()
    });
    // The retry still contains a note filtered from the live request.
    batch.prepend_user_messages.push(pb::UserMessage {
        message_id: "kickoff".into(),
        text: "STALE_504".into(),
        ..Default::default()
    });
    for (message, body) in [
        (batch.user_message.as_mut().unwrap(), "STEER_504"),
        (&mut batch.prepend_user_messages[0], "NOTE_504"),
    ] {
        let id = registry
            .store()
            .put_blob(format!("\u{feff}{body}").as_bytes(), &[])
            .await
            .unwrap();
        message.text_blob_id = Some(id.as_bytes().to_vec());
    }
    let replay = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(
            follow,
        )),
    };
    client.send(replay.clone()).await;
    client.replay_after_turn_end(replay).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    let history = serde_json::to_string(&requests[1].history).unwrap();
    assert_eq!(history.matches("STEER_504").count(), 1);
    assert_eq!(history.matches("NOTE_504").count(), 1);
    assert!(!history.contains("STALE_504"));
    assert_eq!(client.checkpoint.unwrap().turns.len(), 2);
    registry.shutdown().await;
}

#[tokio::test]
async fn replay_after_turn_end_can_omit_an_old_note_filtered_on_reconnect() {
    let provider = fake_provider::FakeProvider::default();
    for id in ["first", "next", "duplicate"] {
        provider.push(response(id, None));
    }
    let task = |text: &str, note_ids: &[&str]| {
        let mut request = action("", text);
        let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut request.action
        else {
            unreachable!()
        };
        for id in note_ids {
            batch.prepend_user_messages.push(pb::UserMessage {
                message_id: (*id).into(),
                text: format!("NOTE_{id}"),
                ..Default::default()
            });
        }
        request
    };
    let role = Some("generalPurpose".into());
    let (_dir, registry, mut first) =
        setup_run(&provider, task("SEED_504", &["old"]), role.clone()).await;
    first.finish().await;
    let mut child = Client::open(&registry, "another-task").await;
    child
        .send(run_request(
            "another-task",
            task("FOLLOW_504", &["a", "old", "b"]),
            None,
            role,
            vec![],
        ))
        .await;
    child
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(task(
                "FOLLOW_504",
                &["a", "b"],
            ))),
        })
        .await;
    registry.shutdown().await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2, "child started a duplicate turn");
    assert_eq!(child.checkpoint.unwrap().turns.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let history = serde_json::to_string(&requests[1].history).unwrap();
    for marker in ["SEED_504", "FOLLOW_504", "NOTE_old", "NOTE_a", "NOTE_b"] {
        assert_eq!(history.matches(marker).count(), 1);
    }
}

#[tokio::test]
async fn child_after_turn_end_ignores_changes_to_older_acknowledged_bubbles() {
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let note = |id: &str, text: &str| pb::UserMessage {
        message_id: id.into(),
        text: text.into(),
        ..Default::default()
    };
    let mut start = action("first", "INITIAL_504");
    let Some(pb::conversation_action::Action::UserMessageAction(ref mut kickoff)) = start.action
    else {
        unreachable!()
    };
    kickoff.prepend_user_messages.push(note("old", "OLD_NOTE"));
    let (_directory, registry, mut client) =
        setup_run(&provider, start, Some("generalPurpose".into())).await;
    client.wait_for_call(&provider).await;
    let follow = |stale| {
        let mut follow = action("", "STEER_504");
        let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) = follow.action
        else {
            unreachable!()
        };
        batch.prepend_user_messages = vec![note("a", "NOTE_A"), stale, note("b", "NOTE_B")];
        pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(
                follow,
            )),
        }
    };
    client.send(follow(note("first", "STALE_FIRST"))).await;
    client
        .replay_after_turn_end(follow(note("old", "STALE_NOTE")))
        .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    let history = serde_json::to_string(&requests[1].history).unwrap();
    for marker in ["INITIAL_504", "OLD_NOTE", "NOTE_A", "NOTE_B", "STEER_504"] {
        assert_eq!(history.matches(marker).count(), 1);
    }
    assert!(!history.contains("STALE_"));
    assert_eq!(client.checkpoint.unwrap().turns.len(), 2);
    registry.shutdown().await;
}

fn folder_snapshot() -> pb::SelectedFolder {
    pb::SelectedFolder {
        path: r"C:\项目".into(),
        directory_tree: Some(pb::LsDirectoryTreeNode {
            full_subtree_extension_counts: (1..=16).map(|n| (format!("ext{n}"), n)).collect(),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[tokio::test]
async fn child_folder_replay_after_turn_end_is_independent_of_extension_count_order() {
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let mut initial = action("", "FOLDER_504");
    let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) = initial.action
    else {
        unreachable!()
    };
    batch.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
        folders: vec![folder_snapshot()],
        ..Default::default()
    });
    // Decode the same wire input again, just as a new Append frame would.
    let retry = pb::ConversationAction::decode(initial.encode_to_vec().as_slice()).unwrap();
    assert_eq!(initial, retry);
    let (_dir, registry, mut client) =
        setup_run(&provider, initial, Some("generalPurpose".into())).await;
    client
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(retry)),
        })
        .await;
    assert_eq!(provider.requests().len(), 1);
    assert_eq!(client.checkpoint.unwrap().turns.len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn child_review_replay_compares_the_referenced_review_not_its_preview() {
    use cursor_server::store::BlobId;
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let pr = pb::SelectedPullRequest {
        number: 34,
        folder_path: r"C:\项目".into(),
        title: Some("REVIEW_504".into()),
        ..Default::default()
    };
    let diff = pb::SelectedGitPrDiffSelection {
        file_path: r"C:\项目\a.rs".into(),
        start_line: 4,
        end_line: 6,
        diff_content: Some("+CHANGE_504".into()),
        ..Default::default()
    };
    let blob = |value: Vec<u8>| pb::PreFetchedBlob {
        id: BlobId::digest(&value).as_bytes().to_vec(),
        value,
    };
    let review = blob(pr.encode_to_vec());
    let change = blob(diff.encode_to_vec());
    let kickoff = |pr, diff| {
        let mut input = action("", "REVIEW_INPUT");
        let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) = input.action
        else {
            unreachable!()
        };
        batch.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
            selected_pull_requests: vec![pr],
            git_pr_diff_selections: vec![diff],
            ..Default::default()
        });
        input
    };
    let initial = kickoff(
        pr,
        pb::SelectedGitPrDiffSelection {
            blob_id: Some(change.id.clone()),
            diff_content: Some("STALE".into()),
            ..Default::default()
        },
    );
    let retry = kickoff(
        pb::SelectedPullRequest {
            blob_id: Some(review.id.clone()),
            title: Some("STALE".into()),
            ..Default::default()
        },
        pb::SelectedGitPrDiffSelection {
            file_path: "c:/项目/a.rs".into(),
            ..diff
        },
    );
    let (_dir, registry, mut client) = setup_input(
        &provider,
        initial,
        Some("generalPurpose".into()),
        vec![review, change],
    )
    .await;
    client
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(retry)),
        })
        .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(client.checkpoint.unwrap().turns.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert!(history.contains("REVIEW_504") && history.contains("+CHANGE_504"));
    assert!(history.contains(r"C:\\项目\\a.rs") && !history.contains("STALE"));
    registry.shutdown().await;
}

#[tokio::test]
async fn windows_attachment_replay_after_turn_end_does_not_start_another_child_run() {
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let kickoff = |path: &str| {
        let mut input = action("", "INITIAL_504");
        let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) = input.action
        else {
            unreachable!()
        };
        batch.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
            selected_videos: vec![pb::SelectedVideo {
                path: path.into(),
                ..Default::default()
            }],
            ..Default::default()
        });
        input
    };
    let (_directory, registry, mut client) = setup_run(
        &provider,
        kickoff(r"C:\图\clip.mp4"),
        Some("generalPurpose".into()),
    )
    .await;
    client
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(
                kickoff("c:/图/clip.mp4"),
            )),
        })
        .await;
    assert_eq!(provider.requests().len(), 1);
    assert_eq!(client.checkpoint.unwrap().turns.len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn child_after_turn_end_matches_decoded_text_and_selected_notes() {
    use cursor_server::store::BlobId;
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("done", None));
    provider.push(response("duplicate", None));
    let mut blobs = vec![];
    let mut reference = |text: &str| {
        let value = format!("\u{feff}{text}").into_bytes();
        let id = BlobId::digest(&value).as_bytes().to_vec();
        blobs.push(pb::PreFetchedBlob {
            id: id.clone(),
            value,
        });
        id
    };
    let mut initial = action("", "");
    let Some(pb::conversation_action::Action::UserMessageAction(ref mut start)) = initial.action
    else {
        unreachable!()
    };
    let user = start.user_message.as_mut().unwrap();
    user.text_blob_id = Some(reference("KICKOFF_504"));
    user.selected_context = Some(pb::SelectedContext {
        extra_context_entries: vec![pb::ExtraContextEntry {
            data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(reference(
                "NOTE_504",
            ))),
        }],
        ..Default::default()
    });
    let (_directory, registry, mut client) =
        setup_input(&provider, initial, Some("generalPurpose".into()), blobs).await;
    let mut replay = action("", "KICKOFF_504");
    let Some(pb::conversation_action::Action::UserMessageAction(ref mut again)) = replay.action
    else {
        unreachable!()
    };
    again.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
        extra_context: vec!["NOTE_504".into()],
        ..Default::default()
    });
    client
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(
                replay,
            )),
        })
        .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert_eq!(history.matches("KICKOFF_504").count(), 1);
    assert_eq!(history.matches("NOTE_504").count(), 1);
    assert_eq!(client.checkpoint.unwrap().turns.len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn child_after_turn_end_ignores_replayed_idless_injection() {
    child_after_end(Some(claim_user("", "STEER_504")), "").await;
}

#[tokio::test]
async fn child_after_turn_end_accepts_same_text_with_a_new_id() {
    child_after_end(None, "fresh").await;
}

async fn child_after_end(followup: Option<pb::AgentClientMessage>, new_id: &str) {
    let provider = fake_provider::FakeProvider::default();
    let steer = followup.is_some();
    if steer {
        provider.push_pending();
    }
    provider.push(response("done", None));
    provider.push(response("followup", None));
    let (_directory, registry, mut client) = setup_run(
        &provider,
        action("", "KICKOFF_504"),
        Some("generalPurpose".into()),
    )
    .await;
    let text = if let Some(followup) = followup {
        client.wait_for_call(&provider).await;
        client.send(followup.clone()).await;
        client.send(followup).await;
        "STEER_504"
    } else {
        "KICKOFF_504"
    };
    let mut ends = 0;
    while !client.ended {
        let frame = client.next(Duration::from_secs(5)).await;
        assert!(frame.is_some() || client.ended);
        if let Some(pb::agent_server_message::Message::InteractionUpdate(update)) = frame {
            if matches!(
                update.message,
                Some(pb::interaction_update::Message::TurnEnded(_))
            ) {
                ends += 1;
                if ends == 1 {
                    client.send(runtime_user(new_id, text)).await;
                }
            }
        }
    }
    let turns = 1 + usize::from(!new_id.is_empty());
    let requests = provider.requests();
    assert_eq!(
        requests.len(),
        turns + usize::from(steer),
        "model restarted after TurnEnded"
    );
    assert_eq!(ends, turns);
    let history = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    assert_eq!(history.matches(text).count(), turns);
    assert_eq!(
        client.checkpoint.unwrap().recent_user_message_ids.len(),
        turns + usize::from(steer)
    );
    registry.shutdown().await;
}

#[tokio::test]
async fn injection_claiming_the_initial_user_message_does_not_abort_the_active_tool() {
    duplicate_input(Replay::InitialClaim).await;
}

#[tokio::test]
async fn identical_text_with_a_new_message_id_is_a_new_instruction() {
    let provider = fake_provider::FakeProvider::default();
    provider.push_pending();
    provider.push(response(
        "tool",
        Some(("Read", r#"{"path":"/synthetic/once.txt"}"#)),
    ));
    provider.push(response("final", None));
    let (_directory, registry, mut client) = setup(&provider).await;
    client.wait_for_call(&provider).await;
    client.send(runtime_user("first", "REPEAT_504")).await;
    let exec_id = client.wait_for_read().await;
    client.send(runtime_user("second", "REPEAT_504")).await;
    let mut aborted = false;
    while !client.ended {
        let message = client.next(Duration::from_secs(5)).await;
        assert!(
            client.ended || message.is_some(),
            "new input was not handled"
        );
        if let Some(pb::agent_server_message::Message::ExecServerControlMessage(control)) = message
        {
            aborted |= matches!(
                control.message,
                Some(pb::exec_server_control_message::Message::Abort(abort)) if abort.id == exec_id
            );
        }
    }
    assert!(
        aborted,
        "a new user instruction must interrupt the active Read"
    );
    assert_eq!(
        client.checkpoint.as_ref().unwrap().recent_user_message_ids,
        ["initial", "first", "second"]
    );
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let final_history = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    assert_eq!(final_history.matches("REPEAT_504").count(), 2);
    for pair in requests.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
    registry.shutdown().await;
}

fn claim_user(id: &str, text: &str) -> pb::AgentClientMessage {
    let mut retry = action(id, text);
    let Some(pb::conversation_action::Action::UserMessageAction(user)) = retry.action else {
        unreachable!()
    };
    retry.action = Some(pb::conversation_action::Action::InjectContextAction(
        pb::InjectContextAction {
            injection_id: "initial-claim".into(),
            expected_run_id: "delivery-504".into(),
            payload: Some(pb::inject_context_action::Payload::UserContext(
                pb::UserContextInjection {
                    user_message: user.user_message,
                    request_context: None,
                },
            )),
        },
    ));
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(retry)),
    }
}

#[tokio::test]
async fn initial_claim_during_preparation_waits_for_the_first_commit() {
    claim_during_preparation("initial", None).await;
}

#[tokio::test]
async fn idless_child_claim_during_preparation_waits_for_the_first_commit() {
    claim_during_preparation("", Some("generalPurpose".into())).await;
}

async fn claim_during_preparation(id: &str, role: Option<String>) {
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("first", None));
    let (_directory, registry, mut client) =
        setup_run(&provider, action(id, "INITIAL_504"), role).await;
    // Queue both claims on the same executor turn as the Run, before preparation.
    client.send(claim_user(id, "INITIAL_504")).await;
    client.send(claim_user(id, "INITIAL_504")).await;
    let mut delivered = 0;
    while !client.ended {
        let frame = client.next(Duration::from_secs(5)).await;
        assert!(frame.is_some() || client.ended);
        if let Some(pb::agent_server_message::Message::InteractionUpdate(update)) = frame {
            if let Some(pb::interaction_update::Message::ContextInjectionState(update)) =
                update.message
            {
                assert_eq!(update.injection_id, "initial-claim");
                assert!(matches!(
                    update.state.and_then(|s| s.state),
                    Some(pb::context_injection_state::State::Delivered(_))
                ));
                let history = registry
                    .store()
                    .load_current_messages(&cursor_server::model::ConversationId::new(
                        "conversation-504",
                    ))
                    .await
                    .unwrap();
                assert_eq!(
                    serde_json::to_string(&history)
                        .unwrap()
                        .matches("INITIAL_504")
                        .count(),
                    1
                );
                delivered += 1;
            }
        }
    }
    assert_eq!(delivered, 1);
    assert_eq!(provider.requests().len(), 1);
    let ids = client.checkpoint.unwrap().recent_user_message_ids;
    assert_eq!(ids.len(), 1);
    if id.is_empty() {
        assert!(ids[0].starts_with("subagent-input:"));
    } else {
        assert_eq!(ids, [id]);
    }
    registry.shutdown().await;
}

enum Replay {
    WindowsSelection,
    Initial,
    IdlessChild,
    IdlessChildClaim,
    InitialClaim,
    FollowUp,
}

async fn duplicate_input(replay: Replay) {
    let initial = !matches!(replay, Replay::FollowUp);
    let child = matches!(
        replay,
        Replay::IdlessChild | Replay::IdlessChildClaim | Replay::WindowsSelection
    );
    let claim = matches!(replay, Replay::InitialClaim | Replay::IdlessChildClaim);
    let provider = fake_provider::FakeProvider::default();
    if !initial {
        provider.push_pending();
    }
    provider.push(response(
        "tool",
        Some(("Read", r#"{"path":"/synthetic/once.txt"}"#)),
    ));
    provider.push(response("final", None));
    let child_action = |path: &str| {
        let mut start = action("", "INITIAL_504");
        if matches!(replay, Replay::WindowsSelection) {
            let Some(pb::conversation_action::Action::UserMessageAction(ref mut batch)) =
                start.action
            else {
                unreachable!()
            };
            batch.prepend_user_messages.push(pb::UserMessage {
                message_id: "before-read".into(),
                selected_context: Some(pb::SelectedContext {
                    folders: vec![folder_snapshot()],
                    code_selections: vec![pb::SelectedCodeSelection {
                        path: path.into(),
                        content: "USE_THIS_ONCE".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            });
        }
        start
    };
    let (_directory, registry, mut client) = if child {
        setup_run(
            &provider,
            child_action(r"C:\前端\main.rs"),
            Some("generalPurpose".into()),
        )
        .await
    } else {
        setup(&provider).await
    };
    let (id, text) = if initial {
        (if child { "" } else { "initial" }, "INITIAL_504")
    } else {
        client.wait_for_call(&provider).await;
        client
            .send(runtime_user("follow-up", "FOLLOW_UP_504"))
            .await;
        ("follow-up", "FOLLOW_UP_504")
    };
    let exec_id = client.wait_for_read().await;
    if claim {
        let message = claim_user(id, text);
        client.send(message.clone()).await;
        client.send(message).await;
    } else if child {
        client
            .send(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ConversationAction(
                    child_action("c:/前端/main.rs"),
                )),
            })
            .await;
    } else {
        client.send(runtime_user(id, text)).await;
    }
    // Leave the original tool pending while the redelivery is handled. It must
    // neither be aborted nor re-queued as another user instruction.
    let deadline = tokio::time::Instant::now() + Duration::from_millis(200);
    let mut queued_again = false;
    let mut receipts = Vec::new();
    let mut appended = Vec::new();
    while let Some(remaining) = deadline.checked_duration_since(tokio::time::Instant::now()) {
        let Some(message) = client.next(remaining).await else {
            break;
        };
        if let pb::agent_server_message::Message::ExecServerControlMessage(control) = &message {
            assert!(
                !matches!(&control.message, Some(pb::exec_server_control_message::Message::Abort(abort)) if abort.id == exec_id),
                "duplicate user input aborted the already-running Read (exec {exec_id})"
            );
        }
        if let pb::agent_server_message::Message::InteractionUpdate(update) = message {
            if let Some(pb::interaction_update::Message::UserMessageAppended(event)) =
                &update.message
            {
                appended.push(event.user_message.as_ref().unwrap().message_id.clone());
            }
            if let Some(pb::interaction_update::Message::ContextInjectionState(update)) =
                update.message
            {
                match update.state.and_then(|state| state.state) {
                    Some(pb::context_injection_state::State::Queued(_)) => queued_again = true,
                    Some(pb::context_injection_state::State::Delivered(_)) => {
                        receipts.push(update.injection_id);
                    }
                    _ => {}
                }
            }
        }
    }
    assert!(!queued_again, "duplicate user input was queued again");
    if claim {
        assert_eq!(receipts, ["initial-claim"]);
    }
    if !claim && !child {
        // Cursor registers a resubmitted ordinary input as unprocessed again.
        // The first delivery's receipt predates that new registration.
        assert_eq!(appended, [id]);
    }
    client.send(read_success(exec_id)).await;
    client.finish().await;
    let checkpoint = client.checkpoint.as_ref().unwrap();
    if child {
        let [id] = checkpoint.recent_user_message_ids.as_slice() else {
            panic!("expected exactly one child input");
        };
        assert!(id.starts_with("subagent-input:"));
    } else if initial {
        assert_eq!(checkpoint.recent_user_message_ids, ["initial"]);
    } else {
        assert_eq!(checkpoint.recent_user_message_ids, ["initial", "follow-up"]);
    }
    assert_eq!(checkpoint.recent_user_message_ids_older_turn_count, Some(0));
    let requests = provider.requests();
    assert_eq!(requests.len(), if initial { 2 } else { 3 });
    let final_history = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    assert_eq!(final_history.matches(text).count(), 1);
    assert!(final_history.contains("RESULT_504"));
    if matches!(replay, Replay::WindowsSelection) {
        assert_eq!(final_history.matches("USE_THIS_ONCE").count(), 1);
    }
    let history = &requests.last().unwrap().history;
    assert_eq!(
        history
            .iter()
            .filter(|message| matches!(
                &message.content, ProjectedContent::Assistant { calls, .. } if !calls.is_empty()
            ))
            .count(),
        1
    );
    assert_eq!(history.iter().filter(|message| matches!(
        &message.content, ProjectedContent::ToolResult(result) if result.call_id == "read-once" && !result.is_error
    )).count(), 1);
    for pair in requests.windows(2) {
        assert_eq!(pair[0].prompt, pair[1].prompt);
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
    registry.shutdown().await;
}

#[path = "issue504_repro/selection_replay.rs"]
mod selection_replay;
#[path = "issue504_repro/turn_handoff.rs"]
mod turn_handoff;

#[tokio::test]
async fn checkpoint_resume_keeps_old_input_out_of_the_new_user_message() {
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("first", None));
    provider.push(response("second", None));
    let (directory, registry, mut client) = setup(&provider).await;
    client.finish().await;
    let state = client.checkpoint.take().expect("first turn checkpoint");
    registry.shutdown().await;
    drop(client);
    drop(registry);
    let store = cursor_server::store::Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let mut client = Client::open(&registry, "resume-504").await;
    client
        .send(run_request(
            "resume-504",
            action("second", "NEW_INPUT_504"),
            Some(state),
            None,
            vec![],
        ))
        .await;
    client.finish().await;
    assert_eq!(
        client.checkpoint.as_ref().unwrap().recent_user_message_ids,
        ["initial", "second"]
    );
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    assert_eq!(
        requests[0].prompt.instructions,
        requests[1].prompt.instructions
    );
    let history = serde_json::to_string(&requests[1].history).unwrap();
    assert_eq!(history.matches("INITIAL_504").count(), 1);
    assert_eq!(history.matches("NEW_INPUT_504").count(), 1);
    let current = serde_json::to_string(requests[1].history.last().unwrap()).unwrap();
    assert!(current.contains("NEW_INPUT_504"));
    assert!(!current.contains("INITIAL_504"));
    assert!(requests[1].history.iter().all(|message| !matches!(
        &message.content, ProjectedContent::Assistant { calls, .. } if !calls.is_empty()
    )));
    registry.shutdown().await;
}

#[tokio::test]
async fn streamed_write_contents_reach_cursor_unchanged() {
    write_contents(Some("首行\nsecond \"quoted\" line 🦀\n")).await;
    write_contents(Some("")).await;
}

#[tokio::test]
async fn missing_write_contents_returns_an_error_without_reading_or_writing() {
    write_contents(None).await;
}

async fn write_contents(contents: Option<&str>) {
    let provider = fake_provider::FakeProvider::default();
    let mut arguments = serde_json::json!({"path": "/synthetic/once.txt"});
    if let Some(contents) = contents {
        arguments["contents"] = contents.into();
    }
    let mut events = response("write", Some(("Write", "")));
    // Split inside JSON keys, escapes, and Unicode strings, as a stream can do.
    events.splice(
        2..3,
        arguments
            .to_string()
            .chars()
            .map(|character| ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: character.to_string(),
            }),
    );
    provider.push(events);
    provider.push(response("final", None));
    let (_directory, registry, mut client) = setup(&provider).await;
    if let Some(contents) = contents {
        let read_id = client.wait_for_read().await;
        client.send(read_success(read_id)).await;
        let write = client.wait_for_exec().await;
        let Some(pb::exec_server_message::Message::WriteArgs(args)) = write.message else {
            panic!("expected native Write");
        };
        assert_eq!(args.path, "/synthetic/once.txt");
        assert_eq!(args.file_text, contents);
        client
            .send(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::ExecClientMessage(
                    pb::ExecClientMessage {
                        id: write.id,
                        message: Some(pb::exec_client_message::Message::WriteResult(
                            pb::WriteResult {
                                result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                                    path: args.path,
                                    file_content_after_write: Some(contents.into()),
                                    ..Default::default()
                                })),
                            },
                        )),
                        ..Default::default()
                    },
                )),
            })
            .await;
    }
    client.finish().await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let calls = requests[1]
        .history
        .iter()
        .filter_map(|message| match &message.content {
            ProjectedContent::Assistant { calls, .. } => Some(calls.as_slice()),
            _ => None,
        })
        .flatten()
        .collect::<Vec<_>>();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].arguments, arguments);
    let results = requests[1]
        .history
        .iter()
        .filter_map(|message| match &message.content {
            ProjectedContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].is_error, contents.is_none());
    if contents.is_some() {
        assert_eq!(results[0].content, "Wrote contents to /synthetic/once.txt");
    } else {
        assert!(
            results[0].content.contains("missing contents"),
            "{}",
            results[0].content
        );
    }
    registry.shutdown().await;
}
