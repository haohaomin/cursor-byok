//! Compiles runtime information that interrupts the current cycle before appending.
use std::collections::BTreeMap;

use chrono::{Offset, Utc};
use chrono_tz::Tz;

use crate::{
    cursor::{
        prompting::{Mode, PromptCompiler},
        protocol::{input_ids, proto::agent::v1 as pb},
        services::blob_sync::BlobSynchronizer,
    },
    model::{CanonicalMessage, MessageContent, Origin, Role},
    store::BlobId,
    Error, Result,
};

use super::{context, hooks, images};

pub(crate) enum RuntimeAction {
    Steer(crate::cursor::tools::await_task::cli::Steering),
    Inject(
        pb::InjectContextAction,
        Option<pb::RequestContextPartReferences>,
    ),
    UserMessage(
        pb::UserMessageAction,
        Option<pb::RequestContextPartReferences>,
    ),
}

// The fork note belongs to this message, outside the query or notice.
// Only the wrappers are trusted. All labels and notes come from the client.
fn message_body(user: &pb::UserMessage, prepended: bool) -> String {
    let escape = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let body = if let Some(sender) = user.external_sender() {
        format!(
            "<system_notification source=\"agent_message\">\n<message>\nfrom: {}\nagent_id: {}\ntext: {}\n</message>\n</system_notification>",
            escape(&sender.display_name), escape(&sender.id), escape(&user.text)
        )
    } else if prepended {
        context::neutralize_prompt_body(user.text.trim())
    } else {
        format!(
            "<user_query>\n{}\n</user_query>",
            context::neutralize_prompt_body(&user.text)
        )
    };
    match user.forked_context.as_deref() {
        Some(note) if !note.is_empty() => format!("{}\n{body}", escape(note)),
        _ => body,
    }
}

pub(super) fn user_action_context<'a>(
    prepended: impl IntoIterator<Item = &'a pb::UserMessage>,
    user: &pb::UserMessage,
) -> (String, Vec<&'a str>) {
    let mut ids = Vec::new();
    let mut action_context = prepended
        .into_iter()
        .map(|message| {
            let body = hooks::append(
                message_body(message, true),
                &message.hook_additional_contexts,
            );
            if !body.is_empty() && !message.message_id.is_empty() {
                ids.push(message.message_id.as_str());
            }
            body
        })
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>();
    action_context.extend(
        user.subagent_system_reminder
            .iter()
            .filter(|text| !text.is_empty())
            .map(|text| context::neutralize_prompt_body(text)),
    );
    (action_context.join("\n\n"), ids)
}

pub(crate) async fn compile_user_message_action(
    action: &pb::UserMessageAction,
    mode: Mode,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    let user = action
        .user_message
        .as_ref()
        .ok_or_else(|| Error::Protocol("Cursor user message action has no UserMessage".into()))?;
    if user.message_id.is_empty() {
        return Err(Error::Protocol(
            "Cursor user message action has no message_id".into(),
        ));
    }
    let empty_context = pb::RequestContext::default();
    let (context, prepended) = user_action_context(&action.prepend_user_messages, user);
    let event = format!("user-message:{}", user.message_id);
    let mut message = compile(
        event.clone(),
        mode,
        user,
        action.request_context.as_ref().unwrap_or(&empty_context),
        &context,
        compiler,
        blobs,
    )
    .await?;
    message.message_id = input_ids::user_message_id(&event, &prepended);
    Ok(message)
}

