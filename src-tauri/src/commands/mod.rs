use std::collections::{HashMap, HashSet};
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use anyhow::anyhow;
use chrono::{DateTime, Duration, Utc};
use directories::ProjectDirs;
#[cfg(target_os = "windows")]
use once_cell::sync::Lazy;
#[cfg(target_os = "windows")]
use parking_lot::Mutex;
use sanitize_filename::sanitize;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::api::{os, shell};
use tauri::{AppHandle, Manager, State, Window};
use tracing::{error, info, warn};
use uuid::Uuid;
use walkdir::WalkDir;
#[cfg(target_os = "windows")]
use windows_sys::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
    DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_ROUND,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_CAPTION, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME,
    WS_EX_STATICEDGE, WS_EX_WINDOWEDGE,
};

use crate::conversion::{emit_conversion_event, emit_conversion_removed, spawn_conversion_worker};
use crate::conversion_plan::ConversionPlan;
use crate::db::{
    utc_now_string, DownloadMetaRecord, FolderRecord, LibraryCacheRecord, LibraryRecord,
    LicenseRecord, PlaylistRecord, PreferencesRecord,
};
use crate::state::{
    AppState, AudioFormat, ConversionJob, ConversionStatus, DownloadJob, JobError, JobState,
    Source, TargetKind, VideoFormat,
};
use crate::worker::{emit_job_event, emit_job_removed, spawn_download_worker};
use crate::{
    app_update,
    runtime::{self, RuntimeHealthSnapshot},
};
use crate::{
    media::{self, normalize_source, BinaryStatus, PlaylistDetails},
    path_utils::{normalize_path, normalize_path_str},
    player::{MediaKind, PlayerSnapshot},
};

#[cfg(target_os = "windows")]
static WINDOW_STYLE_CACHE: Lazy<Mutex<HashMap<isize, (isize, isize)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

const LIBRARY_RESCAN_EVENT: &str = "library://rescan";
static LIBRARY_RESCAN_RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Serialize, Clone)]
pub struct LibraryRescanEventPayload {
    pub status: String,
    pub items: Option<Vec<LibraryItem>>,
    pub error: Option<String>,
}

fn emit_library_rescan_event(app: &AppHandle, payload: LibraryRescanEventPayload) {
    if let Err(error) = app.emit_all(LIBRARY_RESCAN_EVENT, payload) {
        tracing::warn!(target = "kava", %error, "failed to emit library rescan event");
    }
}

fn infer_source_from_url(url: &str) -> Option<&'static str> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if lower.contains("youtube.com") || lower.contains("youtu.be") || lower.contains("ytimg.com") {
        return Some("youtube");
    }
    if lower.contains("soundcloud.com") {
        return Some("soundcloud");
    }
    if lower.contains("tiktok.com") {
        return Some("tiktok");
    }
    if lower.contains("twitch.tv") {
        return Some("twitch");
    }
    if lower.contains("instagram.com") || lower.contains("cdninstagram.com") {
        return Some("instagram");
    }
    if lower.contains("twitter.com") || lower.contains("x.com") {
        return Some("twitter");
    }
    if lower.contains(".rss")
        || lower.contains("/feed")
        || lower.contains("podcast")
        || lower.contains("rssfeed")
    {
        return Some("rss");
    }
    None
}

fn source_display_label(source: &str) -> Option<&'static str> {
    match source {
        "youtube" => Some("YouTube"),
        "soundcloud" => Some("SoundCloud"),
        "tiktok" => Some("TikTok"),
        "twitch" => Some("Twitch"),
        "instagram" => Some("Instagram"),
        "twitter" => Some("Twitter / X"),
        "rss" => Some("Podcast RSS"),
        _ => None,
    }
}

fn is_cross_device_error(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(17) | Some(18))
}

fn ensure_unique_destination(dir: &Path, file_name: &OsStr) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }

    let file_path = Path::new(file_name);
    let mut stem = file_path
        .file_stem()
        .and_then(|value| value.to_str())
        .map(|value| value.to_string())
        .unwrap_or_else(|| file_name.to_string_lossy().to_string());
    if stem.trim().is_empty() {
        stem = "media".into();
    }
    let extension = file_path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_string());

    let mut index = 1;
    loop {
        let candidate_name = match extension.as_deref() {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let next_path = dir.join(candidate_name);
        if !next_path.exists() {
            return next_path;
        }
        index += 1;
    }
}

fn infer_kind_from_path(path: &Path) -> Option<TargetKind> {
    let ext = path.extension()?.to_str()?.trim();
    if ext.is_empty() {
        return None;
    }
    let lower = ext.to_ascii_lowercase();
    let ext_ref = lower.as_str();
    if AUDIO_EXTENSIONS
        .iter()
        .any(|candidate| ext_ref == *candidate)
    {
        return Some(TargetKind::Audio);
    }
    if VIDEO_EXTENSIONS
        .iter()
        .any(|candidate| ext_ref == *candidate)
    {
        return Some(TargetKind::Video);
    }
    None
}

fn resolve_sidecar_artwork_path(media_path: &Path) -> Option<String> {
    let parent = media_path.parent()?;
    let stem = media_path.file_stem()?.to_str()?.trim();
    if stem.is_empty() {
        return None;
    }

    let mut candidates: Vec<(u8, PathBuf)> = Vec::new();
    let entries = fs::read_dir(parent).ok()?;

    for entry in entries.flatten() {
        let candidate = entry.path();
        if !candidate.is_file() {
            continue;
        }
        if candidate == media_path {
            continue;
        }
        let candidate_stem = match candidate.file_stem().and_then(|value| value.to_str()) {
            Some(value) if value.eq_ignore_ascii_case(stem) => value,
            _ => continue,
        };
        if candidate_stem.is_empty() {
            continue;
        }
        let extension = match candidate.extension().and_then(|ext| ext.to_str()) {
            Some(ext) => ext.to_ascii_lowercase(),
            None => continue,
        };
        let priority = match extension.as_str() {
            "png" => 0,
            "jpg" | "jpeg" => 1,
            "webp" => 2,
            "bmp" => 3,
            "gif" => 4,
            _ => continue,
        };
        candidates.push((priority, candidate));
    }

    candidates
        .into_iter()
        .min_by_key(|(priority, _)| *priority)
        .map(|(_, path)| normalize_path(&path))
}

fn relocate_media_file(source_path: &Path, destination_dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(destination_dir).map_err(|err| format!("MOVE_FAILED: {}", err))?;

    let file_name = source_path
        .file_name()
        .ok_or_else(|| "Nom de fichier introuvable".to_string())?;

    let mut destination_path = destination_dir.join(file_name);
    if destination_path == source_path {
        return Ok(destination_path);
    }

    if destination_path.exists() {
        destination_path = ensure_unique_destination(destination_dir, file_name);
    }

    match fs::rename(source_path, &destination_path) {
        Ok(_) => Ok(destination_path),
        Err(err) if is_cross_device_error(&err) => {
            fs::copy(source_path, &destination_path)
                .map_err(|copy_err| format!("MOVE_FAILED: {}", copy_err))?;
            fs::remove_file(source_path)
                .map_err(|remove_err| format!("MOVE_FAILED: {}", remove_err))?;
            Ok(destination_path)
        }
        Err(err) => Err(format!("MOVE_FAILED: {}", err)),
    }
}

const FREE_PLAN_QUOTA: u32 = 10;
const MONTHLY_PLAN_DAYS: i64 = 30;
const DEFAULT_LANGUAGE_CODE: &str = "fr";

