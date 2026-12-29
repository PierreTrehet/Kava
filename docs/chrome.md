# Kava for Chrome on Windows

Use the **Chrome 1.2.1** panel with [Kava 0.5.4 for Windows x64](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4) and Google Chrome 116 or later. The panel runs on the PC. You can also send a selection to a paired Android phone. The panel and the Android app display French in this release. This guide uses English names for their controls.

Kava for Windows includes the extension. The [Chrome 1.2.1 ZIP](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-Chrome-1.2.1.zip) contains the same panel in `chrome/`, a quick start in `INSTALLATION.txt`, this guide and an optional setup script.

## Connect Chrome to Kava

1. Open the copy of Kava you want to use. Go to **Settings → Transfers → Chrome** and select **Connect**. Kava prepares the connector and panel for your Windows account.
2. Select **Extension folder**. If you prefer to use the ZIP, extract it to a permanent location and use its `chrome` subfolder instead.
3. Open `chrome://extensions` in Chrome, turn on **Developer mode** and select **Load unpacked**. Choose just one folder containing `manifest.json`. Leave the folder in place. Pin Kava from the Extensions menu.
4. Open a web page and click the Kava leaf icon. In **Settings → Transfers → Chrome** on the PC, select **Test**. Check the installation path, the detected and bundled panel versions, and the versions of Kava, yt-dlp, FFmpeg and FFprobe.

**To update**, install Kava using the same installer type as before (EXE or MSI). Select **Connect** again. If you use the ZIP, update its extracted files in place. Reload the extension in `chrome://extensions`. If the folder moved, load the new one and check that Chrome shows version 1.2.1.

## Inspect a page

Click the leaf to inspect the active tab. You can also right-click a video, audio player or link and choose **Add to Kava**. The panel marks the target if Chrome can identify it. Inspecting a page starts no transfer.

- **Installed Chrome apps.** In X, choose Kava from the Extensions menu. If the side panel is unavailable, Kava opens a separate window tied to the source tab. Click again to bring it forward, even if minimized. Closing the Kava window preserves transfer tracking. Closing the source tab closes the linked window.
- **Changing pages.** Switching tabs or navigating suspends discovery. Click the leaf again on the new page. Choose **Refresh** for new results on the same page. Permission to submit a detected item expires after one hour or when Kava restarts.
- **Background operation.** Chrome can start Kava in the background. Open the same transfer queue from the panel, the Windows tray icon or the connected installation’s shortcut. In this mode, closing the Kava window hides it. Closing Chrome leaves accepted transfers running. To stop the engine, right-click the tray icon and choose **Quit Kava**. Kava asks for confirmation if a transfer or conversion is active. Starting Kava normally keeps the usual close behavior.

### Find an embedded player or stream

Kava can analyze recognized links and video posts when the panel opens. For generic players and direct files, check the domain and choose **Analyze**, **Analyze direct links** or **Analyze this page in Kava**. Results distinguish visible players, active tracks, alternative sources and metadata suggestions. Players that use the same file share a row with their player numbers. New sources can appear automatically during the first 30 seconds.

If a player is missing, expand **Players and streams in this tab** and select **Detect during playback**. Start the media. For 30 seconds, Kava checks this document’s loading information for files and manifests, groups recognizable variants and skips known fragments. **Stop**, closing the panel or leaving the page ends the search.

To inspect a player embedded from another site or include an extra domain, select the button naming that domain. You can decline and keep the other results. Kava releases any access it requested for an external player after the last inspection of that domain. Existing permissions stay in place. If you close the panel while Chrome is asking, the connector waits only for the response so it can revoke a late grant.

When a page numbers HTML5 players by position, Kava checks the source again before preview, playback and copying. A uniquely identifiable source follows the player if it moves. If it disappears or becomes ambiguous, refresh the panel or use **Repair link** in the library. A server can change content at the same URL without Kava detecting it.

