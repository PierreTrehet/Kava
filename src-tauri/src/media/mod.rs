use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{anyhow, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use directories::ProjectDirs;
use dirs;
use id3::{Tag, TagLike};
use serde::Serialize;
use serde_json::{Deserializer, Map, Value};
use tauri::AppHandle;
use tokio::fs;
use tracing::{debug, warn};
use unicode_normalization::UnicodeNormalization;

use crate::process::configure_background_command;

pub const YOUTUBE_EXTRACTOR_ARGS: &str = "";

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
    Mpv,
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
            (BinaryKind::Mpv, "windows") => "mpv.exe",
            (BinaryKind::Mpv, "macos") => "mpv",
            (BinaryKind::Mpv, _) => "mpv",
        }
    }

    fn version_args(self) -> Option<&'static [&'static str]> {
        match self {
            BinaryKind::YtDlp => Some(&["--version"]),
            BinaryKind::Ffmpeg => Some(&["-version"]),
            BinaryKind::Ffprobe => Some(&["-version"]),
            BinaryKind::Mpv => Some(&["--version"]),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BinarySource {
    Runtime,
    Bundled,
    System,
    Missing,
}

impl BinarySource {}

#[derive(Debug, Clone)]
struct ResolvedBinary {
    path: PathBuf,
    source: BinarySource,
}

#[derive(Debug, Clone, Serialize)]
pub struct BinaryStatus {
    pub present: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub source: BinarySource,
}

pub fn probe_binary(app: &AppHandle, kind: BinaryKind) -> BinaryStatus {
    match resolve_binary_candidate(app, kind) {
        Some(resolved) => BinaryStatus {
            present: resolved.path.exists(),
            path: Some(resolved.path.display().to_string()),
            version: extract_version(&resolved.path, kind),
            source: resolved.source,
        },
        None => BinaryStatus {
            present: false,
            path: None,
            version: None,
            source: BinarySource::Missing,
        },
    }
}

pub fn runtime_bin_dir() -> PathBuf {
    let platform_dir = platform_dir_name();
    if let Some(project_dirs) = ProjectDirs::from("com", "Kava", "Kava")
    {
        return project_dirs.data_dir().join("bin").join(platform_dir);
    }

    env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".kava")
        .join("bin")
        .join(platform_dir)
}

fn resolve_binary(app: &AppHandle, kind: BinaryKind) -> Option<PathBuf> {
    resolve_binary_candidate(app, kind).map(|resolved| resolved.path)
}

fn resolve_binary_candidate(app: &AppHandle, kind: BinaryKind) -> Option<ResolvedBinary> {
    let filenames = candidate_filenames(kind);
    let runtime_root = runtime_bin_dir();

    if let Some(path) = find_in_roots(&[runtime_root], &filenames) {
        debug!(
            target = "kava",
            path = %path.display(),
            "selected runtime binary"
        );
        return Some(ResolvedBinary {
            path,
            source: BinarySource::Runtime,
        });
    }

    if let Some(resource_root) = app.path_resolver().resource_dir() {
        debug!(
            target = "kava",
            root = %resource_root.display(),
            "resource root"
        );
        let resource_roots = candidate_search_roots(&resource_root, kind);
        if let Some(path) = find_in_roots(&resource_roots, &filenames) {
            debug!(
                target = "kava",
                path = %path.display(),
                "selected bundled binary"
            );
            return Some(ResolvedBinary {
                path,
                source: BinarySource::Bundled,
            });
        }
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let dev_roots = candidate_search_roots(&manifest_dir, kind);
    if let Some(path) = find_in_roots(&dev_roots, &filenames) {
        debug!(
            target = "kava",
            path = %path.display(),
            "selected dev binary"
        );
        return Some(ResolvedBinary {
            path,
            source: BinarySource::Bundled,
        });
    }

    if let Some(path) = find_in_path(&filenames) {
        debug!(
            target = "kava",
            path = %path.display(),
            "using system binary"
        );
        return Some(ResolvedBinary {
            path,
            source: BinarySource::System,
        });
    }

    None
}

fn platform_dir_name() -> &'static str {
    match (env::consts::OS, env::consts::ARCH) {
        ("windows", "x86_64") | ("windows", "amd64") => "win-x64",
        ("windows", "aarch64") | ("windows", "arm64") => "win-arm64",
        ("windows", other) if other.starts_with("x86") => "win-x86",
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") | ("linux", "arm64") => "linux-arm64",
        ("macos", "aarch64") | ("macos", "arm64") => "macos-arm64",
        ("macos", "x86_64") => "macos-x64",
        _ => "generic",
    }
}

fn platform_suffixes() -> Vec<&'static str> {
    match (env::consts::OS, env::consts::ARCH) {
        ("windows", "x86_64") | ("windows", "amd64") => vec!["win-x64"],
        ("windows", "aarch64") | ("windows", "arm64") => vec!["win-arm64"],
        ("windows", other) if other.starts_with("x86") => vec!["win-x86"],
        ("linux", "x86_64") => vec!["linux-x64"],
        ("linux", "aarch64") | ("linux", "arm64") => vec!["linux-arm64"],
        ("macos", "aarch64") | ("macos", "arm64") => vec!["macos-arm64"],
        ("macos", "x86_64") => vec!["macos-x64"],
        _ => Vec::new(),
    }
}