#[derive(Debug, Deserialize)]
pub struct AnalyzeUrlPayload {
    pub url: String,
    #[serde(rename = "cookiesProfile")]
    pub cookies_profile: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AnalyzeUrlResponse {
    pub ok: bool,
    pub meta: Option<MediaMeta>,
    pub playlist: Option<PlaylistInfo>,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MediaMeta {
    pub id: String,
    pub source: String,
    pub title: String,
    pub uploader: String,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub formats: Vec<MediaFormat>,
    #[serde(rename = "webpageUrl")]
    pub webpage_url: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct MediaFormat {
    #[serde(rename = "formatId")]
    pub format_id: String,
    pub kind: MediaFormatKind,
    #[serde(rename = "displayExt")]
    pub ext: Option<String>,
    #[serde(rename = "audioCodec")]
    pub acodec: Option<String>,
    #[serde(rename = "videoCodec")]
    pub vcodec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub tbr: Option<f64>,
    pub abr: Option<f64>,
    pub vbr: Option<f64>,
    pub filesize: Option<u64>,
    #[serde(rename = "filesizeApprox")]
    pub filesize_approx: Option<u64>,
    #[serde(rename = "formatNote")]
    pub format_note: Option<String>,
    #[serde(rename = "dynamicRange")]
    pub dynamic_range: Option<String>,
    pub language: Option<String>,
    pub protocol: Option<String>,
    #[serde(rename = "audioChannels")]
    pub audio_channels: Option<u32>,
    #[serde(rename = "isDrm")]
    pub is_drm: bool,
    #[serde(rename = "containerExt")]
    pub container_ext: Option<String>,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MediaFormatKind {
    Audio,
    Video,
    Progressive,
    Subtitle,
    Other,
}

#[derive(Debug, Serialize)]
pub struct PlaylistInfo {
    pub id: String,
    pub title: String,
    pub source: String,
    pub count: usize,
    pub entries: Vec<PlaylistEntryInfo>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PlaylistEntryInfo {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub index: Option<u32>,
}

#[tauri::command]
pub async fn analyze_url(app: AppHandle, payload: AnalyzeUrlPayload) -> AnalyzeUrlResponse {
    tracing::info!(
        target = "kava",
        url = %payload.url,
        "analyze_url invoked"
    );
    let playlist_result = media::inspect_playlist(&app, &payload.url).await;
    if let Ok(Some(details)) = playlist_result {
        let playlist_info = map_playlist_details(details.clone());
        let meta = map_playlist_meta(&payload.url, &details);
        return AnalyzeUrlResponse {
            ok: true,
            meta: Some(meta),
            playlist: Some(playlist_info),
            reason: None,
        };
    } else if let Err(error) = playlist_result.as_ref() {
        tracing::debug!(
            target = "kava",
            url = %payload.url,
            %error,
            "playlist inspection failed; attempting single-item analysis"
        );
    }

    match media::analyze_with_ytdlp(&app, &payload.url).await {
        Ok(value) => match map_meta(&payload.url, &value) {
            Some(meta) => AnalyzeUrlResponse {
                ok: true,
                meta: Some(meta),
                playlist: None,
                reason: None,
            },
            None => AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some("Metadata incomplete".into()),
            },
        },
        Err(error) => {
            tracing::warn!(
                target = "kava",
                url = %payload.url,
                %error,
                "analyze via yt-dlp failed"
            );
            AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some(format!("YTDLP_ERROR: {}", error)),
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPayload {
    pub url: String,
    pub source: Option<String>,
    pub target: TargetKind,
    #[serde(rename = "audioFmt")]
    pub audio_fmt: Option<AudioFormat>,
    #[serde(rename = "videoFmt")]
    pub video_fmt: Option<VideoFormat>,
    #[serde(rename = "formatId")]
    pub format_id: Option<String>,
    #[serde(rename = "outTemplate")]
    pub out_template: Option<String>,
    pub meta: Option<EnqueueDownloadMeta>,
    pub playlist: Option<EnqueueDownloadPlaylist>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadMeta {
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPlaylist {
    pub id: Option<String>,
    pub title: Option<String>,
    pub entries: Vec<EnqueueDownloadPlaylistEntry>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPlaylistEntry {
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub url: String,
    pub title: Option<String>,
    pub uploader: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub index: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct EnqueueDownloadResponse {
    pub id: String,
    pub ids: Vec<String>,
}

#[tauri::command]
pub async fn enqueue_download(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: EnqueueDownloadPayload,
) -> Result<EnqueueDownloadResponse, String> {
    let EnqueueDownloadPayload {
        url,
        source: payload_source,
        target,
        audio_fmt,
        video_fmt,
        format_id,
        out_template: _,
        meta,
        playlist,
    } = payload;

    let source = payload_source
        .as_deref()
        .map(Source::from_str)
        .unwrap_or_default();

    let playlist_entries = playlist
        .as_ref()
        .map(|list| list.entries.len())
        .unwrap_or(0);

    let playlist_items_arg = playlist.as_ref().and_then(|list| {
        let mut indices: Vec<u32> = list
            .entries
            .iter()
            .filter_map(|entry| entry.index)
            .collect();
        if indices.is_empty() {
            None
        } else {
            indices.sort_unstable();
            Some(
                indices
                    .iter()
                    .map(|value| value.to_string())
                    .collect::<Vec<_>>()
                    .join(","),
            )
        }
    });

    tracing::info!(
        target = "kava",
        url = %url,
        target_kind = %target.as_str(),
        playlist_entries = playlist_entries,
        "enqueue_download invoked"
    );

    if let Some(ref playlist) = playlist {
        if playlist.entries.is_empty() {
            return Err("Playlist vide ou invalide".into());
        }
    }

    let id = Uuid::new_v4().to_string();
    let mut job = DownloadJob::new(id.clone(), url.clone(), source, target.clone());
    job.audio_fmt = audio_fmt.clone();
    job.video_fmt = video_fmt.clone();
    job.webpage_url = Some(url.clone());
    job.fmt = format_id.clone();

    if let Some(ref meta) = meta {
        job.video_id = meta.video_id.clone();
        job.title = meta.title.clone();
        job.uploader = meta.uploader.clone();
        job.duration_sec = meta.duration_sec;
        job.license_label = meta.license_label.clone();
        job.thumb_url = meta.thumb_url.clone();
    }

    if let Some(ref playlist) = playlist {
        let total = playlist.entries.len() as u32;
        job.playlist_total = Some(total);
        job.playlist_completed = Some(0);
        if job.duration_sec.is_none() {
            let total_duration: u64 = playlist
                .entries
                .iter()
                .filter_map(|entry| entry.duration_sec)
                .sum();
            if total_duration > 0 {
                job.duration_sec = Some(total_duration);
            }
        }
        if job.thumb_url.is_none() {
            job.thumb_url = playlist
                .entries
                .iter()
                .find_map(|entry| entry.thumb_url.clone());
            if job.thumb_url.is_none() {
                job.thumb_url = playlist.thumb_url.clone();
            }
        }
        if job.uploader.is_none() {
            job.uploader = playlist
                .entries
                .iter()
                .find_map(|entry| entry.uploader.clone())
                .or_else(|| playlist.uploader.clone())
                .or_else(|| meta.as_ref().and_then(|m| m.uploader.clone()));
        }
        if job.title.is_none() {
            job.title = playlist.title.clone();
        }
        if let Some(ref items) = playlist_items_arg {
            job.playlist_items = Some(items.clone());
        }
    }

    let job_clone = job.clone();

    state.enqueue_job(job).map_err(|err| err.to_string())?;

    if let Err(err) = state.sync_download_meta_from_job(&job_clone) {
        warn!(
            target = "kava",
            job_id = %job_clone.id,
            %err,
            "failed to persist initial download metadata"
        );
    }

    tracing::info!(
        target = "kava",
        job_id = %id,
        url = %url,
        target = %target.as_str(),
        "job enqueued"
    );

    emit_job_event(&app, &job_clone);

    spawn_download_worker(app, id.clone());

    Ok(EnqueueDownloadResponse {
        id: id.clone(),
        ids: vec![id],
    })
}

#[derive(Debug, Deserialize)]
pub struct JobCommandPayload {
    pub id: String,
}

#[derive(Debug, Deserialize)]
pub struct RemoveJobPayload {
    pub id: String,
    #[serde(rename = "deleteFile")]
    pub delete_file: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct CommandStatus {
    pub ok: bool,
}

#[derive(Debug, Deserialize)]
pub struct PlayerLoadPayload {
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Deserialize)]
pub struct PlayerSeekPayload {
    #[serde(rename = "positionMs")]
    pub position_ms: i64,
}

#[derive(Debug, Deserialize)]
pub struct PlayerVolumePayload {
    pub volume: i32,
}

#[derive(Debug, Serialize, Clone)]
pub struct LibraryItem {
    pub id: String,
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub source: String,
    #[serde(rename = "sourceLabel", skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    pub kind: String,
    pub title: String,
    pub uploader: String,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    pub path: String,
    #[serde(rename = "artworkPath")]
    pub artwork_path: Option<String>,
    #[serde(rename = "webpageUrl")]
    pub webpage_url: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "sizeBytes")]
    pub size_bytes: Option<u64>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
    #[serde(rename = "playlistName")]
    pub playlist_name: Option<String>,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    #[serde(rename = "folderName")]
    pub folder_name: Option<String>,
    #[serde(rename = "folderPath")]
    pub folder_path: Option<String>,
    #[serde(rename = "folderKind")]
    pub folder_kind: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LibraryPlaylist {
    pub id: String,
    pub name: String,
    #[serde(rename = "itemIds")]
    pub item_ids: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LibraryFolder {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "wma", "aiff", "alac",
];
const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "wmv", "m4v", "flv", "mpg", "mpeg",
];
const IGNORED_EXTENSIONS: &[&str] = &[
    "part",
    "tmp",
    "temp",
    "partial",
    "crdownload",
    "download",
    "ini",
    "db",
    "lnk",
    "url",
    "json",
    "txt",
    "xml",
    "jpg",
    "jpeg",
    "png",
    "gif",
    "bmp",
    "webp",
    "svg",
    "heic",
];
const IGNORED_FILENAMES: &[&str] = &["desktop.ini", "thumbs.db", ".ds_store"];

#[derive(Clone)]
struct FolderMeta {
    id: String,
    name: String,
    canonical_path: PathBuf,
    path_string: String,
    kind: String,
}

#[derive(Clone)]
struct ScannedLibraryItem {
    item: LibraryItem,
}

fn allow_local_path(app: &AppHandle, raw_path: &str) {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return;
    }

    let path = Path::new(trimmed);
    if path.is_dir() {
        let _ = app.fs_scope().allow_directory(path, true);
    } else {
        let _ = app.fs_scope().allow_file(path);
    }
}

fn allow_library_item_assets(app: &AppHandle, item: &LibraryItem) {
    allow_local_path(app, &item.path);

    if let Some(artwork_path) = item.artwork_path.as_deref() {
        let trimmed = artwork_path.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("data:")
            || trimmed.starts_with("http://")
            || trimmed.starts_with("https://")
        {
            return;
        }
        allow_local_path(app, trimmed);
    }
}

fn cache_record_to_library_item(record: LibraryCacheRecord) -> LibraryItem {
    LibraryItem {
        id: record.id,
        video_id: record.video_id,
        source: record.source,
        source_label: record.source_label,
        kind: record.kind,
        title: record.title,
        uploader: record.uploader,
        license_label: record.license_label,
        path: record.path,
        artwork_path: record.artwork_path,
        webpage_url: record.webpage_url,
        duration_sec: record.duration_sec,
        size_bytes: record.size_bytes,
        created_at: record.created_at,
        playlist_id: record.playlist_id,
        playlist_name: record.playlist_name,
        folder_id: record.folder_id,
        folder_name: record.folder_name,
        folder_path: record.folder_path,
        folder_kind: record.folder_kind,
    }
}

fn library_item_to_cache_record(item: &LibraryItem) -> LibraryCacheRecord {
    LibraryCacheRecord {
        id: item.id.clone(),
        video_id: item.video_id.clone(),
        source: item.source.clone(),
        source_label: item.source_label.clone(),
        kind: item.kind.clone(),
        title: item.title.clone(),
        uploader: item.uploader.clone(),
        license_label: item.license_label.clone(),
        path: item.path.clone(),
        artwork_path: item.artwork_path.clone(),
        webpage_url: item.webpage_url.clone(),
        duration_sec: item.duration_sec,
        size_bytes: item.size_bytes,
        created_at: item.created_at.clone(),
        playlist_id: item.playlist_id.clone(),
        playlist_name: item.playlist_name.clone(),
        folder_id: item.folder_id.clone(),
        folder_name: item.folder_name.clone(),
        folder_path: item.folder_path.clone(),
        folder_kind: item.folder_kind.clone(),
        updated_at: utc_now_string(),
    }
}

fn build_download_library_item(
    app: &AppHandle,
    state: &AppState,
    record: LibraryRecord,
) -> Result<Option<LibraryItem>, String> {
    let path = record
        .path
        .as_ref()
        .map(|value| normalize_path_str(value).into_owned())
        .unwrap_or_default();

    if path.trim().is_empty() {
        return Ok(None);
    }

    let path_ref = Path::new(&path);
    if path_ref.exists() {
        let _ = app.fs_scope().allow_file(path_ref);
    }

    let meta = state
        .get_download_metadata(&record.id)
        .map_err(|err| err.to_string())?;

    let fallback_title = path_ref
        .file_stem()
        .and_then(|os| os.to_str())
        .unwrap_or("Sans titre")
        .to_string();

    let title = record
        .title
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.title.clone())
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or(fallback_title);

    let uploader = record
        .uploader
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.uploader.clone())
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| "Inconnu".to_string());

    let webpage_url = meta
        .as_ref()
        .and_then(|snapshot| snapshot.webpage_url.clone())
        .or_else(|| record.webpage_url.clone());

    let mut source = meta
        .as_ref()
        .and_then(|snapshot| {
            let trimmed = snapshot.source.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .unwrap_or_else(|| record.source.as_str().to_string());

    if source == "unknown" {
        if let Some(ref url) = webpage_url {
            if let Some(detected) = infer_source_from_url(url) {
                source = detected.to_string();
            }
        }
    }

    let source_label = source_display_label(&source)
        .map(|label| label.to_string())
        .or_else(|| {
            webpage_url
                .as_ref()
                .and_then(|url| infer_source_from_url(url))
                .and_then(source_display_label)
                .map(|label| label.to_string())
        });

    let item = LibraryItem {
        id: record.id,
        video_id: record
            .video_id
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.video_id.clone())),
        source,
        source_label,
        kind: record.target.as_str().to_string(),
        title,
        uploader,
        license_label: record.license_label.or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.license_label.clone())
        }),
        path,
        artwork_path: record.thumb_url.or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.thumb_url.clone())
        }),
        webpage_url,
        duration_sec: record
            .duration_sec
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.duration_sec)),
        size_bytes: record
            .size_bytes
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.size_bytes)),
        created_at: record.created_at,
        playlist_id: record.playlist_id,
        playlist_name: record.playlist_name,
        folder_id: record.folder_id,
        folder_name: record.folder_name,
        folder_path: record.folder_path,
        folder_kind: record.folder_kind,
    };

    allow_library_item_assets(app, &item);
    Ok(Some(item))
}

fn classify_extension(extension: Option<&OsStr>, fallback: &'static str) -> Option<&'static str> {
    let ext = extension
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() && IGNORED_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }

    if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return Some("audio");
    }
    if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        return Some("video");
    }

    match fallback {
        "audio" if ext.is_empty() => Some("audio"),
        "video" if ext.is_empty() => Some("video"),
        _ => None,
    }
}

fn canonical_token(path: &Path) -> Option<String> {
    let candidate = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    Some(normalize_path(&candidate).to_ascii_lowercase())
}