pub(crate) async fn compile_injection(
    injection: &pb::InjectContextAction,
    mode: Mode,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    if injection.injection_id.is_empty() {
        return Err(Error::Protocol(
            "InjectContextAction has no injection_id".into(),
        ));
    }
    let event_id = format!("inject-context:{}", injection.injection_id);
    match injection.payload.as_ref() {
        Some(pb::inject_context_action::Payload::UserContext(context)) => {
            let user = context.user_message.as_ref().ok_or_else(|| {
                Error::Protocol("InjectContextAction UserContext has no UserMessage".into())
            })?;
            if user.message_id.is_empty() {
                return Err(Error::Protocol(
                    "InjectContextAction UserMessage has no message_id".into(),
                ));
            }
            let empty_context = pb::RequestContext::default();
            let mut message = compile(
                event_id,
                mode,
                user,
                context.request_context.as_ref().unwrap_or(&empty_context),
                &user_action_context(&[], user).0,
                compiler,
                blobs,
            )
            .await?;
            message.message_id = crate::cursor::protocol::input_ids::injected_user(
                &user.message_id,
                &injection.injection_id,
            );
            Ok(message)
        }
        Some(pb::inject_context_action::Payload::SystemContext(context)) => {
            Ok(CanonicalMessage {
                message_id: format!("runtime:{event_id}"),
                role: Role::User,
                origin: Origin::Runtime,
                content: MessageContent::Parts {
                    subagent_roles: Vec::new(),
                    parts: vec![crate::model::ContentPart::Text {
                        text: format!(
                            "<system_context_injection>\n<producer>{}</producer>\n{}\n</system_context_injection>",
                            context::neutralize_prompt_body(&context.producer),
                            context::neutralize_prompt_body(&context.content)
                        ),
                    }],
                },
                runtime_event_id: Some(event_id),
            })
        }
        None => Err(Error::Protocol(
            "InjectContextAction has no payload".into(),
        )),
    }
}

