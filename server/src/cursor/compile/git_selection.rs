//! Render Git snapshots supplied by the client. The server's checkout is unrelated.
use super::{neutralize_prompt_body, pb};

pub(super) fn append(selected: &pb::SelectedContext, sections: &mut Vec<String>) {
    if let Some(diff) = &selected.git_diff {
        sections.push(format!(
            "<git_diff>\nUncommitted changes in the working tree:\n\n{}\n</git_diff>",
            bounded(
                &[&diff.content],
                40_000,
                diff.full_content_length_char_count
            )
        ));
    }
    if let Some(diff) = &selected.git_diff_from_branch_to_main {
        sections.push(format!(
            "<git_diff_from_branch_to_main>\nChanges from the current branch to the default branch:\n\n{}\n</git_diff_from_branch_to_main>",
            bounded(&[&diff.content], 40_000, diff.full_content_length_char_count)
        ));
    }
    if !selected.git_commits.is_empty() {
        let commits = selected.git_commits.iter().map(commit).collect::<Vec<_>>();
        sections.push(format!(
            "<git_commits>\n{}\n</git_commits>",
            commits.join("\n\n")
        ));
    }
}

fn commit(commit: &pb::SelectedGitCommit) -> String {
    let mut parts = vec!["Commit: ", &commit.sha, "\nMessage: ", &commit.message];
    if let Some(description) = commit
        .description
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        parts.extend(["\nDescription:\n", description]);
    }
    if !commit.diff.is_empty() {
        parts.extend(["\n\nDiff:\n", &commit.diff]);
    }
    bounded(&parts, 32_000, 0)
}

// Cursor counts UTF-16 units, including when it has already shortened a diff.
fn bounded(parts: &[&str], limit: usize, full_length: i32) -> String {
    let mut text = String::new();
    let mut units = 0;
    for ch in parts.iter().flat_map(|s| s.chars()) {
        units += ch.len_utf16();
        if units > limit {
            break;
        }
        text.push(ch);
    }
    if units > limit || full_length > units as i32 {
        text.push_str("\n\n[diff truncated]");
    }
    neutralize_prompt_body(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_budgets_include_headers_and_never_split_surrogate_pairs() {
        assert_eq!(bounded(&["a😀"], 3, 3), "a😀");
        assert_eq!(bounded(&["a😀b"], 2, 4), "a\n\n[diff truncated]");
        let text = commit(&pb::SelectedGitCommit {
            sha: "abc".into(),
            message: "short".into(),
            diff: "😀".repeat(32_000),
            ..Default::default()
        });
        let body = text.strip_suffix("\n\n[diff truncated]").unwrap();
        assert!((31_999..=32_000).contains(&body.encode_utf16().count()));
    }
}
