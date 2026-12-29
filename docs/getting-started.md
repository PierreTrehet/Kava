# Get started with Kava

[Windows](#windows) · [Android](#android) · [Chrome](#chrome) · [Pair your devices](#pair-your-devices) · [Troubleshooting](#troubleshooting)

Kava plays audio and video, saves links and keeps offline copies. Windows and Android work independently. The optional Chrome panel needs the Windows app. Start with the device you use most.

This guide covers [Kava 0.5.4 and Chrome 1.2.1](https://github.com/PierreTrehet/Kava/releases/tag/v0.5.4). It uses English names for controls. The Windows app offers ten interface languages. The Android app and Chrome panel currently display French.

## Windows

1. **Get the app.** On a 64-bit Windows PC, use the [EXE installer](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava_0.5.4_x64-setup.exe) for English setup. The [MSI](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava_0.5.4_x64_fr-FR.msi) has a French setup wizard. For an upgrade, keep the same installer type. Let active work finish, quit Kava including any tray instance, and [review recovery options](windows-packaging.md#data-and-recovery).
2. **Check the file.** Both installers are unsigned. Compare the result of the command below with the line for the same file in [SHA256SUMS.txt](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/SHA256SUMS.txt). Stop if the hashes differ. Windows may warn about or block unsigned installers. Keep your security settings enabled.
3. **Install and launch.** Run the installer. Kava uses the Microsoft Edge WebView2 Runtime. The installer includes yt-dlp, FFmpeg, FFprobe and mpv. The app upgrade is manual in this release.
4. **Play something you already have.** Drop a file or folder from Explorer on the Kava window. Try temporary playback or import it. Select **Library** to see the result. Use Ctrl+F to search this view or Ctrl+K to search across the app.

Run this command in PowerShell in the download folder, substituting the MSI name if needed.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\Kava_0.5.4_x64-setup.exe
```

To save an online item, paste its page into **Transfers**, run **Analyze**, then choose the exact title or player. Use **Add to library** to keep the link. Open the entry to stream. For a file, choose the format, tracks, quality and destination, then confirm the download. Wait for the final check before moving or sharing it.

[Windows tools](features.md#windows) · [Convert files](conversion.md) · [Installers and backups](windows-packaging.md)

## Android

1. **Choose an APK.** On Android 10 or later, try the [ARM64 APK](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-arm64-v8a.apk) for most recent phones. The [universal APK](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-0.5.4-universal.apk) also supports 32-bit ARM and x86-64. Both are signed. You only need one.
2. **Open the APK in Files.** Choose **Install** or, for an existing installation, **Update**. Uninstalling first can remove library data. If the system requests installation permission, limit it to the app opening the APK and revoke it afterward. Keep Play Protect enabled.
3. **Find existing files.** Open Library and choose the option to find media. Grant access to each folder you want to connect. New downloads are placed in `Music/Kava/` or `Movies/Kava/`.
4. **Try a link.** Share a supported page to Kava from another app. Choose the item, then play it immediately, play while downloading, or download without starting playback. You can also save the link without a file. Progressive playback depends on the source.

The streaming buffer is temporary. For a trip, use **Keep offline** and check that the file is available on the phone. Before changing phones, [back up your library and copy your media separately](android.md#back-up-and-restore-your-library).

## Chrome

1. Install the Windows app first. Open **Settings → Transfers → Chrome → Connect** in the copy you want Chrome to use.
2. Choose **Extension folder** for the bundled panel. Alternatively, extract the [1.2.1 ZIP](https://github.com/PierreTrehet/Kava/releases/download/v0.5.4/Kava-Chrome-1.2.1.zip) to a permanent folder and locate its `chrome` subfolder.
3. In Chrome 116 or later, open `chrome://extensions`, enable **Developer mode**, then **Load unpacked**. Select the folder containing `manifest.json`. Keep that folder in place. Load only one copy.
4. Pin Kava. Open a media page and select the leaf icon. Choose individual players, including individual videos from one X post. You can preview one supported item without sound.
5. Select an action. **Add to library** keeps the link on the PC. **Download** queues a file on Windows. The phone option creates an offer for Android. The receiver chooses what to accept.

A Windows task that has been accepted can finish with the browser closed. The Android offer can wait for the phone. [Read about detection, receipts and optional permissions](chrome.md).

## Pair your devices

Use a shared private network. The PC can be connected by Ethernet while the phone uses Wi-Fi.

1. Open **Settings → My devices** on Windows. Verify the network and generate a one-time QR code.
2. On Android, go to **Settings → My PC → Connection**. Scan the QR code with Kava within two minutes. Compare the eight characters and approve only if they match.
3. On the device with the media, open **Streaming**. Select the receiving device, choose **Entire library** or **My selection**, review exclusions and approve. Repeat in the other direction if desired.
4. On the receiving device, filter the library by **PC only** or **Phone only**. Choose a title. A local file streams across the private network. A public link plays from its online source with the receiving device's own connection.

**Try it with a link.** With whole-library streaming approved on Windows, save a supported public HTTPS link from Chrome. Leave both apps connected. Open the **PC only** filter on Android and play the new item. Neither device needs to download the whole file first.

**Going offline?** Remote entries leave the live library on disconnect. Send and accept a link if you only need the reference. Send and accept the file if you need offline playback. A library backup contains organization data. A portable playlist includes media.

[Pair without a camera](devices.md#pair-your-phone) · [Choose access and sync](devices.md) · [Use a TV](cast.md)

## Troubleshooting

| What you see | First thing to check |
| --- | --- |
| Chrome reports offline or limited mode | Check the registered Windows installation, reconnect it and reload the panel. Open the leaf on a page, then use **Test** in Kava. [Connection details](chrome.md) |
| The installed X app has no side panel | Open Kava in the Extensions menu. A separate Kava window can follow that tab. Select the extension again to bring it forward. |
| Files appear on the phone but a link is missing | Use 0.5.4 on both devices. Check the sharing scope, exclusions and whether the link is public HTTPS. An existing matching entry can appear under **All**. [Link eligibility](devices.md#play-a-saved-link-from-the-other-device) |
| Sharing did not return on launch | Open the main Kava window. Check the remembered phone, the recognized network and **Start sharing when Kava opens**. Choosing **Stop** also clears that setting. [Startup behavior](devices.md#resume-sharing-when-kava-opens) |
| A new cover takes a moment to appear | Thumbnails load as needed. Remembered devices can reuse a cached cover after the owner confirms access and its version. [Artwork](devices.md#artwork-and-thumbnails) |
| A link no longer plays | Reopen the public page, check your access, and compare the source before repairing a link. A provider can change tracks or remove a video. [Source limits](platforms.md) |

Only play, copy or share content you are allowed to use. The [full feature guide](features.md) explains what each tool does and where it is available.
