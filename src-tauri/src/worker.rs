use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::time::sleep;

use crate::media::{self, BinaryKind, DownloadOutcome, DownloadRequest, YOUTUBE_EXTRACTOR_ARGS};
use crate::path_utils::normalize_path;
use crate::process::configure_background_tokio_command;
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

// One IPC event and one React update for a library operation, even when
// thousands of entries are associated, unlinked or removed together.
pub fn emit_job_batch(app: &AppHandle, jobs: Vec<DownloadJob>, removed: bool) {
    #[derive(Clone, Serialize)]
    struct QueueBatch {
        jobs: Vec<DownloadJob>,
        removed: bool,
    }
    if !jobs.is_empty() {
        if let Err(error) = app.emit(QUEUE_EVENT, QueueBatch { jobs, removed }) {
            tracing::warn!(target = "kava", %error, "failed to emit queue batch");
        }
    }
}

fn emit_payload(app: &AppHandle, payload: QueueEventPayload) {
    if let Err(error) = app.emit(QUEUE_EVENT, payload) {
        tracing::warn!(target = "kava", %error, "failed to emit queue event");
    }
}

// Keep personal restrictions and machine-specific errors out of the public
// service indicator. A transfer only reports a warning after retries finish.
fn service_incident(message: &str) -> bool {
    let local = [
        "private",
        "removed",
        "deleted",
        "copyright",
        "blocked",
        "region",
        "country",
        "http error 4",
        "member",
        "age-restricted",
        "cookie",
        "premium",
        "login",
        "account",
        "proxy",
        "georestricted",
    ];
    let incident = [
        "http error 500",
        "http error 502",
        "http error 503",
        "http error 504",
        "internal server error",
        "unable to extract",
        "extractor error",
        "service unavailable",
        "service temporarily unavailable",
    ];
    !local.iter().any(|token| message.contains(token))
        && incident.iter().any(|token| message.contains(token))
}

fn classify_failure(message: &str) -> JobError {
    let text = message.to_ascii_lowercase();
    if text.contains("playlist_incomplete") {
        JobError::PlaylistIncomplete
    } else if text.contains("ffmpeg_blocked") {
        JobError::FfmpegBlocked
    } else if text.contains("ffprobe") {
        JobError::FfprobeMissing
    } else if text.contains("ffmpeg not found") || text.contains("ffmpeg_missing") {
        JobError::FfmpegMissing
    } else if text.contains("yt-dlp introuvable") {
        JobError::YtdlpMissing
    } else if text.contains("http error 403")
        || text.contains("403 forbidden")
        || text.contains("forbidden")
    {
        JobError::SourceRefused
    } else if text.contains("requested format is not available") {
        JobError::FormatUnavailable
    } else if text.contains("sign in")
        || text.contains("login required")
        || text.contains("401 unauthorized")
    {
        JobError::AuthRequired
    } else if text.contains("no space left") || text.contains("os error 112") {
        JobError::DiskFull
    } else if text.contains("permission denied") || text.contains("os error 5)") {
        JobError::PermissionDenied
    } else if text.contains("postprocessing:") {
        JobError::PostprocessingFailed
    } else if text.contains("timed out") || text.contains("network") || text.contains("connection")
    {
        JobError::NetworkError
    } else if text.contains("invalid url") {
        JobError::PathInvalid
    } else if service_incident(&text) {
        JobError::ServiceUnavailable
    } else {
        JobError::YtdlpError
    }
}

async fn require_audio_tools(ffmpeg: Option<&Path>) -> Result<()> {
    let ffmpeg = ffmpeg.ok_or_else(|| anyhow!("FFMPEG_MISSING"))?;
    let probe = ffmpeg.with_file_name(BinaryKind::Ffprobe.filename());
    let (ffmpeg_version, probe_version) = tokio::join!(
        media::extract_version(ffmpeg, BinaryKind::Ffmpeg),
        media::extract_version(&probe, BinaryKind::Ffprobe),
    );
    if ffmpeg_version.is_none() {
        return Err(anyhow!("FFMPEG_BLOCKED"));
    }
    if probe_version.is_none() {
        return Err(anyhow!("FFPROBE_MISSING"));
    }
    Ok(())
}

