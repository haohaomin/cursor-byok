//! Render Git snapshots supplied by the client. The server's checkout is unrelated.
use super::{neutralize_prompt_body, pb, BlobId, BlobSynchronizer, Error, Result};
use crate::cursor::{client_path, services::blob_sync::ReplayFormat};
use prost::Message;
use serde_json::Value;
use std::{borrow::Cow, fmt::Write};

const REVIEW_LIMIT: usize = 32_000;

// Keep the entire diff in the replay key, including text beyond the prompt
// limit. Only an exact UTF-16 length is redundant with the supplied content.
pub(super) fn normalize_replay(selected: &mut pb::SelectedContext) {
    fn omit_exact_length(content: &str, length: &mut i32) {
        if *length > 0 && content.encode_utf16().count() == *length as usize {
            *length = 0;
        }
    }
    if let Some(diff) = &mut selected.git_diff {
        omit_exact_length(&diff.content, &mut diff.full_content_length_char_count);
    }
    if let Some(diff) = &mut selected.git_diff_from_branch_to_main {
        omit_exact_length(&diff.content, &mut diff.full_content_length_char_count);
    }
    for commit in &mut selected.git_commits {
        if commit_description(commit).is_none() {
            commit.description = None;
        }
    }
}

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

pub(super) fn references(selected: &pb::SelectedContext) -> impl Iterator<Item = &[u8]> {
    selected
        .selected_pull_requests
        .iter()
        .filter_map(|pr| pr.blob_id.as_deref())
        .chain(
            selected
                .git_pr_diff_selections
                .iter()
                .filter_map(|diff| diff.blob_id.as_deref()),
        )
        .filter(|id| !id.is_empty())
}

// Only a complete inline review can supply bytes for another bubble.
// A reference may carry an obsolete preview alongside its ID.
pub(super) fn inline(selected: &pb::SelectedContext) -> impl Iterator<Item = Vec<u8>> + '_ {
    selected
        .selected_pull_requests
        .iter()
        .filter(|pr| pr.blob_id.as_ref().is_none_or(Vec::is_empty))
        .map(Message::encode_to_vec)
        .chain(
            selected
                .git_pr_diff_selections
                .iter()
                .filter(|diff| diff.blob_id.as_ref().is_none_or(Vec::is_empty))
                .map(Message::encode_to_vec),
        )
}

// A PR Blob encodes the complete protobuf, including the path and line range.
// The envelope may contain stale preview fields. Never fetch the URL or open
// the client's checkout on the server.
async fn resolve<'a, T: Message + Default + Clone>(
    inline: &'a T,
    raw: Option<&[u8]>,
    blobs: &BlobSynchronizer,
) -> Result<Cow<'a, T>> {
    let Some(raw) = raw.filter(|id| !id.is_empty()) else {
        return Ok(Cow::Borrowed(inline));
    };
    let id = BlobId::from_bytes(raw)?;
    let bytes = blobs
        .get(&id)
        .await?
        .ok_or_else(|| Error::Protocol(format!("missing pull request Blob {}", id.to_base64())))?;
    T::decode(bytes.as_slice())
        .map(Cow::Owned)
        .map_err(|error| Error::Protocol(format!("invalid pull request Blob: {error}")))
}

pub(super) async fn append_reviews(
    selected: &pb::SelectedContext,
    blobs: &BlobSynchronizer,
    sections: &mut Vec<String>,
    compare_paths: bool,
) -> Result<()> {
    for entry in &selected.selected_pull_requests {
        let mut pr = resolve(entry, entry.blob_id.as_deref(), blobs).await?;
        if compare_paths {
            if let Some(path) = client_path::windows_key(&pr.folder_path) {
                pr.to_mut().folder_path = path;
            }
            if let Some(id) = entry.blob_id.as_deref().filter(|id| !id.is_empty()) {
                blobs.replay_ids().remember(
                    ReplayFormat::PullRequest,
                    BlobId::from_bytes(id)?,
                    BlobId::digest(&pr.encode_to_vec()),
                );
            }
        }
        sections.push(pull_request(&pr));
    }
    let mut diffs = Vec::new();
    for entry in &selected.git_pr_diff_selections {
        let mut diff = resolve(entry, entry.blob_id.as_deref(), blobs).await?;
        if compare_paths {
            if let Some(path) = client_path::windows_key(&diff.file_path) {
                diff.to_mut().file_path = path;
            }
            if let Some(id) = entry.blob_id.as_deref().filter(|id| !id.is_empty()) {
                blobs.replay_ids().remember(
                    ReplayFormat::Diff,
                    BlobId::from_bytes(id)?,
                    BlobId::digest(&diff.encode_to_vec()),
                );
            }
        }
        let range = if diff.start_line == diff.end_line {
            format!("line {}", diff.start_line)
        } else {
            format!("lines {}-{}", diff.start_line, diff.end_line)
        };
        let content = bounded(
            &[
                "File: ",
                &diff.file_path,
                "\nLocation: ",
                &range,
                "\nPR URL: ",
                &diff.pr_url,
                "\n",
                diff.diff_content.as_deref().unwrap_or_default(),
            ],
            40_000,
            0,
        );
        diffs.push(format!(
            "<pr_review_content>\n{content}\n</pr_review_content>"
        ));
    }
    if !diffs.is_empty() {
        sections.push(format!(
            "<pr_review_context>\n{}\n</pr_review_context>",
            diffs.join("\n\n")
        ));
    }
    Ok(())
}

