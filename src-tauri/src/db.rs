use std::path::PathBuf;

use anyhow::{Context, Result};
use chrono::Utc;
use directories::ProjectDirs;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json;

use crate::{
    media::normalize_source,
    state::{
        AudioFormat, ConversionJob, DownloadJob, JobError, JobState, Source, TargetKind,
        VideoFormat,
    },
};

#[derive(Debug, Clone)]
pub struct LibraryRecord {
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

#[derive(Debug, Clone)]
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
    pub rate_bps: Option<u64>,
    pub eta_sec: Option<u64>,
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

impl Database {
    pub fn new() -> Result<Self> {
        let base_dir = resolve_data_dir()?;
        std::fs::create_dir_all(&base_dir).context("unable to create data directory")?;
        let db_path = base_dir.join("kava.db");
        let conn = Connection::open(db_path).context("failed to open sqlite connection")?;
        let db = Self {
            conn: Mutex::new(conn),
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

        let conn = self.conn.lock();
        for statement in &statements {
            conn.execute(statement, [])
                .with_context(|| format!("failed to execute schema statement: {statement}"))?;
        }
        // Ensure new columns exist on older schemas (ignore errors when already present).
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN url TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN audio_fmt TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN video_fmt TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN progress REAL", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN rate_bps INTEGER", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN eta_sec INTEGER", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN thumb_url TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE downloads ADD COLUMN playlist_total INTEGER",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE downloads ADD COLUMN playlist_completed INTEGER",
            [],
        );
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN playlist_items TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN playlist_id TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN playlist_name TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN folder_id TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN folder_name TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN folder_path TEXT", []);
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN folder_kind TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN desired_path TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN source_kind TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE conversions ADD COLUMN target_container TEXT",
            [],
        );
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN target_path TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN params_json TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN status TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN stage TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN progress REAL", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN rate_bps INTEGER", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN eta_sec INTEGER", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN log_excerpt TEXT", []);
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN error_message TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE conversions ADD COLUMN duration_sec INTEGER",
            [],
        );
        let _ = conn.execute("ALTER TABLE conversions ADD COLUMN size_bytes INTEGER", []);
        let _ = conn.execute(
            "ALTER TABLE conversions ADD COLUMN overwrite INTEGER DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN audio_dir TEXT", []);
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN video_dir TEXT", []);
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN download_quality TEXT", []);
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN lang_auto INTEGER", []);
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN updates_auto INTEGER", []);
        let _ = conn.execute("ALTER TABLE prefs ADD COLUMN saved_at TEXT", []);
        let _ = conn.execute("ALTER TABLE license ADD COLUMN email TEXT", []);
        Ok(())
    }

    pub fn upsert_download(&self, job: &DownloadJob) -> Result<()> {
        let conn = self.conn.lock();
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

    pub fn get_download_meta(&self, id: &str) -> Result<Option<DownloadMetaRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn
            .prepare(
                r#"SELECT
                    id,
                    video_id,
                    source,
                    webpage_url,
                    thumb_url,
                    license_label,
                    title,
                    uploader,
                    duration_sec,
                    size_bytes,
                    created_at,
                    updated_at
                FROM download_meta
                WHERE id = ?1
                LIMIT 1"#,
            )
            .context("failed to prepare download meta lookup")?;

        let record = stmt
            .query_row(params![id], |row| {
                let duration_opt: Option<i64> = row.get(8)?;
                let size_opt: Option<i64> = row.get(9)?;
                Ok(DownloadMetaRecord {
                    id: row.get(0)?,
                    video_id: row.get(1)?,
                    source: row.get(2)?,
                    webpage_url: row.get(3)?,
                    thumb_url: row.get(4)?,
                    license_label: row.get(5)?,
                    title: row.get(6)?,
                    uploader: row.get(7)?,
                    duration_sec: duration_opt.map(|value| value.max(0) as u64),
                    size_bytes: size_opt.map(|value| value.max(0) as u64),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .optional()
            .context("failed to execute download meta lookup")?;

        Ok(record)
    }

    pub fn delete_download_meta(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM download_meta WHERE id = ?1", params![id])
            .context("failed to delete download metadata record")?;
        Ok(())
    }

    pub fn delete_download(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM downloads WHERE id = ?1", params![id])
            .context("failed to delete download")?;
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
                FROM downloads
                ORDER BY datetime(created_at) ASC, datetime(updated_at) ASC"#,
            )
            .context("failed to prepare download listing statement")?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let source: String = row.get(2)?;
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
                    .unwrap_or_else(|| Utc::now().to_rfc3339());
                job.updated_at = row
                    .get::<_, Option<String>>(24)?
                    .unwrap_or_else(|| Utc::now().to_rfc3339());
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

    pub fn update_download_path(&self, id: &str, path: Option<&str>) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE downloads SET path = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, path, utc_now_string()],
        )
        .context("failed to update download path")?;
        Ok(())
    }

    pub fn clear_all_playlist_assignments(&self) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE downloads SET playlist_id = NULL, playlist_name = NULL",
            [],
        )
        .context("failed to clear playlist assignments")?;
        Ok(())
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
                rate_bps,
                eta_sec,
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
                rate_bps: row.get::<_, Option<i64>>(10)?.map(|v| v.max(0) as u64),
                eta_sec: row.get::<_, Option<i64>>(11)?.map(|v| v.max(0) as u64),
                log_excerpt: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
                error_message: row.get(15)?,
                duration_sec: row.get::<_, Option<i64>>(16)?.map(|v| v.max(0) as u64),
                size_bytes: row.get::<_, Option<i64>>(17)?.map(|v| v.max(0) as u64),
                overwrite: row.get::<_, Option<i64>>(18)?.unwrap_or(0) != 0,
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
            SELECT
                id,
                video_id,
                source,
                kind,
                title,
                uploader,
                license_label,
                thumb_url,
                webpage_url,
                path,
                duration_sec,
                size_bytes,
                created_at,
                status,
                playlist_id,
                playlist_name,
                folder_id,
                folder_name,
                folder_path,
                folder_kind
            FROM downloads
            ORDER BY datetime(created_at) DESC
            "#,
        )?;

        let rows = stmt.query_map([], |row| {
            let duration_opt: Option<i64> = row.get(10)?;
            let size_opt: Option<i64> = row.get(11)?;
            let status: String = row.get(13)?;
            if !status.eq_ignore_ascii_case("done") {
                return Ok(None);
            }
            Ok(Some(LibraryRecord {
                id: row.get(0)?,
                video_id: row.get(1)?,
                source: Source::from_str(row.get::<_, String>(2)?.as_str()),
                target: TargetKind::from_str(row.get::<_, String>(3)?.as_str()),
                title: row.get(4)?,
                uploader: row.get(5)?,
                license_label: row.get(6)?,
                thumb_url: row.get(7)?,
                webpage_url: row.get(8)?,
                path: row.get(9)?,
                duration_sec: duration_opt.map(|value| value.max(0) as u64),
                size_bytes: size_opt.map(|value| value.max(0) as u64),
                created_at: row.get(12)?,
                playlist_id: row.get(14)?,
                playlist_name: row.get(15)?,
                folder_id: row.get(16)?,
                folder_name: row.get(17)?,
                folder_path: row.get(18)?,
                folder_kind: row.get(19)?,
            }))
        })?;

        let mut records = Vec::new();
        for row in rows {
            if let Some(record) = row? {
                records.push(record);
            }
        }

        Ok(records)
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
            ORDER BY datetime(created_at) DESC, datetime(updated_at) DESC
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

    pub fn replace_library_cache(&self, items: &[LibraryCacheRecord]) -> Result<()> {
        let mut conn = self.conn.lock();
        let tx = conn
            .transaction()
            .context("failed to open library cache transaction")?;

        tx.execute("DELETE FROM library_cache", [])
            .context("failed to clear library cache")?;

        {
            let mut stmt = tx
                .prepare(
                    r#"INSERT INTO library_cache (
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
                )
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

        tx.commit()
            .context("failed to commit library cache transaction")?;
        Ok(())
    }

    pub fn delete_library_cache_entries(
        &self,
        ids: &[String],
        paths: &[String],
    ) -> Result<()> {
        if ids.is_empty() && paths.is_empty() {
            return Ok(());
        }

        let mut conn = self.conn.lock();
        let tx = conn
            .transaction()
            .context("failed to open library cache delete transaction")?;

        if !ids.is_empty() {
            let mut stmt = tx
                .prepare("DELETE FROM library_cache WHERE id = ?1")
                .context("failed to prepare library cache delete by id")?;
            for id in ids {
                stmt.execute(params![id])
                    .context("failed to delete library cache row by id")?;
            }
        }

        if !paths.is_empty() {
            let mut stmt = tx
                .prepare("DELETE FROM library_cache WHERE lower(path) = lower(?1)")
                .context("failed to prepare library cache delete by path")?;
            for path in paths {
                stmt.execute(params![path])
                    .context("failed to delete library cache row by path")?;
            }
        }

        tx.commit()
            .context("failed to commit library cache delete transaction")?;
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

    pub fn replace_playlists(&self, playlists: &[PlaylistRecord]) -> Result<()> {
        let mut conn = self.conn.lock();
        let tx = conn
            .transaction()
            .context("failed to open playlist transaction")?;

        tx.execute("DELETE FROM library_playlists", [])
            .context("failed to clear playlists")?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO library_playlists (id, name, item_ids, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .context("failed to prepare playlist insert")?;
            for playlist in playlists {
                let item_ids_json = serde_json::to_string(&playlist.item_ids)
                    .context("failed to serialize playlist items")?;
                stmt.execute(params![
                    &playlist.id,
                    &playlist.name,
                    item_ids_json,
                    &playlist.created_at,
                    &playlist.updated_at
                ])
                .context("failed to insert playlist")?;
            }
        }

        tx.commit()
            .context("failed to commit playlist transaction")?;
        Ok(())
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
        let conn = self.conn.lock();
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
        Ok(())
    }

    pub fn delete_folder(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM library_folders WHERE id = ?1", params![id])
            .context("failed to delete folder")?;
        Ok(())
    }

    pub fn clear_folder_references(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE downloads SET folder_id = NULL, folder_name = NULL, folder_path = NULL, folder_kind = NULL WHERE folder_id = ?1",
            params![id],
        )
        .context("failed to clear folder references")?;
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

    pub fn update_download_playlist(
        &self,
        id: &str,
        playlist_id: Option<&str>,
        playlist_name: Option<&str>,
    ) -> Result<bool> {
        let conn = self.conn.lock();
        let updated_at = utc_now_string();
        let rows = conn
            .execute(
                "UPDATE downloads SET playlist_id = ?2, playlist_name = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, playlist_id, playlist_name, updated_at],
            )
            .context("failed to update download playlist association")?;
        Ok(rows > 0)
    }

    pub fn update_download_folder(&self, id: &str, folder: Option<&FolderRecord>) -> Result<bool> {
        let conn = self.conn.lock();
        let updated_at = utc_now_string();
        let (folder_id, folder_name, folder_path, folder_kind) = match folder {
            Some(record) => (
                Some(record.id.as_str()),
                Some(record.name.as_str()),
                Some(record.path.as_str()),
                Some(record.kind.as_str()),
            ),
            None => (None, None, None, None),
        };

        let rows = conn
            .execute(
                "UPDATE downloads SET folder_id = ?2, folder_name = ?3, folder_path = ?4, folder_kind = ?5, updated_at = ?6 WHERE id = ?1",
                params![id, folder_id, folder_name, folder_path, folder_kind, updated_at],
            )
            .context("failed to update download folder association")?;
        Ok(rows > 0)
    }

    pub fn get_preferences(&self) -> Result<Option<PreferencesRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT out_dir, audio_dir, video_dir, audio_default, video_default, download_quality, theme, lang, lang_auto, updates_auto, filename_tpl, norm_loudness, telemetry, saved_at FROM prefs WHERE id = 1 LIMIT 1",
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
                saved_at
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
                ?14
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
                saved_at = excluded.saved_at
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
                saved_at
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
    if let Some(project_dirs) = ProjectDirs::from("com", "Kava", "Kava")
    {
        return Ok(project_dirs.data_dir().to_path_buf());
    }

    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".kava");
    Ok(fallback)
}

pub fn utc_now_string() -> String {
    Utc::now().to_rfc3339()
}
