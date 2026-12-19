//! Accepts ordered Cursor Bidi append requests and routes them by request_id.
use std::borrow::Cow;

use prost::Message;

use crate::{
    cursor::{
        conversation::TransportCommand,
        protocol::{
            events,
            proto::{agent::v1 as agent, aiserver::v1 as ai},
        },
        transport::{RunClient, TransportHandle, TransportParent},
    },
    Error, Result,
};

pub struct DecodedAppend {
    pub request_id: String,
    pub seqno: i64,
    pub message: agent::AgentClientMessage,
}

/// Replaces malformed UTF-8 only in Cursor Shell stream stdout/stderr data.
/// Cursor sends these protobuf string fields in BidiAppendRequest.data_binary.
fn repair_shell_output_utf8(payload: &[u8]) -> Option<Vec<u8>> {
    repair_message_fields(payload, &[&[2, 14, 1, 1], &[2, 14, 2, 1]])
}

fn repair_message_fields(payload: &[u8], paths: &[&[u32]]) -> Option<Vec<u8>> {
    let mut output = Vec::with_capacity(payload.len());
    let mut cursor = 0;
    let mut changed = false;
    while cursor < payload.len() {
        let field_start = cursor;
        let key = read_varint(payload, &mut cursor)?;
        let number = u32::try_from(key >> 3).ok()?;
        let wire_type = (key & 7) as u8;
        if number == 0 {
            return None;
        }
        let value_start;
        let value_end;
        match wire_type {
            0 => {
                read_varint(payload, &mut cursor)?;
                output.extend_from_slice(&payload[field_start..cursor]);
                continue;
            }
            1 => {
                cursor = cursor.checked_add(8)?;
                output.extend_from_slice(payload.get(field_start..cursor)?);
                continue;
            }
            2 => {
                let length = usize::try_from(read_varint(payload, &mut cursor)?).ok()?;
                value_start = cursor;
                value_end = cursor.checked_add(length)?;
                cursor = value_end;
                if cursor > payload.len() {
                    return None;
                }
            }
            5 => {
                cursor = cursor.checked_add(4)?;
                output.extend_from_slice(payload.get(field_start..cursor)?);
                continue;
            }
            // Groups are unsupported by the current Cursor agent protocol.
            _ => return None,
        }
        let value = payload.get(value_start..value_end)?;
        let matching = paths
            .iter()
            .filter_map(|path| (path.first() == Some(&number)).then_some(&path[1..]))
            .collect::<Vec<_>>();
        if matching.iter().any(|path| path.is_empty()) {
            let repaired = String::from_utf8_lossy(value);
            if repaired.as_bytes() != value {
                write_varint(((number as u64) << 3) | 2, &mut output);
                write_varint(repaired.len() as u64, &mut output);
                output.extend_from_slice(repaired.as_bytes());
                changed = true;
                continue;
            }
        } else if !matching.is_empty() {
            if let Some(nested) = repair_message_fields(value, &matching) {
                if nested.as_slice() != value {
                    write_varint(((number as u64) << 3) | 2, &mut output);
                    write_varint(nested.len() as u64, &mut output);
                    output.extend_from_slice(&nested);
                    changed = true;
                    continue;
                }
            }
        }
        output.extend_from_slice(payload.get(field_start..cursor)?);
    }
    changed.then_some(output)
}

