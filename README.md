![Kava. Your music, videos and saved links. Available for Windows, Android and Chrome.](docs/images/en/banner.jpg)

<h1 align="center">Kava</h1>

<p align="center"><strong>A free, open-source media library for Windows and Android</strong><br>
<a href="#downloads">Download</a> · <a href="docs/getting-started.md">Get started</a> · <a href="docs/features.md">All 80 features</a> · <a href="docs/devices.md">Connect your devices</a> · <a href="#development">Build from source</a></p>

Save a video in Chrome, close the tab, then play it on your phone. Kava keeps saved links, music and videos in the same library. Stream a compatible link when you want to watch, or keep a file for the train ride home.

Windows and Android each work on their own. Pair them over your private network to browse and play media in either direction. Your library stays on your devices. **No Kava account or subscription is required.**

## Downloads

[Stable release 0.5.4](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4) · [SHA-256 checksums](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/SHA256SUMS.txt)

| Platform | Choose one download | Setup |
| --- | --- | --- |
| **Windows x64** | [EXE installer](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava_0.5.4_x64-setup.exe) · [MSI installer](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava_0.5.4_x64_fr-FR.msi) | [Install or upgrade](docs/getting-started.md#windows) |
| **Android 10 or later** | [ARM64 APK](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-arm64-v8a.apk) · [Universal APK](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-universal.apk) | [Install or update](docs/android.md#install-or-update) |
| **Chrome 116+ on Windows** | [Extension 1.2.1 ZIP](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-Chrome-1.2.1.zip) · also included with Windows | [Connect and load the panel](docs/chrome.md#connect-chrome-to-kava) |

New to Kava? Choose the EXE for Windows or ARM64 for most recent Android phones. Use the universal APK if unsure. Upgrade with the same Windows installer type, or choose **Update** on Android to preserve your library.

> **Before installing**
>
> Both Windows installers are unsigned. This release requires a manual Windows upgrade. Keep system protections enabled and check the downloaded file against the published checksums. Both APKs are signed with the existing Android release certificate. Windows supports ten interface languages, including English. The MSI setup wizard, Android app and Chrome panel use French. All guides below use English control names.

## From a browser tab to your phone

1. [Connect Chrome](docs/chrome.md) to the Windows app. Open a page and choose **Add to library** for the video you want. The entry keeps the link and your player selection.
2. [Pair your phone](docs/devices.md#pair-your-phone) on your private network. Scan the one-time QR code in Kava and verify the eight characters on both screens. Pairing alone shares nothing.
3. In **My devices → Streaming**, allow the entire library or select titles and playlists for that phone. On Android, open **Library → PC only** and press play.

**New in 0.5.4** — Shared libraries now include eligible public HTTPS links in both directions. Whole-library sharing picks up future additions. By default, opening the main Windows window restores sharing for remembered phones on the recognized network. [Change the startup setting](docs/devices.md#resume-sharing-when-kava-opens) or [limit access](docs/devices.md#change-or-stop-streaming) at any time.

| If you want to… | Choose | What you need later |
| --- | --- | --- |
| Play a file from the other device | **Stream** | Keep both devices connected. The file stays where it is. |
| Play a saved public link from the other device | **Stream** | Keep both devices connected. The player needs internet access to the original source. |
| Keep the link when the PC is off | **Send** and accept the link | The receiving app keeps the page. The source still needs to be available online. |
| Leave home with a local file | **Send** and accept a copy, or **Keep offline** for a compatible source | Wait for Kava to verify the file. You can play it without the other device. |

## Kava for Windows

![English Windows library with audio and video, two playlists, folders and the persistent player](docs/images/en/windows.png)

- **Build your library.** Drop in files and folders, paste links, follow podcasts and channels, or review a collection before adding it. Choose audio, video, individual tracks, quality and destinations. Compare the result with the requested format.
- **Find things again.** Search across the app with Ctrl+K. Filter by artist, album, creator, type or device. Correct metadata, replace artwork, add tags, pin playlists, save searches and compare duplicates.
- **Keep playing.** Mix audio and video in one queue. Navigate with video playing in the bottom bar, switch to the compact audio player, or use picture-in-picture. Save bookmarks, loop a passage, load subtitles, adjust speed or set a sleep timer.
- **Work with local media.** [Convert files in batches](docs/conversion.md), extract audio, choose a target size, export clips and search subtitle text. Optional local transcription is experimental. [Cast compatible files](docs/cast.md#cast-from-windows) through Chrome without installing the extension.

<details>
<summary><strong>See the Windows player and source catalog</strong></summary>

![Now playing with album art, the next track and controls for moving playback to a phone](docs/images/en/player.png)

![Windows source catalog with link search and availability filters](docs/images/en/platforms.png)

The built-in catalog recognizes 1,031 services. Recognition, a reported issue and a successful playback test mean different things. See [source support and limitations](docs/platforms.md).

</details>

## Kava for Android

![A listener on the shore beside details of the Android player and its music library](docs/images/en/android.jpg)

- **Start with the phone.** Share a link to Kava from another app, paste it or connect an existing media folder. Watch or listen immediately, play while downloading, or save supported media for later.
- **Listen on the move.** Control the queue from the lock screen, use the home-screen widget, customize gestures and return to a video with picture-in-picture. Use Google Cast with a compatible receiver.
- **Organize and pack.** Jump by letter, select multiple tracks, reorder a playlist and check its offline size. Back up favorites, progress and playlists. Export a portable ZIP when you also need the files.
- **Connect to Windows if you want.** Stream files and public links both ways, see covers and thumbnails, send an offline copy, or choose what to sync. Revoke access independently for each device.

[Android guide](docs/android.md) · [Library backup and restore](docs/android.md#back-up-and-restore-your-library) · [TV playback](docs/cast.md#cast-from-android)

## Kava for Chrome

![Chrome choices illustrated beside a musician. Save a link, download a file or send a selection to your phone.](docs/images/en/chrome.jpg)

Open the leaf icon to inspect the current tab. Preview one item muted, filter a long list or select just the second video in an X post. In an installed Chrome app such as X, Kava can open a separate panel tied to the same window.

Keep just the link, download audio or video to a folder or playlist, or offer a selection to Android. Set quality per item or per batch. Accepted transfers continue on the PC after Chrome closes. A phone receipt appears once Android has accepted the offer.

[Install the extension](docs/chrome.md) · [Instagram stories](docs/platforms.md#instagram-stories) · [Manage devices](docs/devices.md)

## Explore all features

The [complete feature guide](docs/features.md) lists all 80 entries by task and platform, with four experiments clearly marked. It covers everyday playback as well as playlist merging, scheduled transfers, storage budgets, transfers in both directions and local library recovery.

| Collect | Organize and play | Connect |
| --- | --- | --- |
| [Browser tools](docs/features.md#browser) | [Library and playlists](docs/features.md#library) | [Devices and streaming](docs/features.md#devices) |
| [Transfers and presets](docs/features.md#transfers) | [Playback and subtitles](docs/features.md#playback) | [Storage and portable playlists](docs/features.md#storage) |
| [Windows tools](docs/features.md#windows) | [Android controls](docs/features.md#android) | [Experimental features](docs/features.md#experiments) |

The screenshots use sample titles and the project's illustrations. The Windows views use the demo library. The Android views show details from the installed 0.5.4 player and track list. The Chrome illustration summarizes the three actions.

## Privacy and source limits

Kava stores your library locally. Linked devices communicate directly over HTTPS. TV playback can use temporary HTTP access on a trusted private network. Online media, artwork, sign-ins and update checks can contact their respective services. [Device permissions](docs/devices.md) and [Cast access](docs/cast.md) explain what is shared.

Use material you have permission to play, copy or share. A link can expire, need a sign-in or stop offering a compatible format. Kava does not bypass content protection. [Read about supported sources](docs/platforms.md).

## Development

For Windows x64, install Node.js 24, npm, stable Rust, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/), including Visual Studio C++ Build Tools and WebView2. The repository includes `package-lock.json` and `src-tauri/Cargo.lock`.

From the repository root, install dependencies and start the browser demo.

```powershell
npm.cmd ci
npm.cmd run dev
```

The demo uses sample data and simulates downloads. To prepare the media tools and launch the native Windows app, stop the demo and run these commands in the same directory.

```powershell
npm.cmd run runtime:windows
npm.cmd run tauri -- dev
```

Media binaries are downloaded separately and verified during preparation. The [Windows build guide](docs/windows-packaging.md) explains how to isolate a test profile and build an installer.

<details>
<summary><strong>Build and test commands</strong></summary>

| Command | Coverage |
| --- | --- |
| `npm run lint` | Static analysis with Oxlint |
| `npm test` | Queue updates, links, platform catalog, playlists, conversion filters, translations, playback, and signing configuration |
| `npm run build` | TypeScript checks and Vite production build |
| `npm run test:browser` | Playwright coverage of downloads, platform checks, library selection, conversion, and video playback with a simulated desktop bridge |
| `npm run test:languages` | 280 rendered views across ten languages, including right-to-left layouts |
| `npm run test:desktop` | Playback, transfers, restore, and conversion in an isolated WebView2 window with the bundled media tools |
| `npm run test:chrome` | Check the extension package, the side panel and detached window in Chromium, then send requests to an isolated Windows engine |
| `npm run test:cast` | Test the Windows player and Chrome controller with a simulated receiver and loopback media |
| `npm run test:library` | Search, selection, scrolling, artwork, and playback with 5,000 library items |
| `npm run test:audio` | Native mpv playback of generated samples with muted output on Windows |
| `npm run test:download` | yt-dlp, FFmpeg, and FFprobe against a local test server |
| `npm run test:platforms:offline` | Offline check of all catalog examples and embedded players with the prepared yt-dlp binary |
| `npm run preview:platforms` | Local preview with real platform checks and simulated media downloads |
| `npm run test:platforms` | Catalog check, published issues, and format detection for three sample posts without saving media |
| `npm run test:sources` | Optional live tests on YouTube, X, and Instagram without browser cookies, including file, artwork, and playback checks |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Rust tests that do not require live media services |
| `npm audit` and `cargo audit` | Known dependency advisories. Run `cargo audit` from `src-tauri` with cargo-audit installed. |

Run `npm run runtime:windows` before Windows tests that use the media tools. Before `test:desktop`, `test:chrome` or `test:cast`, run `npm run build` followed by `cargo build --locked --manifest-path src-tauri/Cargo.toml`. Playwright uses Edge for Windows pages and a separate Chromium profile for the side panel. On Linux, install Chromium for Playwright and FFmpeg for video tests.

</details>

Build the Android app independently with Kotlin, Jetpack Compose, Room and Media3. See the [Android build instructions](docs/android.md#build-on-windows) and [playback test fixtures](android/qa/README.md).

## Project documentation

- [Architecture and local storage](docs/architecture.md)
- [Windows packaging, upgrades and recovery](docs/windows-packaging.md)
- [Android build and emulator checks](docs/android.md#test-on-an-emulator)
- [Chrome connector and panel](docs/chrome.md)
- [Platform catalog and logo sources](docs/platforms.md)
- [Windows interface review](design-qa.md) and [historical benchmarks](docs/product-review.md)
- [Working on Kava and verifying releases](AGENTS.md)

## License

Kava is free and open source under the [MIT License](LICENSE). Third-party tools, trademarks and logos retain their respective licenses.
