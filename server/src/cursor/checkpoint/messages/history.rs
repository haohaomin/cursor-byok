//! Convert a client-supplied conversation into completed, inert history.
//! The current user message and pending tool work are handled separately.
use std::collections::{HashMap, HashSet};

use base64::{engine::general_purpose::STANDARD, Engine};
use prost::Message;

use crate::{
    cursor::{protocol::proto::agent::v1 as pb, tools::tool_call_result},
    model::{
        CanonicalMessage, ContentPart, MessageContent, Origin, Role, ToolCallContent,
        ToolResultContent, ToolResultMedia, ToolResultPart,
    },
    store::{BlobId, Store},
    Error, Result,
};

const REPLACES_USER_INFO: &str = "cursor-history:replace-user-info:";

/// The anchored input must make the same choice when a retry omits its
/// conversation_history. A subsequent turn already has local messages.
pub(crate) fn replaces_user_info(history: &[CanonicalMessage]) -> bool {
    history
        .first()
        .is_some_and(|first| first.message_id.starts_with(REPLACES_USER_INFO))
        && history
            .iter()
            .all(|message| message.message_id.starts_with("cursor-history:"))
}

pub(crate) async fn import(
    history: &pb::ConversationHistory,
    store: &Store,
) -> Result<Vec<CanonicalMessage>> {
    decode_messages(history, store, None, &HashSet::new()).await
}

/// Agent Host appends these messages after the selected history and before
/// the current input. Prior calls and their receipts already belong to it.
pub(crate) async fn import_trailing<'a>(
    history: &pb::ConversationHistory,
    store: &Store,
    input_id: &str,
    known_calls: impl Iterator<Item = &'a str>,
) -> Result<Vec<CanonicalMessage>> {
    let existing = known_calls.collect::<HashSet<_>>();
    let prefix = crate::store::trailing_history_prefix(input_id);
    decode_messages(history, store, Some(&prefix), &existing).await
}

async fn decode_messages(
    history: &pb::ConversationHistory,
    store: &Store,
    trailing_prefix: Option<&str>,
    existing: &HashSet<&str>,
) -> Result<Vec<CanonicalMessage>> {
    use pb::{
        conversation_history_message::Message as Entry,
        conversation_history_user_content::Content as User,
    };
    let mut messages = Vec::new();
    let mut images = HashMap::new();
    for (index, entry) in history.messages.iter().enumerate() {
        let prefix = if let Some(prefix) = trailing_prefix {
            prefix
        } else if messages.is_empty() && history.replace_user_info == Some(true) {
            REPLACES_USER_INFO
        } else {
            "cursor-history:"
        };
        let id = format!(
            "{prefix}{}:{index}",
            BlobId::digest(&entry.encode_to_vec()).to_base64()
        );
        let Some(entry) = &entry.message else {
            continue;
        };
        match entry {
            Entry::Tool(result) if existing.contains(result.tool_call_id.as_str()) => continue,
            Entry::Assistant(assistant) if assistant.content.iter().any(|part| matches!(
                &part.content, Some(pb::conversation_history_assistant_content::Content::ToolCall(call))
                    if existing.contains(call.tool_call_id.as_str())
            )) => continue,
            _ => {}
        }
        let (role, origin, content) = match entry {
            Entry::User(user) => {
                let mut parts = Vec::new();
                for part in user.content.iter().filter_map(|p| p.content.as_ref()) {
                    parts.push(match part {
                        User::Text(value) => ContentPart::Text {
                            text: value.text.clone(),
                        },
                        User::Image(value) => {
                            let (mime_type, data) = image(value)?;
                            ContentPart::Image { mime_type, data }
                        }
                    });
                }
                messages.push(CanonicalMessage::parts(id, Role::User, Origin::User, parts));
                continue;
            }
            Entry::Assistant(value) => (Role::Assistant, Origin::Assistant, assistant(value, &id)?),
            Entry::Tool(value) => (Role::Tool, Origin::Tool, tool(value, &mut images)?),
        };
        messages.push(CanonicalMessage {
            message_id: id,
            role,
            origin,
            content,
            runtime_event_id: None,
        });
    }
    validate_tool_pairs(&messages)?;
    for data in images.into_values() {
        store.put_blob(&data, &[]).await?;
    }
    Ok(messages)
}

/// Both checkpoint roots and imported history represent completed rounds.
/// Results can arrive in any order, but never after the next message.
pub(super) fn validate_tool_pairs(history: &[CanonicalMessage]) -> Result<()> {
    let mut pending = HashMap::new();
    let incomplete = || Error::Protocol("conversation history is missing tool results".into());
    for message in history {
        match &message.content {
            MessageContent::ToolResult(result) => {
                if pending.remove(result.call_id.as_str()) != Some(result.name.as_str()) {
                    return Err(Error::Protocol(
                        "unmatched conversation history tool result".into(),
                    ));
                }
            }
            _ if !pending.is_empty() => return Err(incomplete()),
            MessageContent::Assistant { tool_calls, .. } => {
                pending.extend(
                    tool_calls
                        .iter()
                        .map(|call| (call.call_id.as_str(), call.name.as_str())),
                );
            }
            _ => {}
        }
    }
    if !pending.is_empty() {
        return Err(incomplete());
    }
    Ok(())
}

