use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{anyhow, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use dirs;
use id3::{Tag, TagLike};
use serde::Serialize;
use serde_json::{Deserializer, Value};
use tauri::AppHandle;
use tokio::fs;
use tracing::debug;
use unicode_normalization::UnicodeNormalization;

pub fn normalize_source(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("youtube") {
        "youtube"
    } else if lower.contains("soundcloud") {
        "soundcloud"
    } else if lower.contains("tiktok") {
        "tiktok"
    } else if lower.contains("twitch") {
        "twitch"
    } else if lower.contains("instagram") {
        "instagram"
    } else if lower.contains("twitter") || lower.contains("x:") {
        "twitter"
    } else if lower.contains("podcast") || lower.contains("rss") {
        "rss"
    } else {
        "unknown"
    }
}

#[derive(Debug, Clone, Copy)]
pub enum BinaryKind {
    YtDlp,
    Ffmpeg,
    Ffprobe,
    LibVlc,
}

impl BinaryKind {
    pub fn filename(self) -> &'static str {
        match (self, env::consts::OS) {
            (BinaryKind::YtDlp, "windows") => "yt-dlp.exe",
            (BinaryKind::YtDlp, "macos") => "yt-dlp_macos",
            (BinaryKind::YtDlp, _) => "yt-dlp",
            (BinaryKind::Ffmpeg, "windows") => "ffmpeg.exe",
            (BinaryKind::Ffmpeg, _) => "ffmpeg",
            (BinaryKind::Ffprobe, "windows") => "ffprobe.exe",
            (BinaryKind::Ffprobe, _) => "ffprobe",
            (BinaryKind::LibVlc, "windows") => "libvlc.dll",
            (BinaryKind::LibVlc, "macos") => "libvlc.dylib",
            (BinaryKind::LibVlc, _) => "libvlc.so",
        }
    }

    fn version_args(self) -> Option<&'static [&'static str]> {
        match self {
            BinaryKind::YtDlp => Some(&["--version"]),
            BinaryKind::Ffmpeg => Some(&["-version"]),
            BinaryKind::Ffprobe => Some(&["-version"]),
            BinaryKind::LibVlc => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BinaryStatus {
    pub present: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

pub fn probe_binary(app: &AppHandle, kind: BinaryKind) -> BinaryStatus {
    let resource_path = resolve_binary(app, kind);

    match resource_path {
        Some(path) => {
            let exists = path.exists();
            let version = if exists {
                extract_version(&path, kind)
            } else {
                None
            };

            BinaryStatus {
                present: exists,
                path: Some(path.display().to_string()),
                version,
            }
        }
        None => BinaryStatus {
            present: false,
            path: None,
            version: None,
        },
    }
}

fn resolve_binary(app: &AppHandle, kind: BinaryKind) -> Option<PathBuf> {
    let filenames = candidate_filenames(kind);

    if let Some(resource_root) = app.path_resolver().resource_dir() {
        debug!(
            target = "ultimate_downloader",
            root = %resource_root.display(),
            "resource root"
        );
        for relative in candidate_relatives(kind) {
            for filename in &filenames {
                let path = resource_root.join(&relative).join(filename);
                debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    "trying resource path"
                );
                if path.exists() {
                    debug!(
                        target = "ultimate_downloader",
                        path = %path.display(),
                        "selected resource binary"
                    );
                    return Some(path);
                }
            }
        }
    }

    let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    for relative in candidate_relatives(kind) {
        for filename in &filenames {
            let path = dev_root.join(&relative).join(filename);
            debug!(
                target = "ultimate_downloader",
                path = %path.display(),
                "trying dev path"
            );
            if path.exists() {
                debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    "selected dev binary"
                );
                return Some(path);
            }
        }
    }

    if matches!(kind, BinaryKind::LibVlc) {
        for dir in libvlc_candidate_dirs() {
            if dir.is_file() {
                let path = dir;
                debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    "selected libVLC from explicit file path"
                );
                return Some(path);
            }

            for filename in &filenames {
                let path = dir.join(filename);
                debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    "trying libVLC system path"
                );
                if path.exists() {
                    debug!(
                        target = "ultimate_downloader",
                        path = %path.display(),
                        "selected libVLC system binary"
                    );
                    return Some(path);
                }
            }
        }
    }

    if let Some(path) = find_in_path(&filenames) {
        debug!(
            target = "ultimate_downloader",
            path = %path.display(),
            "using system binary"
        );
        return Some(path);
    }

    None
}

