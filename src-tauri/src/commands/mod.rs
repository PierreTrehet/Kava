use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::media::{self, BinaryStatus};
use crate::state::{
    AppState, AudioFormat, DownloadJob, JobError, JobState, Source, TargetKind, VideoFormat,
};
use crate::worker::{emit_job_event, emit_job_removed, spawn_download_worker};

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
