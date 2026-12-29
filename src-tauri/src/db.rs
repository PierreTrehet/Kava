use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use anyhow::{Context, Result};
use directories::ProjectDirs;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::{
    media::normalize_source,
    state::{
        AudioFormat, ConversionJob, DownloadJob, JobError, JobState, Source, TargetKind,
        VideoFormat,
    },
};

pub(crate) enum DownloadInsert {
    Queued,
    Existing,
    SourceChanged,
}

// A transfer can have an intended destination before it has a local copy.
// Keep that intent separate from the library's actual ordered memberships.
pub(crate) struct PendingDestinations(HashMap<String, (String, Option<String>)>);

impl PendingDestinations {
    pub(crate) fn for_download<'a>(
        &'a self,
        id: &str,
        published: Option<(&'a str, &'a str)>,
    ) -> (Option<&'a str>, Option<&'a str>) {
        match self.0.get(id) {
            Some((target, name)) => (Some(target.as_str()), name.as_deref()),
            None => published.unzip(),
        }
    }
}

/// A cheap guard against acting on a replacement at the same path between
/// index refreshes. Legacy databases can lack size or valid timestamps.
/// This is not a content digest. Keep the full hash checks on copies.
#[derive(Clone, Debug, Default)]
pub(crate) struct FileSnapshot {
    bytes: Option<u64>,
    indexed: Option<String>,
}

impl FileSnapshot {
    pub fn new(bytes: Option<u64>, indexed: Option<String>) -> Self {
        Self { bytes, indexed }
    }

    pub fn matches(&self, meta: &std::fs::Metadata) -> bool {
        if self.bytes.is_some_and(|bytes| bytes != meta.len()) {
            return false;
        }
        let Some(at) = self
            .indexed
            .as_deref()
            .and_then(|raw| OffsetDateTime::parse(raw, &Rfc3339).ok())
        else {
            return true;
        };
        [meta.modified(), meta.created()]
            .into_iter()
            .flatten()
            .all(|stamp| OffsetDateTime::from(stamp) <= at)
    }
}

pub(crate) struct IndexedFile {
    pub id: String,
    pub path: Option<String>,
    pub snapshot: FileSnapshot,
}

