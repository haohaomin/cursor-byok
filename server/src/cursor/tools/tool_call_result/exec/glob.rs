//! A Glob card has one base path, even when Grep returns several workspaces.
use percent_encoding::percent_decode_str;
use typed_path::Utf8TypedPath;
use url::Url;

use crate::{
    cursor::{client_path, protocol::proto::agent::v1 as pb},
    Error, Result,
};

const FILE_LIMIT: usize = 200;

pub(super) fn render(
    result: &pb::GrepResult,
    args: &pb::GlobToolArgs,
) -> Result<pb::GlobToolResult> {
    use pb::{glob_tool_result::Result as Output, grep_result::Result as Input};
    let result = match result.result.as_ref() {
        Some(Input::Success(success)) => Output::Success(page(success, &args.glob_pattern)),
        Some(Input::Error(value)) => Output::Error(pb::GlobToolError {
            error: value.error.clone(),
        }),
        None => return Err(Error::Protocol("glob result is missing".into())),
    };
    Ok(pb::GlobToolResult {
        result: Some(result),
    })
}

fn page(success: &pb::GrepSuccess, pattern: &str) -> pb::GlobToolSuccess {
    let mut page = pb::GlobToolSuccess {
        pattern: pattern.into(),
        ..Default::default()
    };
    for (root, scope) in super::grep::scopes(success) {
        let Some(pb::grep_union_result::Result::Files(files)) = &scope.result else {
            continue;
        };
        let shown = i32::try_from(files.files.len()).unwrap_or(i32::MAX);
        page.total_files = page
            .total_files
            .saturating_add(files.total_files.max(shown));
        page.ripgrep_truncated |= files.ripgrep_truncated;
        // Cap the card before copying a long root into each row. The model
        // receives the original scoped Grep results independently.
        let remaining = FILE_LIMIT - page.files.len();
        page.client_truncated |= files.client_truncated || files.files.len() > remaining;
        let rows = files.files.iter().take(remaining);
        // Editor results have no workspace key. Their base is the search itself.
        let root = root.unwrap_or(&success.path);
        let directory = Utf8TypedPath::derive(root);
        let uri = if root.contains("://") {
            Url::parse(root).ok().filter(|url| {
                matches!(url.scheme(), "file" | "vscode-remote")
                    && url.query().is_none()
                    && url.fragment().is_none()
            })
        } else {
            None
        };
        page.files.extend(rows.map(|file| {
            if file.contains("://") {
                return file.clone();
            }
            if let Some(url) = &uri {
                return uri_target(url.clone(), file);
            }
            if directory.is_absolute() {
                return directory.join(file).normalize().into_string();
            }
            file.clone()
        }));
        if success.active_editor_result.is_none()
            && success.workspace_results.len() == 1
            && directory.is_absolute()
        {
            let base = directory.join(&success.path).normalize();
            shorten(&mut page, base.into_string());
        }
    }
    page
}

// Cursor appends even absolute rows to the base. Shorten the card only
// when the one search directory is a parent of every displayed hit.
fn shorten(page: &mut pb::GlobToolSuccess, base: String) {
    let relative = page
        .files
        .iter()
        .map(|file| {
            let path = Utf8TypedPath::derive(file);
            let suffix = path.strip_prefix(&base).ok()?;
            (!suffix.as_str().is_empty()).then(|| suffix.as_str().to_owned())
        })
        .collect::<Option<Vec<_>>>();
    if let Some(rows) = relative {
        page.path = base;
        page.files = rows;
    }
}

// Keep the URI spelling of a share name or drive (both C: and c%3A).
fn volume_segment(url: &Url, share: bool) -> Option<&str> {
    let first = url.path_segments()?.next()?;
    if share {
        return (!first.is_empty()).then_some(first);
    }
    matches!(
        percent_decode_str(first).decode_utf8_lossy().as_bytes(),
        [b'A'..=b'Z' | b'a'..=b'z', b':']
    )
    .then_some(first)
}

// Encode '#' and '?' as part of the file name.
fn uri_target(mut url: Url, file: &str) -> String {
    let share = url.scheme() == "file" && url.has_host();
    let volume = volume_segment(&url, share);
    let windows = share || volume.is_some();
    // A single leading separator starts at the drive or share root.
    // Explicit /D:/ and UNC paths carry their own volume.
    let file = match (volume, file.strip_prefix(['/', '\\'])) {
        (Some(volume), Some(rest))
            if !rest.starts_with(['/', '\\']) && !client_path::windows_absolute(rest) =>
        {
            url.set_path(&format!("/{volume}"));
            rest
        }
        _ => file,
    };
    let absolute = windows && client_path::windows_absolute(file);
    let mut row = file
        .split(|c| c == '/' || windows && c == '\\')
        .filter(|s| !s.is_empty());
    if absolute && (file.starts_with(r"\\") || file.starts_with("//")) {
        // The host already belongs to the URI. Never attach a different
        // server's absolute hit to this workspace.
        if !share
            || !url
                .host_str()
                .zip(row.next())
                .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return file.to_owned();
        }
    } else if absolute && share {
        return file.to_owned();
    }
    {
        let reset = file.starts_with('/') || absolute;
        // URL segments alone do not protect the drive or UNC share from "..".
        let mut depth = if reset {
            0
        } else {
            let path = url.path();
            path.strip_suffix('/').unwrap_or(path).matches('/').count()
        };
        let Ok(mut parts) = url.path_segments_mut() else {
            return file.to_owned();
        };
        if reset {
            parts.clear();
        } else {
            parts.pop_if_empty();
        }
        for part in row {
            match part {
                "." => continue,
                ".." if depth <= usize::from(windows) => continue,
                ".." => {
                    parts.pop();
                    depth -= 1;
                }
                name => {
                    parts.push(name);
                    depth += 1;
                }
            }
        }
    }
    url.into()
}