fn candidate_relatives(kind: BinaryKind) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let base_dirs = [PathBuf::from("bin"), PathBuf::from("resources/bin")];
    for base in &base_dirs {
        push_relative(&mut dirs, base.clone());
    }

    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let mut platform_suffixes: Vec<&'static str> = Vec::new();

    match (os, arch) {
        ("windows", "x86_64") | ("windows", "amd64") => platform_suffixes.extend(["win-x64"]),
        ("windows", "aarch64") | ("windows", "arm64") => platform_suffixes.push("win-arm64"),
        ("windows", other) if other.starts_with("x86") => platform_suffixes.push("win-x86"),
        ("linux", "x86_64") => platform_suffixes.push("linux-x64"),
        ("linux", "aarch64") | ("linux", "arm64") => platform_suffixes.push("linux-arm64"),
        ("macos", "aarch64") | ("macos", "arm64") => platform_suffixes.push("macos-arm64"),
        ("macos", "x86_64") => platform_suffixes.push("macos-x64"),
        _ => {}
    }

    for suffix in &platform_suffixes {
        for base in &base_dirs {
            push_relative(&mut dirs, base.join(suffix));
        }
    }

    if matches!(kind, BinaryKind::LibVlc) {
        let lib_candidates = ["libvlc", "vlc", "vlc/bin"];
        for sub in &lib_candidates {
            for base in &base_dirs {
                push_relative(&mut dirs, base.join(sub));
            }
            for suffix in &platform_suffixes {
                for base in &base_dirs {
                    push_relative(&mut dirs, base.join(suffix).join(sub));
                }
            }
        }
    }

    dirs
}

fn candidate_filenames(kind: BinaryKind) -> Vec<String> {
    let mut names = vec![kind.filename().to_string()];

    match kind {
        BinaryKind::YtDlp => {
            push_unique(&mut names, "yt-dlp");
            push_unique(&mut names, "yt-dlp.exe");
            push_unique(&mut names, "yt-dlp_macos");
            push_unique(&mut names, "yt-dlp_linux");
        }
        BinaryKind::Ffmpeg => {
            push_unique(&mut names, "ffmpeg");
            push_unique(&mut names, "ffmpeg.exe");
        }
        BinaryKind::Ffprobe => {
            push_unique(&mut names, "ffprobe");
            push_unique(&mut names, "ffprobe.exe");
        }
        BinaryKind::LibVlc => {
            push_unique(&mut names, "libvlc.dll");
            push_unique(&mut names, "libvlc.so");
            push_unique(&mut names, "libvlc.dylib");
        }
    }

    names
}

fn push_unique(names: &mut Vec<String>, candidate: &str) {
    if !names.iter().any(|existing| existing == candidate) {
        names.push(candidate.to_string());
    }
}

fn push_relative(target: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !target.iter().any(|existing| existing == &candidate) {
        target.push(candidate);
    }
}

fn find_in_path(filenames: &[String]) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;

    for dir in env::split_paths(&path_var) {
        for name in filenames {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn extract_version(path: &PathBuf, kind: BinaryKind) -> Option<String> {
    let args = kind.version_args()?;
    let output = Command::new(path).args(args).output().ok()?;

    if output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !stdout.is_empty() {
            return Some(stdout);
        }
    }
    None
}

pub async fn analyze_with_ytdlp(app: &AppHandle, url: &str) -> Result<Value> {
    let path =
        resolve_binary(app, BinaryKind::YtDlp).ok_or_else(|| anyhow!("yt-dlp introuvable"))?;
    if !path.exists() {
        return Err(anyhow!("yt-dlp introuvable"));
    }

    let binary_path = path.clone();
    let url_owned = url.to_string();

    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(binary_path)
            .arg("--dump-json")
            .arg("--no-playlist")
            .arg("--playlist-items")
            .arg("1")
            .arg("--no-warnings")
            .arg("--ignore-config")
            .arg(&url_owned)
            .output()
    })
    .await
    .map_err(|err| anyhow!("execution yt-dlp bloquee: {}", err))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        if stderr.is_empty() {
            return Err(anyhow!("yt-dlp a retourne un code d'erreur"));
        }
        return Err(anyhow!("yt-dlp a retourne un code d'erreur : {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    if stdout_trimmed.is_empty() {
        return Err(anyhow!("yt-dlp a retourne un resultat vide"));
    }
    let mut stream = Deserializer::from_str(stdout_trimmed).into_iter::<Value>();
    match stream.next() {
        Some(Ok(value)) => Ok(value),
        Some(Err(error)) => Err(anyhow!(error)),
        None => Err(anyhow!("yt-dlp a retourne un resultat vide")),
    }
}