#[derive(Debug, Clone)]
pub struct LibraryRecord {
    pub meta: Option<DownloadMetaRecord>,
    pub id: String,
    pub video_id: Option<String>,
    pub source: Source,
    pub target: TargetKind,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub license_label: Option<String>,
    pub thumb_url: Option<String>,
    pub webpage_url: Option<String>,
    pub path: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub updated_at: Option<String>,
    pub created_at: String,
    pub playlist_id: Option<String>,
    pub playlist_name: Option<String>,
    pub folder_id: Option<String>,
    pub folder_name: Option<String>,
    pub folder_path: Option<String>,
    pub folder_kind: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DownloadMetaRecord {
    pub id: String,
    pub video_id: Option<String>,
    pub source: String,
    pub webpage_url: Option<String>,
    pub thumb_url: Option<String>,
    pub license_label: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct PlaylistRecord {
    pub id: String,
    pub name: String,
    pub item_ids: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct FolderRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LibraryCacheRecord {
    pub id: String,
    pub video_id: Option<String>,
    pub source: String,
    pub source_label: Option<String>,
    pub kind: String,
    pub title: String,
    pub uploader: String,
    pub license_label: Option<String>,
    pub path: String,
    pub artwork_path: Option<String>,
    pub webpage_url: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub created_at: String,
    pub playlist_id: Option<String>,
    pub playlist_name: Option<String>,
    pub folder_id: Option<String>,
    pub folder_name: Option<String>,
    pub folder_path: Option<String>,
    pub folder_kind: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct PreferencesRecord {
    pub out_dir: Option<String>,
    pub audio_dir: Option<String>,
    pub video_dir: Option<String>,
    pub audio_default: Option<String>,
    pub video_default: Option<String>,
    pub download_quality: Option<String>,
    pub parallel_downloads: u8,
    pub theme: Option<String>,
    pub lang: Option<String>,
    pub lang_auto: bool,
    pub updates_auto: bool,
    pub filename_tpl: Option<String>,
    pub norm_loudness: Option<i64>,
    pub telemetry: Option<i64>,
    pub saved_at: Option<String>,
}

impl Default for PreferencesRecord {
    fn default() -> Self {
        Self {
            out_dir: None,
            audio_dir: None,
            video_dir: None,
            audio_default: None,
            video_default: None,
            download_quality: None,
            parallel_downloads: 2,
            theme: None,
            lang: None,
            lang_auto: true,
            updates_auto: true,
            filename_tpl: None,
            norm_loudness: None,
            telemetry: None,
            saved_at: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LicenseRecord {
    pub token: Option<String>,
    pub plan: Option<String>,
    pub status: Option<String>,
    pub expires_at: Option<String>,
    pub last_checked_at: Option<String>,
    pub device_count: Option<i64>,
    pub device_limit: Option<i64>,
    pub email: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ConversionRecord {
    pub id: String,
    pub source_path: String,
    pub desired_path: String,
    pub source_kind: String,
    pub target_container: String,
    pub target_path: Option<String>,
    pub params_json: Option<String>,
    pub status: String,
    pub stage: Option<String>,
    pub progress: f32,
    pub log_excerpt: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub error_message: Option<String>,
    pub duration_sec: Option<u64>,
    pub size_bytes: Option<u64>,
    pub overwrite: bool,
}

pub struct Database {
    conn: Mutex<Connection>,
}

impl DownloadMetaRecord {
    pub fn from_job(job: &DownloadJob) -> Self {
        let webpage_url = job
            .webpage_url
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                let trimmed = job.url.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(job.url.clone())
                }
            });

        let mut source = job.source.as_str().to_string();
        if source == "unknown" {
            if let Some(ref url) = webpage_url {
                let normalized = normalize_source(url);
                if normalized != "unknown" {
                    source = normalized.to_string();
                }
            }
            if source == "unknown" {
                let normalized = normalize_source(&job.url);
                if normalized != "unknown" {
                    source = normalized.to_string();
                }
            }
        }

        let title = job.title.clone().filter(|value| !value.trim().is_empty());
        let uploader = job
            .uploader
            .clone()
            .filter(|value| !value.trim().is_empty());

        Self {
            id: job.id.clone(),
            video_id: job.video_id.clone(),
            source,
            webpage_url,
            thumb_url: job.thumb_url.clone(),
            license_label: job.license_label.clone(),
            title,
            uploader,
            duration_sec: job.duration_sec,
            size_bytes: job.size_bytes,
            created_at: job.created_at.clone(),
            updated_at: job.updated_at.clone(),
        }
    }
}

// Increment when the schema gains required tables, including additive changes.
// Version 1 shipped in 0.4.11 and does not contain saved links.
const SCHEMA_VERSION: u32 = 2;

#[derive(Debug)]
pub(crate) struct NewerLibrary;
impl std::fmt::Display for NewerLibrary {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This library requires a newer version of Kava")
    }
}
impl std::error::Error for NewerLibrary {}

impl Database {
    pub fn new() -> Result<Self> {
        let base_dir = resolve_data_dir()?;
        std::fs::create_dir_all(&base_dir).context("unable to create data directory")?;
        Self::open_in(&base_dir)
    }

    pub(crate) fn connection(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.conn.lock()
    }

    pub(crate) fn open_in(base_dir: &std::path::Path) -> Result<Self> {
        let path = base_dir.join("kava.db");
        let conn = Connection::open(path).context("failed to open sqlite connection")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "trusted_schema", false)?;
        let version: u32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version < SCHEMA_VERSION && conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='downloads')",[],|row|row.get::<_,bool>(0))? {
            // Only back up an existing library. VACUUM INTO includes committed
            // changes even when an older installation used a WAL.
            let backups = base_dir.join("backups");
            std::fs::create_dir_all(&backups)?;
            anyhow::ensure!(!backups.is_symlink(), "Invalid backup directory");
            let backup = tempfile::NamedTempFile::new_in(&backups)?;
            conn.execute("VACUUM INTO ?1", params![backup.path().to_str().context("Invalid backup path")?])
                .context("Could not back up the previous library")?;
            backup.as_file().sync_all()?;
            let check = Connection::open_with_flags(backup.path(), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            anyhow::ensure!(check.query_row("PRAGMA quick_check",[],|r|r.get::<_,String>(0))? == "ok", "Backup verification failed");
            drop(check);
            backup.persist_noclobber(backups.join(format!("kava-before-v{SCHEMA_VERSION}-{}.db", uuid::Uuid::new_v4())))?;
        }
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.ensure_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub(crate) fn memory() -> Result<Self> {
        let db = Self {
            conn: Mutex::new(Connection::open_in_memory()?),
        };
        db.ensure_schema()?;
        Ok(db)
    }

    fn ensure_schema(&self) -> Result<()> {
        let statements = [
            r#"CREATE TABLE IF NOT EXISTS downloads (
                id TEXT PRIMARY KEY,
                video_id TEXT,
                source TEXT CHECK(source IN ('youtube','soundcloud','tiktok','twitch','instagram','twitter','rss','unknown')),
                kind TEXT CHECK(kind IN ('audio','video')),
                url TEXT,
                title TEXT,
                uploader TEXT,
                license_label TEXT,
                thumb_url TEXT,
                webpage_url TEXT,
                audio_fmt TEXT,
                video_fmt TEXT,
                queue_hidden INTEGER NOT NULL DEFAULT 0,
                status TEXT CHECK(status IN ('queued','probing','downloading','postproc','paused','done','error')),
                progress REAL,
                rate_bps INTEGER,
                eta_sec INTEGER,
                fmt TEXT,
                path TEXT,
                duration_sec INTEGER,
                size_bytes INTEGER,
                playlist_total INTEGER,
                playlist_completed INTEGER,
                playlist_items TEXT,
                created_at TEXT,
                updated_at TEXT,
                error_code TEXT,
                playlist_id TEXT,
                playlist_name TEXT,
                folder_id TEXT,
                folder_name TEXT,
                folder_path TEXT,
                folder_kind TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS thumbnails (
                id TEXT PRIMARY KEY,
                video_id TEXT,
                local_path TEXT,
                source_url TEXT,
                w INTEGER,
                h INTEGER,
                created_at TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS download_meta (
                id TEXT PRIMARY KEY,
                video_id TEXT,
                source TEXT,
                webpage_url TEXT,
                thumb_url TEXT,
                license_label TEXT,
                title TEXT,
                uploader TEXT,
                duration_sec INTEGER,
                size_bytes INTEGER,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS prefs (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                out_dir TEXT,
                audio_dir TEXT,
                video_dir TEXT,
                audio_default TEXT,
                video_default TEXT,
                download_quality TEXT,
                parallel_downloads INTEGER NOT NULL DEFAULT 2,
                theme TEXT,
                lang TEXT,
                lang_auto INTEGER,
                updates_auto INTEGER,
                filename_tpl TEXT,
                norm_loudness INTEGER,
                telemetry INTEGER,
                saved_at TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS license (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                token TEXT,
                plan TEXT,
                status TEXT,
                expires_at TEXT,
                last_checked_at TEXT,
                device_count INTEGER,
                device_limit INTEGER,
                email TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS feeds (
                id TEXT PRIMARY KEY,
                url TEXT UNIQUE,
                title TEXT,
                last_sync_at TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_playlists (
                id TEXT PRIMARY KEY,
                name TEXT,
                item_ids TEXT,
                created_at TEXT,
                updated_at TEXT
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT CHECK(kind IN ('audio','video','mixed')) NOT NULL,
                path TEXT UNIQUE NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS saved_links (
                id TEXT PRIMARY KEY NOT NULL,
                url TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('audio','video')),
                part INTEGER NOT NULL DEFAULT 0,
                identity TEXT NOT NULL,
                data TEXT NOT NULL,
                UNIQUE(identity,kind)
            );"#,
            r#"CREATE TABLE IF NOT EXISTS collection_sources (
                source_id TEXT PRIMARY KEY, url TEXT NOT NULL, playlist_id TEXT NOT NULL, source_order TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS collection_entries (
                job_id TEXT NOT NULL, seq INTEGER NOT NULL, media_id TEXT, page TEXT, source_video TEXT, part INTEGER,
                PRIMARY KEY(job_id,seq)
            );"#,
            r#"CREATE INDEX IF NOT EXISTS collection_media ON collection_entries(media_id);"#,
            r#"CREATE TABLE IF NOT EXISTS media_tags (
                id TEXT PRIMARY KEY, path TEXT NOT NULL, size_bytes INTEGER, data TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_details (
                id TEXT PRIMARY KEY NOT NULL,
                data TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS missing_media (id TEXT PRIMARY KEY NOT NULL);"#,
            r#"CREATE TABLE IF NOT EXISTS transfer_destinations (
                id TEXT PRIMARY KEY NOT NULL, playlist_id TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_options (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_favorites (
                id TEXT PRIMARY KEY NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS library_cache (
                id TEXT PRIMARY KEY,
                video_id TEXT,
                source TEXT NOT NULL,
                source_label TEXT,
                kind TEXT CHECK(kind IN ('audio','video')) NOT NULL,
                title TEXT NOT NULL,
                uploader TEXT NOT NULL,
                license_label TEXT,
                path TEXT NOT NULL UNIQUE,
                artwork_path TEXT,
                webpage_url TEXT,
                duration_sec INTEGER,
                size_bytes INTEGER,
                created_at TEXT NOT NULL,
                playlist_id TEXT,
                playlist_name TEXT,
                folder_id TEXT,
                folder_name TEXT,
                folder_path TEXT,
                folder_kind TEXT,
                updated_at TEXT NOT NULL
            );"#,
            r#"CREATE TABLE IF NOT EXISTS conversions (
                id TEXT PRIMARY KEY,
                source_path TEXT NOT NULL,
                desired_path TEXT NOT NULL,
                source_kind TEXT NOT NULL,
                target_container TEXT NOT NULL,
                target_path TEXT,
                params_json TEXT,
                status TEXT CHECK(status IN ('queued','running','paused','error','done','canceled')),
                stage TEXT,
                progress REAL,
                rate_bps INTEGER,
                eta_sec INTEGER,
                log_excerpt TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                error_message TEXT,
                duration_sec INTEGER,
                size_bytes INTEGER,
                overwrite INTEGER DEFAULT 0
            );"#,
        ];

        let mut conn = self.conn.lock();
        let version: u32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        anyhow::ensure!(version <= SCHEMA_VERSION, NewerLibrary);
        if version == SCHEMA_VERSION {
            return Ok(());
        }
        let tx = conn.transaction()?;
        for statement in &statements {
            tx.execute(statement, [])
                .context("failed to create library tables")?;
        }
        // Column names and types are compile-time migration definitions. A
        // failed ALTER rolls back the entire migration, including its version.
        for (table, columns) in [
            (
                "downloads",
                &[
                    "url TEXT",
                    "audio_fmt TEXT",
                    "video_fmt TEXT",
                    "progress REAL",
                    "rate_bps INTEGER",
                    "eta_sec INTEGER",
                    "thumb_url TEXT",
                    "playlist_total INTEGER",
                    "playlist_completed INTEGER",
                    "playlist_items TEXT",
                    "playlist_id TEXT",
                    "playlist_name TEXT",
                    "folder_id TEXT",
                    "folder_name TEXT",
                    "folder_path TEXT",
                    "folder_kind TEXT",
                    "queue_hidden INTEGER NOT NULL DEFAULT 0",
                ][..],
            ),
            (
                "conversions",
                &[
                    "desired_path TEXT",
                    "source_kind TEXT",
                    "target_container TEXT",
                    "target_path TEXT",
                    "params_json TEXT",
                    "status TEXT",
                    "stage TEXT",
                    "progress REAL",
                    "rate_bps INTEGER",
                    "eta_sec INTEGER",
                    "log_excerpt TEXT",
                    "error_message TEXT",
                    "duration_sec INTEGER",
                    "size_bytes INTEGER",
                    "overwrite INTEGER DEFAULT 0",
                ][..],
            ),
            (
                "prefs",
                &[
                    "audio_dir TEXT",
                    "video_dir TEXT",
                    "download_quality TEXT",
                    "parallel_downloads INTEGER NOT NULL DEFAULT 2",
                    "lang_auto INTEGER",
                    "updates_auto INTEGER",
                    "saved_at TEXT",
                ][..],
            ),
            ("license", &["email TEXT"][..]),
        ] {
            let existing = tx
                .prepare("SELECT name FROM pragma_table_info(?1)")?
                .query_map([table], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
            for &column in columns {
                let (name, _) = column.split_once(' ').expect("declared column type");
                if !existing.contains(name) {
                    tx.execute(&format!("ALTER TABLE {table} ADD COLUMN {column}"), [])?;
                }
            }
        }
        // library_cache.path is already indexed by its UNIQUE constraint.
        tx.execute_batch("CREATE INDEX IF NOT EXISTS downloads_status_created ON downloads(status, created_at DESC);
            CREATE INDEX IF NOT EXISTS downloads_path ON downloads(path);
            CREATE INDEX IF NOT EXISTS library_cache_path_nocase ON library_cache(path COLLATE NOCASE);
            CREATE INDEX IF NOT EXISTS active_queue_time ON downloads(datetime(created_at), datetime(updated_at)) WHERE queue_hidden=0;")?;
        // Previously a queued transfer stored its intended playlist directly
        // on the download. Preserve this intent on subsequent library edits,
        // without adding an unfinished title to any published playlist.
        tx.execute(
            "INSERT OR IGNORE INTO transfer_destinations(id, playlist_id)
             SELECT id, playlist_id FROM downloads
             WHERE status!='done' AND length(playlist_id)>0",
            [],
        )?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        tx.commit()?;
        Ok(())
    }

    pub fn apply_queue_batch(&self, jobs: &[DownloadJob], hide: bool) -> Result<()> {
        if jobs.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "UPDATE downloads SET status=?2, progress=?3, rate_bps=NULL, eta_sec=NULL,
                 error_code=?6, updated_at=?4, queue_hidden=?5 WHERE id=?1 AND queue_hidden=0",
            )?;
            for job in jobs {
                if stmt.execute(params![
                    &job.id,
                    job.state.as_str(),
                    job.progress,
                    &job.updated_at,
                    hide,
                    job.error.as_ref().map(JobError::as_str)
                ])? != 1
                {
                    anyhow::bail!("stale queue entry");
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn update_progress(&self, job: &DownloadJob) -> Result<()> {
        self.conn.lock().prepare_cached(
            "UPDATE downloads SET status=?2, progress=?3, rate_bps=?4, eta_sec=?5, updated_at=?6 WHERE id=?1"
        )?.execute(params![job.id, job.state.as_str(), job.progress,
            job.rate_bps.and_then(|v| i64::try_from(v).ok()),
            job.eta_sec.and_then(|v| i64::try_from(v).ok()), job.updated_at])?;
        Ok(())
    }

    pub(crate) fn insert_download(
        &self,
        job: &DownloadJob,
        tracks: &[crate::intake::CollectionTrack],
        required: Option<&crate::online::SavedLink>,
    ) -> Result<DownloadInsert> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        // The manifest check ran outside this transaction. A repair or a
        // removal can win that race, even when the URL or ID stays the same.
        // Validate before deleting an earlier error or destination.
        if let Some(card) = required {
            let current = crate::online::read_link(&tx, &job.id).map_err(anyhow::Error::msg)?;
            if current.as_ref() != Some(card)
                || job.id != card.id
                || job.url != card.url
                || job.target.as_str() != card.kind
                || job.video_id != card.video_id
            {
                return Ok(DownloadInsert::SourceChanged);
            }
        }
        // A phone can finish a local copy after the download was prepared.
        // Arbitrate both ways under the same write transaction.
        let present: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status!='error')
             OR EXISTS(SELECT 1 FROM library_cache WHERE id=?1)",
            [&job.id],
            |r| r.get(0),
        )?;
        if present {
            return Ok(DownloadInsert::Existing);
        }
        tx.execute(
            "DELETE FROM downloads WHERE id=?1 AND status='error'",
            [&job.id],
        )?;
        tx.execute("DELETE FROM transfer_destinations WHERE id=?1", [&job.id])?;
        Self::write_download(&tx, job)?;
        if !tracks.is_empty() {
            // Never expose the job to a worker before the selected IDs exist,
            // including after a crash and restart.
            crate::intake::write_collection(&tx, &job.id, &job.url, tracks)?;
        }
        if let Some(id) = &job.playlist_id {
            tx.execute(
                "INSERT INTO transfer_destinations(id,playlist_id) VALUES(?1,?2)",
                params![job.id, id],
            )?;
        }
        tx.commit()?;
        Ok(DownloadInsert::Queued)
    }

    pub fn upsert_download(&self, job: &DownloadJob) -> Result<()> {
        Self::write_download(&self.conn.lock(), job)
    }

    fn write_download(conn: &Connection, job: &DownloadJob) -> Result<()> {
        conn.execute(
            r#"INSERT INTO downloads (
                id, video_id, source, kind, url, title, uploader, license_label, thumb_url, webpage_url,
                audio_fmt, video_fmt, status, progress, rate_bps, eta_sec, fmt, path, duration_sec, size_bytes,
                playlist_total, playlist_completed, playlist_items, created_at, updated_at, error_code,
                playlist_id, playlist_name, folder_id, folder_name, folder_path, folder_kind
            ) VALUES (
                :id, :video_id, :source, :kind, :url, :title, :uploader, :license_label, :thumb_url, :webpage_url,
                :audio_fmt, :video_fmt, :status, :progress, :rate_bps, :eta_sec, :fmt, :path, :duration_sec, :size_bytes,
                :playlist_total, :playlist_completed, :playlist_items, :created_at, :updated_at, :error_code,
                :playlist_id, :playlist_name, :folder_id, :folder_name, :folder_path, :folder_kind
            )
            ON CONFLICT(id) DO UPDATE SET
                video_id = excluded.video_id,
                source = excluded.source,
                kind = excluded.kind,
                url = excluded.url,
                title = excluded.title,
                uploader = excluded.uploader,
                license_label = excluded.license_label,
                thumb_url = excluded.thumb_url,
                webpage_url = excluded.webpage_url,
                audio_fmt = excluded.audio_fmt,
                video_fmt = excluded.video_fmt,
                status = excluded.status,
                progress = excluded.progress,
                rate_bps = excluded.rate_bps,
                eta_sec = excluded.eta_sec,
                fmt = excluded.fmt,
                path = excluded.path,
                duration_sec = excluded.duration_sec,
                size_bytes = excluded.size_bytes,
                playlist_total = excluded.playlist_total,
                playlist_completed = excluded.playlist_completed,
                playlist_items = excluded.playlist_items,
                updated_at = excluded.updated_at,
                error_code = excluded.error_code,
                playlist_id = excluded.playlist_id,
                playlist_name = excluded.playlist_name,
                folder_id = excluded.folder_id,
                folder_name = excluded.folder_name,
                folder_path = excluded.folder_path,
                folder_kind = excluded.folder_kind;
            "#,
            params![
                job.id,
                job.video_id.as_deref(),
                job.source.as_str(),
                job.target.as_str(),
                job.url.as_str(),
                job.title.as_deref(),
                job.uploader.as_deref(),
                job.license_label.as_deref(),
                job.thumb_url.as_deref(),
                job.webpage_url.as_deref(),
                job.audio_fmt.as_ref().map(|fmt| fmt.as_str()),
                job.video_fmt.as_ref().map(|fmt| fmt.as_str()),
                job.state.as_str(),
                f64::from(job.progress),
                job.rate_bps.map(|value| value as i64),
                job.eta_sec.map(|value| value as i64),
                job.fmt.as_deref(),
                job.path.as_deref(),
                job.duration_sec.map(|value| value as i64),
                job.size_bytes.map(|value| value as i64),
                job.playlist_total.map(|value| value as i64),
                job.playlist_completed.map(|value| value as i64),
                job.playlist_items.as_deref(),
                job.created_at.as_str(),
                job.updated_at.as_str(),
                job.error.as_ref().map(JobError::as_str),
                job.playlist_id.as_deref(),
                job.playlist_name.as_deref(),
                job.folder_id.as_deref(),
                job.folder_name.as_deref(),
                job.folder_path.as_deref(),
                job.folder_kind.as_deref(),
            ],
        )
        .context("failed to insert or update download")?;
        Ok(())
    }

    pub fn upsert_download_meta(&self, record: &DownloadMetaRecord) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"INSERT INTO download_meta (
                id, video_id, source, webpage_url, thumb_url, license_label, title, uploader,
                duration_sec, size_bytes, created_at, updated_at
            ) VALUES (
                :id, :video_id, :source, :webpage_url, :thumb_url, :license_label, :title, :uploader,
                :duration_sec, :size_bytes, :created_at, :updated_at
            )
            ON CONFLICT(id) DO UPDATE SET
                video_id = excluded.video_id,
                source = excluded.source,
                webpage_url = excluded.webpage_url,
                thumb_url = excluded.thumb_url,
                license_label = excluded.license_label,
                title = excluded.title,
                uploader = excluded.uploader,
                duration_sec = excluded.duration_sec,
                size_bytes = excluded.size_bytes,
                updated_at = excluded.updated_at
            "#,
            params![
                record.id.as_str(),
                record.video_id.as_deref(),
                record.source.as_str(),
                record.webpage_url.as_deref(),
                record.thumb_url.as_deref(),
                record.license_label.as_deref(),
                record.title.as_deref(),
                record.uploader.as_deref(),
                record.duration_sec.map(|value| value as i64),
                record.size_bytes.map(|value| value as i64),
                record.created_at.as_str(),
                record.updated_at.as_str(),
            ],
        )
        .context("failed to upsert download metadata")?;
        Ok(())
    }

    pub fn hide_completed(&self, id: &str) -> Result<()> {
        self.conn.lock().execute(
            "UPDATE downloads SET queue_hidden=1 WHERE id=?1 AND status='done'",
            params![id],
        )?;
        Ok(())
    }

    pub fn delete_download(&self, id: &str) -> Result<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM library_options WHERE key='relinked_import:' || ?1",
            [id],
        )?;
        tx.execute("DELETE FROM download_meta WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM downloads WHERE id = ?1", params![id])?;
        tx.execute(
            "DELETE FROM transfer_destinations WHERE id = ?1",
            params![id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn list_downloads(&self) -> Result<Vec<DownloadJob>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare(
                r#"SELECT
                    id,
                    video_id,
                    source,
                    kind,
                    url,
                    title,
                    uploader,
                    license_label,
                    thumb_url,
                    webpage_url,
                    audio_fmt,
                    video_fmt,
                    status,
                    progress,
                    rate_bps,
                    eta_sec,
                    fmt,
                    path,
                    duration_sec,
                    size_bytes,
                    playlist_total,
                    playlist_completed,
                    playlist_items,
                    created_at,
                    updated_at,
                    error_code,
                    playlist_id,
                    playlist_name,
                    folder_id,
                    folder_name,
                    folder_path,
                    folder_kind
                FROM downloads WHERE queue_hidden = 0
                ORDER BY datetime(created_at) ASC, datetime(updated_at) ASC"#,
            )
            .context("failed to prepare download listing statement")?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                // The 0.4.11 schema accepts a missing provider. One such row
                // must not prevent restoring the rest of the transfer queue.
                let source: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                let kind: String = row.get(3)?;

                let url: Option<String> = row.get(4)?;
                let webpage_url: Option<String> = row.get(9)?;
                let resolved_url = url
                    .clone()
                    .filter(|value| !value.trim().is_empty())
                    .or_else(|| webpage_url.clone())
                    .unwrap_or_default();

                let mut job = DownloadJob::new(
                    id,
                    resolved_url,
                    Source::from_str(&source),
                    TargetKind::from_str(&kind),
                );

                job.video_id = row.get(1)?;
                job.title = row.get(5)?;
                job.uploader = row.get(6)?;
                job.license_label = row.get(7)?;
                job.thumb_url = row.get(8)?;
                job.webpage_url = webpage_url;
                job.audio_fmt = row
                    .get::<_, Option<String>>(10)?
                    .and_then(|value| AudioFormat::from_str(&value));
                job.video_fmt = row
                    .get::<_, Option<String>>(11)?
                    .and_then(|value| VideoFormat::from_str(&value));

                let status: String = row.get(12)?;
                job.state = JobState::from_str(&status);

                if let Some(value) = row.get::<_, Option<f64>>(13)? {
                    job.progress = value as f32;
                } else if matches!(job.state, JobState::Done) {
                    job.progress = 100.0;
                }

                job.rate_bps = row
                    .get::<_, Option<i64>>(14)?
                    .map(|value| value.max(0) as u64);
                job.eta_sec = row
                    .get::<_, Option<i64>>(15)?
                    .map(|value| value.max(0) as u64);
                job.fmt = row.get(16)?;
                job.path = row.get(17)?;
                job.duration_sec = row
                    .get::<_, Option<i64>>(18)?
                    .map(|value| value.max(0) as u64);
                job.size_bytes = row
                    .get::<_, Option<i64>>(19)?
                    .map(|value| value.max(0) as u64);
                job.playlist_total = row
                    .get::<_, Option<i64>>(20)?
                    .map(|value| value.max(0) as u32);
                job.playlist_completed = row
                    .get::<_, Option<i64>>(21)?
                    .map(|value| value.max(0) as u32);
                job.playlist_items = row.get(22)?;
                job.created_at = row
                    .get::<_, Option<String>>(23)?
                    .unwrap_or_else(utc_now_string);
                job.updated_at = row
                    .get::<_, Option<String>>(24)?
                    .unwrap_or_else(utc_now_string);
                job.error = row
                    .get::<_, Option<String>>(25)?
                    .and_then(|value| JobError::from_str(&value));
                job.playlist_id = row.get(26)?;
                job.playlist_name = row.get(27)?;
                job.folder_id = row.get(28)?;
                job.folder_name = row.get(29)?;
                job.folder_path = row.get(30)?;
                job.folder_kind = row.get(31)?;

                Ok(job)
            })
            .context("failed to iterate downloads")?;

        let mut jobs = Vec::new();
        for row in rows {
            jobs.push(row?);
        }
        Ok(jobs)
    }

    pub fn cached_media_path(&self, id: &str) -> Result<Option<String>> {
        let conn = self.conn.lock();
        Ok(conn
            .query_row("SELECT path FROM library_cache WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn is_known_media(&self, path: &str) -> Result<bool> {
        let conn = self.conn.lock();
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM downloads WHERE path = ?1 AND status = 'done')
            OR EXISTS(SELECT 1 FROM library_cache WHERE path = ?1)",
            [path],
            |r| r.get(0),
        )?)
    }

    /// Relinking a missing download keeps its library identity and history,
    /// but the chosen import never becomes a replaceable offline cache file.
    pub(crate) fn relinked_import(conn: &Connection, id: &str) -> Result<bool> {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM library_options WHERE key='relinked_import:' || ?1)",
            [id],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn removable_download(&self, id: &str) -> Result<Option<String>> {
        let conn = self.conn.lock();
        if Self::relinked_import(&conn, id)? {
            return Ok(None);
        }
        Ok(conn
            .query_row(
                "SELECT path FROM downloads WHERE id=?1 AND status='done' AND length(path)>0",
                [id],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn download_path_and_kind(&self, id: &str) -> Result<Option<(Option<String>, String)>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare("SELECT path, kind FROM downloads WHERE id = ?1 LIMIT 1")
            .context("failed to prepare download path lookup")?;
        let mut rows = stmt
            .query(params![id])
            .context("failed to execute download path lookup")?;
        if let Some(row) = rows
            .next()
            .context("failed to iterate download path lookup")?
        {
            let path: Option<String> = row.get(0)?;
            let kind: String = row.get(1)?;
            Ok(Some((path, kind)))
        } else {
            Ok(None)
        }
    }

    pub fn upsert_conversion(&self, job: &ConversionJob) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"INSERT INTO conversions (
                id, source_path, desired_path, source_kind, target_container, target_path, params_json, status, stage, progress,
                rate_bps, eta_sec, log_excerpt, created_at, updated_at, error_message, duration_sec, size_bytes, overwrite
            ) VALUES (
                :id, :source_path, :desired_path, :source_kind, :target_container, :target_path, :params_json, :status, :stage, :progress,
                :rate_bps, :eta_sec, :log_excerpt, :created_at, :updated_at, :error_message, :duration_sec, :size_bytes, :overwrite
            )
            ON CONFLICT(id) DO UPDATE SET
                source_path = excluded.source_path,
                desired_path = excluded.desired_path,
                source_kind = excluded.source_kind,
                target_container = excluded.target_container,
                target_path = excluded.target_path,
                params_json = excluded.params_json,
                status = excluded.status,
                stage = excluded.stage,
                progress = excluded.progress,
                rate_bps = excluded.rate_bps,
                eta_sec = excluded.eta_sec,
                log_excerpt = excluded.log_excerpt,
                updated_at = excluded.updated_at,
                error_message = excluded.error_message,
                duration_sec = excluded.duration_sec,
                size_bytes = excluded.size_bytes,
                overwrite = excluded.overwrite;
            "#,
            params![
                job.id,
                job.source_path,
                job.desired_path,
                job.source_kind,
                job.target_container,
                job.output_path.as_deref(),
                job.params_json,
                job.status.as_str(),
                job.stage.as_deref(),
                job.progress,
                job.rate_bps.map(|value| value as i64),
                job.eta_sec.map(|value| value as i64),
                job.log_excerpt.as_deref(),
                job.created_at,
                job.updated_at,
                job.error_message.as_deref(),
                job.duration_sec.map(|value| value as i64),
                job.size_bytes.map(|value| value as i64),
                if job.overwrite { 1 } else { 0 },
            ],
        )
        .context("failed to insert or update conversion")?;
        Ok(())
    }

    pub fn list_conversions(&self) -> Result<Vec<ConversionRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            r#"SELECT
                id,
                source_path,
                desired_path,
                source_kind,
                target_container,
                target_path,
                params_json,
                status,
                stage,
                progress,
                log_excerpt,
                created_at,
                updated_at,
                error_message,
                duration_sec,
                size_bytes,
                overwrite
            FROM conversions
            ORDER BY datetime(created_at) DESC"#,
        )?;

        let rows = stmt.query_map([], |row| {
            Ok(ConversionRecord {
                id: row.get(0)?,
                source_path: row.get(1)?,
                desired_path: row.get(2)?,
                source_kind: row.get(3)?,
                target_container: row.get(4)?,
                target_path: row.get(5)?,
                params_json: row.get(6)?,
                status: row.get(7)?,
                stage: row.get(8)?,
                progress: row.get::<_, Option<f64>>(9)?.unwrap_or(0.0) as f32,
                log_excerpt: row.get(10)?,
                created_at: row.get(11)?,
                updated_at: row.get(12)?,
                error_message: row.get(13)?,
                duration_sec: row.get::<_, Option<i64>>(14)?.map(|v| v.max(0) as u64),
                size_bytes: row.get::<_, Option<i64>>(15)?.map(|v| v.max(0) as u64),
                overwrite: row.get::<_, Option<i64>>(16)?.unwrap_or(0) != 0,
            })
        })?;

        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }

        Ok(records)
    }

