use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Result};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;
use tokio::time::sleep;

use crate::media::{self, BinaryKind, DownloadOutcome, DownloadRequest, YOUTUBE_EXTRACTOR_ARGS};
use crate::path_utils::normalize_path;
use crate::state::{AppState, DownloadJob, JobError, JobState, Source, TargetKind};
use unicode_normalization::UnicodeNormalization;

pub const QUEUE_EVENT: &str = "queue://job";

const MAX_DOWNLOAD_ATTEMPTS: u8 = 2;
const RETRY_DELAY_SECONDS: u64 = 4;

#[derive(Clone, Serialize)]
pub struct QueueEventPayload {
    pub job: DownloadJob,
    pub removed: bool,
}

pub fn emit_job_event(app: &AppHandle, job: &DownloadJob) {
    emit_payload(
        app,
        QueueEventPayload {
            job: job.clone(),
            removed: false,
        },
    );
}

pub fn emit_job_removed(app: &AppHandle, job: &DownloadJob) {
    emit_payload(
        app,
        QueueEventPayload {
            job: job.clone(),
            removed: true,
        },
    );
}

fn emit_payload(app: &AppHandle, payload: QueueEventPayload) {
    if let Err(error) = app.emit_all(QUEUE_EVENT, payload) {
        tracing::warn!(target = "ultimate_downloader", %error, "failed to emit queue event");
    }
}

