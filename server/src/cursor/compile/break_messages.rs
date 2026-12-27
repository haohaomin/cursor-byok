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

use super::{context, context_projection::TurnContext, hooks, images};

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
fn message_body(user: &pb::UserMessage, prepended: bool, compare: bool) -> String {
    let text = if compare {
        user.replay_text()
    } else {
        &user.text
    };
    let escape = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let body = if let Some(sender) = user.external_sender() {
        format!(
            "<system_notification source=\"agent_message\">\n<message>\nfrom: {}\nagent_id: {}\ntext: {}\n</message>\n</system_notification>",
            escape(&sender.display_name), escape(&sender.id), escape(text)
        )
    } else if prepended {
        context::neutralize_prompt_body(text.trim())
    } else {
        format!(
            "<user_query>\n{}\n</user_query>",
            context::neutralize_prompt_body(text)
        )
    };
    match user.forked_context.as_deref() {
        Some(note) if !note.is_empty() => format!("{}\n{body}", escape(note)),
        _ => body,
    }
}

// A prepended bubble belongs to this provider turn. Keep its attachments
// separate from the current UserMessage that Cursor displays and acknowledges.
#[derive(Default)]
pub(super) struct ActionContext<'a> {
    pub text: String,
    pub note_ids: Vec<&'a str>,
    images: Vec<&'a pb::SelectedImage>,
}

impl ActionContext<'_> {
    pub fn images<'a>(
        &'a self,
        user: &'a pb::UserMessage,
    ) -> impl Iterator<Item = &'a pb::SelectedImage> {
        self.images.iter().copied().chain(images::embedded(user))
    }
}

pub(super) async fn user_action_context<'a>(
    prepended: impl IntoIterator<Item = &'a pb::UserMessage>,
    user: &pb::UserMessage,
    blobs: &BlobSynchronizer,
    for_identity: bool,
) -> Result<ActionContext<'a>> {
    let mut context = ActionContext::default();
    let mut sections = Vec::new();
    for message in prepended {
        let before = (sections.len(), context.images.len());
        if let Some(value) = context::selected_context(message, blobs, for_identity).await? {
            sections.push(format!("<selected_context>\n{value}\n</selected_context>"));
        }
        context.images.extend(images::embedded(message));
        let body = hooks::append(
            message_body(message, true, for_identity),
            &message.hook_additional_contexts,
        );
        if !body.is_empty() {
            sections.push(body);
        }
        if !message.message_id.is_empty() && before != (sections.len(), context.images.len()) {
            context.note_ids.push(message.message_id.as_str());
        }
    }
    sections.extend(
        user.subagent_system_reminder
            .iter()
            .filter(|text| !text.is_empty())
            .map(|text| context::neutralize_prompt_body(text)),
    );
    context.text = sections.join("\n\n");
    Ok(context)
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
    context::share_selections(user, &action.prepend_user_messages, blobs).await?;
    let context = user_action_context(&action.prepend_user_messages, user, blobs, false).await?;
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
    message.message_id = input_ids::user_message_id(&event, &context.note_ids);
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
                &user_action_context(&[], user, blobs, false).await?,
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