fn system_time_to_iso(time: SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn metadata_created_at(metadata: &fs::Metadata) -> String {
    metadata
        .created()
        .or_else(|_| metadata.modified())
        .map(system_time_to_iso)
        .unwrap_or_else(|_| Utc::now().to_rfc3339())
}

fn normalize_match_text(value: &str) -> String {
    value
        .split_whitespace()
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_ascii_lowercase()
}

fn normalize_optional_match_text(value: Option<&str>) -> Option<String> {
    value
        .map(normalize_match_text)
        .filter(|normalized| !normalized.is_empty() && normalized != "inconnu")
}

fn score_scanned_match(
    record_kind: &str,
    record_title: &str,
    record_uploader: Option<&str>,
    record_webpage_url: Option<&str>,
    record_folder_id: Option<&str>,
    candidate: &LibraryItem,
) -> Option<u8> {
    if candidate.kind != record_kind {
        return None;
    }

    let candidate_title = normalize_match_text(&candidate.title);
    if candidate_title.is_empty() {
        return None;
    }

    let wanted_title = normalize_match_text(record_title);
    if wanted_title.is_empty() || wanted_title != candidate_title {
        return None;
    }

    let wanted_url = normalize_optional_match_text(record_webpage_url);
    let candidate_url = normalize_optional_match_text(candidate.webpage_url.as_deref());
    if wanted_url.is_some() && wanted_url == candidate_url {
        return Some(100);
    }

    let wanted_uploader = normalize_optional_match_text(record_uploader);
    let candidate_uploader = normalize_optional_match_text(Some(candidate.uploader.as_str()));
    if wanted_uploader.is_some() && wanted_uploader == candidate_uploader {
        let mut score = 80;
        if record_folder_id.is_some() && record_folder_id == candidate.folder_id.as_deref() {
            score += 5;
        }
        return Some(score);
    }

    if wanted_uploader.is_none() || candidate_uploader.is_none() {
        let mut score = 60;
        if record_folder_id.is_some() && record_folder_id == candidate.folder_id.as_deref() {
            score += 5;
        }
        return Some(score);
    }

    None
}

fn configured_scan_dirs(state: &AppState) -> Vec<(PathBuf, &'static str)> {
    let prefs = state.preferences().ok().flatten().unwrap_or_default();
    let audio_fallback = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video_fallback = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();
    let (audio_dir, _) = resolve_path_pref(&prefs.audio_dir, &audio_fallback);
    let (video_dir, _) = resolve_path_pref(&prefs.video_dir, &video_fallback);

    vec![
        (PathBuf::from(audio_dir), "audio"),
        (PathBuf::from(video_dir), "video"),
    ]
}

fn directories_to_scan(
    state: &AppState,
    custom: &[(PathBuf, &'static str)],
) -> Vec<(PathBuf, &'static str)> {
    let mut targets = Vec::new();
    let mut seen = HashSet::new();

    let mut push_target = |path: PathBuf, kind: &'static str| {
        if !path.exists() {
            return;
        }
        let canonical = path.canonicalize().unwrap_or(path.clone());
        let token = normalize_path(&canonical).to_ascii_lowercase();
        if seen.insert(token) {
            targets.push((canonical, kind));
        }
    };

    for (path, kind) in configured_scan_dirs(state) {
        push_target(path, kind);
    }

    for (path, kind) in custom {
        push_target(path.clone(), *kind);
    }

    targets
}

async fn discover_files(
    app: &AppHandle,
    known_paths: &mut HashSet<String>,
    pending_tokens: &HashSet<String>,
    targets: &[(PathBuf, &'static str)],
    folders: &[FolderMeta],
    playlist_assignments: &HashMap<String, (String, String)>,
    cached_by_token: &HashMap<String, LibraryCacheRecord>,
) -> Vec<ScannedLibraryItem> {
    let mut results = Vec::new();

    for (dir, fallback_kind) in targets {
        if !dir.exists() {
            continue;
        }

        for entry in WalkDir::new(dir)
            .max_depth(4)
            .into_iter()
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let canonical_path = match path.canonicalize() {
                Ok(value) => value,
                Err(_) => path.to_path_buf(),
            };
            let display_path = normalize_path(&canonical_path);
            let token = display_path.to_ascii_lowercase();
            if known_paths.contains(&token) || pending_tokens.contains(&token) {
                continue;
            }

            if let Some(file_name_os) = path.file_name() {
                if let Some(file_name_str) = file_name_os.to_str() {
                    let lower = file_name_str.to_ascii_lowercase();
                    if IGNORED_FILENAMES.contains(&lower.as_str()) {
                        continue;
                    }
                }
            }

            let kind = match classify_extension(path.extension(), fallback_kind) {
                Some(kind) => kind,
                None => continue,
            };
            if display_path.is_empty() {
                continue;
            }

            let metadata = match std::fs::metadata(path) {
                Ok(meta) => meta,
                Err(_) => continue,
            };
            let size_bytes = Some(metadata.len());
            let created_at = metadata_created_at(&metadata);

            let folder_meta = folders
                .iter()
                .find(|folder| canonical_path.starts_with(&folder.canonical_path));

            let id_seed = format!("fs:{}", token);
            let id = Uuid::new_v5(&Uuid::NAMESPACE_URL, id_seed.as_bytes()).to_string();
            let library_id = format!("fs-{}", id);
            let playlist_assignment = playlist_assignments.get(&library_id);

            if let Some(cached) = cached_by_token.get(&token) {
                let cache_still_valid = cached.kind == kind
                    && cached.size_bytes == size_bytes
                    && cached.created_at == created_at;

                if cache_still_valid {
                    results.push(ScannedLibraryItem {
                        item: LibraryItem {
                            id: library_id,
                            video_id: cached.video_id.clone(),
                            source: cached.source.clone(),
                            source_label: cached.source_label.clone(),
                            kind: kind.to_string(),
                            title: cached.title.clone(),
                            uploader: cached.uploader.clone(),
                            license_label: cached.license_label.clone(),
                            path: display_path.clone(),
                            artwork_path: cached
                                .artwork_path
                                .clone()
                                .or_else(|| resolve_sidecar_artwork_path(path)),
                            webpage_url: cached.webpage_url.clone(),
                            duration_sec: cached.duration_sec,
                            size_bytes,
                            created_at: created_at.clone(),
                            playlist_id: playlist_assignment
                                .map(|(playlist_id, _)| playlist_id.clone())
                                .or_else(|| cached.playlist_id.clone()),
                            playlist_name: playlist_assignment
                                .map(|(_, playlist_name)| playlist_name.clone())
                                .or_else(|| cached.playlist_name.clone()),
                            folder_id: folder_meta
                                .map(|folder| folder.id.clone())
                                .or_else(|| cached.folder_id.clone()),
                            folder_name: folder_meta
                                .map(|folder| folder.name.clone())
                                .or_else(|| cached.folder_name.clone()),
                            folder_path: folder_meta
                                .map(|folder| folder.path_string.clone())
                                .or_else(|| cached.folder_path.clone()),
                            folder_kind: folder_meta
                                .map(|folder| folder.kind.clone())
                                .or_else(|| cached.folder_kind.clone()),
                        },
                    });
                    known_paths.insert(token);
                    continue;
                }
            }

            let summary = match crate::media::extract_media_tag_summary(app, path).await {
                Ok(summary) => Some(summary),
                Err(error) => {
                    tracing::debug!(
                        target = "kava",
                        path = %path.display(),
                        %error,
                        "unable to extract metadata while scanning library"
                    );
                    None
                }
            };

            let file_stem = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
                .unwrap_or_else(|| "Sans titre".to_string());

            let title = summary
                .as_ref()
                .and_then(|meta| meta.title.clone())
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(file_stem.clone());

            let uploader = summary
                .as_ref()
                .and_then(|meta| meta.artist.clone())
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "Inconnu".to_string());

            let source_url = summary.as_ref().and_then(|meta| meta.source_url.clone());
            let source = source_url
                .as_deref()
                .map(normalize_source)
                .unwrap_or("unknown")
                .to_string();
            let source_label = source_display_label(&source)
                .map(|label| label.to_string())
                .or_else(|| {
                    source_url
                        .as_ref()
                        .and_then(|url| infer_source_from_url(url))
                        .and_then(source_display_label)
                        .map(|label| label.to_string())
                });

            results.push(ScannedLibraryItem {
                item: LibraryItem {
                    id: library_id,
                    video_id: None,
                    source,
                    source_label,
                    kind: kind.into(),
                    title,
                    uploader,
                    license_label: None,
                    path: display_path.clone(),
                    artwork_path: summary
                        .as_ref()
                        .and_then(|meta| meta.cover_data_url.clone())
                        .or_else(|| resolve_sidecar_artwork_path(path)),
                    webpage_url: source_url,
                    duration_sec: summary.as_ref().and_then(|meta| meta.duration_sec),
                    size_bytes,
                    created_at,
                    playlist_id: playlist_assignment.map(|(playlist_id, _)| playlist_id.clone()),
                    playlist_name: playlist_assignment
                        .map(|(_, playlist_name)| playlist_name.clone()),
                    folder_id: folder_meta.map(|folder| folder.id.clone()),
                    folder_name: folder_meta.map(|folder| folder.name.clone()),
                    folder_path: folder_meta.map(|folder| folder.path_string.clone()),
                    folder_kind: folder_meta.map(|folder| folder.kind.clone()),
                },
            });

            known_paths.insert(token);
        }
    }

    results
}

#[tauri::command]
pub async fn pause_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job = state
        .update_job_state(&payload.id, JobState::Paused)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn resume_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job_id = payload.id.clone();
    let job = state
        .update_job_state(&payload.id, JobState::Queued)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    crate::worker::spawn_download_worker(app.clone(), job_id);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn cancel_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job = state
        .update_job_error(&payload.id, Some(JobError::Interrupted))
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn library_get_items(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LibraryItem>, String> {
    let records = state.library_items().map_err(|err| err.to_string())?;
    let mut items = Vec::new();
    let mut known_ids = HashSet::new();
    let mut known_paths = HashSet::new();

    for record in records {
        let Some(item) = build_download_library_item(&app, &state, record)? else {
            continue;
        };

        known_ids.insert(item.id.clone());
        if let Some(token) = canonical_token(Path::new(&item.path)) {
            known_paths.insert(token);
        }
        items.push(item);
    }

    let cached_items = state
        .cached_library_items()
        .map_err(|err| err.to_string())?;

    for cached in cached_items {
        if known_ids.contains(&cached.id) {
            continue;
        }

        let token = canonical_token(Path::new(&cached.path));
        if token
            .as_ref()
            .map(|value| known_paths.contains(value))
            .unwrap_or(false)
        {
            continue;
        }

        let item = cache_record_to_library_item(cached);
        allow_library_item_assets(&app, &item);
        if let Some(token) = token {
            known_paths.insert(token);
        }
        items.push(item);
    }

    items.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(items)
}

async fn run_library_rescan(app: AppHandle, state: AppState) -> Result<Vec<LibraryItem>, String> {
    let folder_records = state.folders().map_err(|err| err.to_string())?;
    let playlist_records = state.playlists().map_err(|err| err.to_string())?;
    let mut folder_meta: Vec<FolderMeta> = Vec::new();
    let mut custom_targets: Vec<(PathBuf, &'static str)> = Vec::new();
    let mut playlist_assignments: HashMap<String, (String, String)> = HashMap::new();

    for playlist in playlist_records {
        for item_id in playlist.item_ids {
            playlist_assignments
                .entry(item_id)
                .or_insert((playlist.id.clone(), playlist.name.clone()));
        }
    }

    for record in folder_records {
        let raw_path = PathBuf::from(&record.path);
        let canonical = raw_path.canonicalize().unwrap_or(raw_path.clone());
        let normalized_kind = match record.kind.to_ascii_lowercase().as_str() {
            "audio" => "audio",
            "video" => "video",
            _ => "mixed",
        };

        let display_path = normalize_path(&canonical);

        folder_meta.push(FolderMeta {
            id: record.id,
            name: record.name,
            canonical_path: canonical.clone(),
            path_string: display_path,
            kind: normalized_kind.to_string(),
        });
        custom_targets.push((canonical, normalized_kind));
    }

    let queue_jobs = state.queue_snapshot();
    let conversion_jobs = state.conversions_snapshot();

    let mut pending_tokens: HashSet<String> = HashSet::new();

    for job in &queue_jobs {
        if !matches!(job.state, JobState::Done) {
            if let Some(path) = job.path.as_ref() {
                if let Some(token) = canonical_token(Path::new(path)) {
                    pending_tokens.insert(token);
                }
            }
        }
    }

    for job in &conversion_jobs {
        if !matches!(job.status, ConversionStatus::Done) {
            if let Some(output) = job.output_path.as_ref() {
                if let Some(token) = canonical_token(Path::new(output)) {
                    pending_tokens.insert(token);
                }
            }
            if let Some(token) = canonical_token(Path::new(&job.desired_path)) {
                pending_tokens.insert(token);
            }
        }
    }

    let cached_by_token = state
        .cached_library_items()
        .map_err(|err| err.to_string())?
        .into_iter()
        .filter_map(|record| canonical_token(Path::new(&record.path)).map(|token| (token, record)))
        .collect::<HashMap<_, _>>();

    let records = state.library_items().map_err(|err| err.to_string())?;

    let mut items = Vec::new();
    let mut known_paths = HashSet::new();
    let mut deferred_records = Vec::new();
    for record in records {
        let path = record
            .path
            .as_ref()
            .map(|path| normalize_path_str(path).into_owned());

        let Some(path) = path else {
            deferred_records.push(record);
            continue;
        };

        let path_ref = Path::new(&path);

        if !path_ref.is_file() {
            deferred_records.push(record);
            continue;
        }

        let token_candidate = canonical_token(path_ref);
        if token_candidate
            .as_ref()
            .map(|token| pending_tokens.contains(token))
            .unwrap_or(false)
        {
            deferred_records.push(record);
            continue;
        }

        let _ = app.fs_scope().allow_file(path_ref);

        let fallback_title = path_ref
            .file_stem()
            .and_then(|os| os.to_str())
            .unwrap_or("Sans titre")
            .to_string();

        let queue_job = queue_jobs.iter().find(|job| job.id == record.id);

        let meta = state
            .get_download_metadata(&record.id)
            .map_err(|err| err.to_string())?;

        let title = record
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| fallback_title.clone());

        let uploader = record
            .uploader
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| "Inconnu".to_string());

        let mut webpage_url = meta
            .as_ref()
            .and_then(|m| m.webpage_url.clone())
            .or_else(|| record.webpage_url.clone());
        if webpage_url.is_none() {
            if let Some(job) = queue_job {
                if let Some(ref job_url) = job.webpage_url {
                    webpage_url = Some(job_url.clone());
                } else if !job.url.trim().is_empty() {
                    webpage_url = Some(job.url.clone());
                }
            }
        }

        let mut source = meta
            .as_ref()
            .and_then(|m| {
                let trimmed = m.source.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            })
            .unwrap_or_else(|| record.source.as_str().to_string());

        if source == "unknown" {
            if let Some(job) = queue_job {
                let job_source = job.source.as_str();
                if job_source != "unknown" {
                    source = job_source.to_string();
                }
            }
        }

        if source == "unknown" {
            if let Some(ref url) = webpage_url {
                if let Some(detected) = infer_source_from_url(url) {
                    source = detected.to_string();
                }
            }
        }

        if source == "unknown" {
            if let Some(ref url) = record.webpage_url {
                if let Some(detected) = infer_source_from_url(url) {
                    source = detected.to_string();
                }
            } else if let Some(job) = queue_job {
                if let Some(detected) = infer_source_from_url(&job.url) {
                    source = detected.to_string();
                }
            }
        }

        let artwork_path = record
            .thumb_url
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.thumb_url.clone()))
            .or_else(|| queue_job.and_then(|job| job.thumb_url.clone()));

        let license_label = record
            .license_label
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.license_label.clone()))
            .or_else(|| queue_job.and_then(|job| job.license_label.clone()));

        let duration_sec = record
            .duration_sec
            .or_else(|| meta.as_ref().and_then(|m| m.duration_sec))
            .or_else(|| queue_job.and_then(|job| job.duration_sec));

        let size_bytes = record
            .size_bytes
            .or_else(|| meta.as_ref().and_then(|m| m.size_bytes))
            .or_else(|| queue_job.and_then(|job| job.size_bytes));

        let video_id = record
            .video_id
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.video_id.clone()))
            .or_else(|| queue_job.and_then(|job| job.video_id.clone()));

        if meta.is_none() {
            let now = utc_now_string();
            let created_at = if record.created_at.trim().is_empty() {
                now.clone()
            } else {
                record.created_at.clone()
            };
            let meta_record = DownloadMetaRecord {
                id: record.id.clone(),
                video_id: video_id.clone(),
                source: source.clone(),
                webpage_url: webpage_url.clone(),
                thumb_url: artwork_path.clone(),
                license_label: license_label.clone(),
                title: if title.trim().is_empty() {
                    None
                } else {
                    Some(title.clone())
                },
                uploader: if uploader == "Inconnu" {
                    None
                } else {
                    Some(uploader.clone())
                },
                duration_sec,
                size_bytes,
                created_at,
                updated_at: now,
            };
            if let Err(error) = state.upsert_download_metadata(meta_record) {
                warn!(
                    target = "kava",
                    item_id = %record.id,
                    %error,
                    "library_get_items: failed to create metadata snapshot"
                );
            }
        }

        let source_label = source_display_label(&source)
            .map(|label| label.to_string())
            .or_else(|| {
                webpage_url
                    .as_ref()
                    .and_then(|url| infer_source_from_url(url))
                    .and_then(source_display_label)
                    .map(|label| label.to_string())
            });

        items.push(LibraryItem {
            id: record.id.clone(),
            video_id,
            source,
            source_label,
            kind: record.target.as_str().to_string(),
            title,
            uploader,
            license_label,
            path: path.clone(),
            artwork_path,
            webpage_url,
            duration_sec,
            size_bytes,
            created_at: record.created_at.clone(),
            playlist_id: record.playlist_id.clone(),
            playlist_name: record.playlist_name.clone(),
            folder_id: record.folder_id.clone(),
            folder_name: record.folder_name.clone(),
            folder_path: record.folder_path.clone(),
            folder_kind: record.folder_kind.clone(),
        });
        if let Some(token) = token_candidate {
            known_paths.insert(token);
        }
    }

    let scan_targets = directories_to_scan(&state, &custom_targets);
    for (dir, _) in &scan_targets {
        let _ = app.fs_scope().allow_directory(dir, true);
    }

    let filesystem_items = discover_files(
        &app,
        &mut known_paths,
        &pending_tokens,
        &scan_targets,
        &folder_meta,
        &playlist_assignments,
        &cached_by_token,
    )
    .await;

    let mut claimed_scan_indexes = HashSet::new();

    for record in deferred_records {
        let queue_job = queue_jobs.iter().find(|job| job.id == record.id);
        let meta = state
            .get_download_metadata(&record.id)
            .map_err(|err| err.to_string())?;

        let fallback_title = record
            .path
            .as_ref()
            .and_then(|raw_path| Path::new(raw_path).file_stem())
            .and_then(|os| os.to_str())
            .unwrap_or("Sans titre")
            .to_string();

        let title = record
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or(fallback_title);

        let uploader = record
            .uploader
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| "Inconnu".to_string());

        let webpage_url = meta
            .as_ref()
            .and_then(|m| m.webpage_url.clone())
            .or_else(|| record.webpage_url.clone())
            .or_else(|| queue_job.and_then(|job| job.webpage_url.clone()))
            .or_else(|| {
                queue_job.and_then(|job| {
                    if job.url.trim().is_empty() {
                        None
                    } else {
                        Some(job.url.clone())
                    }
                })
            });

        let mut best_match: Option<(usize, u8)> = None;
        for (index, scanned) in filesystem_items.iter().enumerate() {
            if claimed_scan_indexes.contains(&index) {
                continue;
            }
            let Some(score) = score_scanned_match(
                record.target.as_str(),
                &title,
                Some(&uploader),
                webpage_url.as_deref(),
                record.folder_id.as_deref(),
                &scanned.item,
            ) else {
                continue;
            };

            match best_match {
                Some((_, current_score)) if current_score >= score => {}
                _ => best_match = Some((index, score)),
            }
        }

        let Some((match_index, _)) = best_match else {
            continue;
        };

        let scanned = &filesystem_items[match_index].item;
        claimed_scan_indexes.insert(match_index);

        let mut source = meta
            .as_ref()
            .and_then(|m| {
                let trimmed = m.source.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            })
            .unwrap_or_else(|| record.source.as_str().to_string());

        if source == "unknown" {
            if let Some(job) = queue_job {
                let job_source = job.source.as_str();
                if job_source != "unknown" {
                    source = job_source.to_string();
                }
            }
        }

        if source == "unknown" {
            if let Some(ref url) = webpage_url {
                if let Some(detected) = infer_source_from_url(url) {
                    source = detected.to_string();
                }
            }
        }

        let source_label = source_display_label(&source)
            .map(|label| label.to_string())
            .or_else(|| {
                webpage_url
                    .as_ref()
                    .and_then(|url| infer_source_from_url(url))
                    .and_then(source_display_label)
                    .map(|label| label.to_string())
            })
            .or_else(|| scanned.source_label.clone());

        let video_id = record
            .video_id
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.video_id.clone()))
            .or_else(|| queue_job.and_then(|job| job.video_id.clone()));

        let repaired_item = LibraryItem {
            id: record.id.clone(),
            video_id,
            source,
            source_label,
            kind: record.target.as_str().to_string(),
            title,
            uploader,
            license_label: record
                .license_label
                .clone()
                .or_else(|| meta.as_ref().and_then(|m| m.license_label.clone()))
                .or_else(|| queue_job.and_then(|job| job.license_label.clone())),
            path: scanned.path.clone(),
            artwork_path: record
                .thumb_url
                .clone()
                .or_else(|| meta.as_ref().and_then(|m| m.thumb_url.clone()))
                .or_else(|| queue_job.and_then(|job| job.thumb_url.clone()))
                .or_else(|| scanned.artwork_path.clone()),
            webpage_url: webpage_url.or_else(|| scanned.webpage_url.clone()),
            duration_sec: record
                .duration_sec
                .or_else(|| meta.as_ref().and_then(|m| m.duration_sec))
                .or_else(|| queue_job.and_then(|job| job.duration_sec))
                .or(scanned.duration_sec),
            size_bytes: record
                .size_bytes
                .or_else(|| meta.as_ref().and_then(|m| m.size_bytes))
                .or_else(|| queue_job.and_then(|job| job.size_bytes))
                .or(scanned.size_bytes),
            created_at: record.created_at.clone(),
            playlist_id: record.playlist_id.clone(),
            playlist_name: record.playlist_name.clone(),
            folder_id: record
                .folder_id
                .clone()
                .or_else(|| scanned.folder_id.clone()),
            folder_name: record
                .folder_name
                .clone()
                .or_else(|| scanned.folder_name.clone()),
            folder_path: record
                .folder_path
                .clone()
                .or_else(|| scanned.folder_path.clone()),
            folder_kind: record
                .folder_kind
                .clone()
                .or_else(|| scanned.folder_kind.clone()),
        };

        if record.path.as_deref() != Some(repaired_item.path.as_str()) {
            if let Err(error) = state.update_download_path(&record.id, Some(&repaired_item.path)) {
                warn!(
                    target = "kava",
                    item_id = %record.id,
                    path = %repaired_item.path,
                    %error,
                    "library_get_items: failed to repair missing download path"
                );
            }
        }

        items.push(repaired_item);
    }

    for (index, scanned) in filesystem_items.into_iter().enumerate() {
        if claimed_scan_indexes.contains(&index) {
            continue;
        }
        items.push(scanned.item);
    }

    items.sort_by(|left, right| right.created_at.cmp(&left.created_at));

    let cache_records = items
        .iter()
        .filter(|item| item.id.starts_with("fs-"))
        .map(library_item_to_cache_record)
        .collect::<Vec<_>>();

    state
        .replace_library_cache(&cache_records)
        .map_err(|err| err.to_string())?;

    Ok(items)
}

