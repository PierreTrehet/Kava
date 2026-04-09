# Architecture snapshot

This document describes the architecture that is actually wired in the repository today. It is meant to reflect the current application, not a future target state.

## Top-level layout

Active entry points:

- Frontend:
  - `src/main.tsx`
  - `src/App.tsx`
- Mounted pages:
  - `src/pages/Downloads/DownloadsPage.tsx`
  - `src/pages/Library/LibraryPage.tsx`
  - `src/pages/Settings/SettingsPage.tsx`
- Core backend modules:
  - `src-tauri/src/main.rs`
  - `src-tauri/src/commands/mod.rs`
  - `src-tauri/src/worker.rs`
  - `src-tauri/src/conversion.rs`
  - `src-tauri/src/player.rs`
  - `src-tauri/src/runtime.rs`
  - `src-tauri/src/db.rs`
  - `src-tauri/src/state.rs`

The `src/features/*` tree still contains older components and utilities. Some pieces are reused, but it is not the authoritative map of the mounted application.

## Frontend flow

### App shell

`src/App.tsx` mounts three views:

- `downloads`
- `library`
- `settings`

The library view remains mounted after the first visit so that scroll position, selection, and local UI state are preserved when navigating away and back.

The compact mini-player is not a separate window. It is a mode change applied to the main Tauri window, with native window chrome adjustments performed through backend commands.

### Downloads page

`src/pages/Downloads/DownloadsPage.tsx` is the active download surface. It currently supports:

- URL-driven analysis through `analyze_url`
- automatic refresh of analysis state from the current draft URL
- single-media and playlist handling
- standard quality choices (`low`, `medium`, `high`)
- expert format selection
- playlist sub-selection before enqueueing
- queue browsing and per-item actions
- association of completed items with playlists and folders

### Library page

`src/pages/Library/LibraryPage.tsx` is the active library surface. It currently supports:

- hydration from a persisted snapshot
- background rescan requests
- search and deferred filtering
- playlist and folder filters
- multi-selection
- optimistic deletion
- playlist and folder association dialogs
- conversion dialogs
- in-app audio playback controls

The visible list is virtualized with `react-virtuoso`.

### Settings page

`src/pages/Settings/SettingsPage.tsx` exposes a subset of stored preferences:

- default download quality
- audio directory
- video directory
- language
- "use system language"
- auto-update preference
- diagnostics and runtime health panels

The backend stores more preference fields than the mounted settings page currently edits.

## Backend command surface

`src-tauri/src/main.rs` registers the active Tauri command set. The most important groups are:

- Downloads:
  - `analyze_url`
  - `enqueue_download`
  - `get_queue_snapshot`
  - `pause_job`
  - `resume_job`
  - `cancel_job`
  - `remove_job`
- Library:
  - `library_get_items`
  - `library_request_rescan`
  - `library_rescan_items`
  - `library_get_playlists`
  - `library_get_folders`
  - `library_create_folder`
  - `library_update_folder`
  - `library_delete_folder`
  - `library_remove_items`
  - playlist and folder association commands
- Conversion:
  - `convert_prepare`
  - `convert_enqueue`
  - `convert_control`
  - `convert_remove`
  - `convert_list`
- Player:
  - `player_load`
  - `player_play`
  - `player_pause`
  - `player_stop`
  - `player_seek`
  - `player_set_volume`
  - `player_state`
- Preferences, diagnostics, runtime, and system:
  - `prefs_get`
  - `prefs_set`
  - `diagnostics_get`
  - `system_check_runtime`
  - `system_update_ytdlp`
  - `system_check_update`
  - `system_open_logs`
  - `window_set_mini_player_chrome`
  - `window_set_transitions_disabled`
- License:
  - `license_status`
  - `license_activate`
  - `license_verify`
  - `license_remove`

## Download pipeline

The download flow is real and backend-driven:

1. `analyze_url` probes playlists first, then falls back to standard `yt-dlp` analysis for single media.
2. `enqueue_download` creates a queued job persisted in application state and SQLite.
3. `worker.rs` spawns and supervises `yt-dlp`, parses progress output, handles post-processing, and emits `queue://job` events.
4. Jobs transition through queue states such as `queued`, `probing`, `downloading`, `postproc`, `done`, `error`, and `paused`.
5. Completed items are merged into the library through persisted records and filesystem-aware refreshes.

The worker is not just a simulator. A simulation fallback still exists behind `UD_DOWNLOAD_SIMULATION=1`.

## Library model and rescan strategy

The library is not a plain view over the download queue.

- Data is persisted in SQLite and merged with filesystem discovery.
- `library_get_items` returns the current persisted snapshot.
- `library_request_rescan` starts an asynchronous filesystem rescan and emits `library://rescan` events with `started`, `completed`, or `error` status.
- Cached library metadata is reused when file identity still matches.
- Playlist and folder associations are persisted separately from the raw download records.

This means the library is designed to show something quickly from cached state, then reconcile in the background rather than blocking on a full disk walk.

## Persistence

The application database is stored in `kava.db` under the directory returned by `ProjectDirs::from("com", "Kava", "Kava").data_dir()`, with a fallback to `./.kava`.

Important tables include:

- `downloads`
- `download_meta`
- `thumbnails`
- `prefs`
- `license`
- `library_playlists`
- `library_folders`
- `library_cache`
- `conversions`

## Conversion subsystem

`src-tauri/src/conversion.rs` provides a real FFmpeg-based conversion pipeline:

- `convert_prepare` inspects source media with `ffprobe`
- Rust generates a set of conversion suggestions
- conversion jobs are executed asynchronously
- progress is emitted on `conversion://job`

Current limitation:

- `convert_control` only supports `cancel`; pause and resume are not implemented in the active backend

## Player subsystem

The active player implementation lives in `src-tauri/src/player.rs`.

- Primary backend: `mpv`
- Fallback backend: HTML media element (`mediaElement`)
- The backend reports player state snapshots to the frontend
- The library UI is wired for integrated audio playback
- Videos are not played in a full embedded player from the active library flow; they are opened externally

The repository may still contain residual `libVLC` packaging traces, but the mounted product is not built around `libVLC` playback.

## Runtime health, diagnostics, license, and update

### Runtime and diagnostics

- `diagnostics_get` returns app version, Tauri version, OS/arch, and binary presence/version/path summaries for `yt-dlp`, `ffmpeg`, and `mpv`
- `system_check_runtime` probes binary health and can optionally compare `yt-dlp` against the latest GitHub release
- `system_update_ytdlp` downloads and replaces the `yt-dlp` runtime binary after checksum verification

### License and quota

- License activation is local and mock-based
- Key prefixes determine the plan type (`LIFE-`, `MONTH-`, `FREE-`)
- Quota is computed from completed downloads
- Quota is informative only today; it does not block `enqueue_download`

### Application update

- `system_check_update` is currently a stub and returns `up_to_date`
- There is no complete in-repo application auto-update flow yet

## Windows-specific behavior

The Windows build contains application-specific window handling:

- release builds hide the console window
- release logging is redirected to a local log file
- background child processes are launched with `CREATE_NO_WINDOW`
- the main window opens maximized
- compact mini-player chrome, dragging, and edge resizing rely partly on native window style changes, not only frontend CSS

## Current gaps

The repository still has clear limitations that should be documented honestly:

- no full payment backend
- no server-backed JWT/ED25519 licensing flow
- no enforced freemium paywall
- no fully wired cookie import into `yt-dlp`
- no maintained automated test suite in the repository
