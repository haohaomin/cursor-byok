//! Validate report destinations before truncating either output.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{self, Path},
};

use same_file::Handle;

fn collision(json: &Path, markdown: &Path) -> String {
    format!(
        "--json and --markdown must name different files: {} and {}",
        json.display(),
        markdown.display()
    )
}

// Catch obvious configuration mistakes before performing an expensive benchmark.
// The handles below also catch physical aliases when the paths didn't exist yet.
pub(super) fn validate(json: &Path, markdown: &Path) -> Result<(), String> {
    let absolute = |p: &Path| {
        path::absolute(p).map_err(|error| format!("resolve output path {}: {error}", p.display()))
    };
    if absolute(json)? == absolute(markdown)?
        || matches!(same_file::is_same_file(json, markdown), Ok(true))
    {
        return Err(collision(json, markdown));
    }
    Ok(())
}

fn open(path: &Path) -> Result<Handle, String> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)
            .map_err(|error| format!("create report directory {}: {error}", parent.display()))?;
    }
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|error| format!("open {}: {error}", path.display()))?;
    Handle::from_file(file).map_err(|error| format!("identify {}: {error}", path.display()))
}

fn write(handle: &mut Handle, path: &Path, bytes: &[u8]) -> Result<(), String> {
    let file = handle.as_file_mut();
    file.set_len(0)
        .and_then(|()| file.write_all(bytes))
        .map_err(|error| format!("write {}: {error}", path.display()))
}

pub(super) fn write_both(
    json: &Path,
    markdown: &Path,
    encoded: &[u8],
    rendered: &str,
) -> Result<(), String> {
    validate(json, markdown)?;
    let mut json_file = open(json)?;
    let mut markdown_file = open(markdown)?;
    if json_file == markdown_file {
        return Err(collision(json, markdown));
    }
    write(&mut json_file, json, encoded)?;
    write(&mut markdown_file, markdown, rendered.as_bytes())
}
