# Kava feature guide

[Get started](getting-started.md) · [Windows and Android 0.5.4](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4) · [Chrome 1.2.1](chrome.md)

**What happens when you press play?** A file on this device plays locally. A file on a paired device streams over your private network while the other device is available. A saved link opens the original service on demand through Kava's player. It needs internet access and a source that still works. Keeping a compatible item offline adds a file to its existing library entry.

**What gets shared?** Pairing alone grants access to nothing. Approve the whole library or pick titles and playlists per device. Whole-library streaming includes future compatible files and public HTTPS links. You can exclude items, change the selection, or revoke access. [How sharing works](devices.md#stream-from-the-other-device)

The 80 entries below retain their original feature numbers for reference. **Both** means Windows and Android. Chrome runs on a Windows PC with Kava installed. Some actions start in the panel and finish in the app. The last four entries are experimental.

[Browser](#browser) · [Transfers](#transfers) · [Library](#library) · [Playback](#playback) · [Windows](#windows) · [Android](#android) · [Devices](#devices) · [Storage](#storage) · [Tools](#tools) · [Experiments](#experiments)

## Browser

[Set up the extension](chrome.md) · [Check a source](platforms.md) · [Send to Android](devices.md#send-a-selection)

| ID | Where | What you can do |
| --- | --- | --- |
| 01 | Windows + Chrome | **Connect the panel**. Select the Windows installation in Settings → Transfers → Chrome. Load the extension once, open it on a page, then test the connection, versions and tools. A panel that has been idle may need to be opened again. |
| 02 | Windows + Chrome | **Choose posts on X**. Limit the scan to a post, its author, the loaded thread or all detected items. Pick a second video from the same post without selecting the first. Scrolling further requires your input. Installed X windows can open a separate panel. |
| 03 | Chrome | **Filter a long selection**. Search by title or filter results. The panel keeps individual quality choices and counts selected rows hidden by filters. Submit up to 50 items at once. |
| 73 | Chrome + Windows | **Identify an embedded player**. Right-click a link or media element to send it to Kava. Separate players, quality variants and suggestions remain distinct. Kava also checks for late additions. Keep the page itself if a player cannot be isolated. |
| 74 | Chrome + Windows | **Inspect the selected tab**. Start a 30-second scan, then play the media. Access to external frames is optional and separate. The scanner ignores individual fragments. Stop manually, switch tabs or navigate away to end the scan. |
| 71 | Windows + Chrome | **Preview one result**. Choose a muted preview on a supported row. Thumbnails may load as you scroll. The video waits for your click and leaves the transfer queue and library untouched. |
| 65 | Windows + Chrome | **Reconnect Instagram**. Open the sign-in window in Kava and return to the refreshed panel. Previously selected stories stay checked only if they still exist. This is separate from reconnecting Chrome to Windows. |
| 07 | Windows + Chrome | **Follow the last batch**. Use the receipt to find each item in the Windows transfer list. Accepted work continues if you close Chrome. A file counts as complete only after Kava checks it. |
| 80 | Both + Chrome | **Prepare a phone delivery**. Queue items in Chrome even when the phone is away. Windows holds the offer. Android can accept a public link, an available verified copy or both, including just part of a batch. The panel distinguishes pending and confirmed receipts. Find the offer again in My devices on Windows. |

## Transfers

[Online sources and limits](platforms.md) · [Instagram stories](platforms.md#instagram-stories) · [Playback on Android](android.md)

| ID | Where | What you can do |
| --- | --- | --- |
| 08 | Both + Chrome | **Keep a link**. Save the stable page and chosen media to your library. Kava requests a fresh stream at play time. Add an offline copy later without losing favorites, playlists or progress. |
| 05 | Both + Chrome | **Reuse an existing copy**. Play or file the existing copy even after clearing transfer history. Request another version explicitly. Two videos in the same post and an audio edition are separate choices. |
| 04 | Both + Chrome | **Check the actual quality**. Compare the target with the advertised track and the verified output. A resolution change, silent track or unknown value remains visible in the batch summary. |
| 06 | Both + Chrome | **Choose a destination**. Set the folder and playlist before confirming. Windows supports separate audio and video destinations in one batch. Android handles one type per batch. Chrome uses names and temporary identifiers. |
| 09 | Both + Chrome | **Save transfer presets**. Name a format, quality, destination and fallback rule. Correct incompatible options before submitting. Chrome reuses the PC's presets. |
| 10 | Both + Chrome | **Plan disk space**. See known sizes, estimates, unknown items and working space. Lower the quality or change storage locations if needed. |
| 11 | Both | **Retry at another quality**. Retry with the same settings or reanalyze a failed item to select another track. Keep the destination and completed items. Resolve ambiguous matches before continuing. |
| 12 | Both | **Prioritize a transfer**. Move a pending item forward for the next available slot. File assembly and the order of your playback queue stay independent. |
| 13 | Both | **Schedule downloads**. Choose a time window, a speed limit on Windows, or charging and network requirements on Android. The waiting state explains what is missing. Android may delay background work. |
| 14 | Both | **Refresh a collection**. Compare the source with your playlist and pick new items. Renaming the playlist keeps its source. Removed source entries and your manual order are preserved locally. |
| 15 | Both | **Follow podcasts and channels**. Review new episodes from a supported feed or channel. Turn on periodic checks and capped automatic downloads independently. A failed refresh keeps the existing list. |
| 16 | Both | **Fix batches**. Paste links or import a text file. Correct invalid, duplicate or failed rows and confirm up to 50 per group. Export a report without exposing the URLs. |
| 75 | Both + Chrome | **Play HLS and DASH streams**. Select from available languages, tracks and qualities. Offline use depends on the on-demand source. Live streams cannot be saved through this action. Detected protection blocks the operation. |

## Library

| ID | Where | What you can do |
| --- | --- | --- |
| 17 | Both | **Pick a start screen**. Start in Transfers or return to your session, unplayed additions and pinned lists. Opening Kava normally keeps audio paused. |
| 18 | Both | **Search across the app**. Find a title, artist, playlist, folder or transfer. On Windows, Ctrl+K opens global search and Ctrl+F searches the current view. Playlist results focus the matching row without starting playback. |
| 19 | Both | **Browse artists, albums and creators**. Distinguish performer credits from the account that published a track. Albums use disc and track numbers. Use the alphabet index to jump to an initial. |
| 20 | Both | **Correct titles and artwork**. Preview individual or batch edits to titles, artists and covers. Restore the original values at any time. Corrections stay in your library and leave source files intact. |
| 21 | Both | **Tag items**. Combine tags with filters and playlist rules. A rename follows the tag everywhere. Removing a tag keeps folders and playlists intact. |
| 22 | Both | **Compare duplicates and editions**. Check paths, file sizes, versions and playlist membership. A fingerprint can confirm identical bytes. Merge classifications before deciding whether to remove a file. |
| 23 | Both | **Relink missing files**. Restore folder access or compare possible replacements by duration, size and location. A shared name alone is inconclusive. |
| 24 | Both | **Inspect an item's origin**. See where it came from, when you added it, its format, file and playlists. Windows also shows linked conversions. Forget a source page while retaining its file. |
| 25 | Windows | **File a track in several playlists**. Choose several lists without moving a file. Removing a track from one list keeps it in every other list. Android also supports multiple memberships. |
| 26 | Both | **Turn a search into a smart playlist**. Save filtered results as a view that updates with your library. Make a fixed copy for manual additions and ordering. The current playback queue keeps its order. |
| 27 | Windows | **Save a manual order**. Reorder a full playlist using the handle or keyboard and restore source or track order when available. Temporary sorting is independent. Android provides drag handles and arrows. |
| 28 | Both | **Save the playback queue**. Save everything, the remaining items or a selection as a playlist. Audio and video keep their order. Review any entries Kava could not save. Later queue edits leave the playlist alone. |
| 29 | Both | **Group playlists**. Use a cover, color and description to group lists by project or mood. Move lists between groups. Deleting a group preserves the lists and folders. |
| 30 | Both | **Build a timed queue**. Choose a duration and filters. Review the total, remaining time and items excluded for missing durations. Save the result as a playlist. |
| 31 | Both | **Exchange M3U8 playlists**. Import or export local file references. Review missing and ambiguous matches. Paths with private identifiers are excluded. Use link analysis for HLS streams. |
| 32 | Both | **Compare two playlists**. Inspect overlap and differences, then create a third list. Keep the first list's order or alternate the two, with one entry per reference. |
| 72 | Both | **Browse a large library**. Open the local index first. Check folder status and refresh one folder at a time. Initial scans depend on storage speed, permissions and file count. |
| 79 | Both | **Repair a saved link**. Compare the replacement source before applying it. Keep playlist membership and progress. Removing an offline copy, forgetting the source and deleting the entry are separate actions. Removing a managed copy preserves imported originals. |

## Playback

| ID | Where | What you can do |
| --- | --- | --- |
| 33 | Both | **Restore a session**. Reopen the queue paused at the saved position. Check upcoming items and playback mode. Missing files are flagged and temporary addresses are discarded. |
| 34 | Both | **Find a passage**. Name a bookmark or browse chapters embedded in a file. Search by heading and jump back independently of the last playback position. |
| 35 | Both | **Set a sleep timer**. Stop in 15, 30 or 45 minutes, at the end of the item or at the next chapter boundary when available. Extend from the small player. Transfers continue. Restarting clears the timer. |
| 36 | Both | **Manage progress**. Mark an item complete, restart it, or hide it from the resume list while keeping your place. Pause or clear optional local history. |
| 37 | Both | **Set preferences for speech**. Adjust speed, jumps and the short rewind after a pause by category. Switch back to music or video with its own settings. |
| 38 | Both | **Balance volume**. Apply track or album gain using available ReplayGain tags or an optional local analysis. Peak limiting and gain operate during playback. Files stay intact. |
| 40 | Both | **Repeat a passage**. Mark A and B, name the loop and exit it to return to the previous repeat mode. |
| 41 | Both | **Load subtitles**. Find a neighboring SRT or VTT file or pick one yourself. Adjust timing, size and contrast. Remove an external track independently of embedded subtitles. |
| 42 | Both | **Remember track languages**. Prefer a language across episodes even if track numbers change. Check the fallback when that language is missing. Download settings are separate. |
| 43 | Both | **Preview a seek**. Hover on Windows or hold the timeline on Android to check the time and chapter. Request a thumbnail for a local video. Canceling leaves the playhead where it was. |
| 44 | Both | **Keep an excerpt**. Review both endpoints and save them as a bookmark. Windows can export a new file with a fast keyframe cut or a more precise re-encode. |
| 62 | Both | **Search existing subtitles**. Enable local indexing of text subtitles, search a word, read the surrounding lines and jump to the timestamp. Check track and language where known. Clearing the index keeps your files. |

## Windows

[Conversion guide](conversion.md) · [Windows setup](getting-started.md#windows) · [Storage and recovery](windows-packaging.md#data-and-recovery)

| ID | Where | What you can do |
| --- | --- | --- |
| 61 | Windows | **Stream from a saved page**. Kava can combine separate compatible video and audio tracks as you play. Direct files use up to 32 MiB of buffer per track. Reuse requires the same verifiable version without conversion. Closing playback lets a requested download continue. |
| 45 | Windows | **Convert a batch**. Select library files, apply a preset and review names, sizes and incompatibilities. Start the compatible rows. Retry one failure without recreating completed outputs. |
| 46 | Windows | **Aim for a file size**. Choose a maximum per file. Kava estimates the bitrate and resolution from duration, then measures the output and flags any overshoot before sharing. |
| 47 | Windows | **Drag files from Explorer**. Drop files or folders onto Kava. Play temporarily, import or convert. Review existing entries or cancel to leave the library unchanged. |
| 48 | Windows | **Control playback from the desktop**. Set global shortcuts and resolve conflicts. When the tray icon is available, its menu separates playback from transfer commands. |

## Android

[Android guide](android.md) · [Recover a library](android.md#back-up-and-restore-your-library)

| ID | Where | What you can do |
| --- | --- | --- |
| 49 | Android | **Customize touch controls**. Double-tap either side to skip back or forward. Lock and unlock controls in full screen. Turn gestures off if you prefer. |
| 50 | Android | **Keep a video in view**. Move between sections with the in-app player. Use picture-in-picture on compatible phones when leaving the app, then return at the same position. |
| 51 | Android | **Use the home-screen widget**. Resume playback, choose a pinned list or paste a link. The widget reads the clipboard on request. Discreet mode hides the title. |
| 54 | Android | **Share a smaller copy**. Send the original or prepare a temporary excerpt. Check duration and size first. On battery the limits are 45 seconds of video or two minutes of audio. Plugging in raises the limit to five minutes. |

## Devices

[Pair your phone](devices.md#pair-your-phone) · [Automatically resume sharing](devices.md#resume-sharing-when-kava-opens) · [Google Cast](cast.md)

| ID | Where | What you can do |
| --- | --- | --- |
| 59 | Both | **Pair and send over Wi-Fi**. Check the private Wi-Fi or Ethernet connection. Scan the single-use QR code within two minutes and compare all eight characters. Choose a transfer and check available space. A completed, verified copy works with the PC switched off. |
| 78 | Both | **Stream in either direction**. Share all eligible files and links, or select titles and playlists. Filter your library by the other device. Artwork can be reused after access checks. A saved public link needs internet on the device playing it. Request a separate copy to keep a file offline. |
| 76 | Both | **Browse a PC catalog**. Share specific collections for browsing on Android. Check availability before copying. The last dated catalog remains available offline. Live streaming entries disappear on disconnect. |
| 77 | Both | **Sync selected playlists and favorites**. Start read-only. Enable two-way edits on each side. Compare conflicting orders and keep a separate version. Tracking pauses for entries that share one copy. Allowed links can still arrive when the offline budget is full. |
| 60 | Both | **Hand off a queue**. Enable progress tracking and compare positions by time, including a rewind. Offer the current queue and check that playback starts before stopping the first player. In shuffle mode Android offers the current item and the actual upcoming order. |
| 56 | Both | **Play on a TV**. Choose a compatible local file and use Chrome to control playback from Windows. Android can control its own queue or return to the phone. Sending PC video directly to a TV under phone control needs a separate grant. Formats depend on the receiver. |

## Storage

| ID | Where | What you can do |
| --- | --- | --- |
| 53 | Both | **Review disk usage**. Sort by size and check what cleanup will affect. Originals, favorites and reusable transfer fragments are protected. |
| 55 | Both | **Check a playlist before a trip**. Set a time or space budget for one or more lists. Shared files count once. Review missing access and unknown sizes before leaving. |
| 57 | Both | **Back up your library**. Save organization, favorites, positions, bookmarks and rules. Review what can be restored. After reinstalling Android, reconnect the folders. Media bytes and account sessions stay outside the backup. |
| 58 | Both | **Take playlists with their files**. Export one ZIP or a set of 1 GiB volumes. Windows can also create a folder. Import the whole volume folder and review the preview. A file shared by two lists needs only one copy. |

## Tools

| ID | Where | What you can do |
| --- | --- | --- |
| 66 | Both + Chrome | **Distinguish files from collections**. Transfers track file delivery. The playback queue controls what plays next. A folder places a file on disk. A playlist groups library entries. |
| 67 | Both + Chrome | **Navigate with accessible controls**. Chrome numbers same-title videos, offers keyboard access to selection errors and announces counts. On Android, tap a settings row or its switch. |
| 68 | Both + Chrome | **Diagnose a failure**. Check the failed step and suggested next action. An uncertain source rejection stays marked as uncertain. Review redacted diagnostics before copying them. Kava does not send them automatically. |
| 69 | Both | **Use discreet mode**. Hide playback details and suspend optional history for this session. Saved files and the records required for current transfers remain available. |
| 70 | Both + Chrome | **Check compatibility**. Check app, engine and panel versions in Settings. Android identifies the appropriate APK. Its bundled tools update with Kava, except for yt-dlp, which has its own update check. |

## Experiments

| ID | Where | What you can do |
| --- | --- | --- |
| 39 | Both | **Music transitions**. Favor continuity within a compatible album or use a sequential fade for other music. Volume drops and rises without overlapping two players. Timing depends on the file, decoder and availability of the next track. Speech and video are excluded. |
| 52 | Android | **Android Auto audio catalog**. Browse up to 60 local entries each in favorites, playlists and resume. Video and transfers stay out of the car interface. Availability depends on the vehicle, phone and installation method. This is an experimental integration without automotive certification. |
| 63 | Both | **Transcribe locally on Windows**. Install the optional engine and model, select a local track and language, review the estimate, and correct or discard the text. Export VTT for Android. The phone can read this file. Transcription runs on the PC. |
| 64 | Both | **Export viewing notes**. Save timestamped notes and bookmarks as Markdown or plain text. Include the public source only if wanted. Open the result in your own notes app. Nothing is sent automatically. |

## Practical limits

- **Source identity.** Kava follows normalized media addresses and supported public identifiers when a page reorders players. It asks again if the player is missing or ambiguous. It cannot infer a video replacement from the page alone when every identifier and address remains unchanged.
- **Moving files.** Use device transfer or a portable playlist to move media. Keep `kava.parts.json` and every numbered part, starting with `kava.zip.0001`, in one folder. Kava checks sizes and hashes before importing. Replace a missing or damaged part from the source. [Convert files first](conversion.md) to reduce their size.
- **Changed files.** Windows compares known sizes and dates. Refresh a folder after editing an imported file. On Android a previously calculated fingerprint can reveal a same-size change. A first check cannot recover a previous version.
- **Sharing.** Device pairing uses HTTPS. Cast can use unencrypted HTTP on a private network. Use a trusted network and TV. After access ends, the receiver can still play buffered data.
- **Speech recognition.** Windows checks the downloads for [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and the [multilingual Base model](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base.bin). Review names, numbers and changes of language. Kava does not automatically share personal notes or subtitles.
- **Use rights.** Only play, copy and share material you have permission to use. Recognition of a URL does not guarantee playback, availability or a downloadable stream.

[Architecture](architecture.md) · [Windows builds](windows-packaging.md) · [Android builds](android.md#build-on-windows) · [Project checks](../AGENTS.md)