pub fn spawn_download_worker(app: AppHandle, job_id: String) {
    if use_simulation() {
        spawn_simulated_download(app, job_id);
        return;
    }

    tracing::info!(
        target = "ultimate_downloader",
        job_id = %job_id,
        "spawning download worker"
    );

    tauri::async_runtime::spawn(async move {
        let state_handle = app.state::<AppState>();
        let app_state = state_handle.clone();
        drop(state_handle);

        tracing::debug!(
            target = "ultimate_downloader",
            job_id = %job_id,
            "download worker started"
        );

        let mut attempt: u8 = 0;

        loop {
            attempt += 1;

            let current_job = match app_state.get_job(&job_id) {
                Some(job) => job,
                None => {
                    tracing::warn!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        "job not found before attempt"
                    );
                    return;
                }
            };

            if matches!(current_job.state, JobState::Paused) {
                tracing::debug!(
                    target = "ultimate_downloader",
                    job_id = %job_id,
                    attempt,
                    "job paused before download attempt"
                );
                return;
            }

            let job = match app_state.modify_job(&job_id, |job| {
                job.state = JobState::Probing;
                job.progress = 0.0;
                job.rate_bps = None;
                job.eta_sec = None;
                job.error = None;
                job.updated_at = crate::db::utc_now_string();
            }) {
                Ok(Some(job)) => {
                    emit_job_event(&app, &job);
                    job
                }
                Ok(None) => {
                    tracing::warn!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        "job disappeared during attempt preparation"
                    );
                    return;
                }
                Err(error) => {
                    tracing::error!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        %error,
                        "failed to prepare job for download attempt"
                    );
                    return;
                }
            };

            let audio_format = job.audio_fmt.as_ref().map(|fmt| fmt.as_str().to_string());
            let video_format = job.video_fmt.as_ref().map(|fmt| fmt.as_str().to_string());
            let format_selector = job.fmt.clone();

            let request = DownloadRequest {
                url: job.webpage_url.as_deref().unwrap_or(&job.url).to_string(),
                target: job.target.as_str().to_string(),
                audio_format,
                video_format,
                format_selector: format_selector.clone(),
                output_dir: None,
                playlist_items: job.playlist_items.clone(),
            };

            match run_download(&app, &app_state, &job_id, &job, request).await {
                Ok(outcome) => {
                    tracing::debug!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        attempt,
                        output_path = ?outcome.output_path,
                        size_bytes = ?outcome.size_bytes,
                        "download completed"
                    );
                    match app_state.modify_job(&job_id, |job| {
                        job.state = JobState::Done;
                        job.progress = 100.0;
                        job.rate_bps = None;
                        job.eta_sec = Some(0);
                        job.path = outcome.output_path.clone();
                        job.size_bytes = outcome.size_bytes;
                        if let Some(ref title) = outcome.inferred_title {
                            job.title = Some(title.clone());
                        }
                        if let Some(ref artist) = outcome.inferred_artist {
                            job.uploader = Some(artist.clone());
                        }
                        if let Some(ref artwork) = outcome.artwork_data_url {
                            job.thumb_url = Some(artwork.clone());
                        }
                        job.fmt = format_selector.clone();
                        if let Some(duration) = outcome.duration_sec {
                            job.duration_sec = Some(duration);
                        }
                        if let Some(total) = job.playlist_total {
                            job.playlist_completed = Some(total);
                        }
                        if matches!(job.source, Source::Unknown) {
                            let url_candidate = job
                                .webpage_url
                                .clone()
                                .filter(|value| !value.trim().is_empty())
                                .unwrap_or_else(|| job.url.clone());
                            let normalized = media::normalize_source(&url_candidate);
                            if normalized != "unknown" {
                                job.source = Source::from_str(normalized);
                            }
                        }
                        job.error = None;
                        job.updated_at = crate::db::utc_now_string();
                    }) {
                        Ok(Some(job)) => {
                            emit_job_event(&app, &job);
                            if let Err(error) = app_state.sync_download_meta_from_job(&job) {
                                tracing::warn!(
                                    target = "ultimate_downloader",
                                    job_id = %job_id,
                                    %error,
                                    "failed to persist completed job metadata"
                                );
                            }
                        }
                        Ok(None) => {
                            tracing::warn!(
                                target = "ultimate_downloader",
                                job_id = %job_id,
                                "job missing while finalizing download"
                            );
                        }
                        Err(error) => {
                            tracing::error!(
                                target = "ultimate_downloader",
                                job_id = %job_id,
                                %error,
                                "failed to finalize download"
                            );
                        }
                    }

                    // TODO: decrement freemium quota ici.
                    break;
                }
                Err(DownloadFlowError::Paused) => {
                    tracing::debug!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        attempt,
                        "download paused by user"
                    );
                    break;
                }
                Err(DownloadFlowError::Cancelled(_code)) => {
                    tracing::debug!(
                        target = "ultimate_downloader",
                        job_id = %job_id,
                        attempt,
                        "download cancelled"
                    );
                    break;
                }
                Err(DownloadFlowError::Failed(error)) => {
                    if attempt < MAX_DOWNLOAD_ATTEMPTS {
                        tracing::warn!(
                            target = "ultimate_downloader",
                            job_id = %job_id,
                            %error,
                            attempt,
                            max_attempts = MAX_DOWNLOAD_ATTEMPTS,
                            "download attempt failed, retrying after delay"
                        );
                        sleep(Duration::from_secs(RETRY_DELAY_SECONDS)).await;

                        if let Some(job) = app_state.get_job(&job_id) {
                            if matches!(job.state, JobState::Paused) {
                                tracing::debug!(
                                    target = "ultimate_downloader",
                                    job_id = %job_id,
                                    attempt,
                                    "retry aborted because job paused"
                                );
                                return;
                            }
                            if matches!(job.state, JobState::Error) && job.error.is_some() {
                                tracing::debug!(
                                    target = "ultimate_downloader",
                                    job_id = %job_id,
                                    attempt,
                                    "retry aborted because job already in error state"
                                );
                                return;
                            }
                        } else {
                            tracing::warn!(
                                target = "ultimate_downloader",
                                job_id = %job_id,
                                attempt,
                                "job missing before retry, aborting"
                            );
                            return;
                        }

                        continue;
                    } else {
                        tracing::warn!(
                            target = "ultimate_downloader",
                            job_id = %job_id,
                            %error,
                            attempt,
                            "download worker failed after retries"
                        );
                        if let Ok(Some(job)) =
                            app_state.update_job_error(&job_id, Some(JobError::YtdlpError))
                        {
                            emit_job_event(&app, &job);
                        }
                        break;
                    }
                }
            }
        }
    });
}

fn use_simulation() -> bool {
    std::env::var("UD_DOWNLOAD_SIMULATION")
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes"
            )
        })
        .unwrap_or(false)
}

enum DownloadFlowError {
    Paused,
    Cancelled(JobError),
    Failed(anyhow::Error),
}

fn normalize_nfc(text: &str) -> String {
    text.nfc().collect::<String>()
}

fn strip_playlist_index_prefix(value: &str) -> String {
    let mut segments = value.splitn(2, "__");
    if let (Some(first), Some(rest)) = (segments.next(), segments.next()) {
        if first.chars().all(|ch| ch.is_ascii_digit()) {
            return rest.trim().to_string();
        }
    }
    value.to_string()
}

fn sanitize_filename_component(raw: &str) -> Option<String> {
    let normalized = normalize_nfc(raw);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut output = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        let forbidden = matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        if forbidden || ch.is_control() {
            output.push('_');
        } else {
            output.push(ch);
        }
    }
    let collapsed_spaces = output
        .split_whitespace()
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let cleaned = collapsed_spaces.trim_matches('.');
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