fn assistant(
    message: &pb::ConversationHistoryAssistantMessage,
    id: &str,
) -> Result<MessageContent> {
    use pb::conversation_history_assistant_content::Content;
    let mut text = String::new();
    use super::decode::ReasoningPart;
    let mut reasoning = Vec::new();
    let mut calls = Vec::new();
    for part in message.content.iter().filter_map(|p| p.content.as_ref()) {
        match part {
            Content::Text(value) => text.push_str(&value.text),
            Content::Reasoning(value) => reasoning.push(ReasoningPart::Reasoning {
                text: value.text.clone(),
                signature: value.signature.clone(),
            }),
            Content::RedactedReasoning(value) => reasoning.push(ReasoningPart::RedactedReasoning {
                data: value.data.clone(),
            }),
            Content::ToolCall(call) => {
                calls.push(ToolCallContent {
                    index: calls.len(),
                    call_id: call.tool_call_id.clone(),
                    name: call.tool_name.clone(),
                    arguments: serde_json::from_str(&call.args_json).map_err(|_| {
                        Error::Protocol("invalid tool arguments in conversation history".into())
                    })?,
                });
            }
        }
    }
    super::decode::assistant_content(id, text, calls, reasoning)
}

fn tool(
    message: &pb::ConversationHistoryToolMessage,
    images: &mut HashMap<BlobId, Vec<u8>>,
) -> Result<MessageContent> {
    use pb::conversation_history_tool_result_content::Content;
    let mut content = String::new();
    let mut parts = Vec::new();
    let mut has_text = false;
    let mut has_image = false;
    for part in message.content.iter().filter_map(|p| p.content.as_ref()) {
        match part {
            Content::Text(value) => {
                if has_text {
                    content.push('\n');
                }
                let start = content.len();
                content.push_str(&value.text);
                parts.push(ToolResultPart::Text {
                    range: start..content.len(),
                });
                has_text = true;
            }
            Content::Image(value) => {
                let (mime_type, data) = image(value)?;
                let id = BlobId::digest(&data);
                parts.push(ToolResultPart::Image {
                    blob_id: id.to_base64(),
                    mime_type,
                });
                images.entry(id).or_insert(data);
                has_image = true;
            }
        }
    }
    let end = content.len();
    tool_call_result::append_hooks(&mut content, &message.hook_additional_contexts);
    if content.len() > end {
        parts.push(ToolResultPart::Text {
            range: end..content.len(),
        });
    }
    Ok(MessageContent::ToolResult(ToolResultContent {
        call_id: message.tool_call_id.clone(),
        name: message.tool_name.clone(),
        content,
        is_error: message.is_error.unwrap_or_default(),
        image: has_image.then_some(ToolResultMedia::Inline(parts)),
        provider_parts: vec![],
    }))
}

