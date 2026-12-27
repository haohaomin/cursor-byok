//! Line counts and unified previews for completed edits.
use std::{borrow::Cow, collections::HashMap};

use similar::{
    algorithms::{Capture, DiffHook, Replace},
    group_diff_ops,
    udiff::UnifiedDiffHunk,
    DiffOp, DiffTag, TextDiff,
};

pub(super) fn summary(before: &str, after: &str, limit: usize) -> (i32, i32, String) {
    let diff = TextDiff::from_lines(before, after);
    let mut ops = Cow::Borrowed(diff.ops());
    let mut shared = shared_lines(&ops);
    // Similar's Myers preflight (both sides >= 512 lines) can discard
    // repeated lines like braces in large rewrites. Prefer the ordered
    // matches only when they preserve more lines than the regular diff.
    if diff.old_len().min(diff.new_len()) - shared >= 512 {
        let ordered = ordered_matches(&diff);
        let matches = shared_lines(&ordered);
        if matches > shared {
            ops = Cow::Owned(ordered);
            shared = matches;
        }
    }
    let added = diff.new_len() - shared;
    let removed = diff.old_len() - shared;
    (added as i32, removed as i32, preview(&diff, ops, limit))
}

fn shared_lines(ops: &[DiffOp]) -> usize {
    ops.iter()
        .filter(|op| op.tag() == DiffTag::Equal)
        .map(|op| op.old_range().len())
        .sum()
}

// The last occurrence tells us when it is safe to scan for a match.
// Each cursor advances at most once per line, even for repeated blanks.
fn ordered_matches(diff: &TextDiff<'_, '_, str>) -> Vec<DiffOp> {
    let last: HashMap<_, _> = diff
        .iter_new_slices()
        .enumerate()
        .map(|(i, line)| (line, i))
        .collect();
    let mut out = Replace::new(Capture::new());
    let mut next = 0;
    for (i, line) in diff.iter_old_slices().enumerate() {
        if last.get(line).is_none_or(|end| *end < next) {
            out.delete(i, 1, next).unwrap();
            continue;
        }
        let start = next;
        while diff.new_slice(next) != Some(line) {
            next += 1;
        }
        if next > start {
            out.insert(i, start, next - start).unwrap();
        }
        out.equal(i, next, 1).unwrap();
        next += 1;
    }
    if next < diff.new_len() {
        out.insert(diff.old_len(), next, diff.new_len() - next)
            .unwrap();
    }
    out.finish().unwrap();
    out.into_inner().into_ops()
}

fn preview(diff: &TextDiff<'_, '_, str>, ops: Cow<'_, [DiffOp]>, limit: usize) -> String {
    // A single unchanged line can crowd every change out of the card. Let
    // similar recalculate hunk positions before cutting any changed text.
    let mut bytes = vec![0; limit];
    let mut remaining = bytes.as_mut_slice();
    if group_diff_ops(ops.to_vec(), 3).into_iter().all(|group| {
        UnifiedDiffHunk::new(group, diff, true)
            .to_writer(&mut remaining)
            .is_ok()
    }) {
        let used = limit - remaining.len();
        bytes.truncate(used);
        return String::from_utf8(bytes).expect("diff of UTF-8 lines");
    }
    let mut compact = String::new();
    for group in group_diff_ops(ops.into_owned(), 0) {
        use std::fmt::Write;
        let start = compact.len();
        write!(compact, "{}", UnifiedDiffHunk::new(group, diff, true)).unwrap();
        if compact.len() <= limit {
            continue;
        }
        // Keep completed hunks verbatim. The overflowing hunk can list a
        // whole file's worth of deletions before its first addition.
        if let Some(part) = replacement_preview(&compact[start..], limit - start) {
            compact.truncate(start);
            compact.push_str(&part);
            return compact;
        }
        return excerpt(&compact, limit).into_owned();
    }
    compact
}

const TRUNCATED: &str = " [truncated]";

