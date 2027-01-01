//! Keep the file sink's span-field formatting independent of the console.

use std::fmt;
use tracing::Subscriber;
use tracing_subscriber::{
    field::RecordFields,
    fmt::{
        self as tracing_fmt,
        format::{DefaultFields, Writer},
        FormatFields,
    },
    registry::LookupSpan,
};

// The fmt layer caches formatted span fields by the field formatter's Rust
// type. A separate type prevents the file sink from reusing the console's ANSI
// styling while retaining the library's standard field formatting.
pub(super) struct FileLogFields(DefaultFields);

impl<'writer> FormatFields<'writer> for FileLogFields {
    fn format_fields<R: RecordFields>(&self, writer: Writer<'writer>, fields: R) -> fmt::Result {
        self.0.format_fields(writer, fields)
    }
}

pub(super) fn plain_file_layer<S>() -> tracing_fmt::Layer<S, FileLogFields>
where
    S: Subscriber + for<'lookup> LookupSpan<'lookup>,
{
    tracing_fmt::layer()
        .fmt_fields(FileLogFields(DefaultFields::new()))
        .with_ansi(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{self, Write},
        sync::{Arc, Mutex},
    };
    use tracing_subscriber::{layer::SubscriberExt, EnvFilter};

    #[derive(Clone, Default)]
    struct MemoryWriter(Arc<Mutex<Vec<u8>>>);

    impl Write for MemoryWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl MemoryWriter {
        fn text(&self) -> String {
            String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
        }
    }

    fn dual(color: Option<bool>, emit: fn()) -> (String, String) {
        let console = MemoryWriter::default();
        let file = MemoryWriter::default();
        let c = console.clone();
        let f = file.clone();
        let layer = tracing_fmt::layer()
            .without_time()
            .with_writer(move || c.clone());
        let layer = match color {
            Some(value) => layer.with_ansi(value),
            None => layer,
        };
        let subscriber = tracing_subscriber::registry()
            .with(EnvFilter::new("info"))
            .with(layer)
            .with(
                plain_file_layer()
                    .without_time()
                    .with_writer(move || f.clone()),
            );
        tracing::subscriber::with_default(subscriber, emit);
        (console.text(), file.text())
    }

    fn single(color: Option<bool>, emit: fn()) -> String {
        let sink = MemoryWriter::default();
        let output = sink.clone();
        let layer = tracing_fmt::layer()
            .without_time()
            .with_writer(move || output.clone());
        let layer = match color {
            Some(value) => layer.with_ansi(value),
            None => layer,
        };
        let subscriber = tracing_subscriber::registry()
            .with(EnvFilter::new("info"))
            .with(layer);
        tracing::subscriber::with_default(subscriber, emit);
        sink.text()
    }

    fn static_events() {
        tracing::debug!("filtered control");
        tracing::info!("outside span");
        let span = tracing::info_span!("render_cards", job = 7, label = "demo");
        let _entered = span.enter();
        tracing::info!(phase = 2, count = 3, "inside span");
    }

    fn late_events() {
        let span = tracing::info_span!("render_cards", job = 7, late_item = tracing::field::Empty);
        let _entered = span.enter();
        tracing::info!("before record");
        span.record("late_item", 9_i64);
        tracing::info!("after record");
    }

    fn nested_events() {
        tracing::info!("outside span");
        let outer = tracing::info_span!(
            "ordinary_outer",
            batch_count = 7,
            late_count_field = tracing::field::Empty
        );
        let _outer = outer.enter();
        outer.record("late_count_field", 1u64);
        let inner = tracing::warn_span!("ordinary_inner", item_count = 3);
        let _inner = inner.enter();
        tracing::info!("ordinary info");
        tracing::warn!("ordinary warn");
        tracing::error!("ordinary error");
    }

    fn assert_independent(color: Option<bool>, emit: fn(), messages: &[&str]) -> String {
        let (console, file) = dual(color, emit);
        let expected_console = single(color, emit);
        let expected_file = single(Some(false), emit);
        for output in [&console, &file] {
            assert_eq!(output.lines().count(), messages.len());
            for message in messages {
                assert!(output.contains(message));
            }
            assert!(!output.contains("filtered control"));
        }
        assert!(!file.as_bytes().contains(&0x1b));
        if color == Some(true) {
            assert!(console.as_bytes().contains(&0x1b));
        }
        assert_eq!(
            file, expected_file,
            "file retains complete standard plain fields"
        );
        assert_eq!(
            console, expected_console,
            "console retains standard native styling"
        );
        file
    }

    #[test]
    fn file_span_fields_are_plain_and_console_styling_is_unchanged() {
        for color in [Some(true), Some(false), None] {
            let file = assert_independent(color, static_events, &["outside span", "inside span"]);
            for field in ["job=7", "label=\"demo\"", "phase=2", "count=3"] {
                assert!(file.contains(field));
            }
        }
    }

    #[test]
    fn a_late_span_field_is_written_once_per_sink() {
        for color in [Some(true), Some(false), None] {
            let file = assert_independent(color, late_events, &["before record", "after record"]);
            let mut lines = file.lines();
            assert!(!lines.next().unwrap().contains("late_item="));
            assert_eq!(lines.next().unwrap().matches("late_item=9").count(), 1);
        }
    }

    #[test]
    fn nested_spans_and_levels_preserve_all_ordinary_fields() {
        for color in [Some(true), Some(false), None] {
            let file = assert_independent(
                color,
                nested_events,
                &[
                    "outside span",
                    "ordinary info",
                    "ordinary warn",
                    "ordinary error",
                ],
            );
            for line in file.lines().skip(1) {
                for field in ["batch_count=7", "item_count=3", "late_count_field=1"] {
                    assert_eq!(line.matches(field).count(), 1);
                }
            }
        }
    }

    #[test]
    fn non_blocking_file_writer_preserves_plain_fields() {
        let console = MemoryWriter::default();
        let file = MemoryWriter::default();
        let c = console.clone();
        let (writer, guard) = tracing_appender::non_blocking(file.clone());
        let subscriber = tracing_subscriber::registry()
            .with(EnvFilter::new("info"))
            .with(
                tracing_fmt::layer()
                    .without_time()
                    .with_ansi(true)
                    .with_writer(move || c.clone()),
            )
            .with(plain_file_layer().without_time().with_writer(writer));
        tracing::subscriber::with_default(subscriber, nested_events);
        drop(guard);
        assert_eq!(file.text(), single(Some(false), nested_events));
        assert_eq!(console.text(), single(Some(true), nested_events));
    }

    #[test]
    fn daily_log_files_keep_run_and_conversation_ids_searchable() {
        use tracing_appender::rolling::{RollingFileAppender, Rotation};

        let dir = tempfile::tempdir().unwrap();
        let appender = RollingFileAppender::builder()
            .rotation(Rotation::DAILY)
            .filename_prefix(super::super::LOG_FILE_PREFIX)
            .filename_suffix(super::super::LOG_FILE_SUFFIX)
            .max_log_files(super::super::RETAINED_LOG_FILES)
            .build(dir.path())
            .unwrap();
        let (writer, guard) = tracing_appender::non_blocking(appender);
        let subscriber = tracing_subscriber::registry()
            .with(tracing_fmt::layer().with_ansi(true).with_writer(io::sink))
            .with(plain_file_layer().with_writer(writer));
        tracing::subscriber::with_default(subscriber, || {
            let run = tracing::info_span!("run", run_id = %"test-run", conversation_id = %"test-chat", phase = tracing::field::Empty);
            let _entered = run.enter();
            run.record("phase", "ready");
            tracing::info!("started");
        });
        drop(guard);
        let text = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect::<String>();
        assert!(!text.contains('\x1b'), "{text:?}");
        for field in [
            "run_id=test-run",
            "conversation_id=test-chat",
            "phase=\"ready\"",
        ] {
            assert_eq!(text.matches(field).count(), 1, "{text:?}");
        }
    }
}