fn read_varint(payload: &[u8], cursor: &mut usize) -> Option<u64> {
    let mut value = 0_u64;
    for shift in (0..70).step_by(7) {
        let byte = *payload.get(*cursor)?;
        *cursor += 1;
        if shift == 63 && byte > 1 {
            return None;
        }
        value |= u64::from(byte & 0x7f).checked_shl(shift)?;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn write_varint(mut value: u64, output: &mut Vec<u8>) {
    while value >= 0x80 {
        output.push((value as u8) | 0x80);
        value >>= 7;
    }
    output.push(value as u8);
}

impl DecodedAppend {
    pub fn model_id(&self) -> Option<&str> {
        use agent::agent_client_message::Message;
        match self.message.message.as_ref()? {
            Message::RunRequest(request) => request.selected_model_id(),
            Message::PrewarmRequest(request) => crate::cursor::protocol::proto::selected_model_id(
                request.requested_model.as_ref(),
                request.model_details.as_ref(),
            ),
            _ => None,
        }
    }

    pub fn conversation_id(&self) -> Option<&str> {
        use agent::agent_client_message::Message;
        match self.message.message.as_ref()? {
            Message::RunRequest(request) => request.conversation_id.as_deref(),
            Message::PrewarmRequest(request) => request.conversation_id.as_deref(),
            _ => None,
        }
    }

    pub fn is_background_task_completion(&self) -> bool {
        let Some(agent::agent_client_message::Message::RunRequest(request)) =
            self.message.message.as_ref()
        else {
            return false;
        };
        matches!(
            request
                .action
                .as_ref()
                .and_then(|action| action.action.as_ref()),
            Some(agent::conversation_action::Action::BackgroundTaskCompletionAction(_))
        )
    }

    pub fn trace_metadata(&self) -> serde_json::Value {
        let Some(message) = self.message.message.as_ref() else {
            return serde_json::json!({
                "append_seqno": self.seqno,
                "message_type": "empty",
            });
        };
        let agent::agent_client_message::Message::RunRequest(request) = message else {
            return serde_json::json!({
                "append_seqno": self.seqno,
                "message_type": client_message_type(message),
            });
        };
        let (action_type, history_messages, history_images) = request
            .action
            .as_ref()
            .and_then(|action| action.action.as_ref())
            .map(|action| match action {
                agent::conversation_action::Action::UserMessageAction(action) => {
                    let history = action.conversation_history.as_ref();
                    (
                        "user_message",
                        history.map_or(0, |history| history.messages.len()),
                        history.map_or(0, history_image_count),
                    )
                }
                agent::conversation_action::Action::BackgroundTaskCompletionAction(_) => {
                    ("background_task_completion", 0, 0)
                }
                agent::conversation_action::Action::ExecutePlanAction(_) => ("execute_plan", 0, 0),
                agent::conversation_action::Action::SummarizeAction(_) => ("summarize", 0, 0),
                _ => ("other", 0, 0),
            })
            .unwrap_or(("none", 0, 0));
        let state = request.conversation_state.as_ref();
        // Official calls bypass local model compilation. Record only the options
        // Cursor supplied, including an explicit "none" or false.
        let mut effort = None;
        let mut fast = None;
        if let Some(model) = &request.requested_model {
            for parameter in &model.parameters {
                match parameter.id.as_str() {
                    "effort" | "reasoning" => {
                        let value = parameter.value.trim();
                        effort = (!value.is_empty()).then_some(value);
                    }
                    "fast" => fast = parameter.value.parse::<bool>().ok(),
                    _ => {}
                }
            }
        }
        serde_json::json!({
            "append_seqno": self.seqno,
            "message_type": "run_request",
            "conversation_id": request.conversation_id,
            "model_id": self.model_id(),
            "reasoning_effort": effort,
            "fast": fast,
            "action_type": action_type,
            "conversation_history_messages": history_messages,
            "conversation_history_images": history_images,
            "root_message_count": state.map_or(0, |state| state.root_prompt_messages_json.len()),
            "turn_count": state.map_or(0, |state| state.turns.len()),
            "prefetched_blob_count": request.pre_fetched_blobs.len(),
        })
    }
}

fn client_message_type(message: &agent::agent_client_message::Message) -> &'static str {
    use agent::agent_client_message::Message;
    match message {
        Message::RunRequest(_) => "run_request",
        Message::ExecClientMessage(_) => "exec_client_message",
        Message::ExecClientControlMessage(_) => "exec_client_control_message",
        Message::KvClientMessage(_) => "kv_client_message",
        Message::ConversationAction(_) => "conversation_action",
        Message::InteractionResponse(_) => "interaction_response",
        Message::ClientHeartbeat(_) => "client_heartbeat",
        Message::PrewarmRequest(_) => "prewarm_request",
    }
}

fn history_image_count(history: &agent::ConversationHistory) -> usize {
    use agent::{
        conversation_history_message::Message,
        conversation_history_tool_result_content::Content as ToolContent,
        conversation_history_user_content::Content as UserContent,
    };
    history
        .messages
        .iter()
        .map(|message| match message.message.as_ref() {
            Some(Message::User(user)) => user
                .content
                .iter()
                .filter(|content| matches!(content.content, Some(UserContent::Image(_))))
                .count(),
            Some(Message::Tool(tool)) => tool
                .content
                .iter()
                .filter(|content| matches!(content.content, Some(ToolContent::Image(_))))
                .count(),
            _ => 0,
        })
        .sum()
}

pub fn decode(request: &ai::BidiAppendRequest) -> Result<DecodedAppend> {
    let request_id = request
        .request_id
        .as_ref()
        .map(|id| id.request_id.as_str())
        .filter(|id| !id.is_empty())
        .ok_or_else(|| Error::Protocol("BidiAppend request_id is required".into()))?;
    // Select exactly one wire representation; never retry a failed decode using
    // the other field. Borrow binary data instead of copying the request body.
    let payload: Cow<'_, [u8]> = match (request.data.is_empty(), request.data_binary.is_empty()) {
        (true, false) => Cow::Borrowed(&request.data_binary),
        (false, true) => Cow::Owned(
            hex::decode(&request.data)
                .map_err(|error| Error::Protocol(format!("invalid BidiAppend hex: {error}")))?,
        ),
        (true, true) => {
            return Err(Error::Protocol(
                "BidiAppend contains no AgentClientMessage".into(),
            ))
        }
        (false, false) => {
            return Err(Error::Protocol(
                "BidiAppend contains both data and data_binary".into(),
            ))
        }
    };
    decode_message(request_id, request.append_seqno, &payload)
}

