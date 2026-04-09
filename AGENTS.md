# AGENTS.md - Kava (mirror of the current repository state)

This document describes the real state of the project as it exists today in the repository. It replaces an older vision / roadmap-oriented version and should be read as a snapshot of the code that is actually present, not as a list of future goals.

Reference date: 2026-04-09
Analyzed root: `<repo-root>`

## 0) Document goal

Goals:

- give agents and developers a faithful view of what is really implemented;
- clearly distinguish active code from prototype code, legacy code, and undeveloped intentions;
- avoid assuming that subsystems exist when they are not yet wired into the application.

Reading rules:

- the source of truth is the code;
- if this document diverges from the code, the code wins;
- several repository docs (`README.md`, `docs/architecture.md`, `docs/windows-packaging.md`, and the older version of this file) still partially reflect roadmap thinking and do not always match the app that is actually wired up.

## 1) Quick snapshot

The project is a Windows desktop app based on Tauri + React/Vite/TypeScript with a local Rust backend.

What really works today:

- URL analysis through `yt-dlp`;
- audio and video downloads with a real backend queue;
- playlist support with partial selection;
- local library with search, filters, playlists, and custom folders;
- Library loading with "snapshot first, rescan later" using a persistent SQLite cache;
- virtualized Library list with `react-virtuoso`;
- media conversion through `ffmpeg`;
- integrated audio playback, with a backend player built on `mpv`;
- compact mini-player with window dragging and horizontal resizing;
- local SQLite persistence;
- basic settings;
- main Windows window opening maximized by default;
- Windows release build without a visible console for the user;
- diagnostics, mocked local licensing, and a stubbed backend update check.

What is not really implemented yet or not wired end-to-end:

- a real payment backend;
- JWT / ED25519 license verification;
- a real auto-update flow;
- free-tier quota enforcement at download time;
- cookie import actually wired into `yt-dlp`;
- `libVLC` actually used by the player;
- a full UI surface for diagnostics / license / update;
- a versioned automated test suite in the repository.

## 2) Naming and current inconsistencies

The repository still mixes several names:

- displayed product name: `Kava` in `src-tauri/tauri.conf.json`;
- npm package name: `ultimate-downloader` in `package.json`;
- Rust crate name: `ultimate-downloader` in `src-tauri/Cargo.toml`;
- some data / log paths still use `UltimateDownloader`;
- the SQLite database is named `ultimate_downloader.db`.

Consequence:

- any app description must account for this incomplete rename;
- if an agent touches packaging, local storage, or product identity, every layer must be checked separately.

## 3) Actually active tree

Main active entry points:

- frontend:
  - `src/main.tsx`
  - `src/App.tsx`
- mounted pages:
  - `src/pages/Downloads/DownloadsPage.tsx`
  - `src/pages/Library/LibraryPage.tsx`
  - `src/pages/Settings/SettingsPage.tsx`
- Tauri backend:
  - `src-tauri/src/main.rs`
  - `src-tauri/src/commands/mod.rs`
  - `src-tauri/src/worker.rs`
  - `src-tauri/src/conversion.rs`
  - `src-tauri/src/player.rs`
  - `src-tauri/src/db.rs`
  - `src-tauri/src/state.rs`

Code that exists but is not central / partly legacy:

- `src/features/*`: contains older UI building blocks and stores; most of it is not mounted by `src/App.tsx`;
- `src/features/analysis/format-utils.tsx`: still imported by the current Downloads page;
- `recovered_local_work/`: recovered work archive, not wired into the active application;
- several UI components exist but are not used in the currently mounted flow.

Implication for agents:

- do not assume a `features` directory reflects the app that is actually shown;
- always start from the mounted pages and the registered Tauri commands.

## 4) Real stack and packages

### Frontend

Technologies actually used:

- React 18
- TypeScript
- Vite
- Tailwind CSS
- Radix UI
- Zustand
- Framer Motion
- i18next / react-i18next
- react-hook-form
- react-hotkeys-hook
- TanStack Table
- react-virtuoso
- sonner

Packages visible in `package.json`:

- `@radix-ui/react-dialog`
- `@radix-ui/react-scroll-area`
- `@radix-ui/react-tabs`
- `@tanstack/react-table`
- `@tauri-apps/api`
- `class-variance-authority`
- `date-fns`
- `framer-motion`
- `i18next`
- `lucide-react`
- `react`
- `react-dom`
- `react-hook-form`
- `react-hotkeys-hook`
- `react-i18next`
- `react-virtuoso`
- `sonner`
- `tailwind-merge`
- `zustand`