pub fn start_available(app: &AppHandle) {
    let state = app.state::<AppState>();
    while let Some(id) = state.reserve_download() {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            run_worker(handle.clone(), id.clone()).await;
            handle.state::<AppState>().release_download(&id);
            start_available(&handle);
        });
    }
}

async fn run_worker(app: AppHandle, job_id: String) {
    if cfg!(debug_assertions) && use_simulation() {
        run_simulated_download(app, job_id).await;
        return;
    }
    let app_state = app.state::<AppState>();

    tracing::debug!(
        target = "kava",
        job_id = %job_id,
        "download worker started"
    );

    let mut attempt: u8 = 0;

    loop {
        attempt += 1;

        let job = match app_state.modify_job_if(
            &job_id,
            |state| {
                if attempt == 1 {
                    matches!(state, JobState::Queued)
                } else {
                    state.running()
                }
            },
            |job| {
                job.state = JobState::Probing;
                // A resumed download may already have a partial file on disk.
                job.rate_bps = None;
                job.eta_sec = None;
                job.error = None;
                job.updated_at = crate::db::utc_now_string();
            },
        ) {
            Ok(Some(job)) => {
                emit_job_event(&app, &job);
                job
            }
            Ok(None) => {
                return;
            }
            Err(error) => {
                tracing::error!(
                    target = "kava",
                    job_id = %job_id,
                    %error,
                    "failed to prepare job for download attempt"
                );
                if let Some(job) = app_state.fail_unpersisted_job(&job_id) {
                    emit_job_event(&app, &job);
                }
                return;
            }
        };

        let audio_format = job.audio_fmt.as_ref().map(|fmt| fmt.as_str().to_string());
        let video_format = job.video_fmt.as_ref().map(|fmt| fmt.as_str().to_string());
        let format_selector = job.fmt.clone();

        let prefs = app_state.preferences().ok().flatten();
        let output_dir = prefs
            .and_then(|p| match job.target {
                TargetKind::Audio => p.audio_dir,
                TargetKind::Video => p.video_dir,
            })
            .filter(|dir| !dir.trim().is_empty())
            .map(PathBuf::from);
        let request = DownloadRequest {
            url: job.webpage_url.as_deref().unwrap_or(&job.url).to_string(),
            audio_format,
            video_format,
            format_selector: format_selector.clone(),
            output_dir,
            playlist_items: job.playlist_items.clone(),
        };

        match run_download(&app, &app_state, &job_id, &job, request).await {
            Ok(outcome) => {
                tracing::debug!(
                    target = "kava",
                    job_id = %job_id,
                    attempt,
                    output_path = ?outcome.output_path,
                    size_bytes = ?outcome.size_bytes,
                    "download completed"
                );
                match app_state.modify_job_if(&job_id, JobState::running, |job| {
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
                    if let Some(ref artwork) = outcome.artwork_path {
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
                                target = "kava",
                                job_id = %job_id,
                                %error,
                                "failed to persist completed job metadata"
                            );
                        }
                    }
                    Ok(None) => {
                        tracing::warn!(
                            target = "kava",
                            job_id = %job_id,
                            "job missing while finalizing download"
                        );
                    }
                    Err(error) => {
                        tracing::error!(
                            target = "kava",
                            job_id = %job_id,
                            %error,
                            "failed to finalize download"
                        );
                        if let Some(job) = app_state.fail_unpersisted_job(&job_id) {
                            emit_job_event(&app, &job);
                        }
                    }
                }

                // TODO: decrement freemium quota ici.
                break;
            }
            Err(DownloadFlowError::Paused) => {
                tracing::debug!(
                    target = "kava",
                    job_id = %job_id,
                    attempt,
                    "download paused by user"
                );
                break;
            }
            Err(DownloadFlowError::Cancelled(_code)) => {
                tracing::debug!(
                    target = "kava",
                    job_id = %job_id,
                    attempt,
                    "download cancelled"
                );
                break;
            }
            Err(DownloadFlowError::Failed(error)) => {
                let code = classify_failure(&error.to_string());
                if attempt < MAX_DOWNLOAD_ATTEMPTS
                    && matches!(
                        code,
                        JobError::NetworkError
                            | JobError::YtdlpError
                            | JobError::SourceRefused
                            | JobError::ServiceUnavailable
                    )
                {
                    tracing::warn!(
                        target = "kava",
                        job_id = %job_id,
                        error = code.as_str(),
                        attempt,
                        max_attempts = MAX_DOWNLOAD_ATTEMPTS,
                        "download attempt failed, retrying after delay"
                    );
                    sleep(Duration::from_secs(RETRY_DELAY_SECONDS)).await;

                    continue;
                } else {
                    tracing::warn!(
                        target = "kava",
                        job_id = %job_id,
                        error = code.as_str(),
                        attempt,
                        "download worker failed after retries"
                    );
                    match app_state.modify_job_if(&job_id, JobState::running, |job| {
                        job.state = JobState::Error;
                        job.error = Some(code);
                        job.rate_bps = None;
                        job.eta_sec = None;
                    }) {
                        Ok(Some(job)) => emit_job_event(&app, &job),
                        Ok(None) => {}
                        Err(_) => {
                            if let Some(job) = app_state.fail_unpersisted_job(&job_id) {
                                emit_job_event(&app, &job);
                            }
                        }
                    }
                    break;
                }
            }
        }
    }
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
        match crate::path_utils::move_no_replace(current_path, &target_path).await {
            Ok(_) => return target_path,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                attempt += 1;
                if attempt > 100 {
                    tracing::warn!(target = "kava", "rename aborted after too many collisions");
                    break;
                }
                continue;
            }
            Err(err) => {
                tracing::warn!(
                    target = "kava",
                    error = %err,
                    "rename failed"
                );
                break;
            }
        }
    }

    current_path.to_path_buf()
}

