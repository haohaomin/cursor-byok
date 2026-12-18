// ECMAScript WhiteSpace + LineTerminator, shared by trim() and /\s/.
pub(super) fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

// Count a possible empty final line. Some clients omit it from total_lines.
pub(super) fn missing_lines(text: &str, reported: i32) -> bool {
    reported > 1
        && text
            .match_indices(['\r', '\n'])
            .filter(|(i, _)| !text[*i..].starts_with("\r\n"))
            .count()
            + 1
            < reported as usize
}