pub async fn compile(
    event_id: String,
    mode: Mode,
    user: &pb::UserMessage,
    request_context: &pb::RequestContext,
    action_context: &str,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    let timestamp = Time::now(
        request_context
            .env
            .as_ref()
            .map(|env| env.time_zone.as_str()),
    )?
    .timestamp;
    compile_with_timestamp(
        event_id,
        mode,
        user,
        request_context,
        action_context,
        timestamp,
        compiler,
        blobs,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn user_event_id(
    input_id: &str,
    mode: Mode,
    user: &pb::UserMessage,
    request_context: &pb::RequestContext,
    action_context: &str,
    prepended: &[&str],
    projected_request_context: Option<&MessageContent>,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<String> {
    let runtime = compile_with_timestamp(
        "identity".into(),
        mode,
        user,
        request_context,
        action_context,
        String::new(),
        compiler,
        blobs,
    )
    .await?;
    let semantic = if prepended.is_empty() {
        serde_json::to_vec(&(projected_request_context, runtime.content))?
    } else {
        serde_json::to_vec(&(projected_request_context, runtime.content, prepended))?
    };
    Ok(format!(
        "{input_id}:{}",
        BlobId::digest(&semantic).to_base64()
    ))
}

#[allow(clippy::too_many_arguments)]
async fn compile_with_timestamp(
    event_id: String,
    mode: Mode,
    user: &pb::UserMessage,
    request_context: &pb::RequestContext,
    action_context: &str,
    timestamp: String,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    let mut values = BTreeMap::from([
        ("OPEN_FILES", section(open_files(user))),
        (
            "SELECTED_CONTEXT",
            section(
                context::selected_context(user, blobs)
                    .await?
                    .map(|value| format!("<selected_context>\n{value}\n</selected_context>"))
                    .unwrap_or_default(),
            ),
        ),
        ("ACTION_CONTEXT", section(action_context.to_string())),
        ("TIMESTAMP", timestamp),
        ("TURN_MESSAGE", message_body(user, false)),
        ("DEBUG_SERVER_ENDPOINT", String::new()),
        ("DEBUG_LOG_PATH", String::new()),
        ("DEBUG_SESSION_ID", String::new()),
    ]);
    if let Some(debug) = &request_context.debug_mode_config {
        values.insert(
            "DEBUG_SERVER_ENDPOINT",
            context::neutralize_prompt_body(&debug.server_endpoint),
        );
        values.insert(
            "DEBUG_LOG_PATH",
            context::neutralize_prompt_body(&debug.log_path),
        );
        values.insert(
            "DEBUG_SESSION_ID",
            context::neutralize_prompt_body(&debug.session_id),
        );
    }
    message(
        event_id,
        user,
        hooks::append(
            compiler.runtime_message(mode, &values)?,
            &user.hook_additional_contexts,
        ),
        blobs,
    )
    .await
}

pub(super) fn compile_request_context(
    event_id: &str,
    additional_context: &str,
    request_context: &pb::RequestContext,
    history: &[CanonicalMessage],
) -> Result<Option<CanonicalMessage>> {
    let time = Time::now(
        request_context
            .env
            .as_ref()
            .map(|env| env.time_zone.as_str()),
    )?;
    let text = [
        if crate::cursor::checkpoint::messages::replaces_user_info(history) {
            context::compile_sections(request_context, Vec::new())
        } else {
            context::compile_context(request_context, &time.today)
        },
        // Only a full request snapshot can retire names in append-only history.
        // Selected rules and other context fragments must stay independent.
        if request_context.custom_subagents.is_empty() {
            "<subagents>\n\n</subagents>".to_owned()
        } else {
            String::new()
        },
        additional_context.to_string(),
    ]
    .into_iter()
    .filter(|section| !section.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n");
    if text.is_empty() {
        return Ok(None);
    }
    let message = CanonicalMessage {
        message_id: format!("request-context:{event_id}"),
        role: Role::User,
        origin: Origin::Prompt,
        content: MessageContent::Parts {
            parts: vec![crate::model::ContentPart::Text { text }],
            subagent_roles: super::subagents::snapshot(request_context),
        },
        runtime_event_id: None,
    };
    Ok(should_project_request_context(history, &message).then_some(message))
}

const RESUME_PROMPT: &str = "<resume>\nContinue the unfinished task from the current conversation state. Use the latest workspace context, make concrete progress toward the user's request, and do not repeat work that is already complete.\n</resume>";

pub(super) fn compile_resume_messages(
    event_id: &str,
    additional_context: &str,
    request_context: Option<&pb::RequestContext>,
    history: &[CanonicalMessage],
    has_pending_tool_round: bool,
) -> Result<Vec<CanonicalMessage>> {
    // A retry without a context snapshot must not replace the checkpoint's
    // latest context with defaults. An explicitly supplied empty snapshot is
    // still an update and follows the normal projection path.
    let mut messages = request_context
        .map(|context| {
            compile_request_context(
                &format!("resume:{event_id}"),
                additional_context,
                context,
                history,
            )
        })
        .transpose()?
        .flatten()
        .into_iter()
        .collect::<Vec<_>>();
    if !has_pending_tool_round {
        messages.push(CanonicalMessage::text(
            format!("resume-prompt:{event_id}"),
            Role::User,
            Origin::Prompt,
            RESUME_PROMPT,
        ));
    }
    Ok(messages)
}

fn should_project_request_context(
    history: &[CanonicalMessage],
    current: &CanonicalMessage,
) -> bool {
    history
        .iter()
        .rev()
        .find(|message| message.message_id.starts_with("request-context:"))
        .is_none_or(|previous| previous.content != current.content)
}

pub async fn compile_background(
    event_id: String,
    user: &pb::UserMessage,
    request_context: &pb::RequestContext,
    action_context: &str,
    blobs: &BlobSynchronizer,
) -> Result<(CanonicalMessage, String)> {
    let timestamp = Time::now(
        request_context
            .env
            .as_ref()
            .map(|env| env.time_zone.as_str()),
    )?
    .timestamp;
    let text = format!(
        "<timestamp>{timestamp}</timestamp>\n{}\n<user_query>{}</user_query>",
        action_context.trim(),
        context::neutralize_prompt_body(&user.text)
    );
    let message = message(event_id, user, text.clone(), blobs).await?;
    Ok((message, text))
}

async fn message(
    event_id: String,
    user: &pb::UserMessage,
    text: String,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    Ok(CanonicalMessage {
        message_id: format!("runtime:{event_id}"),
        role: Role::User,
        origin: Origin::Runtime,
        content: MessageContent::Parts {
            subagent_roles: Vec::new(),
            parts: images::parts(user, text, blobs).await?,
        },
        runtime_event_id: Some(event_id),
    })
}

fn section(value: String) -> String {
    let value = value.trim();
    if value.is_empty() {
        String::new()
    } else {
        format!("{value}\n\n")
    }
}

pub(super) fn ide_state(user: &pb::UserMessage) -> Option<&pb::invocation_context::IdeState> {
    user.selected_context
        .as_ref()
        .and_then(|selected| selected.invocation_context.as_ref())
        .and_then(|invocation| invocation.data.as_ref())
        .and_then(|data| match data {
            pb::invocation_context::Data::IdeState(ide) => Some(ide),
            _ => None,
        })
}

pub(super) fn ide_file_path(file: &pb::invocation_context::ide_state::File) -> &str {
    if file.path.trim().is_empty() {
        file.relative_path.as_deref().unwrap_or_default()
    } else {
        &file.path
    }
}

fn append_ide_file(
    output: &mut String,
    file: &pb::invocation_context::ide_state::File,
    focused: bool,
) {
    let path = ide_file_path(file);
    output.push_str(&format!("- {} (", context::neutralize_prompt_body(path)));
    // A workspace display name can differ from the directory on disk.
    if let Some(relative) = file
        .relative_path
        .as_deref()
        .filter(|r| !r.trim().is_empty() && *r != path)
    {
        output.push_str(&format!(
            "relative path: {}, ",
            context::neutralize_prompt_body(relative)
        ));
    }
    if focused {
        output.push_str("currently focused file, ");
        if let Some(cursor) = &file.cursor_position {
            output.push_str(&format!("cursor is on line {}, ", cursor.line));
        }
    }
    output.push_str(&format!("total lines: {})\n", file.total_lines));
}

fn open_files(user: &pb::UserMessage) -> String {
    let Some(ide) = ide_state(user) else {
        return String::new();
    };
    if ide.visible_files.is_empty() && ide.recently_viewed_files.is_empty() {
        return String::new();
    }

    let mut output = String::from("<open_and_recently_viewed_files>\n");
    if !ide.recently_viewed_files.is_empty() {
        output.push_str("Recently viewed files (recent at the top, oldest at the bottom):\n");
        for file in &ide.recently_viewed_files {
            append_ide_file(&mut output, file, false);
        }
        output.push('\n');
    }
    if !ide.visible_files.is_empty() {
        output.push_str("Files that are currently open and visible in the user's IDE:\n");
        for (index, file) in ide.visible_files.iter().enumerate() {
            append_ide_file(&mut output, file, index == 0);
        }
        output.push('\n');
    }
    output.push_str(
        "Note: these files may or may not be relevant to the current conversation. Use the read file tool if you need to get the contents of some of them.\n</open_and_recently_viewed_files>",
    );
    output
}

struct Time {
    timestamp: String,
    today: String,
}

impl Time {
    fn now(time_zone: Option<&str>) -> Result<Self> {
        let zone = match time_zone.filter(|value| !value.is_empty()) {
            Some(value) => value
                .parse::<Tz>()
                .map_err(|_| Error::Protocol(format!("invalid Cursor time zone: {value}")))?,
            None => chrono_tz::UTC,
        };
        let now = Utc::now().with_timezone(&zone);
        let offset = now.offset().fix().local_minus_utc();
        let sign = if offset < 0 { '-' } else { '+' };
        let offset = offset.unsigned_abs();
        let hours = offset / 3600;
        let minutes = (offset % 3600) / 60;
        let utc = if minutes == 0 {
            format!("UTC{sign}{hours}")
        } else {
            format!("UTC{sign}{hours}:{minutes:02}")
        };
        Ok(Self {
            timestamp: format!("{} ({utc})", now.format("%A, %b %-d, %Y, %-I:%M %p")),
            today: now.format("%A %b %-d,\n%Y").to_string(),
        })
    }
}
