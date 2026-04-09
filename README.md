# Kava

Kava is a Windows-first desktop application built with Tauri, React, and TypeScript for media downloading, local library organization, file conversion, and integrated audio playback.

This README describes the repository as it is wired today. It is not a roadmap.

## Current product snapshot

The mounted application currently exposes three pages:

- **Downloads**: paste a URL, let the app analyze it through `yt-dlp`, then enqueue audio or video downloads. The active UI supports single items and playlists, standard quality presets (`low`, `medium`, `high`), and an expert mode with explicit format choices.
- **Library**: browse downloaded and scanned local media with search, filters, playlists, custom folders, optimistic deletion, and background rescan. Audio can be played inside the app; videos are opened externally from the library flow.
- **Settings**: configure download quality, audio and video directories, language, "use system language", update preference, and inspect runtime diagnostics.

## What works today

- Real URL analysis through `yt-dlp`
- Real download queue with pause, resume, cancel, remove, and progress updates
- Playlist support with partial item selection
- Local SQLite persistence for downloads, metadata, library cache, preferences, playlists, folders, conversions, and license state
- Library snapshot-first loading with a background rescan pass
- Virtualized library list with `react-virtuoso`
- Local playlist and custom folder management
- File moves when associating items with custom folders
- FFmpeg-based conversion jobs with preparation and progress dialogs
- Integrated audio playback through an `mpv` backend, with HTML media-element fallback
- Runtime diagnostics for `yt-dlp`, `ffmpeg`, and `mpv`
- On-demand `yt-dlp` runtime update check and binary update flow
- Windows window handling for maximized startup and compact mini-player behavior

## Important limitations

These areas exist only partially or remain intentionally simple in the current repository state:

- The app update check is stubbed; `system_check_update` currently reports `up_to_date`
- Licensing is local and mocked; activation is based on key prefixes such as `LIFE-`, `MONTH-`, and `FREE-`
- The free plan quota is computed from completed downloads, but it is not enforced in `enqueue_download`
- `cookiesProfile` exists in payloads but is not fully wired through to `yt-dlp`
- The active player is `mpv`, not a full `libVLC` integration
- The mounted settings UI only exposes a subset of the preferences stored on the backend
- The repository does not currently contain a maintained automated test suite

## Active repository structure

The current product flow is anchored in these files:

- Frontend entry points:
  - `src/main.tsx`
  - `src/App.tsx`
- Mounted pages:
  - `src/pages/Downloads/DownloadsPage.tsx`
  - `src/pages/Library/LibraryPage.tsx`
  - `src/pages/Settings/SettingsPage.tsx`
- Core Tauri backend modules:
  - `src-tauri/src/main.rs`
  - `src-tauri/src/commands/mod.rs`
  - `src-tauri/src/worker.rs`
  - `src-tauri/src/conversion.rs`
  - `src-tauri/src/player.rs`
  - `src-tauri/src/runtime.rs`
  - `src-tauri/src/db.rs`
  - `src-tauri/src/state.rs`

The `src/features/*` tree still contains older or partially reused UI pieces. It should not be treated as the source of truth for the currently mounted product.

## Stack

- Frontend: React 18, TypeScript, Vite, Tailwind CSS, Radix UI, Zustand, Framer Motion, i18next, react-hook-form, react-hotkeys-hook, TanStack Table, react-virtuoso, sonner
- Backend: Tauri 1.x, Rust, Tokio, Rusqlite, Serde, Tracing
- Media tooling: `yt-dlp`, `ffmpeg` / `ffprobe`, `mpv`
- Persistence: SQLite (`kava.db` under the app data directory)

## Scripts

- `npm run dev`: start the Vite dev server
- `npm run build`: build the frontend
- `npm run preview`: preview the frontend build
- `npm run lint`: run ESLint on `src`
- `npm run tauri`: proxy to the Tauri CLI
- `npm run setup:wsl`: prepare the WSL environment for development helpers
- `npm run build:windows-installer`: run `npx tauri build` from WSL and copy the latest NSIS installer back to the repo root

## Running locally

For frontend-only work:

```bash
npm install
npm run dev
```

For the full native app on Windows:

```powershell
Set-Location <path-to-repo>
npm install
npx tauri dev
```

If you work from WSL and need to validate the native Windows app, use a Windows checkout of the repository and install dependencies on the Windows side as well. A Linux `node_modules` directory is not sufficient for Windows Tauri binaries.

## Runtime and packaging notes

- The backend probes `yt-dlp`, `ffmpeg`, and `mpv` at runtime and surfaces their health in the UI.
- The Tauri bundle configuration targets `NSIS` and `MSI`.
- The repository keeps placeholders under `src-tauri/resources/bin/` and `src-tauri/bin/`; local Windows packaging is expected to supply the actual platform binaries outside Git.
- Release logging on Windows is written to a local log file instead of stdout/stderr, and non-interactive child processes are launched without a visible console window.

See `docs/architecture.md` for the active code structure and `docs/windows-packaging.md` for the current Windows packaging state.
