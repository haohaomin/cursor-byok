//! Bounded Shell previews. Live deltas and reconnect history are sent separately.
use sha2::{Digest, Sha256};
use std::ops::Range;

use super::text::{js_whitespace, nonblank};

pub(super) const SHELL_STREAM_LIMIT: usize = 16 * 1024;
pub(super) const SHELL_INTERLEAVED_LIMIT: usize = 32 * 1024;

#[derive(Default)]
pub(super) struct ShellOutput {
    stdout: Preview,
    stderr: Preview,
    combined: Preview,
    stdout_span: Range<usize>,
    stderr_span: Range<usize>,
}

impl ShellOutput {
    pub(super) fn append(&mut self, stdout: bool, data: &str) {
        if data.is_empty() {
            return;
        }
        let (stream, span) = if stdout {
            (&mut self.stdout, &mut self.stdout_span)
        } else {
            (&mut self.stderr, &mut self.stderr_span)
        };
        // Blank progress lines in a visible window do not mean the stream's
        // diagnostic is visible. Keep original offsets for both edges.
        let body = data.trim_start_matches(js_whitespace);
        if !body.is_empty() {
            let start = self.combined.bytes + data.len() - body.len();
            if Range::is_empty(span) {
                span.start = start;
            }
            span.end = start + body.trim_end_matches(js_whitespace).len();
        }
        stream.append(data, SHELL_STREAM_LIMIT);
        self.combined.append(data, SHELL_INTERLEAVED_LIMIT);
    }

    pub(super) fn matches(&self, out: &str, err: &str) -> bool {
        self.combined.bytes > 0 && self.stdout.matches(out) && self.stderr.matches(err)
    }

    pub(super) fn repeats_long_output(&self, text: &str) -> bool {
        text.len() > SHELL_INTERLEAVED_LIMIT && self.combined.matches(text)
    }

    pub(super) fn append_error(self, error: &mut String) {
        if self.combined.text.is_empty() {
            return;
        }
        error.push_str("\n\nPartial output:\n");
        let offset = error.len();
        let original = offset + self.combined.bytes;
        error.push_str(&self.combined.text);
        if original <= SHELL_INTERLEAVED_LIMIT {
            return;
        }
        // The failure description counts toward the preview limit. Measure
        // each stream against the same prefixed text as the truncation notice.
        let shift = |span: Range<usize>| offset + span.start..offset + span.end;
        let stdout = self.stdout.finish("Shell stdout", SHELL_STREAM_LIMIT, &[]);
        let stderr = self.stderr.finish("Shell stderr", SHELL_STREAM_LIMIT, &[]);
        *error = preview(
            "Shell error",
            error,
            original,
            SHELL_INTERLEAVED_LIMIT,
            self.combined.skipped_padding(SHELL_INTERLEAVED_LIMIT),
            &[
                ("stdout", shift(self.stdout_span), &stdout),
                ("stderr", shift(self.stderr_span), &stderr),
            ],
        );
    }

    pub(super) fn finish(self) -> (String, String, String) {
        let stdout = self.stdout.finish("Shell stdout", SHELL_STREAM_LIMIT, &[]);
        let stderr = self.stderr.finish("Shell stderr", SHELL_STREAM_LIMIT, &[]);
        let combined = self.combined.finish(
            "Shell interleaved output",
            SHELL_INTERLEAVED_LIMIT,
            &[
                ("stdout", self.stdout_span, &stdout),
                ("stderr", self.stderr_span, &stderr),
            ],
        );
        (stdout, stderr, combined)
    }
}

#[derive(Default)]
struct Preview {
    text: String,
    bytes: usize,
    leading: usize,
    digest: Option<Box<Sha256>>,
}

impl Preview {
    // A final receipt can repeat either stream or their interleaved output.
    // Check the discarded middle too, without retaining an unbounded log.
    fn append(&mut self, data: &str, limit: usize) {
        if self.bytes + data.len() > limit {
            self.digest
                .get_or_insert_with(|| Box::new(Sha256::new_with_prefix(&self.text)))
                .update(data);
        }
        self.push(data, limit);
    }

    fn matches(&self, text: &str) -> bool {
        if text.is_empty() {
            return true;
        }
        if text.len() != self.bytes {
            return false;
        }
        match self.digest.as_deref() {
            Some(digest) => digest.clone().finalize() == Sha256::digest(text),
            None => self.text == text,
        }
    }

