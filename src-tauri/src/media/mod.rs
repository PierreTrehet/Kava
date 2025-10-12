use std::{env, path::PathBuf, process::Command};

use anyhow::{anyhow, Result};
use dirs;
use serde::Serialize;
use serde_json::{Deserializer, Value};
use tauri::{AppHandle, Manager};
use tokio::fs;
use tracing::debug;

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
            (BinaryKind::LibVlc, "windows") => "libvlc.dll",
            (BinaryKind::LibVlc, "macos") => "libvlc.dylib",
            (BinaryKind::LibVlc, _) => "libvlc.so",
        }
    }

    fn version_args(self) -> Option<&'static [&'static str]> {
        match self {
            BinaryKind::YtDlp => Some(&["--version"]),
            BinaryKind::Ffmpeg => Some(&["-version"]),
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
        for relative in candidate_relatives() {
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
    for relative in candidate_relatives() {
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

fn candidate_relatives() -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("bin")];
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;

    match (os, arch) {
        ("windows", "x86_64") | ("windows", "amd64") => {
            dirs.push(PathBuf::from("bin/win-x64"));
        }
        ("windows", "aarch64") | ("windows", "arm64") => {
            dirs.push(PathBuf::from("bin/win-arm64"));
        }
        ("windows", arch) if arch.starts_with("x86") => {
            dirs.push(PathBuf::from("bin/win-x86"));
        }
        ("linux", "x86_64") => {
            dirs.push(PathBuf::from("bin/linux-x64"));
        }
        ("linux", "aarch64") | ("linux", "arm64") => {
            dirs.push(PathBuf::from("bin/linux-arm64"));
        }
        ("macos", "aarch64") | ("macos", "arm64") => {
            dirs.push(PathBuf::from("bin/macos-arm64"));
        }
        ("macos", "x86_64") => {
            dirs.push(PathBuf::from("bin/macos-x64"));
        }
        _ => {}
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

#[derive(Debug, Clone, Serialize)]
pub struct Html5ConversionResult {
    pub path: String,
    pub fresh: bool,
}

pub async fn prepare_html5(
    app: &AppHandle,
    id: &str,
    source: &str,
) -> Result<Html5ConversionResult> {
    let ffmpeg_path = binary_path(app, BinaryKind::Ffmpeg).ok_or_else(|| {
        anyhow!("ffmpeg introuvable. Ajoutez le bundle ffmpeg dans resources/bin.")
    })?;

    if !ffmpeg_path.exists() {
        return Err(anyhow!(
            "ffmpeg introuvable. Ajoutez le bundle ffmpeg dans resources/bin."
        ));
    }

    let cache_dir = app
        .path_resolver()
        .app_cache_dir()
        .ok_or_else(|| anyhow!("Impossible de déterminer le cache applicatif"))?
        .join("html5-cache");

    fs::create_dir_all(&cache_dir).await?;

    let output_path = cache_dir.join(format!("{id}.webm"));
    if output_path.exists() {
        return Ok(Html5ConversionResult {
            path: output_path.to_string_lossy().into_owned(),
            fresh: false,
        });
    }

    let ffmpeg = ffmpeg_path.clone();
    let output_clone = output_path.clone();
    let input_path = PathBuf::from(source);
    if !input_path.exists() {
        return Err(anyhow!("Fichier introuvable: {}", source));
    }
    let source_owned = input_path.to_string_lossy().to_string();

    let ffmpeg_output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(ffmpeg)
            .arg("-y")
            .arg("-i")
            .arg(&source_owned)
            .arg("-c:v")
            .arg("libvpx")
            .arg("-crf")
            .arg("32")
            .arg("-b:v")
            .arg("1M")
            .arg("-c:a")
            .arg("libvorbis")
            .arg("-b:a")
            .arg("128k")
            .arg(&output_clone)
            .output()
    })
    .await
    .map_err(|err| anyhow!("execution ffmpeg bloquée: {}", err))??;

    if !ffmpeg_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr);
        let stderr = stderr.trim();
        if stderr.is_empty() {
            let code = ffmpeg_output.status.code().unwrap_or(-1);
            return Err(anyhow!("ffmpeg a échoué avec le code {}", code));
        }
        return Err(anyhow!("ffmpeg a échoué : {}", stderr));
    }

    let _ = app.fs_scope().allow_file(&output_path);

    Ok(Html5ConversionResult {
        path: output_path.to_string_lossy().into_owned(),
        fresh: true,
    })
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

pub async fn inspect_playlist(app: &AppHandle, url: &str) -> Result<Option<PlaylistDetails>> {
    let path =
        resolve_binary(app, BinaryKind::YtDlp).ok_or_else(|| anyhow!("yt-dlp introuvable"))?;
    if !path.exists() {
        return Err(anyhow!("yt-dlp introuvable"));
    }

    let binary_path = path.clone();
    let url_owned = url.to_string();

    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(binary_path)
            .arg("--dump-single-json")
            .arg("--flat-playlist")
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
        return Ok(None);
    }
    let value: Value = serde_json::from_str(stdout_trimmed)?;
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
    for (position, entry) in entries_value.iter().enumerate() {
        let id = match entry.get("id").and_then(Value::as_str) {
            Some(id) => id.to_string(),
            None => continue,
        };
        let title = entry
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Sans titre")
            .to_string();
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

    Ok(Some(PlaylistDetails {
        id: playlist_id,
        title: playlist_title,
        uploader: playlist_uploader,
        thumb_url: playlist_thumb,
        entries,
        source,
    }))
}
