pub(in crate::cursor) fn js_whitespace(c: char) -> bool {
    crate::model::TOOL_WHITESPACE.contains(c)
}

// Proto strings default to empty. Preserve client text verbatim when present.
pub(in crate::cursor) fn nonblank(text: &str) -> Option<&str> {
    (!text.trim_matches(js_whitespace).is_empty()).then_some(text)
}

pub(super) fn nonblank_or<'a>(text: &'a str, default: &'a str) -> &'a str {
    nonblank(text).unwrap_or(default)
}

// Include the entire separator so slicing never leaves a stray CR at the end.
pub(super) fn line_breaks(text: &str) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
    text.match_indices(['\r', '\n']).filter_map(|(i, ch)| {
        if ch == "\n" && text[..i].ends_with('\r') {
            return None;
        }
        let width = if text[i..].starts_with("\r\n") { 2 } else { 1 };
        Some(i..i + width)
    })
}

// Count a possible empty final line. Some clients omit it from total_lines.
pub(super) fn missing_lines(text: &str, reported: i32) -> bool {
    reported > 1 && line_breaks(text).count() + 1 < reported as usize
}
