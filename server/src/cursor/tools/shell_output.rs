//! Bounded Shell previews. Live deltas and reconnect history are sent separately.
use sha2::{Digest, Sha256};

pub(super) const SHELL_STREAM_LIMIT: usize = 16 * 1024;
pub(super) const SHELL_INTERLEAVED_LIMIT: usize = 32 * 1024;

#[derive(Default)]
pub(super) struct ShellOutput {
    stdout: Preview,
    stderr: Preview,
    combined: Preview,
}

impl ShellOutput {
    pub(super) fn append(&mut self, stdout: bool, data: &str) {
        let stream = if stdout {
            &mut self.stdout
        } else {
            &mut self.stderr
        };
        // A direct reply can repeat one complete stream and omit the other.
        // Compare even the discarded middle without retaining unbounded output.
        if stream.bytes + data.len() > SHELL_STREAM_LIMIT {
            stream
                .digest
                .get_or_insert_with(|| Box::new(Sha256::new_with_prefix(&stream.text)))
                .update(data);
        }
        stream.push(data, SHELL_STREAM_LIMIT);
        self.combined.push(data, SHELL_INTERLEAVED_LIMIT);
    }

    pub(super) fn matches(&self, out: &str, err: &str) -> bool {
        self.combined.bytes > 0 && self.stdout.matches(out) && self.stderr.matches(err)
    }

    pub(super) fn append_error(self, error: &mut String) {
        if self.combined.bytes == 0 {
            return;
        }
        error.push_str("\n\nPartial output:\n");
        let original = error.len() + self.combined.bytes;
        error.push_str(&self.combined.text);
        *error = preview("Shell error", error, original, SHELL_INTERLEAVED_LIMIT);
    }

    pub(super) fn finish(self) -> (String, String, String) {
        (
            self.stdout.finish("Shell stdout", SHELL_STREAM_LIMIT),
            self.stderr.finish("Shell stderr", SHELL_STREAM_LIMIT),
            self.combined
                .finish("Shell interleaved output", SHELL_INTERLEAVED_LIMIT),
        )
    }
}

#[derive(Default)]
struct Preview {
    text: String,
    bytes: usize,
    digest: Option<Box<Sha256>>,
}

impl Preview {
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

    fn push(&mut self, data: &str, limit: usize) {
        self.bytes += data.len();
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

    fn finish(self, name: &str, limit: usize) -> String {
        if self.bytes <= limit {
            self.text
        } else {
            preview(name, &self.text, self.bytes, limit)
        }
    }
}

pub(super) fn truncate_edges(name: &str, text: &str, limit: usize) -> String {
    preview(name, text, text.len(), limit)
}

fn preview(tool_name: &str, content: &str, original: usize, limit: usize) -> String {
    if original <= limit {
        return content.to_string();
    }
    let mut shown = limit;
    loop {
        let notice = format!(
            "\n\n[truncated: {tool_name} result exceeded {limit} bytes; omitted middle; showing {shown} of {original} bytes]\n\n"
        );
        let available = limit.saturating_sub(notice.len());
        let head = &content[..content.floor_char_boundary(available / 2)];
        let start = content.len().saturating_sub(available - head.len());
        let tail = &content[content.ceil_char_boundary(start)..];
        let next_shown = head.len().saturating_add(tail.len());
        if next_shown == shown {
            return format!("{head}{notice}{tail}");
        }
        shown = next_shown;
    }
}
#[cfg(test)]
mod tests {
    use super::*;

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
