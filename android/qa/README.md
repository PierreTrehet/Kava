# Android playback and library tests

Use disposable emulators and synthetic media for these checks. The tests write to the debug database, publish files through MediaStore and change playback state. Keep the test emulator separate from personal devices and any emulator in use for manual checks. Report emulator results separately from physical phone, TV or car tests.

For build prerequisites, smoke tests, signed in-place upgrades and optional network checks, see the [Android guide](../../docs/android.md#test-on-an-emulator). Kava's Android interface is in French. Control names in this guide are English translations.

## Prepare a test emulator

Run commands from the repository root in PowerShell 7 with `ANDROID_HOME` configured and `adb` on your path. Set `ANDROID_SERIAL` to the dedicated emulator's serial. Replace the placeholder with the exact name of the test profile you created. Keep this PowerShell session open for subsequent steps. If you change profiles, repeat the checks before writing anything.

```powershell
$serial = $env:ANDROID_SERIAL
$avdName = '<exact disposable AVD name>'
function Assert-KavaTestEmulator {
    if ($serial -notmatch '^emulator-\d+$') { throw 'A dedicated emulator is required' }
    if ((adb -s $serial shell getprop ro.kernel.qemu) -ne '1') { throw 'Expected a virtual device' }
    if ((adb -s $serial emu avd name | Select-Object -First 1) -cne $avdName) { throw 'Wrong test profile' }
}
Assert-KavaTestEmulator
$pkg = 'com.kava.mobile.debug'
$tests = 'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
$folder = "/sdcard/Android/data/$pkg/files"
```

Install the debug app and its instrumentation APK from the same revision. Skip this step if both are already installed on the chosen emulator. The [automotive test](#automotive-catalog) uses a separate build.

```powershell
.\android\gradlew.bat -p android :app:assembleDebug :app:assembleDebugAndroidTest
if ($LASTEXITCODE) { throw 'Debug build failed' }
Assert-KavaTestEmulator
$apk = 'android/app/build/outputs/apk'
adb -s $serial install -r "$apk/debug/app-debug.apk"
if ($LASTEXITCODE) { throw 'Debug app installation failed' }
adb -s $serial install -r "$apk/androidTest/debug/app-debug-androidTest.apk"
if ($LASTEXITCODE) { throw 'Test APK installation failed' }
```

For each instrumentation command, review the runner's output for failures and skipped assumptions. A successful ADB call alone does not establish that the intended case ran.

## Playback and offline copies

In a separate terminal, run `node android/qa/playback-fixture.mjs`. The script generates a ten-second test pattern with silent AAC, HLS and DASH variants and an eight-second edit for source replacement. It uses the project's Windows FFmpeg or the executable specified by `KAVA_FFMPEG`. The server exposes only those temporary files over loopback.

For a quick server check without an emulator, run `node android/qa/playback-fixture.mjs --check`. It requests the first 16 bytes, checks for HTTP 206, stops the server and removes the temporary files. Run again without `--check` to keep the server available during instrumentation.

In the prepared PowerShell session, replace the example port and path with the values printed by the running server.

```powershell
Assert-KavaTestEmulator
$port = 12345
$video = '<printed path to video.mp4>'
adb -s $serial shell mkdir -p $folder
if ($LASTEXITCODE) { throw 'Cannot create fixture folder' }
adb -s $serial push $video "$folder/window-fixture.mp4"
if ($LASTEXITCODE) { throw 'Cannot copy video fixture' }
adb -s $serial reverse --no-rebind "tcp:$port" "tcp:$port"
if ($LASTEXITCODE) { throw 'Cannot forward the fixture port' }
try {
    adb -s $serial shell am instrument -w -e kavaAdaptiveHost "http://127.0.0.1:$port" -e kavaWindow yes -e kavaPlayback yes -e kavaLevels yes $tests
} finally {
    adb -s $serial reverse --remove "tcp:$port"
}
```

Stop the fixture server with **Ctrl+C**. The copy of `window-fixture.mp4` on the emulator is needed for the next section. The playback tests inject a plan resolved from the local test pattern. Library entries use fictitious `example.org` identities and never contact that domain.

Check frame and audio sample decoding, seeking, MediaStore publication, local resumption and removal of the offline copy. Replacing an attached source must invalidate its previous playback cache. The test decoder is muted and the two FFmpeg level references stay paused.

## Mixed queue and gestures

These tests leave three entries and a playlist in the debug profile. Use a dedicated profile separate from tests that require an empty database. Confirm the profile and copy `window-fixture.mp4` as described above. The marker below opts this disposable profile into the synthetic tests.

```powershell
Assert-KavaTestEmulator
adb -s $serial shell run-as $pkg mkdir -p files
adb -s $serial shell run-as $pkg touch files/.kava-mobile-synthetic
if ($LASTEXITCODE) { throw 'Could not mark the disposable profile' }
adb -s $serial shell am instrument -w -e class com.kava.mobile.MixedQueueDeviceTest -e kavaMixedQueue yes $tests
adb -s $serial shell am instrument -w -e class com.kava.mobile.PlayerGestureTest -e kavaGestures yes $tests
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.PlaybackDeviceTest#cleaningStorageKeepsImportedOriginalAndPausedFragments' -e kavaPlayback yes -e kavaStorage yes $tests
```

Check the following outcomes.

- The paused audio → video → audio queue can be reordered, restored from the saved session and emptied. Playback position stays within 30 ms of the original.
- After clearing the player, **Start over** and **Mark finished** reset the saved position only if the last session concerns that item. The queue and playback mode remain intact.
- Replacing a 24-second recording with a 36-second file preserves the title and paused position while updating the duration.
- Accessibility actions reorder items. Check locking, rotation and gestures with the controls enabled, then disabled.
- Storage cleanup leaves the imported original and the interrupted transfer's fragments intact.

Run `node --test scripts/windows-transcript.test.mjs` to compare the VTT asset bundled in the test APK with the Windows player's actual export. Android's `PlaybackDeviceTest` reads the asset and checks timestamps, language, special characters and search after indexing.

## Changed sources and imported originals

### Reordered players and podcast episodes

Use the same disposable profile, marker and silent MP4 as for the mixed queue. `Html5DeviceTest` serves two players on a local page. It changes their temporary URLs and reverses their order while keeping the same player numbers. A `free` box makes the second MP4 byte-distinct.

```powershell
Assert-KavaTestEmulator
adb -s $serial shell am instrument -w -e class com.kava.mobile.Html5DeviceTest -e kavaMixedQueue yes $tests
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.EngineDeviceTest#movedEpisodeCannotReplaceTheRequestedOneAtItsOldIndex' $tests
```

The HTML5 checks cover the in-memory address, the exact downloaded bytes and the requests sent. Kava must reject ambiguous, stale and missing selections. An HTTP 403 from the file server must not trigger an automatic page reload.

The podcast case serves two episodes with identical audio over loopback. Only the episode IDs distinguish them. After A takes B's old position, Kava must refuse to analyze or download B at that position. Both actions must succeed at B's new position. Expect `OK (1 test)` for the podcast command. `MixedQueueDeviceTest` also checks that repairing a failed link preserves the custom title, artwork, position, favorite and playlist, removing only the obsolete fragment.

The [shared normalization cases](../../shared/kava-html5.fixture.json) use fictitious addresses. `Html5SelectionTest` checks that Windows and Android derive the same identifiers for multiple formats and a manifest, then tests reordering beyond the preview page. `HybridLibraryTest` checks manual order after repair, backup references, rejection of temporary pages and the later return of a replaced source.

### Folder recovery

On this test profile, grant access only to the synthetic `Music/Kava` and `Movies/Kava` folders through **Find my media**. In the debug app's private `cache/` directory, provide a synthetic video named `recovery-fixture.mp4` and audio named `recovery-fixture.mp3`. Each file must be between 1,000 and 5,000,000 bytes.

```powershell
Assert-KavaTestEmulator
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.LibraryDeviceTest#restoringBothFoldersKeepsEachPhysicalDownloadOnlyOnce' -e kavaRecovery yes $tests
```

Expect `OK (1 test)`. The test publishes two synthetic files, removes their database references and recovers them through the authorized folders. It checks deduplication, file fingerprints and playlist membership before and after moving the files. An entry relinked to an imported original must reject removal of its local copy even when it also has a saved link.

## Additional checks

- **Scale.** Run `LibraryScaleDeviceTest` with `-e kavaScale yes`. The `KAVA_SCALE` output records microseconds for 5,000 and 25,000 in-memory entries. One warm-up precedes three measured runs. The reported median covers filtering, A–Z sorting, selection, playlist search, return to a track and the Media3 decoder. These measurements do not include frame rate.
- **Accessibility and shuffle.** `AccessibleControlsTest` checks names, states, actions and disabled fields for three switches in the Android accessibility tree. `QueueHandoffDeviceTest` verifies upcoming shuffled items through a local Media3 session. The command below should report `OK (2 tests)`.
- **Device pairing and TV controls.** See the [device tests](../../docs/devices.md#test-device-pairing) for signed APK QR pairing and transfers from the desktop Chrome panel. The [Cast guide](../../docs/cast.md) covers remote controls without a physical TV.
- **Car browsing.** `CarLibraryDeviceTest` checks Media3 and Android's system media browser connections to Kava's service. The latter initially uses the service's provisional identity. Catalog access then depends on the actual caller's identity.
- **Audio measurements.** `KAVA_AUDIO` reports the level difference calculated from the signal and Media3 gain, rebuffering at transitions, process proportional set size and battery charge counter. An emulator's battery readings cannot predict battery life on a phone.

```powershell
Assert-KavaTestEmulator
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.AccessibleControlsTest,com.kava.mobile.QueueHandoffDeviceTest' $tests
```

## Portable archive round trips

Use a fresh disposable profile for each format. Repeat [emulator setup](#prepare-a-test-emulator) with both debug APKs installed. Run PowerShell 7.4 or later for binary piping, with Rust and [Kava's Windows tools](../../docs/windows-packaging.md#prepare-the-tools) installed. The samples stay in the emulator and an ignored local test directory.

Both tests use **Portable A** and **Portable B**, two playlists sharing a single three-second WAV titled **Silence**. The Windows exporter generates the input and Rust checks the Android export. The split test uses 521-byte parts to exercise boundaries inside ZIP entries without allocating gigabytes.

### Prepare the Windows sample

Set `$split` to `$true` for split volumes or `$false` for one ZIP. Use the same PowerShell session for the corresponding Android step and the final Windows check.

```powershell
Assert-KavaTestEmulator
$split = $true
$root = Join-Path $PWD ('target/parts-qa-' + [guid]::NewGuid().ToString('N'))
git check-ignore -q -- $root
if ($LASTEXITCODE) { throw 'Test output must be ignored by Git' }
$null = New-Item -ItemType Directory -Path $root
$suffix = if ($split) { '-parts' } else { '.zip' }
$env:KAVA_PORTABLE_TEST_EXPORT = Join-Path $root "portable-windows$suffix"
$env:KAVA_PORTABLE_TEST_IMPORT = Join-Path $root "portable-android$suffix"
$env:KAVA_PORTABLE_TEST_FFPROBE = (Resolve-Path 'src-tauri/resources/bin/win-x64/ffprobe.exe').Path
cargo test --locked --manifest-path src-tauri/Cargo.toml write_android_sample -- --ignored
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $env:KAVA_PORTABLE_TEST_EXPORT)) { throw 'Windows export failed' }
```

### Import on Android and check the return trip

With `-e kavaPortableParts yes`, `PortableDeviceTest#volumesWindowsRoundTrip` must reject a corrupted final volume before writing to the library. It imports the playlists twice and creates a new set of volumes. With `-e kavaPortable yes`, the single-ZIP cases read `portable-windows.zip` from the debug package's external files directory and write `portable-android.zip` there. Repeated imports must preserve one file shared by both playlists.

```powershell
Assert-KavaTestEmulator
adb -s $serial shell mkdir -p $folder
if ($LASTEXITCODE) { throw 'Cannot create the external files directory' }
if ($split) {
    $case = 'com.kava.mobile.PortableDeviceTest#volumesWindowsRoundTrip'
    adb -s $serial shell run-as $pkg mkdir -p files
    if ($LASTEXITCODE) { throw 'Cannot create the private files directory' }
    adb -s $serial shell run-as $pkg test -e files/portable-windows-parts
    if (!$LASTEXITCODE) { throw 'Use a fresh profile for this test' }
    tar.exe -cf - -C $root portable-windows-parts | adb -s $serial shell -T run-as $pkg tar -xf - -C files
    if ($LASTEXITCODE) { throw 'Volume transfer failed' }
    $result = adb -s $serial shell am instrument -w -e class $case -e kavaPortableParts yes $tests
    $expected = 'OK \(1 test\)'
} else {
    adb -s $serial push $env:KAVA_PORTABLE_TEST_EXPORT "$folder/portable-windows.zip"
    if ($LASTEXITCODE) { throw 'ZIP transfer failed' }
    $case = 'com.kava.mobile.PortableDeviceTest#exportTwoListsUsingOneSilentWav,com.kava.mobile.PortableDeviceTest#importWindowsArchiveTwiceKeepsOneFileInBothLists'
    $result = adb -s $serial shell am instrument -w -e class $case -e kavaPortable yes $tests
    $expected = 'OK \(2 tests\)'
}
if ($LASTEXITCODE -or ($result -join ' ') -notmatch $expected -or $result -match 'AssumptionViolated') {
    throw ($result -join ' ')
}
adb -s $serial pull "$folder/portable-android$suffix" $env:KAVA_PORTABLE_TEST_IMPORT
if ($LASTEXITCODE) { throw 'Cannot retrieve the Android export' }
cargo test --locked --manifest-path src-tauri/Cargo.toml android_sample -- --ignored --skip write_android_sample
if ($LASTEXITCODE) { throw 'Windows could not verify the Android sample' }
```

The optional Rust test `real_zip64_preview_and_one_gib_volumes` uses actual 1 GiB volumes. Set `KAVA_PORTABLE_LARGE_DIR` to a temporary local directory on a file system that supports sparse files and has more than 10 GiB free.

## Automotive catalog

The regular APK declares Android Auto projection from a phone. This test uses an [Android Automotive OS emulator](https://developer.android.com/training/cars/testing/emulator) to exercise the same service and catalog inside the vehicle's system player. The [test manifest](automotive/AndroidManifest.xml) replaces the projection declaration with an [embedded media app declaration](https://developer.android.com/training/cars/media/automotive-os) and removes the phone launcher. The release APK excludes that manifest and the test data.

Create a fresh `KavaAutoQA50` profile with the Android Automotive API 35 extension 15 x86-64 image and the `com.android.car.media` player. Finish driver profile setup. Set `ANDROID_SERIAL` to that emulator. Run the following in a fresh PowerShell 7 session from the repository root with `ANDROID_HOME` configured.

```powershell
$serial = $env:ANDROID_SERIAL
$avdName = 'KavaAutoQA50'
if ($serial -notmatch '^emulator-\d+$' -or (adb -s $serial emu avd name | Select-Object -First 1) -cne $avdName) { throw 'Unexpected emulator' }
git check-ignore -q -- target/qa-automotive/build/
if ($LASTEXITCODE) { throw 'Automotive output must be ignored by Git' }
.\android\gradlew.bat -p android -I qa/automotive.gradle -PkavaAbis=x86_64 :app:assembleDebug :app:assembleDebugAndroidTest
if ($LASTEXITCODE) { throw 'Automotive build failed' }
$apk = 'target/qa-automotive/build/outputs/apk'
$driver = (adb -s $serial shell am get-current-user).Trim()
if ($driver -notmatch '^\d+$') { throw 'Driver profile unavailable' }
adb -s $serial install --user $driver -r -g "$apk/debug/app-debug.apk"
if ($LASTEXITCODE) { throw 'App installation failed' }
adb -s $serial install --user $driver -r -g "$apk/androidTest/debug/app-debug-androidTest.apk"
if ($LASTEXITCODE) { throw 'Test APK installation failed' }
.\android\qa\automotive.ps1 -Serial $serial -AvdName $avdName
```

The [automotive script](automotive.ps1) leaves the synthetic data in this disposable profile. It creates two silent WAV files, a video reference and a link, then opens the [system media player](https://developer.android.com/reference/android/car/media/CarMediaIntents). Check the tabs, item order and exclusion of video and links. Playback should resume at 42 seconds. The script checks pause, restarting from the playlist and Next and Previous controls.

Test Android Auto projection separately with the [Desktop Head Unit](https://developer.android.com/training/cars/testing/dhu) and a configured phone or a compatible parked vehicle.