Frontend dev tooling:

- `vite`
- `typescript`
- `eslint`
- `tailwindcss`
- `postcss`
- `autoprefixer`
- `@tauri-apps/cli`

### Rust backend / Tauri

Technologies and crates that materially matter:

- `tauri`
- `tokio`
- `serde`
- `serde_json`
- `anyhow`
- `thiserror`
- `tracing`
- `tracing-subscriber`
- `uuid`
- `chrono`
- `parking_lot`
- `once_cell`
- `rusqlite` with bundled SQLite
- `walkdir`
- `dirs`
- `directories`
- `sanitize-filename`
- `id3`
- `base64`
- `unicode-normalization`
- `url`
- `libloading`
- `windows-sys`

### Packaged binary tools

Present in the repository / resources:

- `yt-dlp.exe`
- `ffmpeg.exe`
- `ffprobe.exe`
- `ffplay.exe`
- `mpv.exe`
- `mpv.com`
- Windows update scripts (`updater.bat`, `installer/updater.ps1`)
- `libVLC` resources packaged on the build side

Important:

- the repository mainly versions Windows `win-x64` binaries;
- there is no fully committed ARM64 bundle in the current repository state.

## 5) Product actually delivered today

The current app is centered around three tabs / pages:

- `Downloads`
- `Library`
- `Settings`

### Downloads

The current download page allows users to:

- paste a URL and trigger automatic analysis;
- detect a single media item or a playlist;
- choose audio or video download mode;
- choose a simple quality (`low`, `medium`, `high`) in standard mode;
- open an expert mode with detailed format selection;
- select playlist items finely;
- follow job progress through the backend queue;
- associate a completed download with a playlist or a custom folder.

Important note:

- analysis is automatically triggered from URL entry in the active UI; the current product is not structured around a mandatory "Analyze" button.

### Library

The current Library really handles:

- fast loading from persisted state;
- aggregation between `downloads` and SQLite `library_cache`;
- background rescan separated from initial load;
- scanning of custom folders;
- text search;
- filters by source, format, playlist, and folder;
- multi-selection (`Ctrl/Cmd`, `Shift`);
- context menus;
- entry deletion;
- association / dissociation with playlists;
- association / dissociation with folders;
- physical file moves into a custom folder depending on the chosen flow;
- opening the integrated audio player;
- external opening for videos.

Important implementation details:

- `library_get_items` should no longer be understood as a full disk rescan; it reads the persisted snapshot;
- the heavy rescan goes through the dedicated `library_rescan_items` command;
- the frontend hydrates the Library as soon as the app starts, then launches a background rescan;
- after the first visit, `LibraryPage` stays mounted even when the user navigates back to `Downloads`, in order to preserve scroll position, selection, and UI state;
- the visible list is virtualized with `react-virtuoso`;
- list rows use static artwork images or a text fallback, not embedded `<video>` previews inside the scrolling list;
- Library deletion is now optimistic in the UI, with immediate local cleanup followed by an async rescan;
- if the Library looks empty after a virtualized list change, first check the effective height of the Virtuoso container / viewport before assuming a backend issue;
- the `Sync` spinner can appear during background rescan; it should not be interpreted as a need to reload the whole page.

### Settings

The mounted settings page currently exposes mainly:

- default download quality;
- audio folder;
- video folder;
- language;
- "use system language" option.

It still does not expose the full preferences surface stored on the backend side.

## 6) URL analysis and downloading

### Actual commands

The main Tauri commands exposed around downloading are:

- `analyze_url`
- `enqueue_download`
- `pause_download`
- `resume_download`
- `cancel_download`
- `remove_job`
- `get_queue_state`
- `get_queue_history`

### Analysis

Actual implementation:

- `analyze_url` first tries playlist inspection;
- otherwise it runs a standard `yt-dlp` analysis.

`yt-dlp` calls actually used:

- playlist: `--dump-single-json` with flat mode depending on context;
- single media: `--dump-json --no-playlist --skip-download --no-warnings --ignore-config`.

Normalized sources actually recognized by the backend:

- `youtube`
- `soundcloud`
- `tiktok`
- `twitch`
- `instagram`
- `twitter`
- `rss`
- `unknown`

Important:

- the payload does include `cookiesProfile`, but that field is not wired all the way to the `yt-dlp` commands;
- the payload also includes `outTemplate`, but that parameter is not actually used by the current Rust handler.

### Actual downloading

The download worker is real and active in `src-tauri/src/worker.rs`.

It is not just a simulation:

- it drives `yt-dlp` as a child process;
- it parses progress;
- it handles pause, resume, and cancellation through state changes plus process kill / restart;
- a simulation mode exists only as a fallback through `UD_DOWNLOAD_SIMULATION=1`.

`yt-dlp` arguments visible in the real flow:

- `--newline`
- `--ignore-config`
- `--no-warnings`
- `--no-simulate`
- `--progress-template`
- `--output`
- `--continue`
- `--force-overwrites`

In audio mode:

- `-x`
- `--audio-format`
- `--audio-quality 0`
- metadata injection
- thumbnail embedding when the format supports it

In video mode:

- explicit format selection or fallback `bv*+ba/b`
- `--merge-output-format`
- metadata injection
- thumbnail writing / embedding depending on the flow

Features actually present in the worker:

- playlist sub-selection through `--playlist-items`;
- state normalization and event emission;
- final metadata extraction;
- final file renaming;
- residual sidecar cleanup;
- video thumbnail capture through `ffmpeg` when needed.

Queue state values actually manipulated:

- `queued`
- `probing`
- `downloading`
- `postproc`
- `done`
- `error`
- `paused`

Actual event channel:

- `queue://job`

Important limitation:

- `remove_job` accepts `deleteFile`, but physical file deletion is not fully implemented in that exact flow yet; the code still contains a `TODO`.

## 7) Platforms actually covered

The analysis / download backend mainly relies on what `yt-dlp` actually exposes today in the wired code.

Platforms explicitly normalized by the backend:

- YouTube
- SoundCloud
- TikTok
- Twitch
- Instagram
- Twitter/X
- Podcast RSS feeds

The frontend also contains a broader catalog in `src/data/platforms.ts` for the platform exploration modal, for example:

- YouTube
- Twitch
- TikTok
- Instagram
- Twitter/X
- Facebook
- LinkedIn
- Vimeo
- Podcast RSS feeds

Important:

- the platform modal in the UI does not mean every listed source has a specifically developed end-to-end flow;
- the source of truth for real support remains the combination of `yt-dlp` plus backend normalization.

## 8) Library, playlists, and folders

The current Library goes beyond a simple downloads listing.

Capabilities actually implemented:

- merge between persisted data and filesystem scan;
- recovery of download metadata from SQLite;
- local playlist management;
- custom folder management;
- associating an item with a playlist;
- associating an item with a folder and moving the file;
- dissociation with possible move back to the default folder;
- deleting Library items and cleaning playlist references.

Relevant backend tables:

- `downloads`
- `download_meta`
- `library_playlists`
- `library_folders`
- `thumbnails`

Important:

- the older project description did not reflect this "library organization" area at all, even though it is now much more developed than the historical spec suggested.

## 9) FFmpeg conversion

The project contains a real conversion subsystem independent from downloading.

Actual Tauri commands:

- `convert_prepare`
- `convert_enqueue`
- `convert_control`
- `convert_remove`
- `convert_list`

Event channel:

- `conversion://job`

Implementation:

- initial inspection with `ffprobe`;
- conversion suggestions generated in Rust;
- execution of conversion jobs;
- dedicated UI with preparation and progress dialogs.

Suggestions currently hard-coded:

- video:
  - MP4 H264/AAC
  - MKV H265/AAC
  - WebM VP9/Opus
  - remux to source container
- audio:
  - MP3
  - AAC/M4A
  - Opus
  - FLAC
  - WAV

Current backend limitation:

- only `cancel` is actually supported by `convert_control`;
- `pause` and `resume` currently return an unsupported command response.

## 10) Actual player

Critical point: the player that is actually wired is not `libVLC`.

Current backend:

- implemented in `src-tauri/src/player.rs`;
- based on `mpv`;
- exposes a `mediaElement` / HTML fallback.

Actual Tauri commands:

- `player_load`
- `player_play`
- `player_pause`
- `player_stop`
- `player_seek`
- `player_set_volume`
- `player_state`

Active UI:

- `src/pages/Library/LibraryPlayerPane.tsx`

Actual behavior:

