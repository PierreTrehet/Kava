<h1 align="center"><img src="src/assets/KavaLeafIcon.svg" width="36" alt=""> Kava</h1>

<p align="center">Download, organize, and play your media on Windows and Android.</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64-setup.exe">Download Kava 0.4.11 for Windows x64</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11">Release notes</a>
  · <a href="#installation">Installation</a>
  · <a href="README.fr.md">French README</a>
</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-arm64-v8a.apk">Download Kava 0.4.11 for Android (ARM64)</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-universal.apk">Universal APK</a>
  · <a href="https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11">Release notes</a>
  · <a href="https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/android.md">Android guide (French)</a>
</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip">Download Kava for Chrome 1.1.1 (ZIP)</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/chrome.md">Windows setup (French)</a>
</p>

![Kava Library showing videos to resume, recently added media, playlists, folders, and the audio player](docs/images/en/library.png)

## Local development version

The source tree targets **Kava 0.5.4** on Windows and Android, with **Kava for Chrome 1.2.1** on Windows. The download links above still refer to the published 0.4.11 release.

- [Save links, play online and keep offline copies](docs/ecosysteme.md). Playlists, favorites and bookmarks belong to the same library item as its file.
- [Pair by QR code and choose what to share over Wi-Fi](docs/appareils.md). Opening the Kava desktop window resumes local sharing by default for remembered phones on the same network. **Stop** disables this setting. Pairing alone grants no media access. Enable **Streaming** for the entire library to include new local files and eligible saved links automatically, or select titles and playlists. Connected libraries use location filters and reuse cached artwork only after access is confirmed. Playback starts on demand without saving a copy. For links, the receiving player uses its own Internet connection. File transfers and playback handoff are separate choices.
- [Choose a TV from the Windows or Android player](docs/cast.md). Windows opens Google Chrome to cast a completed local file. Both apps need a compatible receiver and a trusted private network.
- [Connect the Chrome panel from Settings](docs/chrome.md). The panel can inspect players in the active tab on request. Access restrictions, expired URLs and protected content still apply.

The guides linked above describe the development version in French. See [Windows packaging and migration](docs/windows-packaging.md) before upgrading a test installation.

## Installation

### Android 10 or later

Choose the **ARM64 APK** for most recent phones, or the **universal APK** if you're unsure. Open the file on your phone. If Kava is already installed, choose **Update** to keep your library and playlists. The Android app is in French and stores its data on the device. [Android checksums](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/SHA256SUMS.txt)

### Windows

Choose one installer. If you're upgrading, let active transfers finish and quit Kava. Use the system tray icon if Kava is running in the background. Keep the same installer format as before.

| Windows x64 | Download |
| --- | --- |
| Setup wizard in English or French | [Kava_0.4.11_x64-setup.exe](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64-setup.exe) |
| Windows Installer package in French | [Kava_0.4.11_x64_fr-FR.msi](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64_fr-FR.msi) |
| Checksums for both installers | [SHA256SUMS.txt](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/SHA256SUMS.txt) |

Both installers include **yt-dlp, FFmpeg, FFprobe, and mpv**. Kava also requires the Microsoft Edge WebView2 Runtime. This release is unsigned. Windows may display a warning or block installation. Keep your device’s security protections enabled.

### Chrome extension for Windows

[Download the ZIP](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip) and extract it to a permanent folder. Install Kava 0.4.11 on your PC, then follow the [1.1.1 setup guide](https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/chrome.md) to register the connector and load the `chrome` folder in Chrome 116 or later. The panel can start Kava in the background, show thumbnails, and set quality for one item or a batch.

## What's new in Kava 0.4.11

- **Windows and Android**. Select Instagram video stories, including Highlights. Kava checks the original audio before saving each MP4. You may need to sign in to Instagram in Kava.
- **Windows**. Keep playing video in the bottom bar as you browse, reorder the shared audio and video queue, and jump to an artist with the alphabetical index.
- **Android**. Press and hold to move tracks in the queue, rotate the phone for full-screen video, and pinch to adjust framing.

## Explore Kava for Windows

### Your library and players

Resume a video from **Continue watching** or start a playlist. Switch from the artwork grid to [list view with the sidebar collapsed](docs/images/en/compact.png) to see each file’s format, source, playlist, and folder. Combine those filters with a title or artist search to narrow down a large collection.

