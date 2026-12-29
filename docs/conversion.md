# Convert media and drop files on Windows

Use **Convert a batch** to make local copies for another device or extract audio from several files. Conversion runs on the PC and leaves the originals in place. Android has its own format options when you [save a download](android.md). Converting a file does not start a transfer or sync.

## Convert a batch from the library

1. In **Library**, select the items you want and choose **Convert a batch**. You can also start in **Conversions** and use the same button to open the media picker.
2. Search by title or playlist name. Changing the search or filters keeps your selection. A track can appear in several playlists but counts once in the batch. From the search field, press ↓ to move to the results and Space to select an item. Each item needs a local file.
3. Open **Profiles and target size**. Kava uses FFprobe to inspect each file. Choose a profile, then review filenames, destinations, size estimates and any items Kava will skip.
4. Select **Convert**. The button shows how many output files Kava can create. If a source is unavailable, the other files can still proceed.

| Profile | Output |
| --- | --- |
| **For phone** | H.264 video in an MP4 file up to 720p, or an M4A file for audio. Kava uses AAC when sound is present and leaves silent video silent. Check that the receiving player supports the format. |
| **Audio only** | An MP3 of the default audio track at up to 192 kb/s. Kava explains why it skips a video with no audio track. |
| **Customize profile** | Choose the format, maximum height and audio bitrate. Name and save up to 24 profiles on this PC. |

Batch profiles use the default audio track with up to two channels. To change the container or select other tracks and settings, open **Convert media** for a single file.

### Retry or cancel a conversion

If Kava cannot queue an item, its row stays visible. Restore access and select **Retry failed**. If a queued job fails, open the conversion history and select **Retry** on that item. Drop a file from Explorer again if Kava needs fresh access.

The queue processes one file at a time and keeps a history. You can cancel a job, but you can’t pause and resume an encode. A canceled job must start over. Batch conversion creates new copies and adds a number to a filename when needed to protect originals and earlier outputs.

## Set a target size

Select **Maximum size per file** and enter a value from 0.1 to 100,000 MB. A target of 100 MB gives each file a budget of 100,000,000 bytes.

Kava uses duration and bitrates to estimate size. It reserves 6% plus 64 KiB for the container and metadata and allows half a second for duration rounding. A smaller target can reduce bitrate or resolution. For long recordings, increase the target if Kava cannot find a suitable bitrate. If the duration is unknown, remove the limit.

When you set a target, FFmpeg encodes video in [two passes](https://ffmpeg.org/ffmpeg.html). The final size can exceed the estimate, especially with large cover images, subtitles or other metadata. Kava measures the completed file and flags any overrun in the summary and history. Check the actual size before sharing. Conversion settings stay on the PC. If you want a copy on your phone, [send the finished file](devices.md#send-a-selection).

## Drop files from Explorer

Use the main Kava window with an up-to-date WebView2 runtime. Close any dialogs, then drag files or a folder onto the window. Review the folders, files already in your library, duplicates and skipped items. Clear any items you want to exclude, then choose an action.

| Action | What happens |
| --- | --- |
| **Play without importing** | The temporary selection replaces the playback queue. Files stay in place. Drag a handle or use Alt + ↑ or Alt + ↓ to reorder upcoming items. |
| **Add to library** | Kava copies new files to the configured audio and video folders. Check the size and paths before confirming. Kava checks available space and verifies the copies. |
| **Convert** | The batch editor opens. Only the output files you request go into Kava’s folders. |
| **Cancel** | The preview closes without importing files or starting a job. |

A drop can contain up to 200 initial entries. Kava scans up to eight folder levels and 5,000 entries for up to 200 candidate media files. If the preview is incomplete, split the folder into smaller groups. Kava skips network and virtual paths, redirected folders, cloud files that need to be retrieved, playlists and files without recognized tracks.

### How file access works

The queue still supports HTML drag and drop. For files from Explorer, Kava uses [objects from WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2webmessagereceivedeventargs2) and their [file paths](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2file). The dialog can authorize only the IDs of checked items in the reviewed selection. Typing a path or dropping a folder grants no general access to that folder.

A pending preview or batch expires after 20 minutes. Playback keeps the sources the queue needs. A running conversion holds its source file open until the job finishes. As with other opened media, WebView2 can read the specific media path until Kava closes.

## Verify locally

Follow the [Windows setup instructions](windows-packaging.md#prepare-the-tools). Run these commands from the repository root in PowerShell. The WebView2 tests require a current debug executable and use an isolated database and synthetic media. They simulate a drop through Chromium and leave personal files untouched.

```powershell
node --test scripts/conversion-batch.test.mjs scripts/conversion-drop.test.mjs
npm.cmd run build
node scripts/conversion-batch-ui.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml dropped::
cargo build --locked --manifest-path src-tauri/Cargo.toml
node scripts/windows-conversions.mjs
```
