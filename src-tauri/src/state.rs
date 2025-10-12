use std::collections::VecDeque;
use std::sync::Arc;

use anyhow::{Context, Result};
use chrono::Utc;
use parking_lot::{Mutex, MutexGuard};
use serde::{Deserialize, Serialize};

use crate::{
    db::{utc_now_string, Database, FolderRecord, LibraryRecord, PlaylistRecord},
    player::PlayerController,
};

#[derive(Clone)]
pub struct AppState {
    inner: Arc<AppStateInner>,
}

struct AppStateInner {
    queue: Mutex<QueueState>,
    db: Database,
    player: Mutex<PlayerController>,
}

impl Default for AppState {
    fn default() -> Self {
        let db = Database::new().expect("failed to initialize database");
        let inner = AppStateInner {
            queue: Mutex::new(QueueState::default()),
            db,
            player: Mutex::new(PlayerController::new()),
        };
        Self {
            inner: Arc::new(inner),
        }
    }
}

impl AppState {
    pub fn enqueue_job(&self, mut job: DownloadJob) -> Result<()> {
        tracing::debug!(
            target = "ultimate_downloader",
            job_id = %job.id,
            "queueing job"
        );
        {
            let mut queue = self.queue_mut();
            job.created_at = utc_now_string();
            job.updated_at = job.created_at.clone();
            queue.jobs.push_back(job.clone());
        }

        self.inner
            .db
            .upsert_download(&job)
            .context("failed to persist download")?;

        tracing::debug!(
            target = "ultimate_downloader",
            job_id = %job.id,
            "job persisted"
        );

        Ok(())
    }

    pub fn update_job_state(&self, id: &str, state: JobState) -> Result<Option<DownloadJob>> {
        let state_clone = state.clone();
        let maybe_job = self.with_job(id, |job| {
            job.state = state_clone.clone();
        });

        if let Some(job) = maybe_job.as_ref() {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist state update")?;
        }

        Ok(maybe_job)
    }

    pub fn update_job_error(
        &self,
        id: &str,
        error: Option<JobError>,
    ) -> Result<Option<DownloadJob>> {
        let maybe_job = self.with_job(id, |job| {
            job.error = error.clone();
            if error.is_some() {
                job.state = JobState::Error;
            }
        });

        if let Some(job) = maybe_job.as_ref() {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist error update")?;
        }

        Ok(maybe_job)
    }

    pub fn update_job_progress(
        &self,
        id: &str,
        progress: f32,
        rate_bps: Option<u64>,
        eta_sec: Option<u64>,
    ) -> Result<Option<DownloadJob>> {
        let maybe_job = self.with_job(id, |job| {
            job.progress = progress.clamp(0.0, 100.0);
            job.rate_bps = rate_bps;
            job.eta_sec = eta_sec;
            let is_playlist = job.playlist_total.unwrap_or(0) > 0;
            if !is_playlist && progress >= 100.0 {
                job.state = JobState::Done;
            }
        });

        if let Some(job) = maybe_job.as_ref() {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist progress update")?;
        }

        Ok(maybe_job)
    }

    pub fn remove_job(&self, id: &str) -> Result<Option<DownloadJob>> {
        let removed = {
            let mut queue = self.queue_mut();
            queue.remove_job(id)
        };

        if removed.is_some() {
            self.inner
                .db
                .delete_download(id)
                .context("failed to delete download from database")?;
        }

        Ok(removed)
    }

    pub fn queue_snapshot(&self) -> Vec<DownloadJob> {
        let queue = self.queue_mut();
        queue.jobs.iter().cloned().collect()
    }

    pub fn get_job(&self, id: &str) -> Option<DownloadJob> {
        let queue = self.queue_mut();
        queue.jobs.iter().find(|job| job.id == id).cloned()
    }

    pub fn modify_job<F>(&self, id: &str, mut op: F) -> Result<Option<DownloadJob>>
    where
        F: FnMut(&mut DownloadJob),
    {
        let maybe_job = self.with_job(id, |job| op(job));
        if let Some(job) = maybe_job.as_ref() {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist job mutation")?;
        }
        Ok(maybe_job)
    }

    pub fn update_playlist_progress(
        &self,
        id: &str,
        completed: u32,
        total: u32,
    ) -> Result<Option<DownloadJob>> {
        if total == 0 {
            return Ok(None);
        }
        let capped_completed = completed.min(total);
        let maybe_job = self.with_job(id, |job| {
            job.playlist_total = Some(total);
            job.playlist_completed = Some(capped_completed);
            let progress = (capped_completed as f32 / total as f32) * 100.0;
            job.progress = progress.clamp(0.0, 100.0);
        });

        if let Some(job) = maybe_job.as_ref() {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist playlist progress update")?;
        }

        Ok(maybe_job)
    }

