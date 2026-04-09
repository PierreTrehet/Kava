# Initial architecture

## Overview

- **Client**: React + Vite (TypeScript), Tailwind, Zustand, with future integration of Radix UI, shadcn/ui, and Framer Motion.
- **Shell**: Tauri (Rust). IPC commands are expected to live in `src-tauri/src/commands.rs` (to be created / extended).
- **Media**: `yt-dlp` for analysis / downloading, FFmpeg for post-processing, `libVLC` for playback.
- **Storage**: SQLite embedded in Tauri for downloads / prefs / license / thumbnails / feeds, following the schema described in `AGENTS.md`.

## Frontend modules

- `features/analysis`: URL input, metadata rendering, license detection, enqueueing into the queue (audio / video).
- `features/downloads`: queue tracking (`queued|probing|downloading|postproc|paused|done|error`), pause / resume / cancel / remove actions, listening to `queue://job` events (payload `{ job, removed }`).
- `features/library`: virtual tabular media view (TanStack Table + React-Virtuoso to be added).
- `features/player`: libVLC controls, HTML5 fallback.
- `features/settings`: preferences + freemium / license + diagnostics.
- `store`: Zustand stores (queue, library, preferences to be added) with Tauri listeners (`queue://job`).
- `worker`: Rust download simulation (`yt-dlp` / `ffmpeg`) pending full real integration, supporting pause / resume / cancel and emitting `queue://job`.

## Critical path

1. IPC `analyze_url` -> `yt-dlp --dump-json` (implemented, parsed into `MediaMeta`).
2. Download worker (`yt-dlp` / `ffmpeg`) exists: segmented resume, cleanup, and quota reporting still need hardening.
3. Enrich `diagnostics_get` (FFmpeg / `yt-dlp` / `libVLC` versions, SHA) and expose more information in the UI.
4. Synchronize the queue with the library (SQLite) and the UI (persisted state available, sync still to be finalized + library events).
5. Add playback through `libVLC`.
6. Implement freemium / licensing + lightweight backend (JWT) + auto-update.

## Security & compliance

- Strict URL validation on the Rust side.
- `yt-dlp` / FFmpeg execution in an isolated temporary directory.
- Encrypted cookie handling (`cookiesProfile`).
- Local logs, opt-in telemetry.

## Windows distribution

- Windows binaries (x64 / ARM64) embedded in `src-tauri/resources/bin/win-{arch}`.
- Inno Setup / NSIS or MSIX installer with Authenticode signing.
- Auto-update: signed manifest + rollback.
- Tauri events: `queue://job` for queue updates, to be generalized further (player, diagnostics, etc.).

### Next media integrations

- Stabilize the `yt-dlp` / `ffmpeg` workflow (partial resume, network error handling, temporary file cleanup).
- Implement pause / resume / cancel through process control (kill / pause), plus output persistence (files + metadata).
- Emit events for the library (`library://updated`) and the player (`player://state`).
- Enrich diagnostics with detected versions (`yt-dlp -U`, `ffmpeg -version`, `libvlc --version`) and SHA-256.
- Telemetry / observability: Sentry (desktop) + performance counters (download time, size, errors).

### Download worker (TODO)

- Environment variable `UD_DOWNLOAD_SIMULATION=1`: forces the simulator fallback (useful in development).

- Stabilize `yt-dlp` supervision (segmented resume, network backoff, persistent logs).
- Support richer FFmpeg post-processing (normalization, tag recovery) and feed the database (`downloads` / `thumbnails`).
- Keep download history (`downloads_history` table) and provide detailed diagnostics.
- Pause / resume: rely on `--download-sections` or `.part` caches to resume precisely, and handle pause correctly on Windows.
- Cancel: clean temporary files and map errors (disk full, quota, etc.).
- Freemium / quota: decrement on `done`, roll back on error, synchronize with license state.
- Telemetry: average download time, size, error rate (Sentry + logs).