pub fn binary_path(app: &AppHandle, kind: BinaryKind) -> Option<PathBuf> {
    resolve_binary(app, kind)
}

fn libvlc_candidate_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    for path in libvlc_dirs_from_env() {
        push_unique_dir(&mut dirs, path);
    }
    for path in libvlc_dirs_from_os() {
        push_unique_dir(&mut dirs, path);
    }

    dirs
}

fn libvlc_dirs_from_env() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Ok(value) = env::var("VLC_PATH") {
        dirs.extend(split_paths(value));
    }
    if let Ok(value) = env::var("LIBVLC_PATH") {
        dirs.extend(split_paths(value));
    }
    if let Ok(value) = env::var("VLC_PLUGIN_PATH") {
        for plugin_dir in split_paths(value) {
            if let Some(parent) = plugin_dir.parent() {
                let parent = parent.to_path_buf();
                if parent.exists() {
                    dirs.push(parent);
                }
            }
        }
    }
    if let Ok(value) = env::var("VLC_SDK_PATH") {
        let base = PathBuf::from(value);
        let mut candidates = vec![base.clone()];
        candidates.push(base.join("lib"));
        candidates.push(base.join("sdk").join("lib"));
        for candidate in candidates {
            if candidate.exists() {
                dirs.push(candidate);
            }
        }
    }

    dirs
}

#[cfg(target_os = "windows")]
fn libvlc_dirs_from_os() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Some(program_files) = env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(program_files).join("VideoLAN").join("VLC"));
    }
    if let Some(program_files_x86) = env::var_os("ProgramFiles(x86)") {
        dirs.push(
            PathBuf::from(program_files_x86)
                .join("VideoLAN")
                .join("VLC"),
        );
    }
    if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
        dirs.push(
            PathBuf::from(local_app_data)
                .join("Programs")
                .join("VideoLAN")
                .join("VLC"),
        );
    }

    dirs
}

#[cfg(all(target_os = "linux", not(target_os = "windows")))]
fn libvlc_dirs_from_os() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let arch_dir = match env::var("VLC_LIB_ARCH_DIR") {
        Ok(value) if !value.trim().is_empty() => Some(PathBuf::from(value)),
        _ => None,
    };
    if let Some(dir) = arch_dir {
        dirs.push(dir);
    }

    let candidates = [
        PathBuf::from("/usr/lib/x86_64-linux-gnu"),
        PathBuf::from("/usr/lib64"),
        PathBuf::from("/usr/lib"),
        PathBuf::from("/usr/local/lib"),
    ];
    for candidate in candidates {
        if candidate.exists() {
            dirs.push(candidate);
        }
    }

    let plugin_candidates = [
        PathBuf::from("/usr/lib/x86_64-linux-gnu/vlc"),
        PathBuf::from("/usr/lib64/vlc"),
        PathBuf::from("/usr/lib/vlc"),
        PathBuf::from("/usr/local/lib/vlc"),
    ];
    for plugin_dir in plugin_candidates {
        if plugin_dir.exists() {
            dirs.push(plugin_dir);
        }
    }

    dirs
}

#[cfg(all(not(target_os = "windows"), not(target_os = "linux")))]
fn libvlc_dirs_from_os() -> Vec<PathBuf> {
    Vec::new()
}

fn push_unique_dir(target: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !candidate.exists() {
        return;
    }

    let canonical = if candidate.is_file() {
        candidate
    } else {
        candidate
    };

    if !target.iter().any(|existing| existing == &canonical) {
        target.push(canonical);
    }
}

