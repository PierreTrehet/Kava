# Kava (Windows)

Windows desktop application built with Tauri + React for media downloading, local library organization, and integrated audio playback.

## Architecture

- **Frontend**: React + TypeScript + Tailwind + Radix (to be expanded), organized by feature areas (`analysis`, `downloads`, `library`, `player`, `settings`).
- **Backend**: Tauri shell (Rust) exposed through IPC. Available commands include `analyze_url`, `enqueue_download`, `pause_job`, `resume_job`, `cancel_job`, `remove_job`, `get_queue_snapshot`, and `diagnostics_get`.
- **Worker**: `worker.rs` orchestrates the `yt-dlp`/`ffmpeg` pipeline (JSON progress, post-processing, `queue://job` events), with a simulation fallback for development through `UD_DOWNLOAD_SIMULATION=1`.
- **State**: Zustand stores power the queue and library state, synchronized through IPC and real-time events.
- **Native dependencies**: `yt-dlp`, FFmpeg, and libVLC resources remain part of the project setup.

## Scripts

- `npm run dev`: starts Vite.
- `npm run build`: creates a production frontend build.
- `npm run tauri`: proxies to the Tauri CLI (must be installed separately).
- `npm run lint`: runs the TypeScript/React lint checks.
- `npm run setup:wsl`: prepares the native environment (Rust, GTK/WebKit dependencies, symlinks) for WSL/Ubuntu.

## Windows Build Checklist

> These commands are intended for Windows 10/11 in PowerShell. Do not use Yarn because the repository does not version `yarn.lock`.

### Prerequisites

- Node.js LTS (`npm >= 8`)
- Stable Rust with the `x86_64-pc-windows-msvc` toolchain
- Visual Studio Build Tools (C++/MSVC)
- Tauri CLI 1.x: `cargo install tauri-cli --version ^1.5 --locked`

### Quick Clean Build

```powershell
git pull --ff-only
Remove-Item -Recurse -Force .\dist, .\src-tauri\target -ErrorAction SilentlyContinue
npm install          # regenerate node_modules + package-lock.json
npm run build        # build the React frontend
cargo tauri build --target x86_64-pc-windows-msvc
```

The signed bundle / installer is generated in `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\`.
Add `-- --release` to the Tauri command if you want to force an explicit release build.

## Next Steps

1. Harden the Rust worker: partial resume (`--continue`), temp file cleanup, freemium quotas, and better network error handling.
2. Extend the IPC layer: preferences, library events, and richer real-time updates for the library, player, and diagnostics (`diagnostics_get` is still a stub).
3. Expand the Tailwind setup, Radix components, and Framer Motion usage.
4. Implement auto-update, license handling (JWT), freemium quota enforcement, and payment backend support.
5. Complete the automated test setup (unit + e2e) and the Windows distribution flow (Inno Setup/MSIX) with Authenticode signing.

## Short-Term Technical Roadmap

- Media worker: stabilize the `yt-dlp`/`ffmpeg` pipeline (segmented resume, network backoff) and persist metadata (SQLite, thumbnails).
- Real-time events: expand support for the player (`player://state`) and library (`library://updated`).
- Diagnostics: expose binary SHA/version detection and richer UI surfaces in settings.
- Telemetry / observability: integrate desktop error tracking and structured logs (download success / failure).
- Performance: add instrumentation (average download time, queue throughput) and freemium quota visibility.

### Media Notes

- The `UD_DOWNLOAD_SIMULATION` environment variable (default `0`) enables the legacy simulated download flow. Set it to `1` to re-enable fake progress.

- `analyze_url` calls `media::analyze_with_ytdlp` and returns an error when `yt-dlp` is missing / not found.
- The current worker already drives the `yt-dlp` / `ffmpeg` flow with real-time progress. Metadata persistence (SQLite, thumbnails) and library / player event emission still need to be expanded.
- Pause / resume / cancel behavior should continue to rely on process management (see `docs/architecture.md` for the remaining TODOs).

To run Tauri in development mode on Windows:

```powershell
Set-Location <path-to-repo>
npm install
npx tauri dev
```
