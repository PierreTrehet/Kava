use std::collections::VecDeque;
use std::sync::Arc;

use anyhow::{Context, Result};
use chrono::Utc;
use parking_lot::{Mutex, MutexGuard};
use serde::{Deserialize, Serialize};

use crate::{
    db::{
        utc_now_string, ConversionRecord, Database, DownloadMetaRecord, FolderRecord,
        LibraryCacheRecord, LibraryRecord, LicenseRecord, PlaylistRecord, PreferencesRecord,
    },
    player::PlayerController,
};

#[derive(Clone)]
pub struct AppState {
    inner: Arc<AppStateInner>,
}

struct AppStateInner {
    queue: Mutex<QueueState>,
    conversions: Mutex<ConversionQueueState>,
    db: Database,
    player: Mutex<PlayerController>,
}

impl Default for AppState {
    fn default() -> Self {
        let db = Database::new().expect("failed to initialize database");
        let restored_jobs = match db.list_downloads() {
            Ok(jobs) => jobs,
            Err(err) => {
                tracing::warn!(
                    target = "kava",
                    %err,
                    "failed to restore download queue from database"
                );
                Vec::new()
            }
        };

        let mut queue_state = QueueState::default();
        for mut job in restored_jobs {
            if matches!(
                job.state,
                JobState::Downloading | JobState::Probing | JobState::Postproc
            ) {
                job.state = JobState::Error;
                job.error = Some(JobError::Interrupted);
                job.rate_bps = None;
                job.eta_sec = None;
            }
            if job.progress.is_nan() || job.progress.is_infinite() {
                job.progress = 0.0;
            }
            queue_state.jobs.push_back(job);
        }

        let inner = AppStateInner {
            queue: Mutex::new(queue_state),
            conversions: Mutex::new(ConversionQueueState::default()),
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
            target = "kava",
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
            target = "kava",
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

    pub fn download_path_and_kind(&self, id: &str) -> Result<Option<(Option<String>, TargetKind)>> {
        self.inner.db.download_path_and_kind(id).map(|result| {
            result.map(|(path, kind)| {
                let target = TargetKind::from_str(kind.as_str());
                (path, target)
            })
        })
    }

    pub fn update_download_path(&self, id: &str, path: Option<&str>) -> Result<()> {
        self.inner.db.update_download_path(id, path)
    }

    pub fn sync_download_meta_from_job(&self, job: &DownloadJob) -> Result<()> {
        let record = DownloadMetaRecord::from_job(job);
        self.upsert_download_metadata(record)
    }

    pub fn upsert_download_metadata(&self, record: DownloadMetaRecord) -> Result<()> {
        let mut record = record;
        if record.created_at.trim().is_empty() {
            record.created_at = utc_now_string();
        }
        if record.updated_at.trim().is_empty() {
            record.updated_at = utc_now_string();
        }
        self.inner
            .db
            .upsert_download_meta(&record)
            .context("failed to persist download metadata")
    }

    pub fn get_download_metadata(&self, id: &str) -> Result<Option<DownloadMetaRecord>> {
        self.inner
            .db
            .get_download_meta(id)
            .context("failed to retrieve download metadata")
    }

    pub fn library_items(&self) -> Result<Vec<LibraryRecord>> {
        self.inner.db.list_library_items()
    }

    pub fn cached_library_items(&self) -> Result<Vec<LibraryCacheRecord>> {
        self.inner.db.list_library_cache()
    }

    pub fn replace_library_cache(&self, items: &[LibraryCacheRecord]) -> Result<()> {
        self.inner.db.replace_library_cache(items)
    }

    pub fn delete_library_cache_entries(&self, ids: &[String], paths: &[String]) -> Result<()> {
        self.inner.db.delete_library_cache_entries(ids, paths)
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

    pub fn update_download_playlist_fields(
        &self,
        id: &str,
        playlist_id: Option<&str>,
        playlist_name: Option<&str>,
    ) -> Result<bool> {
        self.inner
            .db
            .update_download_playlist(id, playlist_id, playlist_name)
    }

    pub fn update_download_folder_fields(
        &self,
        id: &str,
        folder: Option<&FolderRecord>,
    ) -> Result<bool> {
        self.inner.db.update_download_folder(id, folder)
    }

    pub fn clear_all_playlist_assignments(&self) -> Result<()> {
        self.inner
            .db
            .clear_all_playlist_assignments()
            .context("failed to clear playlist assignments")
    }

    fn conversions_mut(&self) -> MutexGuard<'_, ConversionQueueState> {
        self.inner.conversions.lock()
    }

    pub fn enqueue_conversion(&self, job: ConversionJob) -> Result<()> {
        {
            let mut queue = self.conversions_mut();
            queue.jobs.push_back(job.clone());
        }
        self.inner
            .db
            .upsert_conversion(&job)
            .context("failed to persist conversion job")?;
        Ok(())
    }

    pub fn conversions_snapshot(&self) -> Vec<ConversionJob> {
        let queue = self.conversions_mut();
        queue.jobs.iter().cloned().collect()
    }

    pub fn get_conversion(&self, id: &str) -> Option<ConversionJob> {
        let queue = self.conversions_mut();
        queue.jobs.iter().find(|job| job.id == id).cloned()
    }

    pub fn modify_conversion<F>(&self, id: &str, mut op: F) -> Result<Option<ConversionJob>>
    where
        F: FnMut(&mut ConversionJob),
    {
        let maybe_job = {
            let mut queue = self.conversions_mut();
            if let Some(job) = queue.jobs.iter_mut().find(|job| job.id == id) {
                op(job);
                job.updated_at = utc_now_string();
                Some(job.clone())
            } else {
                None
            }
        };

        if let Some(ref job) = maybe_job {
            self.inner
                .db
                .upsert_conversion(job)
                .context("failed to persist conversion mutation")?;
        }

        Ok(maybe_job)
    }

    pub fn update_conversion_status(
        &self,
        id: &str,
        status: ConversionStatus,
    ) -> Result<Option<ConversionJob>> {
        self.modify_conversion(id, move |job| {
            job.status = status.clone();
        })
    }

    pub fn update_conversion_progress(
        &self,
        id: &str,
        progress: f32,
        rate_bps: Option<u64>,
        eta_sec: Option<u64>,
        stage: Option<String>,
    ) -> Result<Option<ConversionJob>> {
        self.modify_conversion(id, move |job| {
            job.progress = progress.clamp(0.0, 100.0);
            job.rate_bps = rate_bps;
            job.eta_sec = eta_sec;
            job.stage = stage.clone();
        })
    }

    pub fn update_conversion_error(
        &self,
        id: &str,
        message: Option<String>,
    ) -> Result<Option<ConversionJob>> {
        self.modify_conversion(id, move |job| {
            job.error_message = message.clone();
            if message.is_some() {
                job.status = ConversionStatus::Error;
            }
        })
    }

    pub fn set_conversion_output(
        &self,
        id: &str,
        output_path: Option<String>,
        size_bytes: Option<u64>,
    ) -> Result<Option<ConversionJob>> {
        self.modify_conversion(id, move |job| {
            job.output_path = output_path.clone();
            job.size_bytes = size_bytes;
        })
    }

    pub fn remove_conversion(&self, id: &str) -> Result<Option<ConversionJob>> {
        let removed = {
            let mut queue = self.conversions_mut();
            queue.remove_job(id)
        };

        if removed.is_some() {
            self.inner
                .db
                .delete_conversion(id)
                .context("failed to delete conversion record")?;
        }

        Ok(removed)
    }

    pub fn conversions(&self) -> Result<Vec<ConversionRecord>> {
        self.inner.db.list_conversions()
    }

    pub fn preferences(&self) -> Result<Option<PreferencesRecord>> {
        self.inner.db.get_preferences()
    }

    pub fn save_preferences(&self, prefs: &PreferencesRecord) -> Result<String> {
        self.inner.db.save_preferences(prefs)
    }

    pub fn license(&self) -> Result<Option<LicenseRecord>> {
        self.inner.db.get_license()
    }

    pub fn save_license(&self, record: &LicenseRecord) -> Result<()> {
        self.inner.db.save_license(record)
    }

    pub fn clear_license(&self) -> Result<()> {
        self.inner.db.delete_license()
    }

    pub fn completed_download_count(&self) -> Result<u64> {
        self.inner.db.count_completed_downloads()
    }

    pub fn has_active_runtime_jobs(&self) -> bool {
        if self.has_non_terminal_jobs() {
            return true;
        }

        let has_active_conversions = {
            let queue = self.conversions_mut();
            queue.jobs.iter().any(|job| {
                matches!(
                    job.status,
                    ConversionStatus::Queued | ConversionStatus::Running | ConversionStatus::Paused
                )
            })
        };

        if has_active_conversions {
            return true;
        }

        let mut player = self.player();
        player.snapshot().state != "idle"
    }

    pub fn has_non_terminal_jobs(&self) -> bool {
        let queue = self.queue_mut();
        queue
            .jobs
            .iter()
            .any(|job| !matches!(job.state, JobState::Done | JobState::Error))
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

#[derive(Default)]
pub struct ConversionQueueState {
    pub jobs: VecDeque<ConversionJob>,
}

impl ConversionQueueState {
    pub fn remove_job(&mut self, id: &str) -> Option<ConversionJob> {
        if let Some(position) = self.jobs.iter().position(|job| job.id == id) {
            return self.jobs.remove(position);
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConversionStatus {
    Queued,
    Running,
    Paused,
    Error,
    Done,
    Canceled,
}

impl ConversionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConversionStatus::Queued => "queued",
            ConversionStatus::Running => "running",
            ConversionStatus::Paused => "paused",
            ConversionStatus::Error => "error",
            ConversionStatus::Done => "done",
            ConversionStatus::Canceled => "canceled",
        }
    }
}

impl Default for ConversionStatus {
    fn default() -> Self {
        ConversionStatus::Queued
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionJob {
    pub id: String,
    pub source_path: String,
    pub desired_path: String,
    pub output_path: Option<String>,
    pub params_json: String,
    pub status: ConversionStatus,
    pub progress: f32,
    pub rate_bps: Option<u64>,
    pub eta_sec: Option<u64>,
    pub stage: Option<String>,
    pub log_excerpt: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub error_message: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub overwrite: bool,
    pub source_kind: String,
    pub target_container: String,
}

impl ConversionJob {
    pub fn new(
        id: String,
        source_path: String,
        desired_path: String,
        params_json: String,
        source_kind: String,
        target_container: String,
        overwrite: bool,
    ) -> Self {
        let now = utc_now_string();
        Self {
            id,
            source_path,
            desired_path,
            output_path: None,
            params_json,
            status: ConversionStatus::Queued,
            progress: 0.0,
            rate_bps: None,
            eta_sec: None,
            stage: None,
            log_excerpt: None,
            created_at: now.clone(),
            updated_at: now,
            error_message: None,
            duration_sec: None,
            size_bytes: None,
            overwrite,
            source_kind,
            target_container,
        }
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

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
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

    pub fn from_str(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "mp3" => Some(AudioFormat::Mp3),
            "flac" => Some(AudioFormat::Flac),
            "aac" => Some(AudioFormat::Aac),
            "m4a" => Some(AudioFormat::Aac),
            "ogg" => Some(AudioFormat::Ogg),
            "wav" => Some(AudioFormat::Wav),
            "opus" => Some(AudioFormat::Opus),
            _ => None,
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

    pub fn from_str(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "mp4" => Some(VideoFormat::Mp4),
            "webm" => Some(VideoFormat::Webm),
            "mkv" => Some(VideoFormat::Mkv),
            _ => None,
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