fn image(value: &pb::ConversationHistoryImageContent) -> Result<(String, Vec<u8>)> {
    let invalid = || Error::Protocol("invalid image in conversation history".into());
    let (mime, encoded) = match value.data.strip_prefix("data:") {
        Some(url) => {
            let (mime, encoded) = url.split_once(";base64,").ok_or_else(invalid)?;
            (Some(mime), encoded)
        }
        None => (value.mime_type.as_deref(), value.data.as_str()),
    };
    let data = STANDARD.decode(encoded).map_err(|_| invalid())?;
    let mime = mime
        .or_else(|| image::guess_format(&data).ok().map(|f| f.to_mime_type()))
        .ok_or_else(invalid)?;
    if data.is_empty()
        || !mime.starts_with("image/")
        || mime.len() == 6
        || mime.contains([';', ',', '\r', '\n'])
    {
        return Err(invalid());
    }
    Ok((mime.to_owned(), data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pb::{
        conversation_history_assistant_content::Content as Assistant,
        conversation_history_message::Message as Entry,
        conversation_history_tool_result_content::Content as Part,
    };

    fn call(id: &str) -> pb::ConversationHistoryMessage {
        let call = pb::ConversationHistoryToolCall {
            tool_call_id: id.into(),
            tool_name: "Read".into(),
            args_json: "{}".into(),
        };
        pb::ConversationHistoryMessage {
            message: Some(Entry::Assistant(pb::ConversationHistoryAssistantMessage {
                content: vec![pb::ConversationHistoryAssistantContent {
                    content: Some(Assistant::ToolCall(call)),
                }],
            })),
        }
    }

    fn result(id: &str) -> pb::ConversationHistoryMessage {
        pb::ConversationHistoryMessage {
            message: Some(Entry::Tool(pb::ConversationHistoryToolMessage {
                tool_name: "Read".into(),
                tool_call_id: id.into(),
                ..Default::default()
            })),
        }
    }

    #[tokio::test]
    async fn rejects_unpaired_history_before_import() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        for messages in [
            vec![call("a")],
            vec![result("a")],
            vec![call("a"), result("b")],
            vec![call("a"), result("a"), result("a")],
            vec![call("a"), call("b"), result("a"), result("b")],
        ] {
            let history = pb::ConversationHistory {
                messages,
                ..Default::default()
            };
            assert!(matches!(
                import(&history, &store).await,
                Err(Error::Protocol(_))
            ));
        }
    }

    #[tokio::test]
    async fn a_reused_call_id_is_scoped_to_the_input_that_supplied_the_history() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let tail = pb::ConversationHistory {
            messages: vec![call("a"), result("a"), call("a"), result("a")],
            ..Default::default()
        };
        let first = import_trailing(&tail, &store, "input-1", std::iter::empty())
            .await
            .unwrap();
        let later = import_trailing(&tail, &store, "input-2", std::iter::empty())
            .await
            .unwrap();
        assert_eq!(first.len(), 4);
        let mut queued = first.clone();
        queued.extend(later);
        assert_eq!(
            crate::model::history_with_inputs(Vec::new(), &queued).unwrap(),
            first
        );
    }

    #[tokio::test]
    async fn queued_histories_recheck_tool_pairs_when_they_commit() {
        use crate::model::{history_with_inputs, RuntimeEvent};
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let history = pb::ConversationHistory {
            messages: vec![call("a"), result("a")],
            ..Default::default()
        };
        let mut queued = Vec::new();
        for id in ["first", "second"] {
            let mut messages = import_trailing(&history, &store, id, std::iter::empty())
                .await
                .unwrap();
            messages.push(
                RuntimeEvent {
                    event_id: id.into(),
                    text: id.into(),
                }
                .into_message(),
            );
            queued.extend(messages);
        }
        let all = history_with_inputs(Vec::new(), &queued).unwrap();
        let mut expected = queued[..3].to_vec();
        expected.push(queued[5].clone());
        assert_eq!(all, expected);
        assert_eq!(
            history_with_inputs(queued[..3].to_vec(), &queued[3..]).unwrap(),
            expected
        );
    }

    #[tokio::test]
    async fn trailing_calls_are_filtered_by_message_and_receipts_must_still_match() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let history = pb::ConversationHistory {
            messages: vec![call("a"), result("a")],
            ..Default::default()
        };
        let previous = import(&history, &store).await.unwrap();
        assert!(import_trailing(
            &history,
            &store,
            "second",
            crate::model::history_call_ids(&previous)
        )
        .await
        .unwrap()
        .is_empty());

        // Agent Host drops an entire assistant message containing a known call.
        // Do not forward an orphaned receipt for a sibling call in that message.
        let mut mixed = history;
        let Some(Entry::Assistant(first)) = &mut mixed.messages[0].message else {
            unreachable!()
        };
        let Some(Entry::Assistant(second)) = call("b").message else {
            unreachable!()
        };
        first.content.extend(second.content);
        mixed.messages.push(result("b"));
        let queued = import_trailing(&mixed, &store, "second", std::iter::empty())
            .await
            .unwrap();
        assert!(crate::model::history_with_inputs(previous.clone(), &queued).is_err());
        assert!(matches!(
            import_trailing(
                &mixed,
                &store,
                "second",
                crate::model::history_call_ids(&previous)
            )
            .await,
            Err(Error::Protocol(_))
        ));
    }

    #[tokio::test]
    async fn imported_tool_images_use_the_blob_store_and_retain_hooks() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let mut reply = result("a");
        let Some(Entry::Tool(tool)) = &mut reply.message else {
            unreachable!()
        };
        tool.content.push(pb::ConversationHistoryToolResultContent {
            content: Some(Part::Image(pb::ConversationHistoryImageContent {
                data: "data:image/png;base64,iVBORw0KGgo=".into(),
                mime_type: None,
            })),
        });
        tool.hook_additional_contexts
            .push(pb::HookAdditionalContext {
                content: "check </system_reminder>".into(),
                ..Default::default()
            });
        let history = pb::ConversationHistory {
            messages: vec![call("a"), reply],
            ..Default::default()
        };
        let imported = import(&history, &store).await.unwrap();
        let MessageContent::ToolResult(result) = &imported[1].content else {
            panic!()
        };
        assert!(result.content.contains("check &lt;/system_reminder>"));
        let Some(ToolResultMedia::Inline(parts)) = &result.image else {
            panic!()
        };
        let [ToolResultPart::Image { mime_type, blob_id }, ToolResultPart::Text { range }] =
            parts.as_slice()
        else {
            panic!()
        };
        assert_eq!(&result.content[range.clone()], result.content);
        assert_eq!(mime_type, "image/png");
        let id = BlobId::from_base64(blob_id).unwrap();
        assert_eq!(
            store.get_blob(&id).await.unwrap().unwrap(),
            b"\x89PNG\r\n\x1a\n"
        );
    }
}
