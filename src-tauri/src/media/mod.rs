use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{anyhow, Context, Result};
use directories::ProjectDirs;
use serde::Serialize;
use serde_json::{Deserializer, Map, Value};
use tauri::{AppHandle, Manager};
use tokio::fs;
use tracing::{debug, warn};
use unicode_normalization::UnicodeNormalization;

use crate::process::bounded_output;
pub(crate) mod html5;

pub const YOUTUBE_EXTRACTOR_ARGS: &str = "";

pub(crate) const MP3_BITRATES: &[u16] = &[96, 128, 160, 192, 256, 320];
// A viewer can contain more videos than the 50 titles allowed in one Chrome batch.
pub(crate) const STORY_PREVIEW_LIMIT: usize = 100;

// Store the output preset in the existing persistent format field. Resolve
// it on each attempt, never passing this internal value to the extractor.
pub(crate) fn mp3_preset(rate: u16) -> Option<String> {
    MP3_BITRATES
        .contains(&rate)
        .then(|| format!("kava:mp3:{rate}"))
}

pub(crate) fn mp3_rate(preset: &str) -> Option<u16> {
    let rate = preset.strip_prefix("kava:mp3:")?.parse().ok()?;
    MP3_BITRATES.contains(&rate).then_some(rate)
}

pub(crate) fn infer_source_from_url(value: &str) -> Option<&'static str> {
    let url = url::Url::parse(value.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    let matches_domain = |domain: &str| {
        host == domain
            || host
                .strip_suffix(domain)
                .is_some_and(|prefix| prefix.ends_with('.'))
    };
    for (service, domains) in [
        (
            "youtube",
            &[
                "youtube.com",
                "youtube-nocookie.com",
                "youtu.be",
                "ytimg.com",
            ][..],
        ),
        ("soundcloud", &["soundcloud.com"]),
        ("tiktok", &["tiktok.com"]),
        ("twitch", &["twitch.tv"]),
        ("instagram", &["instagram.com", "cdninstagram.com"]),
        ("twitter", &["twitter.com", "x.com"]),
    ] {
        if domains.iter().any(|domain| matches_domain(domain)) {
            return Some(service);
        }
    }
    let path = url.path().to_ascii_lowercase();
    (path.ends_with(".rss")
        || path.contains("/feed")
        || path.contains("podcast")
        || host.contains("podcast")
        || host.contains("rssfeed"))
    .then_some("rss")
}