#[tauri::command]
pub async fn library_rescan_items(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LibraryItem>, String> {
    run_library_rescan(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn library_request_rescan(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CommandStatus, String> {
    if LIBRARY_RESCAN_RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(CommandStatus { ok: true });
    }

    let app_handle = app.clone();
    let state_handle = state.inner().clone();
    emit_library_rescan_event(
        &app,
        LibraryRescanEventPayload {
            status: "started".into(),
            items: None,
            error: None,
        },
    );

    tauri::async_runtime::spawn(async move {
        let outcome = run_library_rescan(app_handle.clone(), state_handle).await;
        match outcome {
            Ok(items) => emit_library_rescan_event(
                &app_handle,
                LibraryRescanEventPayload {
                    status: "completed".into(),
                    items: Some(items),
                    error: None,
                },
            ),
            Err(error_message) => emit_library_rescan_event(
                &app_handle,
                LibraryRescanEventPayload {
                    status: "error".into(),
                    items: None,
                    error: Some(error_message),
                },
            ),
        }
        LIBRARY_RESCAN_RUNNING.store(false, Ordering::SeqCst);
    });

    Ok(CommandStatus { ok: true })
}

#[cfg(test)]
mod tests {
    use super::{parse_formats, score_scanned_match, LibraryItem, MediaFormatKind};
    use serde_json::json;

    fn sample_item(
        title: &str,
        uploader: &str,
        kind: &str,
        webpage_url: Option<&str>,
    ) -> LibraryItem {
        LibraryItem {
            id: "fs-test".into(),
            video_id: None,
            source: "unknown".into(),
            source_label: None,
            kind: kind.into(),
            title: title.into(),
            uploader: uploader.into(),
            license_label: None,
            path: "C:/tmp/file.mp3".into(),
            artwork_path: None,
            webpage_url: webpage_url.map(str::to_string),
            duration_sec: None,
            size_bytes: None,
            created_at: "2026-04-06T00:00:00Z".into(),
            playlist_id: None,
            playlist_name: None,
            folder_id: None,
            folder_name: None,
            folder_path: None,
            folder_kind: None,
        }
    }

    #[test]
    fn scanned_match_prefers_exact_webpage_url() {
        let item = sample_item(
            "IIIXL",
            "Moments",
            "audio",
            Some("https://soundcloud.com/playlist/sets/iiixl"),
        );
        let score = score_scanned_match(
            "audio",
            "IIIXL",
            Some("Moments"),
            Some("https://soundcloud.com/playlist/sets/iiixl"),
            None,
            &item,
        );
        assert_eq!(score, Some(100));
    }

    #[test]
    fn scanned_match_accepts_title_and_uploader_without_url() {
        let item = sample_item("IIIXL", "Moments", "audio", None);
        let score = score_scanned_match("audio", "IIIXL", Some("Moments"), None, None, &item);
        assert_eq!(score, Some(80));
    }

    #[test]
    fn parse_formats_recognizes_twitter_unknown_codec_formats() {
        let value = json!({
            "formats": [
                {
                    "format_id": "hls-audio-128000-Audio",
                    "ext": "mp4",
                    "vcodec": "none",
                    "acodec": null,
                    "tbr": 128,
                    "abr": 128,
                    "format_note": "Audio, high",
                    "protocol": "m3u8_native"
                },
                {
                    "format_id": "http-256",
                    "ext": "mp4",
                    "vcodec": null,
                    "acodec": null,
                    "width": 480,
                    "height": 270,
                    "tbr": 256,
                    "protocol": "https"
                },
                {
                    "format_id": "hls-2080",
                    "ext": "mp4",
                    "vcodec": "avc1.640032",
                    "acodec": "none",
                    "width": 1920,
                    "height": 1080,
                    "tbr": 2080.416,
                    "protocol": "m3u8_native"
                }
            ]
        });

        let formats = parse_formats(&value);

        assert_eq!(
            formats
                .iter()
                .find(|format| format.format_id == "hls-audio-128000-Audio")
                .map(|format| format.kind),
            Some(MediaFormatKind::Audio)
        );
        assert_eq!(
            formats
                .iter()
                .find(|format| format.format_id == "http-256")
                .map(|format| format.kind),
            Some(MediaFormatKind::Progressive)
        );
        assert_eq!(
            formats
                .iter()
                .find(|format| format.format_id == "hls-2080")
                .map(|format| format.kind),
            Some(MediaFormatKind::Video)
        );
    }

    #[test]
    fn parse_formats_treats_ambiguous_muxed_variants_as_progressive_without_audio_only_group() {
        let value = json!({
            "formats": [
                {
                    "format_id": "mp4-high",
                    "ext": "mp4",
                    "vcodec": null,
                    "acodec": null,
                    "protocol": "https"
                },
                {
                    "format_id": "hls-720p",
                    "ext": "mp4",
                    "vcodec": null,
                    "acodec": null,
                    "width": 1280,
                    "height": 720,
                    "tbr": 1634.304,
                    "protocol": "m3u8_native"
                }
            ]
        });

        let formats = parse_formats(&value);

        assert_eq!(
            formats
                .iter()
                .find(|format| format.format_id == "mp4-high")
                .map(|format| format.kind),
            Some(MediaFormatKind::Progressive)
        );
        assert_eq!(
            formats
                .iter()
                .find(|format| format.format_id == "hls-720p")
                .map(|format| format.kind),
            Some(MediaFormatKind::Progressive)
        );
    }
}

#[tauri::command]
pub async fn library_get_playlists(
    state: State<'_, AppState>,
) -> Result<Vec<LibraryPlaylist>, String> {
    let records = state.playlists().map_err(|err| err.to_string())?;
    let playlists = records
        .into_iter()
        .map(|record| LibraryPlaylist {
            id: record.id,
            name: record.name,
            item_ids: record.item_ids,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
        .collect();
    Ok(playlists)
}

#[tauri::command]
pub async fn library_get_folders(state: State<'_, AppState>) -> Result<Vec<LibraryFolder>, String> {
    let records = state.folders().map_err(|err| err.to_string())?;
    let folders = records
        .into_iter()
        .map(|record| LibraryFolder {
            id: record.id,
            name: record.name,
            kind: record.kind,
            path: record.path,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
        .collect();
    Ok(folders)
}

#[derive(Debug, Serialize)]
pub struct DefaultDownloadPaths {
    pub audio: String,
    pub video: String,
}

#[tauri::command]
pub async fn library_get_default_paths() -> DefaultDownloadPaths {
    let audio = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();
    DefaultDownloadPaths { audio, video }
}

#[derive(Debug, Serialize)]
pub struct PreferencesInfo {
    #[serde(rename = "audioDir")]
    pub audio_dir: String,
    #[serde(rename = "audioDirCustom")]
    pub audio_dir_custom: bool,
    #[serde(rename = "videoDir")]
    pub video_dir: String,
    #[serde(rename = "videoDirCustom")]
    pub video_dir_custom: bool,
    #[serde(rename = "audioDefault")]
    pub audio_default: Option<String>,
    #[serde(rename = "videoDefault")]
    pub video_default: Option<String>,
    #[serde(rename = "downloadQuality")]
    pub download_quality: String,
    pub theme: Option<String>,
    #[serde(rename = "language")]
    pub language: String,
    #[serde(rename = "languageAuto")]
    pub language_auto: bool,
    #[serde(rename = "updatesAuto")]
    pub updates_auto: bool,
    #[serde(rename = "filenameTemplate")]
    pub filename_template: Option<String>,
    #[serde(rename = "normLoudness")]
    pub norm_loudness: Option<i64>,
    pub telemetry: Option<i64>,
    #[serde(rename = "savedAt")]
    pub saved_at: Option<String>,
    #[serde(rename = "systemLanguage")]
    pub system_language: String,
}

#[derive(Debug, Deserialize)]
pub struct PreferencesUpdatePayload {
    #[serde(rename = "audioDir")]
    pub audio_dir: Option<String>,
    #[serde(rename = "videoDir")]
    pub video_dir: Option<String>,
    #[serde(rename = "audioDefault")]
    pub audio_default: Option<String>,
    #[serde(rename = "videoDefault")]
    pub video_default: Option<String>,
    #[serde(rename = "downloadQuality")]
    pub download_quality: Option<String>,
    pub theme: Option<String>,
    pub lang: Option<String>,
    #[serde(rename = "langAuto")]
    pub lang_auto: Option<bool>,
    #[serde(rename = "updatesAuto")]
    pub updates_auto: Option<bool>,
    #[serde(rename = "filenameTemplate")]
    pub filename_tpl: Option<String>,
    #[serde(rename = "normLoudness")]
    pub norm_loudness: Option<i64>,
    pub telemetry: Option<i64>,
}

#[tauri::command]
pub async fn prefs_get(state: State<'_, AppState>) -> Result<PreferencesInfo, String> {
    let record = state.preferences().map_err(|err| err.to_string())?;
    let system_language = os::locale();
    Ok(map_preferences(record, system_language.as_deref()))
}

#[tauri::command]
pub async fn prefs_set(
    state: State<'_, AppState>,
    payload: PreferencesUpdatePayload,
) -> Result<PreferencesInfo, String> {
    let system_language = os::locale();
    let mut record = state
        .preferences()
        .map_err(|err| err.to_string())?
        .unwrap_or_default();

    let PreferencesUpdatePayload {
        audio_dir,
        video_dir,
        audio_default,
        video_default,
        download_quality,
        theme,
        lang,
        lang_auto,
        updates_auto,
        filename_tpl,
        norm_loudness,
        telemetry,
    } = payload;

    if let Some(dir) = audio_dir {
        let trimmed = dir.trim();
        record.audio_dir = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_path_str(trimmed).into_owned())
        };
    }

    if let Some(dir) = video_dir {
        let trimmed = dir.trim();
        record.video_dir = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_path_str(trimmed).into_owned())
        };
    }

    if let Some(value) = audio_default {
        let trimmed = value.trim();
        record.audio_default = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = video_default {
        let trimmed = value.trim();
        record.video_default = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = download_quality {
        let normalized = normalize_quality(Some(value.as_str()));
        record.download_quality = Some(normalized);
    }

    if let Some(value) = theme {
        let trimmed = value.trim();
        record.theme = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = lang {
        let trimmed = value.trim();
        record.lang = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_language_code(Some(trimmed)))
        };
    }

    if let Some(flag) = lang_auto {
        record.lang_auto = flag;
    }

    if let Some(flag) = updates_auto {
        record.updates_auto = flag;
    }

    if let Some(value) = filename_tpl {
        let trimmed = value.trim();
        record.filename_tpl = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if norm_loudness.is_some() {
        record.norm_loudness = norm_loudness;
    }

    if telemetry.is_some() {
        record.telemetry = telemetry;
    }

    let saved_at = state
        .save_preferences(&record)
        .map_err(|err| err.to_string())?;
    record.saved_at = Some(saved_at);

    Ok(map_preferences(Some(record), system_language.as_deref()))
}

fn map_preferences(
    record_opt: Option<PreferencesRecord>,
    system_language: Option<&str>,
) -> PreferencesInfo {
    let record = record_opt.unwrap_or_default();
    let audio_fallback = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video_fallback = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();

    let (audio_dir, audio_dir_custom) = resolve_path_pref(&record.audio_dir, &audio_fallback);
    let (video_dir, video_dir_custom) = resolve_path_pref(&record.video_dir, &video_fallback);

    let quality = normalize_quality(record.download_quality.as_deref());

    let manual_language = record
        .lang
        .as_deref()
        .map(|value| normalize_language_code(Some(value)));
    let system_language_normalized =
        system_language.map(|value| normalize_language_code(Some(value)));

    let effective_language = if record.lang_auto {
        system_language_normalized
            .clone()
            .or(manual_language.clone())
            .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string())
    } else {
        manual_language
            .clone()
            .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string())
    };
    let system_language_display = system_language_normalized
        .clone()
        .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string());

    PreferencesInfo {
        audio_dir,
        audio_dir_custom,
        video_dir,
        video_dir_custom,
        audio_default: record.audio_default.clone(),
        video_default: record.video_default.clone(),
        download_quality: quality,
        theme: record.theme.clone(),
        language: effective_language,
        language_auto: record.lang_auto,
        updates_auto: record.updates_auto,
        filename_template: record.filename_tpl.clone(),
        norm_loudness: record.norm_loudness,
        telemetry: record.telemetry,
        saved_at: record.saved_at.clone(),
        system_language: system_language_display,
    }
}

fn resolve_path_pref(value: &Option<String>, fallback: &str) -> (String, bool) {
    if let Some(raw) = value {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return (normalize_path_str(trimmed).into_owned(), true);
        }
    }
    (normalize_path_str(fallback).into_owned(), false)
}

fn normalize_quality(value: Option<&str>) -> String {
    value
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|q| matches!(q.as_str(), "low" | "medium" | "high"))
        .unwrap_or_else(|| "high".to_string())
}

