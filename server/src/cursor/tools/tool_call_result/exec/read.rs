//! Build one Read result for both the model and the Cursor card.
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::text::{line_breaks, nonblank_or},
    },
    Error, Result,
};

pub(super) fn render(
    result: &pb::ReadResult,
    args: &pb::ReadToolArgs,
    terminals_folder: &str,
) -> Result<pb::ReadToolResult> {
    use pb::{read_result::Result as Input, read_tool_result::Result as Output};
    let value = match result.result.as_ref() {
        Some(Input::Success(success)) => project(success, args),
        Some(Input::Error(value)) => Err(nonblank_or(&value.error, "Read failed").into()),
        Some(Input::Rejected(value)) => Err(nonblank_or(&value.reason, "Read rejected").into()),
        Some(Input::FileNotFound(value)) => {
            let path = nonblank_or(&value.path, &args.path);
            let mut error = format!("file not found: {path}");
            if let Some(full) = terminal_hint(terminals_folder, &args.path, path) {
                error.push_str(&format!(
                    "\nFor Shell output, try this path.\noutput_file_path={full}"
                ));
            }
            Err(error)
        }
        Some(Input::PermissionDenied(value)) => Err(format!(
            "permission denied: {}",
            nonblank_or(&value.path, &args.path)
        )),
        Some(Input::InvalidFile(value)) => Err(nonblank_or(&value.reason, "Invalid file").into()),
        None => return Err(Error::Protocol("read returned no result".into())),
    };
    Ok(pb::ReadToolResult {
        result: Some(match value {
            Ok(success) => Output::Success(success),
            Err(error_message) => Output::Error(pb::ReadToolError { error_message }),
        }),
    })
}

// Never redirect a Read. Only suggest the exact path Await would use.
fn terminal_hint(folder: &str, requested: &str, reported: &str) -> Option<String> {
    use typed_path::{Utf8WindowsPath, Utf8WindowsPrefix};

    // Compare separators only. Path normalization could silently collapse
    // extra separators or dot components, or reinterpret a Unix filename.
    let root = Utf8WindowsPath::new(folder);
    let windows = root.is_absolute()
        && matches!(
            root.components().prefix_kind(),
            Some(Utf8WindowsPrefix::Disk(_) | Utf8WindowsPrefix::UNC(..))
        );
    let separator = |c| c == '/' || windows && c == '\\';
    let (parent, id) = requested.rsplit_once(separator)?;
    let full = crate::cursor::tools::runtime::terminal_path_for_task(folder, id)?;
    // The CLI expands a relative terminals/<id> against its workspace, which
    // is usually a different directory from the client's terminal files.
    if parent == "terminals" {
        let (dir, file) = reported.rsplit_once(separator)?;
        let absolute = if windows {
            Utf8WindowsPath::new(reported).is_absolute()
        } else {
            reported.starts_with('/')
        };
        let same_dir = dir == parent || absolute && dir.rsplit(separator).next() == Some(parent);
        return (file == id && same_dir).then_some(full);
    }
    let expected = full.strip_suffix(".txt")?;
    let matches = |path: &str| {
        path == expected || windows && path.split(['/', '\\']).eq(expected.split(['/', '\\']))
    };
    (matches(requested) && matches(reported)).then_some(full)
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
    if success.range_applied && !window {
        return Err("Read returned a partial file. Request a range with offset and limit.".into());
    }
    const INCOMPLETE: &str =
        "Read returned fewer lines than reported. Request a smaller range with offset and limit.";
    card.output = Some(match success.output.as_ref() {
        Some(Input::Content(text)) => {
            // The CLI counts LF only and strips a UTF-8 BOM from text but not file_size.
            // Only recompute the file's total when we have the whole file.
            let full_text = !success.range_applied
                || (text.contains('\r')
                    && (success.file_size == text.len() as i64
                        || success.file_size == (text.len() + '\u{feff}'.len_utf8()) as i64)
                    && line_range(args, card.total_lines)
                        .is_ok_and(|r| r.start_line == 1 && r.end_line == card.total_lines)
                    && text.matches('\n').count() + 1 == card.total_lines as usize);
            if full_text {
                let lines = line_breaks(text).count() + 1;
                if lines < card.total_lines as usize {
                    return Err(INCOMPLETE.into());
                }
                card.is_empty = text.is_empty();
                card.total_lines = if card.is_empty { 0 } else { lines as u32 };
            }
            let selected = if window && !card.is_empty {
                let range = line_range(args, card.total_lines)?;
                let selected = if full_text {
                    select_lines(text, &range)?
                } else {
                    let expected = range.end_line - range.start_line + 1;
                    // Another LF proves the client sent a different window.
                    if text.split('\n').nth(expected as usize).is_some() {
                        return Err(
                            "Read returned more lines than requested. Retry with offset and limit."
                                .into(),
                        );
                    }
                    let returned = line_breaks(text).count() as u32 + 1;
                    if returned < expected {
                        return Err(INCOMPLETE.into());
                    }
                    // An LF-only client can include extra CR-separated lines.
                    // A prefix is anchored at the start, a negative offset at
                    // EOF. Interior slices lack the omitted line boundaries.
                    let anchored = if args.offset.unwrap_or(1) < 0 {
                        range.end_line == card.total_lines
                    } else {
                        range.start_line == 1
                    };
                    if anchored && returned > expected {
                        select_lines(text, &line_range(args, returned)?)?
                    } else {
                        text.as_str()
                    }
                };
                card.read_range = Some(range);
                selected.to_owned()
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

fn select_lines<'a>(text: &'a str, range: &pb::ReadRange) -> std::result::Result<&'a str, String> {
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
    Ok(&text[from..to])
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
