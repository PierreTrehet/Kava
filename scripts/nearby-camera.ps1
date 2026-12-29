#Requires -Version 7.4
<#
.SYNOPSIS
Teste le scanner de l'APK universel signé avec la caméra virtuelle d'un émulateur Android 16.
.DESCRIPTION
Lancer sous Windows, depuis la racine du projet. Nécessite la CLI Android,
l'image API 36 google_apis_playstore x86_64 et le paquet universel dans output/android.
Le PC écoute uniquement en boucle locale. Par défaut le catalogue est vide.
-Desktop utilise la fenêtre de test et envoie une vidéo synthétique sur deux.
-Streaming ajoute les deux sens de lecture à ce parcours avec l’APK signé.
Le profil Android du laboratoire est isolé et lancé en lecture seule.
-MobileVersion permet de vérifier un ancien APK local avec le PC actuel.
-UpgradeWebStreaming avec -MobileVersion 0.5.3 associe d’abord l’ancien APK,
puis installe la version actuelle sur le même profil de test. La lecture
du lien de démonstration de MDN nécessite Internet sur l’émulateur.
#>
[CmdletBinding()]
param(
    [string]$Sdk = $env:ANDROID_HOME,
    [ValidateRange(5554,5680)][int]$Port = 5668,
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$MobileVersion,
    [switch]$Desktop,
    [switch]$Streaming,
    [switch]$UpgradeWebStreaming
)
$ErrorActionPreference = 'Stop'
if ($Port % 2 -or !$IsWindows -or !$Sdk) { throw 'Windows, SDK et port pair requis.' }
if ($UpgradeWebStreaming) {
    $latest = (Get-Content package.json -Raw | ConvertFrom-Json).version
    if (!$MobileVersion -or [version]$MobileVersion -ge [version]$latest) { throw 'Ancien APK requis avec -MobileVersion.' }
    $upgrade = (Resolve-Path -LiteralPath "output/android/Kava-$latest-universal.apk").Path
    $Streaming = $true
}
if ($Streaming) { $Desktop = $true }
$repo = (Get-Location).Path
$version = $MobileVersion ? $MobileVersion : (Get-Content package.json -Raw | ConvertFrom-Json).version
$apk = (Resolve-Path -LiteralPath "output/android/Kava-$version-universal.apk").Path
$adb = (Resolve-Path -LiteralPath "$Sdk/platform-tools/adb.exe").Path
$manager = (Resolve-Path -LiteralPath "$Sdk/cmdline-tools/latest/bin/avdmanager.bat").Path
$emulator = (Resolve-Path -LiteralPath "$Sdk/emulator/emulator.exe").Path
$serial = "emulator-$Port"
$name = 'KavaCameraQA'
$pkg = 'com.kava.mobile'
$Sdk = (Resolve-Path -LiteralPath $Sdk).Path
$root = Join-Path $repo 'target/nearby-camera'
$lab = Join-Path $repo ('target/camera-lab-' + [guid]::NewGuid().ToString('N'))
foreach ($path in @($root,$lab)) {
    & git check-ignore -q -- $path
    if ($LASTEXITCODE) { throw 'Destination non ignorée par Git.' }
}
$null = New-Item -ItemType Directory -Force -Path $lab
if (!(Test-Path $root)) {
    $null = New-Item -ItemType Directory -Path $root
    Set-Content -LiteralPath "$root/fixture" -Value $name
}
if ((Get-Content -LiteralPath "$root/fixture" -Raw).Trim() -cne $name) { throw 'Profil inconnu.' }
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $_.Port -in @($Port,($Port+1)) }) { throw 'Port déjà utilisé.' }
function Invoke-ScannerAdb {
    $result = & $adb -s $serial @args
    if ($LASTEXITCODE) { throw 'Étape ADB en échec sur le profil de test.' }
    $result
}
function Assert-ScannerDevice {
    if (@(Invoke-ScannerAdb emu avd name)[0] -cne $name -or
        (Invoke-ScannerAdb shell getprop ro.kernel.qemu) -ne '1' -or
        (Invoke-ScannerAdb shell getprop ro.hardware) -notin @('ranchu','goldfish')) {
        throw 'Profil virtuel isolé requis.'
    }
}
function Get-ScannerNodes {
    $raw = (Invoke-ScannerAdb shell 'file=/data/local/tmp/kava-scanner.xml; : > "$file"; uiautomator dump "$file" >/dev/null && cat "$file"; : > "$file"') -join ''
    $begin = $raw.IndexOf('<hierarchy')
    $end = $raw.LastIndexOf('</hierarchy>')
    if ($begin -lt 0 -or $end -le $begin) { return }
    [xml]$xml = $raw.Substring($begin, $end + 12 - $begin)
    foreach ($node in $xml.SelectNodes('//node')) {
        if ($node.package -ne $pkg -or $node.bounds -notmatch '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') { continue }
        $x = ([int]$Matches[1] + [int]$Matches[3]) / 2
        $y = ([int]$Matches[2] + [int]$Matches[4]) / 2
        foreach ($word in @($node.text,$node.'content-desc')) {
            if ($word) { [pscustomobject]@{ Label=$word; X=[int]$x; Y=[int]$y } }
        }
    }
}
function Find-ScannerLabel([string]$Label,[switch]$Scroll,[switch]$Tap) {
    for ($step=0; $step -lt 7; $step++) {
        $nodes = @(Get-ScannerNodes)
        $hit = $nodes | Where-Object Label -CEQ $Label | Select-Object -First 1
        if ($hit -and (!$Scroll -or $hit.Y -le 1930)) {
            if ($Tap) { Invoke-ScannerAdb shell input tap $hit.X $hit.Y | Out-Null }
            return $nodes
        }
        if ($Scroll) { Invoke-ScannerAdb shell input swipe 530 1900 530 735 410 | Out-Null }
        Start-Sleep -Milliseconds 220
    }
    Write-Host "Libellés Kava visibles · $($nodes.Count)"
    throw "Commande non trouvée dans le profil de test · $Label"
}
function New-ScannerFrame {
    $matrix = Get-Content -LiteralPath "$lab/matrix.json" -Raw | ConvertFrom-Json
    $w = [int]$matrix.width
    if ($w -lt 21 -or $w -gt 177 -or $matrix.cells.Length -ne $w*$w) { throw 'Matrice invalide.' }
    # On the Pixel 6 virtual camera, the visible landscape crop is centred
    # on the first 720 x 720 square. Keep a quiet zone inside the scanner.
    $size = [int][Math]::Floor(224/$w)
    $image = [Drawing.Bitmap]::new(1280,720)
    $surface = [Drawing.Graphics]::FromImage($image)
    try {
        $surface.Clear([Drawing.Color]::White)
        for ($y=0; $y -lt $w; $y++) {
            for ($x=0; $x -lt $w; $x++) {
                if ($matrix.cells[$y*$w+$x] -eq '1') {
                    $surface.FillRectangle([Drawing.Brushes]::Black,
                        [int](360 - $size*$w/2) + $size*$x, [int](360 - $size*$w/2) + $size*$y, $size, $size)
                }
            }
        }
        $image.Save("$lab/frame.png", [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $surface.Dispose()
        $image.Dispose()
    }
}
function Wait-ScannerStage([string]$Stage) {
    $until = (Get-Date).AddSeconds(50)
    while (!(Test-Path -LiteralPath "$lab/$Stage") -and !$pc.HasExited -and (Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 160
    }
    if (!(Test-Path -LiteralPath "$lab/$Stage")) { throw "Étape Windows absente · $Stage" }
}
function Wait-ScannerPlayback([int]$State, [int]$Timeout = 20) {
    $until = (Get-Date).AddSeconds($Timeout)
    $actual = -1
    $position = 0
    do {
        $sessions = (Invoke-ScannerAdb shell dumpsys media_session) -join [char]10
        $current = (($sessions -split 'package=com\.kava\.mobile\r?\n',2)[1] -split 'package=',2)[0]
        if ($current -match 'state=PlaybackState \{state=(?:[A-Z_]+\()?(\d+)\)?, position=(\d+)') {
            $actual = [int]$Matches[1]
            $position = [int64]$Matches[2]
            if ($actual -eq $State) { return $position }
        }
        Start-Sleep -Milliseconds 250
    } until ((Get-Date) -gt $until)
    throw "Lecteur Media3 · état attendu $State, observé $actual à $position ms."
}
function Test-ScannerWebUpgrade {
    Wait-ScannerStage 'link'
    Assert-ScannerDevice
    # The file-only APK stays on the same paired PC. Do not scan again.
    $null = Find-ScannerLabel -Label 'Résultats · 1'
    Invoke-ScannerAdb install -r $upgrade
    if ((Invoke-ScannerAdb shell dumpsys package $pkg | Out-String) -notmatch ('versionName=' + [Regex]::Escape($latest) + '\b')) {
        throw 'Mise à niveau non confirmée.'
    }
    Set-Content -LiteralPath "$lab/upgraded" -Value 'ok'
    Wait-ScannerStage 'reopened'
    Assert-ScannerDevice
    Invoke-ScannerAdb shell am start -W -n "$pkg/com.kava.mobile.MainActivity" | Out-Null
    # Remembered pairings reconnect on startup. Requiring a manual button
    # would miss the usual case where it is already connected.
    $null = Find-ScannerLabel -Label 'Bibliothèque' -Tap
    $null = Find-ScannerLabel -Label 'PC uniquement' -Tap
    $null = Find-ScannerLabel -Label 'Résultats · 2'
    $nodes = Find-ScannerLabel -Label 'Fleur du PC' -Tap
    if (!($nodes | Where-Object Label -CEQ 'Direct Wi-Fi')) { throw 'Fichier déjà partagé absent.' }
    # An uncached public page goes through extraction on the upgraded APK.
    # Require actual player progress and a successful pause, even on a slow network.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try {
        $start = Wait-ScannerPlayback 3 -Timeout 60
    } catch {
        Assert-ScannerDevice
        $known = @(Get-ScannerNodes | Where-Object Label -In @('Réessayer','Fleur du PC','Reprendre','PC uniquement','Fermer le lecteur','Réduire le lecteur','Pause','Lecture'))
        Write-Host "État du lecteur de test · $(($known.Label | Select-Object -Unique) -join ', ')"
        $appPid = (Invoke-ScannerAdb shell pidof -s $pkg)
        if ($appPid -match '^\d+$') {
            # Restrict diagnostics to class names. No URLs, device data or pairing codes.
            $log = (Invoke-ScannerAdb logcat -d --pid=$appPid -t 300) -join [char]10
            $errors = [regex]::Matches($log,'\b(?:[A-Za-z]{2,45}Exception|ERROR_CODE_[A-Z_]+)\b')
            Write-Host "Diagnostics · $(($errors.Value | Select-Object -Unique) -join ', ')"
        }
        throw
    }
    Write-Host "Début de lecture en ligne après $($clock.ElapsedMilliseconds) ms."
    Start-Sleep -Milliseconds 700
    Invoke-ScannerAdb shell input keyevent KEYCODE_MEDIA_PAUSE
    $position = Wait-ScannerPlayback 2
    if ($position -le $start + 150) { throw 'La vidéo en ligne ne progresse pas.' }
    $null = Find-ScannerLabel -Label 'Fleur du PC'
    $null = Find-ScannerLabel -Label 'Réduire le lecteur' -Tap
    $null = Find-ScannerLabel -Label 'Fermer le lecteur' -Tap
    $files = @(Invoke-ScannerAdb shell 'find /sdcard/Movies/Kava -iname "*.mp4" -type f')
    if ($files.Count -ne 1) { throw 'Une deuxième copie a été créée.' }
    Set-Content -LiteralPath "$lab/link-played" -Value 'ok'
    Wait-ScannerStage 'link-removed'
    $null = Find-ScannerLabel -Label 'Résultats · 1'
    $left = Find-ScannerLabel -Label 'Direct Wi-Fi'
    if ($left | Where-Object Label -CEQ 'Fleur du PC') { throw 'Lien retiré encore visible.' }
    Set-Content -LiteralPath "$lab/link-gone" -Value 'ok'
    "OK · APK $version → $latest, reconnexion sans QR, lien du PC de $start à $position ms, retrait sans copie."
}
function Test-ScannerStreaming {
    Wait-ScannerStage 'stream'
    $null = Find-ScannerLabel -Label 'Actualiser' -Tap
    Invoke-ScannerAdb shell input keyevent KEYCODE_BACK
    $null = Find-ScannerLabel -Label 'Bibliothèque' -Tap
    $null = Find-ScannerLabel -Label 'PC uniquement' -Tap
    $null = Find-ScannerLabel -Label 'Résultats · 1'
    $nodes = Find-ScannerLabel -Label 'Direct Wi-Fi' -Tap
    if ($nodes | Where-Object Label -Match 'Mire de test') { throw 'Une copie locale apparaît dans le filtre distant.' }
    $start = Wait-ScannerPlayback 3
    Start-Sleep -Milliseconds 2000
    $null = Find-ScannerLabel -Label 'Pause' -Tap
    $position = Wait-ScannerPlayback 2
    if ($position -le $start + 300) { throw "La lecture reste à $position ms après démarrage à $start ms." }
    "OK · progression Media3 de $start à $position ms."
    $null = Find-ScannerLabel -Label 'Réduire le lecteur' -Tap
    $null = Find-ScannerLabel -Label 'Fermer le lecteur' -Tap
    $files = @(Invoke-ScannerAdb shell 'find /sdcard/Movies/Kava -iname "*.mp4" -type f')
    if ($files.Count -ne 1) { throw 'Fichier imprévu après lecture en streaming.' }
    'OK · filtre distant, lecture Android et aucune deuxième copie.'
    Set-Content -LiteralPath "$lab/played" -Value 'ok'
    if ($UpgradeWebStreaming) { Test-ScannerWebUpgrade }
    $null = Find-ScannerLabel -Label 'Réglages' -Tap
    $null = Find-ScannerLabel -Label 'Mon PC' -Scroll -Tap
    $null = Find-ScannerLabel -Label 'Streaming' -Tap
    $null = Find-ScannerLabel -Label 'Toute la bibliothèque'
    $null = Find-ScannerLabel -Label 'Partager' -Tap
    $null = Find-ScannerLabel -Label 'En streaming · 1'
    Set-Content -LiteralPath "$lab/publishing" -Value 'ok'
    Wait-ScannerStage 'matched'
    $null = Find-ScannerLabel -Label 'Arrêter' -Tap
    $null = Find-ScannerLabel -Label 'Partager'
    Set-Content -LiteralPath "$lab/unpublished" -Value 'ok'
    Wait-ScannerStage 'missing'
    'OK · détection de la copie et retrait depuis le téléphone.'
    $null = Find-ScannerLabel -Label 'Partager' -Tap
    $null = Find-ScannerLabel -Label 'En streaming · 1'
    Set-Content -LiteralPath "$lab/republished" -Value 'ok'
    Wait-ScannerStage 'playing'
    $null = Find-ScannerLabel -Label 'Arrêter' -Tap
    $null = Find-ScannerLabel -Label 'Partager'
    Set-Content -LiteralPath "$lab/withdrawn" -Value 'ok'
}
function Receive-ScannerVideo {
    $until = (Get-Date).AddSeconds(28)
    while (!(Test-Path "$lab/offer") -and !$pc.HasExited -and (Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 100
    }
    if (!(Test-Path -LiteralPath "$lab/offer")) { throw "Sélection Windows absente." }
    $sha = (Get-Content "$lab/offer" -Raw).Trim()
    if ($sha -notmatch '^[a-f0-9]{64}$') { throw "Empreinte de test invalide." }
    $tab = Get-ScannerNodes | Where-Object Label -Match '^Réception( · 1)?$' | Select-Object -First 1
    if (!$tab) { throw "Réception absente." }
    Invoke-ScannerAdb shell input tap $tab.X $tab.Y
    $null = Find-ScannerLabel -Label 'Actualiser les réceptions' -Tap
    $nodes = Find-ScannerLabel -Label 'Voir les titres' -Tap
    if (![bool]($nodes | Where-Object Label -Match 'Mire de test') -or ($nodes | Where-Object Label -Match 'Reste sur ce PC|Direct Wi-Fi')) {
        throw 'La sélection reçue ne correspond pas au choix.'
    }
    $null = Find-ScannerLabel -Label 'Comparer' -Tap
    $null = Find-ScannerLabel -Label 'Recevoir' -Tap
    $until = (Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 500
        $files = @(Invoke-ScannerAdb shell 'if test -d /sdcard/Movies/Kava; then find /sdcard/Movies/Kava -iname "*.mp4" -type f -exec sha256sum {} \;; fi')
    } until (($files.Count -eq 1 -and $files[0].StartsWith($sha)) -or (Get-Date) -gt $until)
    if ($files.Count -ne 1 -or !$files[0].StartsWith($sha)) { throw 'Fichier incomplet ou différent après réception.' }
    Set-Content -LiteralPath "$lab/received" -Value 'ok'
    'OK · un seul fichier reçu, empreinte identique à la vidéo choisie sur le PC.'
}
if ($Desktop) {
    $node = (Get-Command node.exe).Source
    $driver = (Resolve-Path -LiteralPath 'scripts/nearby-desktop.mjs').Path
    $vars = @{
        KAVA_NEARBY_CAMERA_LAB = $lab
        KAVA_NEARBY_CAMERA_STREAMING = ($Streaming ? '1' : '0')
        KAVA_NEARBY_CAMERA_UPGRADE = ($UpgradeWebStreaming ? '1' : '0')
    }
} else {
    $artifacts = & cargo test --locked --manifest-path src-tauri/Cargo.toml --bin kava --no-run --message-format=json-render-diagnostics |
        ForEach-Object { ConvertFrom-Json -InputObject $_ -AsHashtable } |
        Where-Object { $_.reason -eq 'compiler-artifact' -and $_.target.name -eq 'kava' -and
            $_.profile.test -and $_.executable }
    if ($LASTEXITCODE -or @($artifacts).Count -ne 1) { throw 'Compilation de la cible Rust en échec.' }
    $binary = (Resolve-Path -LiteralPath $artifacts.executable).Path
    $build = Split-Path -Parent $binary
    while (!(Test-Path -LiteralPath (Join-Path $build 'WebView2Loader.dll'))) {
        $build = Split-Path -Parent $build
        if (!$build) { throw 'WebView2Loader.dll absent du répertoire de compilation.' }
    }
    Copy-Item -LiteralPath $binary -Destination "$lab/lab.exe"
    $vars = @{
        PATH = $build
        KAVA_NEARBY_CAMERA_LAB = $lab
        KAVA_TEST_DATA_DIR = "$lab/isolated"
        KAVA_TEST_HOME = $lab
        RUST_BACKTRACE = '0'
    }
}
$prior = @{}
$settings = @{
    ANDROID_HOME=$Sdk; ANDROID_SDK_ROOT=$Sdk
    ANDROID_AVD_HOME="$root\avd"; ANDROID_USER_HOME="$root\android"; ANDROID_EMULATOR_HOME="$root\android"
    USERPROFILE="$root\home"; HOME="$root\home"; HOMEPATH="$($root.Substring(2))\home"
}
foreach ($key in $settings.Keys) {
    $prior[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
    [Environment]::SetEnvironmentVariable($key,$settings[$key],'Process')
}
$pc=$null
$device=$null
try {
    $null = New-Item -ItemType Directory -Force -Path $env:ANDROID_AVD_HOME,$env:ANDROID_USER_HOME,$env:USERPROFILE
    $profile = Join-Path $env:ANDROID_AVD_HOME "$name.avd"
    $cfg = Join-Path $env:ANDROID_AVD_HOME "$name.ini"
    if (!(Test-Path -LiteralPath $cfg)) {
        'no' | & $manager create avd --name $name --package 'system-images;android-36;google_apis_playstore;x86_64' --device pixel_6 --path $profile *> "$lab/avd.log"
        if ($LASTEXITCODE) { throw 'Création du profil impossible.' }
    }
    if ((Get-Content -LiteralPath $cfg) -notcontains "path=$profile") { throw 'Chemin du profil incorrect.' }
    & $adb start-server
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
            Where-Object { $_.Port -in @($Port,($Port+1)) }) { throw 'Port déjà utilisé.' }
    if ($Desktop) {
        # Pass only the emulator's private SDK profile to the emulator.
        # WebView2 keeps its own test folder in the desktop harness.
        foreach ($key in $prior.Keys) { $vars[$key]=$prior[$key] }
        $pc = Start-Process -FilePath $node -WorkingDirectory $repo -Environment $vars -WindowStyle Hidden -PassThru -ArgumentList @(
            ('"' + $driver + '"')
        ) -RedirectStandardOutput "$lab/pc.out" -RedirectStandardError "$lab/pc.err"
        $until = (Get-Date).AddSeconds(45)
        while (!(Test-Path -LiteralPath "$lab/frame.png") -and (Get-Date) -lt $until -and !$pc.HasExited) {
            Start-Sleep -Milliseconds 100
        }
        if (!(Test-Path -LiteralPath "$lab/frame.png")) { throw 'Le QR de la fenêtre de test est absent.' }
    } else {
        $pc = Start-Process -FilePath "$lab/lab.exe" -WorkingDirectory $lab -Environment $vars -WindowStyle Hidden -PassThru -ArgumentList @(
            'nearby::lab::android_camera','--ignored','--exact','--nocapture'
        ) -RedirectStandardOutput "$lab/pc.out" -RedirectStandardError "$lab/pc.err"
        $until = (Get-Date).AddSeconds(15)
        while (!(Test-Path -LiteralPath "$lab/matrix.json") -and (Get-Date) -lt $until -and !$pc.HasExited) {
            Start-Sleep -Milliseconds 80
        }
        if (!(Test-Path -LiteralPath "$lab/matrix.json")) { throw 'Le serveur de test ne démarre pas.' }
        New-ScannerFrame
    }
    'PC isolé · QR généré pour la caméra virtuelle.'
    $device = Start-Process -FilePath $emulator -WorkingDirectory $lab -WindowStyle Hidden -PassThru -ArgumentList @(
        '-avd',$name,'-port',$Port,'-no-window','-no-audio','-no-boot-anim','-no-snapshot','-read-only',
        '-gpu','host','-feature','-Vulkan','-memory','3072','-cores','2','-camera-back',('"imagefile:' + $lab + '\frame.png"'),'-camera-front','none',
        '-no-metrics'
    ) -RedirectStandardOutput "$lab/emulator.out" -RedirectStandardError "$lab/emulator.err"
    $until=(Get-Date).AddSeconds(84)
    while ((Get-Date) -lt $until) {
        $boot=(& $adb -s $serial shell getprop sys.boot_completed 2>$null)
        if ($boot -eq '1') { break }
        if ($device.HasExited) { throw 'Émulateur arrêté.' }
        Start-Sleep -Seconds 1
    }
    if ($boot -ne '1') { throw 'Émulateur trop lent pour cette invitation.' }
    Assert-ScannerDevice
    if ((Invoke-ScannerAdb shell pm list packages $pkg) -contains "package:$pkg") { throw 'Profil non vierge.' }
    Invoke-ScannerAdb shell input keyevent KEYCODE_WAKEUP
    Invoke-ScannerAdb shell wm dismiss-keyguard
    Invoke-ScannerAdb install $apk
    if ((Invoke-ScannerAdb shell dumpsys package $pkg | Out-String) -notmatch ('versionName=' + [Regex]::Escape($version) + '\b')) { throw 'Version incorrecte.' }
    Invoke-ScannerAdb shell pm grant $pkg android.permission.CAMERA
    if ($Streaming) { Invoke-ScannerAdb shell pm grant $pkg android.permission.POST_NOTIFICATIONS }
    Invoke-ScannerAdb shell am start -W -n "$pkg/com.kava.mobile.MainActivity" | Out-Null
    $null=Find-ScannerLabel -Label 'Réglages' -Tap
    'Navigation dans les réglages.'
    $null=Find-ScannerLabel -Label 'Mon PC' -Scroll -Tap
    'Ouverture de la liaison.'
    $null=Find-ScannerLabel -Label 'Scanner le QR du PC' -Tap
    'Scanner ouvert depuis les réglages.'
    $nodes=Find-ScannerLabel -Label 'Même code'
    $code=@($nodes | Where-Object Label -Match '^[0-9A-F]{4} [0-9A-F]{4}$')
    if ($code.Count -ne 1) { throw 'Code non visible.' }
    Set-Content -LiteralPath "$lab/displayed.tmp" -Value $code[0].Label.Replace(' ','') -Encoding utf8 -NoNewline
    [IO.File]::Move((Join-Path $lab 'displayed.tmp'), (Join-Path $lab 'confirmed.txt'))
    $button=$nodes | Where-Object Label -CEQ 'Même code' | Select-Object -First 1
    Invoke-ScannerAdb shell input tap $button.X $button.Y
    $null=Find-ScannerLabel -Label 'PC associé. Sur Windows, choisis les titres à partager.'
    Set-Content -LiteralPath "$lab/seen" -Value 'ok'
    if ($Desktop) { Receive-ScannerVideo }
    if ($Streaming) { Test-ScannerStreaming }
    if (!$pc.WaitForExit(30000) -or $pc.ExitCode -ne 0) { throw 'Échec de la vérification côté PC.' }
    'OK · caméra virtuelle, code vérifié et révocation.'
} finally {
    if ($device -and !$device.HasExited) {
        if ((& $adb -s $serial emu avd name 2>$null | Select-Object -First 1) -ceq $name) {
            & $adb -s $serial emu kill | Out-Null
            $null=$device.WaitForExit(12000)
        }
    }
    if ($Desktop -and $pc) {
        if (!$pc.HasExited) {
            Set-Content -LiteralPath "$lab/abort" -Value 'end'
            $null = $pc.WaitForExit(20000)
        }
        Get-Content -LiteralPath "$lab/pc.out" | Where-Object { $_ -match '^OK ·' }
        Get-Content -LiteralPath "$lab/pc.err" | Where-Object { $_ -match '^Étape en échec' }
    }
    if ($pc -and !$pc.HasExited) { $pc.Kill(); $null=$pc.WaitForExit(5000) }
    foreach ($key in $prior.Keys) { [Environment]::SetEnvironmentVariable($key,$prior[$key],'Process') }
    foreach ($file in @('lab.exe','matrix.json','pending.json','confirmed.txt','displayed.tmp','frame.png','frame.png.new')) {
        $target=Join-Path $lab $file
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
    }
}