    pub fn delete_conversion(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM conversions WHERE id = ?1", params![id])
            .context("failed to delete conversion")?;
        Ok(())
    }

    pub fn list_library_items(&self) -> Result<Vec<LibraryRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            r#"
            SELECT d.id, d.video_id, d.source, d.kind, d.title, d.uploader, d.license_label,
                d.thumb_url, d.webpage_url, d.path, d.duration_sec, d.size_bytes, d.created_at,
                d.status, d.playlist_id, d.playlist_name, d.folder_id, d.folder_name, d.folder_path, d.folder_kind,
                m.id, m.video_id, m.source, m.webpage_url, m.thumb_url, m.license_label, m.title,
                m.uploader, m.duration_sec, m.size_bytes, m.created_at, m.updated_at, d.updated_at
            FROM downloads d LEFT JOIN download_meta m ON m.id = d.id
            -- A playlist transfer has no file of its own. Never match its
            -- title to a missing path and claim one of its individual tracks.
            WHERE d.status = 'done' AND (COALESCE(d.playlist_total, 0) = 0 OR d.path IS NOT NULL)
            ORDER BY d.created_at DESC
            "#,
        )?;

        let rows = stmt.query_map([], |row| {
            let duration_opt: Option<i64> = row.get(10)?;
            let size_opt: Option<i64> = row.get(11)?;
            let meta = match row.get::<_, Option<String>>(20)? {
                None => None,
                Some(id) => Some(DownloadMetaRecord {
                    id,
                    video_id: row.get(21)?,
                    source: row.get(22)?,
                    webpage_url: row.get(23)?,
                    thumb_url: row.get(24)?,
                    license_label: row.get(25)?,
                    title: row.get(26)?,
                    uploader: row.get(27)?,
                    duration_sec: row.get::<_, Option<i64>>(28)?.map(|n| n.max(0) as u64),
                    size_bytes: row.get::<_, Option<i64>>(29)?.map(|n| n.max(0) as u64),
                    created_at: row.get(30)?,
                    updated_at: row.get(31)?,
                }),
            };
            Ok(LibraryRecord {
                meta,
                id: row.get(0)?,
                video_id: row.get(1)?,
                source: Source::from_str(
                    row.get::<_, Option<String>>(2)?
                        .as_deref()
                        .unwrap_or_default(),
                ),
                target: TargetKind::from_str(row.get::<_, String>(3)?.as_str()),
                title: row.get(4)?,
                uploader: row.get(5)?,
                license_label: row.get(6)?,
                thumb_url: row.get(7)?,
                webpage_url: row.get(8)?,
                path: row.get(9)?,
                duration_sec: duration_opt.map(|value| value.max(0) as u64),
                size_bytes: size_opt.map(|value| value.max(0) as u64),
                updated_at: row.get(32)?,
                created_at: row.get(12)?,
                playlist_id: row.get(14)?,
                playlist_name: row.get(15)?,
                folder_id: row.get(16)?,
                folder_name: row.get(17)?,
                folder_path: row.get(18)?,
                folder_kind: row.get(19)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn list_library_cache(&self) -> Result<Vec<LibraryCacheRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            r#"
            SELECT
                id,
                video_id,
                source,
                source_label,
                kind,
                title,
                uploader,
                license_label,
                path,
                artwork_path,
                webpage_url,
                duration_sec,
                size_bytes,
                created_at,
                playlist_id,
                playlist_name,
                folder_id,
                folder_name,
                folder_path,
                folder_kind,
                updated_at
            FROM library_cache
            "#,
        )?;

        let rows = stmt.query_map([], |row| {
            let duration_opt: Option<i64> = row.get(11)?;
            let size_opt: Option<i64> = row.get(12)?;
            Ok(LibraryCacheRecord {
                id: row.get(0)?,
                video_id: row.get(1)?,
                source: row.get(2)?,
                source_label: row.get(3)?,
                kind: row.get(4)?,
                title: row.get(5)?,
                uploader: row.get(6)?,
                license_label: row.get(7)?,
                path: row.get(8)?,
                artwork_path: row.get(9)?,
                webpage_url: row.get(10)?,
                duration_sec: duration_opt.map(|value| value.max(0) as u64),
                size_bytes: size_opt.map(|value| value.max(0) as u64),
                created_at: row.get(13)?,
                playlist_id: row.get(14)?,
                playlist_name: row.get(15)?,
                folder_id: row.get(16)?,
                folder_name: row.get(17)?,
                folder_path: row.get(18)?,
                folder_kind: row.get(19)?,
                updated_at: row.get(20)?,
            })
        })?;

        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }

        Ok(records)
    }

    pub fn sync_library_cache(
        &self,
        items: &[LibraryCacheRecord],
        removed: &[String],
    ) -> Result<()> {
        self.sync_library_index(items, removed, None)
    }

    // Missing markers describe this exact revision of the local cache.
    // If e.g. the volume is full, publish neither half of the refresh.
    pub(crate) fn sync_library_index(
        &self,
        items: &[LibraryCacheRecord],
        removed: &[String],
        missing: Option<&[String]>,
    ) -> Result<()> {
        if items.is_empty() && removed.is_empty() && missing.is_none() {
            return Ok(());
        }
        let mut conn = self.conn.lock();
        let tx = conn
            .transaction()
            .context("failed to open library cache transaction")?;

        if let Some(ids) = missing {
            tx.execute("DELETE FROM missing_media", [])?;
            tx.execute(
                "INSERT OR IGNORE INTO missing_media(id) SELECT value FROM json_each(?1)",
                [serde_json::to_string(ids)?],
            )?;
        }
        // Only the delta is written. A failed upsert also rolls back removals.
        if !removed.is_empty() {
            let mut stmt = tx.prepare_cached("DELETE FROM library_cache WHERE id=?1")?;
            for id in removed {
                stmt.execute([id])?;
            }
        }

        Self::store_cache_records(&tx, items, true)?;
        tx.commit()
            .context("failed to commit library cache transaction")?;
        Ok(())
    }

    pub(crate) fn store_cache_records(
        tx: &rusqlite::Transaction<'_>,
        items: &[LibraryCacheRecord],
        replace: bool,
    ) -> Result<()> {
        if !items.is_empty() {
            let insert = if replace {
                "INSERT OR REPLACE"
            } else {
                "INSERT"
            };
            let mut stmt = tx
                .prepare_cached(&format!(
                    r#"{insert} INTO library_cache (
                        id,
                        video_id,
                        source,
                        source_label,
                        kind,
                        title,
                        uploader,
                        license_label,
                        path,
                        artwork_path,
                        webpage_url,
                        duration_sec,
                        size_bytes,
                        created_at,
                        playlist_id,
                        playlist_name,
                        folder_id,
                        folder_name,
                        folder_path,
                        folder_kind,
                        updated_at
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                        ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21
                    )"#,
                ))
                .context("failed to prepare library cache insert")?;

            for item in items {
                stmt.execute(params![
                    &item.id,
                    item.video_id.as_deref(),
                    &item.source,
                    item.source_label.as_deref(),
                    &item.kind,
                    &item.title,
                    &item.uploader,
                    item.license_label.as_deref(),
                    &item.path,
                    item.artwork_path.as_deref(),
                    item.webpage_url.as_deref(),
                    item.duration_sec.map(|value| value as i64),
                    item.size_bytes.map(|value| value as i64),
                    &item.created_at,
                    item.playlist_id.as_deref(),
                    item.playlist_name.as_deref(),
                    item.folder_id.as_deref(),
                    item.folder_name.as_deref(),
                    item.folder_path.as_deref(),
                    item.folder_kind.as_deref(),
                    &item.updated_at,
                ])
                .context("failed to insert library cache row")?;
            }
        }

        Ok(())
    }

    // Resolve selected paths in one indexed query. The UI supplies IDs, never
    // authority to delete a path. A stale or incomplete selection fails as a unit.
    pub fn selected_media_paths(
        &self,
        ids: &HashSet<String>,
    ) -> Result<Vec<(String, Option<String>)>> {
        Ok(self
            .selected_media_files(ids)?
            .into_iter()
            .map(|f| (f.id, f.path))
            .collect())
    }

    pub(crate) fn selected_media_files(&self, ids: &HashSet<String>) -> Result<Vec<IndexedFile>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT selected.value,COALESCE(d.path,c.path),
             CASE WHEN d.path IS NOT NULL THEN d.size_bytes ELSE c.size_bytes END,
             CASE WHEN d.path IS NOT NULL THEN d.updated_at ELSE c.updated_at END
             FROM json_each(?1) AS selected
             LEFT JOIN downloads d ON d.id=selected.value
             LEFT JOIN library_cache c ON c.id=selected.value
             LEFT JOIN saved_links l ON l.id=selected.value
             WHERE d.status='done' OR (d.id IS NULL AND c.id IS NOT NULL) OR l.id IS NOT NULL",
        )?;
        let rows = stmt
            .query_map([serde_json::to_string(ids)?], |row| {
                Ok(IndexedFile {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    snapshot: FileSnapshot::new(
                        row.get::<_, Option<i64>>(2)?
                            .and_then(|value| u64::try_from(value).ok()),
                        row.get(3)?,
                    ),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        anyhow::ensure!(rows.len() == ids.len(), "Media selection changed");
        Ok(rows)
    }

    pub fn remove_library_media(
        &self,
        ids: &HashSet<String>,
        paths: &[String],
        playlists: &[PlaylistRecord],
    ) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        let requested = serde_json::to_string(ids)?;
        let active: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM downloads WHERE id IN (SELECT value FROM json_each(?1)) AND status!='done')",
            [&requested],|row|row.get(0))?;
        anyhow::ensure!(!active, "Media selection changed");
        crate::captions::delete_media(&tx, &requested)?;
        for query in [
            "DELETE FROM collection_entries WHERE media_id IN (SELECT value FROM json_each(?1)) OR job_id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM media_tags WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM library_options WHERE key IN (SELECT 'relinked_import:' || value FROM json_each(?1))",
            "DELETE FROM library_details WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM missing_media WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM transfer_destinations WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM saved_links WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM library_favorites WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM download_meta WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM downloads WHERE id IN (SELECT value FROM json_each(?1))",
            "DELETE FROM library_cache WHERE id IN (SELECT value FROM json_each(?1))",
        ] {
            tx.execute(query, [&requested])?;
        }
        if !paths.is_empty() {
            tx.execute("DELETE FROM library_cache WHERE path COLLATE NOCASE IN (SELECT value FROM json_each(?1))",
                [serde_json::to_string(paths)?])?;
        }
        {
            let mut update =
                tx.prepare("UPDATE library_playlists SET item_ids=?1, updated_at=?2 WHERE id=?3")?;
            for playlist in playlists {
                let count = update.execute(params![
                    serde_json::to_string(&playlist.item_ids)?,
                    playlist.updated_at,
                    playlist.id
                ])?;
                anyhow::ensure!(count == 1, "Playlist changed");
            }
        }
        tx.commit()?;
        Ok(())
    }

    // An automatic grant follows file membership even between two polls.
    pub(crate) fn available_for_streaming(&self, id: &str) -> Result<bool> {
        let conn = self.connection();
        let mut statement = conn.prepare_cached(
            "SELECT NOT EXISTS(SELECT 1 FROM missing_media WHERE id=?1)
             AND (EXISTS(SELECT 1 FROM library_cache WHERE id=?1)
                  OR EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done' AND path IS NOT NULL))"
        )?;
        Ok(statement.query_row([id], |row| row.get(0))?)
    }

    pub(crate) fn missing_ids(&self) -> Result<std::collections::HashSet<String>> {
        let conn = self.connection();
        let mut stmt = conn.prepare("SELECT id FROM missing_media")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    #[cfg(test)]
    pub(crate) fn record_missing(&self, ids: &[String]) -> Result<()> {
        self.sync_library_index(&[], &[], Some(ids))
    }

    pub fn list_favorites(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare("SELECT id FROM library_favorites ORDER BY id")?;
        let items = stmt
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(items)
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        anyhow::ensure!(!id.is_empty() && id.len() <= 512, "Invalid media id");
        if favorite {
            self.conn.lock().execute(
                "INSERT OR IGNORE INTO library_favorites(id) VALUES (?1)",
                params![id],
            )?;
        } else {
            self.conn
                .lock()
                .execute("DELETE FROM library_favorites WHERE id=?1", params![id])?;
        }
        Ok(())
    }

    pub fn list_playlists(&self) -> Result<Vec<PlaylistRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare(
                "SELECT id, name, item_ids, created_at, updated_at FROM library_playlists ORDER BY datetime(created_at) ASC",
            )
            .context("failed to prepare playlist query")?;
        let mut rows = stmt.query([]).context("failed to execute playlist query")?;
        let mut results = Vec::new();

        while let Some(row) = rows.next().context("failed to iterate playlist rows")? {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let item_ids_raw: String = row.get(2)?;
            let created_at: String = row.get(3)?;
            let updated_at: String = row.get(4)?;
            let item_ids: Vec<String> = serde_json::from_str(&item_ids_raw).unwrap_or_default();
            results.push(PlaylistRecord {
                id,
                name,
                item_ids,
                created_at,
                updated_at,
            });
        }

        Ok(results)
    }

    // Persist the list order, cached badges and download associations together.
    // Unchanged associations never touch a media row or its scan timestamp.
    pub fn replace_playlists(
        &self,
        playlists: &[PlaylistRecord],
        assignments: &std::collections::HashMap<&str, (&str, &str)>,
        favorites: &[String],
        corrections: &[(String, String)],
    ) -> Result<PendingDestinations> {
        self.replace_playlists_with_files(playlists, assignments, favorites, corrections, &[])
    }

    pub(crate) fn replace_playlists_with_files(
        &self,
        playlists: &[PlaylistRecord],
        assignments: &std::collections::HashMap<&str, (&str, &str)>,
        favorites: &[String],
        corrections: &[(String, String)],
        imported: &[LibraryCacheRecord],
    ) -> Result<PendingDestinations> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        // Imported files must be new. Even a late path collision rolls the
        // entire operation back, including the ordered playlist memberships.
        Self::store_cache_records(&tx, imported, false)?;
        {
            let mut old = tx
                .prepare("SELECT id FROM library_playlists")?
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
            let mut ids = std::collections::HashSet::new();
            let mut stmt = tx.prepare(
                "INSERT INTO library_playlists (id,name,item_ids,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name,item_ids=excluded.item_ids,
                 created_at=excluded.created_at,updated_at=excluded.updated_at
                 WHERE (name,item_ids,created_at,updated_at) IS NOT (?2,?3,?4,?5)",
            )?;
            for playlist in playlists {
                anyhow::ensure!(
                    !playlist.id.trim().is_empty() && ids.insert(&playlist.id),
                    "Invalid or repeated playlist id"
                );
                old.remove(&playlist.id);
                stmt.execute(params![
                    playlist.id,
                    playlist.name,
                    serde_json::to_string(&playlist.item_ids)?,
                    playlist.created_at,
                    playlist.updated_at
                ])?;
            }
            for id in old {
                tx.execute("DELETE FROM library_playlists WHERE id=?1", params![id])?;
            }
        }
        // An archive restore is additive. Existing local corrections and new
        // favorites always survive. A failure here must roll back list changes.
        if !favorites.is_empty() {
            let mut add = tx.prepare("INSERT OR IGNORE INTO library_favorites (id) VALUES(?1)")?;
            for id in favorites {
                add.execute([id])?;
            }
        }
        if !corrections.is_empty() {
            let mut add =
                tx.prepare("INSERT OR IGNORE INTO library_details (id,data) VALUES(?1,?2)")?;
            for (id, json) in corrections {
                add.execute(params![id, json])?;
            }
        }
        // Rename in the same transaction, without claiming a file already
        // exists in that playlist. If removed, retain the ID with no name so
        // a retry can warn that its target disappeared, even after restart.
        let pending = {
            let mut stmt = tx.prepare(
                "SELECT t.id,t.playlist_id,p.name FROM transfer_destinations t
                 JOIN downloads d ON d.id=t.id
                 LEFT JOIN library_playlists p ON p.id=t.playlist_id
                 WHERE d.status!='done'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?;
            PendingDestinations(rows.collect::<rusqlite::Result<_>>()?)
        };
        // Read only the columns used in the comparison, never the artwork or URL.
        for (query, update, transfers) in [
            (
                "SELECT id, playlist_id, playlist_name FROM downloads",
                "UPDATE downloads SET playlist_id=?2, playlist_name=?3 WHERE id=?1",
                true,
            ),
            (
                "SELECT id, playlist_id, playlist_name FROM library_cache",
                "UPDATE library_cache SET playlist_id=?2, playlist_name=?3 WHERE id=?1",
                false,
            ),
        ] {
            let mut changed = Vec::new();
            {
                let mut stmt = tx.prepare(query)?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let id = row.get_ref(0)?.as_str()?;
                    let published = assignments.get(id).copied();
                    let (playlist, name) = if transfers {
                        pending.for_download(id, published)
                    } else {
                        published.unzip()
                    };
                    if row.get_ref(1)?.as_str_or_null()? != playlist
                        || row.get_ref(2)?.as_str_or_null()? != name
                    {
                        changed.push((id.to_owned(), playlist, name));
                    }
                }
            }
            let mut stmt = tx.prepare(update)?;
            for (item, playlist, name) in changed {
                stmt.execute(params![item, playlist, name])?;
            }
        }
        tx.commit()?;
        Ok(pending)
    }

    pub fn list_folders(&self) -> Result<Vec<FolderRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare(
                "SELECT id, name, kind, path, created_at, updated_at FROM library_folders ORDER BY datetime(created_at) ASC",
            )
            .context("failed to prepare folder query")?;
        let mut rows = stmt.query([]).context("failed to execute folder query")?;
        let mut results = Vec::new();
        while let Some(row) = rows.next().context("failed to iterate folder rows")? {
            results.push(FolderRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                path: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            });
        }
        Ok(results)
    }

    pub fn upsert_folder(&self, folder: &FolderRecord) -> Result<()> {
        let mut db = self.conn.lock();
        let conn = db.transaction()?;
        conn.execute(
            r#"INSERT INTO library_folders (id, name, kind, path, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                kind = excluded.kind,
                path = excluded.path,
                updated_at = excluded.updated_at
            "#,
            params![
                &folder.id,
                &folder.name,
                &folder.kind,
                &folder.path,
                &folder.created_at,
                &folder.updated_at
            ],
        )
        .context("failed to insert or update folder")?;
        conn.execute("UPDATE downloads SET folder_name=?2, folder_path=?3, folder_kind=?4 WHERE folder_id=?1",
            params![folder.id, folder.name, folder.path, folder.kind])?;
        conn.execute("UPDATE library_cache SET folder_name=?2, folder_path=?3, folder_kind=?4 WHERE folder_id=?1",
            params![folder.id, folder.name, folder.path, folder.kind])?;
        conn.commit()?;
        Ok(())
    }

    pub fn delete_folder(&self, id: &str) -> Result<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        anyhow::ensure!(
            tx.execute("DELETE FROM library_folders WHERE id = ?1", [id])? == 1,
            "Dossier introuvable"
        );
        tx.execute("UPDATE downloads SET folder_id = NULL, folder_name = NULL, folder_path = NULL, folder_kind = NULL WHERE folder_id = ?1", [id])?;
        tx.execute("UPDATE library_cache SET folder_id = NULL, folder_name = NULL, folder_path = NULL, folder_kind = NULL WHERE folder_id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn find_folder_by_path(&self, path: &str) -> Result<Option<FolderRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare("SELECT id, name, kind, path, created_at, updated_at FROM library_folders WHERE path = ?1 LIMIT 1")
            .context("failed to prepare folder lookup by path")?;
        let mut rows = stmt
            .query(params![path])
            .context("failed to execute folder lookup")?;
        if let Some(row) = rows
            .next()
            .context("failed to iterate folder lookup rows")?
        {
            Ok(Some(FolderRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                path: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            }))
        } else {
            Ok(None)
        }
    }

    pub fn get_folder(&self, id: &str) -> Result<Option<FolderRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare("SELECT id, name, kind, path, created_at, updated_at FROM library_folders WHERE id = ?1 LIMIT 1")
            .context("failed to prepare folder lookup by id")?;
        let mut rows = stmt
            .query(params![id])
            .context("failed to execute folder lookup by id")?;
        if let Some(row) = rows
            .next()
            .context("failed to iterate folder lookup rows")?
        {
            Ok(Some(FolderRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                path: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            }))
        } else {
            Ok(None)
        }
    }

    pub fn associate_media(
        &self,
        id: &str,
        folder: Option<&FolderRecord>,
        path: Option<&str>,
    ) -> Result<()> {
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        let (folder_id, name, folder_path, kind) = match folder {
            Some(f) => (Some(&f.id), Some(&f.name), Some(&f.path), Some(&f.kind)),
            None => (None, None, None, None),
        };
        let downloads = tx.execute(
            "UPDATE downloads SET folder_id=?2, folder_name=?3, folder_path=?4, folder_kind=?5, path=COALESCE(?6,path), updated_at=?7 WHERE id=?1",
            params![id, folder_id, name, folder_path, kind, path, utc_now_string()])?;
        let cached = tx.execute(
            "UPDATE library_cache SET folder_id=?2, folder_name=?3, folder_path=?4, folder_kind=?5, path=COALESCE(?6,path) WHERE id=?1",
            params![id, folder_id, name, folder_path, kind, path])?;
        anyhow::ensure!(downloads + cached > 0, "Média introuvable");
        tx.commit()?;
        Ok(())
    }

    pub fn get_preferences(&self) -> Result<Option<PreferencesRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT out_dir, audio_dir, video_dir, audio_default, video_default, download_quality, theme, lang, lang_auto, updates_auto, filename_tpl, norm_loudness, telemetry, saved_at, parallel_downloads FROM prefs WHERE id = 1 LIMIT 1",
        )?;
        let record = stmt
            .query_row([], |row| {
                let lang_auto_raw: Option<i64> = row.get(8)?;
                let updates_auto_raw: Option<i64> = row.get(9)?;
                Ok(PreferencesRecord {
                    out_dir: row.get(0)?,
                    audio_dir: row.get(1)?,
                    video_dir: row.get(2)?,
                    audio_default: row.get(3)?,
                    video_default: row.get(4)?,
                    download_quality: row.get(5)?,
                    theme: row.get(6)?,
                    lang: row.get(7)?,
                    lang_auto: lang_auto_raw.unwrap_or(1) != 0,
                    updates_auto: updates_auto_raw.unwrap_or(1) != 0,
                    filename_tpl: row.get(10)?,
                    norm_loudness: row.get::<_, Option<i64>>(11)?,
                    telemetry: row.get::<_, Option<i64>>(12)?,
                    saved_at: row.get(13)?,
                    parallel_downloads: row.get::<_, i64>(14)?.clamp(1, 4) as u8,
                })
            })
            .optional()?;
        Ok(record)
    }

    pub fn save_preferences(&self, prefs: &PreferencesRecord) -> Result<String> {
        let conn = self.conn.lock();
        let saved_at = utc_now_string();
        conn.execute(
            r#"INSERT INTO prefs (
                id,
                out_dir,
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
                saved_at,
                parallel_downloads
            ) VALUES (
                1,
                ?1,
                ?2,
                ?3,
                ?4,
                ?5,
                ?6,
                ?7,
                ?8,
                ?9,
                ?10,
                ?11,
                ?12,
                ?13,
                ?14,
                ?15
            )
            ON CONFLICT(id) DO UPDATE SET
                out_dir = excluded.out_dir,
                audio_dir = excluded.audio_dir,
                video_dir = excluded.video_dir,
                audio_default = excluded.audio_default,
                video_default = excluded.video_default,
                download_quality = excluded.download_quality,
                theme = excluded.theme,
                lang = excluded.lang,
                lang_auto = excluded.lang_auto,
                updates_auto = excluded.updates_auto,
                filename_tpl = excluded.filename_tpl,
                norm_loudness = excluded.norm_loudness,
                telemetry = excluded.telemetry,
                saved_at = excluded.saved_at,
                parallel_downloads = excluded.parallel_downloads
            "#,
            params![
                prefs.out_dir.as_deref(),
                prefs.audio_dir.as_deref(),
                prefs.video_dir.as_deref(),
                prefs.audio_default.as_deref(),
                prefs.video_default.as_deref(),
                prefs.download_quality.as_deref(),
                prefs.theme.as_deref(),
                prefs.lang.as_deref(),
                if prefs.lang_auto { 1 } else { 0 },
                if prefs.updates_auto { 1 } else { 0 },
                prefs.filename_tpl.as_deref(),
                prefs.norm_loudness,
                prefs.telemetry,
                saved_at,
                prefs.parallel_downloads.clamp(1, 4)
            ],
        )
        .context("failed to upsert preferences")?;
        Ok(saved_at)
    }

    pub fn get_license(&self) -> Result<Option<LicenseRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT token, plan, status, expires_at, last_checked_at, device_count, device_limit, email FROM license WHERE id = 1 LIMIT 1",
        )?;
        let record = stmt
            .query_row([], |row| {
                Ok(LicenseRecord {
                    token: row.get(0)?,
                    plan: row.get(1)?,
                    status: row.get(2)?,
                    expires_at: row.get(3)?,
                    last_checked_at: row.get(4)?,
                    device_count: row.get::<_, Option<i64>>(5)?,
                    device_limit: row.get::<_, Option<i64>>(6)?,
                    email: row.get(7)?,
                })
            })
            .optional()?;
        Ok(record)
    }

    pub fn save_license(&self, record: &LicenseRecord) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"INSERT INTO license (
                id,
                token,
                plan,
                status,
                expires_at,
                last_checked_at,
                device_count,
                device_limit,
                email
            ) VALUES (
                1,
                ?1,
                ?2,
                ?3,
                ?4,
                ?5,
                ?6,
                ?7,
                ?8
            )
            ON CONFLICT(id) DO UPDATE SET
                token = excluded.token,
                plan = excluded.plan,
                status = excluded.status,
                expires_at = excluded.expires_at,
                last_checked_at = excluded.last_checked_at,
                device_count = excluded.device_count,
                device_limit = excluded.device_limit,
                email = excluded.email
            "#,
            params![
                record.token.as_deref(),
                record.plan.as_deref(),
                record.status.as_deref(),
                record.expires_at.as_deref(),
                record.last_checked_at.as_deref(),
                record.device_count,
                record.device_limit,
                record.email.as_deref()
            ],
        )
        .context("failed to upsert license")?;
        Ok(())
    }

    pub fn delete_license(&self) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM license WHERE id = 1", [])
            .context("failed to delete license record")?;
        Ok(())
    }

    pub fn count_completed_downloads(&self) -> Result<u64> {
        let conn = self.conn.lock();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM downloads WHERE status = 'done'",
                [],
                |row| row.get(0),
            )
            .context("failed to count completed downloads")?;
        Ok(count.max(0) as u64)
    }
}