type Sidecars = std::collections::HashMap<std::ffi::OsString, Vec<(u8, PathBuf)>>;

async fn job_sidecars(output_dir: &Path, job_id: &str) -> Sidecars {
    let mut files = Sidecars::new();
    let Ok(mut entries) = tokio::fs::read_dir(output_dir).await else {
        return files;
    };
    let prefix = format!("{job_id}__");
    while let Ok(Some(entry)) = entries.next_entry().await {
        if !entry.file_name().to_string_lossy().starts_with(&prefix) {
            continue;
        }
        let file = entry.path();
        let priority = match file
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => 0,
            "jpg" | "jpeg" => 1,
            "webp" => 2,
            "avif" => 3,
            "bmp" => 4,
            "gif" => 5,
            _ => continue,
        };
        if let Some(stem) = file.file_stem() {
            if entry.file_type().await.is_ok_and(|kind| kind.is_file()) {
                files
                    .entry(stem.to_owned())
                    .or_default()
                    .push((priority, file));
            }
        }
    }
    files
}

async fn save_sidecar(
    files: &mut Sidecars,
    original: &Path,
    owner: Option<&Path>,
) -> Option<String> {
    // The stem contains the job ID and playlist index, even for identical titles.
    let mut variants = files.remove(original.file_stem()?)?;
    variants.sort_by_key(|(priority, _)| *priority);
    let mut cache = None;
    for (_, path) in &variants {
        cache = crate::artwork::store_file(path, owner).await;
        if cache.is_some() {
            break;
        }
    }
    if cache.is_some() {
        for (_, path) in variants {
            if let Err(error) = tokio::fs::remove_file(&path).await {
                tracing::debug!(target = "kava", %error, "failed to remove temporary picture");
            }
        }
    }
    cache
}

