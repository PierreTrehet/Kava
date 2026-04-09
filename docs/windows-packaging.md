# Windows packaging snapshot

This document describes the Windows packaging and runtime behavior that is actually present in the repository today. It is not a production release checklist.

## Current Tauri bundle configuration

`src-tauri/tauri.conf.json` currently defines:

- `productName`: `Kava`
- `identifier`: `com.kava.desktop`
- `version`: `0.1.0`
- bundle targets: `nsis` and `msi`
- bundle resources:
  - `resources/bin/**/*`
  - `resources/lib/**/*`
- WiX language: `fr-FR`

The main window is configured to open maximized and remains resizable.

## Runtime tools actually used

The active Windows application depends on these tools:

- `yt-dlp` for analysis and downloading
- `ffmpeg` and `ffprobe` for post-processing, probing, thumbnail work, and conversion
- `mpv` for integrated audio playback

Important nuance:

- the active player implementation is `mpv`
- residual `libVLC` resources may still exist in local packaging layouts, but the mounted product is not built around a live `libVLC` player

## Repository state for packaged binaries

The repository currently keeps placeholders under:

- `src-tauri/resources/bin/`
- `src-tauri/bin/`

Heavy runtime executables are intentionally not tracked in Git by default. Local builds or packaging runs are expected to provide the actual Windows binaries outside the repository history.

## Data, logs, and local state

The backend stores app data under the directory returned by:

```rust
ProjectDirs::from("com", "Kava", "Kava").data_dir()
```

Fallback when that lookup fails:

- `./.kava`

Important files and folders:

- SQLite database: `kava.db`
- logs directory: `<data_dir>/logs`

`system_open_logs` opens that logs directory for the user.

## Windows-specific runtime behavior already implemented

The current codebase already includes several Windows-specific fixes:

- the release executable uses `windows_subsystem = "windows"` so a console window does not appear on launch
- release logging is redirected to a local log file instead of stdout/stderr
- non-interactive child processes are launched with `CREATE_NO_WINDOW`
- the main window opens maximized
- compact mini-player chrome changes are handled through native window style updates, not only CSS
- mini-player restore behavior is explicitly handled so standard window controls come back correctly

## Installer and build helpers

The repository includes a WSL-oriented helper:

- `npm run build:windows-installer`

This script runs `npx tauri build` from the Windows checkout and copies the latest generated NSIS installer back to the repository root.

## What is not production-complete yet

These items should not be described as fully finished:

- Authenticode signing is not configured as a completed in-repo release pipeline
- application auto-update is not wired end to end; `system_check_update` currently returns `up_to_date`
- there is no documented public CI/CD pipeline for signed Windows releases in the repository
- ARM64 packaging should not be assumed to be ready from the current repository state

## Practical implication

The project is clearly set up for Windows desktop delivery through Tauri, but the repository should be described as a Windows-first application with a partially manual packaging process, not as a fully automated and production-locked Windows release pipeline.