    fn skipped_padding(&self, limit: usize) -> usize {
        if self.bytes > limit && self.leading >= limit / 4 {
            self.leading
        } else {
            0
        }
    }

    fn push(&mut self, mut data: &str, limit: usize) {
        let previous = self.bytes;
        if previous == self.leading {
            self.leading += data.len() - data.trim_start_matches(js_whitespace).len();
        }
        self.bytes += data.len();
        // Keep small results verbatim. On overflow, don't let progress lines
        // consume the leading window before the first printable character.
        if self.skipped_padding(limit) > 0 {
            if previous <= limit {
                self.text.drain(..self.leading.min(previous));
            }
            data = &data[self.leading.saturating_sub(previous)..];
        }
        // Keep half a window at each end, including space for the notice. Compact in batches so
        // single-character events don't move the entire suffix each time.
        if data.len() > limit {
            self.text.truncate(self.text.floor_char_boundary(limit / 2));
            let needed = limit / 2 - self.text.len();
            self.text
                .push_str(&data[..data.floor_char_boundary(needed)]);
            self.text
                .push_str(&data[data.ceil_char_boundary(data.len() - limit / 2)..]);
        } else {
            self.text.push_str(data);
            if self.text.len() > 2 * limit {
                let start = self.text.floor_char_boundary(limit / 2);
                let end = self.text.ceil_char_boundary(self.text.len() - limit / 2);
                self.text.drain(start..end);
            }
        }
    }

    fn finish(self, name: &str, limit: usize, streams: &[(&str, Range<usize>, &str)]) -> String {
        if self.bytes <= limit {
            self.text
        } else {
            preview(
                name,
                &self.text,
                self.bytes,
                limit,
                self.skipped_padding(limit),
                streams,
            )
        }
    }
}

pub(super) fn truncate_edges(name: &str, text: &str, limit: usize) -> String {
    let mut value = Preview::default();
    value.push(text, limit);
    value.finish(name, limit, &[])
}

// Direct replies have no event offsets. Locate a stream in the final combined
// text before adding a truncation notice, then reuse only its bounded preview.
pub(super) fn bound_shell_streams(
    combined: Option<&mut String>,
    stdout: &mut String,
    stderr: &mut String,
) {
    let combined = combined.filter(|s| s.len() > SHELL_INTERLEAVED_LIMIT && nonblank(s).is_some());
    let mut streams = Vec::new();
    for (name, stream) in [("stdout", stdout), ("stderr", stderr)] {
        let span = combined.as_ref().and_then(|text| {
            let body = nonblank(stream)?.trim_matches(js_whitespace);
            let start = text.find(body)?;
            let end = text.rfind(body)? + body.len();
            Some(start..end)
        });
        if stream.len() > SHELL_STREAM_LIMIT {
            *stream = truncate_edges(&format!("Shell {name}"), stream, SHELL_STREAM_LIMIT);
        }
        if let Some(span) = span {
            streams.push((name, span, stream.trim_matches(js_whitespace)));
        }
    }
    if let Some(text) = combined {
        let mut preview = Preview::default();
        preview.push(text, SHELL_INTERLEAVED_LIMIT);
        *text = preview.finish(
            "Shell interleaved output",
            SHELL_INTERLEAVED_LIMIT,
            &streams,
        );
    }
}