fn compute_name_parts(
    job: &DownloadJob,
    file_name: &str,
    preferred_title: Option<&str>,
) -> Option<(String, Option<String>)> {
    let prefix = format!("{}__", job.id);
    let (base_part, extension) = match file_name.rsplit_once('.') {
        Some((base, ext)) => (base.trim().to_string(), Some(ext.trim().to_string())),
        None => (file_name.trim().to_string(), None),
    };

    let stripped_base = if let Some(stripped) = base_part.strip_prefix(&prefix) {
        strip_playlist_index_prefix(stripped.trim().trim_matches('-').trim_matches('_').trim())
    } else {
        strip_playlist_index_prefix(base_part.trim())
    };

    let fallback_title = job
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let mut candidates = Vec::new();
    if let Some(preferred) = preferred_title {
        let trimmed = preferred.trim();
        if !trimmed.is_empty() {
            candidates.push(trimmed.to_string());
        }
    }
    if !stripped_base.is_empty() {
        candidates.push(stripped_base.clone());
    }
    if let Some(fallback) = fallback_title.clone() {
        candidates.push(fallback);
    }
    candidates.push("Sans titre".to_string());
    candidates.push(job.id.clone());

    let normalized_extension = extension
        .map(|ext| ext.trim().trim_matches('.').to_string())
        .filter(|ext| !ext.is_empty());

    let mut id_fallback: Option<String> = None;

    for candidate in candidates {
        if let Some(cleaned) = sanitize_filename_component(&candidate) {
            if cleaned.eq_ignore_ascii_case(job.id.as_str()) {
                if id_fallback.is_none() {
                    id_fallback = Some(cleaned);
                }
                continue;
            }
            return Some((cleaned, normalized_extension.clone()));
        }
    }

    id_fallback.map(|value| (value, normalized_extension))
}

fn compose_candidate_name(base: &str, extension: Option<&str>, attempt: usize) -> String {
    match (attempt, extension) {
        (0, Some(ext)) => format!("{}.{}", base, ext),
        (0, None) => base.to_string(),
        (n, Some(ext)) => format!("{} ({}).{}", base, n + 1, ext),
        (n, None) => format!("{} ({})", base, n + 1),
    }
}

async fn rename_with_conflict_resolution(
    current_path: &Path,
    base: &str,
    extension: Option<&str>,
) -> PathBuf {
    let parent = match current_path.parent() {
        Some(dir) => dir.to_path_buf(),
        None => return current_path.to_path_buf(),
    };

    let mut attempt: usize = 0;
    loop {
        let candidate_name = compose_candidate_name(base, extension, attempt);
        let target_path = parent.join(&candidate_name);
        if target_path == current_path {
            return current_path.to_path_buf();
        }
        match tokio::fs::rename(current_path, &target_path).await {
            Ok(_) => return target_path,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                attempt += 1;
                if attempt > 100 {
                    tracing::warn!(
                        target = "ultimate_downloader",
                        path = %current_path.display(),
                        "rename aborted after too many collisions"
                    );
                    break;
                }
                continue;
            }
            Err(err) => {
                tracing::warn!(
                    target = "ultimate_downloader",
                    error = %err,
                    path = %current_path.display(),
                    "rename failed"
                );
                break;
            }
        }
    }

    current_path.to_path_buf()
}