    fn with_job<F>(&self, id: &str, mut op: F) -> Option<DownloadJob>
    where
        F: FnMut(&mut DownloadJob),
    {
        let mut queue = self.queue_mut();
        if let Some(job) = queue.jobs.iter_mut().find(|job| job.id == id) {
            op(job);
            job.updated_at = Utc::now().to_rfc3339();
            return Some(job.clone());
        }
        None
    }

    fn queue_mut(&self) -> MutexGuard<'_, QueueState> {
        self.inner.queue.lock()
    }

    pub fn player(&self) -> MutexGuard<'_, PlayerController> {
        self.inner.player.lock()
    }

    pub fn delete_download_record(&self, id: &str) -> Result<()> {
        self.inner
            .db
            .delete_download(id)
            .context("failed to delete download record")
    }

    pub fn library_items(&self) -> Result<Vec<LibraryRecord>> {
        self.inner.db.list_library_items()
    }

    pub fn playlists(&self) -> Result<Vec<PlaylistRecord>> {
        self.inner.db.list_playlists()
    }

    pub fn save_playlists(&self, playlists: &[PlaylistRecord]) -> Result<()> {
        self.inner.db.replace_playlists(playlists)
    }

    pub fn folders(&self) -> Result<Vec<FolderRecord>> {
        self.inner.db.list_folders()
    }

    pub fn upsert_folder(&self, folder: &FolderRecord) -> Result<()> {
        self.inner.db.upsert_folder(folder)
    }

    pub fn find_folder_by_path(&self, path: &str) -> Result<Option<FolderRecord>> {
        self.inner.db.find_folder_by_path(path)
    }

    pub fn get_folder(&self, id: &str) -> Result<Option<FolderRecord>> {
        self.inner.db.get_folder(id)
    }

    pub fn clear_folder_from_jobs(&self, folder_id: &str) -> Result<Vec<DownloadJob>> {
        let mut queue = self.queue_mut();
        let mut updated = Vec::new();
        for job in queue.jobs.iter_mut() {
            if job.folder_id.as_deref() == Some(folder_id) {
                job.folder_id = None;
                job.folder_name = None;
                job.folder_path = None;
                job.folder_kind = None;
                job.updated_at = utc_now_string();
                updated.push(job.clone());
            }
        }
        Ok(updated)
    }

    pub fn delete_folder(&self, id: &str) -> Result<Vec<DownloadJob>> {
        let updated_jobs = self.clear_folder_from_jobs(id)?;
        for job in &updated_jobs {
            self.inner
                .db
                .upsert_download(job)
                .context("failed to persist job after folder deletion")?;
        }
        self.inner
            .db
            .clear_folder_references(id)
            .context("failed to clear folder references")?;
        self.inner
            .db
            .delete_folder(id)
            .context("failed to delete folder")?;
        Ok(updated_jobs)
    }
}

#[derive(Default)]
pub struct QueueState {
    pub jobs: VecDeque<DownloadJob>,
}