fn candidate_search_roots(base: &Path, kind: BinaryKind) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let base_dirs = [PathBuf::from("bin"), PathBuf::from("resources/bin")];
    for base_dir in &base_dirs {
        push_unique_path(&mut dirs, base.join(base_dir));
    }

    for suffix in platform_suffixes() {
        for base_dir in &base_dirs {
            push_unique_path(&mut dirs, base.join(base_dir).join(suffix));
        }
    }

    if matches!(kind, BinaryKind::Mpv) {
        for sub in ["mpv", "mpv-player"] {
            for base_dir in &base_dirs {
                push_unique_path(&mut dirs, base.join(base_dir).join(sub));
            }
            for suffix in platform_suffixes() {
                for base_dir in &base_dirs {
                    push_unique_path(&mut dirs, base.join(base_dir).join(suffix).join(sub));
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
        BinaryKind::Mpv => {
            push_unique(&mut names, "mpv.exe");
            push_unique(&mut names, "mpv.com");
            push_unique(&mut names, "mpv");
        }
    }

    names
}

fn push_unique(names: &mut Vec<String>, candidate: &str) {
    if !names.iter().any(|existing| existing == candidate) {
        names.push(candidate.to_string());
    }
}

fn push_unique_path(target: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !target.iter().any(|existing| existing == &candidate) {
        target.push(candidate);
    }
}

fn find_in_roots(roots: &[PathBuf], filenames: &[String]) -> Option<PathBuf> {
    for root in roots {
        for name in filenames {
            let candidate = root.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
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

fn extract_version(path: &Path, kind: BinaryKind) -> Option<String> {
    let args = kind.version_args()?;
    let mut command = Command::new(path);
    configure_background_command(&mut command);
    let output = command.args(args).output().ok()?;

    if output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !stdout.is_empty() {
            return Some(stdout);
        }
    }
    None
}

async fn spawn_analyze_command(
    binary_path: &PathBuf,
    url: &str,
    extra_args: &[&str],
) -> Result<std::process::Output> {
    let binary_clone = binary_path.clone();
    let url_owned = url.to_string();
    let args_vec = extra_args
        .iter()
        .map(|arg| (*arg).to_string())
        .collect::<Vec<_>>();

    tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(binary_clone);
        configure_background_command(&mut command);
        for arg in &args_vec {
            command.arg(arg);
        }
        if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
            command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
        }
        command.arg(&url_owned);
        command.output()
    })
    .await
    .map_err(|err| anyhow!("execution yt-dlp bloquee: {}", err))?
    .map_err(|err| anyhow!("execution yt-dlp bloquee: {}", err))
}

pub async fn analyze_with_ytdlp(app: &AppHandle, url: &str) -> Result<Value> {
    let path =
        resolve_binary(app, BinaryKind::YtDlp).ok_or_else(|| anyhow!("yt-dlp introuvable"))?;
    if !path.exists() {
        return Err(anyhow!("yt-dlp introuvable"));
    }

    let binary_path = path.clone();
    let url_owned = url.to_string();

    let base_args = [
        "--dump-json",
        "--no-playlist",
        "--skip-download",
        "--no-warnings",
        "--ignore-config",
        "--no-check-formats",
        "--ignore-no-formats-error",
    ];

    let mut output = spawn_analyze_command(&binary_path, &url_owned, &base_args).await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        if stderr.contains("Requested format is not available") {
            warn!(
                target = "kava",
                url = %url_owned,
                "yt-dlp returned unavailable format during analysis, retrying with fallback selector"
            );
            let fallback_args = [
                "--dump-json",
                "--no-playlist",
                "--skip-download",
                "--no-warnings",
                "--ignore-config",
                "--no-check-formats",
                "--ignore-no-formats-error",
                "--allow-unplayable-formats",
                "--format",
                "best",
            ];
            output = spawn_analyze_command(&binary_path, &url_owned, &fallback_args).await?;
        }
    }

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

pub fn default_output_dir(target: &str) -> PathBuf {
    let candidate = if target.eq_ignore_ascii_case("audio") {
        dirs::audio_dir()
            .or_else(|| dirs::home_dir().map(|home| home.join("Music")))
            .map(|dir| dir.join("Kava"))
    } else {
        dirs::video_dir()
            .or_else(|| dirs::home_dir().map(|home| home.join("Videos")))
            .map(|dir| dir.join("Kava"))
    };

    candidate.unwrap_or_else(|| std::env::temp_dir().join("Kava"))
}

pub async fn discover_downloaded_file(
    output_dir: &PathBuf,
    job_id: &str,
) -> Result<Option<PathBuf>> {
    let mut entries = fs::read_dir(output_dir).await?;
    let mut best_path: Option<PathBuf> = None;
    let mut best_priority: u8 = u8::MAX;
    let mut best_fragment = true;
    let mut best_size: u64 = 0;
    let prefix = format!("{}__", job_id);

    while let Some(entry) = entries.next_entry().await? {
        let file_name_os = entry.file_name();
        let file_name = file_name_os.to_string_lossy();
        if !file_name.starts_with(&prefix) || file_name.ends_with(".part") {
            continue;
        }

        if file_name.ends_with(".info.json")
            || file_name.ends_with(".description")
            || file_name.ends_with(".annotations.xml")
        {
            continue;
        }

        let extension = entry
            .path()
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase());

        let extension = match extension {
            Some(ext) => ext,
            None => continue,
        };

        if matches!(
            extension.as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
        ) {
            continue;
        }

        let priority = match extension.as_str() {
            "mp4" | "mkv" | "webm" | "mov" | "m4v" | "avi" | "wmv" | "flv" => 0,
            "mp3" | "m4a" | "aac" | "flac" | "wav" | "ogg" | "opus" | "mka" => 1,
            "json" | "ytdl" => 4,
            _ => 3,
        };

        let is_fragment = file_name.contains(".f") || file_name.contains(".fragment");
        let size = entry.metadata().await.map(|meta| meta.len()).unwrap_or(0);

        let should_update = best_path.is_none()
            || priority < best_priority
            || (priority == best_priority && !is_fragment && best_fragment)
            || (priority == best_priority && is_fragment == best_fragment && size > best_size);

        if should_update {
            best_priority = priority;
            best_fragment = is_fragment;
            best_size = size;
            best_path = Some(entry.path());
        }
    }

    Ok(best_path)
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
    pub source_url: Option<String>,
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

fn normalize_source_url_tag(value: &str) -> Option<String> {
    let normalized = normalize_tag_value(value)?;
    let lower = normalized.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return Some(normalized);
    }
    None
}

