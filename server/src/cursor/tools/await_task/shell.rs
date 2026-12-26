//! Observe terminal files through the client that owns the workspace.
use super::{output, Arguments, ExecContext, Response, Wait};
use crate::{cursor::protocol::proto::agent::v1 as pb, Error, Result};
use regex::Regex;
use std::{sync::OnceLock, time::Duration};
use tokio::time::Instant;

pub(super) struct Shell {
    pub path: String,
    pattern: Option<Regex>,
}

impl Shell {
    pub fn new(args: &Arguments, context: &ExecContext) -> Result<Self> {
        let folder = super::super::text::nonblank(&context.terminals_folder)
            .ok_or_else(|| Error::Protocol("Await requires the client terminals folder".into()))?;
        let pattern = args
            .pattern
            .as_ref()
            .filter(|p| !p.is_empty())
            .map(|pattern| {
                regex::RegexBuilder::new(pattern)
                    .multi_line(true)
                    // Treat Windows line endings as boundaries without rewriting output.
                    .crlf(true)
                    .build()
                    .map_err(|e| Error::Protocol(format!("Invalid Await pattern: {e}")))
            })
            .transpose()?;
        Ok(Self {
            path: crate::cursor::tools::runtime::terminal_file_path(folder, &args.task_id),
            pattern,
        })
    }

    pub async fn run(
        self,
        wait: &Wait,
        mut response: Response,
    ) -> std::result::Result<pb::await_success::AwaitResult, String> {
        let mut running_snapshot = None::<(u64, Instant)>;
        loop {
            let (text, length) = wait
                .receive(response)
                .await
                .and_then(read_output)
                .map_err(|error| format!("{error}. Terminal file: {}", self.path))?;
            let observed = terminal_output(&text, &self.path)?;
            if let Some(age) = observed.running_ms {
                if running_snapshot.is_none_or(|(previous, _)| previous != age) {
                    running_snapshot = Some((age, Instant::now()));
                }
            }
            let elapsed = observed
                .runtime_ms
                .or_else(|| {
                    if observed.completed {
                        return observed.running_ms;
                    }
                    running_snapshot.map(|(age, read_at)| {
                        let projected = age.saturating_add(read_at.elapsed().as_millis() as u64);
                        let Some(start) = observed.started_at_ms else {
                            return projected;
                        };
                        let clock_age = (i128::from(chrono::Utc::now().timestamp_millis())
                            - i128::from(start))
                        .max(0);
                        let drift = clock_age - i128::from(projected);
                        // Client and server clocks may differ. Only use the wall clock
                        // within the same tolerance as the native runtime.
                        if (-1000..=6000).contains(&drift) {
                            projected.max(clock_age as u64)
                        } else {
                            projected
                        }
                    })
                })
                .unwrap_or(wait.started.elapsed().as_millis() as u64);
            let found = self
                .pattern
                .as_ref()
                .and_then(|pattern| pattern.find_iter(observed.body).find(|m| !m.is_empty()))
                .map(|m| bounded_excerpt(m.as_str()));
            if observed.completed {
                return Ok(output::complete(
                    &wait.args.task_id,
                    elapsed,
                    &self.path,
                    length,
                    self.pattern.is_some(),
                    found,
                    observed.exit_code,
                ));
            }
            if found.is_some()
                || wait.started.elapsed() >= Duration::from_millis(u64::from(wait.args.wait_ms))
            {
                return Ok(output::running(
                    &wait.args.task_id,
                    elapsed,
                    &self.path,
                    length,
                    self.pattern.is_some(),
                    found,
                ));
            }
            let remaining = Duration::from_millis(u64::from(wait.args.wait_ms))
                .saturating_sub(wait.started.elapsed());
            tokio::time::sleep(remaining.min(Duration::from_millis(250))).await;
            let (message, next) = wait.read(&self.path).await.map_err(|e| e.to_string())?;
            wait.queue(message).await;
            response = next;
        }
    }
}

pub(super) fn read_output(
    message: pb::exec_client_message::Message,
) -> std::result::Result<(String, u64), String> {
    let pb::exec_client_message::Message::ReadResult(result) = message else {
        return Err("Expected ReadResult from Cursor".into());
    };
    use super::super::text::{js_whitespace, nonblank_or};
    use pb::read_result::Result;
    match result.result {
        Some(Result::Success(value)) => {
            const INCOMPLETE: &str =
                "Terminal output was truncated; cannot determine the complete task state";
            if value.truncated || value.range_applied {
                return Err(INCOMPLETE.into());
            }
            let text = match value.output {
                Some(pb::read_success::Output::Content(text)) => text,
                Some(pb::read_success::Output::Data(data)) => String::from_utf8(data)
                    .map_err(|_| "Terminal output is not UTF-8".to_string())?,
                None => return Err("Cursor did not return terminal file contents".into()),
            };
            if crate::cursor::tools::text::missing_lines(&text, value.total_lines) {
                return Err(INCOMPLETE.into());
            }
            let length = u64::try_from(value.file_size)
                .ok()
                .filter(|n| *n > 0)
                .unwrap_or_else(|| text.encode_utf16().count() as u64);
            Ok((text, length))
        }
        Some(Result::FileNotFound(_)) => Err("No shell found for the requested task_id".into()),
        Some(Result::Rejected(value)) if value.reason.trim_matches(js_whitespace).is_empty() => {
            Err("Terminal read rejected".into())
        }
        Some(Result::Rejected(value)) => Err(format!("Terminal read rejected: {}", value.reason)),
        Some(Result::PermissionDenied(_)) => Err("Terminal read permission denied".into()),
        Some(Result::Error(value)) => Err(nonblank_or(&value.error, "Terminal read failed").into()),
        Some(Result::InvalidFile(value)) => {
            Err(nonblank_or(&value.reason, "Invalid terminal file").into())
        }
        None => Err("Cursor could not read the terminal output".into()),
    }
}

