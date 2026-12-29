#Requires -Version 7.4
<#
.SYNOPSIS
Teste la liaison réelle Windows ↔ Android sur un émulateur jetable KavaNearbyQA50, KavaNearbyQA51 ou KavaNearbyQA52.
.DESCRIPTION
Lancer depuis la racine du dépôt avec le SDK Android dans ANDROID_HOME.
Préparer les outils Windows et les APK Debug pour l’AVD x86_64.
    npm.cmd run runtime:windows
    .\android\gradlew.bat -p android :app:assembleDebug :app:assembleDebugAndroidTest -PkavaAbis=x86_64
    pwsh -File .\scripts\nearby-interop.ps1 -Serial emulator-5652

Le premier lancement exige un profil sans com.kava.mobile.debug.
-ResetOwnTestProfile autorise la réinitialisation de ce seul paquet quand
il porte le marqueur du labo. Ne jamais employer un profil personnel.
-CaptureInterface teste la bibliothèque connectée, la lecture sans copie,
les filtres hors ligne, les choix de réception et les ordres en conflit.
-Chrome déclenche la première offre depuis le panneau Chromium isolé et attend
son reçu après l’interruption et la reprise sur Android. Construire aussi
Kava Windows en mode debug et préparer Playwright. Le pont utilise les
entrées et sorties standard du vrai moteur sans toucher au registre personnel.
-Cast lance à la place une recette dédiée au flux PC vers un récepteur simulé.
Le téléphone commande le PC par HTTPS et lit le fichier local comme le ferait
une TV. Le test vérifie le renouvellement, la fermeture et la révocation.