- integrated audio playback inside the application;
- periodic polling of player state from the frontend;
- frontend `<audio>` fallback when the backend in use is `mediaElement`;
- for videos in the active Library UI, the app opens the file externally through `openPath(...)` instead of playing it inside a complete embedded video player.

Presence of `libVLC` in the repository:

- `libVLC` DLLs / plugins are still packaged;
- `build.rs` still checks and prepares that part;
- but the player code wired today does not use `libVLC` as its primary engine.

Consequence:

- any agent-facing documentation must describe an `mpv` player with residual `libVLC` traces, not a truly operational `libVLC` player.

### Compact mini-player and window behavior

The compact mini-player is a sensitive area distinct from the standard bottom playback bar.

Actual behavior expected today:

- the compact mini-player is a mutation of the existing Tauri window, not a second window or separate player;
- its outer background must be fully green, with no visible white corners;
- the window must be draggable from the non-interactive center area;
- the window must be horizontally resizable from its edges;
- the code intentionally avoids starting a drag if the pointer starts near an edge, so resize is not broken;
- when switching back from mini-player to the standard window, native Windows controls must be restored correctly: minimize, maximize / restore, thick frame;
- if a user reports "white player borders", first check whether they mean the compact mini-player and not the normal bottom playback bar.

## 11) Settings, license, quota, diagnostics, update

### Preferences

The backend persists more fields than the currently mounted Settings page exposes.

Preferences actually stored:

- `audioDefault`
- `videoDefault`
- `theme`
- `updatesAuto`
- `filenameTemplate`
- `normLoudness`
- `telemetry`
- audio / video directories
- language / system language

But the mounted Settings page currently exposes only the basic subset.

### License

A licensing subsystem exists, but it is a mocked local implementation, not a complete server-backed architecture.

Actual commands:

- `license_status`
- `license_activate`
- `license_verify`
- `license_remove`

Actual behavior:

- activation is based on key prefixes;
- `LIFE-*` => lifetime plan;
- `MONTH-*` => monthly plan;
- `FREE-*` => free plan.

It is not:

- a signed JWT verification flow;
- a complete network activation flow;
- a robust device binding implementation.

### Free quota

The free quota exists as an informative backend calculation:

- current quota: 10 downloads;
- computed from the number of completed downloads.

Important limitation:

- the quota is not actually blocking in the `enqueue_download` flow;
- there is therefore no fully enforced paywall in the active code today.

### Diagnostics

A diagnostics endpoint exists on the backend and returns, among other things:

- app version;
- Tauri version;
- OS / architecture;
- `yt-dlp` status / version;
- `ffmpeg` status / version;
- `mpv` status / version.

Actual command:

- `diagnostics_get`

Related function:

- `system_open_logs` opens the local logs folder.

### Update

The backend exposes an update check, but it is stubbed.

Actual command:

- `system_check_update`

Current state:

- it essentially returns "up_to_date";
- there is no real end-to-end auto-update flow wired into the current product.

## 12) Actual SQLite database

The real local database managed by `src-tauri/src/db.rs` contains at least:

- `downloads`
- `thumbnails`
- `download_meta`
- `prefs`
- `license`
- `feeds`
- `library_playlists`
- `library_folders`
- `conversions`

### `downloads` table

The `downloads` table is richer than in the older spec. It notably includes:

- job and video identifiers;
- `source`, `kind`, `status`;
- `url`;
- audio / video format;
- progress, speed, ETA;
- title, uploader, license, thumbnail, webpage URL;
- playlist and folder information;
- path, duration, size, error;
- timestamps.

### Additional important tables

Tables absent from the older documentation but actually present:

- `download_meta`
- `library_playlists`
- `library_folders`
- `conversions`

Implication:

- any serious project description must now include library organization and conversion, not only downloads.

## 13) Actual Windows resources and packaging

The project is clearly focused on Windows desktop delivery through Tauri.

Items visible in configuration:

- `productName`: `Kava`
- `version`: `0.1.0`
- `identifier`: `com.example.ultimatedownloader`
- configured bundles: `nsis`, `msi`
- packaged resources:
  - `resources/bin/**/*`
  - `resources/lib/**/*`

Tauri shell allowlist:

- limited to the `yt-dlp` and `ffmpeg` binaries.

Concrete native resources present:

- `yt-dlp`
- `ffmpeg`
- `ffprobe`
- `ffplay`
- `mpv`
- residual `libVLC`

Actual packaging state:

- the repository contains useful Windows scripts and artifacts;
- but current documentation must not describe a fully finalized / signed release pipeline as if it were already production-locked end to end.