| Now playing | Video player |
| --- | --- |
| [![Ocean Breeze playing with the next three tracks in the queue](docs/images/en/now-playing.png)](docs/images/en/now-playing.png) | [![Sunset Bay in the video player with playback controls and upcoming videos](docs/images/en/video.png)](docs/images/en/video.png) |
| Reorder upcoming tracks or switch to the mini player. | Change playback speed, select an audio track, or turn on subtitles. |

### Downloads and track selection

Paste a link into **Downloads** to see the available options. Use **Standard mode** for a quick quality choice. In [Expert mode](docs/images/en/expert.png), select a direct MP4 or pair a video stream with a separate audio track. You can also save a silent video when the source has no audio.

![Download queue with progress, pause and resume controls, a completed file, and a failed transfer ready to retry](docs/images/en/downloads.png)

**Supported platforms** checks the link types that yt-dlp recognizes across 1,031 services and shows known issues. Kava can flag a problem with a specific link, such as an Instagram profile, even when individual posts work. The catalog check does not contact every site. Optional **Video tests** check sample posts on YouTube, X, and Instagram.

### Local conversion

Find a file by playlist, folder, source, or media type. Extract an MP3 from a video, convert a video to MP4, MKV, or WebM, or use **Quick copy** to move compatible streams into another container without re-encoding.

| Choose a file | Configure the output |
| --- | --- |
| [![New conversion dialog filtered to videos with playlist, folder, and source selectors](docs/images/en/picker.png)](docs/images/en/picker.png) | [![MP4 conversion settings with resolution, frame rate, encoding options, and an output path preview](docs/images/en/conversion.png)](docs/images/en/conversion.png) |

The screenshots use local samples and [U.S. public domain media](docs/ameliorations-kava.md#essais-sur-des-sources-publiques). The download queue is simulated.

## Using Kava

<details>
<summary><strong>Shortcuts, playlists, folders, and transfers</strong></summary>

| Task | How to do it |
| --- | --- |
| Download one video | Paste its URL in **Downloads**. Kava ignores YouTube radio parameters when you select an individual video. |
| Download a batch | Choose **Add multiple links** for up to 50 distinct URLs, or select individual entries from a playlist. Kava flags duplicates and lets you retry failed items. |
| Inspect a transfer | Click the row for details. Open the three-dot menu for actions specific to that transfer. |
| Resize the sidebar | Drag its edge or use the arrow keys on the divider. Double-click the divider to reset its width. Press **Ctrl+B** to collapse or expand the sidebar. |
| Search the library | Press **Ctrl+F** in **Library**. Search supports multiple words and ignores accents. Combine it with favorites, source, type, format, playlist, and folder filters. |
| Manage playlists | Click **+** next to **Playlists**, or choose **Filters and management → Manage playlists**. Removing a playlist keeps its media files. |
| Organize files | Use **+** next to **Folders**, select the files, and review their destinations before confirming a move. |
| Watch a video | Press **?** to see the keyboard shortcuts. Picture-in-picture depends on support in the installed WebView2 runtime. |
| Convert a file | Open **Conversions → New conversion**, or start from a file’s menu. Press **Enter** to pick the only remaining search result. |
| Extract audio | Choose **Extract audio**, select a video, and pick a format, audio track, and output folder. Kava checks for an audio track first. |
| Find a converted file | Open its output folder from **Conversions**. Once indexed, the file is available for playback in the library. Kava numbers duplicate filenames by default. |
| Check for updates | Open **Settings → System & Diagnostics** to check versions, start a manual check, or manage background updates. |

</details>

**Updates.** On startup, Kava checks whether each media tool is due for an update. After a successful check, it waits seven days before checking that tool again. New jobs use the updated tool as soon as it is ready. To upgrade Kava itself, download the next installer from [GitHub Releases](https://github.com/PierreTrehet/Kava/releases).

**Files and folders.** Removing a folder from the library leaves its files on disk. Deleting media asks for confirmation before sending files to the Windows Recycle Bin.

**Content access.** Only download media you have permission to save. Availability depends on the service, your location, and your access to the content.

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

## Technical documentation

The following guides are in French.

- [Chrome side panel and Windows connector](docs/chrome.md)
- [Android installation and development](docs/android.md)
- [Interface review and screenshots](design-qa.md)
- [Platform status, limitations, and logo sources](docs/plateformes.md)
- [Architecture and storage](docs/architecture.md)
- [Windows packaging and updates](docs/windows-packaging.md)
- [Test results, limitations, and proposed features](docs/ameliorations-kava.md)

Kava is licensed under the [MIT License](LICENSE). Third-party tools, trademarks, and logos remain subject to their respective licenses.
