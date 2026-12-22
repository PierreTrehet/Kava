//! Embedded pictures are immutable, content-addressed files. SQLite and the
//! WebView exchange a short path, even when many tracks share a large cover.
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};

use crate::path_utils::normalize_path;

pub(crate) const MAX_BYTES: usize = 8 * 1024 * 1024;

pub(crate) fn directory() -> Result<PathBuf> {
    #[cfg(not(test))]
    let root = crate::db::resolve_data_dir()?;
    #[cfg(test)]
    let root = {
        static TEST_ROOT: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
        TEST_ROOT
            .get_or_init(|| tempfile::tempdir().unwrap())
            .path()
            .to_owned()
    };
    Ok(root.join("artwork"))
}

fn extension(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        _ if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Some("png"),
        _ if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => Some("gif"),
        _ if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => Some("webp"),
        _ if bytes.starts_with(b"BM") => Some("bmp"),
        _ if bytes.get(4..12) == Some(b"ftypavif") => Some("avif"),
        _ => None,
    }
}

fn picture_id(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut key = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(key, "{byte:02x}").expect("writing to a String");
    }
    key
}

fn store_in(root: &Path, bytes: &[u8]) -> Result<String> {
    let key = picture_id(bytes);
    write_picture(root, &key, bytes)
}

fn write_picture(root: &Path, key: &str, bytes: &[u8]) -> Result<String> {
    if bytes.len() > MAX_BYTES {
        bail!("cover too large");
    }
    let ext = extension(bytes).context("unsupported artwork type")?;
    let path = root.join(format!("{key}.{ext}"));
    if root.is_symlink() {
        bail!("invalid artwork cache");
    }
    if !path.is_file() {
        fs::create_dir_all(root)?;
        let mut temp = tempfile::NamedTempFile::new_in(root)?;
        temp.write_all(bytes)?;
        if let Err(e) = temp.persist_noclobber(&path) {
            if root.is_symlink() || !path.is_file() {
                return Err(e.into());
            }
        }
    }
    if path.is_symlink() {
        bail!("invalid artwork path");
    }
    Ok(normalize_path(&path))
}

pub(crate) fn store(bytes: &[u8]) -> Option<String> {
    store_in(&directory().ok()?, bytes).ok()
}

pub(crate) fn is_cached(path: &str) -> bool {
    let path = Path::new(path);
    directory().is_ok_and(|dir| path.parent() == Some(&dir))
        && path
            .file_stem()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.len() == 64 && n.bytes().all(|b| b.is_ascii_hexdigit()))
}

// Keep legacy artwork usable when a disk is full or an old thumbnail is unusual.
pub(crate) fn compact(value: &str) -> Option<String> {
    if !value.starts_with("data:image/") {
        return None;
    }
    let (_, encoded) = value.split_once(";base64,")?;
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return None;
    }
    store(&STANDARD.decode(encoded).ok()?)
}

// A playlist produces multiple local files but only one queue record.
// Address each sidecar by the final file after collision-safe renaming.
pub(crate) async fn store_file(path: &Path, owner: Option<&Path>) -> Option<String> {
    let key = match owner {
        Some(source) => Some(preview_key(source).await?),
        None => None,
    };
    let path = path.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        if path.is_symlink() {
            return None;
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        match key {
            Some(key) => write_picture(&directory().ok()?, &key, &bytes).ok(),
            None => store(&bytes),
        }
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deduplicates_and_only_accepts_bounded_raster_images() {
        let tmp = tempfile::tempdir().unwrap();
        let bytes = b"\x89PNG\r\n\x1a\npicture";
        let path = store_in(tmp.path(), bytes).unwrap();
        assert_eq!(path, store_in(tmp.path(), bytes).unwrap());
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(store_in(tmp.path(), b"<svg></svg>").is_err());
        assert!(store_in(tmp.path(), &vec![0; MAX_BYTES + 1]).is_err());
        assert!(compact("data:image/png;base64,invalid").is_none());
        let legacy = format!("data:image/png;base64,{}", STANDARD.encode(bytes));
        let migrated = compact(&legacy).unwrap();
        assert!(is_cached(&migrated));
        assert_eq!(fs::read(migrated).unwrap(), bytes);
    }
}

// Posters are generated only when requested by a visible item. A new size,
// mtime or name invalidates the cached frame, without touching the source.
static EXTRACTORS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn preview_key(source: &Path) -> Option<String> {
    let info = tokio::fs::symlink_metadata(source).await.ok()?;
    if !info.is_file() || info.len() == 0 {
        return None;
    }
    let stamp = info
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let key = format!(
        "poster-v1:{}:{}:{stamp}",
        normalize_path(source),
        info.len()
    );
    Some(picture_id(key.as_bytes()))
}

// JPEG previews need square pixels even for anamorphic video. FFmpeg
// applies phone display matrices before these filters. Sample a bounded
// window and skip black introductions, retaining an unfiltered fallback.
const SQUARE_PIXELS: &str = "scale=w='max(2,round(min(720,min(ih,720)*dar)/2)*2)':h='max(2,round(min(min(ih,720),720/dar)/2)*2)',setsar=1";
fn sampled_frame_filter() -> String {
    format!("select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.7)',{SQUARE_PIXELS},blackframe=amount=0:threshold=27,metadata=mode=select:key=lavfi.blackframe.pblack:value=96:function=less")
}

pub(crate) async fn preview(binary: &Path, source: &Path, video: bool) -> Option<String> {
    let hash = preview_key(source).await?;
    let dir = directory().ok()?;
    if dir.is_symlink() {
        return None;
    }
    let path = dir.join(format!("{hash}.jpg"));
    let _permit = EXTRACTORS.acquire().await.ok()?;
    if !path.is_file() {
        for extension in ["png", "webp", "avif", "gif", "bmp"] {
            let variant = path.with_extension(extension);
            if variant.symlink_metadata().is_ok_and(|m| m.is_file()) {
                return Some(normalize_path(&variant));
            }
        }
        tokio::fs::create_dir_all(&dir).await.ok()?;
        let sampled_frame = sampled_frame_filter();
        let times: &[&str] = if video { &["1.5", "0"] } else { &["0"] };
        for time in times {
            let mut cmd = std::process::Command::new(binary);
            cmd.args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-threads",
                "2",
            ]);
            if *time != "0" {
                cmd.args(["-ss", time, "-t", "5"]);
            }
            cmd.arg("-i").arg(source).args([
                "-map",
                if video { "0:V:0" } else { "0:v:0" },
                "-frames:v",
                "1",
                "-an",
                "-sn",
                "-vf",
                if *time == "0" {
                    SQUARE_PIXELS
                } else {
                    &sampled_frame
                },
                "-threads",
                "1",
                "-q:v",
                "3",
                "-c:v",
                "mjpeg",
                "-f",
                "image2pipe",
                "pipe:1",
            ]);
            let output = crate::process::bounded_output(cmd, 12, 2 * 1024 * 1024)
                .await
                .ok()?;
            if !output.status.success() || extension(&output.stdout) != Some("jpg") {
                continue;
            }
            let mut tmp = tempfile::NamedTempFile::new_in(&dir).ok()?;
            tmp.write_all(&output.stdout).ok()?;
            if tmp.persist_noclobber(&path).is_err() && !path.is_file() {
                return None;
            }
            break;
        }
    }
    if path.is_symlink() || !path.is_file() {
        return None;
    }
    Some(normalize_path(&path))
}

