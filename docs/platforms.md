# Supported platforms

On Windows, open **Transfers → Supported platforms** and select **Check all 1,031 platforms**. Kava runs yt-dlp and refreshes the counts. Search by name, domain or URL. Select a count to filter the list, then open a service to see which types of links it handles. **Analyze this link** takes a pasted URL back to Transfers.

![Supported platforms on Windows showing 1,031 services, status filters and the search field](images/en/platforms.png)

## How to read the results

Kava checks whether the installed engine recognizes each type of link. Access to a specific video can still depend on the account, region, format and availability of the original post.

Each service contributes to one status count. The following results come from a clean profile with yt-dlp 2026.12.12 on December 22, 2026 at 02:47 UTC. Refresh the directory for the current results on your PC.

| Status | Services | What the check found |
| --- | ---: | --- |
| No reported issues | 925 | The engine recognized the listed link types and Kava found no reported issues. |
| Issues | 8 | Some link types were missing, had a reported issue or no longer matched their examples. A recent service error can also trigger this status. |
| Unavailable | 98 | Every listed link type was missing from the engine or flagged as broken by yt-dlp. |
| **All** | **1,031** | **The check covered every service in the directory.** |

**Successful tests on this PC** is an independent filter. It includes services with a recent successful video test, analysis or download. In this snapshot, Kava detected formats for all three test videos on YouTube, X and Instagram. yt-dlp also reported a problem with Instagram profile links. Instagram therefore appeared under both **Issues** and **Successful tests on this PC**.

When you paste a URL, Kava shows the status of that link type if it can identify it. You can still try to analyze a link with a warning. Kava displays separate messages for unlisted services, links the engine rejects and protected content.

## What Kava checks

1. **Local recognition.** At startup and on request, Kava runs [yt-dlp](https://github.com/yt-dlp/yt-dlp#general-options) with `--list-extractors --batch-file`. It writes built-in sample URLs to a temporary file. The engine matches them to extractors without visiting the sites.
2. **Directory coverage.** Of the reference engine’s 1,755 entries, 15 serve internal purposes or reject certain addresses. Kava matched 1,732 sample URLs to their expected extractors and confirmed the presence of eight embedded players with no standalone URL. These 1,740 entries represent 1,031 services.
3. **Reported issues.** Kava reads the installed engine’s list of broken extractors. It also checks [yt-dlp’s public report](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) on a manual refresh or at startup if automatic updates are enabled. That report flagged 134 link types in the December snapshot. The status check sends no library URLs. Media tool updates follow a separate seven-day schedule.
4. **Optional video tests.** Select **Video tests → Test the 3 videos** to check available formats for three fixed public posts on YouTube, X and Instagram. This contacts the sites without using your account or browser cookies and saves no media. **Also test on startup, at most once a day** enables the same network check automatically. Separate [source tests](product-review.md#source-tests) cover downloading and playback.
5. **Recent local results.** Kava uses actual analyses and downloads to refine its assessment. Private or deleted media, a connection problem or a local conversion error alone cannot establish a service outage. A successful download clears a transfer warning for the same link type. Analysis alone cannot confirm that downloads work again.

The status tracker stores link types, results and times locally. It omits pasted URLs and titles. The queue and library keep their own histories. Analysis and video test results remain valid for 24 hours, successful downloads and published issues for 48 hours, and observed service errors for six hours. If a check is incomplete, Kava flags it and keeps any results that are still valid.

## Instagram Stories

On Windows and Android, a shared video story opens on its own. Choose **All available video stories** to see the other videos still accessible on that account. A Highlights link opens only the selected collection. Kava excludes photos and tracks your selection by video ID, so a change in order cannot substitute another story. A story can still expire before the transfer finishes. The [Android guide](android.md) uses English translations for the app’s French controls.

For a single story, paste the link and select **Download as MP4**. Kava defaults to video with sound even if you normally choose MP3. It keeps the original audio and video together in one MP4 per story, combining separate tracks or changing the container as needed. Compatible tracks pass through without re-encoding.

Stories flagged for music added on Instagram or missing usable audio stay disabled, even with **Select all**. Kava checks for an audio signal before marking a file complete. A missing or entirely silent track fails the check. Kava never adds replacement audio. The check cannot judge clarity or sound quality.

If Instagram requires authentication, select **Sign in to Instagram** or open **Settings → Connected accounts**. The local session survives restarts while it remains valid. You can disconnect in Settings. Account permissions and Instagram’s own verification steps still apply. Only download media you have permission to save.

### Offline checks

From the repository root, [prepare the Windows tools](windows-packaging.md#prepare-the-tools), then run the offline audio check in PowerShell.

```powershell
pwsh -File scripts/test-instagram-audio.ps1
```

The script uses the bundled executables, a simulated page and the test signal in `public/sample-tone.wav`. It compares track hashes before and after processing a direct MP4, a MOV, separate tracks and a mixed collection. For the [Android emulator tests](android.md#test-on-an-emulator), copy all five fixtures from `target/instagram-audio/` into `files/story-test/` in a dedicated debug profile. `InstagramAudioTest` requires `picture.mp4`, `sound.m4a`, `direct.mp4`, `silence.mp4` and `direct.mov`. Use the bundled engine with no active Instagram session and set `kavaStoryAudio=yes`. The test supplies a synthetic session.

After [building Android](android.md#build-on-windows), run the shared extractor tests against the copy of yt-dlp packaged for the APK.

```sh
python3 -B scripts/test-instagram-stories.py
```

## Logos and domains

The [logo registry](platform-logos.csv) has one row per service. The icons come from publishers’ websites, apps, documentation or public accounts. Each image record includes the source URL, local filename and SHA-256 digest. The icons identify services. Trademarks belong to their respective owners.

- 996 services have local images, including all 12 featured services. All 996 files decoded successfully in Edge during the directory review.
- 35 services use a neutral icon because their visual identity could not be verified. Their image fields are blank.
- Kava maps 113 additional domains to existing service names locally. It matches complete subdomain labels.

Kava ships the directory names and logos with the app. Startup checks refresh known link types against the installed engine. A newly supported site may work before it gets a directory entry.

## Run the checks on Windows

From the repository root on Windows x64, install dependencies with `npm.cmd ci` and prepare the tools with `npm.cmd run runtime:windows`.

| Command | Coverage |
| --- | --- |
| `npm.cmd test` | Directory coverage, logos, status rules, link variants and expiry times |
| `npm.cmd run test:platforms:offline` | Prepared engine, extractors and sample URLs without network access |
| `npm.cmd run test:platforms` | The same checks plus the public report and format detection for the three test videos |
| `npm.cmd run preview:platforms` | Local preview with real platform checks and simulated downloads and library |
| `npm.cmd run test:browser` | Filters, error recovery and MP4 selection in Expert mode using a simulated desktop bridge |
| `npm.cmd run test:download` | End-to-end local transfer with synthetic media, yt-dlp, FFmpeg and FFprobe |
| `npm.cmd run test:sources` | Optional download and playback of four temporary test files |
