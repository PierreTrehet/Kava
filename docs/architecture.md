# Kava architecture

The Windows app runs a React interface and a Rust service inside Tauri 2. Vite listens on the loopback interface during development. The packaged client loads its bundled resources. [Android](android.md) builds separately with Kotlin, Jetpack Compose, Room and Media3. The two apps can share media over an authenticated local connection.

## Code map

Short Rust paths in this guide are relative to `src-tauri/src/`. Start with `src/App.tsx` and the commands registered in `main.rs`. Several components in `src/features/` and the older `LibraryPlayerPane` are inactive. The format selection helpers in `src/features/analysis/` remain in use.

| Area | Active files | Responsibilities |
| --- | --- | --- |
| Interface | `src/main.tsx`, `src/App.tsx`, `src/components/layout/` | Collapsible navigation, saved width, maximized startup and compact player |
| Transfers | `src/pages/Downloads/`, `src/store/queueStore.ts`, `worker.rs` | Link analysis, stream selection, progress and task control |
| Library | `src/pages/Library/`, `src/store/libraryNavigation.ts`, `src/store/libraryStore.ts`, `commands/mod.rs`, `commands/index.rs` | Search, virtualized lists, folders and synchronization |
| Playback | `src/components/player/`, `src/lib/audioPlayback.ts`, `player.rs`, `player/transport.rs`, `video.rs` | mpv and HTML audio, direct and adapted video, media controls |
| Storage | `db.rs`, `state.rs`, `artwork.rs`, `media/mod.rs` | SQLite, active state, artwork, metadata and formats |
| Conversion | `src/components/conversion/`, `src/lib/conversionPicker.ts`, `src/lib/conversion.ts`, `conversion.rs`, `conversion_plan.rs` | Validation, FFmpeg jobs and history |
| Devices | `src/components/nearby/`, `src/store/phoneStreams.ts`, `nearby.rs`, `nearby/` | Pairing, per-device permissions, catalogs and streaming |
| Settings | `src/pages/Settings/`, `src/store/runtimeHealthStore.ts`, `runtime.rs`, `runtime/`, `diagnostics.rs` | Preferences, tool checks and updates |
| Native commands | `main.rs`, `commands/mod.rs`, `process.rs`, `path_utils.rs`, `recycle.rs` | Command dispatch, path validation, child processes and the Recycle Bin |

## Download lifecycle

1. The interface submits an HTTP or HTTPS URL. Rust rejects embedded credentials, control characters and excessively long input. It strips YouTube radio context from individual video links and preserves explicit playlist selections.
2. yt-dlp returns metadata and available streams. The interface offers standard settings and Expert mode. It reuses existing analysis when it already has the required information.
3. SQLite records the job. The scheduler allows one to four concurrent downloads, with two by default. A resumed job reuses its previous filename prefix. Audio extraction checks the conversion tools first.
4. Rust starts yt-dlp with separate arguments and reads progress and errors concurrently. It persists state transitions immediately and spaces intermediate writes roughly two seconds apart. Some transient errors allow a second attempt.
5. The `after_move` event must identify a nonempty file of an allowed format in the expected directory for this job. A temporary file or 100% progress alone cannot establish success. For playlists, every selected item must exist before renaming starts.
6. Kava chooses a final name without overwriting existing files. Removing a completed task from the queue can leave its media in the library. On restart, Kava identifies interrupted jobs and lets the user restart them.

Downloads and conversions share `src/store/jobFeed.ts`. The first fetch establishes history. The store replays events received during a fetch against the response, including removals. Progress updates preserve completed jobs. To file items in a playlist, the client sends an ordered set of IDs. The service verifies the selection, commits a transaction and reports queue changes in a single event.

## Platform status

`src/data/platformIndex.ts` groups catalog extractors into services and maps hostname aliases. The internal registry selects an image from `public/platforms/`. A pasted URL cannot choose an icon path.

At startup and on demand, `system_check_platforms` runs `yt-dlp --list-extractors --batch-file`. It builds a temporary file from `runtime/platform-cases.json`, embedded at compile time. The expected extractor must match each sample. A generic match alone fails this check. For embedded players with no standalone URL pattern, Kava checks whether the extractor exists.

