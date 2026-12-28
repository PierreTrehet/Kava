//! Accept regular, local desktop media only. Nothing in this module treats
//! a parent directory, URI, shortcut, playlist or sibling as a playback grant.
use super::*;
use std::{
    fs::{self, File},
    io::{self, Read},
    process::Command,
};

const MAX_ENTRIES: usize = 5000;
const MAX_DEPTH: usize = 8;
pub(super) const MAX_FILES: usize = 200;

// Content is probed with a restricted demuxer list. Renaming a playlist or
// a concat script to .mp4 must not let FFprobe open any of its references.
const INPUT_FORMATS: &str =
    "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,ogg,asf,flv,aac,flac,wav,aiff,mp3";

fn redirected(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        let flags = FILE_ATTRIBUTE_REPARSE_POINT
            | FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_DEVICE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
        meta.file_attributes() & flags != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

pub(super) fn local_path(path: &Path, allow_missing: bool) -> bool {
    let Some(raw) = path.to_str() else {
        return false;
    };
    if raw.trim() != raw
        || raw.contains('\u{fffd}')
        || crate::commands::safe_local_path(raw).as_deref() != Ok(path)
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let Some(Component::Prefix(first)) = path.components().next() else {
            return false;
        };
        let Prefix::Disk(drive) = first.kind() else {
            return false;
        };
        if path.components().any(|value| {
            matches!(value,Component::Normal(part)
                if part.to_string_lossy().ends_with([' ','.']))
        }) {
            return false;
        }
        let root = [drive as u16, b':' as u16, b'\\' as u16, 0];
        // SAFETY: root is a NUL-terminated array. Do not touch a mapped share.
        if !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6) {
            return false;
        }
    }
    // Check from the root down, before a junction could be followed.
    for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match part.symlink_metadata() {
            Ok(meta) if redirected(&meta) => return false,
            Ok(_) => {}
            Err(err) if allow_missing && err.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    true
}

fn eligible(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
    !name.starts_with('.')
        && !name.contains(".part.")
        && (media::AUDIO_EXTENSIONS.contains(&ext.as_str())
            || media::VIDEO_EXTENSIONS.contains(&ext.as_str()))
}

#[derive(Default)]
pub(super) struct Discovery {
    pub paths: Vec<(PathBuf, Option<String>)>,
    pub folders: Vec<String>,
    pub skipped: usize,
    pub duplicates: usize,
    pub truncated: bool,
}
pub(super) fn discover(selected: Vec<PathBuf>) -> Discovery {
    let mut found = Discovery::default();
    let mut visited = HashSet::new();
    let mut count = 0;
    'selection: for root in selected {
        if !local_path(&root, false) {
            found.skipped += 1;
            continue;
        }
        let folder = if root.is_dir() {
            let name = root
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            found.folders.push(name.clone());
            Some(name)
        } else {
            None
        };
        let entries = walkdir::WalkDir::new(&root)
            .max_depth(MAX_DEPTH)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|entry| {
                let Ok(meta) = entry.path().symlink_metadata() else {
                    return false;
                };
                !redirected(&meta)
            });
        for entry in entries {
            count += 1;
            if count > MAX_ENTRIES {
                found.truncated = true;
                break 'selection;
            }
            let Ok(entry) = entry else {
                found.skipped += 1;
                continue;
            };
            if entry.file_type().is_dir() {
                if entry.depth() == MAX_DEPTH {
                    found.truncated = true;
                }
                continue;
            }
            let path = entry.path();
            if !entry.file_type().is_file() || !eligible(path) || !local_path(path, false) {
                found.skipped += 1;
                continue;
            }
            if !visited.insert(path.to_string_lossy().to_lowercase()) {
                found.duplicates += 1;
                continue;
            }
            if found.paths.len() == MAX_FILES {
                found.truncated = true;
                break 'selection;
            }
            found.paths.push((path.to_owned(), folder.clone()));
        }
    }
    found
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub bytes: u64,
    pub known: bool,
    pub folder: Option<String>,
    pub duration_sec: Option<u64>,
}

// Hold this exact file open, read-only, while FFprobe, playback or an
// accepted conversion uses it. It cannot be replaced with another file.
#[derive(Debug)]
pub(crate) struct Picked {
    pub(super) item: Item,
    pub(super) path: PathBuf,
    identity: same_file::Handle,
}
impl Picked {
    pub(crate) fn intact(&self) -> bool {
        local_path(&self.path, false)
            && same_file::Handle::from_path(&self.path).is_ok_and(|now| now == self.identity)
            && self
                .identity
                .as_file()
                .metadata()
                .is_ok_and(|meta| meta.len() == self.item.bytes)
    }
}