fn extract_source_url_from_tags(tags: &Map<String, Value>) -> Option<String> {
    for key in [
        "purl",
        "webpage_url",
        "webpageurl",
        "url",
        "website",
        "comment",
    ] {
        let value = tags
            .get(key)
            .and_then(Value::as_str)
            .and_then(normalize_source_url_tag);
        if value.is_some() {
            return value;
        }
    }

    tags.iter().find_map(|(key, value)| {
        let normalized_key = key.to_ascii_lowercase();
        if normalized_key.contains("url")
            || normalized_key.contains("website")
            || normalized_key.contains("comment")
        {
            value.as_str().and_then(normalize_source_url_tag)
        } else {
            None
        }
    })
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
        source_url: meta.source_url,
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
    pub source_url: Option<String>,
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
        let mut command = Command::new(binary_path);
        configure_background_command(&mut command);
        command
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
    let source_url = tags.and_then(extract_source_url_from_tags);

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
        source_url,
        streams,
    })
}

#[cfg(test)]
mod tests {
    use super::{extract_source_url_from_tags, find_in_roots};
    use serde_json::{json, Map, Value};
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn extract_source_url_prefers_explicit_url_tags() {
        let mut tags = Map::<String, Value>::new();
        tags.insert(
            "purl".into(),
            json!("https://soundcloud.com/example/track-name"),
        );
        tags.insert("comment".into(), json!("not a url"));

        assert_eq!(
            extract_source_url_from_tags(&tags),
            Some("https://soundcloud.com/example/track-name".into())
        );
    }