#[tauri::command]
pub async fn media_thumbnail(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
) -> Result<Option<String>, String> {
    use crate::media::{self, BinaryKind};
    let local = crate::commands::checked_media_path(&state, Path::new(&path))?;
    let video = local
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| media::VIDEO_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
    let Some(ffmpeg) = media::binary_path(&app, BinaryKind::Ffmpeg) else {
        return Ok(None);
    };
    Ok(preview(&ffmpeg, &local, video).await)
}

#[cfg(test)]
mod poster_tests {
    use super::*;

    #[tokio::test]
    #[ignore = "needs ffmpeg 6 or later and ffprobe"]
    async fn posters_avoid_black_intros_and_respect_rotation_and_pixel_aspect() -> Result<()> {
        use tokio::process::Command;
        let tmp = tempfile::tempdir()?;
        let input = tmp.path().join("intro.mp4");
        let rotated = tmp.path().join("phone.mp4");
        let generated = Command::new("ffmpeg")
            .args(["-v","error","-f","lavfi","-i","color=c=black:size=480x360:duration=4:rate=10,drawbox=color=yellow:x=0:y=0:w=iw:h=ih:t=fill:enable='gte(t,2.4)',setsar=4/3"])
            .arg(&input).status().await?;
        assert!(generated.success());
        let tagged = Command::new("ffmpeg")
            .args(["-v", "error", "-display_rotation:v:0", "90", "-i"])
            .arg(&input)
            .args(["-c", "copy"])
            .arg(&rotated)
            .status()
            .await?;
        assert!(tagged.success());
        for (source, expected) in [(&input, "640,360,1:1"), (&rotated, "270,480,1:1")] {
            let jpg = preview(Path::new("ffmpeg"), source, true)
                .await
                .context("missing poster")?;
            let probe = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=width,height,sample_aspect_ratio",
                    "-of",
                    "csv=p=0",
                ])
                .arg(&jpg)
                .output()
                .await?;
            assert_eq!(String::from_utf8(probe.stdout)?.trim(), expected);
            let pixel = Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(&jpg)
                .args([
                    "-vf",
                    "scale=1:1",
                    "-pix_fmt",
                    "rgb24",
                    "-c:v",
                    "rawvideo",
                    "-threads",
                    "1",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .output()
                .await?;
            assert_eq!(pixel.stdout.len(), 3);
            assert!(pixel.stdout[0] > 220 && pixel.stdout[1] > 220 && pixel.stdout[2] < 20);
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "needs ffmpeg and ffprobe"]
    async fn posters_are_cached_and_fit_landscape_portrait_and_square() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        for (resolution, expected) in [
            ("960x540", "720x406"),
            ("540x960", "406x720"),
            ("640x640", "640x640"),
        ] {
            let source = tmp.path().join(format!("{resolution}.mp4"));
            let status = tokio::process::Command::new("ffmpeg")
                .args(["-v", "error", "-f", "lavfi", "-i"])
                .arg(format!("color=c=teal:size={resolution}:duration=0.4"))
                .arg(&source)
                .status()
                .await?;
            assert!(status.success());
            let jpg = preview(Path::new("ffmpeg"), &source, true)
                .await
                .context("no preview")?;
            assert!(is_cached(&jpg));
            let reused = preview(Path::new("no-ffmpeg-should-be-needed"), &source, true).await;
            assert_eq!(reused.as_ref(), Some(&jpg));
            let probe = tokio::process::Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=width,height",
                    "-of",
                    "csv=p=0:s=x",
                ])
                .arg(&jpg)
                .output()
                .await?;
            let dimensions = String::from_utf8(probe.stdout)?;
            let (w, h) = dimensions.trim().split_once('x').unwrap();
            let (nw, nh) = expected.split_once('x').unwrap();
            assert!((w.parse::<i32>()? - nw.parse::<i32>()?).abs() <= 2);
            assert!((h.parse::<i32>()? - nh.parse::<i32>()?).abs() <= 2);
        }
        Ok(())
    }
}
