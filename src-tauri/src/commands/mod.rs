use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use anyhow::anyhow;
use chrono::{DateTime, Utc};
use sanitize_filename::sanitize;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::api::shell;
use tauri::{AppHandle, Manager, State};
use tracing::warn;
use uuid::Uuid;
use walkdir::WalkDir;

use crate::conversion::{emit_conversion_event, emit_conversion_removed, spawn_conversion_worker};
use crate::conversion_plan::ConversionPlan;
use crate::db::{utc_now_string, FolderRecord, LibraryRecord, PlaylistRecord};
use crate::state::{
    AppState, AudioFormat, ConversionJob, ConversionStatus, DownloadJob, JobError, JobState,
    Source, TargetKind, VideoFormat,
};
use crate::worker::{emit_job_event, emit_job_removed, spawn_download_worker};
use crate::{
    media::{self, normalize_source, BinaryStatus, PlaylistDetails},
    player::{MediaKind, PlayerSnapshot},
};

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
        target = "ultimate_downloader",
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
            target = "ultimate_downloader",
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
                target = "ultimate_downloader",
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
        target = "ultimate_downloader",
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
    if job.fmt.is_none() {
        job.fmt = match job.target {
            TargetKind::Audio => job
                .audio_fmt
                .as_ref()
                .map(AudioFormat::as_str)
                .map(str::to_string),
            TargetKind::Video => job
                .video_fmt
                .as_ref()
                .map(VideoFormat::as_str)
                .map(str::to_string),
        };
    }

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

    tracing::info!(
        target = "ultimate_downloader",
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

#[derive(Debug, Serialize)]
pub struct LibraryItem {
    pub id: String,
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub source: String,
    pub kind: String,
    pub title: String,
    pub uploader: String,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    pub path: String,
    #[serde(rename = "artworkPath")]
    pub artwork_path: Option<String>,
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

#[derive(Clone)]
struct FolderMeta {
    id: String,
    name: String,
    canonical_path: PathBuf,
    path_string: String,
    kind: String,
}

fn classify_extension(extension: Option<&OsStr>, fallback: &'static str) -> &'static str {
    let Some(ext) = extension
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
    else {
        return fallback;
    };
    if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        "audio"
    } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        "video"
    } else {
        fallback
    }
}

fn canonical_token(path: &Path) -> Option<String> {
    let candidate = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    Some(candidate.to_string_lossy().to_ascii_lowercase())
}

fn system_time_to_iso(time: SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn directories_to_scan(custom: &[(PathBuf, &'static str)]) -> Vec<(PathBuf, &'static str)> {
    let mut targets = Vec::new();
    let mut seen = HashSet::new();

    let mut push_target = |path: PathBuf, kind: &'static str| {
        if !path.exists() {
            return;
        }
        let canonical = path.canonicalize().unwrap_or(path.clone());
        let token = canonical.to_string_lossy().to_ascii_lowercase();
        if seen.insert(token) {
            targets.push((canonical, kind));
        }
    };

    let audio_default = crate::media::default_output_dir("audio");
    if audio_default.exists() {
        push_target(audio_default, "audio");
    } else if let Some(audio_dir) = dirs::audio_dir() {
        push_target(audio_dir, "audio");
    }

    let video_default = crate::media::default_output_dir("video");
    if video_default.exists() {
        push_target(video_default, "video");
    } else if let Some(video_dir) = dirs::video_dir() {
        push_target(video_dir, "video");
    }

    for (path, kind) in custom {
        push_target(path.clone(), *kind);
    }

    targets
}

async fn discover_files(
    app: &AppHandle,
    known_paths: &mut HashSet<String>,
    targets: &[(PathBuf, &'static str)],
    folders: &[FolderMeta],
) -> Vec<LibraryItem> {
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
            let token = canonical_path.to_string_lossy().to_ascii_lowercase();
            if known_paths.contains(&token) {
                continue;
            }

            let kind = classify_extension(path.extension(), fallback_kind);
            let absolute_str = canonical_path.to_string_lossy().to_string();
            if absolute_str.is_empty() {
                continue;
            }

            let summary = match crate::media::extract_media_tag_summary(app, path).await {
                Ok(summary) => Some(summary),
                Err(error) => {
                    tracing::debug!(
                        target = "ultimate_downloader",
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

            let metadata = match std::fs::metadata(path) {
                Ok(meta) => meta,
                Err(_) => continue,
            };
            let size_bytes = Some(metadata.len());
            let created_at = metadata
                .created()
                .or_else(|_| metadata.modified())
                .map(system_time_to_iso)
                .unwrap_or_else(|_| Utc::now().to_rfc3339());

            let folder_meta = folders
                .iter()
                .find(|folder| canonical_path.starts_with(&folder.canonical_path));

            let id_seed = format!("fs:{}", token);
            let id = Uuid::new_v5(&Uuid::NAMESPACE_URL, id_seed.as_bytes()).to_string();

            results.push(LibraryItem {
                id: format!("fs-{}", id),
                video_id: None,
                source: "unknown".into(),
                kind: kind.into(),
                title,
                uploader,
                license_label: None,
                path: absolute_str,
                artwork_path: summary
                    .as_ref()
                    .and_then(|meta| meta.cover_data_url.clone()),
                duration_sec: summary.and_then(|meta| meta.duration_sec),
                size_bytes,
                created_at,
                playlist_id: None,
                playlist_name: None,
                folder_id: folder_meta.map(|folder| folder.id.clone()),
                folder_name: folder_meta.map(|folder| folder.name.clone()),
                folder_path: folder_meta.map(|folder| folder.path_string.clone()),
                folder_kind: folder_meta.map(|folder| folder.kind.clone()),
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
    let folder_records = state.folders().map_err(|err| err.to_string())?;
    let mut folder_meta: Vec<FolderMeta> = Vec::new();
    let mut custom_targets: Vec<(PathBuf, &'static str)> = Vec::new();

    for record in folder_records {
        let raw_path = PathBuf::from(&record.path);
        let canonical = raw_path.canonicalize().unwrap_or(raw_path.clone());
        let normalized_kind = match record.kind.to_ascii_lowercase().as_str() {
            "audio" => "audio",
            "video" => "video",
            _ => "mixed",
        };

        folder_meta.push(FolderMeta {
            id: record.id,
            name: record.name,
            canonical_path: canonical.clone(),
            path_string: canonical.to_string_lossy().to_string(),
            kind: normalized_kind.to_string(),
        });
        custom_targets.push((canonical, normalized_kind));
    }

    let records = state.library_items().map_err(|err| err.to_string())?;

    let mut items = Vec::new();
    let mut known_paths = HashSet::new();
    for record in records {
        let path = match record.path {
            Some(path) => path,
            None => continue,
        };

        if !Path::new(&path).is_file() {
            continue;
        }

        let title = record
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| {
                Path::new(&path)
                    .file_stem()
                    .and_then(|os| os.to_str())
                    .unwrap_or("Sans titre")
                    .to_string()
            });

        let uploader = record
            .uploader
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "Inconnu".to_string());

        let token_candidate = canonical_token(Path::new(&path));

        let _ = app.fs_scope().allow_file(Path::new(&path));

        items.push(LibraryItem {
            id: record.id.clone(),
            video_id: record.video_id.clone(),
            source: record.source.as_str().to_string(),
            kind: record.target.as_str().to_string(),
            title,
            uploader,
            license_label: record.license_label.clone(),
            path: path.clone(),
            artwork_path: record.thumb_url.clone(),
            duration_sec: record.duration_sec,
            size_bytes: record.size_bytes,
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

    let scan_targets = directories_to_scan(&custom_targets);
    for (dir, _) in &scan_targets {
        let _ = app.fs_scope().allow_directory(dir, true);
    }

    let filesystem_items =
        discover_files(&app, &mut known_paths, &scan_targets, &folder_meta).await;
    items.extend(filesystem_items);

    Ok(items)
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
        if !updated {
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

    let existing_path = current_job
        .as_ref()
        .and_then(|job| job.path.clone())
        .or_else(|| db_info.as_ref().and_then(|(path, _)| path.clone()));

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
        if !updated {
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
                let file_name = source_path
                    .file_name()
                    .ok_or_else(|| "Nom de fichier introuvable".to_string())?
                    .to_owned();
                let destination_dir = PathBuf::from(&folder.path);
                let _ = app.fs_scope().allow_directory(&destination_dir, true);
                fs::create_dir_all(&destination_dir)
                    .map_err(|err| format!("MOVE_FAILED: {}", err))?;
                let destination_path = destination_dir.join(&file_name);
                if destination_path != source_path {
                    fs::rename(&source_path, &destination_path)
                        .map_err(|err| format!("MOVE_FAILED: {}", err))?;
                }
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
            if let Some(file_name) = source_path.file_name().map(|value| value.to_owned()) {
                let destination_dir = crate::media::default_output_dir(target_kind.as_str());
                let _ = app.fs_scope().allow_directory(&destination_dir, true);
                fs::create_dir_all(&destination_dir)
                    .map_err(|err| format!("MOVE_FAILED: {}", err))?;
                let destination_path = destination_dir.join(&file_name);
                if destination_path != source_path {
                    fs::rename(&source_path, &destination_path)
                        .map_err(|err| format!("MOVE_FAILED: {}", err))?;
                }
                let destination_string = destination_path.display().to_string();
                let _ = app.fs_scope().allow_file(&destination_path);
                update_path(&destination_string)?;
                resolved_path = Some(destination_string);
            }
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
    shell::open(&app.shell_scope(), &target_str, None).map_err(|err| err.to_string())?;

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

    for id in payload.ids.iter() {
        if let Some(record) = index.get(id) {
            if delete_files {
                if let Some(path) = &record.path {
                    let media_path = PathBuf::from(path);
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
                target = "ultimate_downloader",
                library_id = %id,
                "library_remove_items: record not found, attempting filesystem fallback"
            );
            if delete_files {
                if let Some(path) = fallback_paths.get(id) {
                    let media_path = PathBuf::from(path);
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
    let mut controller = state.player();
    let kind = MediaKind::from(payload.kind.as_str());
    controller
        .load(&app, &payload.path, kind)
        .map_err(|err| err.to_string())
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
    pub libvlc: String,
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
        libvlc: format_status(&snapshot.libvlc),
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
            acodec.as_deref(),
            vcodec.as_deref(),
            ext.as_deref(),
            format_note.as_deref(),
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

fn classify_format(
    acodec: Option<&str>,
    vcodec: Option<&str>,
    ext: Option<&str>,
    format_note: Option<&str>,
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
