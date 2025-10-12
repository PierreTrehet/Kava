use std::path::PathBuf;

use anyhow::{Context, Result};
use chrono::Utc;
use directories::ProjectDirs;
use parking_lot::Mutex;
use rusqlite::{params, Connection};
use serde_json;

use crate::state::{DownloadJob, JobError, Source, TargetKind};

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

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn new() -> Result<Self> {
        let base_dir = resolve_data_dir()?;
        std::fs::create_dir_all(&base_dir).context("unable to create data directory")?;
        let db_path = base_dir.join("ultimate_downloader.db");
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
                title TEXT,
                uploader TEXT,
                license_label TEXT,
                thumb_url TEXT,
                webpage_url TEXT,
                status TEXT CHECK(status IN ('queued','probing','downloading','postproc','paused','done','error')),
                fmt TEXT,
                path TEXT,
                duration_sec INTEGER,
                size_bytes INTEGER,
                playlist_total INTEGER,
                playlist_completed INTEGER,
                playlist_items TEXT,
                created_at TEXT,
                updated_at TEXT,
                error_code TEXT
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
            r#"CREATE TABLE IF NOT EXISTS prefs (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                out_dir TEXT,
                audio_default TEXT,
                video_default TEXT,
                theme TEXT,
                lang TEXT,
                filename_tpl TEXT,
                norm_loudness INTEGER,
                telemetry INTEGER
            );"#,
            r#"CREATE TABLE IF NOT EXISTS license (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                token TEXT,
                plan TEXT,
                status TEXT,
                expires_at TEXT,
                last_checked_at TEXT,
                device_count INTEGER,
                device_limit INTEGER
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
        ];

        let conn = self.conn.lock();
        for statement in &statements {
            conn.execute(statement, [])
                .with_context(|| format!("failed to execute schema statement: {statement}"))?;
        }
        // Ensure new columns exist on older schemas (ignore errors when already present).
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
        Ok(())
    }

    pub fn upsert_download(&self, job: &DownloadJob) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"INSERT INTO downloads (
                id, video_id, source, kind, title, uploader, license_label, thumb_url, webpage_url,
                status, fmt, path, duration_sec, size_bytes, playlist_total, playlist_completed, playlist_items, created_at, updated_at, error_code,
                playlist_id, playlist_name, folder_id, folder_name, folder_path, folder_kind
            ) VALUES (
                :id, :video_id, :source, :kind, :title, :uploader, :license_label, :thumb_url, :webpage_url,
                :status, :fmt, :path, :duration_sec, :size_bytes, :playlist_total, :playlist_completed, :playlist_items, :created_at, :updated_at, :error_code,
                :playlist_id, :playlist_name, :folder_id, :folder_name, :folder_path, :folder_kind
            )
            ON CONFLICT(id) DO UPDATE SET
                video_id = excluded.video_id,
                source = excluded.source,
                kind = excluded.kind,
                title = excluded.title,
                uploader = excluded.uploader,
                license_label = excluded.license_label,
                thumb_url = excluded.thumb_url,
                webpage_url = excluded.webpage_url,
                status = excluded.status,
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
                job.title.as_deref(),
                job.uploader.as_deref(),
                job.license_label.as_deref(),
                job.thumb_url.as_deref(),
                job.webpage_url.as_deref(),
                job.state.as_str(),
                job.fmt.as_deref(),
                job.path.as_deref(),
                job.duration_sec,
                job.size_bytes,
                job.playlist_total.map(|value| value as i64),
                job.playlist_completed.map(|value| value as i64),
                job.playlist_items.as_deref(),
                job.created_at,
                job.updated_at,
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

    pub fn delete_download(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM downloads WHERE id = ?1", params![id])
            .context("failed to delete download")?;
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
            let duration_opt: Option<i64> = row.get(9)?;
            let size_opt: Option<i64> = row.get(10)?;
            let status: String = row.get(12)?;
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
                path: row.get(8)?,
                duration_sec: duration_opt.map(|value| value.max(0) as u64),
                size_bytes: size_opt.map(|value| value.max(0) as u64),
                created_at: row.get(11)?,
                playlist_id: row.get(13)?,
                playlist_name: row.get(14)?,
                folder_id: row.get(15)?,
                folder_name: row.get(16)?,
                folder_path: row.get(17)?,
                folder_kind: row.get(18)?,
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
}

fn resolve_data_dir() -> Result<PathBuf> {
    if let Some(project_dirs) = ProjectDirs::from("com", "UltimateDownloader", "UltimateDownloader")
    {
        return Ok(project_dirs.data_dir().to_path_buf());
    }

    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".ultimate_downloader");
    Ok(fallback)
}

pub fn utc_now_string() -> String {
    Utc::now().to_rfc3339()
}