fn pull_request(pr: &pb::SelectedPullRequest) -> String {
    let mut text = format!("PR #{}", pr.number);
    if let Some(title) = &pr.title {
        write!(text, ": {title}").unwrap();
    }
    if !pr.url.is_empty() {
        write!(text, "\nURL: {}", pr.url).unwrap();
    }
    if !pr.folder_path.is_empty() {
        write!(
            text,
            "\nClient folder: {} (summary.json, comments.json, all.diff, diffs/)",
            pr.folder_path
        )
        .unwrap();
    }
    if let Some(description) = &pr.description {
        write!(
            text,
            "\nDescription: {}",
            clipped(&[description], 500, 0, "[description truncated]")
        )
        .unwrap();
    }
    if let Some(summary) = pr
        .summary_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
    {
        if let Some(head) = summary["headRef"].as_str() {
            write!(text, "\nBranch: {head}").unwrap();
            if let Some(base) = summary["baseRef"].as_str() {
                write!(text, " → {base}").unwrap();
            }
        }
        for (label, value) in [
            ("Files changed", &summary["totalFiles"]),
            ("Diff lines", &summary["totalDiffLines"]),
            ("Diff characters", &summary["totalDiffSizeChars"]),
            ("Diff bytes", &summary["totalDiffSizeBytes"]),
        ] {
            if let Some(count) = value.as_u64() {
                write!(text, "\n{label}: {count}").unwrap();
            }
        }
        if let Some(files) = summary["files"].as_array() {
            for file in files {
                // Stop building the list once even all three-byte UTF-8 characters exceed the UTF-16 budget.
                if text.len() > 3 * REVIEW_LIMIT {
                    break;
                }
                let Some(path) = file["path"].as_str() else {
                    continue;
                };
                write!(text, "\n- {path}").unwrap();
                if let Some(status) = file["status"].as_str() {
                    write!(text, " ({status})").unwrap();
                }
                if let Some(name) = file["diffFileName"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                {
                    write!(text, " (diffs/{name})").unwrap();
                } else if !pr.folder_path.is_empty() {
                    write!(text, " (diffs/{}.diff)", path.replace('/', "__")).unwrap();
                }
            }
        }
    }
    let text = clipped(&[&text], REVIEW_LIMIT, 0, "[PR summary truncated]");
    format!(
        "<pull_request>\n{}\n</pull_request>",
        neutralize_prompt_body(&text)
    )
}

fn commit_description(commit: &pb::SelectedGitCommit) -> Option<&str> {
    commit
        .description
        .as_deref()
        .filter(|s| !s.trim().is_empty())
}

fn commit(commit: &pb::SelectedGitCommit) -> String {
    let mut parts = vec!["Commit: ", &commit.sha, "\nMessage: ", &commit.message];
    if let Some(description) = commit_description(commit) {
        parts.extend(["\nDescription:\n", description]);
    }
    if !commit.diff.is_empty() {
        parts.extend(["\n\nDiff:\n", &commit.diff]);
    }
    bounded(&parts, 32_000, 0)
}

// Cursor counts UTF-16 units, including when it has already shortened a diff.
fn bounded(parts: &[&str], limit: usize, full_length: i32) -> String {
    neutralize_prompt_body(&clipped(parts, limit, full_length, "[diff truncated]"))
}

fn clipped(parts: &[&str], limit: usize, full_length: i32, marker: &str) -> String {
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
        text.push_str("\n\n");
        text.push_str(marker);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pr_summary_uses_client_file_names_and_limits_text_at_unicode_boundaries() {
        let mut pr = pb::SelectedPullRequest {
            number: 9,
            description: Some(format!("{}😀end", "a".repeat(499))),
            folder_path: "pr".into(),
            summary_json: Some(
                r#"{"totalFiles":1,"totalDiffLines":3,"files":[{"path":"src/lib.rs"}]}"#.into(),
            ),
            ..Default::default()
        };
        let rendered = pull_request(&pr);
        assert!(rendered.contains("[description truncated]"));
        assert!(!rendered.contains("😀"));
        assert!(rendered.contains("Files changed: 1\nDiff lines: 3"));
        assert!(rendered.contains("diffs/src__lib.rs.diff"));
        pr.summary_json = Some("invalid json".into());
        assert!(!pull_request(&pr).contains("invalid json"));
        pr.title = Some("x".repeat(REVIEW_LIMIT));
        assert!(pull_request(&pr).ends_with("[PR summary truncated]\n</pull_request>"));
    }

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
