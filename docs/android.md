# Kava for Android

Kava 0.5.4 runs on Android 10 and later. You can play files, save links, download media and organize playlists on your phone without a PC or a Kava account. [Connecting to Windows](#stream-between-android-and-windows) is optional.

The app ships with a French interface. This guide translates the names of screens and controls into English. Its four tabs are **Transfers**, **Library**, **Playlists** and **Settings**.

[Install or update](#install-or-update) · [Restore your library](#back-up-and-restore-your-library) · [Download media](#download-media) · [Start playback](#start-playback-before-a-download-finishes) · [Manage playlists](#find-and-organize-playlists) · [Build on Windows](#build-on-windows) · [Test on an emulator](#test-on-an-emulator)

## Install or update

**Already using Kava? Leave the current app installed and choose Update.** An in-place update preserves the local database, including playlists and playback positions. Before switching phones or uninstalling Kava, [make a backup](#back-up-and-restore-your-library) and copy your media separately.

Download **one APK** from [Kava 0.5.4 on GitHub](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4).

| Download | Size | Which one to choose |
| --- | ---: | --- |
| [Kava-0.5.4-arm64-v8a.apk](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-arm64-v8a.apk) | 60.3 MiB | The smaller package for 64-bit ARM phones. |
| [Kava-0.5.4-universal.apk](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-universal.apk) | 152.5 MiB | Choose this if you are unsure or see a processor compatibility error. Includes ARM64, 32-bit ARM and x86-64. |

1. If you downloaded the APK on a PC, compare its SHA-256 digest with the matching entry in [SHA256SUMS.txt](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/SHA256SUMS.txt). Copy the APK to **Downloads** on your phone, for example over USB.
2. Open the APK in **Files**. Tap **Update** or, for a first installation, **Install**. If Android asks for permission to install apps, grant it only to the app opening this APK. You can revoke it afterward. Keep Play Protect enabled. See [Android installation help](https://support.google.com/android/answer/9457058?hl=en).
3. Open Kava. Under **Settings → Versions and compatibility**, confirm that the app reports 0.5.4. Use **Check engine** in Settings. Initial setup can take a few seconds. Copying the APK to the phone alone leaves the installed version unchanged.
4. On your first download, allow notifications if you want to follow transfers outside Kava.

**If Kava opens but the download tools fail to start**, check the recommended package under **Versions and compatibility**. Some x86-64 devices can run the ARM64 interface through translation but cannot run the bundled tools that way. Install the universal APK of the same or a later version over the existing app.

Both APKs use the package ID `com.kava.mobile`, `versionCode 19` and the same release signing certificate as earlier releases, including 0.4.5 and 0.4.10. Android checks the signing identity during an update. See [Android app signing](https://developer.android.com/studio/publish/app-signing).

## Back up and restore your library

Use **Settings → Storage → Playlists and folders** to check the latest backup, manage automatic backups or select **Back up now** for an extra copy. You can also tap the history icon in **Playlists**. Kava has supported automatic backups since 0.4.4. It updates them as the library changes and keeps the two latest automatic copies from this installation. It preserves manual backups and backups from previous installations.

The JSON files in `Download/Kava/` contain playlist membership and order, pins, known modification dates, rules, playlist groups, linked folders, your default subfolder and references to media. Since 0.5.0, backups also include favorites, playback positions, tags and bookmarks. Kava can read backups created since 0.4.4 and restores the information each one contains.

**Treat the JSON as private.** Anyone with access to the file can read names, bookmark notes and relative paths. The backup excludes media files, images, account sessions, device pairing data and saved page URLs.

1. **Before uninstalling or changing phones**, tap **Back up now** and check the filename. Keep a copy of the JSON. Copy the media separately with the original folder structure. Keep your saved page links separately if you may need them again.
2. **After reinstalling**, open **Playlists → Recover my playlists → Choose a backup**. Pick the JSON in `Download/Kava/`. Check the playlist names and item counts before tapping **Restore**.
3. Tap **Relink folders**. Grant access in the Android picker for each folder. You can do this in any order and finish later. A missing item keeps its place until you make its file accessible or add its link again.

Kava skips identical playlists and creates a separate copy if a name conflicts. It merges favorites and bookmarks, keeps the most recent playback position and respects any default subfolder you have already set. Without a backup, the files alone cannot recover the exact playlists, favorites or playback positions lost during an uninstall.

### Find music and videos already on the phone

After an update, Kava shows the existing library and scans both authorized Kava folders, including subfolders, at startup. It preserves favorites, playlists and positions for existing items. After an uninstall, the files may still be in shared storage, but [Android requires fresh access](https://developer.android.com/training/data-storage/shared/media#app-attribution).

1. Open **Library → Find my media**. If the library already contains items, use **Library → + → Find my media** or **Settings → Storage → Find my media**.
2. Tap **Music** and grant access to `Music/Kava` in internal storage using the [Android folder picker](https://developer.android.com/training/data-storage/shared/documents-files#grant-access-directory).
3. Tap **Videos** and grant access to `Movies/Kava`. You can refresh a linked folder immediately or leave the other folder for later.
4. Tap **View library**. Use **All**, **Audio** and **Videos** to check the results. Kava reads the files in place.

For other folders or individual files, use **Library → +**. Refresh linked folders manually from the same menu. Unlinking a folder removes its entries from Kava and keeps the files on your phone.

### Album covers and video thumbnails

Kava uses embedded cover art and video frames first. For an older imported MP3 without a cover, Kava can use a recognized single-video YouTube link in the source or comment tag. It requests the public thumbnail when the item comes into view, subject to your network preference. The image stays in the local cache until cleared. The MP3 stays untouched. If no usable source or image is available, Kava shows a music icon.

For new YouTube MP3 and M4A downloads, Kava tries to embed the cover before saving the final file, without re-encoding the audio for that step. If the image is unavailable or storage is tight, Kava prioritizes saving the audio.

## Download media

Use media you have permission to download, copy and share. A recognized URL may still lead to unavailable media. The source controls access, formats and bitrates. Protected content, live broadcasts and pages requiring sign-in or human verification can have additional restrictions.

1. Choose **Share → Kava** in another app or paste an HTTP or HTTPS link into **Transfers**. Kava analyzes the link automatically and waits for confirmation before starting a transfer.
2. Choose **Video** and a quality, or **Audio** and MP3 or M4A. On supported videos, use **Expert mode** to select individual tracks. **Remember these settings** saves the format, quality and destination in a profile. Check whether the profile allows another quality if your target is unavailable. You can compare the source, requested quality and verified output when that information is available.
3. For a playlist or podcast, select the items to keep. Long collections load 100 entries at a time. Choose a subfolder and playlist before starting.
4. Confirm your selection. The queue keeps working in the background. A failed item leaves the rest of the queue free to proceed. Wait for assembly and final storage to complete before relying on the local file.

**Downloading a playlist** creates a playlist with the source name by default and includes the selected items. Later downloads from the same source find it even after you rename it. A personal playlist with the same name stays separate. **Folder and playlist** lets you switch destinations or choose **No playlist**. Kava keeps the source order and respects your manual ordering.

**For unrelated links**, open **Multiple links**, or **Links** on smaller screens. Paste one address per line or import a text file. Review duplicates and invalid rows. Kava divides more than 50 valid links into groups that you confirm separately. You control how to file individual links and batches.

### Save a link for later

1. After analysis, choose **Add to library** to keep a reusable page without downloading the media. Optionally add it to a playlist. The page can change or become unavailable later.
2. Open the item in **Library** to play it online. To save a file, choose **⋮ → Keep offline** or use the player control. The finished file joins the same entry, preserving favorites, playlists and playback position.
3. When a copy already exists, **Play my copy** and **Organize my copy** reuse it. Choose **Another version → Create a new file** only if you want a separate file.

For a post with several videos, select one item to see its copy controls. If the site numbers its players by their order on the page, Kava compares their sources to locate your choice after a reshuffle. Temporary stream URLs stay in memory while in use.

**To repair a broken link**, open **⋮ → Repair link**, enter the updated page address and tap **Analyze link**. If the earlier player disappeared or only its old number is available, choose the current player. Compare the title, creator and duration before tapping **Use this source**. If two players remain indistinguishable, provide a link to the individual item. A URL alone cannot reveal that a publisher replaced a file at the same address.

Repair preserves your title, artwork, favorites, playlists and position. For a failed transfer from a saved link, Kava asks before removing stale fragments. Start **Keep offline** again after repair.

### Control transfers and follow sources

- Under **Transfers → Manage transfers**, pause, resume, cancel or retry items in groups. Use an item's menu to give it priority. After a forced stop, tap **Resume**. Resuming at the same byte depends on the server.
- **Settings → Schedule and charging** lets you choose transfer hours and require charging. Android may delay background work. **Unmetered networks only** pauses transfers on connections Android marks as metered. You can still analyze links.
- Open **Transfers → Podcasts and channels → Follow a source**. Enter an HTTPS RSS feed or channel page. Review new items, mark them as seen, save links or start analysis. Configure automatic refresh and limited automatic downloads separately for each source.
- If a transfer fails, review **Local diagnostics** before copying the report. It identifies the stage, versions and a suggested next step, flags uncertain causes and leaves out the URL, file path and raw engine message.

### Instagram stories

Share or paste a story link. To save that video, keep **MP4 with sound** selected and tap **Download as MP4**. **Watch and download** uses playback data to produce the same format. Kava keeps the embedded audio or combines the original tracks and checks the audio signal before publishing each MP4 to the gallery.

Choose **All available video stories** for the account's current videos. A Highlights link opens its own collection. Clear any videos you want to skip, then tap **Download**. Photos are excluded. Stories flagged for added Instagram music or unavailable audio are preview-only. See [Instagram story support and limits](platforms.md#instagram-stories).

If prompted, tap **Sign in to Instagram** or go to **Settings → Connected accounts → Instagram**. Complete sign-in on Instagram's page. If rotating to landscape closes the keyboard, tap the field again. Kava retries the pending analysis and reuses the session on this device until it expires or you remove it in Settings. It does not import browser cookies.

## Start playback before a download finishes

Share an individual link, select audio or video and choose a quality. If the source offers a compatible track, you can choose how to start.

| Action | What happens |
| --- | --- |
| **Watch** or **Listen** | Playback starts after buffering. The cache is temporary. Tap **Keep offline** in the player if you decide to save the item. |
| **Watch and download** or **Listen and download** | Playback starts as the download progresses. Closing the player leaves the transfer running in the background. |
| **Download** | Kava saves the file without starting playback. This also works for batches, playlists and formats that cannot play progressively. |

The yellow slider marks your position. Light green shows buffered data. The percentage below the controls tracks the whole transfer. Assembly and final storage can take time even at 100%. Tap the active item in **Transfers** to return to it after minimizing or closing the player. **To stop data use for that item, close the player and pause its transfer.**

With the screen off or locked, you can keep listening to audio or to a video's soundtrack, with or without saving. Use Android media controls to pause or resume. When you unlock the phone, the picture catches up with playback. A permitted connection is still necessary until the media is available offline. **Close player** stops playback.

In audio mode, Kava prefers an audio-only track and tells you when the source only supplies audio inside a video. MP3 or M4A applies to the final file. When video and audio arrive separately, Kava plays the two tracks together and uses FFmpeg to combine them for storage.

### How caching works

- **Direct tracks.** The player and downloader can share a private cache when the server supports byte ranges. Playback alone uses up to about 96 MiB per track. If you choose to save, Kava reuses the bytes still present. A sudden interruption or a seek into evicted data may trigger another request. Unfinished downloads keep their cache for resumption. Allow space for the cache, assembly and final file.
- **On-demand HLS and DASH.** For compatible streams, Kava plays segments using the selected track when available. Saving offline starts a separate transfer.
- **Live or protected media.** Live broadcasts have no offline option. Protected tracks are unavailable through this workflow.

### If YouTube asks for verification

Even a public video can trigger verification. For a recognized single-video link, Kava shows the thumbnail and, when available, the title and channel. You can open an existing local copy.

- **Play with YouTube** opens the [official embedded player](https://developers.google.com/youtube/player_parameters) in Kava. Tap YouTube's play button and keep the player screen open. The video must allow embedding. Audio-only playback, Kava's mini-player, lock-screen playback and offline saving require direct playback.
- **Retry** requests a new direct analysis. Kava does not repeat the verification request automatically or forward cookies from the YouTube player to yt-dlp.
- **Open in YouTube** opens the original page in the app associated with that link.

Kava may reuse a successful analysis of an individual YouTube video for up to three minutes to avoid duplicate requests. Temporary track addresses stay in memory. Renewing expired access requires fresh addresses.

## Stream between Android and Windows

[Pair the phone](devices.md#pair-your-phone) over the same private network using a one-time QR code or manual entry. Compare the eight characters shown on both screens. Pairing alone grants no media access. Approve streaming for the specific device and direction you want.

- **Play from Windows on your phone.** On the PC, open **My devices → Streaming**, choose the phone and approve the selection. On Android, use **Library → PC only** for shared items without a verified local copy. Tap a thumbnail or title to play. **On this phone** limits the view to local files. **All** combines local files, your saved links and available remote items. Search and media type filters still work.
- **Play from your phone on Windows.** On Android, open **Settings → My PC → Streaming**. Choose **Entire library** and tap **Share** or **Apply**. Saving the selection alone does not start sharing. On Windows, open **Library → Phone only**. Entire-library access includes future eligible files and public links. Exclude individual items or switch to **My selection** for specific titles and playlists. Updating preserves earlier selections.
- **Play a shared page.** With 0.5.4 on both devices, [saved links](devices.md#play-a-saved-link-from-the-other-device) can include eligible public HTTPS pages added on the PC through Kava or its [desktop Chrome panel](chrome.md). The device playing the item uses its own Internet connection and opens the selected player on that page. Private and temporary URLs are excluded. Older versions support file streaming only. If the same page and player are already saved on your phone, look under **All**.

Kava prefers a verified local copy. Streaming alone starts no download and grants no editing, synchronization or direct TV casting rights. Remote items stay out of the local index and backups. To keep a page after the PC goes offline, [send the link](devices.md#send-a-selection) and accept it on the phone. You still need Internet to play it. Send a file for offline playback.

When the connection drops, remote entries, thumbnails and device filters disappear. For remembered pairings, [opening Kava on Windows](devices.md#resume-sharing-when-kava-opens) resumes sharing by default on the saved network. **Settings → My PC → Connection → Automatic reconnection** helps the phone find the PC while Kava is open. After stopping or losing the connection, tap **Share** again to restart sharing from Android. See [change or stop streaming](devices.md#change-or-stop-streaming).

[Remote artwork](devices.md#artwork-and-thumbnails) loads on demand. The Android cache for remembered devices holds up to 512 images and 32 MiB. Kava rechecks permission and image version before reuse. Forgetting the device clears its cached images. Artwork changes leave playback uninterrupted.

## Browse and organize the library

Search with several words, switch between list and grid views and filter by type, favorite, source, format, playlist or folder. **Browse library** groups artists, albums, creators, folders and tags. **Search everywhere** also finds playlists, bookmarks and indexed passages. **Save this view** turns your current filters into a dynamic playlist that follows library changes.

### Jump to a letter

Sort by **Title A–Z** or **Artist A–Z**. Tap or drag along the right edge to jump between initials. The enlarged letter follows your finger. Use the **A–Z** button for a grid of larger targets on a small screen or in landscape. Tap the active tab again to return to the top. **Recent** restores the order in which items were added.

The index follows search and filters in both views. It only shows initials present in the results and disappears when one section remains. Accented letters group with their base letters, the OE ligature sorts under **O**, and numbers and other initials appear under **#**. Kava corrects some text that Android decoded incorrectly, including existing imports, without renaming files or editing their metadata.

### Correct or relink an item

- Use **⋮ → Edit details** to correct what Kava displays. **Origin and details** shows the source, file, quality and playlists.
- **Index status** helps you check access and retry a folder. If a file moved, choose **⋮ → Relink file**. Review the candidate's name, duration and size. These details alone cannot establish that two files are identical. **Duplicates and versions** lets you compare entries before reassigning them.
- If another file replaced an original at the same location, **Find my media** may ask you to compare versions. Kava checks the size and any known content fingerprint. Comparing duplicates and preparing an archive can establish a fingerprint. Routine startup avoids rereading every file. Accept a replacement only if you want it to inherit the previous item's edits and organization.

### Select or move several items

In a list, grid or playlist, press and hold an item until the green check mark appears. Tap other items to add or remove them from the selection. Tap **×** or use Back to cancel.

| Action | Effect |
| --- | --- |
| **Playlist** | Creates a playlist from the selection and leaves the files in place. An item can belong to several playlists. |
| **Folder** | Moves the actual files. Review the proposed paths under `Music/Kava` and `Movies/Kava`, then tap **Move**. For imports, the [Android document provider must support moving](https://developer.android.com/reference/android/provider/DocumentsContract.Document#FLAG_SUPPORTS_MOVE). Grant access to the source and destination folders if prompted. Items still waiting to move stay selected. |
| **More selection actions** | Edit several entries at once or send them to the PC. |

## Find and organize playlists

**All** includes empty playlists and those waiting for missing files. **Audio** and **Videos** show playlists containing only that media type. **Mixed** shows playlists containing both.

Search for a playlist name, title, artist or filename. Search accepts multiple words and ignores case and accents. Tap a playlist showing a matching track to highlight it without starting playback. Returning restores your search, sort, filters and scroll position.

**Recent** puts the latest changes first. Older playlists with unknown dates follow in name order. You can also sort by name, number of items or total duration. **⋮ → Pin to top** keeps pinned playlists ahead of the sort. With **Name A–Z**, the right-hand index and **A–Z** button appear from ten results when unpinned playlists have at least two different initials. After scrolling, tap the magnifying glass in the header to return to search and filters.

- **Add tracks.** Tap **+**. Kava counts and hides items already present. Change filters or search without losing your selection. Confirm at the bottom of the screen, or close the panel to cancel.
- **Play visible results.** In a mixed playlist, select **Audio** or **Videos** to queue only visible, available items in order. The player shows the playlist and queue position. After minimizing it, use the indicator to find the current or paused track. **Return to current item** appears when that item is in the results but off screen.
- **Reorder tracks.** Clear the search and select **All**. Press and drag a track or use the arrows under **Edit**. Manual order takes precedence, including after restoration. **⋮ → Sort by track number** restores numeric order. Kava reads track numbers from metadata first, then from prefixes in titles or filenames. Unnumbered tracks keep their places.

### Prepare a playlist for a trip

Open **Playlists → Playlist tools** and select the playlists to use.

- **My groups** organizes playlists with a name, color and optional image. **Build by duration** helps you fill a specified number of minutes. **Compare and merge** creates a new playlist and keeps both originals.
- **Ready offline?** checks files, links still needing downloads, permissions and free space. You can set a budget in minutes or GB. A shared item counts once. Items with unknown duration or size may fall outside the budget. Kava leaves other files alone.
- **Import or export M3U8** transfers local file references. Check which tracks match and which are missing before importing. When a folder is unavailable, Kava holds the reference for later, even if a file elsewhere has the same name. Exports exclude paths containing access information.
- **Take files with you** includes one copy of each selected file. Run **Check files**, choose a single ZIP or **Split into 1 GiB volumes**, then confirm that you have permission to copy the files. For volumes, choose the parent directory where Kava should create the set.
- On the destination device, open **Import archive**. Select the Kava ZIP or choose the folder containing `kava.parts.json`, `kava.zip.0001` and every subsequent part. Keep the names unchanged and all parts together. Kava checks the descriptor and parts before import. Review matched, missing and incompatible items before proceeding.

## Control playback and revisit a passage

Use **⋮ → Play next** or **Add to queue** to mix audio and video in a single playback queue. The transfer queue runs independently. Minimize the player to change tabs while keeping the moving picture and controls. Tap the mini-player to return at the same position.

Press and hold a queue item, drag it and release on the target row. The list scrolls near the edges. A manual move turns off shuffle and leaves the source playlist intact. Tap **×** to remove an item from the queue. TalkBack offers **Move up** and **Move down** where applicable.

Kava remembers progress on videos and audio tracks of at least ten minutes. In **Settings → On startup**, choose **Transfers**, **Library** or **Resume**. **Restore paused session** brings back the queue, current item, position, repeat and shuffle settings. Kava flags unavailable items. The item menu lets you mark an item finished, hide it from Resume or start over. Playback history is optional.

### Player tools

- **Bookmarks and chapters.** Save a timestamp with a name and note or read chapters from the file. To loop a passage, mark **A**, seek forward and set **B**. Save the passage or leave the loop. **Export notes** creates Markdown or plain text that you can share.
- **Sleep timer.** Choose a duration, the end of the item or the end of the current chapter when available.
- **Speed and skips.** Set playback speed, forward and backward jumps and an optional short rewind when resuming, by category.
- **Volume and transitions.** Use existing ReplayGain values or measure levels locally. Album mode preserves relative levels between tracks. Optional fades lower and raise the volume between compatible items without modifying files.
- **Tracks and subtitles.** Select an available language or attach an SRT or VTT file. For a Windows transcript, export the VTT, copy it to your phone and select it for the matching item. Open **Read and browse text** to jump to a passage. Indexing is optional, including for audio. Manage it in **Settings → Playback → Search subtitles** without deleting media.
- **Share a clip.** Prepare a short or smaller copy. Check its duration, size and boundaries before choosing a receiving app. On battery, the maximum is 45 seconds for video and two minutes for audio. While charging, it is five minutes. You can delete the copy immediately. Kava cleans up copies over 24 hours old, at the next launch if needed. The original stays intact.

### Video, widget and other screens

- **Video gestures.** With Android auto-rotate enabled, turn the phone sideways in the open player to enter full screen. Return to portrait to leave automatic full screen. Spread two fingers to fill the screen, which can crop the edges. Pinch inward to fit the whole picture. Double-tap the left or right side to skip back or forward. Disable these gestures in **Settings → Playback → Video gestures**. The full-screen lock leaves an unlock button visible.
- **Picture-in-picture.** On supported devices, keep the video above other apps. Configure automatic entry under **Settings → Playback**.
- **Google Cast.** Send compatible media to a TV from the current position. Stopping deliberately is silent. Kava reports an unexpected disconnect once. Direct PC-to-TV playback controlled from Android requires separate permission. See the [Cast guide](cast.md).
- **Home screen widget.** Add Kava from the Android home screen and choose its pinned playlist in **Settings → Devices → Kava widget**. The widget requests clipboard access only when you tap **Paste**. You can always hide titles on the widget.
- **Discreet mode.** Enable it in **Settings** to hide titles in notifications and pause playback history for this session. Files and transfer status remain visible.
- **Android Auto.** The experimental catalog offers local audio under **Favorites**, **Playlists** and **Resume**, including courses and podcasts. Each section is limited to 60 entries. Availability depends on the head unit's Android Auto support and how you installed the app.

## Manage files and storage

Kava saves finished audio to `Music/Kava/` and video to `Movies/Kava/`. Android makes these files available to other apps through [MediaStore](https://developer.android.com/training/data-storage/shared/media). Leave room for the working file and the final copy.

| Action | What you keep |
| --- | --- |
| **Forget link** | Keeps the local file when the entry has both a link and a copy. |
| **Remove local copy** | Deletes the Kava copy from the phone and keeps the link. Check that the page still works first. This action is unavailable for an imported original you relinked. |
| **Remove entry** | Leaves the file on your phone. Removes the library entry, playlist memberships, bookmarks and resume position. |
| **Remove from playlist**, **Remove from queue** or **Unlink folder** | Keeps the files on your phone. |
| **Delete file** | Deletes the actual file, including an imported original or a file in a linked folder, then removes it from the library, playlists and queue. This can be permanent. |

For **Library → ⋮ → Delete file**, check the displayed name before confirming. **Cancel** keeps the file and entry. An older read-only import may require you to select the same file again. If you select a different file, the provider refuses [document deletion](https://developer.android.com/training/data-storage/shared/documents-files#delete) or Kava detects a change, the entry stays in the library.

**Settings → Storage → Storage usage** separates imported originals, Kava copies, interrupted transfers and temporary data. Review the largest files and the **Clear cache** details before confirming. Cache cleanup preserves originals, favorites and resumable downloads.

Android uses FFmpeg to assemble downloaded tracks, create audio in the selected format and prepare clips for sharing. The general-purpose [local file converter](conversion.md) and [Chrome panel](chrome.md) are Windows features. See the [full feature guide](features.md) for platform differences.

## Update yt-dlp

**Settings → yt-dlp updates** enables automatic checks by default. When a check is due, Kava looks for the latest official stable yt-dlp release on GitHub at startup. It also schedules a daily Android check, which the system may defer based on battery and connectivity. **Unmetered networks only** applies to updates too.

Tap **Check now** to check manually. Kava verifies the [signed checksum list](https://github.com/yt-dlp/yt-dlp#release-files) using the project's public key bundled in the APK, checks the Python archive's SHA-256 digest and tests its version before activation. A failed update leaves the previous engine in use. If the installed archive is damaged, Kava falls back to the bundled engine. **Restore bundled version** also turns off automatic updates.

This updates yt-dlp alone. Kava, Python, FFmpeg, FFprobe and QuickJS require a new signed APK. **Settings → Versions and compatibility** lists their versions separately.

## Build on Windows

The `android/` module uses Kotlin, Jetpack Compose, Room and Media3. It builds independently of Tauri and reuses the logo, leaf and hibiscus in `src/assets/`. The repository contains the Gradle 8.13 wrapper, Room schemas and tests. Install PowerShell 7, JDK 17, Android SDK Platform 36 and Build Tools 35.0.0. The first build downloads dependencies. Run commands from the repository root.

For a debug build alongside the official app, use the separate `com.kava.mobile.debug` package.

```powershell
.\android\gradlew.bat -p android :app:assembleDebug :app:assembleDebugAndroidTest
```

**Before building an update for an existing distribution, verify that the original signing key is present.** The signing script can generate a personal key on a new machine in `%LOCALAPPDATA%\KavaAndroid\signing\`. A different key cannot update the published app. Keep `Kava.p12`, `password.dpapi` and access to the Windows profile that protects the password private. Copying the DPAPI file alone to another profile is insufficient.

```powershell
pwsh -File .\scripts\build-android.ps1
```

The script accepts `-SdkRoot` and `-JdkRoot`. It checks `ANDROID_HOME` or `ANDROID_SDK_ROOT` and `JAVA_HOME`. SDK fallbacks are `target/kava-android/sdk` and the standard Android SDK location. It runs unit tests and Android Lint, checks 64-bit native libraries, builds both APKs, verifies alignment and signatures and writes APK-only `SHA256SUMS.txt` in `output/android/`. The output is ignored by Git. The script does not publish or install the APKs.

For a new release, update `versionName` and increase `versionCode` in [app/build.gradle](../android/app/build.gradle). For a new bundled engine, update `engineVersion` there and its verified digest in [resources.gradle](../android/app/resources.gradle).

### Runtime components

- The APK bundles [yt-dlp 2026.12.12](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12). Python, FFmpeg, FFprobe and QuickJS come from [youtubedl-android](https://github.com/yausername/youtubedl-android) 0.18.1. The build checks SHA-256 digests. For 64-bit ABIs, it replaces the WebP libraries in the FFmpeg archive with pinned Termux versions. `verifyReleaseApk` checks ELF segments, including those in nested archives, for [16 KiB page support](https://developer.android.com/guide/practices/page-sizes).
- Playback uses [Media3](https://developer.android.com/media/media3/session/background-playback) and a `MediaLibraryService` shared with the automotive catalog. A foreground service and a local Room database support the transfer queue.

### Room migrations

Kava 0.5.4 uses **Room schema 5**. Test upgrades with an existing database and preserve the app's data.

| Schema | First relevant versions | What changed |
| --- | --- | --- |
| 2 | 0.3.0 through 0.4.3 | The migration from schema 1 adds `progressive` with a default of 0 to preserve existing transfers. |
| 3 | 0.4.4 | Adds track numbers, manual ordering, source identities for downloaded playlists and pending file and folder recovery. |
| 4 | 0.4.5 | Adds `pinned` and `modifiedAt` to playlists. A zero timestamp means the old modification date is unknown. |
| 5 | 0.5.0 onward | Preserves existing entries and references while adding saved links, organization fields, rules, followed sources and playback data. |

## Test on an emulator

The 0.5.4 release checks used Android 10 and 16 emulators, including in-place upgrades from 0.5.3. Pairing used a virtual camera. Physical phone and TV behavior remains unverified for this release.

Run the JVM tests and lint from the repository root.

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest :app:lintDebug
```

Use a dedicated disposable emulator for instrumentation. Keep personal devices and any emulator used for manual testing separate. Run the connected test task only when the test emulator is the only available target. Most tests use short synthetic media and a loopback podcast. Optional cases require explicit arguments, fixtures or Internet access.

```powershell
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest
```

For MP4, HLS, DASH, measured audio levels, mixed queues, archive import, automotive tests and 5,000- or 25,000-item libraries, see the [Android test guide](../android/qa/README.md). See [device pairing tests](devices.md#test-device-pairing) for transfers, streaming and QR checks.

### End-to-end smoke tests

Use Node.js, ADB and FFmpeg with `ANDROID_HOME` set. Set `FFMPEG` if you need a custom executable. Install the APK on the dedicated emulator with default settings and a test library. The script stops and restarts Kava, exercises Android sharing, transfers and playback, and deletes the media it generates. Start in a fresh PowerShell session. Replace the example serial with your own and check the displayed emulator name before continuing.

```powershell
$env:ANDROID_SERIAL = 'emulator-5586'
adb -s $env:ANDROID_SERIAL emu avd name
```

For the signed APK, run the following commands.

```powershell
$env:KAVA_RELEASE_TEST = '1'
$env:KAVA_EXTENDED_TEST = '1'
node .\scripts\android-smoke.mjs
```

Without `KAVA_RELEASE_TEST`, the script targets `com.kava.mobile.debug`. Extended checks cover an HTTP error, retry, cancellation during transfer and duplicate detection in a batch.

For the alphabet index and mixed queue, use a dedicated emulator with an empty debug library. Install both the debug APK and the matching instrumentation APK. These checks create 5,000 synthetic entries from two local files, then remove them. They exercise index dragging, accents, favorites, both views, mini-player position and automatic transition from video to audio.

```powershell
Remove-Item Env:KAVA_RELEASE_TEST, Env:KAVA_STREAM_TEST, Env:KAVA_SCREEN_OFF_SECONDS, Env:KAVA_UPGRADE_APK, Env:KAVA_EXTENDED_TEST -ErrorAction SilentlyContinue
try {
    foreach ($test in 'seed', 'index', 'queue') {
        $env:KAVA_LIBRARY_TEST = $test
        node .\scripts\android-smoke.mjs
        if ($LASTEXITCODE) { throw "Library check failed for $test" }
    }
} finally {
    $env:KAVA_LIBRARY_TEST = 'clean'
    node .\scripts\android-smoke.mjs
    Remove-Item Env:KAVA_LIBRARY_TEST
    if ($LASTEXITCODE) { throw 'Library fixture cleanup failed' }
}
```

### Streaming and lock-screen checks

Set `KAVA_STREAM_TEST` to one value at a time, then rerun `node .\scripts\android-smoke.mjs`. For direct streams, the loopback server tracks byte ranges and denies network reads during final file verification.

| Value | Scenario |
| --- | --- |
| `video` | Play and save video. |
| `audio` | Play and save M4A. |
| `promote` | Choose to save an MP3 while already listening. |
| `temporary` | Play without saving. |
| `resume` | Resume an interrupted transfer. |
| `split` | Play separate tracks, then combine them. Requires both debug APKs. |
| `updates` | Exercise engine update checks. Requires GitHub access. |

For `audio`, `video`, `promote` or `temporary`, set `KAVA_SCREEN_OFF_SECONDS=65` on an emulator using swipe unlock without a PIN. The script turns the screen off, measures playback progress and bytes received, then checks pause and resume on the lock screen. Clear the setting before other scenarios.

### In-place upgrade and file recovery

Install an earlier signed release on a dedicated emulator. Use a matching new APK under `output/android/`, choosing universal for x86-64. The smoke test uses `adb install -r` to preserve the existing database and checks the download, resume position and playback.

```powershell
Remove-Item Env:KAVA_STREAM_TEST, Env:KAVA_SCREEN_OFF_SECONDS, Env:KAVA_LIBRARY_TEST, Env:KAVA_EXTENDED_TEST -ErrorAction SilentlyContinue
$env:KAVA_RELEASE_TEST = '1'
$env:KAVA_UPGRADE_APK = (Resolve-Path '.\output\android\Kava-0.5.4-universal.apk').Path
try {
    node .\scripts\android-smoke.mjs
    if ($LASTEXITCODE) { throw 'Upgrade check failed' }
} finally {
    Remove-Item Env:KAVA_UPGRADE_APK, Env:KAVA_RELEASE_TEST
}
```

For a separate recovery test, put synthetic MP3 and MP4 files at the top level and in subfolders of `Music/Kava` and `Movies/Kava`. Record their hashes. Link both folders in the old version, mark a favorite and add more files outside Kava. Update in place and check audio and video filters, artwork, favorites and item counts across two launches. Only on this disposable emulator, uninstall, reinstall and authorize both folders again. Compare the recovered file hashes with the originals. Report the upgrade and reinstall results separately.

### Optional instrumentation cases

Use the [debug instrumentation runner](../android/qa/README.md#prepare-a-test-emulator) with `-e key value` for each argument. Confirm that the intended test actually ran. Missing inputs can cause it to be skipped.

| Argument | Setup and checks |
| --- | --- |
| `kavaLink` | Supply a public sample URL that you have permission to use. |
| `kavaArtwork=yes` | Put `recovery-fixture.mp3` in the debug app's private cache. Use a synthetic 20-second recording of 1,000 to 1,000,000 bytes with an ID3 `PURL` for a public YouTube video whose thumbnail you may use. |
| `kavaUpdate=yes` | In an isolated folder, simulate an older engine, install a real signed archive and check corruption detection. Requires network access. |
| `kavaInstagram=yes` | Run `InstagramLoginTest` in portrait without an Instagram account. The test opens the public login page and checks that both fields accept taps after the logo loads. It reads and enters no credentials. |
| `kavaInstagramRestart=prepare`, then `kavaInstagramRestart=verify` | Run `InstagramSessionTest` twice on the same test emulator, stopping the process between runs to check session reuse. |
| `kavaStoryAudio=yes` | Run `InstagramAudioTest` with the bundled engine and no active Instagram session. Prepare the [offline fixtures](platforms.md#offline-checks) and place `picture.mp4`, `direct.mp4`, `direct.mov`, `silence.mp4` and `sound.m4a` under `files/story-test/` in the debug app. The test uses a simulated response and a dummy session. Check that MediaStore receives MP4s preserving the original tracks and no silent output. |
| `kavaHttps=yes` | Analyze, play and temporarily save the public MDN MP4 and MP3 examples. The test removes its files from private app storage afterward. |
