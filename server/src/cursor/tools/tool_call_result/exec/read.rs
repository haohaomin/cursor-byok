//! Build one Read result for both the model and the Cursor card.
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::text::{line_breaks, missing_lines},
    },
    Error, Result,
};

pub(super) fn render(
    result: &pb::ReadResult,
    args: &pb::ReadToolArgs,
) -> Result<pb::ReadToolResult> {
    use pb::{read_result::Result as Input, read_tool_result::Result as Output};
    let value = match result.result.as_ref() {
        Some(Input::Success(success)) => project(success, args),
        Some(Input::Error(value)) => Err(value.error.clone()),
        Some(Input::Rejected(value)) => Err(value.reason.clone()),
        Some(Input::FileNotFound(value)) => Err(format!("file not found: {}", value.path)),
        Some(Input::PermissionDenied(value)) => Err(format!("permission denied: {}", value.path)),
        Some(Input::InvalidFile(value)) => Err(value.reason.clone()),
        None => return Err(Error::Protocol("read returned no result".into())),
    };
    Ok(pb::ReadToolResult {
        result: Some(match value {
            Ok(success) => Output::Success(success),
            Err(error_message) => Output::Error(pb::ReadToolError { error_message }),
        }),
    })
}

fn project(
    success: &pb::ReadSuccess,
    args: &pb::ReadToolArgs,
) -> std::result::Result<pb::ReadToolSuccess, String> {
    use pb::{read_success::Output as Input, read_tool_success::Output};
    let mut card = pb::ReadToolSuccess {
        exceeded_limit: success.truncated,
        total_lines: success.total_lines.max(0) as u32,
        file_size: success.file_size.clamp(0, u32::MAX as i64) as u32,
        path: success.path.clone(),
        include_line_numbers: args.include_line_numbers,
        ..Default::default()
    };
    // A client limit applies to the requested window itself. Its prefix
    // cannot be used as the full file or sliced as if all lines were present.
    if success.truncated {
        if matches!(success.output, Some(Input::Content(_))) {
            card.output = Some(Output::Content(String::new()));
        }
        return Ok(card);
    }
    let window = args.offset.is_some() || args.limit.is_some();
    const INCOMPLETE: &str =
        "Read returned fewer lines than reported. Request a smaller range with offset and limit.";
    card.output = Some(match success.output.as_ref() {
        Some(Input::Content(text))
            if (!success.range_applied || !window) && missing_lines(text, success.total_lines) =>
        {
            return Err(INCOMPLETE.into());
        }
        Some(Input::Content(text)) if text.is_empty() && !success.range_applied => {
            card.is_empty = true;
            card.total_lines = 0;
            Output::Content(String::new())
        }
        Some(Input::Content(text)) => {
            let selected = if window {
                // The CLI can count only LF and mark the entire CR-delimited
                // file as an applied one-line range. Never re-slice a fragment.
                let full_text = !success.range_applied
                    || (success.file_size == text.len() as i64
                        && text.contains('\r')
                        && text.matches('\n').count() + 1 == card.total_lines as usize);
                if full_text {
                    card.total_lines = (line_breaks(text).count() + 1) as u32;
                }
                let range = line_range(args, card.total_lines)?;
                let selected = if !full_text {
                    // The client reports the whole file length even when it sliced the text.
                    let expected = range.end_line - range.start_line + 1;
                    if missing_lines(text, expected as i32) {
                        return Err(INCOMPLETE.into());
                    }
                    text.clone()
                } else {
                    let mut breaks = line_breaks(text);
                    let from = if range.start_line == 1 {
                        0
                    } else {
                        breaks
                            .nth((range.start_line - 2) as usize)
                            .ok_or("Requested lines are outside the returned Read content")?
                            .end
                    };
                    let to = breaks
                        .nth((range.end_line - range.start_line) as usize)
                        .map_or(text.len(), |separator| separator.start);
                    text[from..to].to_owned()
                };
                card.read_range = Some(range);
                selected
            } else {
                text.clone()
            };
            Output::Content(selected)
        }
        Some(Input::Data(data)) => {
            card.is_empty = data.is_empty();
            Output::Data(data.clone())
        }
        None => return Err("Read result has no file content".into()),
    });
    Ok(card)
}

fn line_range(args: &pb::ReadToolArgs, total: u32) -> std::result::Result<pb::ReadRange, String> {
    let offset = args.offset.unwrap_or(1);
    let start = if offset < 0 {
        total.saturating_sub(offset.unsigned_abs())
    } else {
        (offset as u32).saturating_sub(1)
    };
    if start >= total {
        return Err(format!(
            "Offset {offset} is beyond file length ({total} lines)"
        ));
    }
    let end_line = match args.limit {
        Some(limit) if limit <= 0 => return Err("Read limit must be positive".into()),
        Some(limit) => total.min(start.saturating_add(limit as u32)),
        None => total,
    };
    Ok(pb::ReadRange {
        start_line: start + 1,
        end_line,
    })
}