async fn cleanup_job_residuals(output_dir: &Path, job_id: &str, preserve: &Path) {
    let mut entries = match tokio::fs::read_dir(output_dir).await {
        Ok(entries) => entries,
        Err(error) => {
            tracing::debug!(
                target = "kava",
                dir = %output_dir.display(),
                %error,
                "unable to scan directory for residual files"
            );
            return;
        }
    };

    let prefix = format!("{}__", job_id);

    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(&prefix)
            || ![".part", ".ytdl", ".tmp", ".temp"]
                .iter()
                .any(|ext| name.ends_with(ext))
        {
            continue;
        }
        let path = entry.path();
        if path == preserve || !entry.file_type().await.is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        if let Err(error) = tokio::fs::remove_file(&path).await {
            tracing::debug!(
                target = "kava",
                path = %path.display(),
                %error,
                "failed to remove residual file"
            );
        }
    }
}

async fn tidy_playlist_outputs(
    app: &AppHandle,
    files: Vec<PathBuf>,
    job: &DownloadJob,
    mut sidecars: Sidecars,
) -> anyhow::Result<()> {
    for path in files {
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let preferred_title = match media::extract_media_tag_summary(app, &path).await {
            Ok(summary) => summary.title,
            Err(error) => {
                tracing::debug!(
                    target = "kava",
                    path = %path.display(),
                    %error,
                    "unable to extract tags while tidying playlist output"
                );
                None
            }
        };

        let final_path = if let Some((base, extension)) =
            compute_name_parts(job, file_name, preferred_title.as_deref())
        {
            rename_with_conflict_resolution(&path, &base, extension.as_deref()).await
        } else {
            path.clone()
        };
        save_sidecar(&mut sidecars, &path, Some(&final_path)).await;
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
    if matches!(job.target, TargetKind::Audio) {
        require_audio_tools(ffmpeg_path.as_deref())
            .await
            .map_err(DownloadFlowError::Failed)?;
    }
    let url = crate::commands::download_url(&request.url, job.playlist_total.unwrap_or(0) == 0)
        .map_err(|e| DownloadFlowError::Failed(anyhow!(e)))?;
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
    let mut files = Vec::new();
    let mut reported = std::collections::HashSet::new();
    let is_playlist = playlist_total > 0;

    let name_template = if is_playlist {
        format!("{}__%(playlist_index)s__%(title)s", job_id)
    } else {
        format!("{}__%(title)s", job_id)
    };

    let output_template_path = PathBuf::from(output_dir.to_string_lossy().replace('%', "%%"))
        .join(format!("{}.%(ext)s", name_template));
    let output_template = output_template_path.to_string_lossy().into_owned();

    // Quoting numeric fields keeps yt-dlp's "NA" for unknown length/speed valid JSON.
    const PROGRESS_TEMPLATE: &str = r#"{"status":"%(progress.status)s","downloaded":"%(progress.downloaded_bytes)s","total":"%(progress.total_bytes,progress.total_bytes_estimate)s","speed":"%(progress.speed)s","eta":"%(progress.eta)s"}"#;

    let mut command = TokioCommand::new(&yt_dlp_path);
    configure_background_tokio_command(&mut command);
    command
        .arg("--newline")
        .arg("--ignore-config")
        .arg("--no-warnings")
        .arg("--no-simulate")
        .arg("--no-plugin-dirs")
        .args(["--socket-timeout", "20", "--progress-delta", "0.25"])
        .kill_on_drop(true)
        .args([
            "--encoding",
            "utf-8",
            "--progress",
            "--print",
            "after_move:KAVA_FILE:%(filepath)j",
        ])
        .arg("--progress-template")
        .arg(PROGRESS_TEMPLATE)
        .arg("--output")
        .arg(&output_template)
        .arg("--continue")
        .arg("--no-force-overwrites");

    if !YOUTUBE_EXTRACTOR_ARGS.is_empty() {
        command.arg("--extractor-args").arg(YOUTUBE_EXTRACTOR_ARGS);
    }

    if !is_playlist {
        command.arg("--no-playlist");
    }

    if let Some(ref path) = ffmpeg_path {
        command.arg("--ffmpeg-location").arg(path);
    }

    if request.audio_format.as_deref() == Some("mp3") {
        // An old format ID from analysis can expire. Test the stream before extracting.
        command.args(["--check-formats", "-f"]);
        let chosen = request
            .format_selector
            .as_deref()
            .filter(|value| !value.is_empty());
        let selector = match chosen {
            Some(v) if !v.ends_with("bestaudio/best") => format!("{v}/bestaudio/best"),
            _ => chosen.unwrap_or("bestaudio/best").to_owned(),
        };
        command.arg(selector);
    } else if let Some(selector) = request.format_selector.as_deref() {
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
                    .arg(match fmt {
                        "aac" => "m4a",
                        "ogg" => "vorbis",
                        other => other,
                    })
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
            } else {
                command.args(["--write-thumbnail", "--no-write-playlist-metafiles"]);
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
                .map(|fmt| matches!(fmt, "mp4" | "m4v" | "mov" | "mkv" | "mka"))
                .unwrap_or(true);

            if supports_embed {
                command.arg("--embed-thumbnail");
            } else {
                command.args(["--write-thumbnail", "--no-write-playlist-metafiles"]);
            }

            command.arg("--add-metadata");
        }
    }

    if let Some(items) = request.playlist_items.as_deref() {
        if !items.is_empty() {
            command.arg("--playlist-items").arg(items);
        }
    }

    command.arg("--").arg(&url);
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());

    tracing::debug!(
        target = "kava",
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

    #[cfg(windows)]
    let _process_tree = crate::process::supervise(&child).map_err(DownloadFlowError::Failed)?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| DownloadFlowError::Failed(anyhow!("yt-dlp stdout indisponible")))?;
    let mut stdout_reader = BufReader::new(stdout);
    let mut stdout_buffer = Vec::new();

    let mut stderr = child.stderr.take().expect("stderr is piped");
    let stderr_task = tokio::spawn(async move {
        let mut tail = Vec::new();
        let mut chunk = [0_u8; 4096];
        while let Ok(n) = stderr.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&chunk[..n]);
            if tail.len() > 16384 {
                tail.drain(..tail.len() - 16384);
            }
        }
        tail
    });

    let mut control = tokio::time::interval(Duration::from_millis(200));
    control.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        // read_until appends to the same buffer if the control tick wins the select.
        const MAX_LINE: usize = 128 * 1024;
        if stdout_buffer.len() >= MAX_LINE {
            return Err(DownloadFlowError::Failed(anyhow!("yt-dlp output limit")));
        }
        let mut limited = (&mut stdout_reader).take((MAX_LINE - stdout_buffer.len()) as u64);
        let bytes_read = tokio::select! {
            _ = control.tick() => {
                check_control(app_state, job_id)?;
                continue;
            }
            result = limited.read_until(b'\n', &mut stdout_buffer) =>
                result.map_err(|err| DownloadFlowError::Failed(err.into()))?
        };
        if bytes_read == 0 {
            break;
        }
        check_control(app_state, job_id)?;
        let line_cow = String::from_utf8_lossy(&stdout_buffer);
        let line = line_cow.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            stdout_buffer.clear();
            continue;
        }

        if let Some(json) = line.strip_prefix("KAVA_FILE:") {
            if let Some(path) =
                media::completed_output(&output_dir, job_id, request.audio_format.as_deref(), json)
                    .await
            {
                if reported.insert(path.clone()) {
                    files.push(path);
                    if is_playlist {
                        if let Ok(Some(updated)) = app_state.update_playlist_progress(
                            job_id,
                            files.len() as u32,
                            playlist_total,
                        ) {
                            emit_job_event(app, &updated);
                        }
                    }
                }
            }
        }

        if let Some(event) = parse_progress_line(line) {
            if event.status == "downloading" {
                if let Ok(Some(job)) = app_state.update_job_progress(
                    job_id,
                    overall_progress(files.len(), playlist_total, event.percent),
                    event.speed,
                    event.eta,
                ) {
                    emit_job_event(app, &job);
                }
            } else if event.status == "finished" {
                if let Ok(Some(job)) = app_state.update_job_state(job_id, JobState::Postproc) {
                    emit_job_event(app, &job);
                }
            }
        }

        stdout_buffer.clear();
    }

    check_control(app_state, job_id)?;
    let status = child
        .wait()
        .await
        .map_err(|err| DownloadFlowError::Failed(err.into()))?;

    check_control(app_state, job_id)?;
    if !status.success() {
        let buffer = stderr_task.await.unwrap_or_default();
        let stderr_message = String::from_utf8_lossy(&buffer);
        return Err(DownloadFlowError::Failed(anyhow!(
            "yt-dlp exited with {:?}: {}",
            status.code(),
            stderr_message
        )));
    }

    // Keep the job prefix until every selected file exists. A retry can
    // then reuse existing partial results instead of producing duplicates.
    if is_playlist && files.len() != playlist_total as usize {
        return Err(DownloadFlowError::Failed(anyhow!("PLAYLIST_INCOMPLETE")));
    }
    if files.is_empty() {
        return Err(DownloadFlowError::Failed(anyhow!(
            "Postprocessing: fichier final introuvable"
        )));
    }
    check_control(app_state, job_id)?;

    if is_playlist {
        let sidecars = job_sidecars(&output_dir, job_id).await;
        if let Err(err) = tidy_playlist_outputs(app, files, job, sidecars).await {
            tracing::warn!(
                target = "kava",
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
            artwork_path: None,
        })
    } else {
        let output_path = files.into_iter().next();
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
                    target = "kava",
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
                    summary.cover_path.clone(),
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

        let sidecar_cover = save_sidecar(
            &mut job_sidecars(&output_dir, job_id).await,
            &output_path,
            None,
        )
        .await;
        let mut artwork_data = meta_cover.or(sidecar_cover);

        if artwork_data.is_none() && matches!(job.target, TargetKind::Video) {
            if let Some(ref ffmpeg) = ffmpeg_path {
                if let Some(fallback) = crate::artwork::preview(ffmpeg, &final_path, true).await {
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
            artwork_path: artwork_data,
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

fn overall_progress(completed: usize, total: u32, percent: Option<f32>) -> f32 {
    let current = percent
        .filter(|n| n.is_finite())
        .unwrap_or_default()
        .clamp(0.0, 100.0);
    if total == 0 {
        return current;
    }
    ((completed as f32 * 100.0 + current) / total as f32).min(100.0)
}

fn check_control(state: &AppState, job_id: &str) -> Result<(), DownloadFlowError> {
    match state.job_state(job_id) {
        Some(status) if status.running() => Ok(()),
        Some(JobState::Paused | JobState::Queued) => Err(DownloadFlowError::Paused),
        _ => Err(DownloadFlowError::Cancelled(JobError::Interrupted)),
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

async fn run_simulated_download(app: AppHandle, job_id: String) {
    let app_state = app.state::<AppState>();

    if !matches!(app_state.job_state(&job_id), Some(JobState::Queued)) {
        return;
    }
    set_state_and_emit(&app, &app_state, &job_id, JobState::Probing);

    sleep(Duration::from_millis(500)).await;

    set_state_and_emit(&app, &app_state, &job_id, JobState::Downloading);

    let mut progress = 5.0f32;
    while progress < 95.0 {
        sleep(Duration::from_millis(600)).await;
        if should_stop(&app_state, &job_id) {
            return;
        }
        if check_control(&app_state, &job_id).is_err() {
            return;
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

    let _ = app_state.update_job_progress(&job_id, 100.0, None, Some(0));
    set_state_and_emit(&app, &app_state, &job_id, JobState::Done);
}

fn set_state_and_emit(app: &AppHandle, state: &AppState, job_id: &str, target_state: JobState) {
    match state.update_job_state(job_id, target_state) {
        Ok(Some(job)) => emit_job_event(app, &job),
        Ok(None) => (),
        Err(error) => {
            tracing::warn!(target = "kava", %error, "failed to update job state")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn separate_playlist_thumbnails_follow_renamed_files() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        std::fs::write(dir.join("other__01__Live.jpg"), b"unrelated")?;
        for index in 1..=2 {
            let path = dir.join(format!("test__0{index}__Live.webm"));
            std::fs::write(&path, b"recording")?;
            std::fs::write(path.with_extension("png"), b"malformed")?;
            std::fs::write(path.with_extension("jpg"), [0xff, 0xd8, 0xff, index])?;
        }
        let mut sources = job_sidecars(dir, "test").await;
        assert_eq!(sources.len(), 2);
        for index in 1..=2 {
            let input = dir.join(format!("test__0{index}__Live.webm"));
            let output = rename_with_conflict_resolution(&input, "Live", Some("webm")).await;
            let stored = save_sidecar(&mut sources, &input, Some(&output)).await;
            let lookup = crate::artwork::preview(Path::new("should-not-run"), &output, true).await;
            assert_eq!(lookup, stored);
            assert_eq!(std::fs::read(lookup.unwrap())?, [0xff, 0xd8, 0xff, index]);
            assert!(!input.with_extension("jpg").exists());
        }
        assert!(dir.join("Live (2).webm").is_file());
        assert!(dir.join("other__01__Live.jpg").is_file());
        Ok(())
    }

    #[test]
    fn download_failures_are_distinct_and_persisted() {
        for (message, code) in [
            ("HTTP Error 403: Forbidden", "SOURCE_REFUSED"),
            ("ERROR: Postprocessing: ffmpeg not found", "FFMPEG_MISSING"),
            ("FFMPEG_BLOCKED", "FFMPEG_BLOCKED"),
            ("ffprobe unavailable", "FFPROBE_MISSING"),
            ("Requested format is not available", "FORMAT_UNAVAILABLE"),
            ("network timed out", "NETWORK_ERROR"),
            ("No space left on device", "DISK_FULL"),
            ("Sign in to confirm your age", "AUTH_REQUIRED"),
            ("Postprocessing: conversion failed", "POSTPROCESSING_FAILED"),
            ("PLAYLIST_INCOMPLETE", "PLAYLIST_INCOMPLETE"),
            ("HTTP Error 503: Service Unavailable", "SERVICE_UNAVAILABLE"),
            (
                "[clip 40302] Unable to extract video formats",
                "SERVICE_UNAVAILABLE",
            ),
            ("Private content: unable to extract metadata", "YTDLP_ERROR"),
            ("HTTP Error 404: Service unavailable", "YTDLP_ERROR"),
            ("unclassified", "YTDLP_ERROR"),
        ] {
            let error = classify_failure(message);
            assert_eq!(error.as_str(), code);
            assert_eq!(JobError::from_str(code).unwrap().as_str(), code);
            assert_eq!(serde_json::to_value(&error).unwrap(), code);
        }
    }

    #[test]
    fn progress_with_missing_fields_or_a_second_stream_is_safe() {
        let line =
            r#"{"status":"downloading","downloaded":"750","total":"1000","speed":"NA","eta":"NA"}"#;
        let event = parse_progress_line(line).unwrap();
        assert_eq!(event.percent, Some(75.0));
        assert_eq!(event.speed, None);
        assert_eq!(event.eta, None);
        let line = r#"{"status":"downloading","downloaded":1024,"total":0,"speed":1024,"eta":1}"#;
        assert_eq!(parse_progress_line(line).unwrap().percent, None);
        assert!(parse_progress_line("[download] Destination: file").is_none());
        assert_eq!(overall_progress(1, 4, Some(50.0)), 37.5);
        assert_eq!(overall_progress(2, 4, None), 50.0);
        assert_eq!(overall_progress(0, 0, Some(62.0)), 62.0);
    }

    #[tokio::test]
    async fn missing_ffmpeg_is_caught_before_downloading() {
        assert_eq!(
            require_audio_tools(None).await.unwrap_err().to_string(),
            "FFMPEG_MISSING"
        );
    }
}