pub fn resolve_data_dir() -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("KAVA_TEST_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Ok(root);
    }
    if let Some(project_dirs) = ProjectDirs::from("com", "Kava", "Kava") {
        return Ok(project_dirs.data_dir().to_path_buf());
    }

    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".kava");
    Ok(fallback)
}

pub fn utc_now_string() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .expect("current UTC date fits RFC3339")
}

#[cfg(test)]
mod migration_tests {
    use super::*;

    const RELEASE_0411: &str = include_str!("../tests/fixtures/kava-0.4.11.sql");

    #[test]
    fn release_0411_upgrades_once_and_keeps_pending_destinations() -> Result<()> {
        use crate::state::{AppState, PlaylistEdit};
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("kava.db");
        {
            let old = Connection::open(&path)?;
            old.execute_batch(RELEASE_0411)?;
            old.execute_batch(r#"
                PRAGMA journal_mode=WAL;
                INSERT INTO downloads (id,kind,status,playlist_id,playlist_name,created_at,updated_at)
                VALUES ('pending','audio','paused','trip','Voyage','2026-02-01','2026-02-01'),
                       ('saved','audio','done','trip','Voyage','2026-02-01','2026-02-01');
                INSERT INTO library_playlists VALUES ('trip','Voyage','["saved"]','2026-02-01','2026-02-01');
                INSERT INTO library_favorites VALUES ('saved');
            "#)?;
        }
        for name in ["Voyage été", "Voyage hiver"] {
            let db = Database::open_in(dir.path())?;
            {
                let conn = db.connection();
                assert_eq!(
                    conn.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?,
                    2
                );
                for table in [
                    "saved_links",
                    "collection_sources",
                    "collection_entries",
                    "media_tags",
                    "library_details",
                    "missing_media",
                    "transfer_destinations",
                    "library_options",
                ] {
                    assert!(conn.table_exists(None, table)?, "Missing {table}");
                }
                assert_eq!(
                    conn.query_row("SELECT count(*) FROM transfer_destinations", [], |r| r
                        .get::<_, u32>(0))?,
                    1
                );
            }
            assert_eq!(db.list_downloads()?.len(), 2);
            let state = AppState::from_database(db);
            state.edit_playlist(PlaylistEdit::Rename {
                id: "trip".to_owned(),
                name: name.to_owned(),
            })?;
            assert_eq!(state.playlists()?[0].item_ids, vec!["saved"]);
            assert_eq!(state.db().list_favorites()?, vec!["saved"]);
            let pending = state.get_job("pending").unwrap();
            assert_eq!(pending.playlist_id.as_deref(), Some("trip"));
            assert_eq!(pending.playlist_name.as_deref(), Some(name));
            let backups = std::fs::read_dir(dir.path().join("backups"))?
                .collect::<std::io::Result<Vec<_>>>()?;
            assert_eq!(backups.len(), 1);
            let previous = Connection::open_with_flags(
                backups[0].path(),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            assert_eq!(
                previous.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?,
                1
            );
            assert_eq!(
                previous.query_row("SELECT name FROM library_playlists", [], |r| r
                    .get::<_, String>(0))?,
                "Voyage"
            );
            assert!(!previous.table_exists(None, "saved_links")?);
        }
        Ok(())
    }

    #[test]
    fn invalid_schema_rolls_back_and_future_libraries_are_not_changed() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("kava.db");
        {
            let db = Connection::open(&path)?;
            db.execute_batch(RELEASE_0411)?;
            db.execute_batch("CREATE TABLE collection_entries(job_id TEXT);")?;
        }
        assert!(Database::open_in(dir.path()).is_err());
        {
            let db = Connection::open(&path)?;
            assert_eq!(
                db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?,
                1
            );
            assert!(!db.table_exists(None, "saved_links")?);
            db.pragma_update(None, "user_version", 99)?;
        }
        assert!(Database::open_in(dir.path()).is_err());
        let db = Connection::open(&path)?;
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?,
            99
        );
        assert!(!db.table_exists(None, "saved_links")?);
        Ok(())
    }