Temporary player URLs stay in the tab. If the order on the PC differs, choose **Analyze this page in Kava**, compare titles and muted previews, then select the right track. For an uncertain match, open the media on its own or save the whole page. Under **Players and streams in this tab**, choose **Keep page in library** or, for a public HTTPS page, **Keep page on PC and offer it to my phone**.

Kava identifies supported HLS and DASH manifests, live streams and protected sources. Checks on HLS variants have limits on size, duration and count. A live stream, protected source or incomplete manifest can prevent a download.

### Select videos from an X thread

1. Open the replies you want to include. Right-click an identifiable player or link and choose **Add to Kava** to mark the target post.
2. Choose **This post**, **Same author**, **Loaded thread** or **All detected**. Suggestions are marked separately. The author filter leaves out uncertain matches. Refresh after expanding replies.
3. Select **Browse thread** to scroll through posts. Kava retains posts as the site removes them from the page. **Stop** leaves the page at its current position. At the end of an automatic scan, Kava tries to restore your original position. Scanning stops after 100 scrolls, 300 distinct links or several visits to the bottom.
4. Select videos individually, including multiple numbered videos in one post. **Muted preview** asks the PC for a short clip beside the title. Only one preview plays at a time. Closing it returns you to the same position. Hovering loads no video and previewing adds nothing to the library.
5. Search by title or author, or filter for videos up to one minute long, items with sound, unavailable items or your selection. **Select visible** counts earlier choices hidden by filters toward the 50-item limit. Use Tab to move, Space to toggle a checkbox and the arrow keys to change menu options.

### Select Instagram stories

Open a story or a highlight. Kava checks only the current story or collection, even if it begins with a photo. It can inspect up to 100 entries per collection. Photos and videos flagged as having no usable sound are excluded from transfers. Each selected video gets its own transfer.

Refresh after changing stories or collections. If Instagram needs a new sign-in, choose **Connect Instagram**, sign in through Kava on Windows, then choose **Resume selection**. Kava checks the IDs of the videos still available. A new story never replaces a missing selection.

## Review quality and destination

Select an item by clicking its title, artwork or checkbox. The two group menus apply to visible rows. Individual menus override the settings per item. Open the summary above **Send to Kava** to see hidden selections, manual choices, exceptions and known or missing sizes.

- **Format and quality.** Automatic format favors video when available and MP3 for audio-only sources. A 720p target with a 360p source means the available track is 360p. The only available track may exceed the target. Unknown values remain unconfirmed. Kava shows available languages and missing audio when detected. A language entry such as **Spanish (es)** keeps the exact track code.
- **Destination.** Choose a PC profile, fallback rule, playlist and separate video or audio folders. A profile fills in the settings. With **Let me choose**, an unavailable target needs a new choice before sending. The original-audio profile needs a separate audio track. **Apply** saves the choices without starting a transfer. **Cancel** keeps the previous choices.
- **Files and playlists.** Folders determine where files go. Playlists organize the library. A mixed batch can use two folders. The PC also checks space for temporary files and assembly. If space is low, reduce quality or change the folder.
- **Existing copies.** Play your copy, add it to a playlist or choose **Another version**. Select the playlist first to file an existing copy. A missing file alone does not block a new transfer.

**Paste or import a list** accepts one public URL per line or a text file up to 1 MiB. Review duplicates, invalid lines and excluded private or temporary links. Kava rejects loopback and internal addresses and URLs containing access parameters. Analyze and confirm each group of up to 50 links separately. You can copy errors by line number without including the addresses.

## Choose an action and send

| Action | What happens when you select **Send to Kava** |
| --- | --- |
| **Download** | Windows adds each item to **Transfers**. The receipt distinguishes pending, completed, existing and interrupted items. **View these transfers** opens just this batch. After Kava verifies the final file, transfer details can show the requested quality, chosen track, actual quality, bitrate and audio, even after a restart. A temporary file or 100% progress alone does not mean the job finished. |
| **Add to library** | Windows saves the stable page and permitted metadata. Choose a playlist now, then stream or save an offline copy later if the source allows it. A saved page can outlive its stream. |
| **Add to my mobile list** | Windows saves the links and prepares an offer for a paired phone. If needed, pair the phone in **Settings → My devices**, then assign the offer under **My devices → Exchanges**. The phone chooses links, available completed copies or both. An unassigned offer still needs a recipient after pairing. |

