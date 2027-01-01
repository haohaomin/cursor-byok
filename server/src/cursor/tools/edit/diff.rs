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
    let hunks = |ops, context| {
        group_diff_ops(ops, context)
            .into_iter()
            .map(|group| UnifiedDiffHunk::new(group, diff, true))
    };
    let mut remaining = bytes.as_mut_slice();
    if !hunks(ops.to_vec(), 3).all(|hunk| hunk.to_writer(&mut remaining).is_ok()) {
        remaining = bytes.as_mut_slice();
        let compact: Vec<_> = hunks(ops.into_owned(), 0).collect();
        if !compact
            .iter()
            .all(|hunk| hunk.to_writer(&mut remaining).is_ok())
        {
            return partial_preview(&compact, limit);
        }
    }
    let used = limit - remaining.len();
    bytes.truncate(used);
    String::from_utf8(bytes).expect("diff of UTF-8 lines")
}

fn partial_preview(hunks: &[UnifiedDiffHunk<'_, '_, '_, str>], limit: usize) -> String {
    // Share space between changes, carrying unused bytes forward. On
    // scattered rewrites, allow a header and several lines on each side
    // so leading insertions don't crowd out the first replacement.
    const MIN_HUNK: usize = 256;
    let mut preview = String::new();
    for (i, hunk) in hunks.iter().enumerate() {
        let count = hunks.len() - i;
        let available = limit - preview.len();
        let text = hunk.to_string();
        let share = (available / count).max(MIN_HUNK).min(available);
        if text.len() <= share {
            preview.push_str(&text);
            continue;
        }
        if available < MIN_HUNK {
            preview.push_str(&text);
            return excerpt(&preview, limit).into_owned();
        }
        preview.push_str(&hunk_preview(&text, share));
    }
    preview
}

const TRUNCATED: &str = " [truncated]";

// A compact hunk contains consecutive deletions followed by insertions.
// Keep their original order and line numbers, including EOF markers.
fn hunk_preview(hunk: &str, limit: usize) -> String {
    let (header, body) = hunk.split_once('\n').expect("unified diff header");
    let added = hunk.find("\n+").map_or(hunk.len(), |i| i + 1);
    let old = &hunk[header.len() + 1..added];
    let new = &hunk[added..];
    let mut out = format!("{header}\n");
    let budget = limit - out.len();
    // Short lines donate their unused bytes to longer ones. Reserve enough
    // for both truncation markers and a visible change on each long line.
    let share = (budget / body.lines().count()).max(64);
    let mut remaining = budget;
    let mut long = 0;
    for line in body.split_inclusive('\n') {
        if line.len() > share {
            long += 1;
        } else {
            remaining = remaining.saturating_sub(line.len());
        }
    }
    if long == 0 || remaining / long < share {
        // Too many rows to show individually. Retain the start of each side.
        let left = old
            .len()
            .min((budget / 2).max(budget.saturating_sub(new.len())));
        for (side, width) in [(old, left), (new, budget - left)] {
            if side.is_empty() {
                continue;
            }
            out.push_str(&excerpt(side.trim_end_matches('\n'), width - 1));
            out.push('\n');
        }
        return out;
    }
    let width = remaining / long;
    for (side, other) in [(old, new), (new, old)] {
        let mut peers = other.lines();
        for line in side.lines() {
            let peer = peers.next();
            if line.len() < width {
                out.push_str(line);
                out.push('\n');
                continue;
            }
            let (sign, text) = line.split_at(1);
            let common = peer.map_or(0, |p| {
                text.bytes()
                    .zip(p.bytes().skip(1))
                    .take_while(|(a, b)| a == b)
                    .count()
            });
            let start = text.floor_char_boundary(common.saturating_sub(width / 4));
            let marker = if start == 0 { "" } else { "[truncated] " };
            out.push_str(sign);
            out.push_str(marker);
            out.push_str(&excerpt(&text[start..], width - marker.len() - 2));
            out.push('\n');
        }
    }
    out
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
    fn oversized_hunks_leave_room_for_later_changes() {
        let long = "共同🙂".repeat(4100);
        let first = format!("{long}旧甲{long}\n");
        let next = format!("{long}新甲{long}\n");
        for limit in [4096, 32768] {
            for (left, right, added, removed) in [
                (first.as_str(), next.as_str(), 2, 2),
                ("", &next[long.len()..], 2, 1),
                (&first[long.len()..], "", 1, 2),
            ] {
                let before = format!("{left}keep\n{long}旧乙{long}");
                let after = format!("{right}keep\n{long}新乙{long}");
                let (a, r, text) = super::summary(&before, &after, limit);
                assert_eq!((a, r), (added, removed));
                assert!(text.len() <= limit && text.contains("[truncated]"));
                assert_eq!(text.contains("旧甲"), removed == 2);
                assert_eq!(text.contains("新甲"), added == 2);
                assert!(text.contains(&format!("\n@@ -{} +{} @@\n", removed + 1, added + 1)));
                assert!(text.contains("旧乙") && text.contains("新乙"));
            }
        }
    }

    #[test]
    fn adjacent_changes_keep_each_line_and_its_first_difference_visible() {
        let common = "共同🙂".repeat(4100);
        let file = |v| format!("{v}头\n{common}{v}甲{common}\n{common}{v}乙");
        for limit in [4096, 32768] {
            let (added, removed, text) = super::summary(&file("原"), &file("变"), limit);
            assert_eq!((added, removed), (3, 3));
            assert!(text.len() <= limit);
            let mut lines = text.lines();
            assert_eq!(lines.next(), Some("@@ -1,3 +1,3 @@"));
            for (sign, label) in [('-', "原"), ('+', "变")] {
                for suffix in ["头", "甲", "乙"] {
                    let line = lines.next().unwrap();
                    assert!(line.starts_with(sign) && line.contains(&format!("{label}{suffix}")));
                }
                assert_eq!(lines.next(), Some("\\ No newline at end of file"));
            }
            assert_eq!(lines.next(), None);
        }
    }

    #[test]
    fn long_insertions_and_deletions_leave_space_for_the_next_line() {
        let long = format!("keep\n{}\ntail\n", "🙂".repeat(10000));
        for (before, after, sign) in [("keep\n", long.as_str(), '+'), (&long, "keep\n", '-')] {
            for limit in [4096, 32768] {
                let (_, _, text) = super::summary(before, after, limit);
                assert!(text.len() <= limit && text.contains("[truncated]"));
                assert!(text.ends_with(&format!("\n{sign}tail\n")));
            }
        }
    }

    #[test]
    fn dense_replacements_reserve_the_line_break_before_a_short_insertion() {
        let before = "deleted\n".repeat(2000);
        for limit in [256, 4096] {
            let (_, _, text) = super::summary(&before, "new\n", limit);
            assert!(text.len() <= limit);
            assert!(text.ends_with("[truncated]\n+new\n"));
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