fn split_paths(value: String) -> Vec<PathBuf> {
    let os_value = std::ffi::OsString::from(value);
    env::split_paths(&os_value)
        .filter(|path| !path.as_os_str().is_empty())
        .collect()
}

pub fn default_output_dir(target: &str) -> PathBuf {
    let candidate = if target.eq_ignore_ascii_case("audio") {
        dirs::audio_dir().or_else(|| dirs::home_dir().map(|home| home.join("Music")))
    } else {
        dirs::video_dir().or_else(|| dirs::home_dir().map(|home| home.join("Videos")))
    };

    candidate.unwrap_or_else(|| std::env::temp_dir().join("UltimateDownloader"))
}

pub async fn discover_downloaded_file(
    output_dir: &PathBuf,
    job_id: &str,
) -> Result<Option<PathBuf>> {
    let mut entries = fs::read_dir(output_dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let file_name = entry.file_name();
        let file_name = file_name.to_string_lossy();
        if file_name.starts_with(job_id) && !file_name.ends_with(".part") {
            return Ok(Some(entry.path()));
        }
    }
    Ok(None)
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct DownloadRequest {
    pub url: String,
    pub target: String,
    pub audio_format: Option<String>,
    pub video_format: Option<String>,
    pub format_selector: Option<String>,
    pub output_dir: Option<PathBuf>,
    pub playlist_items: Option<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize)]