### Play a link on the PC or phone

Open the saved entry in the Windows library. Kava resolves tracks at playback time and can synchronize separate audio and video tracks from compatible on-demand sources. The playback buffer is temporary. You can reopen existing entries after upgrading.

With Kava 0.5.4 on both devices and [**Streaming → Entire library**](https://github.com/PierreTrehet/Kava/blob/v0.5.4/docs/devices.md#play-a-saved-link-from-the-other-device) approved for the phone, compatible links saved to the PC also appear under **Library → PC only** on Android. Keep the PC connected. The phone plays the media over its own Internet connection. To keep the link on Android after disconnecting, send it and accept it on the phone.

After downloading an item on the PC, switch to **Add to my mobile list** or **Add to library**, select the item again and confirm. In **Download**, an already submitted version stays disabled. Once the copy is available, choose **Another version** to change quality or language. Audio and video choices remain independent.

### Track a batch

The extension’s background worker submits the batch and keeps the receipt even if you close the panel while the PC responds. Reopen the panel in the same Chrome window to check before resending. The window retains the last six receipt IDs, action types and counts until you close it. Windows keeps up to 24 receipts and continues accepted work.

For an Android offer, check **My devices → Exchanges** on the PC, including after Chrome closes. A receipt shows waiting, accepted, received or declined. Only the phone confirms receipt. **1 of 3** means it confirmed one item. On Android, row numbers distinguish identical titles. Receiving one item from a two-item offer through its row menu closes the original offer after that item arrives. Send the remaining item separately.

You can revoke a pending or accepted offer. Removing, replacing or hiding a page on the PC cancels its active offer. Select the items again to renew it. After a restart, [open the Kava desktop window to resume sharing](https://github.com/PierreTrehet/Kava/blob/v0.5.4/docs/devices.md#resume-sharing-when-kava-opens). A background launch from Chrome waits for that window.

## Permissions and privacy

Use only media you have permission to access and save. Site policies, access rights, location, network conditions and changes to the source can affect playback or downloads even after successful analysis.

The panel uses temporary access to the selected tab and optional permissions for specific domains. It inspects the document you clicked and does not monitor general browser traffic. If the page changes while the panel opens, click the leaf again. If a player switches sources, check the new result before selecting it.

The Windows engine receives links through [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Kava does not import Chrome cookies. Sign in separately in Kava when required. The panel receives destination names and temporary IDs. Private file paths stay on the PC.

Public thumbnails come from recognized HTTPS image servers without credentials or a page referrer. For Instagram, Windows keeps temporary URLs on the PC and may send a JPEG, PNG or WebP thumbnail up to 512 KiB. Missing images use an icon. Video previews are generated in memory without an audio track.

## Troubleshoot the connection

| Symptom | What to do |
| --- | --- |
| Connector missing | Select **Connect** in your preferred Windows installation. |
| Chrome points to another copy of Kava | Check the path, then select **Connect this copy**. Kava backs up the previous connection. Quit the previous copy from its tray icon if necessary, then select **Retry** in Chrome. |
| Another connector is registered | Check which installation owns it. Kava leaves that registration untouched. |
| Panel undetected | Load or reload the panel, click the leaf on a web page and test again. Kava checks recent contact without reading your Chrome profile. |
| Versions differ or features are limited | Follow the update steps under [Connect Chrome to Kava](#connect-chrome-to-kava). |
| Transfer engine incomplete | Check the tools under **Maintenance**. Engine and app updates are separate. |

In the panel settings, open **Versions and diagnostics** for versions, the affected step and a possible cause. You can copy the report. It excludes URLs, personal paths and identifiers.

### Optional PowerShell setup

Use this only if you need to register the connector manually. Quit Kava, extract the full ZIP to a permanent folder and open PowerShell 7 in the folder containing `chrome` and `scripts`. If Windows restricts scripts, use **Connect** in Kava. Run just the command for your installation.

For the per-user EXE installation, run

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:LOCALAPPDATA\Kava\Kava.exe"
```

For an MSI installation under Program Files, run

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:ProgramFiles\Kava\Kava.exe"
```

If necessary, use the actual path to `Kava.exe` from the shortcut properties. Load the extracted `chrome` folder in `chrome://extensions`. If you move Kava, register its new path.

### Disconnect before removing or moving Kava

Wait for transfers to finish. Select **Settings → Transfers → Chrome → Disconnect** and confirm. Kava restores the previous connection if it belongs to the same connector and its executable still exists. For a manual installation, quit Kava and run `.\scripts\connect-chrome.ps1 -Disconnect`.

The connection applies to the current Windows user, the registration at `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop` and the files under `%LOCALAPPDATA%\Kava\Chrome`. Media folders, the library and the Chrome profile stay intact. Remove the panel separately in `chrome://extensions`. The Windows uninstaller does not disconnect it for you.

## Test from a source checkout

These checks require the source repository, its dependencies and the Windows runtime tools. Run them from the repository root. The ZIP alone contains the installation kit.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml chrome::
cargo test --locked --manifest-path src-tauri/Cargo.toml online::
cargo build --locked --manifest-path src-tauri/Cargo.toml
node --test scripts/chrome-host.test.mjs scripts/chrome-selection.test.mjs
node scripts/chrome-connector.mjs
node scripts/chrome-settings.mjs
node scripts/chrome-smoke.mjs
node scripts/chrome-app.mjs
npm.cmd run test:chrome
```

- **Packaged panel.** `npm.cmd run test:chrome` builds the ZIP, compares files with source and loads the extracted panel in an isolated Chromium profile. It checks the extension ID, actions and absence of persistent site access at installation. It runs simulated and isolated native tests using copies of the extracted panel directed at the test host.
- **Connector and settings.** The PowerShell test substitutes files for registry operations. The settings test uses a simulated Tauri bridge and all ten desktop languages.
- **Browser.** `node scripts/chrome-smoke.mjs` uses Playwright, a temporary Chromium profile, synthetic pages and simulated engine responses. It covers keyboard controls, widths from 320 to 600 px, external frames, stopping observation, X, Instagram, profiles, filtered selections, receipts and batches of 50 then 4 links. Add `--workflows` for protocol 2 or `--transitions` for navigation, permission loss, source changes and closing or reopening the panel during submission. The close test requires Chrome’s [side panel close API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel#method-close). The shipped panel works without that method.
- **Accessibility.** Add `--accessibility` to check Chromium’s accessibility tree, focus order, keyboard selection of same-title videos, per-item quality, returning to the panel, a 320 px width and enlarged text. This check simulates mobile delivery.
- **Isolated native host.** Add `--native-isolated` to start a debug copy of Kava in a fresh directory under `target/livraisons/test-chrome-natif/`. The test talks to the executable over standard input and output without changing Chrome registration. It requires FFmpeg, FFprobe and yt-dlp in `src-tauri/resources/bin/win-x64/`. Local fixtures cover MP4, MP3, HLS, DASH, receipts, choosing the second item, destinations, muted previews, persistence after restart and receiving the last file after closing the browser.
- **Registered host.** Reserve `--native` for a dedicated Windows test profile with a registered debug build. Set `KAVA_TEST_DATA_DIR` and `WEBVIEW2_USER_DATA_FOLDER` to isolated absolute directories and `KAVA_CHROME_TEST_CLIP` to an authorized short MP4 with sound. Add `--cold` for a fresh profile and cold start. Quit the test copy from the tray afterward. Release builds reject loopback addresses.
- **Android delivery.** Run the [pairing test](https://github.com/PierreTrehet/Kava/blob/v0.5.4/docs/devices.md#test-device-pairing) with `-Chrome` on a dedicated emulator. The first offer starts in Chromium, passes through the Windows engine and checks the phone’s receipt after an interrupted and resumed copy. The test uses standard input without changing the user’s browser registration.