fn normalize_language_code(input: Option<&str>) -> String {
    if let Some(value) = input {
        let trimmed = value.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            return DEFAULT_LANGUAGE_CODE.to_string();
        }
        match trimmed.as_str() {
            "pt-br" | "pt_br" => "pt-BR".to_string(),
            "pt" => "pt-BR".to_string(),
            "zh-hans" | "zh_cn" | "zh-cn" | "zh_sg" | "zh-sg" | "zh" => "zh-Hans".to_string(),
            "fr" => "fr".to_string(),
            "en" => "en".to_string(),
            "es" => "es".to_string(),
            "de" => "de".to_string(),
            "it" => "it".to_string(),
            "id" => "id".to_string(),
            "ar" => "ar".to_string(),
            "tr" => "tr".to_string(),
            other => {
                let primary = other
                    .split(|c| c == '-' || c == '_' || c == '.')
                    .next()
                    .unwrap_or(other);
                match primary {
                    "fr" => "fr".to_string(),
                    "en" => "en".to_string(),
                    "es" => "es".to_string(),
                    "pt" => "pt-BR".to_string(),
                    "de" => "de".to_string(),
                    "it" => "it".to_string(),
                    "id" => "id".to_string(),
                    "zh" => "zh-Hans".to_string(),
                    "ar" => "ar".to_string(),
                    "tr" => "tr".to_string(),
                    _ => DEFAULT_LANGUAGE_CODE.to_string(),
                }
            }
        }
    } else {
        DEFAULT_LANGUAGE_CODE.to_string()
    }
}

#[tauri::command]
pub async fn system_check_update(app: AppHandle) -> Result<app_update::AppUpdateStatus, String> {
    Ok(app_update::collect_app_update_status(&app).await)
}

#[derive(Debug, Deserialize)]
pub struct RuntimeCheckPayload {
    #[serde(rename = "includeRemote")]
    pub include_remote: Option<bool>,
}

#[tauri::command]
pub async fn system_check_runtime(
    app: AppHandle,
    payload: Option<RuntimeCheckPayload>,
) -> Result<RuntimeHealthSnapshot, String> {
    let include_remote = payload
        .and_then(|value| value.include_remote)
        .unwrap_or(false);
    runtime::collect_runtime_health(&app, include_remote)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_update_app(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CommandStatus, String> {
    if state.has_active_runtime_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    let scheduled = app_update::schedule_app_update(&app)
        .await
        .map_err(|error| error.to_string())?;

    if scheduled {
        let app_for_exit = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(600));
            app_for_exit.exit(0);
        });
    }

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn system_update_runtime(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeHealthSnapshot, String> {
    if state.has_active_runtime_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    runtime::update_runtime(&app)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_update_ytdlp(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeHealthSnapshot, String> {
    if state.has_active_runtime_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    runtime::update_ytdlp(&app)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_update_ffmpeg(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeHealthSnapshot, String> {
    if state.has_active_runtime_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    runtime::update_ffmpeg(&app)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_update_mpv(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeHealthSnapshot, String> {
    if state.has_active_runtime_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    runtime::update_mpv(&app)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_open_logs(app: AppHandle) -> Result<CommandStatus, String> {
    let mut base_dir = if let Some(project_dirs) = ProjectDirs::from("com", "Kava", "Kava") {
        project_dirs.data_dir().to_path_buf()
    } else {
        env::current_dir()
            .map_err(|err| err.to_string())?
            .join(".kava")
    };
    base_dir.push("logs");

    std::fs::create_dir_all(&base_dir).map_err(|err| err.to_string())?;
    let _ = app.fs_scope().allow_directory(&base_dir, true);
    let target = base_dir.to_string_lossy().to_string();
    shell::open(&app.shell_scope(), &target, None).map_err(|err| err.to_string())?;

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub fn window_set_mini_player_chrome(window: Window, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        fn set_dwm_attribute<T>(hwnd: isize, attribute: u32, value: &T) -> Result<(), String> {
            let status = unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    attribute,
                    value as *const T as *const _,
                    std::mem::size_of::<T>() as u32,
                )
            };

            if status < 0 {
                return Err(format!(
                    "failed to set DWM window attribute {attribute} (HRESULT {status})"
                ));
            }

            Ok(())
        }

        fn apply_borderless_resize_frame(hwnd: isize, enabled: bool) -> Result<(), String> {
            let mut cache = WINDOW_STYLE_CACHE.lock();

            if enabled {
                let style = unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) };
                let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
                cache.entry(hwnd).or_insert((style, ex_style));

                let next_style = style & !(WS_CAPTION as isize);
                let next_ex_style = ex_style
                    & !(WS_EX_WINDOWEDGE as isize)
                    & !(WS_EX_DLGMODALFRAME as isize)
                    & !(WS_EX_CLIENTEDGE as isize)
                    & !(WS_EX_STATICEDGE as isize);

                unsafe {
                    SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex_style);
                }
            } else if let Some((style, ex_style)) = cache.remove(&hwnd) {
                unsafe {
                    SetWindowLongPtrW(hwnd, GWL_STYLE, style);
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);
                }
            }

            let updated = unsafe {
                SetWindowPos(
                    hwnd,
                    0,
                    0,
                    0,
                    0,
                    0,
                    SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
                )
            };

            if updated == 0 {
                return Err("failed to refresh mini player window frame".to_string());
            }

            Ok(())
        }

        let raw_hwnd = window.hwnd().map_err(|err| err.to_string())?.0 as isize;
        let border_color = if enabled {
            DWMWA_COLOR_NONE
        } else {
            DWMWA_COLOR_DEFAULT
        };
        let corner_preference = if enabled {
            DWMWCP_ROUND
        } else {
            DWMWCP_DEFAULT
        };

        set_dwm_attribute(raw_hwnd, DWMWA_BORDER_COLOR as u32, &border_color)?;
        set_dwm_attribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner_preference,
        )?;
        apply_borderless_resize_frame(raw_hwnd, enabled)?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, enabled);
    }

    Ok(())
}

#[tauri::command]
pub fn window_set_transitions_disabled(window: Window, disabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let raw_hwnd = window.hwnd().map_err(|err| err.to_string())?.0 as isize;
        let disabled_flag: i32 = if disabled { 1 } else { 0 };
        let status = unsafe {
            DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                &disabled_flag as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            )
        };

        if status < 0 {
            return Err(format!(
                "failed to set window transition policy (HRESULT {status})"
            ));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, disabled);
    }

    Ok(())
}

#[derive(Debug, Serialize)]
pub struct LicenseStatusResponse {
    pub status: String,
    pub plan: String,
    #[serde(rename = "tokenPresent")]
    pub token_present: bool,
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<String>,
    #[serde(rename = "lastCheckedAt")]
    pub last_checked_at: Option<String>,
    #[serde(rename = "deviceCount")]
    pub device_count: Option<u32>,
    #[serde(rename = "deviceLimit")]
    pub device_limit: Option<u32>,
    pub email: Option<String>,
    #[serde(rename = "quotaRemaining")]
    pub quota_remaining: Option<u32>,
    #[serde(rename = "quotaLimit")]
    pub quota_limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseActivatePayload {
    pub key: String,
    pub email: Option<String>,
}

#[tauri::command]
pub async fn license_status(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    let record = state.license().map_err(|err| err.to_string())?;
    license_status_internal(&state, record)
}

#[tauri::command]
pub async fn license_activate(
    state: State<'_, AppState>,
    payload: LicenseActivatePayload,
) -> Result<LicenseStatusResponse, String> {
    let key = payload.key.trim();
    if key.is_empty() {
        return Err("LICENSE_INVALID".into());
    }

    let normalized = key.to_ascii_uppercase();
    let (plan, status, expires_at, device_limit) = if normalized.starts_with("LIFE-") {
        ("lifetime".to_string(), "active".to_string(), None, Some(5))
    } else if normalized.starts_with("MONTH-") {
        let expiry = (Utc::now() + Duration::days(MONTHLY_PLAN_DAYS)).to_rfc3339();
        (
            "monthly".to_string(),
            "active".to_string(),
            Some(expiry),
            Some(3),
        )
    } else if normalized.starts_with("FREE-") {
        ("free".to_string(), "free".to_string(), None, Some(1))
    } else {
        return Err("LICENSE_INVALID".into());
    };

    let email = payload
        .email
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let record = LicenseRecord {
        token: Some(key.to_string()),
        plan: Some(plan.clone()),
        status: Some(status.clone()),
        expires_at,
        last_checked_at: Some(utc_now_string()),
        device_count: Some(1),
        device_limit: device_limit.map(|value| value as i64),
        email,
    };

    state.save_license(&record).map_err(|err| err.to_string())?;

    license_status_internal(&state, state.license().map_err(|err| err.to_string())?)
}

#[tauri::command]
pub async fn license_verify(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    let mut record = state
        .license()
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "LICENSE_MISSING".to_string())?;

    let now = Utc::now();
    if let Some(ref expires_at) = record.expires_at {
        if let Ok(expiry) = DateTime::parse_from_rfc3339(expires_at) {
            let expiry_utc = expiry.with_timezone(&Utc);
            if expiry_utc < now {
                record.status = Some("expired".to_string());
            } else if record
                .plan
                .as_deref()
                .map(|value| !value.eq_ignore_ascii_case("free"))
                .unwrap_or(false)
            {
                record.status = Some("active".to_string());
            }
        }
    }

