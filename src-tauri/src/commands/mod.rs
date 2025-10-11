use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};
use uuid::Uuid;
use walkdir::WalkDir;
use tracing::warn;

use crate::db::LibraryRecord;
use crate::state::{
    AppState, AudioFormat, DownloadJob, JobError, JobState, Source, TargetKind, VideoFormat,
};
use crate::worker::{emit_job_event, emit_job_removed, spawn_download_worker};
use crate::{
    media::{self, BinaryStatus},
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
    pub formats: Vec<String>,
    #[serde(rename = "webpageUrl")]
    pub webpage_url: String,
}

#[tauri::command]
pub async fn analyze_url(app: AppHandle, payload: AnalyzeUrlPayload) -> AnalyzeUrlResponse {
    tracing::info!(
        target = "ultimate_downloader",
        url = %payload.url,
        "analyze_url invoked"
    );
    match media::analyze_with_ytdlp(&app, &payload.url).await {
        Ok(value) => match map_meta(&payload.url, &value) {
            Some(meta) => AnalyzeUrlResponse {
                ok: true,
                meta: Some(meta),
                reason: None,
            },
            None => AnalyzeUrlResponse {
                ok: false,
                meta: None,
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
    #[serde(rename = "outTemplate")]
    pub out_template: Option<String>,
    pub meta: Option<EnqueueDownloadMeta>,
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

#[derive(Debug, Serialize)]
pub struct EnqueueDownloadResponse {
    pub id: String,
}

#[tauri::command]
pub async fn enqueue_download(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: EnqueueDownloadPayload,
) -> Result<EnqueueDownloadResponse, String> {
    tracing::info!(
        target = "ultimate_downloader",
        url = %payload.url,
        target_kind = %payload.target.as_str(),
        "enqueue_download invoked"
    );

    let id = Uuid::new_v4().to_string();
    let source = payload
        .source
        .as_deref()
        .map(Source::from_str)
        .unwrap_or_default();

    let mut job = DownloadJob::new(
        id.clone(),
        payload.url.clone(),
        source,
        payload.target.clone(),
    );
    job.audio_fmt = payload.audio_fmt;
    job.video_fmt = payload.video_fmt;
    job.webpage_url = Some(payload.url.clone());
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

    if let Some(meta) = payload.meta {
        job.video_id = meta.video_id;
        job.title = meta.title;
        job.uploader = meta.uploader;
        job.duration_sec = meta.duration_sec;
        job.license_label = meta.license_label;
        job.thumb_url = meta.thumb_url;
    }

    let job_clone = job.clone();

    state.enqueue_job(job).map_err(|err| err.to_string())?;

    tracing::info!(
        target = "ultimate_downloader",
        job_id = %id,
        url = %payload.url,
        target = %payload.target.as_str(),
        "job enqueued"
    );

    emit_job_event(&app, &job_clone);

    spawn_download_worker(app, id.clone());

    Ok(EnqueueDownloadResponse { id })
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
}

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "wma", "aiff", "alac",
];
const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "wmv", "m4v", "flv", "mpg", "mpeg",
];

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

fn directories_to_scan() -> Vec<(PathBuf, &'static str)> {
    let mut targets = Vec::new();
    let audio_default = crate::media::default_output_dir("audio");
    if audio_default.exists() {
        targets.push((audio_default, "audio"));
    } else if let Some(audio_dir) = dirs::audio_dir() {
        targets.push((audio_dir, "audio"));
    }

    let video_default = crate::media::default_output_dir("video");
    if video_default.exists() {
        targets.push((video_default, "video"));
    } else if let Some(video_dir) = dirs::video_dir() {
        targets.push((video_dir, "video"));
    }
    targets
}

fn discover_files(known_paths: &mut HashSet<String>) -> Vec<LibraryItem> {
    let mut results = Vec::new();

    for (dir, fallback_kind) in directories_to_scan() {
        if !dir.exists() {
            continue;
        }

        for entry in WalkDir::new(&dir)
            .max_depth(4)
            .into_iter()
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let token = match canonical_token(path) {
                Some(token) => token,
                None => continue,
            };
            if known_paths.contains(&token) {
                continue;
            }

            let kind = classify_extension(path.extension(), fallback_kind);
            let absolute = path.to_path_buf();
            let absolute_str = match absolute.to_string_lossy().to_string() {
                value if !value.is_empty() => value,
                _ => continue,
            };

            let title = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
                .unwrap_or_else(|| "Sans titre".to_string());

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

            let id_seed = format!("fs:{}", token);
            let id = Uuid::new_v5(&Uuid::NAMESPACE_URL, id_seed.as_bytes()).to_string();

            results.push(LibraryItem {
                id: format!("fs-{}", id),
                video_id: None,
                source: "unknown".into(),
                kind: kind.into(),
                title,
                uploader: "Inconnu".into(),
                license_label: None,
                path: absolute_str,
                artwork_path: None,
                duration_sec: None,
                size_bytes,
                created_at,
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
pub async fn library_get_items(state: State<'_, AppState>) -> Result<Vec<LibraryItem>, String> {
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
        });
        if let Some(token) = token_candidate {
            known_paths.insert(token);
        }
    }

    let filesystem_items = discover_files(&mut known_paths);
    items.extend(filesystem_items);

    Ok(items)
}

#[derive(Debug, Deserialize)]
pub struct LibraryRemovePayload {
    pub ids: Vec<String>,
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

    for id in payload.ids.iter() {
        let Some(record) = index.get(id) else {
            warn!(
                target = "ultimate_downloader",
                library_id = %id,
                "library_remove_items: record not found"
            );
            continue;
        };

        if delete_files {
            if let Some(path) = &record.path {
                if let Err(error) = fs::remove_file(path) {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        warn!(
                            target = "ultimate_downloader",
                            library_id = %id,
                            file = %path,
                            error = %error,
                            "library_remove_items: failed to delete media file"
                        );
                    }
                }
            }
        }

        state
            .delete_download_record(id)
            .map_err(|err| err.to_string())?;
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
    let formats = value
        .get("formats")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|format| format.get("format_id").or_else(|| format.get("ext")))
                .filter_map(Value::as_str)
                .map(|s| s.to_string())
                .collect::<Vec<_>>()
        })
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| vec!["audio/mp3".into(), "video/mp4".into()]);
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

fn normalize_source(raw: &str) -> &'static str {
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
