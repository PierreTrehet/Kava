# Kava 0.2.0 engineering review

These are historical Windows results from December 21–22, 2026 (UTC). They describe the test environment at the time. For current behavior, see [Kava's feature guide](features.md). The [current release](https://github.com/PierreTrehet/Kava/releases/latest) has its own notes and downloads.

## Scope of the changes

- **Transfers.** Failures had separate filters, explanations and recovery actions. Search, batch actions and deduplicated links supported long queues. Parallel downloads were configurable from one to four.
- **Source checks.** The [catalog](platforms.md) showed common services first. Checks distinguished no known incident, partial failures and outages. Locally successful tests had a separate filter. Diagnosis also appeared when pasting a link or a batch. Clicking a row opened details. The menu showed available actions.
- **Expert selection.** The picker supported direct MP4 with unknown audio codec, separate sound and picture with compatible defaults, and silent video with a warning. A local server produced direct, merged and silent MP4 test outputs.
- **Navigation.** The original SVG logo, leaf, forest green, cream and hibiscus carried over. The sidebar remembered mode and width. The logo control or Ctrl+B toggled it. Enter or a double-click reset resizing.
- **Library.** List, compact and grid views kept the visible item. Resume entries preceded recent additions. Filters, favorites, sorting and similarity checks supported manual review. Full covers stayed visible and posters accounted for near-black introductions and phone rotation. Multi-item filing used one request. Moves showed progress and destination.
- **Playlists.** The manager supported search and renaming. Creation included a track picker. At the time, it warned about items changing lists. Confirmation protected removals and retained files. Failed saves kept the name for retry. Successful changes propagated between screens. The collapsed sidebar kept creation controls accessible. Folder removal preserved files and moves showed paths before confirmation.
- **Player.** The preview allowed a floating audio player. The desktop app resized the original window and remembered its location. The conversion form survived a resize. The queue supported play next, append, reorder and remove, including the actual next item in shuffle mode. Video included resume, audio tracks, speed, text captions, full screen, picture-in-picture where supported and an external player. J and L skipped ten seconds, K toggled play, M muted and F toggled full screen.
- **Conversion.** The [picker](images/en/picker.png) combined accent-insensitive search, folders, playlists, sources and media types. It showed counts and unfiled items. Changing media preserved filters. Reset cleared them. Audio extraction went directly to track and format choices. The editor showed formats, quality, output folder and name, with extra settings available separately. Compatible tracks could change containers without re-encoding. One file's replacement options did not affect the next. History could open the output folder and play indexed results.
- **Updates.** At startup the app checked due dates. The normal interval was seven days, with an hour before retrying failures. yt-dlp, FFmpeg with FFprobe, and mpv were prepared separately and activated without a restart. Installation on deliberate exit required a [compatible signed app update](windows-packaging.md). Manual controls, cancellation and opt-out were available.

## Local measurements

System caches, media sizes, storage and WebView2 versions affect these results. They do not predict launch time or throughput on a different machine.

| Check | Observation | Setup |
| --- | --- | --- |
| Initial JavaScript | 953,632 to 536,120 bytes, about 44% smaller | Scripts and direct preloads in `dist/index.html` compared with the starting checkout |
| Same assets, compressed | 263,341 to 170,734 bytes | gzip level 6 applied to each file |
| Synchronizing 5,000 entries | 1,810,041 bytes initially, 31 bytes without changes | Repeated data model serialized to JSON |
| Rescanning 5,000 files | 53.2–62.8 ms over three passes, zero rows rewritten | WSL, in-memory database and hard links to a sample WAV. Initial pass took 293 ms. |
| Navigation and search | 24 mounted rows, search in 23 ms | Headless Edge, 5,000 sample items, first row at 457 ms, scroll retained |
| Conversion picker | 7 mounted rows, search in 13 ms | Edge, 5,000 sample items after filtering by playlist, folder, type and source. Keyboard reached the last row. |
| Audio | mpv decoded 14 extensions | FFmpeg fixtures on Windows with muted output. Resume and the beginning of the next file were checked. |
| Video | Poster and adapted stream for 13 extensions | Linux FFmpeg and FFprobe, one synthetic portrait sample per extension. A separate Edge test used portrait, square and landscape media with a simulated bridge. |
| Organizing 5,000 entries | One batch request | Mocked Edge call count. Separate temporary database tests covered order, duplicates, removal and stale selections. |

The measurements supported keeping SQLite. The work focused on metadata reads, write frequency, data sent to the UI and visible row count. These results showed no reason to migrate storage engines.

## Additional checks

- The WSL suite passed 93 Rust tests, including optional fixtures, and 39 Node tests. Edge scenarios, type checks, Oxlint, Rust formatting and Clippy passed. See the [interface review](../design-qa.md).
- The unpacked offline preview exercised 17 comparisons, three combined filters and MP3 selection. It played four audio files and four videos from disk. Separate FFmpeg tests wrote real conversions. An external Media Session pause was reproduced without navigation at normal and reduced speed. Playback resumed at the previous position during navigation. The source of the external pause remained unknown.
- Ten translation catalogs contained 1,006 entries each with matching variables. Tests covered 13 screens per language including right-to-left Arabic. The source panel was checked in each language with replayed results at four widths. Linguistic review remained separate.
- At review time, npm and RustSec found no applicable advisories for the locked dependencies. npm found no outdated direct packages. Cargo reported no compatible updates. The indirect dependency `target-lexicon` stayed at 0.13.5 because `cfg-expr` required that exact version. These dated checks offer no guarantee about current versions.
- Windows FFmpeg and FFprobe 9.1 ran through WSL. MP4, MKV, WebM, MP3, M4A, Opus, FLAC and WAV outputs were probed. Checks covered MP4 and MKV remuxing, one and two audio tracks, two chapters and subtitles where supported. Fixtures included vertical video, odd dimensions, silent video and artwork. The installed Windows build was checked for catalog access and MP4 selection.
- A 5,613-second MP3 conversion with a PNG cover finished during diagnosis. Repeatable tests used synthetic audio of the same length with public-domain artwork.
- Item 4,999 remained visible and selected across all three views. A simulated failed save, retry, rename and playlist removal kept all 5,000 items accessible. Separate tests preserved filing choices after clearing transfer history.
- The preview used synthetic examples and four files from the three sources below. Writes and transfers were simulated there. The media fixtures were excluded from Git.
- A vertical MKV had two audio tracks, one silent, and subtitles. The decoded output matched the requested second track. Rotated video, non-square pixels and black introductions exercised framing and poster selection.
- Compatibility adaptation preserved the source, targeting up to 1920 × 1080. Direct playback depended on WebView2 codec support. An external player remained available.

## Source tests

The historical `npm run test:sources` run used Windows media tools without browser cookies. The linked records described these specific examples as public domain in the US. Availability can change. Check rights separately for any other work.

| Sample | Observed output | Credit and source record |
| --- | --- | --- |
| [YouTube, Kīlauea](https://www.youtube.com/watch?v=b1M7sm3fKR4) | MP3 with PNG artwork and H.264/AAC MP4, 1920 × 1080, 24.68 s | [U.S. Geological Survey, Fissure 8 Lava Fountain](https://www.usgs.gov/media/videos/kilauea-volcano-fissure-8-lava-fountain) |
| [X, Mauna Loa](https://x.com/USGSVolcanoes/status/1600252502217211904) | H.264/AAC MP4, 1280 × 720, 9.97 s, JPEG cover | [L. Gallant, USGS Hawaiian Volcano Observatory](https://www.usgs.gov/media/videos/december-5-2022-mauna-loa-fissure-3-lava-channel) |
| [Instagram, Small Business Week](https://www.instagram.com/p/C6uUxusvGfe/) | H.264/AAC MP4, 720 × 1280, 33 s, JPEG cover | [Office of Representative Dan Goldman, Wikimedia Commons record](https://commons.wikimedia.org/wiki/File:Dan_Goldman_-_Small_Business_Week,_May_2024.webm) |

Kava opened the files in Edge with a simulated desktop bridge. The checks covered source, decoded frames, aspect ratio, advancing playback and pause. Picture-in-picture used a separate synthetic video. The script removes fixtures afterward unless `-- --keep` is set. That flag preserves samples and credits under `target`.

## Update checks

- The Rust test retrieved yt-dlp 2026.12.12 in a disposable Linux directory, verified its version and checked selection after rereading the cache. The Windows archives provided expected hashes for FFmpeg, FFprobe and mpv. All four upstream repositories returned metadata.
- Local tests covered the seven-day interval, retry delay, concurrent requests, abandoned temporary files, retention of the previous tool pair and rejection of invalid files. Transient failures before the first byte could be retried once. HTTP 429 and `Retry-After` were honored.
- A text file signed with an ephemeral Tauri test key verified rejection of mismatched versions, changed bytes and invalid keys. No installer ran in this test.

## Reproducing the historical checks

Use the [development guide](../README.md#development) for current commands. The following commands were used for the earlier review with stable Rust, FFmpeg, FFprobe and Tauri 2 system dependencies on Linux. Some checks use the network. Test names may change over time.

```bash
cd src-tauri
cargo test --locked all_profiles_preserve_requested_tracks_and_options -- --ignored --nocapture
cargo test --locked silent_odd_source_is_even_and_stays_silent -- --ignored
KAVA_BENCH_COUNT=5000 cargo test --locked benchmark_library_cache -- --ignored --nocapture
cargo test --locked identical_snapshot_omits -- --nocapture
cargo test --locked video::tests -- --include-ignored
cargo test --locked artwork::poster_tests -- --ignored
cargo test --locked local_containers_keep_titles -- --ignored
cargo test --locked live_publisher_status -- --ignored --nocapture
KAVA_TEST_UPDATER=1 cargo test --locked live_yt_download -- --ignored --nocapture
KAVA_TEST_RUNTIME_CACHE="$PWD/../target/runtime-cache" KAVA_TEST_BSDTAR="$(command -v bsdtar)" cargo test --locked real_archives_yield -- --ignored --nocapture
```

For a controlled source test, run `npm run test:sources -- --keep` at the repository root. Set `KAVA_TEST_SOURCE_DIR` to the absolute fixture directory accessible to the test process. From `src-tauri`, run `cargo test --locked public_sources_convert_with_covers_and_orientation -- --ignored --nocapture`.

The `KAVA_TEST_AUDIO` fixture was a 5,613-second audio file with embedded cover art. The `live_github_release_checks` test needed GitHub access. Setting `KAVA_VERIFY_INSTALLER=1` also checked the installer in a temporary folder without executing it.

## Windows x64 verification on December 22, 2026

MSI and NSIS packages targeted Windows x64 GNU under WSL. Both extracted executables reported `Kava 0.2.0` on Windows. Packaged media tools and the WebView2 library matched. Installation and UI checks used the preceding candidate build.

Startup and manual checks returned all 1,031 services. The three video tests detected formats. Expert mode selected five direct MP4 choices and five separate-audio variants from an X post, stopping before media download. WebView2 checks included moving between the library and transfers, switching from maximized to the compact player and restoring the window.

The review left further work for an isolated install, including Recycle Bin and backup restore checks, multi-monitor behavior, signed upgrades on normal exit and replaying the three sources in the final WebView2 build. An unsigned debug executable had been blocked on the test computer. Keep system protections enabled. Multi-track, subtitled and rotated production files can differ from the generated samples. A container extension alone cannot determine codec support.

## Where the original proposals went

The original priorities were smart playlists, artist and album views, removable libraries, scheduling and rate limits, M3U8 exchange, subscriptions, and placing one track in multiple playlists. The [current guide](features.md) describes the implemented scope under features 26, 19, 23, 13, 31, 15 and 25. In particular, restoring access to missing files still requires verifying the match. The scope of the current implementation takes precedence over the earlier proposals.
