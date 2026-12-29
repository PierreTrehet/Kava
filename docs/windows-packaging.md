# Kava for Windows x64

## Install or update

Download one installer from [Kava 0.5.4 on GitHub](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4). For an upgrade, use the same installer type as your existing installation.

| File | Installation |
| --- | --- |
| `Kava_0.5.4_x64-setup.exe` | Per-user NSIS installer with English and French support |
| `Kava_0.5.4_x64_fr-FR.msi` | Windows Installer package with a French setup interface |

**Install Windows app updates manually.** Neither installer has an Authenticode signature, and this release has no Tauri updater signature. Automatic media tool updates remain available.

1. Compare the installer’s SHA-256 digest with its entry in `SHA256SUMS.txt` from the same release. In PowerShell, run `Get-FileHash -Algorithm SHA256 -LiteralPath .\Kava_0.5.4_x64-setup.exe` from the download folder, substituting the MSI filename if needed. Stop if the digests differ.
2. Quit Kava completely. If Chrome started the background engine, use **Quit Kava**. Review [data and recovery](#data-and-recovery) before upgrading an older library.
3. Run the installer, open Kava and check your library and settings. If you use the [Kava 1.2.1 panel for Chrome](chrome.md), reconnect the installed copy and reload the extension.

The desktop application ID remains `com.kava.desktop`. The following sections cover development, testing and packaging on Windows x64.

## Prepare the tools

Use PowerShell from the repository root with Node.js 24, npm, stable Rust, WebView2 and the [Windows prerequisites for Tauri](https://v2.tauri.app/start/prerequisites/).

```powershell
npm.cmd ci
npm.cmd run runtime:windows
npm.cmd run test:platforms:offline
npm.cmd run lint
npm.cmd test
npm.cmd run test:browser
npm.cmd run test:library
npm.cmd run test:download
npm.cmd run test:audio
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

`scripts/prepare-windows-runtime.mjs` verifies SHA-256 digests for the archives and executables, then runs each tool’s version command. It caches downloads in `target/runtime-cache` and places the executables in `src-tauri/resources/bin/win-x64`. A local executable that differs from the pinned version stops preparation. Back up that copy and verify its origin before deliberately replacing it with `npm.cmd run runtime:windows -- --replace`.

| Component | Pinned version | Purpose |
| --- | --- | --- |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) | 2026.12.12 | Analysis, stream selection, download and post-processing |
| [FFmpeg and FFprobe](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) | 9.1 essentials | Conversion, metadata, thumbnails and video adaptation |
| [mpv](https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261210) | 20261210 | Native audio playback over a local control channel |

`src-tauri/tauri.windows.conf.json` lists only these four executables as runtime resources. Tauri merges the [Windows configuration](https://v2.tauri.app/reference/config/) with `tauri.conf.json`. Keep Linux binaries out of the Windows package when working from WSL.

## Test with an isolated library

For a debug run, set `KAVA_TEST_DATA_DIR` to an absolute path for a fresh folder. This redirects SQLite, default downloads and managed tools. WebView2 has its own storage. The example also gives it a separate profile and restores the previous environment after the run.

```powershell
$previousData = $env:KAVA_TEST_DATA_DIR
$previousWebView = $env:WEBVIEW2_USER_DATA_FOLDER
$testRoot = Join-Path $PWD "target\test-kava\$([guid]::NewGuid())"
try {
    $env:KAVA_TEST_DATA_DIR = Join-Path $testRoot "data"
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $testRoot "webview"
    npm.cmd run tauri -- dev
} finally {
    $env:KAVA_TEST_DATA_DIR = $previousData
    $env:WEBVIEW2_USER_DATA_FOLDER = $previousWebView
}
```

For the automated native scenarios, build the debug executable and run the desktop suite. It isolates the WebView2 profile, catalog and media under `target/windows-tests/` and checks media paths before file operations.

```powershell
npm.cmd run build
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:desktop
```

The upgrade scenario opens a populated 0.4.11 database with a track, a favorite, a playlist and a paused transfer. Other scenarios use FFmpeg-generated audio and test patterns, local servers and WebView2. The shortcut test briefly registers an unused combination without sending keystrokes. For optional local transcription, run `node scripts/windows-passages.mjs --install-tools`. This downloads the test engine and model if needed.

Check maximized startup, audio and video downloads, pause and resume, Expert mode, playlists and network errors. Return to a library you have scrolled through and verify that it keeps your place. Check the compact player’s edges, corners, drag area, window buttons and size restoration. Use disposable media for Recycle Bin tests and conversions that replace files.

## Data and recovery

Kava uses `ProjectDirs::from("com", "Kava", "Kava")`. The usual Windows data folder is `%APPDATA%\Kava\Kava\data`. The database is `kava.db`. Audio and video files stay in the destinations you selected. Back them up separately from SQLite.

### Upgrading an older library

Kava 0.4.11 used schema 1. Before migrating an existing library from schema 0 or 1 to schema 2, Kava creates `backups/kava-before-v2-*.db` with [VACUUM INTO](https://www.sqlite.org/lang_vacuum.html) and verifies it with `PRAGMA quick_check`. Kava commits the schema changes and the destinations for pending transfers in one transaction. If migration fails, check free space and folder permissions before restarting.

Older builds may reject a schema 2 database. If you return to a previous version, keep the newer database and use a backup compatible with the older version. That backup predates any changes you made after the upgrade. Some playback positions and other settings live in the separate WebView2 profile.

### Restoring a database

1. Quit Kava completely and save a copy of the current data folder.
2. Test a **copy** of the backup as `kava.db` in an isolated profile. Never pair a restored database with `-wal` or `-shm` files from another database.
3. Verify playlists, favorites, transfer destinations and access to the original media before using the restored copy.

Artwork is stored in `artwork`. Legacy tools live under `bin/win-x64` and managed versions under `bin/win-x64/managed`. Kava skips a lone legacy FFmpeg binary when a complete bundled FFmpeg and FFprobe pair is available. Release builds rotate up to seven files under `logs/daily`. Older files already in `logs` stay in place.

## Update schedule and media tools

Open **Settings → System & Diagnostics** to disable automatic updates, check now, track progress or cancel a transfer. Saving the disabled setting stops a background update transfer and suspends app installation on exit. Manual controls remain available.

- **Schedule.** Kava reads the saved dates at startup. Each source becomes eligible seven days after success or one hour after failure. Kava ignores future timestamps after a clock correction. A manual check that finds a pending update leaves it eligible for automatic installation on the next launch. After an interruption, cleanup targets only recognized temporary files in the staging area.
- **Sources.** The app checks [Kava](https://github.com/PierreTrehet/Kava/releases), [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases), [GyanD’s FFmpeg and FFprobe builds](https://github.com/GyanD/codexffmpeg/releases) and [shinchiro’s mpv builds](https://github.com/shinchiro/mpv-winbuild-cmake/releases) independently. npm and Rust dependencies ship with each app build.
- **Transfers.** Automatic package downloads run in sequence at a target average of 6 MiB/s. The target drops to 768 KiB/s while media is downloading. Kava downloads over HTTPS and checks [GitHub release asset digests](https://docs.github.com/en/rest/releases/assets). For yt-dlp, it uses `SHA2-256SUMS` and compares that value with the GitHub digest when present. These checks depend on the upstream repositories.
- **Activation.** Kava uses the system copy of `tar.exe` to read each archive. Kava writes only expected executables to a temporary directory, checks their versions and updates `bin/win-x64/managed/maintenance-v1.json`. Running jobs keep their original executables. Kava rejects incomplete FFmpeg and FFprobe pairs and keeps the previous generation available.
- **Failures.** If Windows blocks a binary or an upstream filename changes, the active version stays in place. Check the error in Settings before retrying. A network outage should leave local playback available.

## Build and distribute the installers

Run `npm.cmd run build:windows-installer` on Windows x64. The script prepares the tools, verifies the platform directory offline and runs Tauri with the Cargo lockfile enforced. Look in `src-tauri/target/release/bundle/nsis` and `src-tauri/target/release/bundle/msi` or the corresponding directories under `CARGO_TARGET_DIR`. From a Windows checkout mounted in WSL, `scripts/build-windows-installer.sh` delegates the build to Windows. Use npm dependencies for the platform that runs Vite.

Both build modes run `scripts/verify-platforms.mjs --offline` against the prepared yt-dlp executable. Rust embeds the sample links from `src-tauri/src/runtime/platform-cases.json`. Users need neither Node.js nor separate test files.

After installation, open **Transfers → Supported platforms** and select **Check all 1,031 platforms**. Check the timestamp, sample and embedded-player counts, and the sum of the three status counts. The **Video tests** option checks public posts and reports results separately. In Expert mode, try a direct MP4 and a video with a separate audio track. See [supported platforms](platforms.md) for the scope of each check.

Publish approved installers as GitHub release assets. The Windows updater reads `releases/latest` and requires the exact EXE name, download URL and GitHub SHA-256 digest for the stable tag. Verify all assets against the release manifest and follow the [project release procedure](../AGENTS.md).

### Prepare a signed updater build

This procedure applies to future releases that use Tauri updater signatures. Authenticode code signing is separate.

1. Keep the publisher’s signing key pair outside the repository, following the [Tauri updater guide](https://v2.tauri.app/plugin/updater/). Set `KAVA_UPDATER_PUBLIC_KEY` to the **contents** of the `.pub` file. Provide `TAURI_SIGNING_PRIVATE_KEY` and, when needed, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the signing process. Keep the same public key across installed and future builds.
2. Run `npm.cmd run build:windows-signed` to require signing. The script rejects incomplete configuration and enables `bundle.createUpdaterArtifacts`. Check for key mismatch warnings. The app embeds the public key. Keep private keys out of packages and Git.
3. Test an upgrade in a dedicated Windows profile. For a stable tag `vX.Y.Z`, attach `Kava_X.Y.Z_x64-setup.exe` and `Kava_X.Y.Z_x64-setup.exe.sig` to the same release. Verify the SHA-256 digest for each asset and confirm that the signature binds the exact installer name and version. The stable channel excludes drafts and prereleases.
4. To enable this mechanism for the first time, manually install a build that contains the trusted public key and maintenance service.

### How automatic installation works

Silent installation requires a per-user NSIS installation under the local user profile, the updater enabled and a newer stable release with a valid signature. Kava verifies the signed installer after downloading it and again on normal exit. The [NSIS pre-install hook](https://v2.tauri.app/reference/config/#installerhooks) waits for exclusive access to the session file and aborts if another instance still holds it. The installer leaves Kava closed. The new version appears the next time you open the app.

Debug, portable and MSI installations, as well as builds without a valid updater signature, retain the manual download flow when Kava can validate the installer name, URL and digest. Kava saves the installer to Downloads without overwriting an existing file, opens the containing folder and leaves execution to you.

### Windows release checks

- Start the same build twice. Verify that the second launch respects the check schedule and the manual button still works.
- Simulate one unavailable source, a network interruption, a corrupt file, a blocked executable and cancellation. Check the previous tool versions and library integrity.
- Leave a download and playback active during a tool upgrade. Confirm that both finish normally and new jobs use the new paths.
- For a signed release, use two real signed stable builds in an isolated profile. Test the last instance closing, invalid signature rejection, disabled updates and the next launch. The unsigned 0.5.4 package checks do not exercise this installation path.