Windows fixes actually wired in the current code:

- the Windows Tauri release binary uses `windows_subsystem = "windows"` to prevent a visible console from opening at launch;
- in Windows release builds, `tracing` is redirected to a local log file instead of stdout / stderr;
- non-interactive child process launches go through a shared helper that applies `CREATE_NO_WINDOW` on Windows;
- the main window is configured to open maximized;
- mini-player frame / chrome issues should no longer be treated as CSS-only bugs: part of the logic is native in `window_set_mini_player_chrome`.

## 14) Major gaps between the old spec and the current code

The biggest gaps are:

- the real player is `mpv`, not `libVLC`;
- the local library and conversion systems are far more advanced than what the older spec described;
- the license / payment system is currently a local mock, not a full JWT-backed backend;
- the free quota is computed but not really enforced;
- update is stubbed, not a production-ready auto-update flow;
- the current Settings page exposes only part of the available preferences;
- cookies are planned in payloads but not actually wired into `yt-dlp`;
- some docs describe Windows x64 + ARM64, but only the `win-x64` ecosystem is really visible in repository resources;
- there is no versioned automated test suite in the current repository state;
- large parts of `src/features` and `recovered_local_work` do not represent the current mounted flow.

## 15) Tools and modules an agent must know

Runtime tools that are structurally important:

- `yt-dlp` for analysis and downloading;
- `ffmpeg` / `ffprobe` for post-processing, thumbnails, and conversion;
- `mpv` for playback;
- SQLite through `rusqlite`;
- Tauri IPC for the frontend / backend bridge.

Structurally important backend modules:

- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/worker.rs`
- `src-tauri/src/conversion.rs`
- `src-tauri/src/player.rs`
- `src-tauri/src/db.rs`
- `src-tauri/src/state.rs`
- `src-tauri/src/diagnostics.rs`

Structurally important frontend modules:

- `src/App.tsx`
- `src/pages/Downloads/*`
- `src/pages/Library/*`
- `src/pages/Settings/*`
- `src/lib/ipc.ts`
- `src/data/platforms.ts`
- `src/data/languages.ts`

## 16) Guidance for future agents

When working on this repository:

- always start from `src/App.tsx` to identify the actually mounted flow;
- check whether a component or store is really used before inferring a product feature from it;
- treat `mpv` as the real playback engine today;
- treat license / update / payment as partial or mocked areas unless the code proves otherwise;
- do not describe ARM64, `libVLC`, a blocking paywall, a payment backend, or a complete auto-update flow as existing features without explicit verification in the code;
- after a change, prefer real live validation through native Tauri on Windows rather than purely theoretical validation;
- use Playwright to replay affected flows, check regressions, and visually confirm the UI behavior;
- when a change touches the interface, the expected validation includes visual state, key interactions, and the absence of obvious malfunction in the running app;
- if you document product capabilities, always distinguish between "present in code", "present but not wired", and "only planned in docs".

### Recent fixes to know before starting another investigation

The recent change series mainly affected:

- `src-tauri/src/main.rs` and `src-tauri/src/process.rs`: removal of the visible Windows console in release and alignment of child processes to run windowless;
- `src-tauri/src/db.rs`, `src-tauri/src/state.rs`, `src-tauri/src/commands/mod.rs`: snapshot / rescan split for the Library, addition of `library_cache`, new `library_rescan_items`, immediate cache cleanup on delete;
- `src/store/libraryStore.ts`, `src/App.tsx`, `src/pages/Library/LibraryPage.tsx`, `src/pages/Library/LibraryList.tsx`: startup hydration, background rescan, Library page kept mounted, list virtualization, optimistic deletion;
- `src/lib/tauri.ts`, `src-tauri/src/commands/mod.rs`, `src/components/player/PlaybackBar.tsx`, `src/components/layout/WindowChrome.tsx`, `src-tauri/tauri.conf.json`: maximized opening, proper mini-player restoration, horizontal resize, drag, white-corner removal, and restoration of native Windows buttons.

These areas should not be re-investigated as if nothing had been done. Before proposing a new hypothesis, read those files first.

### Expected targeted validation checklist

When a change touches Windows windowing, the mini-player, or Library performance, the minimum expected validation is:

- launch native Tauri on Windows and verify that the main window opens maximized;
- verify the first standard-window -> fullscreen / maximized transition immediately after opening, because that has historically been sensitive;
- verify the compact mini-player: no white corners, draggable center, resizable edges, proper return to the standard window;
- verify that after returning from the mini-player, Windows minimize / maximize buttons are not grayed out;
- verify cold Library load: existing items should appear quickly from the snapshot, then optionally resynchronize in the background;
- verify `Downloads -> Library -> Downloads -> Library` navigation without destructive remount or empty-page glitches;
- verify fast scrolling in the Library, keeping in mind that artworks are images rather than live video previews now;
- verify affected web flows with Playwright, but do not treat Playwright as a substitute for native Tauri validation on chrome / windowing bugs.

### Watch points for future turns

- if the user talks about a freeze during resize / maximize, check whether it only concerns the very first maximize after startup or is reproducible every time;
- if the user says "the player", immediately disambiguate between the normal bottom playback bar and the compact mini-player;
- if the Library appears empty while data still exists on disk, first check the virtualized list viewport, then the `library_get_items` snapshot, then the heavy rescan;
- if deleting an item freezes the app again, inspect rescans or synchronous mutations still triggered after delete before focusing on file deletion itself.

### Practical procedure to launch Tauri Windows from WSL

When an agent needs to launch the Windows application from WSL, prefer a generic and portable procedure:

- work against a Windows checkout of the repository in parallel with the WSL checkout;
- verify that Node dependencies are installed on the Windows side, because a `node_modules` installed only on Linux does not contain the native Windows binaries required by Tauri and Rollup;
- launch Tauri from the Windows checkout with `npx tauri dev` or `npm run tauri -- dev`;
- reference command:

```bash
cmd.exe /C "cd /d <windows-repo-root> && npx tauri dev"
```

- this command should start Vite on `http://localhost:1420`, then compile Rust and open the native `Kava` window;
- if the agent only wants to verify that the app launched, inspect `Get-Process ultimate-downloader,Kava` and `Get-Process msedgewebview2` on Windows afterwards.

Useful fallback if the Windows shell started from WSL does not resolve `npm` or `tauri` correctly:

- first check whether an old Vite process is already listening on `1420`, otherwise `beforeDevCommand` will fail with `Port 1420 is already in use`;
- to identify the offending process:

```bash
powershell.exe -NoProfile -Command "Get-NetTCPConnection -LocalPort 1420 -State Listen | Select-Object OwningProcess"
```

- to kill it if needed:

```bash
cmd.exe /C "taskkill /PID <PID> /F"
```

- if `npx` or `npm` is not recognized, first verify that Node.js is installed and available in the Windows `PATH`;
- if the `tauri` wrapper is not recognized, call the packaged JS CLI directly from the Windows checkout:

```bash
cmd.exe /C "cd /d <windows-repo-root> && node node_modules\\@tauri-apps\\cli\\tauri.js dev"
```

Known pitfalls:

- `Could not determine Node.js install directory`: verify that `node`, `npm`, and `npx` are reachable on the Windows side;
- `'npm' is not recognized` in `beforeDevCommand`: the Windows shell does not have the correct `PATH`;
- `'tauri' is not recognized` via `npm run tauri -- dev`: prefer `npx tauri dev` or the direct JS CLI invocation;
- `'node' is not recognized` via `node_modules\.bin\tauri.cmd`: fix the Windows `PATH` before retrying;
- `Port 1420 is already in use`: an old Windows Vite process is still running; kill the listening PID before relaunching;
- `Cannot find module '@tauri-apps/cli-win32-x64-msvc'`: run `npm install` again on the Windows checkout of the repository;
- `Missing libVLC runtime` warning: at this stage it is a packaging warning consistent with the repository state, not proof that the `libVLC` player is actually wired.

## 17) Executable summary

Short description faithful to the project today:

Kava is a Windows desktop application built with Tauri + React that can analyze media URLs through `yt-dlp`, download audio / video, manage a real queue, organize a local library with playlists and custom folders, convert files through `ffmpeg`, and play audio through an `mpv` backend player. The Library now loads from a persisted snapshot first and resynchronizes in the background, the main Windows window opens maximized, and the compact mini-player remains a sensitive area involving both frontend code and native Tauri code. The backend persists state in SQLite and also exposes mocked local licensing, diagnostics, and a stubbed update path. The repository still contains traces of the older `ultimate-downloader` name, legacy UI, and `libVLC` resources, but those elements must not be confused with the features that are actually wired in the active application.
