# Play media on a TV with Google Cast

Kava 0.5.4 supports casting from Windows and Android. Use a compatible receiver on a trusted private network. Local media and subtitle streams to the TV use **unencrypted HTTP**. Avoid public and guest networks.

| Starting point | What you need |
| --- | --- |
| [Windows player](#cast-from-windows) | A completed local file and Google Chrome. The Kava extension and a phone are optional. |
| [Android player](#cast-from-android) | A supported phone file, public stream or shared PC item. The phone controls playback. |
| [Android as a remote for a PC video](#send-a-pc-video-directly-to-the-tv) | A paired PC, two Windows permissions and a compatible local video. |

Android and the optional Kava Chrome extension display French in this release. The control names below are in English.

## Cast from Windows

1. Connect the PC and TV to the same trusted private network. Open a completed audio or video file from the library. Try an MP3 or an MP4 with H.264 video and AAC audio.
2. In the player, select **Play on TV with Google Cast**. Check the Wi-Fi or Ethernet network, then select **Choose a TV in Chrome**.
3. In the new tab, select **Choose a TV** and pick the receiver. Canceling leaves PC playback unchanged. Once you select a TV, Kava confirms that the PC has paused before making the file available at the current position.
4. Keep the tab open to pause, resume or seek. Select **Stop and return to PC** in Chrome or **Stop casting** in Kava. The PC stays paused at the last known position.

Chrome needs Internet access to load the [Google Cast Web Sender](https://developers.google.com/cast/docs/web_sender/integrate). This mode shares one compatible local file at a time. Links without a local copy, unfinished transfers and external subtitles on the PC are unavailable. Switching items ends sharing.

The control tab communicates locally with Kava. The TV receives a temporary HTTP URL on your private network. The [Google Web SDK](https://developers.google.com/cast/docs/reference/web_sender/chrome.cast.Receiver) does not provide the receiver’s IP address. Kava therefore restricts playback to the first device on that subnet to make a valid media request for the URL. If the tab closes or loses its connection, access ends when the session stops or its renewal period expires.

## Cast from Android

Connect the phone and receiver to the same trusted private Wi-Fi network with communication between devices enabled. Turn on Google Cast on the TV and check Google Play services on the phone. Open a track or video and tap **Google Cast** in the player.

Before selecting the TV, review these choices.

- **Continue with queue** enables the next item. Clear it to stop at the end of the current item. Manage order, moves, shuffle and repeat on the phone.
- **Include active subtitles** sends the current SRT or VTT as WebVTT with the timing offset applied. The receiver controls subtitle styling. You can also choose tracks supplied by the receiver in the Cast panel.
- **Discreet mode** hides the title and artist sent to the TV. Viewers can still see and hear the content. If the TV plays a public link, it receives that URL.

Tap the receiver by name. A BRAVIA TV appears like any other compatible receiver. Discovery and playback support depend on its model, firmware and network.

### Send a PC video directly to the TV

By default, the phone receives the PC media and relays it to the TV. To send a video directly, keep the PC, phone and TV on the same private IPv4 subnet throughout the session. [Pair the phone](devices.md#pair-your-phone) first.

1. On Windows, open **My devices → Access**. Share the video or playlist, enable **Play from the PC** and save. Under **Devices**, select **Allow TV access** on the paired phone’s card and confirm. Changing, moving or stopping sharing resets TV permission.
2. On Android, open **My PC**, select the shared video and choose **Play from my PC**. In the Cast panel, turn on **Directly from PC to TV**. This option covers one completed MP4, M4V or WebM video. One-time offers and audio tracks use the phone relay.
3. For external subtitles, tap **Choose an SRT or VTT for the TV** and select a UTF-8 file on the phone. Kava keeps only the timed text for this session. Remove it before selecting the receiver if needed. This creates no library entry on the phone.
4. Check the receiver name and tap it. The panel shows whether playback is direct or relayed.

The PC serves only the selected video to the TV’s IPv4 address. The phone controls playback and the queue and serves external subtitles. Direct mode suspends automatic queue advancement and whole-item repeat. Casting stops at the end of the video or when you switch items. Select another video to start a new session.

If direct playback cannot start, **Use this phone** offers to relay that video. You have about 45 seconds to approve. **Cancel** leaves the player paused. If an active session is interrupted, the phone never starts relaying automatically.

Select **Revoke TV access** on Windows to end direct access for that phone. Its separate permission to play from the PC stays intact. During a session, the phone renews video access about every five seconds, including during short pauses. Without renewal the PC cuts off access within 16 seconds of the last grant. A normal stop requests immediate closure. A suspended Cast session, lost Wi-Fi or 15 minutes on pause also ends casting.

### Control playback and return to the phone

Kava silences local playback before asking the TV to take over. Playback starts at the current position or stays paused. Use the player, mini-player or Android media controls. The Cast panel shows the active output and its volume when the receiver reports it.

**Return to phone** closes temporary sharing. Once the TV confirms it has stopped, Kava restores playback on the phone with the same queue and pause state. **Stop casting** leaves the phone paused. Stopping intentionally produces no disconnect alert. A lost connection triggers one message that does not recur when you change items.

If interrupted or the TV stops responding, check the TV’s audio before restarting playback on the phone. The receiver may have buffered media or may still be playing a public link.

### Android sources and limits

| Source | What the TV receives |
| --- | --- |
| Phone file | A temporary local HTTP URL for the current item only. The file must support access by byte range. |
| Paired PC through the phone | The phone relays only the shared item and maintains the protected connection to Kava on Windows. |
| Authorized direct PC video | Temporary access to one video, restricted to the selected receiver. The TV can request byte ranges to seek. |
| Online media | A stable, public, direct HTTPS URL. Kava checks on-demand HLS and DASH manifests before sending them. Direct casting excludes web pages, session URLs, separate tracks requiring assembly, live streams and protected content. |
| Approved external subtitles | A second local URL for the selected item’s timed text only. |

For sessions started on Android, each local resource has a temporary random URL restricted to the chosen receiver. The TV sees the serving phone’s or PC’s local address. It gets no library access, file paths, cookies or pairing secrets. Other users on an untrusted network could observe the unencrypted stream.

If playback fails, check the codec, bitrate, network, site permissions and subtitle support. Try a local H.264/AAC MP4 or an MP3. Adaptive manifests and text tracks must also meet cross-origin resource sharing (CORS) requirements. See [Google Cast media support](https://developers.google.com/cast/docs/media) and [media tracks and CORS](https://developers.google.com/cast/docs/android_sender/media_tracks).

## Test from a source checkout

These commands are for contributors. Run them from the repository root. The simulations below do not verify TV discovery, receiver behavior or playback on a physical TV.

### Windows and Android simulations

Prepare the [Windows build tools](windows-packaging.md), then run the player and controller tests. These use a simulated receiver and serve fixtures over loopback.

```powershell
npm.cmd run build
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:cast
```

With the [Android development environment](android.md#build-on-windows) ready, run the Cast unit tests and compile the instrumentation tests.

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest --tests "com.kava.mobile.Cast*" :app:compileDebugAndroidTestKotlin :app:lintDebug
```

To simulate a receiver with ExoPlayer on Robolectric Android 15, load the optional suite in `android/app/src/castTest/`. The first run downloads test dependencies. This suite uses fixtures and loopback connections without pairing, a TV or an Android device.

```powershell
.\android\gradlew.bat -p android -I "$PWD/android/cast-tests.gradle" :app:testDebugUnitTest --tests "com.kava.mobile.CastSimulationTest"
```

On a dedicated test device, the instrumentation test checks receiver configuration, hidden metadata, a byte range from a temporary file and loopback revocation. A second session simulates PC video and checks that the phone serves only the chosen subtitles.

```powershell
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest "-Pandroid.testInstrumentationRunnerArguments.class=com.kava.mobile.CastHostTest"
```

To test the Windows server with the Android client, follow the [pairing test](devices.md#test-device-pairing) with `-Cast` alone. The dedicated emulator acts as both phone and receiver. It checks byte ranges, full video contents, renewal and revocation.

### Physical TV checklist

1. Confirm receiver discovery and record the TV name and model. Cancel the first selection and check that the phone keeps playing.
2. Start an authorized MP4 and then an MP3 partway through. Check pause, resume, seek, volume, phone lock and a single notification.
3. Try a mixed queue. Reorder items, skip forward and back, then disable queue continuation. Check the sleep timer, A–B loop and end of the last item.
4. Play a public on-demand HLS video and then a file with external subtitles. Check subtitle timing, disabling subtitles and returning to the phone without overlapping audio.
5. Play from a paired PC through the phone. Try direct mode with TV permission disabled on the PC. Check that relay waits for approval. Test **Cancel** separately.
6. Grant TV permission on the PC. Cast a video directly with subtitles from a position midway through it. Seek, pause and resume with the phone locked. Change items and check that the next video stays off the TV.
7. Repeat direct playback, then revoke TV access on Windows. In another session, turn off Wi-Fi on the phone. Check that temporary sharing ends, the last position is retained and playback does not restart on the phone automatically.
8. Select **Stop casting**. Play several items on the phone and reopen the player. Check that no disconnect alert appears and all session URLs are revoked.
9. From Windows, try an MP4 and MP3 through Chrome. Cancel once, then select the TV. Check that the PC goes quiet, seeking works, playback returns paused and sharing ends after closing the tab.

### Implementation notes

Kava uses the Android Cast SDK, Google’s Default Media Receiver and a Compose picker connected to MediaRouter. The Media3 session owns the queue. See [Android integration](https://developers.google.com/cast/docs/android_sender/integrate), [receiver options](https://developers.google.com/cast/docs/web_receiver) and [custom selection with SessionManager](https://developers.google.com/android/reference/com/google/android/gms/cast/framework/SessionManager).

The Cast dependency targets the current Android SDK 36 build. Before moving to SDK 37, review the MediaRouter dependency and local network permissions. See [Cast release notes](https://developers.google.com/cast/docs/release-notes) and [Android local network access](https://developer.android.com/privacy-and-security/local-network-permission).
