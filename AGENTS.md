# Kava project instructions

Kava organizes, plays and downloads media on **Windows x64 and Android**. The Chrome panel runs on the PC. Each app works without a Kava account, keeps data locally and can share a library or selection with an authorized device on a private network. The [feature guide](docs/features.md) covers the original 80 proposals and their limits.

## Rules for every change

1. **Consider Windows and Android by default.** Review both workflows for every fix, improvement or update, even if the report concerns one device. An explicit platform restriction from the user takes precedence. iOS is outside scope.
2. **Implement applicable changes on both platforms in the same task.** Preserve unrelated behavior and adapt controls to mouse, keyboard and touch. Check both apps before closing the task.
3. **Explain each exception.** Verify any existing solution on the other platform. Explain when a feature has no counterpart. If a port would require an unapproved behavior change, preserve that behavior, implement compatible parts and ask only for the necessary decision. An unavailable test is a validation limit.
4. **Update this document with every change**, including platform-specific work. Follow the [maintenance procedure](#maintaining-this-document).
5. **Publish approved deliveries promptly** to [Kava GitHub Releases](https://github.com/PierreTrehet/Kava/releases), including Windows installers and Android APKs. Prepare and test locally before requesting approval. Once the user explicitly approves those changes for release, publish and verify them without asking again.

| Request | Expected action |
| --- | --- |
| An individual YouTube video becomes a radio mix | Check normalization on both systems. Fix each affected path and test a real playlist too. |
| Improve artist search | Keep both libraries consistent while preserving their respective controls. |
| Fix resizing of the Windows compact window | Change Windows and leave the Android touch player intact. |
| Fix lock-screen controls | Inspect the Android service and check any shared playback logic before closing. |

## Maintaining this document

Describe current behavior and lasting rules here. Git and release notes hold the history. The code used by each app is authoritative.

- **Start** by reading this file and inspecting `git status`, including untracked files. Preserve existing work and include verified changes made by the user or agents on either platform.
- **Revise in place.** Replace outdated descriptions. Describe shared features once and keep platform sections specific. For a fix that restores documented behavior, update just the status table.
- **Keep it concise.** Retain durable rules, behaviors and relevant limits. Link detailed procedures in `docs/`. Omit troubleshooting narratives, unimplemented ideas and running change logs. Never include personal data or secrets. Maintain public documentation, installation instructions, release notes and promotional copy in English. Preserve runtime localizations.
- **Before finishing**, reread this entire document with the diff. Merge duplicates, resolve contradictions, remove obsolete guidance and check modified references. Include `AGENTS.md` in the same commit as the changes whenever committing.
- **Keep a single status table**, including for internal changes. Replace its values without adding rows or dated sections. Distinguish local sources, tests actually run and distribution. Once published, record the tag, delivered versions and verified link in the Delivery row.

### Current status

| Field | December 29, 2026 |
| --- | --- |
| Scope | Kava 0.5.4, public link streaming in either direction, automatic sharing for remembered phones and an English guide to all 80 features. English setup instructions included in the Chrome ZIP. |
| Windows | 0.5.4 x64. Saved PC and Chrome links can appear on Android. WebView2 plays phone links. Sharing startup is configurable per PC. The Chrome 1.2.1 panel code is unchanged by the documentation update. |
| Android | 0.5.4, `versionCode 19`, Room 5. The phone resolves shared PC links in its own player. Changes to the active catalog add and remove remote entries. |
| Verification | Release checks included 218 JavaScript and 328 Rust tests, 33 optional Rust checks run separately, 19 native Windows scenarios with WebView2 and mpv, Chrome, simulated Cast, 280 views in ten languages and streaming at three widths. Android passed 321 JVM tests plus 41 core and 10 playback tests on each of Android 10 and 16 emulators. Coverage included two-way links, revocation, thumbnails, 5,000 entries, virtual-camera QR pairing, upgrade from 0.5.3, Windows restart and signed APK playback without a new QR. Documentation work repeated lint, build, JavaScript, standard Rust and Chrome tests, and checked the signed Android player on an emulator. No physical phone or TV test. |
| Delivery | Published [v0.5.4](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4) at [24c5279](https://github.com/PierreTrehet/Kava/commit/24c5279f2422e21f17682944474cd78ed1d8c849) as the latest stable release. Windows x64 0.5.4 EXE and MSI were checked by extraction without system installation and have no Authenticode or updater signature. Both Android 0.5.4 APKs use the previous certificate. Chrome 1.2.1 ZIP and combined SHA-256 manifest included. Verified the public release, all six download URLs and matching GitHub digests. |

## Shared behavior

- **Save a page.** Analyze HTTP or HTTPS with yt-dlp. Distinguish titles, collections, audio tracks and individual players. Never expand one YouTube video into a radio mix. A record may hold a link, a file or both. Keep a durable reference. Resolve at playback, combine compatible tracks from the same item and reject protected or ambiguous sources. Follow the identified player after reordering or ask for a new choice. Separate temporary buffering, verified copies and pages. Protect imported originals when removing managed copies. Compare before repair and preserve organization and progress.
- **Instagram stories.** Analyze one shared story or all available video stories from the account. A Highlight targets its own collection. Exclude photos and preserve selected identifiers through changes. For current stories, `shared/kava_stories.py` reads the signed-in account page. Added music and unavailable audio rows are preview-only. Default to MP4. Keep embedded sound or combine the original tracks per video, including after progressive playback. Verify audio signal with FFmpeg before completion. Never substitute audio. See [platforms](docs/platforms.md).
- **Instagram sign-in.** Offer sign-in from an access error or Settings → Connected accounts. Retry afterward and reuse the valid local session until removed. Limit temporary session files to recognized Instagram links and clear them after use and at startup. Never log session data.
- **Formats and transfers.** Offer compatible audio, video, tracks and presets. Show expected quality, missing information and verified output. Keep collection choices and destinations for batches of up to 50 links. Reuse existing copies unless another version is explicitly requested. Support progress, pause, resume, cancel and retry. Exact byte resumption depends on the source. Distinguish downloading, assembly, final save and library availability. Neither a temporary file nor 100% progress proves completion.
- **Collections and subscriptions.** Default to creating a playlist for a collection selection. Track its source after renaming. Keep same-name personal playlists and manual order. Never group independent links automatically. Compare new entries before receiving them. Refresh and capped automatic receipt are independent options.
- **Organization.** Keep list and grid views, multi-word search, filters, user corrections, tags and bookmarks across rescans. Support multiple playlist memberships. Distinguish adding, moving between lists, relocating files, removing from the index and deleting files. Keep inaccessible entries. Compare before relinking. A name, duration and size cannot identify a copy by themselves. Check changes in size, date or known fingerprint before sharing or deleting.
- **Find a playlist.** Audio, Video and Mixed are exclusive. All includes empty lists. Search names, titles, artists and filenames without requiring accents. Focus matched tracks without autoplay. Restore sort, filters and scroll on return. Pins precede sorting by modification, name, count or duration. For name sorting with ten or more results, target unpinned initials in the A–Z index.
- **Play a playlist.** Queue available items in visible order. An active audio or video filter limits the new queue. Show position and allow return to the current or paused item.
- **Playback.** Keep a shared audio and video queue independent of transfers. Preserve manual order, position and pause across navigation. Restore sessions paused. Never resurrect old progress after restart-from-beginning or mark-complete. Keep progress, completion, bookmarks, A–B loops, chapters and sleep timers distinct. Optional gain and fades preserve files. Spread to fill, pinch to fit. Preserve external subtitles and track preference where available.
- **Backup.** Separate library backup, M3U8 export and portable playlists with files. Preview missing items, duplicates and conflicts. Count shared files once. For split ZIPs, verify the descriptor and all 1 GiB parts before import. Omit sessions and sensitive paths from exports. Preserve private local notes. Discreet mode hides titles and suspends optional history while keeping files and active operations.
- **Pairing.** Initiate local HTTPS pairing on request, using a one-time QR or manual entry and eight-character comparison on both screens. Prefer shared Wi-Fi or Ethernet. Flag virtual adapters and preserve explicit network choices. Pairing grants no media access. Separate browsing, two-way streaming, copying and sync. Verify integrity before acknowledgement. Preserve independent edits, surface conflicts and never delete a remote original. Suspend tracking for entries sharing a copy without merging their positions. Offline budgets limit copies and allow permitted links. Revoke grants on unpairing. See [devices](docs/devices.md).
- **Streaming.** Default to Entire library and require approval per device. Include current and future eligible files and public links except exclusions. Preserve earlier selections and My selection by title or playlist. Restart Android sharing after a stop or disconnection. Combine location, type and search. Prefer verified local copies. Keep playback going for items that remain authorized.
- **Shared links.** Resolve a public HTTPS page on the receiving device with its own internet access and the chosen player. Older versions share only files. Exclude temporary, private and obscured addresses. Keep remote items out of the local index and backups, and playback addresses out of the offline catalog. Streaming alone never initiates playback or copying and grants neither editing nor direct TV access. Access and Send stay independent.
- **Remote images.** Load video thumbnails and covers on demand, including Android artwork stored separately from audio files. Persist the cache only for remembered profiles. Bound size and item count, isolate devices and recheck grants and versions before reuse. Artwork changes must not restart playback. Hide live titles, images and playback references on disconnect. Keep the profile's last valid catalog on failure. The PC can retrieve a link's public thumbnail on demand. Purge images for forgotten devices.

## Windows x64

### Behavior to preserve

**Navigation.** Maximize the main window on launch. Keep the sidebar collapsible and resizable. The main pages are Transfers, Library and Settings. Keep the library mounted after its first visit to preserve filters, selection and scroll.

**Transfers.** Expert mode allows direct video, separate tracks and silent video outside Instagram stories if available. Preserve history, details, errors, individual and batch commands across sessions. Rust controls yt-dlp and FFmpeg, verifies output and avoids overwriting. For a playlist, file completed items after verifying the whole selection. The parent transfer is not a title. Distinguish URL recognition, reported issues and actual tests with public examples. Preserve the bytes in `public/platforms/` and the matching digests in `docs/platform-logos.csv`.

**My devices.** When the main window opens, default to restoring sharing on the remembered network with at least one persistently paired phone. Keep the PC identity, grants and, when possible, port. Wait for the network to return, including address changes on the same adapter. Never generate a QR or choose a virtual network automatically. Clearing the option leaves this session active. Stop ends sharing and disables future automatic startup. A background launch by Chrome waits for the visible Kava window.

**Chrome.** Connect the chosen installation through Settings → Transfers → Chrome. Flag another registered copy and back up the previous registration when switching. Keep the extension ID and authorized Native Messaging origin. Chrome can launch Kava in the background. In that mode, closing hides the window and Quit Kava stops the engine. Preserve normal launch behavior.

Inspect only the chosen tab. If no side panel appears, especially in an installed X window, reuse one detached panel tied to the original window. Require explicit choices by post and by item, even for multiple videos in one post. Restrict story detection to the open collection. Keep optional frame permissions separate from temporary observation. Stop on navigation, close or request. Allow one muted preview. Never expose private paths, engine sessions or signed addresses. Accepted requests continue on Windows after the panel closes. The phone supplies the mobile receipt. Preserve batch and confirmed count, including a single item selected from its menu. Keep limited mode for incompatible versions. See the [Chrome guide](docs/chrome.md), `chrome/`, `src-tauri/src/chrome.rs` and `src-tauri/src/chrome/`.

**Library.** Read the SQLite index first and scan relevant folders in the background. Preserve virtualized lists, static thumbnails, multi-selection, context menus and the right-side artist A–Z index. Ctrl+F searches the current view. Removing a folder keeps its files. Confirmed file deletion uses the Windows Recycle Bin. Playlist additions retain other memberships. Merging records requires a choice and preserves the active queue.

**Playback.** Use mpv for local audio with HTML fallback. WebView2 plays video and streamed phone audio. FFmpeg can adapt an incompatible file during playback without modifying it. Offer track selection, subtitles, speed, full screen and picture-in-picture where supported. Toggle fit and fill with the player button or Z. Reorder upcoming items by handle or Alt+Up and Alt+Down on the focused item.

- On navigation, keep real video in the **bottom bar** with the same playhead, pause state and audio/video queue. Reopen without restarting. Test Next and Previous in both directions between audio and video.
- The **compact audio player** transforms the existing Tauri window. Keep the green background without white corners, allow dragging from the non-interactive center, horizontal resizing from edges and return to a standard window with working native controls. Video picture-in-picture is separate.

**Google Cast.** Offer a completed compatible local file. The [Chrome picker](docs/cast.md) needs neither the extension nor a phone. Wait for the TV choice and confirm local pause before allowing temporary HTTP access on the private network. Revoke sharing on track change and return paused at the last known position.

**Conversion and text.** Inspect with FFprobe, choose tracks, container or re-encoding and verify results. Also check the QuickTime track for MP4 chapters. Protect originals in batches and excerpts. Target size is an estimate. Preserve FFmpeg history and cancellation without pause or resume. See [conversion](docs/conversion.md). Subtitle indexing and optional local transcription are on demand. Verify engine and model hashes. Export public links only on request.

**Settings and maintenance.** Preserve folder, quality, language and update preferences. Show tool diagnostics and check yt-dlp, FFmpeg with FFprobe, mpv and Kava separately. Automatic Kava updates require a compatible NSIS installation and valid Tauri updater signature. Keep manual upgrades available. Historical license commands do not constitute an active commercial service.

### Windows code map

Start with `src/App.tsx` and commands registered in `src-tauri/src/main.rs`. React, TypeScript, Vite and Zustand communicate with Rust through Tauri 2. Check imports before changing `src/features/` or the older `LibraryPlayerPane.tsx`.

| Area | Files to check |
| --- | --- |
| Transfers | `src/pages/Downloads/`, `src/store/queueStore.ts`, `src/lib/ipc.ts`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/media/`, `src-tauri/src/worker.rs`, `src-tauri/src/instagram.rs`, `src/components/InstagramAccount.tsx` |
| Library and data | `src/pages/Library/`, `src/store/`, `src/lib/desktopBackup.ts`, `src-tauri/src/{db,state,organizer,archive,portable}.rs` and `src-tauri/src/commands/index.rs`. Preserve `kava.db`, migrations and backups. |
| Playback and window | `src/components/player/`, `src/store/playerStore.ts`, `src/store/videoStore.ts`, `src/lib/audioPlayback.ts`, `src/hooks/useMiniPlayer.ts`, `src/lib/tauri.ts`, `src-tauri/src/player.rs`, `src-tauri/src/video.rs` |
| Conversion and maintenance | `src/components/conversion/`, `src-tauri/src/conversion.rs`, `src-tauri/src/conversion_plan.rs`, `src/pages/Settings/`, `src-tauri/src/runtime.rs`, `src-tauri/src/runtime/` |
| Network and playback | `src/components/nearby/`, `src/store/phoneStreams.ts`, `src/components/media/usePhoneArtwork.ts`. Rust modules `nearby` (including `adapters`, `catalog`, `phone`, `posters`, `web_artwork`, `sender` and `cast`), `online` (including `streams/split`), `intake`, `listening`, `captions` and `passages`. See [architecture](docs/architecture.md). |

## Android

### Mobile behavior to preserve

**Navigation and sharing.** Support Android 10 and later. Preserve the four tabs in the existing French UI, the selected start screen and return to the small player. Adapt to the keyboard, system bars and orientation. Preserve paste, Share → Kava, configurable gestures, the widget and picture-in-picture. Widget paste requires explicit action.

**Transfers.** For individual items, offer video or MP3/M4A, quality and available tracks. Load playlists and podcasts in pages of 100. Offer subfolder and playlist before starting. A background transfer service can show notifications. Allow a manual retry of interrupted work after a forced stop. Unmetered-only mode restricts transfers and engine updates while allowing analysis.

**Progressive playback.** For compatible single items, distinguish three choices. Use the selected track on adaptive on-demand streams if available. Live streams offer no offline copy.

| Action | Result |
| --- | --- |
| Watch or listen | Start after buffering. The cache is temporary. Keep offline saves the item later. |
| Play and download | Play and save concurrently, reusing cached data. Pausing or closing the player lets the transfer continue. |
| Download | Save without playback. Also available for batches, playlists and formats unsuitable for progressive playback. |

Keep playback position, buffer and transfer progress separate. Limit playback-only cache to about 96 MiB per track. Separate audio and video can play together and later be merged by FFmpeg. The selected audio format applies to the final file. To stop all use, close the player and pause the associated transfer.

**Alphabet navigation.** Title and Artist sorting group filtered list and grid results by initial. Keep the selector and touch index on the right edge. Use `#` for remaining initials.

**Library and files.** Publish completed files to `Music/Kava/` and `Movies/Kava/` through MediaStore. Let users grant access to each internal storage folder through Library or Settings. On startup, refresh both authorized trees without duplicating downloads or replacing favorites and positions. Refresh other linked folders on demand. Unlinking a folder keeps files. Delete file also removes an imported original after confirmation. Retain its entry if deletion fails.

**Selection and playlists.** Hide and count already added titles. Keep selection across searches with confirmation above the keyboard and system bars. Long press enables multi-selection in lists, grids and playlists. Folder moves real files under each root according to type and access. Playlist keeps files in place. Sort numbered tracks by metadata then title or filename prefix. Manual drag or arrows require a full list and override numeric order until restored via the menu. Preserve collection source positions and explicit destinations.

**Backup and reinstall.** Preserve Room during upgrades. JSON in `Download/Kava/` can include playlists and order, pins, dates, rules, groups, favorites, tags, progress, bookmarks and folder associations. Exclude media, accounts and link addresses. Keep manual backups and old versions. After reinstall, choose a backup in Playlists, then reconnect folders. Keep missing references pending and honor the newest progress. See [Android](docs/android.md).

**Artwork.** Prefer local images and video posters. A recognized individual YouTube URL in an old imported MP3 can supply a cached public cover. For new YouTube MP3 or M4A files, attempt to embed artwork in the working file before publication. Respect network preferences and preserve existing files.

**Local and background playback.** Media3 shares a session across the full player, mini-player and system controls. Reorder to the actual drop position. Preserve handles, removal, accessibility, edge scrolling and current position. Manual reordering disables shuffle. Honor full-screen and rotation settings. Video catches up to playback after unlocking. Explicit close stops playback.

**TV and automotive.** Start Google Cast at the selected position for supported media. Prevent double playback. Limit access to the selected media and subtitles. Phone-controlled direct PC-to-TV streaming requires separate consent. A deliberate stop remains silent. Report an interruption once and never repeat the warning on track change. Revoke access at stop. Local Cast can use HTTP on a private network. See [Cast](docs/cast.md). Restrict the experimental automotive catalog to local audio favorites, playlists and resume. Allow the initial system browser connection and check the actual caller before revealing titles.

**Settings and updates.** Support transfer preferences and manual yt-dlp checks. Check at startup if due and in a deferrable daily job. Validate the checksum list signature, archive and version before activation. Preserve fallback to the bundled engine. Kava, Python, FFmpeg, FFprobe and QuickJS updates require a new signed APK. Windows local file conversion has no Android equivalent.

### Android code map

The `android/` module uses Kotlin, Jetpack Compose, Room and Media3 and builds independently of Tauri. Short paths below are relative to `android/app/src/main/java/com/kava/mobile/`.

| Area | Files to check |
| --- | --- |
| Startup and navigation | `MainActivity.kt`, `Kava.kt`, `MobileApp.kt`, `KavaModel.kt`, `android/app/src/main/AndroidManifest.xml` |
| Links and transfers | `Links.kt`, `Downloads.kt`, `DownloadSheet.kt`, `MediaPlan.kt`, `PlaylistDownload.kt`, `Engine.kt`, `Transfers.kt`, `TransferService.kt`, `InstagramActivity.kt`, `InstagramSession.kt` |
| Progressive and local playback | `StreamPlan.kt`, `StreamSources.kt`, `StreamCache.kt`, `Streams.kt`, `Player.kt`, `PlaybackService.kt` |
| Library and storage | `Library.kt`, `LibraryIndex.kt`, `AlphabetNavigation.kt`, `MediaMenu.kt`, `RestoreFolders.kt`, `KavaFolders.kt`, `FolderMoves.kt`, `MediaFiles.kt`, `AudioArtwork.kt`, `ArtworkSharing.kt`, `Catalog.kt` and Room schemas under `android/app/schemas/` |
| Playlists and backups | `Playlists.kt`, `PlaylistBrowser.kt`, `PlaylistIndex.kt`, `PlaylistTools.kt`, `PlaylistAdd.kt`, `TrackSelection.kt`, `PlaylistOrder.kt`, `PlaylistDrag.kt`, `LibraryArchive.kt`, `LibraryBackups.kt`, `ArchiveCatalog.kt`, `BackupSheet.kt` |
| Devices, TV and car | `Nearby*.kt` including `NearbyLibrary.kt`, `NearbyArtworkCache.kt`, `NearbyCatalogReader.kt`, `NearbyWebStream.kt` and `NearbyPhoneSession.kt`, `Cast*.kt`, `CarCatalog.kt`, `CarSession.kt`, `OnlineLibrary.kt` and the playback service. Pairing data stays out of backups. |
| Settings and engine | `Settings.kt`, `EngineUpdates.kt`, `EngineRelease.kt`, `android/app/build.gradle`, `android/app/resources.gradle` |

## Verification before delivery

Work from the repository root and preserve existing changes. Use test profiles and media for deletion, migrations and upgrades. Put intermediate files in a verified ignored directory or the OS temporary directory.

### Windows checks

Use Windows x64, Node.js compatible with `package.json`, npm, stable Rust, Visual Studio C++ tools and WebView2. If necessary, install dependencies with `npm.cmd ci` and prepare tools with `npm.cmd run runtime:windows`.

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:browser
npm.cmd run test:languages
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:desktop
npm.cmd run test:chrome
npm.cmd run test:cast
npm.cmd run tauri -- dev
```

- Target `test:library`, `test:audio`, `test:video`, `test:download`, `test:languages` or `test:platforms:offline` as applicable. Replay the workflow in Playwright, check appearance and interaction, then verify natively under Tauri. For streaming, `node scripts/phone-streaming-ui.mjs` checks automatic scope, selections, filters and thumbnails at three widths. Wait for virtualized rows before asserting titles. A mock bridge cannot verify mpv or native window behavior.
- For window, mini-player or library performance work, check maximized launch, first restore and maximize, full screen and returning from compact mode. Test moving, edges, corners, native buttons, cold loading, fast scrolling and two round trips between Transfers and Library.
- If a list appears empty, check Virtuoso height, then the saved index and folder rescans. If deletion blocks, look for synchronous disk access or unnecessary rescans. For launch failures, check port `1420` and Windows dependencies before retrying.

### Android checks

Use PowerShell 7, JDK 17, Android SDK 36 and Build Tools 35.0.0. The last two commands require an Android test environment. For the Node script, set `ANDROID_HOME` and `ANDROID_SERIAL`, install the APK on a dedicated emulator and follow the [Android guide](docs/android.md).

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest :app:lintDebug
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest
node scripts/android-smoke.mjs
```

- For playback, conversion and import see [mobile fixtures](android/qa/README.md). For [pairing tests](docs/devices.md#test-device-pairing), run `scripts/nearby-interop.ps1` with `-CaptureInterface`, then separately with `-Chrome` and `-Cast`. With disposable profile `KavaNearbyQA52`, use `node scripts/phone-streaming-native.mjs` to test files and links in both directions, exclusions, revocation and caching. Add `--https` for the online demo video. For the signed universal APK, `scripts/nearby-camera.ps1` uses a virtual camera. Options `-Desktop`, `-Streaming` and `-UpgradeWebStreaming` add sending, playback and reconnection after an upgrade respectively. See also [Cast](docs/cast.md).
- As applicable test sharing, selection, network loss, resume, MediaStore finalization, permissions and import. For playback check minimizing, rotation, lock screen, system controls and offline saving.
- Check migrations on an existing test installation without wiping data. Distinguish unit tests, emulator and physical phone. Never present emulator results as a physical device test.

### User report

For each platform, describe changes or explain why none were needed. Report successful tests, failures and skipped checks. Confirm this document is current. Distinguish local source work, builds, test installations, commits, Git pushes and GitHub release publication. Identify any blocker precisely.

## GitHub release after approval

Use only [PierreTrehet/Kava Releases](https://github.com/PierreTrehet/Kava/releases). Attach binaries as release assets and keep them out of Git history. Publishing installers and APKs is a separate step from committing, pushing a branch or copying `Kava.exe` locally.

### 1. Prepare both editions locally

- Inspect the remote, tags, previous distributions and changes. Use a shared `vX.Y.Z` for a joint release. Align `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and lockfiles. Set Android `versionName` and increment `versionCode` beyond previously distributed APKs including private builds. Keep `com.kava.desktop` and `com.kava.mobile`.
- Include required source, new files, schemas, tests and scripts in the revision. Exclude unrelated work, personal data and secrets. Do not ship stale packages from an output folder.
- Build installers with `npm.cmd run build:windows-installer` or require Tauri updater signing with `npm.cmd run build:windows-signed`. Inspect `src-tauri/target/release/bundle/` or the configured Cargo output directory. Tauri updater signatures and Authenticode are separate. Report the actual signatures.
- Build APKs with `pwsh -File .\scripts\build-android.ps1`. First verify that the existing distribution key is available outside Git. The script can create a key on a fresh machine. Never replace a distributed application's key. Compare both certificates with the previous release and test an upgrade. Never share keystores, passwords, private keys or DPAPI files.

### 2. Verify contents and obtain approval

| Normal release assets | Checks |
| --- | --- |
| `Kava_X.Y.Z_x64-setup.exe` and `Kava_X.Y.Z_x64_fr-FR.msi` | Install and start Kava on Windows x64. Check version and bundled tools. |
| `Kava_X.Y.Z_x64-setup.exe.sig` | Include in the same release if the installer has a Tauri updater signature. Verify the covered name and version. |
| `Kava-X.Y.Z-arm64-v8a.apk` and `Kava-X.Y.Z-universal.apk` | Use signed release APKs from `output/android/`. ARM64 targets 64-bit ARM. Universal also supports 32-bit ARM and x86-64. |
| `Kava-Chrome-X.Y.Z.zip` | Include the matching panel tested by `npm.cmd run test:chrome`. Preserve its ID and installation instructions. |
| `SHA256SUMS.txt` | Generate one manifest for all distributed Windows, Android and Chrome files. Exclude the manifest itself. The Android script covers only APKs. |

Present changes, checks and limitations before publication. Obtain explicit user approval for this delivery. Implementation, successful tests or silence do not grant approval. If approval already covers this delivery, proceed directly. Report a missing expected package and avoid an unapproved partial release.

### 3. Publish and verify promptly after approval

1. Tag the approved revision. Create a GitHub release with separate Windows and Android notes, upgrade steps, limits and relevant links. Attach verified files, check their presence and make the release available. Preserve previous releases.
2. **Protect Windows updates.** `src-tauri/src/runtime.rs` reads `releases/latest` and requires the exact EXE name for the tag and a GitHub SHA-256 digest. Never set an Android-only delivery as the latest stable Windows version. Check that `releases/latest` still points at a usable Windows release.
3. Open the published page. Verify tag, revision, availability and asset names. Compare remote digests with local files and download again if needed. Check download links in the README and affected guides.
4. Refresh the current status table and give the user the release URL and direct installer and APK links. If publication fails, identify what is live and what remains. Declare completion only after verification.

See [Windows](docs/windows-packaging.md), [Android](docs/android.md), [Chrome](docs/chrome.md), [architecture](docs/architecture.md) and [platforms](docs/platforms.md) for details.
