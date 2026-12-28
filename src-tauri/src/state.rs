use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{Duration as Elapsed, Instant};

use anyhow::{Context, Result};
use parking_lot::{Mutex, MutexGuard};
use serde::{Deserialize, Serialize};

use crate::{
    db::{
        utc_now_string, ConversionRecord, Database, DownloadMetaRecord, FolderRecord,
        LibraryCacheRecord, LibraryRecord, LicenseRecord, PlaylistRecord, PreferencesRecord,
    },
    player::PlayerController,
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueAction {
    Pause,
    Resume,
    Retry,
    Clear,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum PlaylistEdit {
    Classify {
        ids: Vec<String>,
        targets: HashMap<String, bool>,
        create: Option<String>,
    },
    Create {
        name: String,
        ids: Vec<String>,
    },
    Collect {
        name: String,
        ids: Vec<String>,
    },
    Add {
        id: String,
        ids: Vec<String>,
    },
    Exclude {
        id: String,
        ids: Vec<String>,
    },
    Order {
        id: String,
        ids: Vec<String>,
    },
    Rename {
        id: String,
        name: String,
    },
    Delete {
        id: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistReceipt {
    pub id: String,
    pub name: String,
    pub updated_at: String,
}

#[derive(Clone)]
pub struct AppState {
    inner: Arc<AppStateInner>,
}

struct AppStateInner {
    playlist_edits: Mutex<()>,
    directory_index: crate::commands::index::DirectoryIndex,
    queue: Mutex<QueueState>,
    conversions: Mutex<ConversionQueueState>,
    db: Database,
    player: Mutex<PlayerController>,
}

pub mod dispatch;

impl AppState {
    pub(crate) fn open() -> Result<Self> {
        Database::new().map(Self::from_database)
    }

    pub(crate) fn from_database(db: Database) -> Self {
        let mut restored_jobs = match db.list_downloads() {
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

        let policy = dispatch::restore(&db, &mut restored_jobs);
        let mut queue_state = QueueState {
            policy,
            limit: usize::from(
                db.get_preferences()
                    .ok()
                    .flatten()
                    .unwrap_or_default()
                    .parallel_downloads,
            ),
            ..QueueState::default()
        };
        let mut interrupted = Vec::new();
        for mut job in restored_jobs {
            if matches!(
                job.state,
                JobState::Downloading | JobState::Probing | JobState::Postproc
            ) || matches!(job.state, JobState::Queued) && !queue_state.policy.enabled
            {
                job.state = JobState::Error;
                job.error = Some(JobError::Recovered);
                job.rate_bps = None;
                job.eta_sec = None;
                job.updated_at = utc_now_string();
                interrupted.push(job.clone());
            }
            if job.progress.is_nan() || job.progress.is_infinite() {
                job.progress = 0.0;
            }
            queue_state.jobs.push_back(job);
        }

        if let Err(error) = db.apply_queue_batch(&interrupted, false) {
            tracing::warn!(target="kava", %error, "could not record interrupted downloads");
        }
        let mut conversions = ConversionQueueState::default();
        match db.list_conversions() {
            Ok(records) => {
                for record in records.into_iter().rev() {
                    let interrupted =
                        !matches!(record.status.as_str(), "done" | "canceled" | "error");
                    let job = ConversionJob::from(record);
                    if interrupted {
                        if let Err(err) = db.upsert_conversion(&job) {
                            tracing::warn!(target = "kava", %err, "could not record interrupted conversion");
                        }
                    }
                    conversions.jobs.push_back(job);
                }
            }
            Err(err) => tracing::warn!(target = "kava", %err, "could not restore conversions"),
        }
        let inner = AppStateInner {
            playlist_edits: Mutex::new(()),
            directory_index: Default::default(),
            queue: Mutex::new(queue_state),
            conversions: Mutex::new(conversions),
            db,
            player: Mutex::new(PlayerController::new()),
        };
        Self {
            inner: Arc::new(inner),
        }
    }
}

impl AppState {
    pub(crate) fn db(&self) -> &Database {
        &self.inner.db
    }

    pub(crate) fn directory_index(&self) -> &crate::commands::index::DirectoryIndex {
        &self.inner.directory_index
    }

    pub(crate) fn lock_playlists(&self) -> MutexGuard<'_, ()> {
        self.inner.playlist_edits.lock()
    }

    #[cfg(test)]
    pub fn enqueue_job(&self, job: DownloadJob) -> Result<()> {
        self.enqueue_with_collection(job, &[], None)
    }

    pub(crate) fn enqueue_with_collection(
        &self,
        mut job: DownloadJob,
        tracks: &[crate::intake::CollectionTrack],
        required: Option<&crate::online::SavedLink>,
    ) -> Result<()> {
        use crate::db::DownloadInsert;
        tracing::debug!(
            target = "kava",
            job_id = %job.id,
            "queueing job"
        );
        {
            let mut queue = self.queue_mut();
            anyhow::ensure!(
                !queue.workers.contains(&job.id)
                    && !queue
                        .jobs
                        .iter()
                        .any(|entry| entry.id == job.id && !matches!(entry.state, JobState::Error)),
                "Une copie ou un transfert existe déjà pour ce titre."
            );
            job.created_at = utc_now_string();
            job.updated_at = job.created_at.clone();
            let inserted = self
                .inner
                .db
                .insert_download(&job, tracks, required)
                .context("failed to persist download")?;
            match inserted {
                DownloadInsert::Queued => {}
                DownloadInsert::SourceChanged => anyhow::bail!("SOURCE_CHANGED"),
                DownloadInsert::Existing => anyhow::bail!(
                    "Ce titre existe déjà. Retrouvez sa copie dans la bibliothèque ou consultez les transferts en cours."
                ),
            }
            queue.jobs.retain(|entry| entry.id != job.id);
            queue.jobs.push_back(job.clone());
        }

        tracing::debug!(
            target = "kava",
            job_id = %job.id,
            "job persisted"
        );

        Ok(())
    }

    // Reserve a slot before spawning. A paused worker keeps its slot until
    // its process tree has stopped, so resume cannot race on the partial file.
    pub fn reserve_download(&self) -> Option<String> {
        self.reserve_at(dispatch::now())
    }

    fn reserve_at(&self, minute: u16) -> Option<String> {
        let mut queue = self.queue_mut();
        if queue.workers.len() >= queue.limit || !queue.policy.open(minute) {
            return None;
        }
        let id = queue
            .jobs
            .iter()
            .find(|job| matches!(job.state, JobState::Queued) && !queue.workers.contains(&job.id))?
            .id
            .clone();
        queue.workers.insert(id.clone());
        Some(id)
    }

    pub fn release_download(&self, id: &str) {
        let mut queue = self.queue_mut();
        queue.checkpoints.remove(id);
        queue.workers.remove(id);
    }

    pub fn job_state(&self, id: &str) -> Option<JobState> {
        self.queue_mut()
            .jobs
            .iter()
            .find(|job| job.id == id)
            .map(|job| job.state.clone())
    }

    pub fn update_job_state(&self, id: &str, state: JobState) -> Result<Option<DownloadJob>> {
        self.modify_job_if(
            id,
            |current| {
                current.running()
                    || matches!(current, JobState::Queued)
                        && matches!(state, JobState::Paused | JobState::Probing)
            },
            |job| {
                job.state = state.clone();
                if matches!(state, JobState::Postproc | JobState::Paused) {
                    job.rate_bps = None;
                    job.eta_sec = None;
                }
                if matches!(state, JobState::Done) {
                    job.progress = 100.0;
                }
            },
        )
    }

    pub fn resume_job(&self, id: &str) -> Result<Option<DownloadJob>> {
        self.modify_job_if(
            id,
            |s| matches!(s, JobState::Paused | JobState::Error),
            |job| {
                job.state = JobState::Queued;
                job.error = None;
                job.rate_bps = None;
                job.eta_sec = None;
            },
        )
    }

    pub fn cancel_job(&self, id: &str) -> Result<Option<DownloadJob>> {
        self.modify_job_if(
            id,
            |s| !matches!(s, JobState::Done | JobState::Error),
            |job| {
                job.error = Some(JobError::Interrupted);
                job.state = JobState::Error;
                job.rate_bps = None;
                job.eta_sec = None;
            },
        )
    }

    // On a failed transition a queued job must not spin up another worker
    // indefinitely. Keep it retryable and report the failed write in the UI.
    pub fn fail_unpersisted_job(&self, id: &str) -> Option<DownloadJob> {
        let mut queue = self.queue_mut();
        let job = queue.jobs.iter_mut().find(|job| {
            job.id == id && (job.state.running() || matches!(job.state, JobState::Queued))
        })?;
        job.state = JobState::Error;
        job.error = Some(JobError::SaveFailed);
        job.eta_sec = None;
        job.rate_bps = None;
        job.updated_at = utc_now_string();
        Some(job.clone())
    }

    pub fn control_jobs(&self, ids: HashSet<String>, action: QueueAction) -> Result<usize> {
        let mut queue = self.queue_mut();
        let hide = matches!(action, QueueAction::Clear);
        let now = utc_now_string();
        let mut changes = Vec::new();
        let mut positions = Vec::new();
        for (index, job) in queue.jobs.iter().enumerate() {
            if !ids.contains(&job.id) {
                continue;
            }
            let target = match action {
                QueueAction::Clear if matches!(job.state, JobState::Done) => JobState::Done,
                QueueAction::Pause
                    if matches!(
                        job.state,
                        JobState::Queued | JobState::Probing | JobState::Downloading
                    ) =>
                {
                    JobState::Paused
                }
                QueueAction::Resume if matches!(job.state, JobState::Paused) => JobState::Queued,
                QueueAction::Retry
                    if matches!(job.state, JobState::Error)
                        && !matches!(job.error, Some(JobError::Interrupted)) =>
                {
                    JobState::Queued
                }
                _ => continue,
            };
            let mut changed = job.clone();
            changed.state = target;
            changed.updated_at.clone_from(&now);
            changed.error = None;
            changed.rate_bps = None;
            changed.eta_sec = None;
            changes.push(changed);
            positions.push(index);
        }
        self.inner.db.apply_queue_batch(&changes, hide)?;
        let count = changes.len();
        if hide {
            queue
                .jobs
                .retain(|job| !matches!(job.state, JobState::Done) || !ids.contains(&job.id));
        } else {
            for (index, job) in positions.into_iter().zip(changes) {
                queue.jobs[index] = job;
            }
        }
        Ok(count)
    }

    pub fn update_job_progress(
        &self,
        id: &str,
        progress: f32,
        rate_bps: Option<u64>,
        eta_sec: Option<u64>,
    ) -> Result<Option<DownloadJob>> {
        let mut queue = self.queue_mut();
        let checkpoint = queue
            .checkpoints
            .get(id)
            .is_none_or(|stamp| stamp.elapsed() >= Elapsed::from_secs(2));
        let Some(job) = queue
            .jobs
            .iter_mut()
            .find(|job| job.id == id && job.state.running())
        else {
            return Ok(None);
        };
        let mut next = job.clone();
        // 100% downloaded is not a completed file. Only the worker can confirm conversion.
        next.progress = progress.clamp(0.0, 100.0);
        next.state = if progress >= 100.0 {
            JobState::Postproc
        } else {
            JobState::Downloading
        };
        next.rate_bps = rate_bps;
        next.eta_sec = eta_sec;
        next.updated_at = utc_now_string();
        // Rendering can follow all progress events. Persist transitions immediately
        // and checkpoint ordinary byte counters at most once every two seconds.
        let persist = checkpoint || job.state.as_str() != next.state.as_str();
        if persist {
            self.inner.db.update_progress(&next)?;
        }
        *job = next.clone();
        if persist {
            queue.checkpoints.insert(id.to_owned(), Instant::now());
        }
        Ok(Some(next))
    }

    pub fn remove_job(&self, id: &str) -> Result<Option<DownloadJob>> {
        let mut queue = self.queue_mut();
        let Some(job) = queue.jobs.iter().find(|job| job.id == id) else {
            return Ok(None);
        };
        match job.state {
            JobState::Done => self.inner.db.hide_completed(id)?,
            JobState::Error => self.inner.db.delete_download(id)?,
            _ => anyhow::bail!("Cancel the active download before removing it"),
        }
        Ok(queue.remove_job(id))
    }

    #[cfg(windows)]
    pub(crate) fn transfer_counts(&self) -> (usize, usize, usize) {
        let queue = self.queue_mut();
        let mut counts = (0, 0, 0);
        for job in &queue.jobs {
            match job.state {
                JobState::Queued | JobState::Probing | JobState::Downloading => counts.0 += 1,
                JobState::Paused => counts.1 += 1,
                JobState::Postproc => counts.2 += 1,
                _ => (),
            }
        }
        counts
    }

    pub fn queue_snapshot(&self) -> Vec<DownloadJob> {
        let queue = self.queue_mut();
        queue.jobs.iter().cloned().collect()
    }

    pub fn get_job(&self, id: &str) -> Option<DownloadJob> {
        let queue = self.queue_mut();
        queue.jobs.iter().find(|job| job.id == id).cloned()
    }

    // Keep SQLite and the visible queue in the same order even when a control
    // command and late progress from a subprocess arrive at the same time.
    pub fn modify_job_if(
        &self,
        id: &str,
        accept: impl FnOnce(&JobState) -> bool,
        op: impl FnOnce(&mut DownloadJob),
    ) -> Result<Option<DownloadJob>> {
        let mut queue = self.queue_mut();
        let Some(job) = queue.jobs.iter_mut().find(|job| job.id == id) else {
            return Ok(None);
        };
        if !accept(&job.state) {
            return Ok(None);
        }
        let mut next = job.clone();
        op(&mut next);
        next.updated_at = utc_now_string();
        self.inner
            .db
            .upsert_download(&next)
            .context("failed to persist job mutation")?;
        *job = next.clone();
        Ok(Some(next))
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
        self.modify_job_if(id, JobState::running, |job| {
            job.playlist_total = Some(total);
            job.playlist_completed = Some(capped_completed);
            job.progress = (capped_completed as f32 / total as f32) * 100.0;
        })
    }

    fn queue_mut(&self) -> MutexGuard<'_, QueueState> {
        self.inner.queue.lock()
    }

    pub fn player(&self) -> MutexGuard<'_, PlayerController> {
        self.inner.player.lock()
    }

    pub fn selected_media_paths(
        &self,
        ids: &HashSet<String>,
    ) -> Result<Vec<(String, Option<String>)>> {
        self.inner.db.selected_media_paths(ids)
    }

    pub fn remove_library_media(
        &self,
        ids: &HashSet<String>,
        paths: &[String],
        playlists: &[PlaylistRecord],
    ) -> Result<Vec<DownloadJob>> {
        let mut queue = self.queue_mut();
        self.inner.db.remove_library_media(ids, paths, playlists)?;
        let mut removed = Vec::new();
        queue.jobs.retain(|job| {
            if !ids.contains(&job.id) {
                return true;
            }
            removed.push(job.clone());
            false
        });
        queue.checkpoints.retain(|id, _| !ids.contains(id));
        Ok(removed)
    }

    /// The old id owns history, lists and resume points. The user explicitly
    /// chose an indexed file. Never move, rename or delete either file.
    pub(crate) fn relink_index(
        &self,
        id: &str,
        expected: &str,
        other: &str,
        path: &str,
        size: u64,
    ) -> Result<()> {
        use rusqlite::params;
        let _lists = self.lock_playlists();
        let mut lists = self.playlists()?;
        let mut queue = self.queue_mut();
        let mut conn = self.db().connection();
        let tx = conn.transaction()?;
        let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM missing_media WHERE id=?1)
            AND NOT EXISTS(SELECT 1 FROM missing_media WHERE id=?2)
            AND NOT EXISTS(SELECT 1 FROM downloads WHERE id=?2)
            AND NOT EXISTS(SELECT 1 FROM saved_links WHERE id=?2)
            AND NOT EXISTS(SELECT 1 FROM library_details WHERE id=?2)
            AND EXISTS(SELECT 1 FROM library_cache WHERE id=?2 AND path=?3 AND size_bytes=?4
                AND (kind=(SELECT kind FROM library_cache WHERE id=?1 AND path=?5)
                     OR kind=(SELECT kind FROM downloads WHERE id=?1 AND status='done' AND path=?5)))",
            params![id,other,path,i64::try_from(size)?,expected],|r|r.get(0))?;
        anyhow::ensure!(valid,"Le candidat a changé ou possède déjà une fiche personnalisée. Actualisez les deux titres.");
        let now = utc_now_string();
        for p in &mut lists {
            if p.item_ids.iter().any(|key| key == other) {
                let already = p.item_ids.iter().any(|key| key == id);
                if already {
                    p.item_ids.retain(|key| key != other);
                } else {
                    for key in &mut p.item_ids {
                        if key == other {
                            *key = id.to_owned();
                        }
                    }
                }
                tx.execute(
                    "UPDATE library_playlists SET item_ids=?1,updated_at=?2 WHERE id=?3",
                    params![serde_json::to_string(&p.item_ids)?, now, p.id],
                )?;
            }
        }
        tx.execute("INSERT OR IGNORE INTO library_favorites(id) SELECT ?1 FROM library_favorites WHERE id=?2",params![id,other])?;
        tx.execute("DELETE FROM library_favorites WHERE id=?1", [other])?;
        crate::captions::relink_media(&tx, other, id)?;
        tx.execute(
            "DELETE FROM media_tags WHERE id=?1 OR id=?2",
            params![other, id],
        )?;
        let updated=tx.execute("UPDATE downloads SET path=?3,size_bytes=?4,updated_at=?5,
            (folder_id,folder_name,folder_kind,folder_path)=(SELECT folder_id,folder_name,folder_kind,folder_path FROM library_cache WHERE id=?2)
            WHERE id=?1 AND status='done'",params![id,other,path,i64::try_from(size)?,now])?;
        tx.execute("DELETE FROM library_cache WHERE id=?1", [id])?;
        if updated == 0 {
            let first = lists
                .iter()
                .find(|p| p.item_ids.iter().any(|key| key == id));
            tx.execute(
                "UPDATE library_cache SET id=?1,playlist_id=?3,playlist_name=?4 WHERE id=?2",
                params![id, other, first.map(|p| &p.id), first.map(|p| &p.name)],
            )?;
        } else {
            // Keep provenance separate from editable metadata, including
            // after a restart, a move or clearing the transfer history.
            tx.execute(
                "INSERT OR REPLACE INTO library_options(key,value) VALUES('relinked_import:' || ?1,'true')",
                [id],
            )?;
            tx.execute("DELETE FROM library_cache WHERE id=?1", [other])?;
        }
        tx.execute("DELETE FROM missing_media WHERE id=?1", [id])?;
        tx.commit()?;
        if let Some(job) = queue.jobs.iter_mut().find(|j| j.id == id) {
            job.path = Some(path.into());
            job.size_bytes = Some(size);
        }
        Ok(())
    }

    /// Erase both the reusable reference and the completed job's fallback URL.
    /// An in-progress transfer must keep its own input until it has finished.
    pub(crate) fn forget_page(&self, id: &str) -> Result<()> {
        let mut queue = self.queue_mut();
        let mut conn = self.db().connection();
        let tx = conn.transaction()?;
        let local:bool=tx.query_row("SELECT (EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done' AND length(path)>0)
            OR EXISTS(SELECT 1 FROM library_cache WHERE id=?1)) AND NOT EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status!='done')",
            [id],|r|r.get(0))?;
        anyhow::ensure!(
            local,
            "Conservez d’abord une copie locale ou retirez la fiche."
        );
        tx.execute("DELETE FROM saved_links WHERE id=?1", [id])?;
        tx.execute(
            "UPDATE collection_entries SET page=NULL,source_video=NULL,part=NULL WHERE media_id=?1",
            [id],
        )?;
        tx.execute(
            "UPDATE downloads SET url='',webpage_url=NULL WHERE id=?1 AND status='done'",
            [id],
        )?;
        for sql in [
            "UPDATE library_cache SET webpage_url=NULL WHERE id=?1",
            "UPDATE download_meta SET webpage_url=NULL WHERE id=?1",
        ] {
            tx.execute(sql, [id])?;
        }
        tx.execute("INSERT INTO library_details(id,data) VALUES(?1,json_object('hideSource',json('true'),'updatedAt',?2))
            ON CONFLICT(id) DO UPDATE SET data=json_set(data,'$.hideSource',json('true'),'$.updatedAt',?2)",rusqlite::params![id,crate::db::utc_now_string()])?;
        tx.commit()?;
        if let Some(job) = queue.jobs.iter_mut().find(|j| j.id == id) {
            job.url.clear();
            job.webpage_url = None;
        }
        Ok(())
    }

    pub(crate) fn detach_offline_copy(&self, id: &str, path: &str) -> Result<Option<DownloadJob>> {
        let mut queue = self.queue_mut();
        let mut conn = self.db().connection();
        let tx = conn.transaction()?;
        anyhow::ensure!(
            !Database::relinked_import(&tx, id)?,
            "Ce fichier est un original importé."
        );
        let deleted = tx.execute(
            "DELETE FROM downloads WHERE id=?1 AND status='done' AND path=?2 AND
            EXISTS (SELECT 1 FROM saved_links WHERE id=?1)",
            rusqlite::params![id, path],
        )?;
        anyhow::ensure!(
            deleted == 1,
            "La copie a changé. Actualisez la bibliothèque."
        );
        tx.execute(
            "DELETE FROM library_cache WHERE id=?1 OR path=?2",
            rusqlite::params![id, path],
        )?;
        for sql in [
            "DELETE FROM download_meta WHERE id=?1",
            "DELETE FROM missing_media WHERE id=?1",
            "DELETE FROM transfer_destinations WHERE id=?1",
        ] {
            tx.execute(sql, [id])?;
        }
        tx.commit()?;
        Ok(queue.remove_job(id))
    }

    pub fn cached_media_path(&self, id: &str) -> Result<Option<String>> {
        self.inner.db.cached_media_path(id)
    }

    pub fn is_known_media(&self, path: &str) -> Result<bool> {
        self.inner.db.is_known_media(path)
    }

    pub fn download_path_and_kind(&self, id: &str) -> Result<Option<(Option<String>, TargetKind)>> {
        self.inner.db.download_path_and_kind(id).map(|result| {
            result.map(|(path, kind)| {
                let target = TargetKind::from_str(kind.as_str());
                (path, target)
            })
        })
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

    pub fn library_items(&self) -> Result<Vec<LibraryRecord>> {
        self.inner.db.list_library_items()
    }

    pub fn cached_library_items(&self) -> Result<Vec<LibraryCacheRecord>> {
        self.inner.db.list_library_cache()
    }

    pub fn sync_library_cache(
        &self,
        items: &[LibraryCacheRecord],
        removed: &[String],
    ) -> Result<()> {
        self.inner.db.sync_library_cache(items, removed)
    }

    pub fn favorites(&self) -> Result<Vec<String>> {
        self.inner.db.list_favorites()
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        self.inner.db.set_favorite(id, favorite)
    }

    pub fn playlists(&self) -> Result<Vec<PlaylistRecord>> {
        self.inner.db.list_playlists()
    }

    /// Apply one user intention to the latest database contents, never a
    /// potentially stale replacement of every playlist received from the UI.
    pub fn edit_playlist(&self, edit: PlaylistEdit) -> Result<(PlaylistReceipt, Vec<DownloadJob>)> {
        fn label(input: &str) -> Result<String> {
            let name = input.trim();
            anyhow::ensure!(
                !name.is_empty() && !name.chars().any(char::is_control),
                "Invalid playlist name"
            );
            Ok(name.to_owned())
        }
        let _guard = self.lock_playlists();
        let mut lists = self.playlists()?;
        let now = utc_now_string();
        let exclusive = matches!(edit, PlaylistEdit::Create { .. });
        let (id, name) = match edit {
            // Selections from the membership dialog are one transaction, even
            // when the final choice creates a new playlist. Only the explicitly
            // checked or unchecked lists change. Unchecked omissions are not moves.
            PlaylistEdit::Classify {
                mut ids,
                targets,
                create,
            } => {
                anyhow::ensure!(!ids.is_empty(), "Aucun titre sélectionné.");
                let mut selected = HashSet::new();
                ids.retain(|id| selected.insert(id.clone()));
                self.selected_media_paths(&selected)?;
                let mut touched = 0;
                let mut receipt = None;
                for list in &mut lists {
                    let Some(&include) = targets.get(&list.id) else {
                        continue;
                    };
                    let before = list.item_ids.len();
                    if include {
                        let mut present: HashSet<_> = list.item_ids.iter().cloned().collect();
                        list.item_ids.extend(
                            ids.iter()
                                .filter(|id| present.insert((*id).clone()))
                                .cloned(),
                        );
                    } else {
                        list.item_ids.retain(|id| !selected.contains(id));
                    }
                    if before != list.item_ids.len() {
                        list.updated_at.clone_from(&now);
                    }
                    receipt.get_or_insert_with(|| (list.id.clone(), list.name.clone()));
                    touched += 1;
                }
                anyhow::ensure!(
                    touched == targets.len(),
                    "Une playlist a disparu. Actualisez la bibliothèque avant de réessayer."
                );
                if let Some(name) = create {
                    let name = label(&name)?;
                    let id = uuid::Uuid::new_v4().to_string();
                    lists.push(PlaylistRecord {
                        id: id.clone(),
                        name: name.clone(),
                        item_ids: ids,
                        created_at: now.clone(),
                        updated_at: now.clone(),
                    });
                    receipt = Some((id, name));
                }
                receipt.context("Choisissez une playlist.")?
            }
            PlaylistEdit::Create { name, mut ids } | PlaylistEdit::Collect { name, mut ids } => {
                let name = label(&name)?;
                let id = uuid::Uuid::new_v4().to_string();
                if !ids.is_empty() {
                    let mut selected = HashSet::new();
                    ids.retain(|key| selected.insert(key.clone()));
                    self.selected_media_paths(&selected)?;
                    for list in lists.iter_mut().filter(|_| exclusive) {
                        let count = list.item_ids.len();
                        list.item_ids.retain(|key| !selected.contains(key));
                        if count != list.item_ids.len() {
                            list.updated_at.clone_from(&now);
                        }
                    }
                }
                lists.push(PlaylistRecord {
                    id: id.clone(),
                    name: name.clone(),
                    item_ids: ids,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                });
                (id, name)
            }
            PlaylistEdit::Add { id, ids } => {
                let list = lists
                    .iter_mut()
                    .find(|l| l.id == id)
                    .context("Playlist introuvable")?;
                self.selected_media_paths(&ids.iter().cloned().collect())?;
                let mut present: HashSet<_> = list.item_ids.iter().cloned().collect();
                list.item_ids
                    .extend(ids.into_iter().filter(|k| present.insert(k.clone())));
                list.updated_at.clone_from(&now);
                (id, list.name.clone())
            }
            PlaylistEdit::Exclude { id, ids } => {
                let list = lists
                    .iter_mut()
                    .find(|l| l.id == id)
                    .context("Playlist introuvable")?;
                let selected: HashSet<_> = ids.into_iter().collect();
                list.item_ids.retain(|k| !selected.contains(k));
                list.updated_at.clone_from(&now);
                (id, list.name.clone())
            }
            PlaylistEdit::Order { id, ids } => {
                let list = lists
                    .iter_mut()
                    .find(|l| l.id == id)
                    .context("Playlist introuvable")?;
                let current: HashSet<_> = list.item_ids.iter().collect();
                anyhow::ensure!(
                    current.len() == ids.len() && current == ids.iter().collect(),
                    "Le contenu de la playlist a changé. Actualisez-la avant de réordonner."
                );
                list.item_ids = ids;
                list.updated_at.clone_from(&now);
                (id, list.name.clone())
            }
            PlaylistEdit::Rename { id, name } => {
                let name = label(&name)?;
                let list = lists
                    .iter_mut()
                    .find(|list| list.id == id)
                    .context("Playlist introuvable")?;
                list.name.clone_from(&name);
                list.updated_at.clone_from(&now);
                (id, name)
            }
            PlaylistEdit::Delete { id } => {
                let index = lists
                    .iter()
                    .position(|list| list.id == id)
                    .context("Playlist introuvable")?;
                (id, lists.remove(index).name)
            }
        };
        let updates = self.save_playlists(&lists)?;
        Ok((
            PlaylistReceipt {
                id,
                name,
                updated_at: now,
            },
            updates,
        ))
    }

    /// Add to one list, without changing membership or order elsewhere.
    pub fn add_to_playlist(&self, ids: Vec<String>, target: &str) -> Result<Vec<DownloadJob>> {
        let _guard = self.lock_playlists();
        anyhow::ensure!(!ids.is_empty(), "Aucun titre sélectionné");
        self.selected_media_paths(&ids.iter().cloned().collect())?;
        let mut lists = self.playlists()?;
        let list = lists
            .iter_mut()
            .find(|p| p.id == target)
            .context("Playlist introuvable")?;
        let before = list.item_ids.len();
        let mut seen: HashSet<_> = list.item_ids.iter().cloned().collect();
        list.item_ids
            .extend(ids.into_iter().filter(|id| seen.insert(id.clone())));
        if list.item_ids.len() == before {
            return Ok(Vec::new());
        }
        list.updated_at = utc_now_string();
        self.save_playlists(&lists)
    }

    /// Reassign an ordered selection in one transaction. Existing entries
    /// retain their positions. Append new entries in selection order.
    pub fn assign_playlist(
        &self,
        ids: Vec<String>,
        target: Option<&str>,
    ) -> Result<(Option<String>, Vec<DownloadJob>)> {
        let _guard = self.lock_playlists();
        anyhow::ensure!(!ids.is_empty(), "No media selected");
        let selected: HashSet<_> = ids.iter().cloned().collect();
        self.selected_media_paths(&selected)?;
        let mut playlists = self.playlists()?;
        let name = target
            .map(|id| {
                playlists
                    .iter()
                    .find(|p| p.id == id)
                    .map(|p| p.name.clone())
                    .context("Playlist introuvable")
            })
            .transpose()?;
        let now = utc_now_string();
        let mut changed = false;
        for playlist in &mut playlists {
            let before = playlist.item_ids.len();
            if Some(playlist.id.as_str()) == target {
                let mut seen: HashSet<_> = playlist.item_ids.iter().cloned().collect();
                playlist
                    .item_ids
                    .extend(ids.iter().filter(|id| seen.insert((*id).clone())).cloned());
            } else {
                playlist.item_ids.retain(|id| !selected.contains(id));
            }
            if before != playlist.item_ids.len() {
                playlist.updated_at.clone_from(&now);
                changed = true;
            }
        }
        let updates = if changed {
            self.save_playlists(&playlists)?
        } else {
            Vec::new()
        };
        Ok((name, updates))
    }

    pub fn save_playlists(&self, playlists: &[PlaylistRecord]) -> Result<Vec<DownloadJob>> {
        self.save_catalog(playlists, &[], &[])
    }
    pub(crate) fn save_catalog(
        &self,
        playlists: &[PlaylistRecord],
        favorites: &[String],
        corrections: &[(String, String)],
    ) -> Result<Vec<DownloadJob>> {
        self.save_catalog_with_files(playlists, favorites, corrections, &[])
    }
    pub(crate) fn save_catalog_with_files(
        &self,
        playlists: &[PlaylistRecord],
        favorites: &[String],
        corrections: &[(String, String)],
        imported: &[LibraryCacheRecord],
    ) -> Result<Vec<DownloadJob>> {
        let mut assignments = HashMap::new();
        for playlist in playlists {
            for id in &playlist.item_ids {
                assignments
                    .entry(id.as_str())
                    .or_insert((playlist.id.as_str(), playlist.name.as_str()));
            }
        }
        let mut queue = self.queue_mut();
        let pending = if imported.is_empty() {
            self.inner
                .db
                .replace_playlists(playlists, &assignments, favorites, corrections)?
        } else {
            self.inner.db.replace_playlists_with_files(
                playlists,
                &assignments,
                favorites,
                corrections,
                imported,
            )?
        };
        let mut changed = Vec::new();
        for job in &mut queue.jobs {
            let (playlist, name) =
                pending.for_download(&job.id, assignments.get(job.id.as_str()).copied());
            if job.playlist_id.as_deref() != playlist || job.playlist_name.as_deref() != name {
                job.playlist_id = playlist.map(str::to_owned);
                job.playlist_name = name.map(str::to_owned);
                changed.push(job.clone());
            }
        }
        Ok(changed)
    }

    pub fn folders(&self) -> Result<Vec<FolderRecord>> {
        self.inner.db.list_folders()
    }

    pub fn upsert_folder(&self, folder: &FolderRecord) -> Result<()> {
        let mut queue = self.queue_mut();
        self.inner.db.upsert_folder(folder)?;
        for job in queue
            .jobs
            .iter_mut()
            .filter(|job| job.folder_id.as_ref() == Some(&folder.id))
        {
            job.folder_name = Some(folder.name.clone());
            job.folder_path = Some(folder.path.clone());
            job.folder_kind = Some(folder.kind.clone());
        }
        Ok(())
    }

    pub fn find_folder_by_path(&self, path: &str) -> Result<Option<FolderRecord>> {
        self.inner.db.find_folder_by_path(path)
    }

    pub fn get_folder(&self, id: &str) -> Result<Option<FolderRecord>> {
        self.inner.db.get_folder(id)
    }

    pub fn delete_folder(&self, folder_id: &str) -> Result<Vec<DownloadJob>> {
        let mut queue = self.queue_mut();
        self.inner.db.delete_folder(folder_id)?;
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

    pub fn associate_media(
        &self,
        id: &str,
        folder: Option<&FolderRecord>,
        path: Option<&str>,
    ) -> Result<Option<DownloadJob>> {
        let mut queue = self.queue_mut();
        self.inner.db.associate_media(id, folder, path)?;
        let Some(job) = queue.jobs.iter_mut().find(|job| job.id == id) else {
            return Ok(None);
        };
        job.folder_id = folder.map(|f| f.id.clone());
        job.folder_name = folder.map(|f| f.name.clone());
        job.folder_path = folder.map(|f| f.path.clone());
        job.folder_kind = folder.map(|f| f.kind.clone());
        if let Some(path) = path {
            job.path = Some(path.to_owned());
        }
        job.updated_at = utc_now_string();
        Ok(Some(job.clone()))
    }

    fn conversions_mut(&self) -> MutexGuard<'_, ConversionQueueState> {
        self.inner.conversions.lock()
    }

    pub fn enqueue_conversion(&self, job: ConversionJob) -> Result<()> {
        let mut queue = self.conversions_mut();
        self.inner
            .db
            .upsert_conversion(&job)
            .context("failed to persist conversion job")?;
        queue.jobs.push_back(job);
        Ok(())
    }

    pub fn conversions_snapshot(&self) -> Vec<ConversionJob> {
        let queue = self.conversions_mut();
        queue.jobs.iter().cloned().collect()
    }

    pub fn conversion_running(&self, id: &str) -> bool {
        self.conversions_mut()
            .jobs
            .iter()
            .any(|job| job.id == id && matches!(job.status, ConversionStatus::Running))
    }

    /// Serialize lifecycle changes with cancellation. A late worker cannot
    /// publish a file if the cancel command has already been acknowledged.
    fn change_conversion(
        &self,
        id: &str,
        allowed: impl FnOnce(&ConversionStatus) -> bool,
        change: impl FnOnce(&mut ConversionJob) -> Result<()>,
    ) -> Result<Option<ConversionJob>> {
        let mut queue = self.conversions_mut();
        let Some(job) = queue.jobs.iter_mut().find(|job| job.id == id) else {
            return Ok(None);
        };
        if !allowed(&job.status) {
            return Ok(None);
        }
        let mut next = job.clone();
        change(&mut next)?;
        next.updated_at = utc_now_string();
        next.rate_bps = None;
        next.eta_sec = None;
        next.stage = Some(next.status.as_str().to_owned());
        self.inner
            .db
            .upsert_conversion(&next)
            .context("failed to persist conversion")?;
        *job = next.clone();
        queue.checkpoints.remove(id);
        Ok(Some(next))
    }

    pub fn update_conversion_status(
        &self,
        id: &str,
        status: ConversionStatus,
    ) -> Result<Option<ConversionJob>> {
        use ConversionStatus::*;
        let start = matches!(status, Running);
        anyhow::ensure!(
            start || matches!(status, Canceled),
            "invalid conversion transition"
        );
        self.change_conversion(
            id,
            |old| matches!(old, Queued) || (!start && matches!(old, Running | Paused)),
            |job| {
                job.status = status;
                Ok(())
            },
        )
    }

    pub fn update_conversion_progress(
        &self,
        id: &str,
        progress: f32,
        eta_sec: Option<u64>,
    ) -> Result<Option<ConversionJob>> {
        let mut queue = self.conversions_mut();
        let checkpoint = queue
            .checkpoints
            .get(id)
            .is_none_or(|stamp| stamp.elapsed() >= Elapsed::from_secs(2));
        let Some(job) = queue
            .jobs
            .iter_mut()
            .find(|job| job.id == id && matches!(job.status, ConversionStatus::Running))
        else {
            return Ok(None);
        };
        if !progress.is_finite() {
            return Ok(None);
        }
        let mut next = job.clone();
        next.progress = progress.clamp(job.progress.min(99.9), 99.9);
        next.eta_sec = eta_sec;
        next.stage = Some("encode".into());
        next.updated_at = utc_now_string();
        if checkpoint {
            self.inner.db.upsert_conversion(&next)?;
        }
        *job = next.clone();
        if checkpoint {
            queue.checkpoints.insert(id.to_owned(), Instant::now());
        }
        Ok(Some(next))
    }

    pub fn update_conversion_error(
        &self,
        id: &str,
        message: String,
    ) -> Result<Option<ConversionJob>> {
        self.change_conversion(
            id,
            |status| matches!(status, ConversionStatus::Running | ConversionStatus::Queued),
            |job| {
                job.error_message = Some(message);
                job.status = ConversionStatus::Error;
                Ok(())
            },
        )
    }

    pub fn finish_conversion(
        &self,
        id: &str,
        size: u64,
        publish: impl FnOnce() -> Result<String>,
    ) -> Result<Option<ConversionJob>> {
        self.change_conversion(
            id,
            |status| matches!(status, ConversionStatus::Running),
            |job| {
                job.output_path = Some(publish()?);
                job.size_bytes = Some(size);
                job.progress = 100.0;
                job.status = ConversionStatus::Done;
                Ok(())
            },
        )
    }

    pub fn remove_conversion(&self, id: &str) -> Result<Option<ConversionJob>> {
        let mut queue = self.conversions_mut();
        if let Some(job) = queue.jobs.iter().find(|job| job.id == id) {
            anyhow::ensure!(
                matches!(
                    job.status,
                    ConversionStatus::Done | ConversionStatus::Error | ConversionStatus::Canceled
                ),
                "Conversion active"
            );
            self.inner.db.delete_conversion(id)?;
        }
        Ok(queue.remove_job(id))
    }

    pub fn preferences(&self) -> Result<Option<PreferencesRecord>> {
        self.inner.db.get_preferences()
    }

    pub fn save_preferences(&self, prefs: &PreferencesRecord) -> Result<String> {
        let saved = self.inner.db.save_preferences(prefs)?;
        self.queue_mut().limit = usize::from(prefs.parallel_downloads.clamp(1, 4));
        Ok(saved)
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

    pub fn is_downloading(&self) -> bool {
        !self.queue_mut().workers.is_empty()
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
    policy: dispatch::DispatchPolicy,
    checkpoints: HashMap<String, Instant>,
    workers: HashSet<String>,
    limit: usize,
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
    checkpoints: HashMap<String, Instant>,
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
#[derive(Default)]
pub enum ConversionStatus {
    #[default]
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

impl From<ConversionRecord> for ConversionJob {
    fn from(value: ConversionRecord) -> Self {
        let interrupted = !matches!(value.status.as_str(), "done" | "canceled" | "error");
        Self {
            id: value.id,
            source_path: value.source_path,
            desired_path: value.desired_path,
            output_path: value.target_path,
            params_json: value.params_json.unwrap_or_default(),
            status: match value.status.as_str() {
                "done" => ConversionStatus::Done,
                "canceled" => ConversionStatus::Canceled,
                _ => ConversionStatus::Error,
            },
            progress: value.progress.clamp(0.0, 100.0),
            rate_bps: None,
            eta_sec: None,
            stage: if interrupted {
                Some("error".into())
            } else {
                value.stage
            },
            log_excerpt: value.log_excerpt,
            created_at: value.created_at,
            updated_at: value.updated_at,
            error_message: if interrupted {
                Some("RECOVERED".into())
            } else {
                value.error_message
            },
            duration_sec: value.duration_sec,
            size_bytes: value.size_bytes,
            overwrite: value.overwrite,
            source_kind: value.source_kind,
            target_container: value.target_container,
        }
    }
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
#[derive(Default)]
pub enum Source {
    Youtube,
    Soundcloud,
    Tiktok,
    Twitch,
    Instagram,
    Twitter,
    Rss,
    #[default]
    Unknown,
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
#[derive(Default)]
pub enum JobState {
    #[default]
    Queued,
    Probing,
    Downloading,
    Postproc,
    Done,
    Error,
    Paused,
}

impl JobState {
    pub fn running(&self) -> bool {
        matches!(
            self,
            JobState::Probing | JobState::Downloading | JobState::Postproc
        )
    }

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JobError {
    Recovered,
    SaveFailed,
    LicenseUnknown,
    SourceRefused,
    ServiceUnavailable,
    FormatUnavailable,
    SourceChanged,
    AudioUnavailable,
    FfmpegBlocked,
    FfprobeMissing,
    PlaylistIncomplete,
    PostprocessingFailed,
    YtdlpMissing,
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
            JobError::Recovered => "RECOVERED",
            JobError::SaveFailed => "SAVE_FAILED",
            JobError::LicenseUnknown => "LICENSE_UNKNOWN",
            JobError::SourceRefused => "SOURCE_REFUSED",
            JobError::ServiceUnavailable => "SERVICE_UNAVAILABLE",
            JobError::FormatUnavailable => "FORMAT_UNAVAILABLE",
            JobError::SourceChanged => "SOURCE_CHANGED",
            JobError::AudioUnavailable => "AUDIO_UNAVAILABLE",
            JobError::FfmpegBlocked => "FFMPEG_BLOCKED",
            JobError::FfprobeMissing => "FFPROBE_MISSING",
            JobError::PlaylistIncomplete => "PLAYLIST_INCOMPLETE",
            JobError::PostprocessingFailed => "POSTPROCESSING_FAILED",
            JobError::YtdlpMissing => "YTDLP_MISSING",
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
            "RECOVERED" => Some(JobError::Recovered),
            "SAVE_FAILED" => Some(JobError::SaveFailed),
            "LICENSE_UNKNOWN" => Some(JobError::LicenseUnknown),
            "SOURCE_REFUSED" => Some(JobError::SourceRefused),
            "SERVICE_UNAVAILABLE" => Some(JobError::ServiceUnavailable),
            "FORMAT_UNAVAILABLE" => Some(JobError::FormatUnavailable),
            "SOURCE_CHANGED" => Some(JobError::SourceChanged),
            "AUDIO_UNAVAILABLE" => Some(JobError::AudioUnavailable),
            "FFMPEG_BLOCKED" => Some(JobError::FfmpegBlocked),
            "FFPROBE_MISSING" => Some(JobError::FfprobeMissing),
            "PLAYLIST_INCOMPLETE" => Some(JobError::PlaylistIncomplete),
            "POSTPROCESSING_FAILED" => Some(JobError::PostprocessingFailed),
            "YTDLP_MISSING" => Some(JobError::YtdlpMissing),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collection_cannot_be_queued_without_persisting_its_selected_media() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        let mut job = DownloadJob::new(
            "html5".into(),
            "https://example.org/watch".into(),
            Source::default(),
            TargetKind::Video,
        );
        job.playlist_total = Some(2);
        let tracks = vec![
            (Some("film-A".into()), None, Some(1)),
            (Some("film-B".into()), None, Some(2)),
        ];
        state.db().connection().execute_batch("CREATE TRIGGER refuse_second BEFORE INSERT ON collection_entries WHEN NEW.seq=1 BEGIN SELECT RAISE(ABORT,'simulated'); END;")?;
        assert!(state
            .enqueue_with_collection(job.clone(), &tracks, None)
            .is_err());
        assert!(state.job_state("html5").is_none());
        let count = || {
            state.db().connection().query_row(
                "SELECT (SELECT COUNT(*) FROM collection_entries)+(SELECT COUNT(*) FROM downloads)",
                [],
                |row| row.get::<_, i64>(0),
            )
        };
        assert_eq!(count()?, 0);
        state
            .db()
            .connection()
            .execute_batch("DROP TRIGGER refuse_second")?;
        state.enqueue_with_collection(job, &tracks, None)?;
        assert_eq!(count()?, 3);
        Ok(())
    }

    fn sample_conversion(id: &str) -> ConversionJob {
        ConversionJob::new(
            id.into(),
            "a.wav".into(),
            "a.mp3".into(),
            "{}".into(),
            "audio".into(),
            "mp3".into(),
            false,
        )
    }

    #[test]
    fn canceled_conversions_never_start_or_publish_late_outputs() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        for id in ["queued", "running"] {
            state.enqueue_conversion(sample_conversion(id))?;
            if id == "running" {
                state.update_conversion_status(id, ConversionStatus::Running)?;
                state.update_conversion_progress(id, 12.5, Some(9))?;
            }
            assert!(state.remove_conversion(id).is_err());
            state.update_conversion_status(id, ConversionStatus::Canceled)?;
            assert!(state
                .update_conversion_status(id, ConversionStatus::Running)?
                .is_none());
            assert!(state.update_conversion_progress(id, 87.0, None)?.is_none());
            assert!(state
                .finish_conversion(id, 12, || panic!("Canceled job published"))
                .unwrap()
                .is_none());
            assert!(state.update_conversion_error(id, "late".into())?.is_none());
        }
        assert!(state
            .inner
            .db
            .list_conversions()?
            .iter()
            .all(|record| record.status == "canceled"));
        Ok(())
    }

    #[test]
    fn interrupted_download_is_persisted_for_explicit_resume() -> Result<()> {
        let db = Database::memory()?;
        let mut job = test_job();
        job.state = JobState::Downloading;
        job.progress = 47.0;
        job.eta_sec = Some(10);
        db.upsert_download(&job)?;
        let state = AppState::from_database(db);
        let persisted = state.inner.db.list_downloads()?.remove(0);
        assert!(matches!(persisted.state, JobState::Error));
        assert!(matches!(persisted.error, Some(JobError::Recovered)));
        assert_eq!(persisted.progress, 47.0);
        assert_eq!(persisted.eta_sec, None);
        assert!(state.reserve_download().is_none());
        state.resume_job(&job.id)?;
        assert_eq!(state.reserve_download().as_deref(), Some(job.id.as_str()));
        Ok(())
    }

    #[test]
    fn interrupted_conversion_is_restored_without_running_again() -> Result<()> {
        let db = Database::memory()?;
        db.upsert_conversion(&sample_conversion("old"))?;
        let state = AppState::from_database(db);
        let jobs = state.conversions_snapshot();
        assert!(matches!(jobs[0].status, ConversionStatus::Error));
        assert_eq!(jobs[0].error_message.as_deref(), Some("RECOVERED"));
        assert_eq!(state.inner.db.list_conversions()?[0].status, "error");
        Ok(())
    }

    #[test]
    fn removing_library_folder_never_deletes_user_files() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        let root = tempfile::tempdir()?;
        let folder = root.path().join("family");
        std::fs::create_dir_all(folder.join("private"))?;
        let media = folder.join("song.mp3");
        let untouched = folder.join("private").join("document.txt");
        std::fs::write(&media, b"song")?;
        std::fs::write(&untouched, b"untouched")?;
        let record = FolderRecord {
            id: "one".into(),
            name: "family".into(),
            kind: "mixed".into(),
            path: folder.display().to_string(),
            created_at: utc_now_string(),
            updated_at: utc_now_string(),
        };
        state.upsert_folder(&record)?;
        let mut job = test_job();
        job.folder_id = Some(record.id.clone());
        job.folder_path = Some(record.path.clone());
        job.path = Some(media.display().to_string());
        state.enqueue_job(job)?;
        let events = state.delete_folder("one")?;
        assert_eq!(events.len(), 1);
        assert!(events[0].folder_id.is_none());
        assert!(state.folders()?.is_empty());
        assert!(state.inner.db.list_downloads()?[0].folder_id.is_none());
        assert_eq!(std::fs::read(&media)?, b"song");
        assert_eq!(std::fs::read(&untouched)?, b"untouched");
        Ok(())
    }

    fn test_job() -> DownloadJob {
        DownloadJob::new(
            "job".into(),
            "https://example.org/song".into(),
            Source::Youtube,
            TargetKind::Audio,
        )
    }

    #[test]
    fn playlist_memberships_commit_as_one_change_or_not_at_all() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        let link = crate::online::save_record(
            &state,
            crate::online::SavedLink {
                url: "https://example.org/episode".into(),
                kind: "audio".into(),
                title: "Un titre".into(),
                ..Default::default()
            },
            None,
        )
        .map_err(anyhow::Error::msg)?;
        let ids = vec![link.id];
        let (a, _) = state.edit_playlist(PlaylistEdit::Collect {
            ids: ids.clone(),
            name: "Une".into(),
        })?;
        let (b, _) = state.edit_playlist(PlaylistEdit::Collect {
            ids: vec![],
            name: "Deux".into(),
        })?;
        let payload = |target: &str| {
            serde_json::from_value::<PlaylistEdit>(serde_json::json!({
               "action":"classify","ids":ids,"create":"Trois","targets":{ (a.id.clone()): false, (target): true }
            }))
        };
        assert!(state.edit_playlist(payload("obsolete")?).is_err());
        assert_eq!(state.playlists()?.len(), 2);
        assert_eq!(
            state
                .playlists()?
                .iter()
                .find(|l| l.id == a.id)
                .unwrap()
                .item_ids,
            ids
        );
        let (created, _) = state.edit_playlist(payload(&b.id)?)?;
        let lists = state.playlists()?;
        assert_eq!(lists.len(), 3);
        assert!(lists
            .iter()
            .find(|l| l.id == a.id)
            .unwrap()
            .item_ids
            .is_empty());
        for id in [&b.id, &created.id] {
            assert_eq!(lists.iter().find(|l| &l.id == id).unwrap().item_ids, ids);
        }
        Ok(())
    }

    #[test]
    fn playlist_edits_keep_unpublished_transfer_intent_out_of_local_memberships() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        let (list, _) = state.edit_playlist(PlaylistEdit::Collect {
            ids: vec![],
            name: "Cible".into(),
        })?;
        let mut job = test_job();
        job.playlist_id = Some(list.id.clone());
        job.playlist_name = Some(list.name.clone());
        state.enqueue_job(job)?;
        for phase in [
            JobState::Queued,
            JobState::Probing,
            JobState::Downloading,
            JobState::Paused,
            JobState::Queued,
            JobState::Error,
        ] {
            state.update_job_state("job", phase.clone())?;
            let name = format!("Cible {}", phase.as_str());
            state.edit_playlist(PlaylistEdit::Rename {
                id: list.id.clone(),
                name: name.clone(),
            })?;
            let (other, _) = state.edit_playlist(PlaylistEdit::Collect {
                ids: vec![],
                name: "Autre".into(),
            })?;
            state.edit_playlist(PlaylistEdit::Delete { id: other.id })?;
            for item in [
                state.get_job("job").unwrap(),
                state.db().list_downloads()?.remove(0),
            ] {
                assert_eq!(item.playlist_id.as_deref(), Some(list.id.as_str()));
                assert_eq!(item.playlist_name.as_deref(), Some(name.as_str()));
            }
            assert_eq!(
                crate::intake::chosen_playlist(&state, "job")?.as_deref(),
                Some(list.id.as_str())
            );
            assert!(state.playlists()?[0].item_ids.is_empty());
        }
        state.edit_playlist(PlaylistEdit::Delete {
            id: list.id.clone(),
        })?;
        assert!(state.get_job("job").unwrap().playlist_name.is_none());
        assert_eq!(
            crate::intake::chosen_playlist(&state, "job")?.as_deref(),
            Some(list.id.as_str())
        );
        Ok(())
    }

    #[test]
    fn playlist_changes_commit_once_and_never_resurrect_a_removed_badge() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        state.enqueue_job(test_job())?;
        let mut a = PlaylistRecord {
            id: "a".into(),
            name: "Ocean".into(),
            item_ids: vec!["job".into(), "fs-test".into()],
            created_at: utc_now_string(),
            updated_at: utc_now_string(),
        };
        let mut b = a.clone();
        b.id = "b".into();
        b.name = "Jazz".into();
        assert_eq!(state.save_playlists(&[a.clone(), b.clone()])?.len(), 1);
        assert!(state.save_playlists(&[a.clone(), b.clone()])?.is_empty());
        a.name = "Changed".into();
        assert!(state.save_playlists(&[a.clone(), a.clone()]).is_err());
        assert_eq!(state.playlists()?.len(), 2);
        assert_eq!(
            state.inner.db.list_downloads()?[0].playlist_name.as_deref(),
            Some("Ocean")
        );
        assert_eq!(
            state.get_job("job").unwrap().playlist_name.as_deref(),
            Some("Ocean")
        );
        assert_eq!(
            state.save_playlists(&[b])?[0].playlist_name.as_deref(),
            Some("Jazz")
        );
        assert!(state.save_playlists(&[])?[0].playlist_id.is_none());
        assert!(state.inner.db.list_downloads()?[0].playlist_id.is_none());
        assert!(state.playlists()?.is_empty());
        Ok(())
    }

    #[test]
    fn failed_conversion_is_never_a_completed_track() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        state.enqueue_job(test_job())?;
        state.update_job_state("job", JobState::Probing)?;
        state.update_job_progress("job", 100.0, None, Some(0))?;
        assert!(matches!(state.job_state("job"), Some(JobState::Postproc)));
        assert!(state.inner.db.list_library_items()?.is_empty());
        state.modify_job_if("job", JobState::running, |job| {
            job.state = JobState::Error;
            job.error = Some(JobError::PostprocessingFailed);
        })?;
        assert!(state
            .update_job_progress("job", 100.0, None, None)?
            .is_none());
        assert!(state.inner.db.list_library_items()?.is_empty());
        let restored = state.inner.db.list_downloads()?;
        assert!(matches!(
            restored[0].error,
            Some(JobError::PostprocessingFailed)
        ));
        Ok(())
    }

    #[test]
    fn pause_cancel_and_retry_ignore_late_events() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        state.enqueue_job(test_job())?;
        state.update_job_state("job", JobState::Probing)?;
        state.update_job_progress("job", 23.0, Some(10000), Some(20))?;
        state.update_job_state("job", JobState::Paused)?;
        assert!(state
            .update_job_progress("job", 90.0, None, None)?
            .is_none());
        assert!(state.update_job_state("job", JobState::Postproc)?.is_none());
        assert_eq!(state.inner.db.list_downloads()?[0].progress, 23.0);
        assert!(state.resume_job("job")?.is_some());
        assert!(state.resume_job("job")?.is_none());
        assert!(state
            .update_job_progress("job", 60.0, None, None)?
            .is_none());
        state.cancel_job("job")?;
        assert!(state.update_job_state("job", JobState::Done)?.is_none());
        assert!(matches!(
            state.get_job("job").unwrap().error,
            Some(JobError::Interrupted)
        ));
        state.remove_job("job")?;
        assert!(state.inner.db.list_downloads()?.is_empty());
        Ok(())
    }

    #[test]
    fn queue_batches_preserve_other_states_and_flush_recent_progress() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        for id in ["first", "second", "canceled", "done"] {
            let mut job = test_job();
            job.id = id.into();
            state.enqueue_job(job)?;
        }
        state.update_job_state("first", JobState::Probing)?;
        state.update_job_progress("first", 12.0, None, None)?;
        state.update_job_progress("first", 36.0, None, None)?;
        state.cancel_job("canceled")?;
        state.update_job_state("done", JobState::Probing)?;
        state.update_job_state("done", JobState::Done)?;
        let ids = || HashSet::from(["first".into(), "canceled".into(), "done".into()]);
        assert_eq!(state.control_jobs(ids(), QueueAction::Pause)?, 1);
        assert_eq!(
            state
                .inner
                .db
                .list_downloads()?
                .into_iter()
                .find(|j| j.id == "first")
                .unwrap()
                .progress,
            36.0
        );
        assert!(matches!(state.job_state("second"), Some(JobState::Queued)));
        assert_eq!(state.control_jobs(ids(), QueueAction::Resume)?, 1);
        assert_eq!(state.control_jobs(ids(), QueueAction::Retry)?, 0);
        assert_eq!(state.control_jobs(ids(), QueueAction::Clear)?, 1);
        assert_eq!(state.queue_snapshot().len(), 3);
        assert_eq!(state.library_items()?.len(), 1);
        assert!(state.fail_unpersisted_job("first").is_some());
        assert_eq!(state.reserve_download().as_deref(), Some("second"));
        assert_eq!(state.control_jobs(ids(), QueueAction::Retry)?, 1);
        Ok(())
    }

    #[test]
    fn queue_obeys_limit_and_waits_for_previous_process() -> Result<()> {
        let state = AppState::from_database(Database::memory()?);
        for id in ["a", "b", "c"] {
            let mut job = test_job();
            job.id = id.into();
            state.enqueue_job(job)?;
        }
        assert_eq!(state.reserve_download().as_deref(), Some("a"));
        assert_eq!(state.reserve_download().as_deref(), Some("b"));
        assert!(state.reserve_download().is_none());
        state.update_job_state("a", JobState::Paused)?;
        state.resume_job("a")?;
        assert!(state.reserve_download().is_none());
        state.save_preferences(&PreferencesRecord {
            parallel_downloads: 3,
            ..Default::default()
        })?;
        assert_eq!(state.preferences()?.unwrap().parallel_downloads, 3);
        assert_eq!(state.reserve_download().as_deref(), Some("c"));
        state.release_download("a");
        assert_eq!(state.reserve_download().as_deref(), Some("a"));
        Ok(())
    }

    #[test]
    fn playlist_edits_are_atomic_and_preserve_unrelated_changes() -> Result<()> {
        let db = Database::memory()?;
        for id in ["a", "b", "c"] {
            let mut job = test_job();
            job.id = id.into();
            job.state = JobState::Done;
            job.path = Some(format!("/local/{id}.mp3"));
            db.upsert_download(&job)?;
        }
        let state = AppState::from_database(db);
        let create = |name: &str, ids: &[&str]| {
            state.edit_playlist(PlaylistEdit::Create {
                name: name.into(),
                ids: ids.iter().map(|id| id.to_string()).collect(),
            })
        };
        let (a, _) = create("  Playlist A  ", &["a", "b"])?;
        assert_eq!(a.name, "Playlist A");
        let (b, moved) = create("B", &["c", "a", "c"])?;
        assert_eq!(moved.len(), 2);
        assert!(create("  ", &[]).is_err());
        assert!(create("invalide", &["b", "stale"]).is_err());
        assert!(state
            .edit_playlist(PlaylistEdit::Rename {
                id: b.id.clone(),
                name: "\n".into()
            })
            .is_err());
        assert!(state
            .edit_playlist(PlaylistEdit::Delete { id: "stale".into() })
            .is_err());
        let (_, changed) = state.edit_playlist(PlaylistEdit::Rename {
            id: a.id.clone(),
            name: "Nouveau nom".into(),
        })?;
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].id, "b");
        assert_eq!(changed[0].playlist_name.as_deref(), Some("Nouveau nom"));
        let all = state.playlists()?;
        assert_eq!(all.len(), 2);
        assert_eq!(all.iter().find(|p| p.id == a.id).unwrap().item_ids, ["b"]);
        assert_eq!(
            all.iter().find(|p| p.id == b.id).unwrap().item_ids,
            ["c", "a"]
        );
        let (_, detached) = state.edit_playlist(PlaylistEdit::Delete { id: b.id })?;
        assert_eq!(detached.len(), 2);
        assert!(detached
            .iter()
            .all(|job| job.playlist_id.is_none() && job.playlist_name.is_none()));
        assert_eq!(state.playlists()?.len(), 1);
        assert_eq!(
            state
                .selected_media_paths(&HashSet::from(["a".into(), "b".into(), "c".into()]))?
                .len(),
            3
        );
        Ok(())
    }

    #[test]
    fn playlist_batch_preserves_order_and_rejects_stale_selections() -> Result<()> {
        let db = Database::memory()?;
        for id in ["a", "b", "c", "d"] {
            let mut job = test_job();
            job.id = id.to_owned();
            job.state = JobState::Done;
            job.path = Some(format!("/local/{id}.mp3"));
            db.upsert_download(&job)?;
        }
        let state = AppState::from_database(db);
        let first = PlaylistRecord {
            id: "one".into(),
            name: "Matin".into(),
            item_ids: vec!["a".into(), "d".into()],
            created_at: utc_now_string(),
            updated_at: utc_now_string(),
        };
        let second = PlaylistRecord {
            id: "two".into(),
            name: "Soir".into(),
            item_ids: vec!["c".into()],
            ..first.clone()
        };
        state.save_playlists(&[first, second])?;
        let selection = vec!["b".to_owned(), "c".into(), "a".into(), "b".into()];
        let (title, jobs) = state.assign_playlist(selection.clone(), Some("two"))?;
        assert_eq!(title.as_deref(), Some("Soir"));
        assert_eq!(jobs.len(), 2);
        assert!(state
            .assign_playlist(selection.clone(), Some("two"))?
            .1
            .is_empty());
        assert!(state
            .assign_playlist(selection.clone(), Some("absent"))
            .is_err());
        assert!(state
            .assign_playlist(vec!["a".into(), "missing".into()], None)
            .is_err());
        let lists = state.playlists()?;
        assert_eq!(
            lists.iter().find(|p| p.id == "one").unwrap().item_ids,
            ["d"]
        );
        assert_eq!(
            lists.iter().find(|p| p.id == "two").unwrap().item_ids,
            ["c", "b", "a"]
        );
        let (title, detached) = state.assign_playlist(selection, None)?;
        assert!(title.is_none());
        assert_eq!(detached.len(), 3);
        assert!(state
            .playlists()?
            .iter()
            .find(|p| p.id == "two")
            .unwrap()
            .item_ids
            .is_empty());
        assert_eq!(
            state.get_job("d").unwrap().playlist_id.as_deref(),
            Some("one")
        );
        Ok(())
    }

    #[test]
    fn removal_batch_does_not_commit_partial_changes_or_active_jobs() -> Result<()> {
        let db = Database::memory()?;
        for id in ["a", "b", "active"] {
            let mut job = test_job();
            job.id = id.into();
            if id != "active" {
                job.state = JobState::Done;
            }
            job.path = Some(format!("/local/{id}.mp3"));
            db.upsert_download(&job)?;
            db.upsert_download_meta(&DownloadMetaRecord::from_job(&job))?;
            db.set_favorite(id, true)?;
        }
        let state = AppState::from_database(db);
        let ids = HashSet::from(["a".to_owned(), "b".to_owned()]);
        assert_eq!(state.selected_media_paths(&ids)?.len(), 2);
        let mut invalid = ids.clone();
        invalid.insert("active".into());
        assert!(state.selected_media_paths(&invalid).is_err());
        assert!(state.remove_library_media(&invalid, &[], &[]).is_err());
        let mut playlist = PlaylistRecord {
            id: "list".into(),
            name: "Ocean".into(),
            item_ids: vec!["a".into(), "b".into(), "next".into()],
            created_at: utc_now_string(),
            updated_at: utc_now_string(),
        };
        state.save_playlists(&[playlist.clone()])?;
        playlist.item_ids = vec!["next".into()];
        let mut stale = playlist.clone();
        stale.id = "missing".into();
        assert!(state.remove_library_media(&ids, &[], &[stale]).is_err());
        assert_eq!(state.inner.db.list_library_items()?.len(), 2);
        assert_eq!(state.favorites()?.len(), 3);
        assert_eq!(state.queue_snapshot().len(), 3);
        assert_eq!(state.playlists()?[0].item_ids.len(), 3);
        assert_eq!(state.remove_library_media(&ids, &[], &[playlist])?.len(), 2);
        assert!(state.inner.db.list_library_items()?.is_empty());
        assert_eq!(state.favorites()?, vec!["active"]);
        assert_eq!(state.queue_snapshot().len(), 1);
        assert_eq!(state.playlists()?[0].item_ids, vec!["next"]);
        Ok(())
    }

    #[test]
    fn favorites_survive_queue_cleanup_and_do_not_duplicate() -> Result<()> {
        let db = Database::memory()?;
        let mut job = test_job();
        job.state = JobState::Done;
        db.upsert_download(&job)?;
        db.set_favorite("job", true)?;
        db.set_favorite("job", true)?;
        db.hide_completed("job")?;
        let state = AppState::from_database(db);
        assert_eq!(state.favorites()?, vec!["job"]);
        state.set_favorite("job", false)?;
        assert!(state.favorites()?.is_empty());
        Ok(())
    }

    #[test]
    fn clearing_history_preserves_library_and_metadata_after_restart() -> Result<()> {
        let db = Database::memory()?;
        let mut job = test_job();
        job.state = JobState::Done;
        job.title = Some("Manoir".into());
        db.upsert_download(&job)?;
        db.upsert_download_meta(&DownloadMetaRecord::from_job(&job))?;
        let state = AppState::from_database(db);
        state.remove_job("job")?;
        assert!(state.inner.db.list_downloads()?.is_empty());
        let rows = state.inner.db.list_library_items()?;
        assert_eq!(
            rows[0].meta.as_ref().unwrap().title.as_deref(),
            Some("Manoir")
        );
        state.remove_library_media(&["job".to_owned()].into_iter().collect(), &[], &[])?;
        assert!(state.inner.db.list_library_items()?.is_empty());
        Ok(())
    }

    #[test]
    fn joined_library_keeps_legacy_rows_without_metadata() -> Result<()> {
        let db = Database::memory()?;
        let mut job = test_job();
        job.state = JobState::Done;
        job.title = Some("Veillée".into());
        job.duration_sec = Some(5613);
        db.upsert_download(&job)?;
        db.upsert_download_meta(&DownloadMetaRecord::from_job(&job))?;
        job.id = "legacy".into();
        db.upsert_download(&job)?;
        let rows = db.list_library_items()?;
        assert_eq!(rows.len(), 2);
        let meta = rows
            .iter()
            .find(|r| r.id == "job")
            .unwrap()
            .meta
            .as_ref()
            .unwrap();
        assert_eq!(meta.title.as_deref(), Some("Veillée"));
        assert_eq!(meta.duration_sec, Some(5613));
        assert!(rows.iter().any(|r| r.id == "legacy" && r.meta.is_none()));
        Ok(())
    }
}