pub(super) fn decode_message(
    request_id: &str,
    seqno: i64,
    payload: &[u8],
) -> Result<DecodedAppend> {
    let message = match agent::AgentClientMessage::decode(payload) {
        Ok(message) => message,
        Err(original_error) => {
            let Some(repaired) = repair_shell_output_utf8(payload) else {
                tracing::warn!(
                    request_id,
                    seqno,
                    payload_len = payload.len(),
                    error = %original_error,
                    "cannot decode BidiAppend AgentClientMessage"
                );
                return Err(Error::Protocol(format!(
                    "cannot decode BidiAppend AgentClientMessage: {original_error}"
                )));
            };
            tracing::warn!(
                request_id,
                seqno,
                payload_len = payload.len(),
                "replaced invalid UTF-8 in Cursor Shell stream output"
            );
            agent::AgentClientMessage::decode(repaired.as_slice())?
        }
    };
    Ok(DecodedAppend {
        request_id: request_id.into(),
        seqno,
        message,
    })
}

pub(super) fn run_client(
    proxy: super::proxy::CursorProxy,
    headers: &axum::http::HeaderMap,
    settings: crate::store::ImageGenerationSettings,
) -> RunClient {
    RunClient {
        // cursor-agent acp uses the same executor as cursor-agent --print.
        is_cli: headers
            .get("x-cursor-client-type")
            .is_some_and(|v| v == "cli" || v == "acp"),
        images: crate::cursor::services::image_generation::OfficialImages::from_request(
            proxy, headers, settings,
        ),
    }
}

