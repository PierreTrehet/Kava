use std::borrow::Cow;
use std::path::Path;

/// Normalize a path for display and comparison.
/// Currently trims whitespace, removes Windows canonical prefixes
/// and ensures separators are consistent for the host platform.
pub fn normalize_path(path: &Path) -> String {
    let raw = path.as_os_str().to_string_lossy();
    normalize_path_str(raw.as_ref()).into_owned()
}

/// Normalize a textual path representation.
/// Returns a [`Cow`] to avoid allocations when the input already matches
/// the normalized representation.
pub fn normalize_path_str(value: &str) -> Cow<'_, str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Cow::Borrowed(trimmed);
    }

    #[cfg(windows)]
    {
        return normalize_path_windows(trimmed);
    }

    #[cfg(not(windows))]
    {
        return normalize_path_unix(trimmed);
    }
}

#[cfg(windows)]
fn normalize_path_windows(input: &str) -> Cow<'_, str> {
    let mut current: Cow<'_, str> = if let Some(stripped) = input.strip_prefix(r"\\?\UNC\") {
        Cow::Owned(format!(r"\\{}", stripped))
    } else if let Some(stripped) = input.strip_prefix(r"\\?\") {
        Cow::Owned(stripped.to_string())
    } else {
        Cow::Borrowed(input)
    };

    if current.contains('/') {
        current = Cow::Owned(current.replace('/', r"\"));
    }

    if let Some(trimmed) = trim_trailing_backslashes(current.as_ref()) {
        current = Cow::Owned(trimmed);
    }

    current
}

#[cfg(windows)]
fn trim_trailing_backslashes(path: &str) -> Option<String> {
    let mut end = path.len();
    let bytes = path.as_bytes();

    while end > 0 && bytes[end - 1] == b'\\' {
        let candidate = &path[..end - 1];
        if candidate.is_empty() || is_drive_root(candidate) || is_unc_root(candidate) {
            break;
        }
        end -= 1;
    }

    if end == path.len() {
        None
    } else {
        Some(path[..end].to_string())
    }
}

#[cfg(windows)]
fn is_drive_root(candidate: &str) -> bool {
    if candidate.len() != 2 {
        return false;
    }

    let bytes = candidate.as_bytes();
    bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

#[cfg(windows)]
fn is_unc_root(path: &str) -> bool {
    if !path.starts_with(r"\\") {
        return false;
    }

    let mut parts = path.split('\\').filter(|segment| !segment.is_empty());
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(_), Some(_), None)
    )
}

#[cfg(not(windows))]
fn normalize_path_unix(input: &str) -> Cow<'_, str> {
    let mut current: Cow<'_, str> = Cow::Borrowed(input);

    if current.contains('\\') {
        current = Cow::Owned(current.replace('\\', "/"));
    }

    if let Some(trimmed) = trim_trailing_slashes(current.as_ref()) {
        current = Cow::Owned(trimmed);
    }

    current
}

#[cfg(not(windows))]
fn trim_trailing_slashes(path: &str) -> Option<String> {
    let mut end = path.len();
    let bytes = path.as_bytes();

    while end > 1 && bytes[end - 1] == b'/' {
        end -= 1;
    }

    if end == path.len() {
        None
    } else {
        Some(path[..end].to_string())
    }
}
