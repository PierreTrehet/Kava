use super::{
    schema::{hex, label, MAX_BYTES},
    Result, Work,
};
use crate::{
    commands::{checked_media_path, safe_local_path},
    state::AppState,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const FILE_CHANGED: &str = "link.fileChanged";
const UNWRITABLE: &str = "link.writeFailed";
const INVALID: &str = "link.localOnly";

#[derive(Clone)]
pub(super) struct Source {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub seconds: u64,
    pub kind: String,
    pub path: PathBuf,
    indexed: crate::db::FileSnapshot,
}

impl Source {
    pub fn extension(&self) -> String {
        self.path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
    }
    pub fn len(&self) -> Option<u64> {
        self.path
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && !redirected(m))
            .map(|m| m.len())
            .filter(|n| (1..=MAX_BYTES).contains(n))
    }
    pub fn open(&self, state: &AppState) -> Result<File> {
        if self.len().is_none() {
            return Err(FILE_CHANGED.into());
        }
        let path = checked_media_path(state, &self.path).map_err(|_| FILE_CHANGED)?;
        let file = open_regular(&path)?;
        if !self
            .indexed
            .matches(&file.metadata().map_err(|_| FILE_CHANGED)?)
        {
            return Err(FILE_CHANGED.into());
        }
        Ok(file)
    }
}

pub(super) fn sources(state: &AppState) -> Result<HashMap<String, Source>> {
    let mut rows = HashMap::new();
    let error = "link.libraryUnavailable";
    for item in state.cached_library_items().map_err(|_| error)? {
        let Ok(path) = safe_local_path(&item.path) else {
            continue;
        };
        rows.insert(
            item.id.clone(),
            Source {
                id: item.id,
                indexed: crate::db::FileSnapshot::new(item.size_bytes, Some(item.updated_at)),
                title: item.title,
                creator: item.uploader,
                kind: item.kind,
                seconds: item.duration_sec.unwrap_or(0),
                path,
            },
        );
    }
    for item in state.library_items().map_err(|_| error)? {
        let Some(path) = item.path.as_deref().and_then(|p| safe_local_path(p).ok()) else {
            continue;
        };
        let details = item.meta.as_ref();
        rows.insert(
            item.id.clone(),
            Source {
                id: item.id,
                indexed: crate::db::FileSnapshot::new(item.size_bytes, item.updated_at),
                title: item
                    .title
                    .or_else(|| details.and_then(|d| d.title.clone()))
                    .unwrap_or_default(),
                creator: item
                    .uploader
                    .or_else(|| details.and_then(|d| d.uploader.clone()))
                    .unwrap_or_default(),
                seconds: item
                    .duration_sec
                    .or_else(|| details.and_then(|d| d.duration_sec))
                    .unwrap_or(0),
                kind: item.target.as_str().to_owned(),
                path,
            },
        );
    }
    // Match Windows' visible title and artist. Never serialize the attached
    // page, account information, artwork URL, notes or source identifiers.
    for page in crate::online::list_links(state).map_err(|_| error)? {
        if let Some(row) = rows.get_mut(&page.id) {
            row.title = page.title;
            if !page.uploader.is_empty() {
                row.creator = page.uploader;
            }
        }
    }
    for (id, details) in crate::organizer::all_details(state)? {
        if let Some(row) = rows.get_mut(&id) {
            if let Some(title) = details.title {
                row.title = title;
            }
            if let Some(artist) = details.artist {
                row.creator = artist;
            }
        }
    }
    for row in rows.values_mut() {
        row.title = label(&row.title, 240);
        row.creator = label(&row.creator, 240);
    }
    Ok(rows)
}

fn redirected(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

pub(crate) fn check_path(path: &Path) -> Result<()> {
    let safe = safe_local_path(&path.to_string_lossy()).map_err(|_| INVALID)?;
    if safe != path {
        return Err(INVALID.into());
    }
    for part in path.ancestors() {
        match part.symlink_metadata() {
            Ok(info) if redirected(&info) => return Err(INVALID.into()),
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(INVALID.into()),
            _ => {}
        }
    }
    Ok(())
}

// Archive imports and local transfers both hold a file identity handle until
// the database transaction commits. Never roll back another file at that path.
#[derive(Default)]
pub(crate) struct Published(Vec<(PathBuf, same_file::Handle)>);
impl Published {
    pub(crate) fn place(
        &mut self,
        staged: tempfile::TempPath,
        target: &Path,
    ) -> std::io::Result<()> {
        let handle = same_file::Handle::from_path(&staged)?;
        staged.persist_noclobber(target).map_err(|e| e.error)?;
        self.0.push((target.to_owned(), handle));
        Ok(())
    }

    pub(crate) fn commit(mut self) {
        self.0.clear();
    }
}
impl Drop for Published {
    fn drop(&mut self) {
        for (path, original) in self.0.drain(..).rev() {
            if !path.is_symlink()
                && same_file::Handle::from_path(&path).is_ok_and(|now| now == original)
            {
                drop(original);
                let _ = fs::remove_file(path);
            }
        }
    }
}

pub(super) fn open_regular(path: &Path) -> Result<File> {
    let meta = path.symlink_metadata().map_err(|_| FILE_CHANGED)?;
    if !meta.is_file() || redirected(&meta) {
        return Err(FILE_CHANGED.into());
    }
    let mut options = File::options();
    options.read(true);
    // Keep this edition stable while it is copied, checked or compared.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    }
    options.open(path).map_err(|_| FILE_CHANGED.into())
}

pub(super) fn copy_digest(
    mut input: impl Read,
    mut output: impl Write,
    size: u64,
    work: &Work,
) -> Result<String> {
    if !(1..=MAX_BYTES).contains(&size) {
        return Err(FILE_CHANGED.into());
    }
    let mut hasher = Sha256::new();
    let mut total = 0;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        work.check()?;
        let n = input.read(&mut buffer).map_err(|_| FILE_CHANGED)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Err(FILE_CHANGED.into());
        }
        hasher.update(&buffer[..n]);
        output.write_all(&buffer[..n]).map_err(|_| UNWRITABLE)?;
    }
    if total != size {
        return Err(FILE_CHANGED.into());
    }
    Ok(hex(&hasher.finalize()))
}

pub(super) fn checked_copy(
    input: impl Read,
    output: impl Write,
    row: &super::schema::Track,
    work: &Work,
) -> Result<()> {
    if copy_digest(input, output, row.bytes, work)? != row.sha256 {
        return Err("link.digestChanged".into());
    }
    Ok(())
}