async fn harvest_job_sidecar_thumbnails(output_dir: &Path, job_id: &str) -> Option<String> {
    let mut entries = match tokio::fs::read_dir(output_dir).await {
        Ok(entries) => entries,
        Err(error) => {
            tracing::debug!(
                target = "ultimate_downloader",
                dir = %output_dir.display(),
                %error,
                "unable to scan directory for sidecar thumbnails"
            );
            return None;
        }
    };

    let prefix = format!("{}__", job_id);
    let mut candidates: Vec<(u8, PathBuf)> = Vec::new();

    loop {
        match entries.next_entry().await {
            Ok(Some(entry)) => {
                let file_type = match entry.file_type().await {
                    Ok(file_type) => file_type,
                    Err(error) => {
                        tracing::debug!(
                            target = "ultimate_downloader",
                            path = %entry.path().display(),
                            %error,
                            "unable to inspect potential sidecar thumbnail"
                        );
                        continue;
                    }
                };
                if !file_type.is_file() {
                    continue;
                }

                let file_name = match entry.file_name().to_str() {
                    Some(name) => name.to_string(),
                    None => continue,
                };

                if !file_name.starts_with(&prefix) {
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

                let priority = match extension.as_str() {
                    "png" => 0,
                    "jpg" | "jpeg" => 1,
                    "webp" => 2,
                    "bmp" => 3,
                    "gif" => 4,
                    _ => continue,
                };

                candidates.push((priority, entry.path()));
            }
            Ok(None) => break,
            Err(error) => {
                tracing::debug!(
                    target = "ultimate_downloader",
                    dir = %output_dir.display(),
                    %error,
                    "error while scanning directory for sidecar thumbnails"
                );
                break;
            }
        }
    }

    if candidates.is_empty() {
        return None;
    }

    let best_path = candidates
        .iter()
        .min_by_key(|(priority, _)| *priority)
        .map(|(_, path)| path.clone());

    let data_url = if let Some(ref path) = best_path {
        match tokio::fs::read(path).await {
            Ok(bytes) if !bytes.is_empty() => {
                let mime = path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| match ext.to_ascii_lowercase().as_str() {
                        "png" => "image/png",
                        "jpg" | "jpeg" => "image/jpeg",
                        "bmp" => "image/bmp",
                        "gif" => "image/gif",
                        "webp" => "image/webp",
                        _ => "image/octet-stream",
                    })
                    .unwrap_or("image/jpeg");
                Some(format!(
                    "data:{};base64,{}",
                    mime,
                    BASE64_STANDARD.encode(&bytes)
                ))
            }
            Ok(_) => None,
            Err(error) => {
                tracing::debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    %error,
                    "failed to read sidecar thumbnail"
                );
                None
            }
        }
    } else {
        None
    };

    for (_, path) in candidates {
        if let Err(error) = tokio::fs::remove_file(&path).await {
            tracing::debug!(
                target = "ultimate_downloader",
                path = %path.display(),
                %error,
                "failed to remove sidecar thumbnail"
            );
        }
    }

    data_url
}

async fn capture_video_thumbnail(
    ffmpeg_path: &Path,
    source_path: &Path,
    output_dir: &Path,
    job_id: &str,
) -> Option<String> {
    if !source_path.is_file() {
        return None;
    }

    let capture_path = output_dir.join(format!("{}__frame.jpg", job_id));

    let mut command = TokioCommand::new(ffmpeg_path);
    command
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-y")
        .arg("-ss")
        .arg("00:00:02")
        .arg("-i")
        .arg(source_path)
        .arg("-frames:v")
        .arg("1")
        .arg("-vf")
        .arg("thumbnail,scale=640:-1")
        .arg(&capture_path);

    match command.status().await {
        Ok(status) if status.success() => match tokio::fs::read(&capture_path).await {
            Ok(bytes) if !bytes.is_empty() => {
                let encoded = BASE64_STANDARD.encode(&bytes);
                let _ = tokio::fs::remove_file(&capture_path).await;
                Some(format!("data:image/jpeg;base64,{}", encoded))
            }
            Ok(_) => {
                let _ = tokio::fs::remove_file(&capture_path).await;
                None
            }
            Err(error) => {
                tracing::debug!(
                    target = "ultimate_downloader",
                    path = %capture_path.display(),
                    %error,
                    "failed to read generated thumbnail"
                );
                let _ = tokio::fs::remove_file(&capture_path).await;
                None
            }
        },
        Ok(status) => {
            tracing::debug!(
                target = "ultimate_downloader",
                code = ?status.code(),
                "ffmpeg returned non-zero when capturing thumbnail"
            );
            let _ = tokio::fs::remove_file(&capture_path).await;
            None
        }
        Err(error) => {
            tracing::debug!(
                target = "ultimate_downloader",
                %error,
                "failed to spawn ffmpeg for thumbnail capture"
            );
            None
        }
    }
}

async fn cleanup_job_residuals(output_dir: &Path, job_id: &str, preserve: &Path) {
    let mut entries = match tokio::fs::read_dir(output_dir).await {
        Ok(entries) => entries,
        Err(error) => {
            tracing::debug!(
                target = "ultimate_downloader",
                dir = %output_dir.display(),
                %error,
                "unable to scan directory for residual files"
            );
            return;
        }
    };

    let prefix = format!("{}__", job_id);

    while let Ok(Some(entry)) = entries.next_entry().await {
        if !matches!(entry.file_type().await, Ok(kind) if kind.is_file()) {
            continue;
        }
        let file_name = match entry.file_name().to_str() {
            Some(name) => name.to_string(),
            None => continue,
        };
        if !file_name.starts_with(&prefix) {
            continue;
        }
        let path = entry.path();
        if path == preserve {
            continue;
        }
        if let Err(error) = tokio::fs::remove_file(&path).await {
            tracing::debug!(
                target = "ultimate_downloader",
                path = %path.display(),
                %error,
                "failed to remove residual file"
            );
        }
    }
}