fn preview(
    tool_name: &str,
    content: &str,
    original: usize,
    limit: usize,
    padding: usize,
    streams: &[(&str, Range<usize>, &str)],
) -> String {
    if content.is_empty() {
        return String::new();
    }
    if original <= limit {
        return content.to_string();
    }
    let omitted = if padding > 0 {
        "skipped padding"
    } else {
        "omitted middle"
    };
    let notice = |shown| {
        format!(
            "\n\n[truncated: {tool_name} result exceeded {limit} bytes; \
             {omitted}; showing {shown} of {original} bytes]\n\n"
        )
    };
    let available = limit.saturating_sub(notice(limit).len());
    let (mut head, mut tail) = if content.len() <= available {
        (content, "")
    } else {
        let head = &content[..content.floor_char_boundary(available / 2)];
        let start = content.len() - (available - head.len());
        (head, &content[content.ceil_char_boundary(start)..])
    };
    // Cursor renders the combined preview instead of the individual streams.
    // A short stream can straddle the cut. Replace its fragment with the
    // complete text only when the original span is one contiguous stream.
    let gap = padding + head.len()..original - tail.len();
    for (name, span, text) in streams {
        if span.end <= gap.start || span.start >= gap.end || nonblank(text).is_none() {
            continue;
        }
        if span.start < gap.start || span.end > gap.end {
            if span.len() != text.trim_matches(js_whitespace).len() {
                continue;
            }
            head = &head[..head.len().min(span.start.saturating_sub(padding))];
            tail = &tail[span.end.saturating_sub(gap.end)..];
        }
        let middle = format!(
            "\n\n[truncated: {tool_name} result exceeded {limit} bytes; \
             {original} bytes total; {name} preview]\n{text}\n[resuming output]\n\n"
        );
        let edge = (limit - middle.len()) / 2;
        head = &head[..head.floor_char_boundary(edge)];
        tail = &tail[tail.ceil_char_boundary(tail.len().saturating_sub(edge))..];
        return format!("{head}{middle}{tail}");
    }
    if padding > 0 {
        head = head.trim_end_matches(js_whitespace);
        tail = tail.trim_end_matches(js_whitespace);
    }
    let marker = notice(head.len() + tail.len());
    format!("{head}{marker}{tail}")
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_direct_diagnostic_already_visible_at_either_edge_is_not_repeated() {
        let log = "中🙂".repeat(3600);
        let diagnostic = "状态异常";
        for (first, last) in [(diagnostic, ""), ("", diagnostic)] {
            let mut preview = format!("{first}{log}{diagnostic}{log}{last}");
            bound_shell_streams(
                Some(&mut preview),
                &mut String::new(),
                &mut diagnostic.into(),
            );
            assert_eq!(preview.matches(diagnostic).count(), 1);
            assert!(!preview.contains("stderr preview"));
        }
    }

    #[test]
    fn a_stream_omitted_only_by_the_truncation_notice_is_still_visible() {
        let edge = "x".repeat(SHELL_INTERLEAVED_LIMIT / 2 - 20);
        for padding in ["", &"\n".repeat(40000)] {
            let mut out = ShellOutput::default();
            out.append(true, padding);
            out.append(true, &edge);
            out.append(false, "诊断");
            out.append(false, "🙂");
            out.append(true, &edge);
            out.append(true, &"x".repeat(128));
            let (_, _, combined) = out.finish();
            assert_eq!(combined.matches("诊断🙂").count(), 1);
            assert!(combined.len() <= SHELL_INTERLEAVED_LIMIT);
        }
    }

    #[test]
    fn blank_edges_do_not_count_as_a_visible_stream() {
        for stdout in [true, false] {
            for (start, end) in [("\u{feff}　\r\n", ""), ("", "\r\n"), ("\t", "\n")] {
                let output = || {
                    let mut out = ShellOutput::default();
                    out.append(stdout, start);
                    out.append(!stdout, &"a".repeat(40000));
                    out.append(stdout, " 中文诊断🙂\n");
                    out.append(!stdout, &"b".repeat(40000));
                    out.append(stdout, end);
                    out
                };
                let mut error = "连接已断开".to_owned();
                output().append_error(&mut error);
                for preview in [output().finish().2, error] {
                    assert_eq!(preview.matches("中文诊断🙂").count(), 1);
                    assert!(preview.len() <= SHELL_INTERLEAVED_LIMIT);
                }
            }
        }
    }

    #[test]
    fn a_stream_already_in_the_prefix_is_not_repeated_in_the_gap() {
        let mut out = ShellOutput::default();
        out.append(false, "警告");
        out.append(true, &"a".repeat(40000));
        out.append(false, "诊断");
        out.append(true, &"b".repeat(40000));
        let (_, _, combined) = out.finish();
        assert_eq!(combined.matches("警告").count(), 1);
        assert!(!combined.contains("stderr preview"));
    }

    #[test]
    fn blank_progress_lines_do_not_hide_the_only_visible_shell_output() {
        let gap = "\n".repeat(44_000);
        let value = format!("{{\"body\":\"{}\"}}\n", "中文🙂".repeat(280));
        let all = format!("{gap}{value}{gap}");
        for size in [1, 8192, 32_768, all.len()] {
            let mut output = ShellOutput::default();
            let mut rest = all.as_str();
            while !rest.is_empty() {
                let (chunk, next) = rest.split_at(rest.ceil_char_boundary(size));
                output.append(true, chunk);
                rest = next;
            }
            assert!(output.matches(&all, ""));
            assert!(output.repeats_long_output(&all));
            let (stream, _, combined) = output.finish();
            for (text, name, limit) in [
                (stream, "Shell stdout", SHELL_STREAM_LIMIT),
                (
                    combined,
                    "Shell interleaved output",
                    SHELL_INTERLEAVED_LIMIT,
                ),
            ] {
                assert_eq!(text.matches(&value).count(), 1, "chunk size {size}");
                assert_eq!(text, truncate_edges(name, &all, limit));
                assert!(text.len() <= value.len() + 180);
                assert!(text.contains(&format!("of {} bytes]", all.len())));
            }
        }
    }

    #[test]
    fn short_whitespace_is_literal_and_an_overflowing_blank_stream_stays_blank() {
        let blank = "\u{feff}　\r\n".repeat(2048);
        let mut output = ShellOutput::default();
        output.append(true, &blank);
        output.append(false, &blank);
        assert_eq!(output.stdout.text, blank);
        assert_eq!(output.combined.text, blank.repeat(2));
        output.append(true, " ");
        output.append(false, "\n");
        assert!(output.matches(&format!("{blank} "), &format!("{blank}\n")));
        assert_eq!(
            output.finish(),
            (String::new(), String::new(), String::new())
        );
    }

    #[test]
    fn streamed_unicode_matches_direct_output_across_chunk_sizes() {
        let data = (0..24000).map(|i| format!("{i}中🙂")).collect::<String>();
        for size in [4, 127, 8192, 16384, 16385, 32768, 32775, data.len()] {
            let mut output = ShellOutput::default();
            let mut out = String::new();
            let mut err = String::new();
            let mut remaining = data.as_str();
            let mut stdout = true;
            while !remaining.is_empty() {
                let (chunk, rest) = remaining.split_at(remaining.floor_char_boundary(size));
                output.append(stdout, chunk);
                if stdout {
                    out.push_str(chunk)
                } else {
                    err.push_str(chunk)
                }
                remaining = rest;
                stdout = !stdout;
                assert!(output.stdout.text.len() <= 2 * SHELL_STREAM_LIMIT);
                assert!(output.stderr.text.len() <= 2 * SHELL_STREAM_LIMIT);
                assert!(output.combined.text.len() <= 2 * SHELL_INTERLEAVED_LIMIT);
            }
            assert!(output.matches(&out, &err));
            assert!(output.repeats_long_output(&data));
            let (a, b, all) = output.finish();
            assert_eq!(a, truncate_edges("Shell stdout", &out, SHELL_STREAM_LIMIT));
            assert_eq!(b, truncate_edges("Shell stderr", &err, SHELL_STREAM_LIMIT));
            assert_eq!(
                all,
                truncate_edges("Shell interleaved output", &data, SHELL_INTERLEAVED_LIMIT)
            );
        }
    }

    #[test]
    fn partial_error_keeps_the_stream_hidden_between_two_long_logs() {
        let diagnostic = "中文诊断🙂";
        for stdout in [true, false] {
            for padding in ["", &"　\n".repeat(10000)] {
                let mut output = ShellOutput::default();
                output.append(stdout, padding);
                output.append(stdout, &"a".repeat(40000));
                output.append(!stdout, diagnostic);
                output.append(stdout, &"b".repeat(40000));
                let mut error = "连接已断开".to_string();
                output.append_error(&mut error);
                assert_eq!(error.matches(diagnostic).count(), 1);
                assert!(error.starts_with("连接已断开\n\nPartial output:\na"));
                assert!(error.ends_with('b'));
                assert!(error.len() <= SHELL_INTERLEAVED_LIMIT);
            }
        }
    }

    #[test]
    fn long_failure_uses_one_notice_with_original_byte_count_and_last_diagnostic() {
        let mut output = ShellOutput::default();
        let mut error = "lost transport".to_string();
        let chunk = "消息🙂".repeat(20000);
        output.append(true, &chunk);
        output.append(false, "末尾");
        output.append_error(&mut error);
        assert_eq!(
            error,
            truncate_edges(
                "Shell error",
                &format!("lost transport\n\nPartial output:\n{chunk}末尾"),
                SHELL_INTERLEAVED_LIMIT
            )
        );
    }
}
