//! Compare client paths without resolving them on the server.
use std::borrow::Cow;
use typed_path::{Utf8WindowsPath, Utf8WindowsPrefix};

pub(super) fn windows_absolute(path: &str) -> bool {
    let path = Utf8WindowsPath::new(path);
    path.is_absolute()
        && matches!(
            path.components().prefix_kind(),
            Some(Utf8WindowsPrefix::Disk(_) | Utf8WindowsPrefix::UNC(..))
        )
}

/// A comparison key only. Send the original spelling to the client.
pub(super) fn key<'a>(path: impl Into<Cow<'a, str>>) -> Cow<'a, str> {
    let path = path.into();
    if !windows_absolute(&path) {
        return path;
    }
    // Directory and file names can be case-sensitive. Keep dot components
    // and repeated separators intact, even when the drive letter changes.
    let mut key = path.replace('\\', "/");
    if key.as_bytes().get(1) == Some(&b':') {
        key[..1].make_ascii_uppercase();
    }
    Cow::Owned(key)
}