async fn tidy_playlist_outputs(
    app: &AppHandle,
    output_dir: &Path,
    job: &DownloadJob,
) -> anyhow::Result<()> {
    let mut entries = tokio::fs::read_dir(output_dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let metadata = entry.metadata().await.ok();
        if metadata
            .as_ref()
            .map(|meta| !meta.is_file())
            .unwrap_or(true)
        {
            continue;
        }
        let file_name_os = entry.file_name();
        let file_name = match file_name_os.to_str() {
            Some(value) => value.to_string(),
            None => continue,
        };
        let prefix = format!("{}__", job.id);
        if !file_name.starts_with(&prefix) {
            continue;
        }

        let path = entry.path();

        let preferred_title = match media::extract_media_tag_summary(app, &path).await {
            Ok(summary) => summary.title,
            Err(error) => {
                tracing::debug!(
                    target = "ultimate_downloader",
                    path = %path.display(),
                    %error,
                    "unable to extract tags while tidying playlist output"
                );
                None
            }
        };

        if let Some((base, extension)) =
            compute_name_parts(job, &file_name, preferred_title.as_deref())
        {
            let _ = rename_with_conflict_resolution(&path, &base, extension.as_deref()).await;
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct ProgressEvent {
    status: String,
    percent: Option<f32>,
    speed: Option<u64>,
    eta: Option<u64>,
}

async fn run_download(
    app: &AppHandle,
    app_state: &AppState,
    job_id: &str,
    job: &DownloadJob,
    request: DownloadRequest,
) -> Result<DownloadOutcome, DownloadFlowError> {
    let yt_dlp_path = media::binary_path(app, BinaryKind::YtDlp)
        .ok_or_else(|| DownloadFlowError::Failed(anyhow!("yt-dlp introuvable")))?;

    let ffmpeg_path = media::binary_path(app, BinaryKind::Ffmpeg);
    let output_dir = job
        .folder_path
        .as_ref()
        .map(PathBuf::from)
        .or_else(|| request.output_dir.clone())
        .unwrap_or_else(|| media::default_output_dir(job.target.as_str()));

    tokio::fs::create_dir_all(&output_dir)
        .await
        .map_err(|err| DownloadFlowError::Failed(err.into()))?;

    let playlist_total = job.playlist_total.unwrap_or(0);
    let mut playlist_completed = job.playlist_completed.unwrap_or(0);
    let is_playlist = playlist_total > 0;

    let name_template = if is_playlist {
        format!("{}__%(playlist_index)s__%(title)s", job_id)
    } else {
        format!("{}__%(title)s", job_id)
    };

    let output_template_path = output_dir.join(format!("{}.%(ext)s", name_template));
    let output_template = output_template_path.to_string_lossy().into_owned();

    const PROGRESS_TEMPLATE: &str = r#"{"status":"%(progress.status)s","downloaded":%(progress.downloaded_bytes)s,"total":%(progress.total_bytes)s,"speed":%(progress.speed)s,"eta":%(progress.eta)s}"#;

    let mut command = TokioCommand::new(&yt_dlp_path);
    command
        .arg("--newline")
        .arg("--ignore-config")
        .arg("--no-warnings")
        .arg("--no-simulate")
        .arg("--progress-template")
        .arg(PROGRESS_TEMPLATE)
        .arg("--output")
        .arg(&output_template)
        .arg("--continue")
        .arg("--force-overwrites");

    if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
        command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
    }

    if !is_playlist {
        command.arg("--no-playlist");
    }

    if let Some(ref path) = ffmpeg_path {
        command.arg("--ffmpeg-location").arg(path);
    }

    if let Some(selector) = request.format_selector.as_deref() {
        command.arg("-f").arg(selector);
    } else if matches!(job.target, TargetKind::Video) {
        command.arg("-f").arg("bv*+ba/b");
    }

    match job.target {
        TargetKind::Audio => {
            command.arg("-x");

            let mut embed_thumbnail = false;

            if let Some(fmt) = request.audio_format.as_deref() {
                command
                    .arg("--audio-format")
                    .arg(fmt)
                    .arg("--audio-quality")
                    .arg("0");

                let normalized_value = fmt.trim().to_ascii_lowercase();
                let normalized = match normalized_value.as_str() {
                    "aac" => "m4a",
                    other => other,
                };

                embed_thumbnail = matches!(
                    normalized,
                    "mp3" | "m4a" | "mkv" | "mka" | "ogg" | "opus" | "flac"
                );
            }

            if embed_thumbnail {
                command.arg("--embed-thumbnail");
            }

            command.arg("--add-metadata");
        }
        TargetKind::Video => {
            let mut merge_format: Option<String> = None;

            if let Some(fmt) = request.video_format.as_deref() {
                if !fmt.eq_ignore_ascii_case("auto") {
                    let normalized = fmt.trim().to_ascii_lowercase();
                    merge_format = Some(normalized);
                    command.arg("--merge-output-format").arg(fmt);
                }
            } else if request.format_selector.is_none() {
                merge_format = Some("mp4".into());
                command.arg("--merge-output-format").arg("mp4");
            }

            let supports_embed = merge_format
                .as_deref()
                .map(|fmt| matches!(fmt, "mp4" | "m4v" | "mov" | "mkv" | "mka" | "webm"))
                .unwrap_or(true);

            if supports_embed {
                command.arg("--embed-thumbnail");
            } else {
                command.arg("--write-thumbnail");
            }

            command.arg("--add-metadata");
        }
    }

    if let Some(items) = request.playlist_items.as_deref() {
        if !items.is_empty() {
            command.arg("--playlist-items").arg(items);
        }
    }

    command.arg(&request.url);
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());

    tracing::debug!(
        target = "ultimate_downloader",
        job_id = %job_id,
        yt_dlp = %yt_dlp_path.display(),
        ffmpeg = ffmpeg_path
            .as_ref()
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "<none>".into()),
        "launching yt-dlp"
    );

    let mut child = command
        .spawn()
        .map_err(|err| DownloadFlowError::Failed(err.into()))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| DownloadFlowError::Failed(anyhow!("yt-dlp stdout indisponible")))?;
    let mut stdout_reader = BufReader::new(stdout);
    let mut stdout_buffer = Vec::new();

    let stderr_buffer = Arc::new(Mutex::new(Vec::new()));
    if let Some(stderr) = child.stderr.take() {
        let buffer = stderr_buffer.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr);
            let mut chunk = Vec::new();
            loop {
                chunk.clear();
                match reader.read_until(b'\n', &mut chunk).await {
                    Ok(0) => break,
                    Ok(_) => {
                        let mut buf = buffer.lock().await;
                        buf.extend_from_slice(&chunk);
                    }
                    Err(_) => break,
                }
            }
        });
    }

    loop {
        stdout_buffer.clear();
        let bytes_read = stdout_reader
            .read_until(b'\n', &mut stdout_buffer)
            .await
            .map_err(|err| DownloadFlowError::Failed(err.into()))?;
        if bytes_read == 0 {
            break;
        }
        let line_cow = String::from_utf8_lossy(&stdout_buffer);
        let line = line_cow.trim_end_matches(|c| c == '\r' || c == '\n');
        if line.is_empty() {
            continue;
        }

        if is_playlist {
            if let Some((current, total)) = parse_playlist_item_line(&line) {
                if total > 0 {
                    let completed = current.saturating_sub(1) as u32;
                    if completed > playlist_completed && completed <= playlist_total {
                        playlist_completed = completed;
                        if let Ok(Some(master_job)) = app_state.update_playlist_progress(
                            job_id,
                            playlist_completed,
                            playlist_total,
                        ) {
                            emit_job_event(app, &master_job);
                        }
                    }
                }
            } else if line.contains("Finished downloading playlist") {
                playlist_completed = playlist_total;
                if playlist_total > 0 {
                    if let Ok(Some(master_job)) = app_state.update_playlist_progress(
                        job_id,
                        playlist_completed,
                        playlist_total,
                    ) {
                        emit_job_event(app, &master_job);
                    }
                }
            }
        }

        if let Some(event) = parse_progress_line(line) {
            if event.status == "downloading" {
                if let Ok(Some(job)) = app_state.update_job_state(job_id, JobState::Downloading) {
                    emit_job_event(app, &job);
                }

                if let Some(percent) = event.percent {
                    if let Ok(Some(job)) =
                        app_state.update_job_progress(job_id, percent, event.speed, event.eta)
                    {
                        emit_job_event(app, &job);
                    }
                }
            } else if event.status == "finished" {
                if let Ok(Some(job)) = app_state.update_job_state(job_id, JobState::Postproc) {
                    emit_job_event(app, &job);
                }
            }
        }

        match observe_control(app_state, job_id).await {
            ControlFlow::Continue => {}
            ControlFlow::Pause => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(DownloadFlowError::Paused);
            }
            ControlFlow::Cancel(code) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(DownloadFlowError::Cancelled(code));
            }
        }
    }

    match observe_control(app_state, job_id).await {
        ControlFlow::Continue => {}
        ControlFlow::Pause => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(DownloadFlowError::Paused);
        }
        ControlFlow::Cancel(code) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(DownloadFlowError::Cancelled(code));
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|err| DownloadFlowError::Failed(err.into()))?;

    if !status.success() {
        let stderr_message = {
            let buffer = stderr_buffer.lock().await;
            String::from_utf8_lossy(&buffer).trim().to_string()
        };
        return Err(DownloadFlowError::Failed(anyhow!(
            "yt-dlp exited with {:?}: {}",
            status.code(),
            stderr_message
        )));
    }

    if is_playlist && playlist_total > 0 && playlist_completed < playlist_total {
        playlist_completed = playlist_total;
        if let Ok(Some(master_job)) =
            app_state.update_playlist_progress(job_id, playlist_completed, playlist_total)
        {
            emit_job_event(app, &master_job);
        }
    }

    if is_playlist {
        let _ = harvest_job_sidecar_thumbnails(&output_dir, job_id).await;
        if let Err(err) = tidy_playlist_outputs(app, &output_dir, job).await {
            tracing::warn!(
                target = "ultimate_downloader",
                job_id = %job_id,
                error = %err,
                "playlist cleanup failed"
            );
        }
        Ok(DownloadOutcome {
            output_path: None,
            duration_sec: job.duration_sec,
            size_bytes: None,
            inferred_title: None,
            inferred_artist: None,
            artwork_data_url: None,
        })
    } else {
        let output_path = media::discover_downloaded_file(&output_dir, job_id)
            .await
            .map_err(|err| DownloadFlowError::Failed(err.into()))?;

        let output_path = match output_path {
            Some(path) => path,
            None => {
                return Err(DownloadFlowError::Failed(anyhow!(
                    "fichier final introuvable dans {}",
                    output_dir.display()
                )));
            }
        };

        let original_name = output_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_string();

        let tag_summary = match media::extract_media_tag_summary(app, &output_path).await {
            Ok(summary) => Some(summary),
            Err(error) => {
                tracing::debug!(
                    target = "ultimate_downloader",
                    job_id = %job_id,
                    path = %output_path.display(),
                    %error,
                    "unable to extract media tags"
                );
                None
            }
        };

        let (meta_title, meta_artist, meta_cover, meta_duration) =
            if let Some(summary) = tag_summary.as_ref() {
                (
                    summary.title.clone(),
                    summary.artist.clone(),
                    summary.cover_data_url.clone(),
                    summary.duration_sec,
                )
            } else {
                (None, None, None, None)
            };

        let final_path = if let Some((base, extension)) =
            compute_name_parts(job, &original_name, meta_title.as_deref())
        {
            rename_with_conflict_resolution(&output_path, &base, extension.as_deref()).await
        } else {
            output_path.clone()
        };

        let size_bytes = tokio::fs::metadata(&final_path)
            .await
            .map(|meta| meta.len())
            .ok();

        let sidecar_cover = harvest_job_sidecar_thumbnails(&output_dir, job_id).await;
        let mut artwork_data = meta_cover.or(sidecar_cover);

        if artwork_data.is_none() && matches!(job.target, TargetKind::Video) {
            if let Some(ref ffmpeg) = ffmpeg_path {
                if let Some(fallback) =
                    capture_video_thumbnail(ffmpeg, &final_path, &output_dir, job_id).await
                {
                    artwork_data = Some(fallback);
                }
            }
        }

        cleanup_job_residuals(&output_dir, job_id, &final_path).await;

        Ok(DownloadOutcome {
            output_path: Some(normalize_path(&final_path)),
            duration_sec: meta_duration.or(job.duration_sec),
            size_bytes,
            inferred_title: meta_title,
            inferred_artist: meta_artist,
            artwork_data_url: artwork_data,
        })
    }
}