    #[test]
    fn migration_keeps_data_and_a_verified_copy_and_runs_only_once() -> Result<()> {
        let root = tempfile::tempdir()?;
        let current = Database::open_in(root.path())?;
        assert!(!root.path().join("backups").exists());
        {
            let conn = current.conn.lock();
            conn.execute_batch("DROP INDEX active_queue_time;
                ALTER TABLE downloads DROP COLUMN queue_hidden;
                ALTER TABLE prefs DROP COLUMN parallel_downloads;
                DROP TABLE library_favorites;
                INSERT INTO prefs (id, lang, audio_dir) VALUES (1,'fr','D:/Musique');
                INSERT INTO downloads (id, title, kind, status, source, url, created_at, updated_at)
                    VALUES ('one','Été','audio','done','youtube','https://example.org','2026-01-01','2026-01-01');
                INSERT INTO library_playlists VALUES ('list','Favoris','[\"one\"]','2026-01-01','2026-01-01');
                PRAGMA user_version=0;")?;
        }
        drop(current);
        for _ in 0..2 {
            let db = Database::open_in(root.path())?;
            assert_eq!(db.list_downloads()?[0].title.as_deref(), Some("Été"));
            assert_eq!(db.list_playlists()?[0].item_ids, vec!["one"]);
            let prefs = db.get_preferences()?.unwrap();
            assert_eq!(prefs.parallel_downloads, 2);
            assert_eq!(prefs.audio_dir.as_deref(), Some("D:/Musique"));
            assert!(db.list_favorites()?.is_empty());
            let backups = std::fs::read_dir(root.path().join("backups"))?
                .collect::<std::io::Result<Vec<_>>>()?;
            assert_eq!(backups.len(), 1);
            let backup = Connection::open(backups[0].path())?;
            assert_eq!(
                backup.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))?,
                0
            );
            assert_eq!(
                backup.query_row("SELECT title FROM downloads", [], |r| r.get::<_, String>(0))?,
                "Été"
            );
        }
        Ok(())
    }
}
