-- Frozen SQLite schema from v0.4.11. No user data.
BEGIN;
CREATE TABLE IF NOT EXISTS downloads (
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
);
CREATE TABLE IF NOT EXISTS thumbnails (
    id TEXT PRIMARY KEY,
    video_id TEXT,
    local_path TEXT,
    source_url TEXT,
    w INTEGER,
    h INTEGER,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS download_meta (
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
);
CREATE TABLE IF NOT EXISTS prefs (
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
);
CREATE TABLE IF NOT EXISTS license (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    token TEXT,
    plan TEXT,
    status TEXT,
    expires_at TEXT,
    last_checked_at TEXT,
    device_count INTEGER,
    device_limit INTEGER,
    email TEXT
);
CREATE TABLE IF NOT EXISTS feeds (
    id TEXT PRIMARY KEY,
    url TEXT UNIQUE,
    title TEXT,
    last_sync_at TEXT
);
CREATE TABLE IF NOT EXISTS library_playlists (
    id TEXT PRIMARY KEY,
    name TEXT,
    item_ids TEXT,
    created_at TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS library_folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT CHECK(kind IN ('audio','video','mixed')) NOT NULL,
    path TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS library_favorites (
    id TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE IF NOT EXISTS library_cache (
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
);
CREATE TABLE IF NOT EXISTS conversions (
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
);
CREATE INDEX IF NOT EXISTS downloads_status_created ON downloads(status, created_at DESC);
CREATE INDEX IF NOT EXISTS downloads_path ON downloads(path);
CREATE INDEX IF NOT EXISTS library_cache_path_nocase ON library_cache(path COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS active_queue_time ON downloads(datetime(created_at), datetime(updated_at)) WHERE queue_hidden=0;
PRAGMA user_version=1;
COMMIT;
