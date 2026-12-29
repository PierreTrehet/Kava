# Share media between Windows and Android

Kava 0.5.4 connects your PC and phone directly over a private network. The PC can use Ethernet while the phone uses Wi-Fi. Pairing and sharing local files work without a Kava account or Internet access. Online sources still need an Internet connection.

The Android app and the optional Chrome panel display French in this release. This guide uses English names for their controls.

**Pairing alone shares nothing.** Choose what each device can do after you pair it.

| What you want to do | Where to start |
| --- | --- |
| Play files or saved links from the other device without adding them to your library | [Streaming](#stream-from-the-other-device) |
| Keep a file or link on the receiving device | [Send a selection](#send-a-selection) |
| Let a phone browse and copy selected items from the PC over time | [Access](#choose-what-a-phone-can-access) |
| Share playlist changes, favorites or resume points | [Sync](#sync-playlists-and-resume-points) |
| Choose a TV or use the phone as a remote | [Google Cast](cast.md) |

## Pair your phone

1. On Windows, open **Settings → My devices**. Check the proposed address. Kava favors Wi-Fi or Ethernet on the private network. An address marked **Virtual network** may be unreachable from the phone. Choose **Enable sharing and show QR code** or, if sharing is active, **Show QR code**.
2. On Android, open **Settings → My PC → Connection**. Give the phone a recognizable name and choose whether to remember the pairing. Select **Scan the PC’s QR code** and use Kava’s scanner. Each invitation works for one device and expires after two minutes.
3. Check the phone’s name and compare all eight characters on both screens, including letters. Only if they match, confirm on the phone and choose **Codes match, allow** on the PC. Decline if unsure. The initial catalog is empty.
4. Generate a new QR code for each additional phone. Check the selected phone in **Send**, **Streaming**, **Access** and **Exchanges** before confirming a change.

**Without a camera**, select **Enter codes without a camera** under the QR code and on Android. Enter the address and port, the 24-character fingerprint and the eight-digit one-time code. Choose **Check codes**, then compare the new code on both screens as in step 3. Renew an expired invitation and start again.

**Keep the QR code and all codes private.** If another scanner displays text beginning with `KAVA1`, that text contains the invitation. Use the scanner inside Kava. The apps communicate over HTTPS. Android verifies the PC certificate using the QR code or typed fingerprint and saves the full fingerprint for reconnection. Windows protects the PC’s private key. Android uses the phone’s keystore to protect saved pairing credentials.

## Resume sharing when Kava opens

With at least one remembered phone, **Start sharing when Kava opens** is on by default under **Settings → My devices → Devices** on Windows. Open Kava on both devices. On Android, enable **Automatic reconnection** to find the PC. Your selections, permissions and exclusions remain in place. You do not need another QR code.

- Opening the main Windows window restores sharing. If Chrome starts Kava in the background, sharing waits until you open that window. Temporary pairings alone do not trigger startup.
- To leave this session running and start manually next time, clear the checkbox. **Stop** in Kava or the Windows tray ends the session and clears the checkbox. Select it again to restore automatic startup.
- If Wi-Fi connects later, Kava waits for the remembered network. A new address on the same network adapter can be picked up automatically. On the first launch after upgrading from 0.5.3, Kava favors a Windows-recognized Wi-Fi or Ethernet network with a private IPv4 address. If you change networks or use a virtual interface, choose the network yourself and select **Enable local sharing**.

## Stream from the other device

Install Kava 0.5.4 on both devices. Keep the apps connected on the same private network with PC sharing active. Upgrading preserves remembered pairings and existing sharing choices.

For a new share, **Entire library** is preselected. Once you approve it for that device, it includes available local audio and video files and compatible public links, including future additions. Uncheck items to exclude them. Unfinished transfers, inaccessible files and items from the other device are excluded. Choose **My selection** to share specific items or playlists instead.

| Where the media lives | On the sharing device | On the receiving device |
| --- | --- | --- |
| Windows | In **My devices → Streaming**, select the phone and scope, then **Allow streaming** or **Update streaming**. **Play without copying** under **Send** carries over your selection. | On Android, open **Library → PC only** and tap an item. |
| Android | In **Settings → My PC → Streaming**, select the scope and tap **Share** or **Apply**. **Save** alone remembers the selection without sharing it. | On Windows, open **Library → Phone only** and select **Play**. |

**All** combines your library and remote items. **On this phone** and **On this PC** limit results to local files. Search and audio or video filters work with location filters. Location filters disappear when the connection drops.

Kava prefers a verified local copy, even after a one-time transfer. A matching name alone cannot hide a different file. A record of a previous copy grants no new access. Playback starts only when you press play. The player can request portions of a file to start playback or seek. Streaming leaves the receiving device’s downloads and permanent library unchanged. Playback depends on that device’s format support.

### Play a saved link from the other device

1. On the PC, choose **Add to library** in Kava or its Chrome panel. With **Entire library** approved for this phone, eligible links include both existing and newly saved items.
2. On Android, open **Library → PC only** or **All** and tap the item. If you already saved the same page and player on the phone, look under **All**.
3. To play a link from Android on Windows, share the phone’s links under **Streaming** and open **Phone only** on the PC.

Keep the two devices connected. The receiving player opens the public HTTPS source using its own Internet connection and access rights. Kava preserves the selected player on pages with multiple videos. Private addresses and temporary streams are excluded. The page and a compatible format must still be available. With an older version on either device, streaming is limited to files.

Remote entries disappear when you disconnect or revoke access. To keep a page on Android while the PC is off, [send the link](#send-a-selection) and accept it on the phone. You still need the Internet to play it.

### Artwork and thumbnails

Images load as items appear. Android can provide the artwork shown in Kava even if it is stored separately from an MP3. Requests for phone file artwork never trigger an Internet search. Windows can fetch a saved link’s public thumbnail on first request. If artwork changes during playback, the image updates without restarting the track. Missing images use a placeholder.

Remembered devices have separate private image caches. After reconnection, Kava checks access and image version before reuse. The cache contains no audio or video. Temporary pairings have no persistent remote artwork cache. Forgetting a device clears its cached thumbnails locally.

| Cache | Maximum images | Maximum image data |
| --- | ---: | ---: |
| Windows | 2,048 | 64 MiB |
| Android | 512 | 32 MiB |

Kava removes the least recently used images first. On Android, **Settings → Storage → Storage usage → Clear cache** also removes these images, so they may load again next time.

### Change or stop streaming

Uncheck an item to exclude it from a shared playlist without removing the whole playlist. Look for the **Excluded from streaming** label to restore it. An item that appears in multiple playlists counts once. Each file can be up to 128 GiB. Each device’s catalog can contain up to 12,000 distinct items, including pending offers.

- **Windows** saves the selection for each phone. Select **Update streaming** after changes or **Stop streaming** to revoke that access. Selected playlists follow additions and removals.
- **Android** saves the selection in the PC profile. Active sharing continues in the background, even if the entire library is empty at first. Use **Apply** to confirm changes, **Refresh** in manual mode to reread playlists, or **Stop** on screen or in the notification. After stopping or losing the connection, tap **Share** to start sharing from the phone again.

Removing an item ends remote access to that item. Other authorized playback can continue. Separate permissions under **Access** and existing offers stay in effect. Streaming by itself grants no copy, sync, editing or direct PC-to-TV permission. To keep a file offline, use **Send** or grant copy access separately.

## Send a selection

**From Windows**, select library items or open a playlist and choose the phone button. You can also select playlists and items in **My devices → Send**. Enable **Include public pages** to offer available source links. Check the recipient and choose **Send to phone**. The batch waits in **Exchanges**.

On Android, open **Receive → Review items**. Check the entire selection, including items selected before filtering. Choose what to receive.

| Choice | What you keep |
| --- | --- |
| **Files** | Available copies that play even when the PC is off. |
| **Links** | Available public pages in your library. Access still depends on the site. |
| **Both** | The files and pages available for each selection. Some items have only one. |

Select **Compare**. Review new copies, duplicates, unavailable items and missing formats. Check remaining transfer size, free space and peak temporary storage, then tap **Receive**. A partial receipt confirms only the items received.

**From Android**, open **Send**, choose the library or a playlist and select the items and content to send. Tap **Offer**. On Windows, open **My devices → Exchanges → Review tracks → Compare copies**. Accept only if you recognize the phone and selection. Kava saves new media in the PC’s audio or video destination folders.

### Pause, resume or cancel

- Pause an outgoing or incoming transfer on the phone. To continue after an interruption, reconnect and choose **Resume**. Compare again if the source changed.
- Kava compares file content. Renaming alone creates no duplicate. Transfers use byte ranges. Kava checks size, SHA-256 and media content before making a file available. Progress can reach 100% while checks are still running.
- Use **Withdraw transfer** on the PC to end an unfinished offer. On Android, decline an offer or pause and cancel an ongoing transfer. Completed copies stay on the receiving device.
- If one page represents two editions, check the library entry on the PC. To keep a separate copy, cancel and offer **Files**. The next comparison recognizes earlier verified copies.
- Check **Activity** on both devices for the last exchange, interruptions and confirmation. Reconnect the phone if the PC has yet to receive the final confirmation.

Only share content you have permission to send. Files retain their embedded metadata. Kava exchanges require no cookies, temporary playback URLs or PC file paths. A selection can include up to 12,000 items.

## Choose what a phone can access

On the PC, open **My devices → Access**. Select the phone, items and playlists, then **Save access**. The phone can browse and copy those items, including future additions to selected playlists. Other items stay private unless shared separately. One-time offers under **Send** have their own receipt and withdrawal controls.

Set playback, public pages, resume points, favorites, edited information and two-way editing separately for each phone. On Android, open **My PC** to search, filter by playlist or distinguish local copies from PC items. Thumbnails load on demand. You can browse without downloading videos. When you go offline, **My PC** shows the last known catalog and its date. Files already on the phone remain playable.

### Play from the PC or hand off the queue

1. Enable **Play from the PC** for the shared selection. Leave Kava and local sharing active on Windows.
2. On Android, open an item’s menu under **My PC** and choose **Play from my PC**. You can seek within compatible files. Use **Copy to this phone** to keep the file.
3. If the PC goes offline or permission is revoked, remote playback stops. Reconnect and restore access to use the suggested resume point. Kava does not switch the local connection to mobile data. Local copies play independently.

Use the handoff button in the **Playback queue** to offer the current item, position and remaining queue. For a Windows-to-Android handoff, the phone can play queue files from the PC or use matching local copies. Start under **Receive** and notify the PC when finished. In the other direction, accept the transfer on Windows first, then start at the suggested position in **Exchanges**. Check that playback starts on the new device before stopping the old player.

### Send a PC video directly to a TV

Use a trusted private IPv4 subnet shared by the PC, phone and TV. The phone controls the PC over HTTPS. The TV receives unencrypted local HTTP video.

1. On Windows, share the video or playlist under **My devices → Access**, enable **Play from the PC** and save.
2. In **Devices**, choose **Allow TV access** on that phone’s card. Check its name and confirm. This permission starts disabled. The PC waits for a request before opening access to a video.
3. On Android, choose **Play from my PC**. Open the player’s Cast menu, select **Directly from PC to TV** and choose the TV. The phone stays in control. If direct playback cannot start, **Use this phone** lets you approve a relay separately.
4. Choose **Revoke TV access** on the phone’s card to stop direct access. The receiver address appears during playback. Changing the phone’s permissions, moving sharing or stopping it also resets TV permission.

The TV can request only the selected completed MP4, M4V or WebM file. Playback depends on the tracks and the TV’s format support. An online page, a one-time queue handoff or a copy offer gives no direct TV access. The phone serves any selected external subtitles.

Each video uses a temporary address restricted to the chosen receiver. The PC closes access on stop, track change or revocation. The phone renews it every five seconds. Without renewal, access expires after 16 seconds. The TV may briefly retain buffered data. See the [Google Cast guide](cast.md).

### Sync playlists and resume points

On Android, open **Sync** and select the playlists and information to share. The PC library is read-only by default. Grayed-out options need the matching permission under **Access** on Windows.

- **Sync now** compares items recognized on both devices. A playlist can wait for a verified match. Choose **Check copies**, receive missing items or allow links for synced playlists.
- **Keep offline** copies new files from selected playlists to the phone. Set the storage limit before enabling it. Further copies wait if the limit is reached or free space runs low. Permitted links can still be added. Removing a synced item leaves its file intact.
- **Shared copies.** If two PC entries match one file on the phone, the copy stays playable. Kava keeps their remote resume points separate and pauses sync for affected fields. Keep only one shared entry for that copy in **My devices → Access** on Windows, then sync and compare again.
- **Resume points** apply to all videos and to audio tracks at least ten minutes long. After playback from the PC, the phone applies the position to the verified offline copy. The latest position saved on the phone wins between remote playback and that copy, including a return to the start. Compare positions and dates before choosing between the PC and phone. Sync leaves active playback in place.
- **Edited information** includes title and artist corrections and tags. Clearing an edit restores each device’s original value. A private value such as a file path in a tag excludes that field from sync. Album edits, personal notes and custom artwork stay local. Sync leaves embedded file metadata intact.
- **Two-way editing** requires approval on Windows and Android. Independent changes such as different offline favorites combine. For a conflict, open **Sync → Choose a version**, compare and choose. A playlist order conflict keeps the other order in a separate playlist on the affected device. If you choose the phone’s order, look on Windows for the original playlist name with a suffix indicating the saved PC order.

### Read a PC transcript on Android

Personal notes, external transcripts and external subtitles stay local. Embedded tracks travel with a copied file.

1. On Windows, select the transcript under **Linked tracks**, check the text and export **VTT** to preserve timing.
2. Copy the VTT to the phone, for example over USB. Open the same edition of the media on Android.
3. In the player tools, open **Tracks and subtitles → External file → Choose an SRT or VTT**. Select the export and use **Read and browse text** to find a passage.

## Send from Chrome on Windows

Choose **Add to my mobile list** in the [Chrome panel](chrome.md). Wait for Windows to accept the batch before closing Chrome. If necessary, assign the recipient in **My devices → Exchanges** on the PC. An offline phone leaves the offer pending. Once connected, open **Receive** on the phone and choose links, available completed copies or both. Only the phone confirms receipt.

Use an item’s menu or check multiple rows. Row numbers distinguish identical titles. **Receive 1 of 2** confirms one item and closes that offer. Send the remaining item separately. Chrome and **Exchanges** show the confirmed count out of the total offered. Check **Exchanges** after closing Chrome. After a Windows restart, [open Kava to resume sharing](#resume-sharing-when-kava-opens).

Revoke an active offer in the panel or withdraw it on Windows. If a page is replaced, hidden or removed before delivery, Kava withdraws the pending selection. Check the source before creating a new one.

## Reconnect or stop sharing

| Situation | What to do |
| --- | --- |
| The PC restarted | Open Kava on both devices. Check **Start sharing when Kava opens** on Windows and **Automatic reconnection** on Android. For an immediate connection, choose **Enable local sharing** on the PC, then **Reconnect to PC** on Android. |
| The PC address changed | Refresh addresses in Windows, select the shared network and confirm **Move sharing**. Reconnect on Android. If discovery fails, open **Connection → PC address changed** and enter the current address and port. Kava still checks the PC’s identity. |
| The QR code used a virtual adapter such as WSL, Hyper-V or a VPN | In **My devices**, choose **Change network address** if necessary, then **Refresh addresses**. Select the shared Wi-Fi or Ethernet network and confirm **Move sharing**. Display a fresh QR code and scan it in Kava. Moving invalidates earlier invitations. |
| The phone cannot find the PC | Check the private network, IPv4 address, port and clocks. Guest networks, VPNs and device isolation can block connections. Check Windows Firewall permissions for Kava on private networks and Android’s unmetered network preference. Keep the port closed to the Internet. |
| The PC identity no longer matches | Decline access. Check the PC and profile before forgetting the pairing and scanning a new QR code. |
| Stop all sharing | Select **Stop** in **My devices** or the Kava tray menu. Closing the dialog alone leaves sharing active. |
| Remove a phone | Select **Revoke** in **Devices**. On Android, **Forget this PC** removes its saved catalog and incomplete exchanges. Completed copies remain available. |

Local discovery uses mDNS service `_kava._tcp.local.` to find the address. Kava still verifies the certificate before sending the pairing credential. **Reset pairings** stops sharing and removes permissions for all phones. Pair each phone again to reconnect.

## Test device pairing

These instructions are for contributors working from the repository root on Windows with PowerShell 7.4 or later. Set `ANDROID_HOME` and use a disposable x86-64 emulator with no personal data. Read the [interoperability script](../scripts/nearby-interop.ps1) before running it. The script checks the emulator’s identity and expects a clean profile on the first run.

Prepare the Windows tools, including FFmpeg and FFprobe, and the debug and instrumentation APKs. This example assumes `KavaNearbyQA51` is running on the specified port.

```powershell
npm.cmd run runtime:windows
.\android\gradlew.bat -p android :app:assembleDebug :app:assembleDebugAndroidTest -PkavaAbis=x86_64
pwsh -File .\scripts\nearby-interop.ps1 -Serial emulator-5652 -AvdName KavaNearbyQA51 -CaptureInterface
```

The isolated Rust server and Android emulator use synthetic media. Tests cover QR matrix decoding by ZXing, approvals, transfers in both directions, resuming after interruption, comparing copies, changing endpoints, offline conflicts, a 5,000-item catalog and revocation.

| Option | Additional coverage |
| --- | --- |
| `-CaptureInterface` | Connected library, playback without copies, filters, receiving selections and conflicting playlist order. |
| `-Chrome` | First offer from isolated Chromium through the real Windows engine. Playwright uses Native Messaging over standard input and output without editing the Windows registry. Prepare Playwright and a Windows debug build first. Check the phone’s receipt after interruption and resumption. |
| `-Cast` | Run separately from the other modes. The emulator controls the PC over HTTPS, constructs the Cast request and simulates the HTTP receiver. It checks a byte range, renewal past the initial expiry, the full file, port closure and Windows revocation. |

To repeat on the same lab profile, add `-ResetOwnTestProfile`. This clears the debug app data marked by the test. Physical cameras, phones, home Wi-Fi and TVs require separate testing.

### Test streaming and artwork

Use the debug APKs above and a dedicated `KavaNearbyQA52` emulator. Build the Windows debug app. The first test plays PC media in Android Media3. The second plays phone media in WebView2 and resets the marked debug profile from the first run.

```powershell
npm.cmd run build
cargo build --locked --manifest-path src-tauri/Cargo.toml
$env:ANDROID_SERIAL = 'emulator-5654'
pwsh -File .\scripts\nearby-interop.ps1 -Serial $env:ANDROID_SERIAL -AvdName KavaNearbyQA52 -CaptureInterface
node scripts/phone-streaming-native.mjs --reset-lab
```

Check artwork, seeking, minimizing the player, selection changes, stopping and the absence of new copies. Android checks cache reuse after reconnection, denial while offline and cleanup. The WebView2 test changes MP3 artwork during playback, adds an album, checks all eleven images before and after stopping sharing, and adds and removes a link in each direction.

By default, these tests use synthetic media and check pages without opening them online. Add `--https` to the Node command to play an MDN demo video over the Internet in both players. The script refuses physical devices. On a clean lab profile without the debug app, you can run it alone without `--reset-lab`.

### Test the scanner with a virtual camera

Place the signed universal APK in `output/android/`. The Android SDK needs `cmdline-tools/latest`, the emulator and the Android 16 image `system-images;android-36;google_apis_playstore;x86_64`.

```powershell
pwsh -NoProfile -File .\scripts\nearby-camera.ps1 -Sdk $env:ANDROID_HOME
```

The script starts a Windows engine on loopback, shows its invitation to the virtual camera and uses the signed app’s scanner. It compares all eight characters, confirms pairing, checks the empty catalog and revokes access. It closes the test emulator and removes the temporary image. If port 5668 is busy, use `-Port` with another free even port between 5554 and 5680.

With Playwright, Windows tools and the debug build above, run the same command with one of these options.

- `-Desktop` displays the QR code in a temporary WebView2 profile. It confirms both screens, sends one of two synthetic videos to `Movies/Kava`, compares the file digest, checks the receipt and stops sharing. This debug session stays on loopback.
- `-Streaming` adds playback in both directions with the signed app. The phone plays the second video without copying and shares the first with the PC. The test verifies the PC recognizes its copy, moves the test original out of its folder and checks the thumbnail, playback from the phone and revocation. Only the test profile changes.
- `-UpgradeWebStreaming -MobileVersion 0.5.3` also requires the older signed universal APK in `output/android/`. It pairs the older app, adds a link after streaming approval, upgrades the emulator, closes and reopens Kava on Windows and reconnects without a new QR code. It plays the MDN demo online and checks removal of the entry.