    record.last_checked_at = Some(utc_now_string());

    state.save_license(&record).map_err(|err| err.to_string())?;

    license_status_internal(&state, Some(record))
}

#[tauri::command]
pub async fn license_remove(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    state.clear_license().map_err(|err| err.to_string())?;
    license_status_internal(&state, None)
}

fn license_status_internal(
    state: &AppState,
    record: Option<LicenseRecord>,
) -> Result<LicenseStatusResponse, String> {
    let completed = state
        .completed_download_count()
        .map_err(|err| err.to_string())? as u32;

    let mut plan = "free".to_string();
    let mut status = "free".to_string();
    let mut token_present = false;
    let mut expires_at = None;
    let mut last_checked_at = None;
    let mut device_count = None;
    let mut device_limit = None;
    let mut email = None;

    if let Some(record) = record {
        if let Some(plan_value) = record.plan {
            plan = plan_value;
        }
        if let Some(status_value) = record.status {
            status = status_value;
        } else if !plan.eq_ignore_ascii_case("free") {
            status = "active".to_string();
        }
        token_present = record.token.is_some();
        expires_at = record.expires_at;
        last_checked_at = record.last_checked_at;
        device_count = record.device_count.map(|value| value.max(0) as u32);
        device_limit = record.device_limit.map(|value| value.max(0) as u32);
        email = record.email;
    }

    let is_free_plan = plan.eq_ignore_ascii_case("free") || status.eq_ignore_ascii_case("free");
    let quota_limit = if is_free_plan {
        Some(FREE_PLAN_QUOTA)
    } else {
        None
    };

    let quota_remaining = quota_limit.map(|limit| {
        let consumed = completed.min(limit);
        limit.saturating_sub(consumed)
    });

    Ok(LicenseStatusResponse {
        status,
        plan,
        token_present,
        expires_at,
        last_checked_at,
        device_count,
        device_limit,
        email,
        quota_remaining,
        quota_limit,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryCreateFolderPayload {
    pub name: String,
    pub kind: String,
    pub path: String,
}

#[tauri::command]
pub async fn library_create_folder(
    state: State<'_, AppState>,
    payload: LibraryCreateFolderPayload,
) -> Result<LibraryFolder, String> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Nom du dossier requis".into());
    }

    let kind = match payload.kind.to_ascii_lowercase().as_str() {
        "audio" => "audio",
        "video" => "video",
        "mixed" => "mixed",
        _ => return Err("Type de dossier invalide".into()),
    };

    let raw_path = payload.path.trim();
    if raw_path.is_empty() {
        return Err("Chemin de dossier requis".into());
    }

    let path_buf = PathBuf::from(raw_path);
    if path_buf.as_os_str().is_empty() {
        return Err("Chemin de dossier invalide".into());
    }

    if let Err(error) = fs::create_dir_all(&path_buf) {
        return Err(format!("CREATE_FOLDER_FAILED: {}", error));
    }

    let canonical = path_buf.canonicalize().unwrap_or_else(|_| path_buf.clone());
    let canonical_str = canonical.to_string_lossy().to_string();

    let existing = state
        .find_folder_by_path(&canonical_str)
        .map_err(|err| err.to_string())?;

    if let Some(mut record) = existing {
        let mut updated = false;
        if record.name != name {
            record.name = name.to_string();
            updated = true;
        }
        if record.kind != kind {
            record.kind = kind.to_string();
            updated = true;
        }
        if updated {
            record.updated_at = utc_now_string();
            state
                .upsert_folder(&record)
                .map_err(|err| err.to_string())?;
        }
        return Ok(LibraryFolder {
            id: record.id,
            name: record.name,
            kind: record.kind,
            path: record.path,
            created_at: record.created_at,
            updated_at: record.updated_at,
        });
    }

    let now = utc_now_string();
    let record = FolderRecord {
        id: Uuid::new_v4().to_string(),
        name: name.to_string(),
        kind: kind.to_string(),
        path: canonical_str,
        created_at: now.clone(),
        updated_at: now,
    };

    state
        .upsert_folder(&record)
        .map_err(|err| err.to_string())?;

    Ok(LibraryFolder {
        id: record.id,
        name: record.name,
        kind: record.kind,
        path: record.path,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryUpdateFolderPayload {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
}

#[tauri::command]
pub async fn library_update_folder(
    state: State<'_, AppState>,
    payload: LibraryUpdateFolderPayload,
) -> Result<LibraryFolder, String> {
    let mut record = state
        .get_folder(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "Dossier introuvable".to_string())?;

    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Nom du dossier requis".into());
    }

    let kind = match payload.kind.to_ascii_lowercase().as_str() {
        "audio" => "audio",
        "video" => "video",
        "mixed" => "mixed",
        _ => return Err("Type de dossier invalide".into()),
    };

    let candidate_path = payload.path.trim();
    if candidate_path.is_empty() {
        return Err("Chemin de dossier requis".into());
    }

    let path_buf = PathBuf::from(candidate_path);
    if path_buf.as_os_str().is_empty() {
        return Err("Chemin de dossier invalide".into());
    }

    if let Err(error) = fs::create_dir_all(&path_buf) {
        return Err(format!("CREATE_FOLDER_FAILED: {}", error));
    }

    let canonical = path_buf.canonicalize().unwrap_or_else(|_| path_buf.clone());
    let canonical_str = canonical.to_string_lossy().to_string();

    if let Some(existing) = state
        .find_folder_by_path(&canonical_str)
        .map_err(|err| err.to_string())?
    {
        if existing.id != record.id {
            return Err("Un autre dossier utilise déjà ce chemin.".into());
        }
    }

    record.name = name.to_string();
    record.kind = kind.to_string();
    record.path = canonical_str;
    record.updated_at = utc_now_string();

    state
        .upsert_folder(&record)
        .map_err(|err| err.to_string())?;

    Ok(LibraryFolder {
        id: record.id,
        name: record.name,
        kind: record.kind,
        path: record.path,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryDeleteFolderPayload {
    pub id: String,
}

#[tauri::command]
pub async fn library_delete_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: LibraryDeleteFolderPayload,
) -> Result<CommandStatus, String> {
    let folder = state
        .get_folder(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "Dossier introuvable".to_string())?;

    let path_buf = PathBuf::from(&folder.path);
    let mut removed_path = false;
    if path_buf.is_dir() {
        if let Err(err) = fs::remove_dir_all(&path_buf) {
            return Err(format!("DELETE_FOLDER_FS_FAILED: {}", err));
        }
        removed_path = true;
    }

    let updated_jobs = match state.delete_folder(&payload.id) {
        Ok(jobs) => jobs,
        Err(err) => {
            if removed_path {
                let _ = fs::create_dir_all(&path_buf);
            }
            return Err(err.to_string());
        }
    };

    for job in updated_jobs {
        emit_job_event(&app, &job);
    }

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct DownloadSetPlaylistPayload {
    pub id: String,
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PlaylistAssociationResponse {
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
    #[serde(rename = "playlistName")]
    pub playlist_name: Option<String>,
}

#[tauri::command]
pub async fn downloads_set_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: DownloadSetPlaylistPayload,
) -> Result<PlaylistAssociationResponse, String> {
    let job_id = payload.id.clone();
    let queue_job_exists = state.get_job(&job_id).is_some();

    let mut playlists = state.playlists().map_err(|err| err.to_string())?;
    let mut playlists_changed = false;

    for playlist in playlists.iter_mut() {
        if playlist.item_ids.iter().any(|value| value == &job_id)
            && payload
                .playlist_id
                .as_ref()
                .map(|target| target != &playlist.id)
                .unwrap_or(true)
        {
            let before = playlist.item_ids.len();
            playlist.item_ids.retain(|value| value != &job_id);
            if playlist.item_ids.len() != before {
                playlist.updated_at = utc_now_string();
                playlists_changed = true;
            }
        }
    }

    let mut playlist_name: Option<String> = None;
    let target_playlist_id = payload.playlist_id.clone();
    if let Some(ref playlist_id) = target_playlist_id {
        let target = playlists
            .iter_mut()
            .find(|entry| entry.id == *playlist_id)
            .ok_or_else(|| "Playlist introuvable".to_string())?;
        playlist_name = Some(target.name.clone());
        if !target.item_ids.iter().any(|value| value == &job_id) {
            target.item_ids.push(job_id.clone());
            target.updated_at = utc_now_string();
            playlists_changed = true;
        }
    }

    if playlists_changed {
        state
            .save_playlists(&playlists)
            .map_err(|err| err.to_string())?;
    }

    if queue_job_exists {
        let assignment_name = playlist_name.clone();
        let new_playlist_id = target_playlist_id.clone();
        let job_result = state
            .modify_job(&job_id, move |job| {
                job.playlist_id = new_playlist_id.clone();
                job.playlist_name = assignment_name.clone();
            })
            .map_err(|err| err.to_string())?;

        if let Some(job) = job_result {
            emit_job_event(&app, &job);
        } else {
            return Err("job not found".into());
        }
    } else {
        let updated = state
            .update_download_playlist_fields(
                &job_id,
                target_playlist_id.as_deref(),
                playlist_name.as_deref(),
            )
            .map_err(|err| err.to_string())?;
        if !updated && !job_id.starts_with("fs-") {
            return Err("job not found".into());
        }
    }

    Ok(PlaylistAssociationResponse {
        playlist_id: target_playlist_id,
        playlist_name,
    })
}

#[derive(Debug, Deserialize)]
pub struct DownloadSetFolderPayload {
    pub id: String,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    pub path: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FolderAssociationResponse {
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    #[serde(rename = "folderName")]
    pub folder_name: Option<String>,
    #[serde(rename = "folderPath")]
    pub folder_path: Option<String>,
    #[serde(rename = "folderKind")]
    pub folder_kind: Option<String>,
    #[serde(rename = "folderCreatedAt")]
    pub folder_created_at: Option<String>,
    #[serde(rename = "folderUpdatedAt")]
    pub folder_updated_at: Option<String>,
    #[serde(rename = "resolvedPath")]
    pub resolved_path: Option<String>,
}

#[tauri::command]
pub async fn downloads_set_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: DownloadSetFolderPayload,
) -> Result<FolderAssociationResponse, String> {
    let job_id = payload.id.clone();
    let provided_path = payload.path.as_ref().and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });
    let provided_kind =
        payload
            .kind
            .as_ref()
            .and_then(|value| match value.trim().to_ascii_lowercase().as_str() {
                "audio" => Some(TargetKind::Audio),
                "video" => Some(TargetKind::Video),
                _ => None,
            });
    let current_job = state.get_job(&job_id);
    let queue_job_exists = current_job.is_some();

    let db_info = if queue_job_exists {
        None
    } else {
        state
            .download_path_and_kind(&job_id)
            .map_err(|err| err.to_string())?
    };

    let mut effective_target = current_job.as_ref().map(|job| job.target.clone());
    if effective_target.is_none() {
        if let Some((_path, kind)) = db_info.as_ref() {
            effective_target = Some(kind.clone());
        }
    }

    if effective_target.is_none() {
        if let Some(kind) = provided_kind.clone() {
            effective_target = Some(kind);
        }
    }

    let mut existing_path = current_job
        .as_ref()
        .and_then(|job| job.path.clone())
        .or_else(|| db_info.as_ref().and_then(|(path, _)| path.clone()));
    if existing_path.is_none() {
        existing_path = provided_path.clone();
    }
    if effective_target.is_none() {
        if let Some(ref path_str) = existing_path {
            let candidate_path = PathBuf::from(path_str);
            if let Some(kind) = infer_kind_from_path(&candidate_path) {
                effective_target = Some(kind);
            }
        }
    }

    let folder_record = if let Some(ref folder_id) = payload.folder_id {
        Some(
            state
                .get_folder(folder_id)
                .map_err(|err| err.to_string())?
                .ok_or_else(|| "Dossier introuvable".to_string())?,
        )
    } else {
        None
    };

    if queue_job_exists {
        let folder_snapshot = folder_record.clone();
        let job_result = state
            .modify_job(&job_id, move |job| {
                if let Some(folder) = folder_snapshot.as_ref() {
                    job.folder_id = Some(folder.id.clone());
                    job.folder_name = Some(folder.name.clone());
                    job.folder_path = Some(folder.path.clone());
                    job.folder_kind = Some(folder.kind.clone());
                } else {
                    job.folder_id = None;
                    job.folder_name = None;
                    job.folder_path = None;
                    job.folder_kind = None;
                }
            })
            .map_err(|err| err.to_string())?;

        if let Some(job) = job_result {
            emit_job_event(&app, &job);
        } else {
            return Err("job not found".into());
        }
    } else {
        let updated = state
            .update_download_folder_fields(&job_id, folder_record.as_ref())
            .map_err(|err| err.to_string())?;
        if !updated && db_info.is_none() && provided_path.is_none() {
            return Err("job not found".into());
        }
    }

    let mut resolved_path = existing_path.clone();
    let update_path = |new_path: &str| -> Result<(), String> {
        if queue_job_exists {
            let new_path_string = new_path.to_string();
            let job_result = state
                .modify_job(&job_id, move |job| {
                    job.path = Some(new_path_string.clone());
                })
                .map_err(|err| err.to_string())?;
            if let Some(job) = job_result {
                emit_job_event(&app, &job);
            } else {
                return Err("job not found".into());
            }
        } else {
            state
                .update_download_path(&job_id, Some(new_path))
                .map_err(|err| err.to_string())?;
        }
        Ok(())
    };

    if let Some(folder) = folder_record.as_ref() {
        if let Some(ref current_path) = existing_path {
            let source_path = PathBuf::from(current_path);
            if source_path.exists() {
                let destination_dir = PathBuf::from(&folder.path);
                let _ = app.fs_scope().allow_directory(&destination_dir, true);
                let destination_path = relocate_media_file(&source_path, &destination_dir)?;
                let destination_string = destination_path.display().to_string();
                let _ = app.fs_scope().allow_file(&destination_path);
                update_path(&destination_string)?;
                resolved_path = Some(destination_string);
            }
        }
    } else if let (Some(ref current_path), Some(ref target_kind)) =
        (&existing_path, &effective_target)
    {
        let source_path = PathBuf::from(current_path);
        if source_path.exists() {
            let destination_dir = crate::media::default_output_dir(target_kind.as_str());
            let _ = app.fs_scope().allow_directory(&destination_dir, true);
            let destination_path = relocate_media_file(&source_path, &destination_dir)?;
            let destination_string = destination_path.display().to_string();
            let _ = app.fs_scope().allow_file(&destination_path);
            update_path(&destination_string)?;
            resolved_path = Some(destination_string);
        }
    }

    Ok(FolderAssociationResponse {
        folder_id: folder_record.as_ref().map(|folder| folder.id.clone()),
        folder_name: folder_record.as_ref().map(|folder| folder.name.clone()),
        folder_path: folder_record.as_ref().map(|folder| folder.path.clone()),
        folder_kind: folder_record.as_ref().map(|folder| folder.kind.clone()),
        folder_created_at: folder_record
            .as_ref()
            .map(|folder| folder.created_at.clone()),
        folder_updated_at: folder_record
            .as_ref()
            .map(|folder| folder.updated_at.clone()),
        resolved_path,
    })
}

#[derive(Debug, Deserialize)]
pub struct ConvertPreparePayload {
    pub path: String,
}

#[tauri::command]
pub async fn convert_prepare(
    app: AppHandle,
    payload: ConvertPreparePayload,
) -> Result<media::ConversionPreparation, String> {
    let path = PathBuf::from(&payload.path);
    if !path.is_file() {
        return Err("Fichier introuvable".into());
    }
    media::prepare_conversion(&app, path.as_path())
        .await
        .map_err(|err| err.to_string())
}

#[derive(Debug, Serialize)]
pub struct ConvertEnqueueResponse {
    #[serde(rename = "jobId")]
    pub job_id: String,
}

#[tauri::command]
pub async fn convert_enqueue(
    app: AppHandle,
    state: State<'_, AppState>,
    plan: ConversionPlan,
) -> Result<ConvertEnqueueResponse, String> {
    let source_path = PathBuf::from(&plan.source_path);
    if !source_path.is_file() {
        return Err("Fichier source introuvable".into());
    }

    let preparation = media::prepare_conversion(&app, source_path.as_path())
        .await
        .map_err(|err| err.to_string())?;

    let job_id = Uuid::new_v4().to_string();
    let desired_path =
        render_conversion_output(&plan, &preparation.meta, &job_id, source_path.as_path())
            .map_err(|err| err.to_string())?;

    let params_json = serde_json::to_string(&plan).map_err(|err| err.to_string())?;

    let mut job = ConversionJob::new(
        job_id.clone(),
        source_path.display().to_string(),
        desired_path.display().to_string(),
        params_json,
        preparation.meta.kind.clone(),
        plan.target.container.clone(),
        plan.out.overwrite,
    );

    job.duration_sec = preparation.meta.duration_sec;
    job.stage = Some("queued".into());

    state
        .enqueue_conversion(job.clone())
        .map_err(|err| err.to_string())?;

    emit_conversion_event(&app, &job);
    spawn_conversion_worker(app.clone(), job_id.clone());

    Ok(ConvertEnqueueResponse { job_id })
}

#[derive(Debug, Deserialize)]
pub struct ConvertControlPayload {
    #[serde(rename = "jobId")]
    pub job_id: String,
    pub cmd: String,
}

#[tauri::command]
pub async fn convert_control(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ConvertControlPayload,
) -> Result<CommandStatus, String> {
    match payload.cmd.as_str() {
        "cancel" => {
            let updated = state
                .update_conversion_status(&payload.job_id, ConversionStatus::Canceled)
                .map_err(|err| err.to_string())?;
            if let Some(job) = updated {
                emit_conversion_event(&app, &job);
            } else {
                return Err("Conversion introuvable".into());
            }
        }
        "pause" | "resume" => {
            return Err("Commande non prise en charge".into());
        }
        other => {
            return Err(format!("Commande inconnue: {}", other));
        }
    }

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct ConvertRemovePayload {
    #[serde(rename = "jobId")]
    pub job_id: String,
}

#[tauri::command]
pub async fn convert_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ConvertRemovePayload,
) -> Result<CommandStatus, String> {
    let removed = state
        .remove_conversion(&payload.job_id)
        .map_err(|err| err.to_string())?;
    if let Some(job) = removed {
        emit_conversion_removed(&app, &job);
        Ok(CommandStatus { ok: true })
    } else {
        Err("Conversion introuvable".into())
    }
}

#[tauri::command]
pub fn convert_list(state: State<'_, AppState>) -> Vec<ConversionJob> {
    state.conversions_snapshot()
}

fn render_conversion_output(
    plan: &ConversionPlan,
    meta: &media::ProbeMeta,
    job_id: &str,
    source_path: &Path,
) -> Result<PathBuf, anyhow::Error> {
    let container = plan.target.container.trim();
    if container.is_empty() {
        return Err(anyhow!("Format cible manquant"));
    }
    let extension = container.to_lowercase();

    let raw_title = meta
        .title
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            source_path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "Sans titre".into());

    let raw_artist = meta
        .artist
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "".into());

    let mut template = plan.out.template.clone();
    if template.trim().is_empty() {
        template = "%(title)s [conv-%(fmt)s].%(ext)s".into();
    }

    let sanitized_title = sanitize(raw_title);
    let sanitized_artist = sanitize(raw_artist);
    let sanitized_id = sanitize(job_id);
    let sanitized_container = sanitize(container);

    let mut filename = template
        .replace("%(title)s", sanitized_title.trim())
        .replace("%(uploader)s", sanitized_artist.trim())
        .replace("%(id)s", sanitized_id.trim())
        .replace("%(container)s", sanitized_container.trim())
        .replace("%(fmt)s", sanitized_container.trim())
        .replace("%(ext)s", extension.as_str());

    filename = filename.trim().trim_matches('.').to_string();

    if Path::new(&filename).extension().is_none() {
        if !filename.is_empty() {
            filename.push('.');
            filename.push_str(&extension);
        } else {
            filename = format!("{}.{}", sanitized_id, extension);
        }
    }

    let sanitized_name = {
        let cleaned = sanitize(filename);
        if cleaned.is_empty() {
            format!("{}.{}", sanitized_id, extension)
        } else {
            cleaned
        }
    };

    let mut dir = PathBuf::from(plan.out.dir.trim());
    if dir.as_os_str().is_empty() {
        dir = media::default_output_dir(if meta.kind == "video" {
            "video"
        } else {
            "audio"
        });
    }

    Ok(dir.join(sanitized_name))
}

#[tauri::command]
pub async fn shell_open_path(app: AppHandle, path: String) -> Result<CommandStatus, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Chemin invalide".into());
    }

    let target = PathBuf::from(trimmed);
    if !target.exists() {
        return Err("Chemin introuvable".into());
    }

    if target.is_dir() {
        let _ = app.fs_scope().allow_directory(&target, true);
    } else {
        let _ = app.fs_scope().allow_file(&target);
    }

    let target_str = target.to_string_lossy().to_string();
    if let Err(err) = shell::open(&app.shell_scope(), &target_str, None) {
        tracing::warn!(
            target = "kava",
            path = %target_str,
            error = %err,
            "shell::open failed, attempting OS-specific fallback"
        );

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Command;

            let mut command = Command::new("cmd");
            command.arg("/C");
            command.arg("start");
            command.arg("");
            let mut escaped = target_str.replace('"', "\"\"");
            escaped.insert(0, '"');
            escaped.push('"');
            command.arg(escaped);
            command.creation_flags(0x08000000);

            command.spawn().map_err(|fallback_err| {
                format!(
                    "ouverture via shell::open echouee ({err}); fallback cmd/start echoue ({fallback_err})"
                )
            })?;
        }

        #[cfg(not(target_os = "windows"))]
        {
            return Err(err.to_string());
        }
    }

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct LibraryRemovePayload {
    pub ids: Vec<String>,
    #[serde(default)]
    pub paths: Option<HashMap<String, String>>,
    #[serde(rename = "deleteFiles")]
    #[serde(default)]
    pub delete_files: Option<bool>,
}