fn parse_progress_line(line: &str) -> Option<ProgressEvent> {
    let value: Value = serde_json::from_str(line).ok()?;
    let status = value.get("status")?.as_str()?.to_string();
    let downloaded = value.get("downloaded").and_then(value_to_f64);
    let total = value.get("total").and_then(value_to_f64);
    let speed = value.get("speed").and_then(value_to_f64);
    let eta = value.get("eta").and_then(value_to_f64);

    let percent = match (downloaded, total) {
        (Some(d), Some(t)) if t > 0.0 => Some(((d / t) * 100.0) as f32),
        _ => None,
    };

    Some(ProgressEvent {
        status,
        percent,
        speed: speed.map(|value| value as u64),
        eta: eta.map(|value| value as u64),
    })
}

fn value_to_f64(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.parse::<f64>().ok(),
        _ => None,
    }
}

fn parse_playlist_item_line(line: &str) -> Option<(u32, u32)> {
    const MARKER: &str = "Downloading item ";
    let start = line.find(MARKER)?;
    let remainder = &line[start + MARKER.len()..];
    let of_idx = remainder.find(" of ")?;
    let current_str = remainder[..of_idx].trim();
    let current = current_str.parse::<u32>().ok()?;
    let after_of = &remainder[of_idx + 4..];
    let mut total_digits = String::new();
    for ch in after_of.chars() {
        if ch.is_ascii_digit() {
            total_digits.push(ch);
        } else {
            break;
        }
    }
    if total_digits.is_empty() {
        return None;
    }
    let total = total_digits.parse::<u32>().ok()?;
    Some((current, total))
}