struct Terminal<'a> {
    body: &'a str,
    completed: bool,
    exit_code: Option<i32>,
    runtime_ms: Option<u64>,
    running_ms: Option<u64>,
    started_at_ms: Option<i64>,
}

fn terminal_output<'a>(text: &'a str, path: &str) -> std::result::Result<Terminal<'a>, String> {
    let mut state = Terminal {
        body: text,
        completed: false,
        exit_code: None,
        runtime_ms: None,
        running_ms: None,
        started_at_ms: None,
    };
    static HEADER: OnceLock<Regex> = OnceLock::new();
    let header = HEADER.get_or_init(|| {
        Regex::new(r"(?s)\A\x{feff}?---\r?\n(.*?)\r?\n---(?:\r?\n|\z)")
            .expect("valid terminal header regex")
    });
    let mut status = None;
    if let Some(capture) = header.captures(text) {
        let (full_header, [metadata]) = capture.extract();
        state.body = &text[full_header.len()..];
        for line in metadata.lines() {
            if let Some(value) = line.strip_prefix("status:") {
                status = Some(value.trim());
            }
            if let Some(age) = line.strip_prefix("running_for_ms:") {
                state.running_ms = age
                    .trim()
                    .parse::<u64>()
                    .ok()
                    .filter(|age| *age <= 9_007_199_254_740_991);
            }
            if let Some(start) = line.strip_prefix("started_at:") {
                state.started_at_ms = chrono::DateTime::parse_from_rfc3339(start.trim())
                    .ok()
                    .map(|date| date.timestamp_millis());
            }
        }
    }
    // Cursor appends the footer before changing the header. Until then
    // even a complete-looking exit record can be ordinary process output.
    if status == Some("running") {
        return Ok(state);
    }
    // The header's closing separator cannot also open an exit record.
    let footer = terminal_footer(state.body).filter(|record| {
        // EOF or abort can leave ordinary stdout in place of a footer.
        let (Some("failed" | "aborted"), Some(start)) = (status, state.started_at_ms) else {
            return true;
        };
        record.ended_at_ms.is_some_and(|end| end >= start)
    });
    if let Some(record) = footer {
        state.body = record.body;
        if let Some(code) = record.result.strip_prefix("exit_code:") {
            state.completed = true;
            state.exit_code = code.trim().parse().ok();
            state.runtime_ms = record.elapsed_ms;
        } else if status == Some("failed") && state.started_at_ms.is_some() {
            // Cursor quotes the executor error as a string. Never echo the command or stdout.
            if let Some(detail) = record
                .result
                .strip_prefix("error: ")
                .and_then(|s| serde_json::from_str::<String>(s).ok())
                .filter(|s| super::super::text::nonblank(s).is_some())
            {
                return Err(format!(
                    "Shell task failed without an exit code. Output: {path}\nExecutor error: {}",
                    bounded_excerpt(&detail)
                ));
            }
        }
    }
    // Cursor can also write "exit_code: unknown" after failure or cancellation.
    // Only a numeric exit code gives a failed command a usable result.
    if state.exit_code.is_none() {
        match status {
            Some(end @ ("failed" | "aborted")) => {
                return Err(format!(
                    "Shell task {end} without an exit code. Output: {path}"
                ));
            }
            Some("succeeded") => state.completed = true,
            _ => {}
        }
    }
    Ok(state)
}

struct Footer<'a> {
    body: &'a str,
    result: &'a str,
    elapsed_ms: Option<u64>,
    ended_at_ms: Option<i64>,
}

fn terminal_footer(text: &str) -> Option<Footer<'_>> {
    let text = text.trim_end().strip_suffix("\n---")?;
    // Empty stdout can put the footer at the very start of the body.
    let (prefix, tail) = text
        .rsplit_once("\n---")
        .or_else(|| text.strip_prefix("---").map(|tail| ("", tail)))?;
    let footer = tail
        .strip_prefix("\r\n")
        .or_else(|| tail.strip_prefix('\n'))?;
    // The writer emits exactly one result, optional elapsed time, then the end time.
    // Mixed results or extra lines can be process output, not an exit event.
    let mut lines = footer
        .strip_suffix('\r')
        .unwrap_or(footer)
        .lines()
        .peekable();
    let result = lines.next()?;
    let elapsed_ms = match lines.next_if(|line| line.starts_with("elapsed_ms:")) {
        Some(line) => Some(line.strip_prefix("elapsed_ms:")?.trim().parse().ok()?),
        None => None,
    };
    let ended_at_ms = match lines.next() {
        Some(line) => Some(
            chrono::DateTime::parse_from_rfc3339(line.strip_prefix("ended_at:")?.trim())
                .ok()?
                .timestamp_millis(),
        ),
        None => None,
    };
    lines.next().is_none().then_some(Footer {
        body: prefix.strip_suffix('\r').unwrap_or(prefix),
        result,
        elapsed_ms,
        ended_at_ms,
    })
}

fn bounded_excerpt(value: &str) -> String {
    if value.chars().take(1001).count() <= 1000 {
        return value.into();
    }
    let head = value.chars().take(500).collect::<String>();
    let mut tail = value.chars().rev().take(499).collect::<Vec<_>>();
    tail.reverse();
    format!("{head}…{}", tail.into_iter().collect::<String>())
}
