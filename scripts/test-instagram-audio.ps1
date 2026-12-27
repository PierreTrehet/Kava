# Offline native Windows check. Requires the same tools as the Windows app.
# The optional emulator test uses the five tiny input files under target/instagram-audio.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path "$PSScriptRoot/..").Path
$tools = Join-Path $root 'src-tauri/resources/bin/win-x64'
$ffmpeg = Join-Path $tools 'ffmpeg.exe'
$probe = Join-Path $tools 'ffprobe.exe'
$engine = Join-Path $tools 'yt-dlp.exe'
$dir = Join-Path $root 'target/instagram-audio'
$plugin = Join-Path $dir 'plugins/kava/yt_dlp_plugins/extractor'
New-Item -ItemType Directory -Path $plugin -Force | Out-Null
$fixture = Get-Content -Raw "$root/android/app/src/androidTest/assets/story_offline.py"
$extractor = Get-Content -Raw "$root/shared/kava_stories.py"
# This private test module replaces the network transport for this process only.
$stub = 'from pathlib import Path' + [Environment]::NewLine + 'media_dir = Path(__file__).resolve().parents[4]'
[IO.File]::WriteAllText("$plugin/kava_stories.py", (($stub, $fixture, $extractor) -join [Environment]::NewLine))
$ff = @('-nostdin', '-hide_banner', '-loglevel', 'error', '-y')
& $ffmpeg @ff -f lavfi -i 'color=c=black:s=180x320:r=24:d=1' -an -c:v libx264 -pix_fmt yuv420p -movflags +faststart "$dir/picture.mp4"
& $ffmpeg @ff -i "$root/public/sample-tone.wav" -vn -c:a aac -movflags +faststart "$dir/sound.m4a"
& $ffmpeg @ff -i "$dir/picture.mp4" -i "$dir/sound.m4a" -c copy -movflags +faststart "$dir/direct.mp4"
& $ffmpeg @ff -i "$dir/direct.mp4" -c copy "$dir/direct.mov"
& $ffmpeg @ff -i "$dir/direct.mp4" -c:v copy -af volume=0 -c:a aac "$dir/silence.mp4"
$common = @(
    '--ignore-config', '--no-cache-dir', '--no-warnings', '--no-plugin-dirs',
    '--plugin-dirs', "$dir/plugins", '--use-extractors', 'kava:instagram:story',
    '--ffmpeg-location', $ffmpeg, '--proxy', 'http://127.0.0.1:1'
)
$link = 'https://www.instagram.com/stories/demo/'
$tray = & $engine @common --flat-playlist --dump-single-json --skip-download -- $link | ConvertFrom-Json -AsHashtable
if (($tray.entries.id -join ',') -ne 'q,r,s,t,u,v' -or
    (($tray.entries | Where-Object kava_audio_issue).id -join ',') -ne 's,t' -or
    $tray.entries[3].kava_audio_issue -ne 'music') {
    throw 'Unexpected audio status or order of the synthetic tray'
}
$download = @('--force-overwrites', '--quiet', '--merge-output-format', 'mp4', '--remux-video', 'mp4', '--add-metadata')
$selected = & $engine @common --simulate --print '%(id)s' --match-filters 'id~=^(?:q|r|v)$' -- $link
if (($selected -join ',') -ne 'q,r,v') { throw 'Unexpected collection selection' }
& $engine @common @download -o "$dir/single.%(ext)s" --no-playlist -f 'dash-picture+dash-sound' -- "$($link)43/"
& $engine @common @download -o "$dir/remux.%(ext)s" --no-playlist -f 'direct' -- "$($link)47/"
& $engine @common @download -o "$dir/collection-%(id)s.%(ext)s" --extractor-args 'KavaInstagramStory:selected=q,r' --match-filters 'id~=^(?:q|r)$' -f 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b' -- $link
function Get-KavaStreamHash([string]$File, [string]$Stream) {
    & $ffmpeg @ff -protocol_whitelist file -i $File -map $Stream -c copy -f hash -hash sha256 -
}
$videoHash = Get-KavaStreamHash "$dir/picture.mp4" '0:V:0'
$audioHash = Get-KavaStreamHash "$dir/sound.m4a" '0:a:0'
foreach ($name in 'single', 'remux', 'collection-q', 'collection-r') {
    $output = Join-Path $dir "$name.mp4"
    $info = & $probe -v error -show_entries 'stream=codec_name,codec_type:format_tags=major_brand' -of json $output | ConvertFrom-Json
    if ($info.format.tags.major_brand -notmatch '^(iso|mp4)' -or (Test-Path "$dir/$name.mov")) {
        throw "Expected one MP4 file for $name"
    }
    if ((Get-KavaStreamHash $output '0:V:0') -ne $videoHash -or (Get-KavaStreamHash $output '0:a:0') -ne $audioHash) {
        throw "Original video or audio packets changed in $name"
    }
    if ($info.streams.Count -ne 2 -or 'h264' -notin $info.streams.codec_name -or 'aac' -notin $info.streams.codec_name) {
        throw "Expected a video and an audio stream in $name"
    }
    $summary = & $ffmpeg -hide_banner -nostdin -nostats -v info -protocol_whitelist file -i $output -map 0:V:0 -c:v copy -map '0:a:0?' -af volumedetect -f null - 2>&1
    $match = [regex]::Match(($summary -join [Environment]::NewLine), 'max_volume: (-?[\d.]+) dB')
    if (!$match.Success -or [double]$match.Groups[1].Value -le -91) { throw "Silent output $name" }
    Write-Output "$name.mp4 H.264 + AAC, original packets verified, $($match.Value)"
}
Write-Output 'Native story checks passed. All inputs were local.'