fn replacement_preview(hunk: &str, limit: usize) -> Option<String> {
    let (removed, new) = hunk.split_once("\n+")?;
    let (header, old) = removed.split_once("\n-")?;
    // Both sides can begin with the same very long line. Keep the first
    // changed character in view, including when it ends a UTF-8 sequence.
    let common = old
        .bytes()
        .zip(new.bytes())
        .take_while(|(a, b)| a == b)
        .count();
    let start = old.floor_char_boundary(common.saturating_sub(limit / 8));
    let mark = if start == 0 { "" } else { "[truncated] " };
    let (old, new) = (&old[start..], &new[start..]);
    let budget = limit.checked_sub(header.len() + 4 + mark.len() * 2)?;
    // There must be space on each side for the first differing character
    // and its truncation marker. Otherwise use the ordinary bounded excerpt.
    if budget / 2 < common - start + char::MAX.len_utf8() + TRUNCATED.len() {
        return None;
    }
    let left = old
        .len()
        .min((budget / 2).max(budget.saturating_sub(new.len())));
    Some(format!(
        "{header}\n-{mark}{}\n+{mark}{}",
        excerpt(old, left),
        excerpt(new, budget - left)
    ))
}

fn excerpt(text: &str, limit: usize) -> Cow<'_, str> {
    if text.len() <= limit {
        return Cow::Borrowed(text);
    }
    let end = text.floor_char_boundary(limit - TRUNCATED.len());
    Cow::Owned(format!("{}{TRUNCATED}", text[..end].trim_end_matches('\n')))
}

#[cfg(test)]
mod tests {
    #[test]
    fn repeated_lines_remain_shared_after_scattered_insertions() {
        let mut before = String::new();
        let mut after = String::new();
        for i in 0..8_001 {
            if i % 6 == 2 {
                before.push_str("}\n");
                after.push_str("}\n");
            } else {
                before.push_str(&format!("old-{i}\n"));
                after.push_str(&format!("new-{i}\n"));
            }
            if i % 10 == 0 {
                after.push_str("extra\n");
            }
        }
        let (added, removed, _) = super::summary(&before, &after, 4096);
        // 1,334 unchanged braces and 801 inserted lines.
        assert_eq!((added, removed), (7_468, 6_667));
    }

    #[test]
    fn patch_preview_keeps_both_sides_of_long_unicode_replacements() {
        for (old, new) in [(1, 2000), (2000, 1), (2000, 2000)] {
            let before = format!("{}\n", "旧".repeat(old));
            let after = format!("{}\n", "新".repeat(new));
            let (_, _, text) = super::summary(&before, &after, 4096);
            assert!(text.len() <= 4096);
            assert!(text.starts_with("@@ -1 +1 @@\n-旧") && text.contains("\n+新"));
            assert_eq!(
                text.matches("[truncated]").count(),
                usize::from(old > 1) + usize::from(new > 1)
            );
        }
    }

    #[test]
    fn a_later_oversized_replacement_still_shows_both_changed_values() {
        let common = "共有🙂".repeat(5000);
        let file = |label, value| format!("{label}\nunchanged\n{common}{value}{common}\n");
        for limit in [4096, 32768] {
            let (added, removed, text) = super::summary(
                &file("first-old", "旧值"),
                &file("first-new", "新值"),
                limit,
            );
            assert_eq!((added, removed), (2, 2));
            assert!(text.len() <= limit);
            assert!(text.contains("-first-old\n+first-new"));
            assert!(text.contains("@@ -3 +3 @@"));
            assert!(text.contains("旧值") && text.contains("新值"));
        }
    }

    #[test]
    fn earlier_hunks_can_leave_less_than_a_header_for_the_last_replacement() {
        let first = "前".repeat(48);
        let before = format!("{first}\nkeep\n{}\n", "旧".repeat(200));
        let after = format!("updated\nkeep\n{}\n", "新".repeat(200));
        for limit in 167..300 {
            let (_, _, text) = super::summary(&before, &after, limit);
            assert!(text.len() <= limit && text.contains("[truncated]"));
        }
    }

    #[test]
    fn preview_shows_a_change_after_a_long_shared_prefix() {
        let common = "同一行🙂".repeat(4000);
        for (old, new) in [("旧值", "新值"), ("", "新增"), ("移除", "")] {
            for suffix in ["", "\n", &common] {
                let before = format!("{common}{old}{suffix}");
                let after = format!("{common}{new}{suffix}");
                for limit in [4096, 32768] {
                    let (_, _, text) = super::summary(&before, &after, limit);
                    let (deleted, inserted) = text.split_once("\n+").unwrap();
                    assert!(text.len() <= limit);
                    assert!(
                        deleted.contains(old) && inserted.contains(new),
                        "{old} → {new}"
                    );
                    assert!(deleted.contains("[truncated]") && inserted.contains("[truncated]"));
                }
            }
        }
    }
}