#[tauri::command]
pub async fn library_remove_items(
    state: State<'_, AppState>,
    payload: LibraryRemovePayload,
) -> Result<CommandStatus, String> {
    if payload.ids.is_empty() {
        return Ok(CommandStatus { ok: true });
    }

    let delete_files = payload.delete_files.unwrap_or(true);
    let records = state.library_items().map_err(|err| err.to_string())?;
    let mut index: HashMap<String, LibraryRecord> = HashMap::new();
    for record in records {
        index.insert(record.id.clone(), record);
    }

    let mut playlists = state.playlists().map_err(|err| err.to_string())?;

    let fallback_paths = payload.paths.unwrap_or_default();
    let mut removed_cache_ids: Vec<String> = Vec::new();
    let mut removed_cache_paths: Vec<String> = Vec::new();

    for id in payload.ids.iter() {
        if let Some(record) = index.get(id) {
            removed_cache_ids.push(id.clone());
            if delete_files {
                if let Some(path) = &record.path {
                    let media_path = PathBuf::from(path);
                    removed_cache_paths.push(normalize_path(&media_path));
                    if media_path.exists() {
                        if let Err(error) = fs::remove_file(&media_path) {
                            return Err(format!("DELETE_FAILED: {}", error));
                        }
                    }
                    if let Some(parent) = media_path.parent() {
                        if parent.starts_with(crate::media::default_output_dir("audio"))
                            || parent.starts_with(crate::media::default_output_dir("video"))
                        {
                            if let Ok(mut entries) = fs::read_dir(parent) {
                                if entries.next().is_none() {
                                    let _ = fs::remove_dir(parent);
                                }
                            }
                        }
                    }
                }
                if let Some(artwork_path) = &record.thumb_url {
                    let artwork_candidate = PathBuf::from(artwork_path);
                    if artwork_candidate.exists() && artwork_candidate.is_file() {
                        let _ = fs::remove_file(artwork_candidate);
                    }
                }
            }

            state
                .delete_download_record(id)
                .map_err(|err| err.to_string())?;
        } else {
            warn!(
                target = "kava",
                library_id = %id,
                "library_remove_items: record not found, attempting filesystem fallback"
            );
            if delete_files {
                if let Some(path) = fallback_paths.get(id) {
                    let media_path = PathBuf::from(path);
                    removed_cache_ids.push(id.clone());
                    removed_cache_paths.push(normalize_path(&media_path));
                    if media_path.exists() && media_path.is_file() {
                        if let Err(error) = fs::remove_file(&media_path) {
                            return Err(format!("DELETE_FAILED: {}", error));
                        }
                    }
                    if let Some(parent) = media_path.parent() {
                        if parent.starts_with(crate::media::default_output_dir("audio"))
                            || parent.starts_with(crate::media::default_output_dir("video"))
                        {
                            if let Ok(mut entries) = fs::read_dir(parent) {
                                if entries.next().is_none() {
                                    let _ = fs::remove_dir(parent);
                                }
                            }
                        }
                    }
                }
            }
            continue;
        }
    }

    let id_blacklist: HashSet<&String> = payload.ids.iter().collect();
    let mut playlists_changed = false;
    for playlist in playlists.iter_mut() {
        let before = playlist.item_ids.len();
        playlist
            .item_ids
            .retain(|value| !id_blacklist.contains(value));
        if playlist.item_ids.len() != before {
            playlist.updated_at = utc_now_string();
            playlists_changed = true;
        }
    }

    if playlists_changed {
        state
            .save_playlists(&playlists)
            .map_err(|err| err.to_string())?;
    }

    state
        .delete_library_cache_entries(&removed_cache_ids, &removed_cache_paths)
        .map_err(|err| err.to_string())?;

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct LibrarySavePlaylistsPayload {
    pub playlists: Vec<LibraryPlaylist>,
}

#[tauri::command]
pub async fn library_save_playlists(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: LibrarySavePlaylistsPayload,
) -> Result<CommandStatus, String> {
    let records: Vec<PlaylistRecord> = payload
        .playlists
        .into_iter()
        .map(|playlist| PlaylistRecord {
            id: playlist.id,
            name: playlist.name,
            item_ids: playlist.item_ids,
            created_at: playlist.created_at,
            updated_at: playlist.updated_at,
        })
        .collect();

    state
        .save_playlists(&records)
        .map_err(|err| err.to_string())?;

    let mut assignments: HashMap<String, (String, String)> = HashMap::new();
    for record in &records {
        for item_id in &record.item_ids {
            assignments
                .entry(item_id.clone())
                .or_insert((record.id.clone(), record.name.clone()));
        }
    }

    state
        .clear_all_playlist_assignments()
        .map_err(|err| err.to_string())?;

    let queue_snapshot = state.queue_snapshot();
    for job in queue_snapshot {
        if job.playlist_id.is_some() || job.playlist_name.is_some() {
            let id_clone = job.id.clone();
            if let Some(updated) = state
                .modify_job(&id_clone, |mutable| {
                    mutable.playlist_id = None;
                    mutable.playlist_name = None;
                })
                .map_err(|err| err.to_string())?
            {
                emit_job_event(&app, &updated);
            }
        }
    }

    for (item_id, (playlist_id, playlist_name)) in &assignments {
        let pid = playlist_id.clone();
        let pname = playlist_name.clone();
        match state
            .modify_job(item_id, move |job| {
                job.playlist_id = Some(pid.clone());
                job.playlist_name = Some(pname.clone());
            })
            .map_err(|err| err.to_string())?
        {
            Some(updated) => emit_job_event(&app, &updated),
            None => {
                state
                    .update_download_playlist_fields(
                        item_id,
                        Some(playlist_id.as_str()),
                        Some(playlist_name.as_str()),
                    )
                    .map_err(|err| err.to_string())?;
            }
        }
    }

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn player_load(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: PlayerLoadPayload,
) -> Result<PlayerSnapshot, String> {
    let path = normalize_path_str(&payload.path).into_owned();
    info!(
        target = "kava",
        path = %path,
        kind = %payload.kind,
        "player_load requested"
    );
    let mut controller = state.player();
    let kind = MediaKind::from(payload.kind.as_str());
    match controller.load(&app, &path, kind) {
        Ok(snapshot) => {
            info!(
                target = "kava",
                path = %snapshot.path,
                "player_load succeeded"
            );
            Ok(snapshot)
        }
        Err(err) => {
            error!(
                target = "kava",
                path = %path,
                %err,
                "player_load failed"
            );
            Err(err.to_string())
        }
    }
}

#[tauri::command]
pub async fn player_play(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    controller.play().map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn player_pause(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    controller.pause().map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn player_stop(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    controller.stop().map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn player_seek(
    state: State<'_, AppState>,
    payload: PlayerSeekPayload,
) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    controller
        .seek(payload.position_ms)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn player_set_volume(
    state: State<'_, AppState>,
    payload: PlayerVolumePayload,
) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    controller
        .set_volume(payload.volume)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn player_state(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    let mut controller = state.player();
    Ok(controller.snapshot())
}

#[tauri::command]
pub async fn remove_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: RemoveJobPayload,
) -> Result<CommandStatus, String> {
    let removed = state
        .remove_job(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    // TODO: delete file from disk when delete_file is true
    let _delete_file = payload.delete_file.unwrap_or(false);

    emit_job_removed(&app, &removed);

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Serialize)]
pub struct DiagnosticsInfo {
    pub app_version: String,
    pub tauri_version: String,
    pub os: String,
    pub yt_dlp: String,
    pub ffmpeg: String,
    pub mpv: String,
}

#[tauri::command]
pub async fn diagnostics_get(app: tauri::AppHandle) -> DiagnosticsInfo {
    let snapshot = crate::diagnostics::collect(&app);
    DiagnosticsInfo {
        app_version: snapshot.app_version,
        tauri_version: snapshot.tauri_version,
        os: format!("{}/{}", snapshot.os, snapshot.arch),
        yt_dlp: format_status(&snapshot.yt_dlp),
        ffmpeg: format_status(&snapshot.ffmpeg),
        mpv: format_status(&snapshot.mpv),
    }
}

fn format_status(status: &BinaryStatus) -> String {
    if !status.present {
        return "absent".into();
    }
    match (&status.version, &status.path) {
        (Some(version), Some(path)) => format!("present ({}) - {}", version, path),
        (None, Some(path)) => format!("present - {}", path),
        _ => "present".into(),
    }
}

#[derive(Debug, Serialize)]
pub struct QueueSnapshot {
    pub jobs: Vec<DownloadJob>,
}

#[tauri::command]
pub fn get_queue_snapshot(state: State<'_, AppState>) -> QueueSnapshot {
    QueueSnapshot {
        jobs: state.queue_snapshot(),
    }
}

fn map_meta(url: &str, value: &Value) -> Option<MediaMeta> {
    let id = value.get("id")?.as_str()?.to_string();
    let title = value.get("title")?.as_str()?.to_string();
    let uploader = value
        .get("uploader")
        .and_then(Value::as_str)
        .unwrap_or("Inconnu")
        .to_string();
    let license_label = value
        .get("license")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let thumb_url = value
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let source_raw = value
        .get("extractor")
        .or_else(|| value.get("extractor_key"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let source = normalize_source(source_raw).to_string();
    let duration_sec = value
        .get("duration")
        .and_then(Value::as_f64)
        .map(|d| d as u64);
    let formats = parse_formats(value);
    let webpage_url = value
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(url)
        .to_string();

    Some(MediaMeta {
        id,
        source,
        title,
        uploader,
        duration_sec,
        license_label,
        thumb_url,
        formats,
        webpage_url,
    })
}

fn map_playlist_meta(url: &str, details: &PlaylistDetails) -> MediaMeta {
    let source = details.source.clone();
    let duration_sec = details
        .entries
        .iter()
        .filter_map(|entry| entry.duration_sec)
        .sum::<u64>();
    let uploader = details
        .uploader
        .clone()
        .or_else(|| {
            details
                .entries
                .iter()
                .find_map(|entry| entry.uploader.clone())
        })
        .unwrap_or_else(|| "Inconnu".into());
    let thumb_url = details.thumb_url.clone().or_else(|| {
        details
            .entries
            .first()
            .and_then(|entry| entry.thumb_url.clone())
    });

    MediaMeta {
        id: details.id.clone(),
        source,
        title: details.title.clone(),
        uploader,
        duration_sec: if duration_sec > 0 {
            Some(duration_sec)
        } else {
            None
        },
        license_label: None,
        thumb_url,
        formats: Vec::new(),
        webpage_url: url.to_string(),
    }
}

fn map_playlist_details(details: PlaylistDetails) -> PlaylistInfo {
    let PlaylistDetails {
        id,
        title,
        source,
        uploader,
        thumb_url,
        entries,
    } = details;

    let entries: Vec<PlaylistEntryInfo> = entries
        .into_iter()
        .map(|entry| PlaylistEntryInfo {
            id: entry.id,
            title: entry.title,
            url: entry.url,
            duration_sec: entry.duration_sec,
            uploader: entry.uploader,
            thumb_url: entry.thumb_url,
            index: entry.index,
        })
        .collect();

    PlaylistInfo {
        id,
        title,
        source,
        count: entries.len(),
        entries,
        uploader,
        thumb_url,
    }
}

fn parse_formats(value: &Value) -> Vec<MediaFormat> {
    let Some(items) = value.get("formats").and_then(Value::as_array) else {
        return Vec::new();
    };

    let has_audio_only_variants = items.iter().any(format_entry_has_audio_only_hint);
    let mut seen = HashSet::new();
    let mut result = Vec::new();

    for entry in items {
        let Some(format_id) = entry.get("format_id").and_then(Value::as_str) else {
            continue;
        };
        let format_id = format_id.to_string();
        if !seen.insert(format_id.clone()) {
            continue;
        }

        let ext = entry
            .get("ext")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let container_ext = entry
            .get("container")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let vcodec = normalize_codec(entry.get("vcodec"));
        let acodec = normalize_codec(entry.get("acodec"));
        let format_note = entry
            .get("format_note")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let dynamic_range = entry
            .get("dynamic_range")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let language = entry
            .get("language")
            .or_else(|| entry.get("audio_language"))
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let protocol = entry
            .get("protocol")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());

        let width = entry.get("width").and_then(value_to_u32);
        let height = entry.get("height").and_then(value_to_u32);
        let fps = entry.get("fps").and_then(value_to_f64);
        let tbr = entry.get("tbr").and_then(value_to_f64);
        let abr = entry
            .get("abr")
            .or_else(|| entry.get("audio_bitrate"))
            .and_then(value_to_f64);
        let vbr = entry.get("vbr").and_then(value_to_f64);
        let filesize = entry.get("filesize").and_then(value_to_u64);
        let filesize_approx = entry
            .get("filesize_approx")
            .or_else(|| entry.get("filesizeApprox"))
            .and_then(value_to_u64);
        let audio_channels = entry
            .get("audio_channels")
            .or_else(|| entry.get("channels"))
            .and_then(value_to_u32);
        let is_drm = entry
            .get("is_drm")
            .or_else(|| entry.get("drm"))
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let kind = classify_format(
            format_id.as_str(),
            acodec.as_deref(),
            vcodec.as_deref(),
            ext.as_deref(),
            format_note.as_deref(),
            protocol.as_deref(),
            width,
            height,
            abr,
            audio_channels,
            has_audio_only_variants,
        );

        result.push(MediaFormat {
            format_id,
            kind,
            ext,
            acodec,
            vcodec,
            width,
            height,
            fps,
            tbr,
            abr,
            vbr,
            filesize,
            filesize_approx,
            format_note,
            dynamic_range,
            language,
            protocol,
            audio_channels,
            is_drm,
            container_ext,
        });
    }

    result
}

fn normalize_codec(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
        .map(|s| s.to_string())
}

fn format_entry_has_audio_only_hint(entry: &Value) -> bool {
    let format_id = entry
        .get("format_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let note = entry
        .get("format_note")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let ext = entry.get("ext").and_then(Value::as_str).unwrap_or("");
    let width = entry.get("width").and_then(value_to_u32);
    let height = entry.get("height").and_then(value_to_u32);
    let has_dimensions = width.unwrap_or_default() > 0 || height.unwrap_or_default() > 0;
    if has_dimensions {
        return false;
    }

    let abr = entry
        .get("abr")
        .or_else(|| entry.get("audio_bitrate"))
        .and_then(value_to_f64);
    let audio_channels = entry
        .get("audio_channels")
        .or_else(|| entry.get("channels"))
        .and_then(value_to_u32);
    let vcodec_raw = entry
        .get("vcodec")
        .and_then(Value::as_str)
        .map(|value| value.trim().to_ascii_lowercase());
    let audio_exts = ["m4a", "mp3", "aac", "ogg", "opus", "flac", "wav", "weba"];
    let audio_ext_without_dimensions = audio_exts
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(ext));
    let explicitly_without_audio =
        note.contains("video only") || note.contains("no audio") || note.contains("without audio");

    !explicitly_without_audio
        && (audio_ext_without_dimensions
            || format_id.contains("audio")
            || note.contains("audio")
            || abr.map(|value| value > 0.0).unwrap_or(false)
            || audio_channels.map(|channels| channels > 0).unwrap_or(false)
            || matches!(vcodec_raw.as_deref(), Some("none")))
}

fn classify_format(
    format_id: &str,
    acodec: Option<&str>,
    vcodec: Option<&str>,
    ext: Option<&str>,
    format_note: Option<&str>,
    protocol: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
    abr: Option<f64>,
    audio_channels: Option<u32>,
    has_audio_only_variants: bool,
) -> MediaFormatKind {
    let has_audio = acodec.is_some();
    let has_video = vcodec.is_some();

    if has_audio && has_video {
        return MediaFormatKind::Progressive;
    }
    if has_video {
        return MediaFormatKind::Video;
    }
    if has_audio {
        return MediaFormatKind::Audio;
    }

    let format_id_lower = format_id.to_ascii_lowercase();
    let note_lower = format_note.map(|note| note.to_ascii_lowercase());
    let note = note_lower.as_deref().unwrap_or("");
    let has_dimensions = width.unwrap_or_default() > 0 || height.unwrap_or_default() > 0;

    let subtitle_exts = [
        "srt", "vtt", "ttml", "tt", "ass", "ssa", "lrc", "json", "dfxp", "xml", "scc", "sbv",
    ];
    if let Some(ext) = ext {
        if subtitle_exts
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(ext))
        {
            return MediaFormatKind::Subtitle;
        }
    }
    if let Some(note) = format_note {
        let note = note.to_ascii_lowercase();
        if note.contains("subtitle") || note.contains("subrip") || note.contains("captions") {
            return MediaFormatKind::Subtitle;
        }
    }

    let audio_exts = ["m4a", "mp3", "aac", "ogg", "opus", "flac", "wav", "weba"];
    let audio_ext_without_dimensions = ext
        .map(|ext| {
            audio_exts
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(ext))
        })
        .unwrap_or(false)
        && !has_dimensions;
    let explicitly_without_audio =
        note.contains("video only") || note.contains("no audio") || note.contains("without audio");
    let has_audio_hint = !explicitly_without_audio
        && (audio_ext_without_dimensions
            || format_id_lower.contains("audio")
            || note.contains("audio")
            || abr.map(|value| value > 0.0).unwrap_or(false)
            || audio_channels.map(|channels| channels > 0).unwrap_or(false));

    if has_audio_hint && !has_dimensions {
        return MediaFormatKind::Audio;
    }

    if has_dimensions {
        let is_direct_http = protocol
            .map(|protocol| {
                protocol.eq_ignore_ascii_case("http") || protocol.eq_ignore_ascii_case("https")
            })
            .unwrap_or(false)
            || format_id_lower.starts_with("http-");
        let explicitly_video_only = explicitly_without_audio;

        if is_direct_http && !explicitly_video_only {
            return MediaFormatKind::Progressive;
        }

        if has_audio_only_variants || explicitly_video_only {
            return MediaFormatKind::Video;
        }

        return MediaFormatKind::Progressive;
    }

    let is_direct_http = protocol
        .map(|protocol| {
            protocol.eq_ignore_ascii_case("http") || protocol.eq_ignore_ascii_case("https")
        })
        .unwrap_or(false)
        || format_id_lower.starts_with("http-");
    let likely_video_exts = ["mp4", "webm", "mkv", "mov", "m4v"];
    let likely_video_container = ext
        .map(|ext| {
            likely_video_exts
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(ext))
        })
        .unwrap_or(false);

    if is_direct_http && likely_video_container && !explicitly_without_audio {
        return MediaFormatKind::Progressive;
    }

    MediaFormatKind::Other
}

fn value_to_u32(value: &Value) -> Option<u32> {
    if let Some(u) = value.as_u64() {
        return Some(u.min(u32::MAX as u64) as u32);
    }
    if let Some(i) = value.as_i64() {
        if i >= 0 {
            return Some((i as u64).min(u32::MAX as u64) as u32);
        }
    }
    None
}

fn value_to_u64(value: &Value) -> Option<u64> {
    if let Some(u) = value.as_u64() {
        return Some(u);
    }
    if let Some(i) = value.as_i64() {
        if i >= 0 {
            return Some(i as u64);
        }
    }
    value.as_f64().and_then(|f| {
        if f.is_finite() && f >= 0.0 {
            Some(f as u64)
        } else {
            None
        }
    })
}

fn value_to_f64(value: &Value) -> Option<f64> {
    if let Some(f) = value.as_f64() {
        return Some(f);
    }
    if let Some(i) = value.as_i64() {
        return Some(i as f64);
    }
    value.as_str().and_then(|s| s.parse::<f64>().ok())
}