pub(super) async fn inspect(
    state: &AppState,
    path: &Path,
    folder: Option<String>,
    ffprobe: &Path,
) -> Option<Arc<Picked>> {
    if !eligible(path) || !local_path(path, false) || !path.is_file() {
        return None;
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || redirected(&meta) || meta.len() == 0 {
        return None;
    }
    let identity = same_file::Handle::from_file(file).ok()?;
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        INPUT_FORMATS,
        "-show_entries",
        "format=duration:stream=codec_type,codec_name:stream_disposition=attached_pic",
        "-print_format",
        "json",
    ])
    .arg(path);
    let output = crate::process::bounded_output(cmd, 12, 128 * 1024)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let info: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let streams = info["streams"].as_array()?;
    let has = |kind: &str| {
        streams.iter().any(|stream| {
            stream["codec_type"] == kind
                && stream["disposition"]["attached_pic"] != 1
                && stream["codec_name"]
                    .as_str()
                    .is_some_and(|c| c != "unknown" && !c.is_empty())
        })
    };
    let kind = if has("video") {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        if !media::VIDEO_EXTENSIONS.contains(&ext.as_str()) {
            return None;
        }
        "video"
    } else if has("audio") {
        "audio"
    } else {
        return None;
    };
    let item = Item {
        id: uuid::Uuid::new_v4().to_string(),
        name: path.file_name()?.to_str()?.to_owned(),
        kind: kind.into(),
        bytes: meta.len(),
        folder,
        duration_sec: info["format"]["duration"]
            .as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite() && *n > 0.)
            .map(|n| n.round().max(1.) as u64),
        known: crate::commands::checked_media_path(state, path).is_ok(),
    };
    let checked = Arc::new(Picked {
        item,
        path: path.to_owned(),
        identity,
    });
    checked.intact().then_some(checked)
}

#[derive(Clone, Serialize)]
pub(super) struct Destination {
    pub path: PathBuf,
    pub available: Option<u64>,
}

#[derive(Clone, Serialize)]
pub(super) struct Destinations {
    pub audio: Destination,
    pub video: Destination,
}
impl Destinations {
    pub fn read(state: &AppState) -> Option<Self> {
        let dest = |kind: &str| {
            let path = crate::intake::destination(state, kind, None).ok()?;
            if !local_path(&path, true) {
                return None;
            }
            let available = crate::intake::free_space(&path);
            Some(Destination { path, available })
        };
        Some(Self {
            audio: dest("audio")?,
            video: dest("video")?,
        })
    }
    pub fn for_kind(&self, kind: &str) -> &Path {
        if kind == "audio" {
            &self.audio.path
        } else {
            &self.video.path
        }
    }
    pub fn fits(&self, audio: u64, video: u64) -> bool {
        let enough = |dest: &Destination, n: u64| {
            n == 0
                || dest
                    .available
                    .is_some_and(|free| free >= crate::intake::space_required(n, false))
        };
        if self.audio.path.components().next() == self.video.path.components().next() {
            enough(&self.audio, audio.saturating_add(video))
        } else {
            enough(&self.audio, audio) && enough(&self.video, video)
        }
    }
}

fn same_contents(left: &Path, right: &Path) -> io::Result<bool> {
    let mut source = File::open(left)?;
    let mut other = File::open(right)?;
    if source.metadata()?.len() != other.metadata()?.len() {
        return Ok(false);
    }
    let mut a = vec![0u8; 256 * 1024];
    let mut b = vec![0u8; 256 * 1024];
    loop {
        let n = source.read(&mut a)?;
        if n == 0 {
            return Ok(true);
        }
        other.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Ok(false);
        }
    }
}

pub(super) fn publish_copy(source: &Picked, dir: &Path) -> anyhow::Result<bool> {
    anyhow::ensure!(source.intact() && local_path(dir, true), "CHANGED");
    fs::create_dir_all(dir)?;
    anyhow::ensure!(local_path(dir, false), "CHANGED");
    let desired = dir.join(
        source
            .path
            .file_name()
            .ok_or_else(|| anyhow::anyhow!("CHANGED"))?,
    );
    let mut staging: Option<tempfile::TempPath> = None;
    for index in 0..10_000 {
        let candidate = crate::path_utils::numbered_path(&desired, index);
        if !local_path(&candidate, true) {
            continue;
        }
        if candidate.try_exists()? {
            if candidate.is_file() && same_contents(&source.path, &candidate)? {
                return Ok(false);
            }
            continue;
        }
        let pending = if let Some(path) = staging.take() {
            path
        } else {
            let mut tmp = tempfile::Builder::new()
                .prefix(".kava-import-")
                .suffix(".part")
                .tempfile_in(dir)?;
            let mut input = File::open(&source.path)?;
            let written = io::copy(&mut input, &mut tmp)?;
            tmp.as_file().sync_all()?;
            let path = tmp.into_temp_path();
            anyhow::ensure!(
                source.intact()
                    && written == source.item.bytes
                    && same_contents(&source.path, &path)?,
                "CHANGED"
            );
            path
        };
        match pending.persist_noclobber(&candidate) {
            Ok(()) => return Ok(true),
            Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => {
                staging = Some(err.path)
            }
            Err(err) => return Err(err.error.into()),
        }
    }
    anyhow::bail!("COPY_FAILED")
}