impl QueueState {
    pub fn remove_job(&mut self, id: &str) -> Option<DownloadJob> {
        if let Some(position) = self.jobs.iter().position(|job| job.id == id) {
            return self.jobs.remove(position);
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadJob {
    pub id: String,
    pub url: String,
    pub source: Source,
    pub target: TargetKind,
    pub audio_fmt: Option<AudioFormat>,
    pub video_fmt: Option<VideoFormat>,
    pub state: JobState,
    pub progress: f32,
    pub rate_bps: Option<u64>,
    pub eta_sec: Option<u64>,
    pub error: Option<JobError>,
    pub video_id: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub license_label: Option<String>,
    pub thumb_url: Option<String>,
    pub webpage_url: Option<String>,
    pub fmt: Option<String>,
    pub path: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub playlist_total: Option<u32>,
    pub playlist_completed: Option<u32>,
    pub playlist_items: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub playlist_id: Option<String>,
    pub playlist_name: Option<String>,
    pub folder_id: Option<String>,
    pub folder_name: Option<String>,
    pub folder_path: Option<String>,
    pub folder_kind: Option<String>,
}

impl DownloadJob {
    pub fn new(id: String, url: String, source: Source, target: TargetKind) -> Self {
        let now = utc_now_string();
        Self {
            id,
            url,
            source,
            target,
            audio_fmt: None,
            video_fmt: None,
            state: JobState::Queued,
            progress: 0.0,
            rate_bps: None,
            eta_sec: None,
            error: None,
            video_id: None,
            title: None,
            uploader: None,
            license_label: None,
            thumb_url: None,
            webpage_url: None,
            fmt: None,
            path: None,
            duration_sec: None,
            size_bytes: None,
            playlist_total: None,
            playlist_completed: None,
            playlist_items: None,
            created_at: now.clone(),
            updated_at: now,
            playlist_id: None,
            playlist_name: None,
            folder_id: None,
            folder_name: None,
            folder_path: None,
            folder_kind: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Youtube,
    Soundcloud,
    Tiktok,
    Twitch,
    Instagram,
    Twitter,
    Rss,
    Unknown,
}

impl Default for Source {
    fn default() -> Self {
        Source::Unknown
    }
}

impl Source {
    pub fn as_str(&self) -> &'static str {
        match self {
            Source::Youtube => "youtube",
            Source::Soundcloud => "soundcloud",
            Source::Tiktok => "tiktok",
            Source::Twitch => "twitch",
            Source::Instagram => "instagram",
            Source::Twitter => "twitter",
            Source::Rss => "rss",
            Source::Unknown => "unknown",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "youtube" => Source::Youtube,
            "soundcloud" => Source::Soundcloud,
            "tiktok" => Source::Tiktok,
            "twitch" => Source::Twitch,
            "instagram" => Source::Instagram,
            "twitter" => Source::Twitter,
            "rss" => Source::Rss,
            _ => Source::Unknown,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Audio,
    Video,
}

impl TargetKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            TargetKind::Audio => "audio",
            TargetKind::Video => "video",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value.to_ascii_lowercase().as_str() {
            "video" => TargetKind::Video,
            _ => TargetKind::Audio,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    Mp3,
    Flac,
    Aac,
    Ogg,
    Wav,
    Opus,
}

impl AudioFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            AudioFormat::Mp3 => "mp3",
            AudioFormat::Flac => "flac",
            AudioFormat::Aac => "aac",
            AudioFormat::Ogg => "ogg",
            AudioFormat::Wav => "wav",
            AudioFormat::Opus => "opus",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VideoFormat {
    Mp4,
    Webm,
    Mkv,
}

impl VideoFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            VideoFormat::Mp4 => "mp4",
            VideoFormat::Webm => "webm",
            VideoFormat::Mkv => "mkv",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Probing,
    Downloading,
    Postproc,
    Done,
    Error,
    Paused,
}

impl JobState {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobState::Queued => "queued",
            JobState::Probing => "probing",
            JobState::Downloading => "downloading",
            JobState::Postproc => "postproc",
            JobState::Done => "done",
            JobState::Error => "error",
            JobState::Paused => "paused",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "probing" => JobState::Probing,
            "downloading" => JobState::Downloading,
            "postproc" => JobState::Postproc,
            "done" => JobState::Done,
            "error" => JobState::Error,
            "paused" => JobState::Paused,
            _ => JobState::Queued,
        }
    }
}

impl Default for JobState {
    fn default() -> Self {
        JobState::Queued
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JobError {
    LicenseUnknown,
    YtdlpError,
    NetworkError,
    DiskFull,
    FfmpegMissing,
    VlcMissing,
    UpdateRequired,
    PermissionDenied,
    PathInvalid,
    Interrupted,
    AuthRequired,
}

impl JobError {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobError::LicenseUnknown => "LICENSE_UNKNOWN",
            JobError::YtdlpError => "YTDLP_ERROR",
            JobError::NetworkError => "NETWORK_ERROR",
            JobError::DiskFull => "DISK_FULL",
            JobError::FfmpegMissing => "FFMPEG_MISSING",
            JobError::VlcMissing => "VLC_MISSING",
            JobError::UpdateRequired => "UPDATE_REQUIRED",
            JobError::PermissionDenied => "PERMISSION_DENIED",
            JobError::PathInvalid => "PATH_INVALID",
            JobError::Interrupted => "INTERRUPTED",
            JobError::AuthRequired => "AUTH_REQUIRED",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "LICENSE_UNKNOWN" => Some(JobError::LicenseUnknown),
            "YTDLP_ERROR" => Some(JobError::YtdlpError),
            "NETWORK_ERROR" => Some(JobError::NetworkError),
            "DISK_FULL" => Some(JobError::DiskFull),
            "FFMPEG_MISSING" => Some(JobError::FfmpegMissing),
            "VLC_MISSING" => Some(JobError::VlcMissing),
            "UPDATE_REQUIRED" => Some(JobError::UpdateRequired),
            "PERMISSION_DENIED" => Some(JobError::PermissionDenied),
            "PATH_INVALID" => Some(JobError::PathInvalid),
            "INTERRUPTED" => Some(JobError::Interrupted),
            "AUTH_REQUIRED" => Some(JobError::AuthRequired),
            _ => None,
        }
    }
}