pub(super) async fn compile(
    event_id: String,
    mode: Mode,
    user: &pb::UserMessage,
    request_context: &pb::RequestContext,
    action_context: &ActionContext<'_>,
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
        false,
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
    action_context: &ActionContext<'_>,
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
        mode == Mode::Subagent,
        compiler,
        blobs,
    )
    .await?;
    let semantic = if action_context.note_ids.is_empty() {
        serde_json::to_vec(&(projected_request_context, runtime.content))?
    } else {
        serde_json::to_vec(&(
            projected_request_context,
            runtime.content,
            &action_context.note_ids,
        ))?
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
    action_context: &ActionContext<'_>,
    timestamp: String,
    for_identity: bool,
    compiler: &PromptCompiler,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    let mut values = BTreeMap::from([
        ("OPEN_FILES", section(open_files(user, for_identity))),
        (
            "SELECTED_CONTEXT",
            section(
                context::selected_context(user, blobs, for_identity)
                    .await?
                    .map(|value| format!("<selected_context>\n{value}\n</selected_context>"))
                    .unwrap_or_default(),
            ),
        ),
        ("ACTION_CONTEXT", section(action_context.text.clone())),
        ("TIMESTAMP", timestamp),
        ("TURN_MESSAGE", message_body(user, false, for_identity)),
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
        action_context.images(user),
        hooks::append(
            compiler.runtime_message(mode, &values)?,
            &user.hook_additional_contexts,
        ),
        blobs,
    )
    .await
}

pub(super) fn workspace_text(
    context: &pb::RequestContext,
    history: &[CanonicalMessage],
) -> Result<Vec<String>> {
    let time = Time::now(context.env.as_ref().map(|env| env.time_zone.as_str()))?;
    let today = (!crate::cursor::checkpoint::messages::replaces_user_info(history))
        .then_some(time.today.as_str());
    let mut segments = context::workspace(context, today);
    let tail = segments
        .last_mut()
        .expect("workspace always has a final text segment");
    let mut sections = vec![std::mem::take(tail)];
    // Selected rules and other context fragments cannot retire role names.
    if context.custom_subagents.is_empty() {
        sections.push("<subagents>\n\n</subagents>".into());
    }
    sections.retain(|section| !section.is_empty());
    *tail = sections.join("\n\n");
    Ok(segments)
}

const RESUME_PROMPT: &str = "<resume>\nContinue the unfinished task from the current conversation state. Use the latest workspace context, make concrete progress toward the user's request, and do not repeat work that is already complete.\n</resume>";

pub(super) fn compile_resume_messages(
    event_id: &str,
    request_context: Option<&TurnContext<'_>>,
    history: &[CanonicalMessage],
    has_pending_tool_round: bool,
) -> Result<Vec<CanonicalMessage>> {
    // A retry without a context snapshot must not replace the checkpoint's
    // latest context with defaults. An explicitly supplied empty snapshot is
    // still an update and follows the normal projection path.
    let mut messages = request_context
        .map(|context| context.compile(&format!("resume:{event_id}"), history))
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
    let message = message(event_id, images::embedded(user), text.clone(), blobs).await?;
    Ok((message, text))
}

async fn message<'a>(
    event_id: String,
    images: impl Iterator<Item = &'a pb::SelectedImage>,
    text: String,
    blobs: &BlobSynchronizer,
) -> Result<CanonicalMessage> {
    Ok(CanonicalMessage {
        message_id: format!("runtime:{event_id}"),
        role: Role::User,
        origin: Origin::Runtime,
        content: MessageContent::Parts {
            subagent_roles: Vec::new(),
            parts: images::parts(images, text, blobs).await?,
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
    compare: bool,
) {
    let path = ide_file_path(file);
    // A retry must find the original runtime message, including the first
    // spelling of the file name. Only the identity projection uses this key.
    let key = compare.then(|| crate::cursor::client_path::comparison_key(path));
    let name = context::neutralize_prompt_body(key.as_deref().unwrap_or(path));
    output.push_str(&format!("- {name} ("));
    // A workspace display name can differ from the directory on disk.
    if let Some(relative) = file
        .relative_path
        .as_deref()
        .filter(|r| !r.trim().is_empty() && *r != path)
    {
        let key = compare
            .then(|| crate::cursor::client_path::relative_key(path, relative))
            .flatten();
        let name = context::neutralize_prompt_body(key.as_deref().unwrap_or(relative));
        output.push_str(&format!("relative path: {name}, "));
    }
    if focused {
        output.push_str("currently focused file, ");
        if let Some(cursor) = &file.cursor_position {
            output.push_str(&format!("cursor is on line {}, ", cursor.line));
        }
    }
    output.push_str(&format!("total lines: {})\n", file.total_lines));
}

fn open_files(user: &pb::UserMessage, compare: bool) -> String {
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
            append_ide_file(&mut output, file, false, compare);
        }
        output.push('\n');
    }
    if !ide.visible_files.is_empty() {
        output.push_str("Files that are currently open and visible in the user's IDE:\n");
        for (index, file) in ide.visible_files.iter().enumerate() {
            append_ide_file(&mut output, file, index == 0, compare);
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