When enabled, a separate request retrieves issues published by yt-dlp. Each check has its own timeout. If one fails, Kava can still use the other result. `system_probe_platforms` checks three fixed public posts on request or through the optional daily test.

`src/lib/platformChecks.ts` loads the status tracker on demand. `src/store/platformHealthStore.ts` associates observations with the relevant link type whenever possible. It dates previous successes by the job’s creation time because filing a completed download can change its last edit time. The queue records only actual transitions to success or service failure.

`src/lib/platformHealth.ts` supplies the directory, pasted-link field and download forms. Each service has one of three compatibility statuses. A separate filter shows recent local successes. A successful video download cannot clear a playlist warning. See [supported platforms](platforms.md) for the status rules and test coverage.

## Library and storage

### Playlists

Transfers and Library share `src/store/playlistStore.ts` for initialization and writes. The client sends only the requested operation to `library_edit_playlist`. The service rereads the data under a lock, applies a transaction and returns the ID, label and date. The interface refreshes the affected items. On failure, it keeps the previous collection and the user’s input.

Each playlist owns an ordered list of IDs. One item can belong to several playlists. `PlaylistEdit::Classify` applies requested additions and removals in one transaction. The playlist column on the file record stays available to older views. Pending transfer destinations remain separate from the classification of completed files.

### SQLite schema