enum ControlFlow {
    Continue,
    Pause,
    Cancel(JobError),
}

async fn observe_control(state: &AppState, job_id: &str) -> ControlFlow {
    match state.get_job(job_id) {
        Some(job) => {
            if matches!(job.state, JobState::Paused) {
                return ControlFlow::Pause;
            }
            if matches!(job.state, JobState::Error) {
                if let Some(error_code) = job.error.clone() {
                    return ControlFlow::Cancel(error_code);
                }
            }
            ControlFlow::Continue
        }
        None => ControlFlow::Cancel(JobError::Interrupted),
    }
}
// -----------------------------------------------------------------------------
// Simulation fallback (legacy behaviour)
// -----------------------------------------------------------------------------

fn should_stop(state: &AppState, job_id: &str) -> bool {
    match state.get_job(job_id) {
        Some(job) => matches!(job.state, JobState::Done | JobState::Error) || job.error.is_some(),
        None => true,
    }
}

async fn is_paused(state: &AppState, job_id: &str) -> bool {
    if let Some(job) = state.get_job(job_id) {
        if matches!(job.state, JobState::Paused) {
            sleep(Duration::from_millis(400)).await;
            return true;
        }
    }
    false
}

// TODO: replace simulation with real media::download pipeline once process supervision is wired.
pub fn spawn_simulated_download(app: AppHandle, job_id: String) {
    tauri::async_runtime::spawn(async move {
        let state_handle = app.state::<AppState>();
        let app_state = state_handle.clone();
        drop(state_handle);

        set_state_and_emit(&app, &app_state, &job_id, JobState::Probing);

        sleep(Duration::from_millis(500)).await;

        set_state_and_emit(&app, &app_state, &job_id, JobState::Downloading);

        let mut progress = 5.0f32;
        while progress < 95.0 {
            sleep(Duration::from_millis(600)).await;
            if should_stop(&app_state, &job_id) {
                return;
            }
            if is_paused(&app_state, &job_id).await {
                continue;
            }
            if let Ok(Some(job)) =
                app_state.update_job_progress(&job_id, progress, Some(280_000), Some(12))
            {
                emit_job_event(&app, &job);
            }
            progress += 18.5;
        }

        if should_stop(&app_state, &job_id) {
            return;
        }

        set_state_and_emit(&app, &app_state, &job_id, JobState::Postproc);

        sleep(Duration::from_millis(600)).await;

        if should_stop(&app_state, &job_id) {
            return;
        }

        if let Ok(Some(job)) = app_state.update_job_progress(&job_id, 100.0, None, Some(0)) {
            emit_job_event(&app, &job);
        }
    });
}

fn set_state_and_emit(app: &AppHandle, state: &AppState, job_id: &str, target_state: JobState) {
    match state.update_job_state(job_id, target_state) {
        Ok(Some(job)) => emit_job_event(app, &job),
        Ok(None) => (),
        Err(error) => {
            tracing::warn!(target = "ultimate_downloader", %error, "failed to update job state")
        }
    }
}