Le serveur Rust de test écoute sur la boucle locale. La matrice du QR passe par
l’entrée standard d’ADB. Android la lit avec ZXing. Aucun secret sur la ligne de
commande et aucune caméra physique requise.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^emulator-[0-9]{4,5}$')][string]$Serial,
    [ValidateSet('KavaNearbyQA50','KavaNearbyQA51','KavaNearbyQA52')][string]$AvdName = 'KavaNearbyQA50',
    [string]$ApkRoot = 'android/app/build/outputs/apk',
    [switch]$ResetOwnTestProfile,
    [switch]$CaptureInterface,
    [switch]$Chrome,
    [switch]$Cast
)
$ErrorActionPreference = 'Stop'
if ($Cast -and ($Chrome -or $CaptureInterface)) { throw 'Utilisez -Cast seul pour la recette TV.' }
$rustCase = if ($Cast) { 'nearby::cast_tests::android_cast_interop' } else { 'nearby::lab::android_interop' }
$phoneCase = if ($Cast) { 'com.kava.mobile.NearbyCastInteropTest' } else { 'com.kava.mobile.NearbyInteropTest' }
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if ((Get-Location).Path -ne $repo) { throw 'Lancez ce script à la racine de Kava.' }
if (!$IsWindows -or !$env:ANDROID_HOME) { throw 'Windows, PowerShell 7.4 et ANDROID_HOME sont requis.' }
$adb = (Resolve-Path -LiteralPath (Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe')).Path
$debugApp = 'com.kava.mobile.debug'
$testsApp = 'com.kava.mobile.debug.test'
$marker = 'files/.kava-nearby-synthetic'
function Invoke-NearbyLabAdb {
    & $adb -s $Serial @args
    if ($LASTEXITCODE) { throw 'Étape ADB en échec sur le profil de test.' }
}
function Assert-NearbyLabDevice {
    $name = @(Invoke-NearbyLabAdb emu avd name)[0]
    if ($name -cne $avdName -or (Invoke-NearbyLabAdb shell getprop ro.kernel.qemu) -ne '1' -or
        (Invoke-NearbyLabAdb shell getprop ro.hardware) -notin @('ranchu', 'goldfish')) {
        throw "Un émulateur jetable nommé $AvdName est requis."
    }
}
Assert-NearbyLabDevice
$apk = (Resolve-Path -LiteralPath (Join-Path $ApkRoot 'debug/app-debug.apk')).Path
$test = (Resolve-Path -LiteralPath (Join-Path $ApkRoot 'androidTest/debug/app-debug-androidTest.apk')).Path
$probe = (Resolve-Path -LiteralPath 'src-tauri/resources/bin/win-x64/ffprobe.exe').Path
$ffmpeg = (Resolve-Path -LiteralPath 'src-tauri/resources/bin/win-x64/ffmpeg.exe').Path
$manifest = 'src-tauri/Cargo.toml'
$artifacts = & cargo test --locked --manifest-path $manifest --bin kava --no-run --message-format=json-render-diagnostics |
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
$lab = Join-Path $repo ('target/nearby-lab-' + [guid]::NewGuid().ToString('N'))
& git check-ignore -q -- $lab
if ($LASTEXITCODE) { throw 'Le répertoire du labo doit rester ignoré par Git.' }
$null = New-Item -Type Directory -Path $lab
Set-Content -LiteralPath "$lab/isolated.emulator" -Value $avdName
& $ffmpeg -v error -nostdin -f lavfi -i 'testsrc2=size=640x360:rate=24:duration=16' -an -c:v libx264 -threads 2 -preset ultrafast -crf 18 -movflags +faststart "$lab/clip.mp4"
if ($LASTEXITCODE -or (Get-Item -LiteralPath "$lab/clip.mp4").Length -le 2097152) {
    throw 'Génération de la vidéo synthétique en échec.'
}
& $ffmpeg -v error -nostdin -f lavfi -i 'anullsrc=sample_rate=16000:channel_layout=mono' -t 1 -c:a pcm_s16le "$lab/page.wav"
if ($LASTEXITCODE) { throw 'Génération du fichier silencieux en échec.' }
if ($CaptureInterface) {
    & $ffmpeg -v error -nostdin -f lavfi -i 'anullsrc=sample_rate=16000:channel_layout=mono:d=24' `
        -f lavfi -i 'testsrc=size=320x320:rate=1:duration=1' -map '0:a' -map '1:v' `
        -c:a libmp3lame -b:a 64k -c:v mjpeg -disposition:v:0 attached_pic "$lab/stream.mp3"
    if ($LASTEXITCODE) { throw 'Génération du fichier de streaming en échec.' }
}
Assert-NearbyLabDevice
$previous = @(Invoke-NearbyLabAdb shell pm list packages $debugApp)
if ($previous -contains "package:$debugApp") {
    if (!$ResetOwnTestProfile) { throw 'Utilisez un profil neuf ou -ResetOwnTestProfile sur le labo précédent.' }
    # On older Android versions test is a shell built-in only.
    Invoke-NearbyLabAdb shell "run-as $debugApp /system/bin/sh -c 'test -f $marker'"
    Assert-NearbyLabDevice
    Invoke-NearbyLabAdb shell pm clear $debugApp
} elseif ($previous -contains "package:$testsApp") {
    throw "Un ancien paquet d’instrumentation existe. Utilisez un autre profil jetable."
}
Invoke-NearbyLabAdb install -r -t $apk
Invoke-NearbyLabAdb shell run-as $debugApp mkdir -p files
Invoke-NearbyLabAdb shell run-as $debugApp touch $marker
Invoke-NearbyLabAdb install -r -t $test
$vars = @{
    PATH = $build
    KAVA_NEARBY_LAB = $lab
    KAVA_NEARBY_TEST_FFPROBE = $probe
    KAVA_NEARBY_TEST_FFMPEG = $ffmpeg
    KAVA_TEST_DATA_DIR = "$lab/isolated"
    KAVA_TEST_HOME = $lab
    RUST_BACKTRACE = '0'
}
$panel = $null
if ($Chrome) {
    Set-Content -LiteralPath "$lab/chrome.enabled" -Value 'Chromium'
}
Copy-Item -LiteralPath $binary -Destination "$lab/lab.exe"
$proc = Start-Process -FilePath "$lab/lab.exe" -WorkingDirectory $lab -Environment $vars -WindowStyle Hidden -PassThru -ArgumentList @(
    $rustCase, '--ignored', '--exact', '--nocapture'
) -RedirectStandardOutput "$lab/pc.out" -RedirectStandardError "$lab/pc.err"
try {
    $until = (Get-Date).AddSeconds(30)
    while (!(Test-Path "$lab/qr.json") -and (Get-Date) -lt $until -and !$proc.HasExited) {
        Start-Sleep -Milliseconds 250
    }
    if (!(Test-Path "$lab/qr.json")) { throw 'Démarrage du serveur de test en échec.' }
    if ($Chrome) {
        $panel = Start-Process -FilePath (Get-Command node.exe).Source -WorkingDirectory $repo -WindowStyle Hidden -PassThru -Environment @{
            KAVA_NEARBY_LAB = $lab
            KAVA_CHROME_TEST_OUTPUT = "$lab/chrome"
        } -ArgumentList @(
            'scripts/chrome-smoke.mjs', '--native-isolated', '--nearby'
        ) -RedirectStandardOutput "$lab/panel.out" -RedirectStandardError "$lab/panel.err"
        $until = (Get-Date).AddSeconds(55)
        while (!(Test-Path "$lab/chrome.ready") -and (Get-Date) -lt $until -and !$panel.HasExited) {
            Start-Sleep -Milliseconds 200
        }
        if (!(Test-Path "$lab/chrome.ready")) { throw 'Panneau non connecté. Vérifiez panel.err.' }
    }
    $secret = Start-Process $adb -WorkingDirectory $lab -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
        '-s', $Serial, 'shell', '-T', 'run-as', $debugApp, 'dd', 'of=files/nearby-lab.json', 'bs=8192'
    ) -RedirectStandardInput "$lab/qr.json" -RedirectStandardOutput "$lab/qr.out" -RedirectStandardError "$lab/qr.err"
    if ($secret.ExitCode) { throw 'Écriture du QR sur le profil de test impossible.' }
    $hash = ((Invoke-NearbyLabAdb shell run-as $debugApp sha256sum files/nearby-lab.json) -split ' ')[0]
    if ($hash -ne (Get-FileHash -LiteralPath "$lab/qr.json" -Algorithm SHA256).Hash) {
        throw 'Code de test tronqué.'
    }
    $ui = if ($CaptureInterface) { 'yes' } else { 'no' }
    $run = Invoke-NearbyLabAdb shell am instrument -w -r -e kavaNearbyLab $avdName -e kavaNearbyInterface $ui -e class $phoneCase "$testsApp/androidx.test.runner.AndroidJUnitRunner" |
        ForEach-Object { $_ -replace '\{.*"cells".*$', '(interne)' }
    $run | Set-Content -LiteralPath "$lab/phone.out"
    Set-Content -LiteralPath "$lab/complete.emulator" -Value $avdName
    if ($CaptureInterface) {
        Assert-NearbyLabDevice
        foreach ($name in 'library','pc','pc-menu','pc-device','mini','mini-audio','offline','catalog','filtered','local','batch','order','sending') {
            $image = Start-Process $adb -WorkingDirectory $lab -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
                '-s', $Serial, 'exec-out', 'run-as', $debugApp, 'cat', "files/nearby-$name.png"
            ) -RedirectStandardOutput "$lab/$name.png" -RedirectStandardError "$lab/$name.err"
            if ($image.ExitCode -or (Get-Item -LiteralPath "$lab/$name.png").Length -lt 1024) {
                throw "Capture de contrôle absente ($name). Vérifiez phone.out."
            }
        }
    }
    if (!($run -match 'OK \(1 test\)')) { throw 'Instrumentation Android en échec.' }
    if (!$proc.WaitForExit(30000)) { throw 'Le serveur de test attend une étape.' }
    if ($proc.ExitCode -or !((Get-Content -LiteralPath "$lab/pc.out") -match '1 passed')) {
        throw 'Test Windows en échec.'
    }
    if ($Chrome) {
        if (!$panel.WaitForExit(15000) -or $panel.ExitCode -or !(Test-Path "$lab/chrome/received.png")) {
            throw 'Reçu du panneau absent. Vérifiez panel.err.'
        }
        Get-Content "$lab/panel.out"
    }
    "Échange Android et Windows vérifié. Résultats dans $lab"
} catch {
    Write-Warning "Consultez phone.out, pc.out et pc.err dans $lab"
    throw
} finally {
    if ($panel -and !$panel.HasExited) {
        Set-Content -LiteralPath "$lab/chrome.cancel" -Value 'stop'
        if (!$panel.WaitForExit(25000)) { Stop-Process -InputObject $panel }
    }
    if (!$proc.HasExited) {
        Stop-Process -InputObject $proc
        $null = $proc.WaitForExit(5000)
    }
    foreach ($item in @('qr.json', 'pending.json', 'lab.exe')) {
        $file = Join-Path $lab $item
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}
