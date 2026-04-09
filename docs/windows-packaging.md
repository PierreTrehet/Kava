# Windows distribution (notes)

- **Paths**:
  - Application: `%LocalAppData%\Programs\Kava\`
  - Data: `%AppData%\Kava\` (SQLite, preferences, diagnostics, caches)
  - Logs: `%LocalAppData%\Kava\Logs\`
  - User output: `%UserProfile%\Music` (audio) / `%UserProfile%\Videos` (video)
- **Target installers**: `NSIS` and `MSI` (see `tauri.conf.json`). Inno Setup remains an option depending on packaging / marketing needs.
- **Signing**: Authenticode signing (ideally EV certificate) for executables and the installer. Timestamp configured with `http://timestamp.digicert.com`.
- **Bundled dependencies**:
  - `yt-dlp.exe`, `ffmpeg.exe`, `libVLC` (DLLs + `plugins\`)
  - SHA-256 verification of binaries on first launch (backend TODO)
- **Auto-update**: enable the signed Tauri manifest, including rollback (backend + CI/CD pipeline TODO).
- **SmartScreen**: keep consistent signing identity and semver versioning to preserve reputation.
- **WebView2**: detect and install the Evergreen bootstrapper if missing.

## Tasks to complete

1. Packaging script that copies Windows binaries (x64 / ARM64) into `src-tauri/resources/bin/win-{arch}`.
2. Implement SHA-256 verification and automatic updates through the `updater` IPC.
3. Write the end-user guide: SmartScreen, signature verification, legal FAQ.
4. Set up Windows CI (signed build + publication).
