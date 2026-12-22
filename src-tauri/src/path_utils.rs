use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::{fs, io};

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
        normalize_path_unix(trimmed)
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

/// Move a finished file without overwriting a concurrently created destination.
/// std::fs::rename replaces the destination even on Windows.
#[cfg(windows)]
fn move_on_volume(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    fn wide(value: &Path) -> io::Result<Vec<u16>> {
        let mut path: Vec<u16> = value.as_os_str().encode_wide().collect();
        if path.contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        path.push(0);
        Ok(path)
    }
    let source = wide(source)?;
    let target = wide(target)?;
    // Both inputs stay alive and are NUL terminated. No REPLACE_EXISTING flag.
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_on_volume(source: &Path, target: &Path) -> io::Result<()> {
    fs::hard_link(source, target)?;
    fs::remove_file(source)
}

fn move_no_replace_sync(source: &Path, target: &Path) -> io::Result<()> {
    if !fs::symlink_metadata(source)?.file_type().is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    if source == target {
        return Ok(());
    }
    match move_on_volume(source, target) {
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::CrossesDevices | io::ErrorKind::Unsupported
            ) => {}
        result => return result,
    }
    // Different volumes. Publish the copy only after flushing it, then remove the source.
    if target.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let parent = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut pending = tempfile::Builder::new()
        .prefix(".kava-move-")
        .tempfile_in(parent)?;
    let mut input = fs::File::open(source)?;
    let size = input.metadata()?.len();
    let copied = io::copy(&mut input, pending.as_file_mut())?;
    if copied != size || input.metadata()?.len() != size {
        return Err(io::Error::other("Source changed during move"));
    }
    pending.as_file().sync_all()?;
    drop(input);
    pending.persist_noclobber(target).map_err(|e| e.error)?;
    fs::remove_file(source)
}

pub async fn move_no_replace(source: &Path, target: &Path) -> io::Result<()> {
    let (source, target) = (source.to_owned(), target.to_owned());
    tokio::task::spawn_blocking(move || move_no_replace_sync(&source, &target))
        .await
        .map_err(io::Error::other)?
}

pub fn numbered_path(path: &Path, index: usize) -> PathBuf {
    if index == 0 {
        return path.to_owned();
    }
    let mut name = path.file_stem().unwrap_or_default().to_os_string();
    name.push(format!(" ({index})"));
    if let Some(extension) = path.extension() {
        name.push(".");
        name.push(extension);
    }
    path.with_file_name(name)
}

#[cfg(test)]
mod file_tests {
    use super::*;
    #[tokio::test]
    async fn concurrent_moves_preserve_both_files() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("a.mp3");
        let b = dir.path().join("b.mp3");
        let dst = dir.path().join("été.mp3");
        fs::write(&a, b"first")?;
        fs::write(&b, b"second")?;
        let (one, two) = tokio::join!(move_no_replace(&a, &dst), move_no_replace(&b, &dst));
        assert_ne!(one.is_ok(), two.is_ok());
        let (remaining, err) = if one.is_ok() { (b, two) } else { (a, one) };
        assert_eq!(err.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        let other = numbered_path(&dst, 1);
        assert_eq!(other.file_name().unwrap(), "été (1).mp3");
        move_no_replace(&remaining, &other).await?;
        let mut contents = [fs::read(dst)?, fs::read(other)?];
        contents.sort();
        assert_eq!(contents, [b"first".to_vec(), b"second".to_vec()]);
        Ok(())
    }
}