pub async fn append(
    handle: &TransportHandle,
    request: DecodedAppend,
    parent: Option<TransportParent>,
    client: Option<RunClient>,
) -> Result<ai::BidiAppendResponse> {
    if handle.request_id() != request.request_id {
        return Err(Error::Protocol("BidiAppend transport ID mismatch".into()));
    }
    let _admission = handle.admit()?;
    handle.bind_append(
        request.conversation_id(),
        parent,
        client.filter(|_| request.model_id().is_some()),
    )?;
    if matches!(
        request.message.message.as_ref(),
        Some(agent::agent_client_message::Message::ClientHeartbeat(_))
    ) {
        handle.emit(&events::heartbeat())?;
    }
    handle
        .command(TransportCommand::Append {
            seqno: request.seqno,
            message: Box::new(request.message),
        })
        .await?;
    Ok(ai::BidiAppendResponse {})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Seek, SeekFrom};

    #[tokio::test]
    async fn cli_and_acp_use_the_local_subagent_executor() {
        let store = crate::store::Store::connect("sqlite::memory:")
            .await
            .unwrap();
        let proxy =
            super::super::proxy::CursorProxy::cursor(crate::network::NetworkClients::new(store));
        let mut headers = axum::http::HeaderMap::new();
        assert!(!run_client(proxy.clone(), &headers, Default::default()).is_cli);
        for (kind, expected) in [
            ("cli", true),
            ("acp", true),
            ("desktop", false),
            ("other", false),
        ] {
            headers.insert("x-cursor-client-type", kind.parse().unwrap());
            assert_eq!(
                run_client(proxy.clone(), &headers, Default::default()).is_cli,
                expected,
                "{kind}"
            );
        }
    }

    #[test]
    fn decode_failure_logs_metadata_without_payload() {
        check_decode_failure_logs(false);
    }

    #[test]
    fn binary_decode_failure_logs_metadata_without_payload() {
        check_decode_failure_logs(true);
    }

    fn check_decode_failure_logs(binary: bool) {
        let mut log = tempfile::tempfile().unwrap();
        let writer = log.try_clone().unwrap();
        let subscriber = tracing_subscriber::fmt()
            .without_time()
            .with_ansi(false)
            .with_writer(move || writer.try_clone().unwrap())
            .finish();
        // Field 1 must be length-delimited, not a 32-bit value.
        let mut payload = vec![0x0d];
        payload.extend_from_slice(b"private-conversation-content");
        let request = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: "decode-failure-test".into(),
            }),
            append_seqno: 7,
            data: if binary {
                String::new()
            } else {
                hex::encode(&payload)
            },
            data_binary: if binary { payload.clone() } else { Vec::new() },
        };

        tracing::subscriber::with_default(subscriber, || {
            assert!(decode(&request).is_err());
        });
        log.seek(SeekFrom::Start(0)).unwrap();
        let mut output = String::new();
        log.read_to_string(&mut output).unwrap();
        assert!(output.contains("cannot decode BidiAppend AgentClientMessage"));
        assert!(output.contains("decode-failure-test"));
        assert!(output.contains("seqno=7"));
        assert!(output.contains(&format!("payload_len={}", payload.len())));
        assert!(!output.contains("private-conversation-content"));
        assert!(!output.contains(&hex::encode(&payload)));
        assert!(!output.contains("payload_prefix"));
    }

    fn wire_field(number: u32, value: &[u8]) -> Vec<u8> {
        let mut field = Vec::new();
        write_varint(((number as u64) << 3) | 2, &mut field);
        write_varint(value.len() as u64, &mut field);
        field.extend_from_slice(value);
        field
    }

    #[test]
    fn decode_repairs_invalid_utf8_in_shell_stdout_and_stderr() {
        let stdout = wire_field(1, b"head-\xe4\xb8\xad-\xf0\x9f-tail");
        let stderr = wire_field(1, b"err-\xff-tail");
        let shell_stream = wire_field(1, &stdout);
        let exec_message = [vec![0x08, 0x07], wire_field(14, &shell_stream)].concat();
        let payload = wire_field(2, &exec_message);
        let request = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: "invalid-shell-utf8".into(),
            }),
            append_seqno: 9,
            data_binary: payload,
            ..Default::default()
        };

        let decoded = decode(&request).expect("shell output is repaired for protobuf");
        let Some(agent::agent_client_message::Message::ExecClientMessage(exec)) =
            decoded.message.message
        else {
            panic!("expected shell execution message");
        };
        let Some(agent::exec_client_message::Message::ShellStream(stream)) = exec.message else {
            panic!("expected shell stream");
        };
        assert!(matches!(
            stream.event,
            Some(agent::shell_stream::Event::Stdout(ref data))
                if data.data == "head-中-�-tail"
        ));

        let stderr_payload = [vec![0x08, 0x07], wire_field(14, &wire_field(2, &stderr))].concat();
        let stderr_request = ai::BidiAppendRequest {
            data_binary: wire_field(2, &stderr_payload),
            ..request
        };
        let decoded = decode(&stderr_request).expect("stderr output is repaired too");
        let Some(agent::agent_client_message::Message::ExecClientMessage(exec)) =
            decoded.message.message
        else {
            panic!("expected shell execution message");
        };
        let Some(agent::exec_client_message::Message::ShellStream(stream)) = exec.message else {
            panic!("expected shell stream");
        };
        assert!(matches!(
            stream.event,
            Some(agent::shell_stream::Event::Stderr(ref data))
                if data.data == "err-�-tail"
        ));
    }

    #[test]
    fn decode_does_not_repair_invalid_utf8_in_other_shell_fields() {
        let shell_exit = wire_field(3, &wire_field(2, &[0xff]));
        let exec_message = [vec![0x08, 0x07], wire_field(14, &shell_exit)].concat();
        let request = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: "invalid-shell-exit-utf8".into(),
            }),
            data_binary: wire_field(2, &exec_message),
            ..Default::default()
        };

        assert!(decode(&request).is_err());
    }

    #[test]
    fn decode_accepts_binary_payload_field() {
        let message = agent::AgentClientMessage {
            message: Some(agent::agent_client_message::Message::ClientHeartbeat(
                Default::default(),
            )),
        };
        let payload = message.encode_to_vec();
        assert!(!payload.is_empty());
        let request = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: "binary-payload-test".into(),
            }),
            append_seqno: 3,
            data_binary: payload,
            ..Default::default()
        };

        let decoded = match decode(&request) {
            Ok(decoded) => decoded,
            Err(error) => panic!("binary payload should decode: {error}"),
        };
        assert_eq!(decoded.request_id, "binary-payload-test");
        assert_eq!(decoded.seqno, 3);
        assert!(matches!(
            decoded.message.message.as_ref(),
            Some(agent::agent_client_message::Message::ClientHeartbeat(_))
        ));
    }

    #[test]
    fn decode_rejects_invalid_binary_payload() {
        // Field 1 must be length-delimited, not a 32-bit value.
        let mut payload = vec![0x0d];
        payload.extend_from_slice(b"not-a-valid-agent-client-message");
        let request = ai::BidiAppendRequest {
            request_id: Some(ai::BidiRequestId {
                request_id: "binary-garbage-test".into(),
            }),
            append_seqno: 1,
            data_binary: payload,
            ..Default::default()
        };

        assert!(decode(&request).is_err());
    }

    #[test]
    fn decode_rejects_ambiguous_payload_fields() {
        let payload = agent::AgentClientMessage {
            message: Some(agent::agent_client_message::Message::ClientHeartbeat(
                Default::default(),
            )),
        }
        .encode_to_vec();
        for binary in [payload.clone(), vec![0x0d]] {
            let request = ai::BidiAppendRequest {
                request_id: Some(ai::BidiRequestId {
                    request_id: "ambiguous".into(),
                }),
                data: hex::encode(&payload),
                data_binary: binary,
                ..Default::default()
            };
            assert!(
                decode(&request).is_err(),
                "do not silently discard a second payload"
            );
        }
    }

    #[test]
    fn binary_payload_still_requires_request_id() {
        let mut request = ai::BidiAppendRequest {
            data_binary: agent::AgentClientMessage {
                message: Some(agent::agent_client_message::Message::ClientHeartbeat(
                    Default::default(),
                )),
            }
            .encode_to_vec(),
            ..Default::default()
        };
        for id in [None, Some(ai::BidiRequestId::default())] {
            request.request_id = id;
            assert!(
                matches!(decode(&request), Err(Error::Protocol(message)) if message == "BidiAppend request_id is required")
            );
        }
    }
}