Schema 2 extends `downloads`, `download_meta`, `library_cache`, `library_favorites`, `library_folders`, `library_playlists`, `prefs` and `conversions`. The [migration from 0.4.11](windows-packaging.md#data-and-recovery) creates and verifies a SQLite backup before changing the schema. Kava refuses to open a database from a newer schema.

`saved_links`, `collection_sources` and `collection_entries` store durable references and source order. `media_tags`, `library_details`, `missing_media`, `transfer_destinations` and `library_options` keep extracted data, personal edits and filing decisions separate. Users can enable the subtitle and chapter index on demand. Subscriptions stay local.

### Index and artwork

- **Initial view.** Kava reads downloads and the SQLite index before scanning the disk. Previously visited views retain search and scroll state.
- **Refresh.** `library_sync` receives the last revision ID. A response without `items` preserves local data. An explicit empty list clears it. A local change during a pending request invalidates the stale response.
- **Disk scan.** A separate worker walks folders without an arbitrary depth limit. It skips staging files and symbolic links. Overlapping folders do not create duplicate paths. Files dropped from Explorer have [separate limits](conversion.md#drop-files-from-explorer).
- **Metadata.** Symphonia reads common metadata in process. FFprobe fills gaps for other containers. The scanner performs at most three reads concurrently and skips database writes for unchanged files.
- **Artwork.** Kava deduplicates embedded images under `artwork` and indexes neighboring images once per folder. For visible videos without a usable image, FFmpeg extracts a frame even for clips shorter than 1.5 seconds. Up to two extractions run at once. Sampling looks for a nonblack frame for up to five seconds, then tries the beginning of the clip. It accounts for rotation and pixel aspect ratio.
- **File changes.** Favorites are local. Membership edits, bulk removals and folder changes use transactions. SQLite and the file system commit changes separately. If Windows cancels a move partway through, recovery may require a rescan and restoration from the Recycle Bin.

## Saved links and Chrome

`online.rs` validates the durable page and media identity. When playback starts, `online/streams.rs` resolves the tracks and holds playback details in memory. If the video lacks embedded audio, `online/streams/split.rs` looks for compatible video and audio tracks from the same item. It favors an HLS variant with its audio group and can build a DASH manifest from MP4 indexes.

Session IDs stand in for temporary URLs. The `kavastream` protocol serves requested ranges to WebView2. For HLS and DASH, Shaka Player reads the manifest and uses the same Rust intermediary for authorized network requests. Changing tracks closes the session. Saving a copy during playback leaves the session running. After repairing a link, a transfer ID alone cannot establish that previously fetched bytes are reusable.

The [Chrome connector](chrome.md) receives an explicit selection on the PC. When Chrome hides the panel in an installed web app, `chrome/worker.js` opens a separate panel window tied to the source tab. Navigating away invalidates the analysis.

## Local network and devices

The [device service](devices.md) runs a separate HTTPS server. It uses single-use invitations, a code comparison on both screens and separate permissions for each paired device. `nearby/adapters.rs` favors active physical network interfaces on the PC. Android selects the local network that matches the offered address. Import decisions, conflicts and revocation apply per recipient.

### Windows startup

Opening the main window mounts `NearbyHost`. A Chrome background launch waits for that window. The `Resume` command checks for a remembered phone, the startup preference and the existing HTTPS identity under the same lock used for stop and revocation.

The local registry stores the address, port and a fingerprint of the network profile and adapter. Without a previous network choice, Kava looks for a recognized physical interface with a private IPv4 address. A DHCP address change on the same network and adapter is acceptable. If the network is unavailable, the service waits. It retains each phone’s permissions and creates no invitation. A deliberate stop disables [automatic startup](devices.md#resume-sharing-when-kava-opens).

### File streaming

`nearby/catalog.rs` computes playback and copy permissions independently for each device. Android parses the catalog one item at a time in `NearbyCatalogReader.kt`. For a remembered pairing, only a complete and valid catalog replaces the saved version. Media3 reads HTTPS ranges after Kava checks the version and permissions.

In the other direction, `NearbyPhoneService.kt` keeps an explicitly started share active in the background. The phone initiates HTTPS connections to the PC, publishes the selection and waits for requests for file ranges or artwork. `nearby/phone.rs` binds a session to the phone and the listening service. Playback creates no media file or transfer job. WebView2 receives temporary IDs for images and players.

Selection changes invalidate removed or replaced entries. An outstanding request for a retained file gets a new ID. An inactive phone share expires on the server after 25 seconds. Both endpoints recheck access and file identity during reads.

### Whole-library sharing

For a new share, **Entire library** requires confirmation for that device. It follows changes to local files and supported public links while honoring exclusions. Windows recomputes the catalog on conditional requests. Android observes Room and publishes verified files in batches during the active sharing session. Existing manual selections stay manual.

### Streaming a public link

The PC advertises `webStreaming` and Android sends the `X-Kava-Web-Streaming` header. Older versions can continue to exchange files. A `webStream` entry contains a public HTTPS page and identifiers for the selected player. Temporary, private and masked addresses are excluded. The independent `link` permission controls whether the recipient can save the page.

Android removes `webStream` from the offline catalog. Both apps check the page and permissions. The receiving app resolves the source when the listener starts playback, using its own internet connection. Revocation invalidates remote playback. An inaccessible file never becomes a shared link automatically. See [playing a saved link from the other device](devices.md#play-a-saved-link-from-the-other-device).

### Remote artwork

Cover revisions are independent of playback IDs. Remembered profiles can reuse cached images after validating the active catalog. On Windows, `nearby/posters.rs` manages a private SQLite database, `nearby-thumbnails.db`, capped at 2,048 images and 64 MiB. On Android, `NearbyArtworkCache.kt` caps the app’s remote artwork cache at 512 images and 32 MiB. Each key belongs to one pairing and grants no file access.

The phone serves a local or cached image without exposing its file path, source URL or session. The PC can retrieve a public link’s thumbnail on demand through `nearby/web_artwork.rs`. Updating an image leaves playback running. See [artwork and thumbnails](devices.md#artwork-and-thumbnails).

### Google Cast

[Cast](cast.md) can start on Android or Windows. Android controls the receiver directly and can provide a compatible public link or scoped access to the chosen media and subtitles. Windows uses the Web Sender in Chrome. `nearby/sender.rs` restricts commands to loopback. Once playback pauses on the PC, `nearby/cast/desktop.rs` limits network access to a single library file. The TV has no catalog access.

## Playback and conversion

### Audio

Windows keeps one mpv process. A dedicated thread exchanges commands over a named pipe, groups property changes and enforces timeouts. The HTML player handles online links and audio streamed from a phone. It also provides a fallback for local audio. Volume and speed settings apply to the active decoder.

For local music, mpv can prepare the next track. A requested fade lowers the current track and raises the next. Albums played in order can remain gapless. Keyboard shortcuts, system controls, the player bar and the compact player all use the same queue. Kava computes shuffle order in advance. When seeking while paused, it keeps the requested position until playback resumes to avoid drift from the audio buffer.

### Video and resume points

WebView2 first tries direct playback from an authorized local path. If the format is incompatible or only the audio decodes despite a video track, FFmpeg produces fragmented MP4 with H.264 video and AAC audio when present. The adapted stream stays within 1,920 × 1,080 and leaves the original intact. WebView2 requests chunks of at most 256 KiB and limits read-ahead. Seeking outside the buffer starts a new session. Compatible embedded text subtitles are served as WebVTT.

The player profile stores up to 200 resume points for videos and long audio. Audio recordings of ten minutes or more qualify for resume. Normal playback of a new track starts at the beginning.

### Conversion

The [conversion picker](conversion.md) reuses the loaded library and search index. It requests detailed tracks for the selected file only. Playlist, folder and source filters use IDs. In one pass over the search results, each counter applies all the other filters. The virtualized list loads thumbnails only for visible rows. Switching media in the editor preserves the current filters until the user exits.

FFprobe identifies tracks, artwork and chapters. Kava offers compatible video encoding, audio conversion and container changes. Rust validates the choices again at execution. The queue processes jobs serially. Output remains temporary until FFmpeg succeeds. Kava protects the source path and numbers duplicate filenames by default. Once indexing finishes, playback from history uses the final output path. When testing MP4 chapter preservation, check the QuickTime chapter track as well as the chapter list.

## Navigation and window behavior

The library retains filters, selection and scroll position. Drag the sidebar or use the arrow keys, Home and End to adjust its width. Enter or a double-click restores automatic width. At 760 px or below, the sidebar overlays the content. Long lists use virtualized rows.

The video player occupies the center of the window and keeps navigation accessible. Leaving that view moves the playing video to the bottom bar with its position, pause state and mixed audio and video queue intact. Drag an upcoming item by its handle or focus its title and press Alt + ↑ or Alt + ↓ to move it. The close button removes the item from the queue.

The compact audio player reuses the main window. Users can activate it manually. With audio loaded, it can open automatically below 640 px wide or 420 px high unless the user just dismissed it. Video picture-in-picture is separate.

The main window uses [HTML drag and drop in Tauri](https://v2.tauri.app/reference/config/#dragdropenabled). The entry point blocks unintended navigation to dropped files. The URL field still accepts links. Select controls retain native keyboard behavior. `src/styles/choices.css` styles open menus on WebView2 versions that support `appearance: base-select`. Older versions use the system menu.

## Background maintenance

1. Once preferences load, `App.tsx` waits 4.5 seconds before calling `system_maintenance`. With automation disabled, Kava reads only the saved status. A timer also handles checks that become due while Kava stays open.
2. `runtime/maintenance.rs` rereads the on-disk state, serializes changes and checks the preference stored in the database. The `automatic` mode follows the schedule, `status` reads the cache, `check` contacts sources without installing, and `install` requests an immediate check and update. Progress travels through a Tauri channel without polling.
3. `runtime/release.rs` restricts origins, filenames, architectures, transfer sizes and durations. Windows `tar.exe` writes only expected executables from a verified archive to standard output. Kava checks FFmpeg and FFprobe together. The bundled platform directory comes from `yt-dlp --list-extractors` and can differ from a subsequently updated engine.
4. `runtime/managed.rs` activates a verified set by atomically replacing the file that selects the active versions. Existing jobs keep their original paths. Kava rejects an incomplete pair as a unit.
5. Tool updates rely on upstream repositories and published GitHub digests. `runtime/install.rs` handles Kava installers separately. Automatic installation also requires a signature that binds the filename and version. Kava checks it again on exit. See [Windows packaging and updates](windows-packaging.md) for manual upgrades and signing requirements.

## Access controls and privacy

`src-tauri/capabilities/main.json` defines window permissions. [Tauri capabilities](https://v2.tauri.app/security/capabilities/) and the [content security policy](https://v2.tauri.app/security/csp/) complement Rust validation. Kava grants access to local resources on demand and scopes the image cache separately. FFmpeg uses restricted protocols for local media. Fetching a thumbnail can still send an HTTPS request to its source.

The local database contains download URLs and media paths. Review databases, backups and logs before sharing them. App dependencies and external media engines follow [separate update schedules](windows-packaging.md#update-schedule-and-media-tools).