    #[test]
    fn extract_source_url_falls_back_to_url_like_comment() {
        let mut tags = Map::<String, Value>::new();
        tags.insert(
            "comment".into(),
            json!("https://www.youtube.com/watch?v=abc123"),
        );

        assert_eq!(
            extract_source_url_from_tags(&tags),
            Some("https://www.youtube.com/watch?v=abc123".into())
        );
    }

    #[test]
    fn find_in_roots_prefers_earlier_roots() {
        let base = unique_temp_dir("media-roots");
        let runtime_root = base.join("runtime");
        let bundled_root = base.join("bundled");
        let dev_root = base.join("dev");
        let system_root = base.join("system");
        fs::create_dir_all(&runtime_root).expect("runtime root");
        fs::create_dir_all(&bundled_root).expect("bundled root");
        fs::create_dir_all(&dev_root).expect("dev root");
        fs::create_dir_all(&system_root).expect("system root");

        fs::write(runtime_root.join("yt-dlp.exe"), b"runtime").expect("write runtime binary");
        fs::write(bundled_root.join("yt-dlp.exe"), b"bundled").expect("write bundled binary");
        fs::write(dev_root.join("yt-dlp.exe"), b"dev").expect("write dev binary");
        fs::write(system_root.join("yt-dlp.exe"), b"system").expect("write system binary");

        let selected = find_in_roots(
            &[runtime_root.clone(), bundled_root, dev_root, system_root],
            &[String::from("yt-dlp.exe")],
        )
        .expect("binary should be found");

        assert_eq!(selected, runtime_root.join("yt-dlp.exe"));

        let _ = fs::remove_dir_all(&base);
    }

    fn unique_temp_dir(prefix: &str) -> PathBuf {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch");
        std::env::temp_dir().join(format!("{prefix}-{}", now.as_nanos()))
    }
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
        configure_background_command(&mut command);
        command
            .arg("--dump-single-json")
            .arg("--no-warnings")
            .arg("--ignore-config");
        if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
            command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
        }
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