pub fn normalize_source(raw: &str) -> &'static str {
    if raw.contains("://") {
        return infer_source_from_url(raw).unwrap_or("unknown");
    }
    let lower = raw.trim().to_ascii_lowercase();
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
    } else if lower.contains("twitter") || lower == "x" || lower.starts_with("x:") {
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
            BinaryKind::Mpv => Some(&["--no-config", "--version"]),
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

pub async fn probe_binary(app: &AppHandle, kind: BinaryKind) -> BinaryStatus {
    match resolve_binary_candidate(app, kind) {
        Some(resolved) => BinaryStatus {
            present: resolved.path.exists(),
            path: Some(resolved.path.display().to_string()),
            version: extract_version(&resolved.path, kind).await,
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
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("KAVA_TEST_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return root.join("bin").join(platform_dir_name());
    }
    let platform_dir = platform_dir_name();
    if let Some(project_dirs) = ProjectDirs::from("com", "Kava", "Kava") {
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
    if let Some(path) = crate::runtime::managed::selected(kind) {
        return Some(ResolvedBinary {
            path,
            source: BinarySource::Runtime,
        });
    }
    let runtime_root = runtime_bin_dir();

    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|root| candidate_search_roots(&root, kind))
        .unwrap_or_default();
    #[cfg(debug_assertions)]
    let bundled = bundled
        .into_iter()
        .chain(candidate_search_roots(
            Path::new(env!("CARGO_MANIFEST_DIR")),
            kind,
        ))
        .collect::<Vec<_>>();

    if let Some(resolved) = select_tool(kind, &runtime_root, &bundled) {
        debug!(target = "kava", path = %resolved.path.display(), source = ?resolved.source, "selected media tool");
        return Some(resolved);
    }

    if let Some(path) = find_in_path(&candidate_filenames(kind)) {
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

fn select_tool(kind: BinaryKind, runtime: &Path, bundled: &[PathBuf]) -> Option<ResolvedBinary> {
    // yt-dlp looks for FFprobe beside the selected FFmpeg. Old installations
    // sometimes contain a lone ffmpeg.exe that would shadow a complete pair.
    if matches!(kind, BinaryKind::Ffmpeg | BinaryKind::Ffprobe) {
        let complete = |root: &Path| {
            [BinaryKind::Ffmpeg, BinaryKind::Ffprobe]
                .iter()
                .all(|binary| {
                    root.join(binary.filename())
                        .symlink_metadata()
                        .is_ok_and(|m| m.is_file())
                })
        };
        if complete(runtime) {
            return Some(ResolvedBinary {
                path: runtime.join(kind.filename()),
                source: BinarySource::Runtime,
            });
        }
        if let Some(root) = bundled.iter().find(|root| complete(root)) {
            return Some(ResolvedBinary {
                path: root.join(kind.filename()),
                source: BinarySource::Bundled,
            });
        }
    }
    let names = candidate_filenames(kind);
    let legacy = || {
        find_in_roots(&[runtime.to_path_buf()], &names).map(|path| ResolvedBinary {
            path,
            source: BinarySource::Runtime,
        })
    };
    let packaged = || {
        find_in_roots(bundled, &names).map(|path| ResolvedBinary {
            path,
            source: BinarySource::Bundled,
        })
    };
    // Managed updates have already been selected above. An older, unmanaged
    // mpv in the data directory may no longer run after a Windows update.
    if matches!(kind, BinaryKind::Mpv) {
        packaged().or_else(legacy)
    } else {
        legacy().or_else(packaged)
    }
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

    for dir in env::split_paths(&path_var).filter(|dir| dir.is_absolute()) {
        for name in filenames {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

pub(crate) async fn extract_version(path: &Path, kind: BinaryKind) -> Option<String> {
    version_output(path, kind)
        .await?
        .lines()
        .next()
        .map(|line| line.chars().take(180).collect())
}

pub(crate) async fn version_output(path: &Path, kind: BinaryKind) -> Option<String> {
    let args = kind.version_args()?;
    let mut command = Command::new(path);
    if matches!(kind, BinaryKind::YtDlp) {
        command.args(["--ignore-config", "--no-plugin-dirs"]);
    }
    command.args(args);
    let output = bounded_output(command, 12, 256 * 1024).await.ok()?;

    if output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let text = stdout.trim();
        if matches!(kind, BinaryKind::YtDlp) && text.lines().count() != 1 {
            return None;
        }
        return (!text.is_empty()).then(|| text.to_owned());
    }
    None
}

async fn spawn_analyze_command(
    binary_path: &PathBuf,
    url: &str,
    extra_args: &[&str],
    cookies: Option<&Path>,
) -> Result<std::process::Output> {
    let mut command = Command::new(binary_path);
    command.args(extra_args);
    let _extractor = crate::instagram::configure(&mut command, url, cookies)?;
    if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
        command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
    }
    command.args(["--socket-timeout", "15", "--"]).arg(url);
    bounded_output(command, 60, 16 * 1024 * 1024)
        .await
        .context("yt-dlp")
}

/// Playback re-resolves the exact selection and keeps sensitive URLs in memory.
pub(crate) async fn analyze_stream(
    app: &AppHandle,
    url: &str,
    selection: Option<&str>,
) -> Result<Value> {
    let path = resolve_binary(app, BinaryKind::YtDlp).context("yt-dlp")?;
    let cookies = crate::instagram::job_file(app, url).await?;
    let mut args = vec![
        "--dump-json",
        "--skip-download",
        "--ignore-config",
        "--no-warnings",
        "--no-check-formats",
    ];
    let filter;
    match selection {
        Some(v) if v.starts_with("stories:") => {
            filter = crate::instagram::story_filter(v)?;
            args.extend(["--match-filters", &filter]);
        }
        Some(v) => {
            args.extend(["--playlist-items", v]);
        }
        None => args.push("--no-playlist"),
    }
    let output = spawn_analyze_command(&path, url, &args, cookies.as_deref()).await?;
    anyhow::ensure!(output.status.success(), "Source unavailable");
    let mut rows = Deserializer::from_slice(&output.stdout).into_iter::<Value>();
    let page = rows.next().context("Empty response")??;
    anyhow::ensure!(rows.next().is_none(), "Select a single item");
    Ok(page)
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

    let cookies = crate::instagram::job_file(app, url).await?;
    let mut output =
        spawn_analyze_command(&binary_path, &url_owned, &base_args, cookies.as_deref()).await?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        if stderr.contains("Requested format is not available") {
            warn!(
                target = "kava",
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
            output =
                spawn_analyze_command(&binary_path, &url_owned, &fallback_args, cookies.as_deref())
                    .await?;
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
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("KAVA_TEST_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return root.join(target);
    }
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

pub(crate) const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "wma", "aiff", "aif", "alac", "oga", "mka",
    "m4b",
];
pub(crate) const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "wmv", "m4v", "flv", "mpg", "mpeg", "ts", "3gp", "ogv",
];

/// Accept only final paths reported after all yt-dlp postprocessors. An
/// unrelated file, intermediate stream or leftover from a retry is never
/// selected by guessing the largest file in the download folder.
pub async fn completed_output(
    output_dir: &Path,
    job_id: &str,
    audio_format: Option<&str>,
    json: &str,
) -> Option<PathBuf> {
    let raw: String = serde_json::from_str(json).ok()?;
    let reported = PathBuf::from(crate::path_utils::normalize_path_str(&raw).as_ref());
    if reported.parent()? != Path::new(&crate::path_utils::normalize_path(output_dir)) {
        return None;
    }
    let name = reported.file_name()?.to_str()?;
    if !name.starts_with(&format!("{job_id}__")) || name.contains(':') {
        return None;
    }
    let path = output_dir.join(name);
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    let ext = ext.as_str();
    let supported = match audio_format {
        Some("aac" | "m4a") => matches!(ext, "aac" | "m4a"),
        Some("ogg" | "vorbis") => matches!(ext, "ogg" | "oga"),
        Some(required) => required == ext && AUDIO_EXTENSIONS.contains(&ext),
        None => VIDEO_EXTENSIONS.contains(&ext) || AUDIO_EXTENSIONS.contains(&ext),
    };
    if !supported {
        return None;
    }
    let meta = fs::symlink_metadata(&path).await.ok()?;
    (meta.file_type().is_file() && meta.len() > 0).then_some(path)
}

#[cfg(test)]
mod output_tests {
    use super::*;
    #[tokio::test]
    async fn mp3_must_be_a_nonempty_final_file_reported_for_this_job() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let other = tempfile::tempdir()?;
        for name in [
            "id__test.json",
            "id__test.webm",
            "id__test.mp3.part",
            "id__test.jpg",
            "id2__test.mp3",
            "id__test.ytdl",
        ] {
            let path = dir.path().join(name);
            fs::write(&path, b"not the output").await?;
            assert!(completed_output(
                dir.path(),
                "id",
                Some("mp3"),
                &serde_json::to_string(&path)?
            )
            .await
            .is_none());
        }
        let valid = dir.path().join("id__été.f251.MP3");
        let reported = serde_json::to_string(&valid)?;
        fs::write(&valid, b"").await?;
        assert!(completed_output(dir.path(), "id", Some("mp3"), &reported)
            .await
            .is_none());
        fs::write(&valid, b"abc").await?;
        assert!(completed_output(other.path(), "id", Some("mp3"), &reported)
            .await
            .is_none());
        assert_eq!(
            completed_output(dir.path(), "id", Some("mp3"), &reported).await,
            Some(valid)
        );
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct DownloadRequest {
    pub url: String,
    pub audio_format: Option<String>,
    pub video_format: Option<String>,
    pub format_selector: Option<String>,
    pub output_dir: Option<PathBuf>,
    pub playlist_items: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadOutcome {
    pub output_path: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub inferred_title: Option<String>,
    pub inferred_artist: Option<String>,
    pub artwork_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MediaTagSummary {
    pub album: Option<String>,
    pub disc: Option<u32>,
    pub track: Option<u32>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub duration_sec: Option<u64>,
    pub container: Option<String>,
    pub cover_path: Option<String>,
    pub source_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PlaylistEntry {
    pub id: String,
    pub formats: Vec<crate::commands::MediaFormat>,
    pub audio_issue: Option<&'static str>,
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
        "description",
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

// Read metadata in-process whenever the container exposes a usable time base.
// Unsupported or malformed containers still go through the bounded fallback.
pub(crate) fn read_local_summary(path: &Path) -> Option<MediaTagSummary> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "mp3"
            | "flac"
            | "wav"
            | "m4a"
            | "ogg"
            | "opus"
            | "aiff"
            | "aac"
            | "mp4"
            | "m4v"
            | "3gp"
            | "m4b"
            | "mov"
            | "aif"
            | "oga"
            | "mka"
            | "mkv"
            | "webm"
    ) {
        return None;
    }
    use symphonia::core::{
        common::Limit,
        formats::{probe::Hint, TrackType},
        io::MediaSourceStream,
        meta::{MetadataOptions, RawValue, StandardTag},
    };
    let file = std::fs::File::open(path).ok()?;
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let options = MetadataOptions::default()
        .limit_tag_bytes(Limit::Maximum(1024 * 1024))
        .limit_visual_bytes(Limit::Maximum(4 * 1024 * 1024));
    let mut reader = symphonia::default::get_probe()
        .probe(
            Hint::new().with_extension(&ext),
            stream,
            Default::default(),
            options,
        )
        .ok()?;
    let duration = |kind| {
        let track = reader.default_track(kind)?;
        Some(
            track
                .time_base?
                .calc_duration(track.duration?)?
                .as_secs_f64(),
        )
    };
    let container = reader.media_info();
    let whole = container
        .time_base
        .zip(container.duration)
        .and_then(|(base, n)| base.calc_duration(n))
        .map(|d| d.as_secs_f64());
    let seconds = whole
        .into_iter()
        .chain(duration(TrackType::Video))
        .chain(duration(TrackType::Audio))
        .filter(|n| *n > 0.0 && n.is_finite())
        .reduce(f64::max)?
        .round() as i64;
    if seconds <= 0 {
        return None;
    }
    let mut result = MediaTagSummary {
        album: None,
        disc: None,
        track: None,
        title: None,
        artist: None,
        duration_sec: Some(seconds as u64),
        container: Some(ext),
        source_url: None,
        cover_path: None,
    };
    let mut metadata = reader.metadata();
    while let Some(revision) = metadata.current() {
        for container in
            std::iter::once(&revision.media).chain(revision.per_track.iter().map(|t| &t.metadata))
        {
            for tag in &container.tags {
                match &tag.std {
                    Some(StandardTag::TrackTitle(value)) => {
                        result.title = normalize_tag_value(value)
                    }
                    Some(StandardTag::Album(value)) => result.album = normalize_tag_value(value),
                    Some(StandardTag::TrackNumber(value)) => {
                        result.track = u32::try_from(*value).ok()
                    }
                    Some(StandardTag::DiscNumber(value)) => {
                        result.disc = u32::try_from(*value).ok()
                    }
                    Some(StandardTag::Artist(value)) => result.artist = normalize_tag_value(value),
                    Some(StandardTag::AlbumArtist(value)) if result.artist.is_none() => {
                        result.artist = normalize_tag_value(value)
                    }
                    Some(
                        StandardTag::UrlSource(value)
                        | StandardTag::Url(value)
                        | StandardTag::Comment(value)
                        | StandardTag::Description(value),
                    ) if result.source_url.is_none() => {
                        result.source_url = normalize_source_url_tag(value)
                    }
                    _ if result.source_url.is_none() => {
                        // yt-dlp and FFmpeg also write PURL or COMMENT into ID3 TXXX.
                        let key = tag
                            .raw
                            .sub_fields
                            .as_deref()
                            .unwrap_or_default()
                            .iter()
                            .find_map(|f| match &f.value {
                                RawValue::String(v)
                                    if f.field.eq_ignore_ascii_case("description") =>
                                {
                                    Some(v.as_str())
                                }
                                _ => None,
                            })
                            .unwrap_or(&tag.raw.key);
                        if matches!(
                            key.to_ascii_lowercase().as_str(),
                            "purl" | "url" | "webpage_url" | "comment" | "website" | "description"
                        ) {
                            if let RawValue::String(value) = &tag.raw.value {
                                result.source_url = normalize_source_url_tag(value);
                            }
                        }
                    }
                    _ => {}
                }
            }
            if result.cover_path.is_none() {
                result.cover_path = container.visuals.iter().find_map(|visual| {
                    let mime = visual.media_type.as_deref()?;
                    if !matches!(
                        mime,
                        "image/jpeg" | "image/png" | "image/webp" | "image/gif"
                    ) || visual.data.is_empty()
                        || visual.data.len() > 4 * 1024 * 1024
                    {
                        return None;
                    }
                    crate::artwork::store(&visual.data)
                });
            }
        }
        if metadata.pop().is_none() {
            break;
        }
    }
    Some(result)
}

pub async fn extract_media_tag_summary(app: &AppHandle, path: &Path) -> Result<MediaTagSummary> {
    let ffprobe = resolve_binary(app, BinaryKind::Ffprobe);
    summarize_file(path, ffprobe.as_deref()).await
}

pub(crate) async fn summarize_file(path: &Path, ffprobe: Option<&Path>) -> Result<MediaTagSummary> {
    let local = path.to_path_buf();
    let fast = tauri::async_runtime::spawn_blocking(move || {
        let summary = read_local_summary(&local)?;
        // The container reader can skip QuickTime atoms, Matroska segment
        // titles and RIFF INFO. Keep the fast duration if the probe fails.
        let probe_tags = match summary.container.as_deref() {
            Some("mov" | "mkv" | "webm" | "mka") => summary.title.is_none(),
            Some("wav") if summary.title.is_none() => {
                use std::io::Read;
                let mut header = [0u8; 4096];
                std::fs::File::open(&local)
                    .and_then(|mut f| f.read(&mut header))
                    .is_ok_and(|n| {
                        header[..n]
                            .windows(4)
                            .take_while(|field| *field != b"data")
                            .any(|field| {
                                matches!(field, b"INAM" | b"IART" | b"ICMT" | b"id3 " | b"ID3 ")
                            })
                    })
            }
            _ => false,
        };
        Some((summary, probe_tags))
    })
    .await
    .ok()
    .flatten();
    let fast = match fast {
        Some((summary, false)) => return Ok(summary),
        other => other.map(|(summary, _)| summary),
    };
    let Some(ffprobe) = ffprobe else {
        return fast.context("ffprobe introuvable");
    };
    let meta = match probe_file(ffprobe, path).await {
        Ok(info) => info.meta,
        Err(error) => return fast.ok_or(error),
    };
    Ok(MediaTagSummary {
        album: meta.album.or_else(|| fast.as_ref()?.album.clone()),
        disc: fast.as_ref().and_then(|m| m.disc),
        track: fast.as_ref().and_then(|m| m.track),
        title: meta.title.or_else(|| fast.as_ref()?.title.clone()),
        artist: meta.artist.or_else(|| fast.as_ref()?.artist.clone()),
        duration_sec: meta.duration_sec.or_else(|| fast.as_ref()?.duration_sec),
        container: meta.container,
        cover_path: fast.as_ref().and_then(|entry| entry.cover_path.clone()),
        source_url: meta.source_url.or_else(|| fast?.source_url),
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct ProbeStream {
    pub label: Option<String>,
    pub language: Option<String>,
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
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Chapter {
    pub start: f64,
    pub end: f64,
    pub title: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayGain {
    pub track: Option<f64>,
    pub album: Option<f64>,
    pub track_peak: Option<f64>,
    pub album_peak: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProbeMeta {
    pub chapters: Vec<Chapter>,
    pub gain: ReplayGain,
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
    pub chapter_count: usize,
    pub cover_stream: Option<u32>,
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
    pub supports_subtitles: bool,
    pub supports_chapters: bool,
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

    probe_file(&ffprobe_path, path).await
}

pub(crate) async fn probe_file(ffprobe_path: &Path, path: &Path) -> Result<ConversionPreparation> {
    let mut command = Command::new(ffprobe_path);
    command
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_streams",
            "-show_format",
            "-show_entries",
            "chapter=id,start_time,end_time:chapter_tags=title",
            "-print_format",
            "json",
        ])
        .arg(path);
    let output = bounded_output(command, 20, 8 * 1024 * 1024)
        .await
        .context("ffprobe")?;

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
    let mut meta = parse_probe_meta(&value)?;
    // FFprobe reports families such as mov,mp4,m4a,3gp,3g2,mj2.
    // The original, supported extension is what a remux can use.
    if let Some(ext) = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
    {
        if VIDEO_EXTENSIONS.contains(&ext.as_str()) || AUDIO_EXTENSIONS.contains(&ext.as_str()) {
            meta.container = Some(ext);
        }
    }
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
        .filter(|d| d.is_finite() && *d > 0.0)
        .map(|d| d.round().max(1.0) as u64);
    let bitrate = format
        .get("bit_rate")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());
    let size_bytes = format
        .get("size")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok());

    let streams_value = value
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("ffprobe: streams manquants"))?;

    // Matroska often stores ARTIST in capitals, Ogg/Opus store the tags
    // on a stream. Prefer container metadata over an individual track.
    let mut tags = Map::new();
    for fields in std::iter::once(format.get("tags"))
        .chain(
            streams_value
                .iter()
                .filter(|stream| {
                    matches!(
                        stream.get("codec_type").and_then(Value::as_str),
                        Some("audio" | "video")
                    ) && stream
                        .pointer("/disposition/attached_pic")
                        .and_then(Value::as_i64)
                        != Some(1)
                })
                .map(|stream| stream.get("tags")),
        )
        .flatten()
        .filter_map(Value::as_object)
    {
        for (key, value) in fields {
            if value.as_str().is_some_and(|v| !v.trim().is_empty()) {
                tags.entry(key.to_ascii_lowercase())
                    .or_insert_with(|| value.clone());
            }
        }
    }
    let field = |key: &str| {
        tags.get(key)
            .and_then(Value::as_str)
            .and_then(normalize_tag_value)
    };
    let title = field("title");
    let artist = field("artist")
        .or_else(|| field("album_artist"))
        .or_else(|| field("uploader"));
    let album = field("album");
    let source_url = extract_source_url_from_tags(&tags);

    let chapter_count = value["chapters"].as_array().map_or(0, Vec::len);
    let mut chapters: Vec<_> = value["chapters"]
        .as_array()
        .into_iter()
        .flatten()
        .take(10000)
        .enumerate()
        .filter_map(|(n, chapter)| {
            let time = |key: &str| {
                let value = &chapter[key];
                value
                    .as_f64()
                    .or_else(|| value.as_str()?.parse().ok())
                    .filter(|v| v.is_finite() && (0.0..=31_536_000.).contains(v))
            };
            let (start, end) = (time("start_time")?, time("end_time")?);
            if end <= start {
                return None;
            }
            let title = chapter
                .pointer("/tags/title")
                .and_then(Value::as_str)
                .and_then(normalize_tag_value)
                .map(|v| v.chars().take(240).collect::<String>())
                .unwrap_or_else(|| format!("Chapitre {}", n + 1));
            Some(Chapter { start, end, title })
        })
        .collect();
    chapters.sort_by(|a, b| a.start.total_cmp(&b.start));
    let number = |key: &str| {
        field(key)
            .and_then(|v| v.split_whitespace().next()?.parse::<f64>().ok())
            .filter(|v| v.is_finite())
    };
    let gain = ReplayGain {
        track: number("replaygain_track_gain"),
        album: number("replaygain_album_gain"),
        track_peak: number("replaygain_track_peak").filter(|p| *p > 0.),
        album_peak: number("replaygain_album_peak").filter(|p| *p > 0.),
    };
    let mut cover_stream = None;
    let mut streams = Vec::new();
    for stream in streams_value {
        if stream
            .pointer("/disposition/attached_pic")
            .and_then(Value::as_i64)
            == Some(1)
        {
            if cover_stream.is_none()
                && matches!(stream["codec_name"].as_str(), Some("mjpeg" | "png"))
            {
                cover_stream = stream["index"].as_u64().and_then(|i| u32::try_from(i).ok());
            }
            continue; // Embedded album art is not a video track.
        }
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
        let mut width = stream
            .get("width")
            .and_then(Value::as_i64)
            .map(|w| w.max(0) as u32);
        let mut height = stream
            .get("height")
            .and_then(Value::as_i64)
            .map(|h| h.max(0) as u32);
        // The decoder applies the display matrix, so the orientation shown
        // beside the player must describe the displayed, not encoded, frame.
        if codec_type == "video" {
            let rotation = stream["side_data_list"]
                .as_array()
                .and_then(|entries| entries.iter().find_map(|side| side["rotation"].as_i64()))
                .or_else(|| {
                    stream
                        .pointer("/tags/rotate")?
                        .as_str()?
                        .parse::<i64>()
                        .ok()
                })
                .unwrap_or_default();
            if rotation.rem_euclid(180) == 90 {
                std::mem::swap(&mut width, &mut height);
            }
        }
        let frame_rate = |key: &str| {
            stream
                .get(key)
                .and_then(Value::as_str)
                .and_then(parse_fps)
                .filter(|fps| fps.is_finite() && *fps > 0.0)
        };
        let fps = frame_rate("avg_frame_rate").or_else(|| frame_rate("r_frame_rate"));

        let label = stream
            .pointer("/tags/title")
            .or_else(|| stream.pointer("/tags/language"))
            .and_then(Value::as_str)
            .filter(|label| *label != "und")
            .map(|label| label.chars().take(80).collect());
        streams.push(ProbeStream {
            label,
            language: stream
                .pointer("/tags/language")
                .and_then(Value::as_str)
                .filter(|v| {
                    v.len() <= 35
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                })
                .map(str::to_owned),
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
            is_default: stream
                .pointer("/disposition/default")
                .and_then(Value::as_u64)
                == Some(1),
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
        chapters,
        gain,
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
        chapter_count,
        cover_stream,
    })
}

#[cfg(test)]
mod tests {
    use super::{extract_source_url_from_tags, find_in_roots};
    #[test]
    fn playback_profile_reads_language_gain_and_valid_chapters_independently() {
        let probe = super::parse_probe_meta(&serde_json::json!({
            "format":{"format_name":"matroska","duration":"245.21",
                "tags":{"REPLAYGAIN_ALBUM_GAIN":"-2.5 dB","REPLAYGAIN_TRACK_PEAK":"0.892"}},
            "streams":[{"codec_type":"audio","codec_name":"aac","index":2,
                "tags":{"language":"fra","title":"Français","replaygain_track_gain":"3.75 dB"}}],
            "chapters":[{"start_time":"0.0","end_time":"72.5","tags":{"title":"Introduction"}},
              {"start_time":"72.5","end_time":"245.2"},{"start_time":"NaN","end_time":"99.2"}]
        }))
        .unwrap();
        assert_eq!(probe.streams[0].language.as_deref(), Some("fra"));
        assert_eq!(probe.streams[0].label.as_deref(), Some("Français"));
        assert_eq!(probe.chapters.len(), 2);
        assert_eq!(probe.chapters[1].start, 72.5);
        assert_eq!(probe.chapters[0].title, "Introduction");
        assert_eq!(probe.gain.album, Some(-2.5));
        assert_eq!(probe.gain.track, Some(3.75));
        assert_eq!(probe.gain.track_peak, Some(0.892));
    }
    use serde_json::{json, Map, Value};
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn flat_feed_playlist_accepts_entries_without_extractor_ids() -> anyhow::Result<()> {
        let flat = json!({"_type":"playlist","title":"Concert","entries":[
            {"_type":"url_transparent","title":"Lune","url":"https://example.org/1.mp3"},
            null,
            {"_type":"url","title":"Soleil","url":"https://example.org/3.mp3"},
            {"_type":"url","title":"Not a media entry","url":"file:///other"}
        ]});
        let (playlist, needs_full) = super::parse_playlist_value(&flat)?.expect("flat feed");
        assert_eq!(playlist.entries.len(), 2);
        assert_ne!(playlist.entries[0].id, playlist.entries[1].id);
        assert_eq!(playlist.entries[1].index, Some(3));
        assert!(!needs_full);
        Ok(())
    }

    #[test]
    fn instagram_stories_beyond_one_batch_keep_their_own_formats() {
        let url = "https://www.instagram.com/stories/highlights/123/";
        let entries = (1..=58)
            .map(|n| {
                json!({
                    "id":format!("clip{n}"),"webpage_url":url,
                    "formats":[{"format_id":"direct","height":720,"ext":"mp4"}]
                })
            })
            .collect::<Vec<_>>();
        let value = json!({"_type":"playlist","extractor":"instagram:story","webpage_url":url,"entries":entries});
        let (list, _) = super::parse_playlist_value(&value).unwrap().unwrap();
        assert_eq!(list.entries[57].formats[0].height, Some(720));
    }

    #[test]
    fn social_posts_keep_complete_formats_and_suitable_artwork() -> anyhow::Result<()> {
        let post = json!({"id":"a","title":"Reel","width":1080,"height":1920,
        "formats":[{"format_id":"mp4"}],
        "thumbnail":"https://example.org/small.jpg",
        "thumbnails":[
            {"url":"https://example.org/small.jpg","width":90,"height":160},
            {"url":"https://example.org/wide.jpg","width":1920,"height":1080},
            {"url":"https://example.org/portrait.jpg","width":540,"height":960},
            {"url":"https://example.org/sheet.jpg","id":"storyboard","width":900,"height":1600},
            {"url":"file:///other.png","width":1080,"height":1920}
        ]});
        assert!(super::reusable_single(&post));
        assert_eq!(
            super::preferred_thumbnail(&post).as_deref(),
            Some("https://example.org/portrait.jpg")
        );
        assert!(super::preferred_thumbnail(
            &json!({"thumbnail":"https://user:pw@example.org/image"})
        )
        .is_none());
        let carousel = json!({"_type":"multi_video","extractor":"Instagram","entries":[
            {"id":"a","title":"A","url":"https://example.org/a","playlist_index":1,"kava_audio_issue":"music"},
            {"id":"b","title":"B","url":"https://example.org/b","playlist_index":3}
        ]});
        assert!(!super::reusable_single(&carousel));
        let (playlist, _) = super::parse_playlist_value(&carousel)?.unwrap();
        assert_eq!(playlist.entries.len(), 2);
        assert_eq!(playlist.entries[1].index, Some(3));
        assert_eq!(playlist.source, "instagram");
        assert_eq!(playlist.entries[0].audio_issue, Some("music"));
        assert!(playlist.entries[1].audio_issue.is_none());
        let thread = json!({"_type":"playlist","extractor":"Twitter",
            "webpage_url":"https://x.com/test/status/123","entries":[
            {"id":"v1","formats":[{"format_id":"mp4","ext":"mp4","height":360}]},
            {"id":"v2","formats":[{"format_id":"mp4","ext":"mp4","height":720}],"playlist_index":3}
        ]});
        let (post, _) = super::parse_playlist_value(&thread)?.unwrap();
        assert_eq!(post.entries[0].formats[0].height, Some(360));
        assert_eq!(post.entries[1].formats[0].height, Some(720));
        assert_eq!(post.entries[1].index, Some(3));
        assert_eq!(post.entries[1].url, "https://x.com/test/status/123");
        Ok(())
    }

    #[test]
    fn indexes_wav_without_a_subprocess() {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/sample-tone.wav");
        let summary = super::read_local_summary(&path).expect("valid packaged WAV");
        assert_eq!(summary.duration_sec, Some(1));
        assert_eq!(summary.container.as_deref(), Some("wav"));
    }

    #[test]
    #[ignore = "optional media fixture supplied via KAVA_TEST_AUDIO"]
    fn inspect_local_audio_fixture() {
        let Some(path) = std::env::var_os("KAVA_TEST_AUDIO") else {
            return;
        };
        let summary =
            super::read_local_summary(std::path::Path::new(&path)).expect("read audio tags");
        assert!(summary.duration_sec.is_some());
        println!(
            "duration={:?} title={} artist={} cover={}",
            summary.duration_sec,
            summary.title.is_some(),
            summary.artist.is_some(),
            summary.cover_path.is_some()
        );
    }

    #[tokio::test]
    #[ignore = "local FFmpeg and FFprobe"]
    async fn local_containers_keep_titles_durations_and_sources() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let mut samples = Vec::new();
        for ext in [
            "mp4", "mkv", "webm", "mov", "mp3", "m4a", "flac", "ogg", "opus", "wav",
        ] {
            let file = dir.path().join(format!("sample.{ext}"));
            let video = super::VIDEO_EXTENSIONS.contains(&ext);
            let mut cmd = std::process::Command::new("ffmpeg");
            cmd.args([
                "-v",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=3",
            ]);
            if video {
                cmd.args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=180x320:duration=3:rate=12",
                    "-threads",
                    "1",
                ]);
            }
            let result = cmd
                .args([
                    "-metadata",
                    "title=Été sur la côte",
                    "-metadata",
                    "artist=Kava",
                    "-metadata",
                    "comment=https://x.com/test/status/1",
                ])
                .arg(&file)
                .status()?;
            assert!(result.success(), "{ext}");
            let fast = super::read_local_summary(&file);
            let tags = super::summarize_file(&file, Some(std::path::Path::new("ffprobe"))).await?;
            println!(
                "metadata {ext} native={} title={:?} artist={:?} source={:?} duration={:?}",
                fast.is_some(),
                tags.title,
                tags.artist,
                tags.source_url,
                tags.duration_sec
            );
            samples.push((ext, tags));
        }
        for (ext, tags) in samples {
            assert_eq!(tags.duration_sec, Some(3), "{ext}");
            assert_eq!(tags.title.as_deref(), Some("Été sur la côte"), "{ext}");
            assert_eq!(tags.artist.as_deref(), Some("Kava"), "{ext}");
            assert_eq!(
                tags.source_url.as_deref(),
                Some("https://x.com/test/status/1"),
                "{ext}"
            );
        }
        Ok(())
    }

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
    fn packaged_mpv_takes_priority_over_legacy_unmanaged_player() -> anyhow::Result<()> {
        use super::{select_tool, BinaryKind::Mpv, BinarySource};
        let legacy = tempfile::tempdir()?;
        let package = tempfile::tempdir()?;
        let roots = [package.path().to_path_buf()];
        let resolve = || select_tool(Mpv, legacy.path(), &roots).unwrap();
        std::fs::write(legacy.path().join(Mpv.filename()), b"old")?;
        assert_eq!(resolve().source, BinarySource::Runtime);
        let expected = package.path().join(Mpv.filename());
        std::fs::write(&expected, b"bundled")?;
        let chosen = resolve();
        assert_eq!(chosen.source, BinarySource::Bundled);
        assert_eq!(chosen.path, expected);
        Ok(())
    }

    #[test]
    fn old_partial_runtime_does_not_break_a_bundled_pair() -> anyhow::Result<()> {
        use super::{select_tool, BinaryKind::*, BinarySource};
        let runtime = tempfile::tempdir()?;
        let bundled = tempfile::tempdir()?;
        let roots = [bundled.path().to_path_buf()];
        let resolve = |kind| select_tool(kind, runtime.path(), &roots).unwrap();
        std::fs::write(runtime.path().join(Ffmpeg.filename()), b"old")?;
        std::fs::write(runtime.path().join(YtDlp.filename()), b"current")?;
        for tool in [Ffmpeg, Ffprobe, YtDlp] {
            std::fs::write(roots[0].join(tool.filename()), b"bundled")?;
        }
        assert_eq!(resolve(Ffmpeg).source, BinarySource::Bundled);
        assert_eq!(resolve(Ffprobe).source, BinarySource::Bundled);
        assert_eq!(resolve(YtDlp).source, BinarySource::Runtime);
        std::fs::write(runtime.path().join(Ffprobe.filename()), b"paired")?;
        assert_eq!(resolve(Ffmpeg).source, BinarySource::Runtime);
        assert_eq!(resolve(Ffprobe).source, BinarySource::Runtime);
        Ok(())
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

// Only offer containers that can carry the actual video and every audio
// track without an encoder. Always keep the original supported container.
fn can_stream_copy(meta: &ProbeMeta, target: &str) -> bool {
    if meta.container.as_deref() == Some(target) {
        return VIDEO_EXTENSIONS.contains(&target);
    }
    let video = meta
        .streams
        .iter()
        .find(|s| s.kind == "video")
        .and_then(|s| s.codec.as_deref());
    let audio_allowed = |allowed: &[&str]| {
        meta.streams
            .iter()
            .filter(|s| s.kind == "audio")
            .all(|s| s.codec.as_deref().is_some_and(|c| allowed.contains(&c)))
    };
    match target {
        "mp4" => {
            matches!(video, Some("h264" | "hevc" | "av1" | "mpeg4"))
                && audio_allowed(&["aac", "mp3", "ac3", "eac3", "alac"])
        }
        "webm" => {
            matches!(video, Some("vp8" | "vp9" | "av1")) && audio_allowed(&["opus", "vorbis"])
        }
        "mkv" => {
            matches!(
                video,
                Some(
                    "h264"
                        | "hevc"
                        | "av1"
                        | "vp8"
                        | "vp9"
                        | "mpeg1video"
                        | "mpeg2video"
                        | "mpeg4"
                        | "theora"
                        | "mjpeg"
                        | "ffv1"
                        | "prores"
                )
            ) && audio_allowed(&[
                "aac",
                "ac3",
                "eac3",
                "dts",
                "mp2",
                "mp3",
                "opus",
                "vorbis",
                "flac",
                "alac",
                "truehd",
                "pcm_s16le",
                "pcm_s24le",
                "pcm_s32le",
                "pcm_f32le",
            ])
        }
        _ => false,
    }
}

// This is also used by the worker for each explicitly mapped subtitle.
// Do not offer to keep a bitmap subtitle in a text-only container.
pub(crate) fn subtitle_codec(
    target: &str,
    source: Option<&str>,
    same_container: bool,
) -> Option<&'static str> {
    let text = matches!(
        source,
        Some(
            "subrip"
                | "srt"
                | "text"
                | "mov_text"
                | "ass"
                | "ssa"
                | "webvtt"
                | "microdvd"
                | "sami"
                | "ttml"
        )
    );
    match target {
        "mkv"
            if matches!(
                source,
                Some("mov_text" | "text" | "sami" | "microdvd" | "ttml")
            ) =>
        {
            Some("srt")
        }
        "mkv"
            if text
                || matches!(
                    source,
                    Some("dvd_subtitle" | "hdmv_pgs_subtitle" | "dvb_subtitle")
                ) =>
        {
            Some("copy")
        }
        "webm" if source == Some("webvtt") => Some("copy"),
        "webm" if text => Some("webvtt"),
        "mp4" | "mov" | "m4v" if source == Some("mov_text") => Some("copy"),
        "mp4" | "mov" | "m4v" if text => Some("mov_text"),
        _ if same_container && source.is_some() => Some("copy"),
        _ => None,
    }
}

fn build_conversion_suggestions(meta: &ProbeMeta) -> Vec<ConversionSuggestion> {
    let mut suggestions = Vec::new();
    let has_audio = meta.streams.iter().any(|s| s.kind == "audio");
    let has_subs = meta.streams.iter().any(|s| s.kind == "subtitle");
    let mut add = |id: &str,
                   kind: &str,
                   ext: &str,
                   label: &str,
                   video: Option<&str>,
                   audio: Option<&str>,
                   mode: &str| {
        let same = meta.container.as_deref() == Some(ext);
        let supports_subtitles = kind == "video"
            && has_subs
            && meta
                .streams
                .iter()
                .filter(|s| s.kind == "subtitle")
                .all(|s| subtitle_codec(ext, s.codec.as_deref(), same).is_some());
        suggestions.push(ConversionSuggestion {
            id: id.into(),
            kind: kind.into(),
            container: ext.into(),
            label: label.into(),
            mode: mode.into(),
            video_codec: video.map(str::to_string),
            audio_codec: audio.filter(|_| has_audio).map(str::to_string),
            supports_subtitles,
            supports_chapters: meta.chapter_count > 0
                && matches!(ext, "mkv" | "mp4" | "webm" | "m4a" | "mov" | "m4v" | "mp3"),
        });
    };
    if meta.kind == "video" {
        for (id, ext, video, audio, label, silent) in [
            (
                "video_mp4_h264",
                "mp4",
                "libx264",
                "aac",
                "MP4 (H.264 + AAC)",
                "MP4 (H.264)",
            ),
            (
                "video_mkv_h265",
                "mkv",
                "libx265",
                "aac",
                "MKV (H.265 + AAC)",
                "MKV (H.265)",
            ),
            (
                "video_webm_vp9",
                "webm",
                "libvpx-vp9",
                "libopus",
                "WebM (VP9 + Opus)",
                "WebM (VP9)",
            ),
        ] {
            add(
                id,
                "video",
                ext,
                if has_audio { label } else { silent },
                Some(video),
                Some(audio),
                "encode",
            );
        }
        for ext in ["mp4", "mkv", "webm"].into_iter().chain(
            meta.container
                .as_deref()
                .filter(|ext| !matches!(*ext, "mp4" | "mkv" | "webm")),
        ) {
            if can_stream_copy(meta, ext) {
                add(
                    &format!("copy_{ext}"),
                    "video",
                    ext,
                    &ext.to_ascii_uppercase(),
                    None,
                    None,
                    "remux",
                );
            }
        }
    }
    if has_audio {
        for (id, ext, codec, label) in [
            ("audio_mp3", "mp3", "libmp3lame", "MP3"),
            ("audio_aac", "m4a", "aac", "AAC (M4A)"),
            ("audio_opus", "opus", "libopus", "Opus"),
            ("audio_flac", "flac", "flac", "FLAC"),
            ("audio_wav", "wav", "pcm_s16le", "WAV (PCM)"),
        ] {
            add(id, "audio", ext, label, None, Some(codec), "encode");
        }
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

/// Flat playlist inspection often already returns the complete single item
/// for social posts. Do not run the same extractor a second time in that case.
pub enum Inspection {
    Single(Value),
    Playlist(PlaylistDetails),
    Ambiguous,
    Incomplete,
}

fn reusable_single(value: &Value) -> bool {
    matches!(
        value.get("_type").and_then(Value::as_str),
        None | Some("video")
    ) && value["id"].is_string()
        && value["title"].is_string()
        && value["formats"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
}

pub async fn inspect_playlist(app: &AppHandle, url: &str) -> Result<Inspection> {
    let path =
        resolve_binary(app, BinaryKind::YtDlp).ok_or_else(|| anyhow!("yt-dlp introuvable"))?;
    let cookies = crate::instagram::job_file(app, url).await?;
    let Some(mut flat) = dump_playlist_json(path.clone(), url, true, cookies.as_deref()).await?
    else {
        return Ok(Inspection::Incomplete);
    };
    if crate::instagram::media(url) == Some(crate::instagram::Media::Collection) {
        // Story entries can have only a temporary CDN URL (or none). Never pass it to the UI.
        if !flat.is_object() {
            return Ok(Inspection::Incomplete);
        }
        flat["webpage_url"] = Value::String(url.to_owned());
        if let Some(entries) = flat.get_mut("entries").and_then(Value::as_array_mut) {
            for (i, entry) in entries
                .iter_mut()
                .enumerate()
                .filter(|(_, item)| item.is_object())
            {
                entry["webpage_url"] = Value::String(url.to_string());
                let title = entry["title"].as_str().unwrap_or("Instagram");
                entry["title"] = Value::String(format!("{} · {}", i + 1, title));
            }
        }
        return Ok(
            parse_playlist_value(&flat)?.map_or(Inspection::Incomplete, |(list, _)| {
                Inspection::Playlist(list)
            }),
        );
    }
    if reusable_single(&flat) {
        return Ok(Inspection::Single(flat));
    }
    let Some((details, needs_full)) = parse_playlist_value(&flat)? else {
        // Falling back to single-item extraction here would pick the first
        // element of a page whose embedded players are indistinguishable.
        if flat["entries"].as_array().is_some_and(|entries| {
            html5::identities(&flat, entries)
                .iter()
                .any(|p| matches!(p, html5::Player::Ambiguous))
        }) {
            return Ok(Inspection::Ambiguous);
        }
        return Ok(Inspection::Incomplete);
    };
    if needs_full {
        if let Ok(Some(full)) = dump_playlist_json(path, url, false, cookies.as_deref()).await {
            if let Some((complete, _)) = parse_playlist_value(&full)? {
                return Ok(Inspection::Playlist(complete));
            }
        }
    }
    Ok(Inspection::Playlist(details))
}

async fn dump_playlist_json(
    binary_path: PathBuf,
    url: &str,
    use_flat: bool,
    cookies: Option<&Path>,
) -> Result<Option<Value>> {
    let mut command = Command::new(binary_path);
    command.args(["--dump-single-json", "--no-warnings", "--ignore-config"]);
    let _extractor = crate::instagram::configure(&mut command, url, cookies)?;
    if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
        command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
    }
    if use_flat {
        command.arg("--flat-playlist");
    }
    command.args(["--socket-timeout", "15", "--"]).arg(url);
    let output = bounded_output(command, 120, 32 * 1024 * 1024)
        .await
        .context("yt-dlp")?;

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

// Prefer a sharp image matching the original video orientation. Avoid the
// tiny first entry, storyboard sheets and URLs with embedded credentials.
pub fn preferred_thumbnail(value: &Value) -> Option<String> {
    fn safe(raw: &str) -> bool {
        raw.len() <= 8192
            && !raw.chars().any(char::is_control)
            && url::Url::parse(raw).is_ok_and(|u| {
                u.scheme() == "https"
                    && u.host().is_some()
                    && u.username().is_empty()
                    && u.password().is_none()
            })
    }
    let main = value["thumbnail"].as_str().filter(|raw| safe(raw));
    let ratio = |v: &Value| {
        let (w, h) = (v["width"].as_f64()?, v["height"].as_f64()?);
        (w > 0.0 && h > 0.0).then_some(w / h)
    };
    let target = ratio(value).or_else(|| value["aspect_ratio"].as_f64().filter(|r| *r > 0.0));
    let candidate = value["thumbnails"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|thumb| {
            let raw = thumb["url"].as_str()?;
            if !safe(raw)
                || thumb["id"]
                    .as_str()
                    .is_some_and(|id| id.to_ascii_lowercase().contains("storyboard"))
            {
                return None;
            }
            let edge = thumb["width"]
                .as_u64()
                .unwrap_or(0)
                .max(thumb["height"].as_u64().unwrap_or(0));
            if edge > 0 && edge < 32 {
                return None;
            }
            let matches_shape = target
                .zip(ratio(thumb))
                .is_none_or(|(want, have)| (want / have - 1.0).abs() < 0.18);
            let score = (
                edge >= 320,
                matches_shape,
                edge.min(1280),
                main == Some(raw),
                std::cmp::Reverse(edge),
            );
            Some((score, raw))
        })
        .max_by_key(|entry| entry.0);
    match candidate {
        Some(((true, ..), raw)) => Some(raw.to_owned()),
        other => main
            .or_else(|| other.map(|(_, url)| url))
            .map(str::to_owned),
    }
}

fn parse_playlist_value(value: &Value) -> Result<Option<(PlaylistDetails, bool)>> {
    let kind = value
        .get("_type")
        .and_then(Value::as_str)
        .unwrap_or("video")
        .to_ascii_lowercase();
    if !matches!(kind.as_str(), "playlist" | "multi_video") {
        return Ok(None);
    }

    let source_raw = value
        .get("extractor")
        .or_else(|| value.get("extractor_key"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let source = normalize_source(source_raw).to_string();

    let story_collection = source == "instagram"
        && value["webpage_url"]
            .as_str()
            .and_then(crate::instagram::media)
            == Some(crate::instagram::Media::Collection);
    let format_limit = if story_collection {
        STORY_PREVIEW_LIMIT
    } else {
        50
    };
    let entries_value = match value.get("entries").and_then(Value::as_array) {
        Some(entries) => entries,
        None => return Ok(None),
    };

    let playlist_thumb = preferred_thumbnail(value);
    let playlist_uploader = value
        .get("uploader")
        .or_else(|| value.get("channel"))
        .and_then(Value::as_str)
        .map(|value| value.to_string());

    let mut entries = Vec::new();
    let mut missing_titles = 0usize;

    let players = html5::identities(value, entries_value);
    for (position, entry) in entries_value.iter().enumerate() {
        let player = match &players[position] {
            html5::Player::Ordinary => None,
            html5::Player::Identified(id) => Some(id.as_str()),
            html5::Player::Ambiguous => continue,
        };
        let Some(url) = entry["webpage_url"]
            .as_str()
            .filter(|url| !url.is_empty())
            .or_else(|| {
                if player.is_some() {
                    value["webpage_url"].as_str()
                } else {
                    entry["url"].as_str().filter(|url| !url.is_empty())
                }
            })
            // Multi-video posts may carry only formats on each child. Keep
            // the post permalink and select its original index at transfer.
            .or_else(|| {
                let parent = value["webpage_url"].as_str()?;
                (matches!(source.as_str(), "twitter" | "instagram")
                    && infer_source_from_url(parent) == Some(source.as_str())
                    && entry["formats"].as_array().is_some_and(|f| !f.is_empty()))
                .then_some(parent)
            })
        else {
            continue;
        };
        let id = match player
            .or_else(|| entry["id"].as_str())
            .filter(|id| !id.trim().is_empty())
        {
            Some(id) => id.to_owned(),
            // Flat RSS entries often carry just a title and an enclosure URL.
            // The actual download selects by original position, never this UI key.
            None if !story_collection
                && matches!(entry["_type"].as_str(), Some("url" | "url_transparent"))
                && crate::commands::download_url(url, false).is_ok() =>
            {
                format!("entry-{}", position + 1)
            }
            _ => continue,
        };
        let url = url.to_owned();
        let title_value = entry.get("title").and_then(Value::as_str);
        if title_value.is_none() {
            missing_titles += 1;
        }
        let title = title_value
            .map(|value| value.to_string())
            .unwrap_or_else(|| format!("Piste {}", position + 1));

        let duration_sec = entry
            .get("duration")
            .and_then(Value::as_f64)
            .map(|value| value.max(0.0) as u64);
        let uploader = entry
            .get("uploader")
            .or_else(|| entry.get("channel"))
            .and_then(Value::as_str)
            .map(|value| value.to_string());
        let thumb_url = preferred_thumbnail(entry);
        let index = entry
            .get("playlist_index")
            .or_else(|| entry.get("playlistIndex"))
            .or_else(|| entry.get("index"))
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .filter(|&n| n > 0)
            .or_else(|| Some(position as u32 + 1));

        entries.push(PlaylistEntry {
            id,
            // A single social post may include several videos with different streams.
            // Only retain formats already present in the analysis, never expand a channel.
            formats: if player.is_some() && entries.len() < format_limit {
                html5::formats(entry)
            } else if matches!(source.as_str(), "twitter" | "instagram")
                && entries.len() < format_limit
            {
                crate::commands::parse_formats(entry)
            } else {
                Vec::new()
            },
            audio_issue: match (source.as_str(), entry["kava_audio_issue"].as_str()) {
                ("instagram", Some("music")) => Some("music"),
                ("instagram", Some("missing")) => Some("missing"),
                _ => None,
            },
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

#[cfg(test)]
mod conversion_tests {
    use super::*;

    #[test]
    fn phone_display_matrix_takes_priority_over_legacy_rotation_tag() -> Result<()> {
        let mut payload = serde_json::json!({
            "format":{"format_name":"mp4","duration":"12"},
            "streams":[{"codec_type":"video","width":1920,"height":1080,
              "tags":{"rotate":"180"},"side_data_list":[{},{"rotation":-90}]}]
        });
        let shape = |value: &Value| -> Result<_> {
            let meta = parse_probe_meta(value)?;
            Ok((meta.streams[0].width, meta.streams[0].height))
        };
        assert_eq!(shape(&payload)?, (Some(1080), Some(1920)));
        payload["streams"][0]["side_data_list"] = Value::Null;
        assert_eq!(shape(&payload)?, (Some(1920), Some(1080)));
        payload["streams"][0]["tags"]["rotate"] = "270".into();
        assert_eq!(shape(&payload)?, (Some(1080), Some(1920)));
        Ok(())
    }

    #[test]
    fn remux_and_subtitle_options_match_the_actual_streams() -> Result<()> {
        let mut source = serde_json::json!({
            "format":{"format_name":"mkv","duration":"3"},
            "streams":[
                {"index":0,"codec_type":"video","codec_name":"h264"},
                {"index":1,"codec_type":"audio","codec_name":"aac"},
                {"index":2,"codec_type":"subtitle","codec_name":"subrip"}
            ],
            "chapters":[{"id":1}]
        });
        let meta = parse_probe_meta(&source)?;
        let choices = build_conversion_suggestions(&meta);
        let copies = choices
            .iter()
            .filter(|s| s.mode == "remux")
            .map(|s| s.container.as_str())
            .collect::<Vec<_>>();
        assert!(copies.contains(&"mp4") && copies.contains(&"mkv"));
        assert!(!copies.contains(&"webm"));
        source["streams"] =
            serde_json::json!([{"index":1,"codec_type":"video","codec_name":"vp9"}]);
        let silent = build_conversion_suggestions(&parse_probe_meta(&source)?);
        assert!(silent
            .iter()
            .all(|s| s.kind == "video" && s.audio_codec.is_none()));
        assert!(silent
            .iter()
            .any(|s| s.mode == "remux" && s.container == "webm"));
        assert!(!silent
            .iter()
            .any(|s| s.mode == "remux" && s.container == "mp4"));
        Ok(())
    }

    #[test]
    fn cover_image_is_audio_and_a_movie_can_be_extracted_to_mp3() -> Result<()> {
        let mut payload = serde_json::json!({
            "format":{"format_name":"mp3","duration":"5613"},
            "streams":[{"codec_type":"audio"},{"codec_type":"video","disposition":{"attached_pic":1}}]
        });
        let meta = parse_probe_meta(&payload)?;
        assert_eq!(meta.kind, "audio");
        assert!(build_conversion_suggestions(&meta)
            .iter()
            .all(|s| s.kind == "audio"));
        payload["streams"][1]["disposition"]["attached_pic"] = 0.into();
        let meta = parse_probe_meta(&payload)?;
        assert_eq!(meta.kind, "video");
        let choices = build_conversion_suggestions(&meta);
        assert!(choices.iter().any(|s| s.container == "mp3"));
        assert!(choices.iter().any(|s| s.container == "mp4"));
        Ok(())
    }

    #[tokio::test]
    #[ignore = "needs ffprobe and KAVA_TEST_AUDIO"]
    async fn inspect_audio_with_cover_using_ffprobe() -> Result<()> {
        let path = PathBuf::from(std::env::var("KAVA_TEST_AUDIO")?);
        let result = probe_file(Path::new("ffprobe"), &path).await?;
        assert_eq!(result.meta.kind, "audio");
        assert_eq!(result.meta.duration_sec, Some(5613));
        assert!(result.suggestions.iter().any(|s| s.container == "mp3"));
        Ok(())
    }
}