pub struct DownloadOutcome {
    pub output_path: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub inferred_title: Option<String>,
    pub inferred_artist: Option<String>,
    pub artwork_data_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MediaTagSummary {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub duration_sec: Option<u64>,
    pub container: Option<String>,
    pub cover_data_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PlaylistEntry {
    pub id: String,
    pub title: String,
    pub url: String,
    pub duration_sec: Option<u64>,
    pub uploader: Option<String>,
    pub thumb_url: Option<String>,
    pub index: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct PlaylistDetails {
    pub id: String,
    pub title: String,
    pub uploader: Option<String>,
    pub thumb_url: Option<String>,
    pub entries: Vec<PlaylistEntry>,
    pub source: String,
}

#[allow(dead_code)]
pub async fn download_media(
    _app: &AppHandle,
    _request: DownloadRequest,
) -> Result<DownloadOutcome> {
    Err(anyhow!("download pipeline not implemented"))
}

fn normalize_tag_value(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.nfc().collect::<String>())
}

fn picture_to_data_url(picture: &id3::frame::Picture) -> Option<String> {
    if picture.data.is_empty() {
        return None;
    }
    let mime = if picture.mime_type.trim().is_empty() {
        "image/jpeg"
    } else {
        picture.mime_type.trim()
    };
    let encoded = BASE64_STANDARD.encode(&picture.data);
    Some(format!("data:{};base64,{}", mime, encoded))
}

pub async fn extract_media_tag_summary(app: &AppHandle, path: &Path) -> Result<MediaTagSummary> {
    let conversion = prepare_conversion(app, path).await?;
    let meta = conversion.meta;

    let mut title = meta.title.and_then(|value| normalize_tag_value(&value));
    let mut artist = meta.artist.and_then(|value| normalize_tag_value(&value));

    let mut cover_data_url = None;

    if let Some(extension) = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
    {
        if extension == "mp3" {
            if let Ok(tag) = Tag::read_from_path(path) {
                if title.is_none() {
                    title = tag.title().and_then(normalize_tag_value);
                }
                if artist.is_none() {
                    artist = tag
                        .artist()
                        .and_then(normalize_tag_value)
                        .or_else(|| tag.album_artist().and_then(normalize_tag_value));
                }
                if let Some(picture) = tag.pictures().next() {
                    cover_data_url = picture_to_data_url(picture);
                }
            }
        }
    }

    Ok(MediaTagSummary {
        title,
        artist,
        duration_sec: meta.duration_sec,
        container: meta.container,
        cover_data_url,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct ProbeStream {
    pub index: u32,
    pub kind: String,
    pub codec: Option<String>,
    pub codec_long: Option<String>,
    pub bitrate: Option<u64>,
    pub channels: Option<u32>,
    pub sample_rate: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProbeMeta {
    pub kind: String,
    pub container: Option<String>,
    pub duration_sec: Option<u64>,
    pub bitrate: Option<u64>,
    pub size_bytes: Option<u64>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub streams: Vec<ProbeStream>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConversionSuggestion {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub container: String,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConversionPreparation {
    pub meta: ProbeMeta,
    pub suggestions: Vec<ConversionSuggestion>,
}

pub async fn prepare_conversion(app: &AppHandle, path: &Path) -> Result<ConversionPreparation> {
    let ffprobe_path =
        resolve_binary(app, BinaryKind::Ffprobe).ok_or_else(|| anyhow!("ffprobe introuvable"))?;
    if !ffprobe_path.exists() {
        return Err(anyhow!("ffprobe introuvable"));
    }

    let path_buf = path.to_path_buf();
    let binary_path = ffprobe_path.clone();

    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(binary_path)
            .arg("-v")
            .arg("error")
            .arg("-show_streams")
            .arg("-show_format")
            .arg("-print_format")
            .arg("json")
            .arg(path_buf)
            .output()
    })
    .await
    .map_err(|err| anyhow!("exécution ffprobe bloquée: {}", err))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        if stderr.is_empty() {
            return Err(anyhow!("ffprobe a retourné un code d'erreur"));
        }
        return Err(anyhow!("ffprobe a retourné un code d'erreur : {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    if stdout_trimmed.is_empty() {
        return Err(anyhow!("aucune donnée retournée par ffprobe"));
    }

    let value: Value =
        serde_json::from_str(stdout_trimmed).context("ffprobe a retourné un JSON invalide")?;
    let meta = parse_probe_meta(&value)?;
    let suggestions = build_conversion_suggestions(&meta);

    Ok(ConversionPreparation { meta, suggestions })
}

fn parse_probe_meta(value: &Value) -> Result<ProbeMeta> {
    let format = value
        .get("format")
        .and_then(Value::as_object)
        .ok_or_else(|| anyhow!("ffprobe: objet format absent"))?;

    let container = format
        .get("format_name")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let duration_sec = format
        .get("duration")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<f64>().ok())
        .map(|d| d.max(0.0) as u64);
    let bitrate = format
        .get("bit_rate")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());
    let size_bytes = format
        .get("size")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());

    let tags = format.get("tags").and_then(Value::as_object);
    let title = tags
        .and_then(|tags| tags.get("title"))
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let artist = tags
        .and_then(|tags| tags.get("artist"))
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let album = tags
        .and_then(|tags| tags.get("album"))
        .and_then(Value::as_str)
        .map(|s| s.to_string());

    let streams_value = value
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("ffprobe: streams manquants"))?;

    let mut streams = Vec::new();
    for stream in streams_value {
        let codec_type = stream
            .get("codec_type")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        let index = stream
            .get("index")
            .and_then(Value::as_i64)
            .unwrap_or_default();
        let codec = stream
            .get("codec_name")
            .and_then(Value::as_str)
            .map(|s| s.to_string());
        let codec_long = stream
            .get("codec_long_name")
            .and_then(Value::as_str)
            .map(|s| s.to_string());
        let bitrate = stream
            .get("bit_rate")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<u64>().ok());
        let channels = stream
            .get("channels")
            .and_then(Value::as_i64)
            .map(|c| c.max(0) as u32);
        let sample_rate = stream
            .get("sample_rate")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<u32>().ok());
        let width = stream
            .get("width")
            .and_then(Value::as_i64)
            .map(|w| w.max(0) as u32);
        let height = stream
            .get("height")
            .and_then(Value::as_i64)
            .map(|h| h.max(0) as u32);
        let fps = stream
            .get("r_frame_rate")
            .and_then(Value::as_str)
            .and_then(parse_fps);

        streams.push(ProbeStream {
            index: index.max(0) as u32,
            kind: codec_type,
            codec,
            codec_long,
            bitrate,
            channels,
            sample_rate,
            width,
            height,
            fps,
        });
    }

    let mut has_video = false;
    let mut has_audio = false;
    for stream in &streams {
        match stream.kind.as_str() {
            "video" => has_video = true,
            "audio" => has_audio = true,
            _ => {}
        }
    }

    let kind = if has_video {
        "video"
    } else if has_audio {
        "audio"
    } else {
        "unknown"
    }
    .to_string();

    Ok(ProbeMeta {
        kind,
        container,
        duration_sec,
        bitrate,
        size_bytes,
        title,
        artist,
        album,
        streams,
    })
}

fn build_conversion_suggestions(meta: &ProbeMeta) -> Vec<ConversionSuggestion> {
    let mut suggestions = Vec::new();
    if meta.kind == "video" {
        suggestions.push(ConversionSuggestion {
            id: "video_mp4_h264".into(),
            label: "MP4 (H.264 + AAC)".into(),
            kind: "video".into(),
            container: "mp4".into(),
            video_codec: Some("libx264".into()),
            audio_codec: Some("aac".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "video_mkv_h265".into(),
            label: "MKV (H.265 + AAC)".into(),
            kind: "video".into(),
            container: "mkv".into(),
            video_codec: Some("libx265".into()),
            audio_codec: Some("aac".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "video_webm_vp9".into(),
            label: "WebM (VP9 + Opus)".into(),
            kind: "video".into(),
            container: "webm".into(),
            video_codec: Some("libvpx-vp9".into()),
            audio_codec: Some("libopus".into()),
            mode: "encode".into(),
        });
        if let Some(container) = meta.container.as_deref() {
            suggestions.push(ConversionSuggestion {
                id: "video_remux".into(),
                label: format!("Remux ({})", container.to_uppercase()),
                kind: "video".into(),
                container: container.to_string(),
                video_codec: None,
                audio_codec: None,
                mode: "remux".into(),
            });
        }
    } else {
        suggestions.push(ConversionSuggestion {
            id: "audio_mp3".into(),
            label: "MP3 (320 kb/s)".into(),
            kind: "audio".into(),
            container: "mp3".into(),
            video_codec: None,
            audio_codec: Some("libmp3lame".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "audio_aac".into(),
            label: "AAC (M4A)".into(),
            kind: "audio".into(),
            container: "m4a".into(),
            video_codec: None,
            audio_codec: Some("aac".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "audio_opus".into(),
            label: "Opus (VBR)".into(),
            kind: "audio".into(),
            container: "opus".into(),
            video_codec: None,
            audio_codec: Some("libopus".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "audio_flac".into(),
            label: "FLAC (sans perte)".into(),
            kind: "audio".into(),
            container: "flac".into(),
            video_codec: None,
            audio_codec: Some("flac".into()),
            mode: "encode".into(),
        });
        suggestions.push(ConversionSuggestion {
            id: "audio_wav".into(),
            label: "WAV (PCM)".into(),
            kind: "audio".into(),
            container: "wav".into(),
            video_codec: None,
            audio_codec: Some("pcm_s16le".into()),
            mode: "encode".into(),
        });
    }

    suggestions
}

fn parse_fps(value: &str) -> Option<f32> {
    if value.contains('/') {
        let parts: Vec<&str> = value.split('/').collect();
        if parts.len() == 2 {
            let num = parts[0].parse::<f32>().ok()?;
            let den = parts[1].parse::<f32>().ok()?;
            if den.abs() > f32::EPSILON {
                return Some((num / den).abs());
            }
        }
        None
    } else {
        value.parse::<f32>().ok()
    }
}

pub async fn inspect_playlist(app: &AppHandle, url: &str) -> Result<Option<PlaylistDetails>> {
    let path =
        resolve_binary(app, BinaryKind::YtDlp).ok_or_else(|| anyhow!("yt-dlp introuvable"))?;
    if !path.exists() {
        return Err(anyhow!("yt-dlp introuvable"));
    }

    let flat_value = dump_playlist_json(path.clone(), url, true).await?;
    let Some(flat_value) = flat_value else {
        return Ok(None);
    };
    let parsed = parse_playlist_value(&flat_value)?;
    let Some((details, needs_full)) = parsed else {
        return Ok(None);
    };

    if !needs_full {
        return Ok(Some(details));
    }

    let full_value = dump_playlist_json(path, url, false).await?;
    let Some(full_value) = full_value else {
        return Ok(Some(details));
    };
    let full_parsed = parse_playlist_value(&full_value)?;
    let Some((full_details, _)) = full_parsed else {
        return Ok(Some(details));
    };

    Ok(Some(full_details))
}

async fn dump_playlist_json(
    binary_path: PathBuf,
    url: &str,
    use_flat: bool,
) -> Result<Option<Value>> {
    let url_owned = url.to_string();

    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(binary_path);
        command
            .arg("--dump-single-json")
            .arg("--no-warnings")
            .arg("--ignore-config");
        if use_flat {
            command.arg("--flat-playlist");
        }
        command.arg(&url_owned).output()
    })
    .await
    .map_err(|err| anyhow!("execution yt-dlp bloquee: {}", err))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        if stderr.is_empty() {
            return Err(anyhow!("yt-dlp a retourne un code d'erreur"));
        }
        return Err(anyhow!("yt-dlp a retourne un code d'erreur : {}", stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    if stdout_trimmed.is_empty() {
        return Ok(None);
    }
    let value: Value = serde_json::from_str(stdout_trimmed)?;
    Ok(Some(value))
}

fn parse_playlist_value(value: &Value) -> Result<Option<(PlaylistDetails, bool)>> {
    let kind = value
        .get("_type")
        .and_then(Value::as_str)
        .unwrap_or("video")
        .to_ascii_lowercase();
    if kind != "playlist" {
        return Ok(None);
    }

    let source_raw = value
        .get("extractor")
        .or_else(|| value.get("extractor_key"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let source = normalize_source(source_raw).to_string();

    let entries_value = match value.get("entries").and_then(Value::as_array) {
        Some(entries) => entries,
        None => return Ok(None),
    };

    let playlist_thumb = value
        .get("thumbnails")
        .and_then(Value::as_array)
        .and_then(|list| {
            list.iter()
                .find_map(|thumb| thumb.get("url").and_then(Value::as_str))
        })
        .map(|value| value.to_string());
    let playlist_uploader = value
        .get("uploader")
        .or_else(|| value.get("channel"))
        .and_then(Value::as_str)
        .map(|value| value.to_string());

    let mut entries = Vec::new();
    let mut missing_titles = 0usize;

    for (position, entry) in entries_value.iter().enumerate() {
        let id = match entry.get("id").and_then(Value::as_str) {
            Some(id) => id.to_string(),
            None => continue,
        };
        let title_value = entry.get("title").and_then(Value::as_str);
        if title_value.is_none() {
            missing_titles += 1;
        }
        let title = title_value
            .map(|value| value.to_string())
            .unwrap_or_else(|| format!("Piste {}", position + 1));

        let url_value = entry
            .get("url")
            .or_else(|| entry.get("webpage_url"))
            .and_then(Value::as_str);
        let url = match url_value {
            Some(url) if !url.is_empty() => url.to_string(),
            _ => continue,
        };

        let duration_sec = entry
            .get("duration")
            .and_then(Value::as_f64)
            .map(|value| value.max(0.0) as u64);
        let uploader = entry
            .get("uploader")
            .or_else(|| entry.get("channel"))
            .and_then(Value::as_str)
            .map(|value| value.to_string());
        let thumb_url = entry
            .get("thumbnails")
            .and_then(Value::as_array)
            .and_then(|list| {
                list.iter()
                    .find_map(|thumb| thumb.get("url").and_then(Value::as_str))
            })
            .map(|value| value.to_string());
        let index = entry
            .get("playlist_index")
            .or_else(|| entry.get("playlistIndex"))
            .or_else(|| entry.get("index"))
            .and_then(Value::as_u64)
            .map(|value| value as u32)
            .or_else(|| Some(position as u32 + 1));

        entries.push(PlaylistEntry {
            id,
            title,
            url,
            duration_sec,
            uploader,
            thumb_url,
            index,
        });
    }

    if entries.is_empty() {
        return Ok(None);
    }

    let playlist_title = value
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Playlist")
        .to_string();
    let playlist_id = value
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("playlist")
        .to_string();

    let entries_len = entries.len();

    let details = PlaylistDetails {
        id: playlist_id,
        title: playlist_title,
        uploader: playlist_uploader,
        thumb_url: playlist_thumb,
        entries,
        source,
    };

    let needs_full = missing_titles * 2 >= entries_len;

    Ok(Some((details, needs_full)))
}
