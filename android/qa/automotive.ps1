# Run after installing the dedicated debug APKs built with -I qa/automotive.gradle.
# Operate the actual AAOS media host, with no screen coordinates assumed.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^emulator-\d+$')][string] $Serial,
    [Parameter(Mandatory)][ValidatePattern('^KavaAutoQA[\w-]*$')][string] $AvdName
)
$ErrorActionPreference = 'Stop'
$adbPath = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
function Invoke-BenchDevice {
    $result = & $adbPath -s $Serial @args
    if ($LASTEXITCODE -ne 0) { throw "ADB a échoué sur le banc $Serial" }
    return $result
}
if ((Invoke-BenchDevice emu avd name | Select-Object -First 1) -cne $AvdName -or
    (Invoke-BenchDevice shell getprop ro.hardware) -ne 'ranchu' -or
    (Invoke-BenchDevice shell pm list features) -notcontains 'feature:android.hardware.type.automotive') {
    throw "L'émulateur n'est pas le profil automobile de test attendu."
}
$userId = (Invoke-BenchDevice shell am get-current-user).Trim()
if ($userId -notmatch '^\d+$') { throw 'Profil conducteur introuvable.' }

function Invoke-BenchTest([string]$Class, [int]$Count) {
    $out = Invoke-BenchDevice shell am instrument --user $userId -w -e kavaCar empty-emulator -e class "com.kava.mobile.$Class" com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner
    if (($out -join " ") -notmatch "OK \($Count tests?\)" -or $out -match 'AssumptionViolated') {
        throw ($out -join [Environment]::NewLine)
    }
    Write-Host "$Class ($Count) OK"
}
function Get-CarScreen {
    $path = "/data/local/tmp/kava-car-$PID.xml"
    $result = Invoke-BenchDevice shell uiautomator dump --compressed $path
    if ($result -notmatch 'dumped to:') { throw 'Interface automobile indisponible.' }
    [xml]$tree = (Invoke-BenchDevice shell cat $path) -join ''
    $tree.SelectNodes("//node[@package='com.android.car.media']")
}
function Select-CarControl([object[]]$Nodes, [string]$Label) {
    $match = $Nodes | Where-Object { $_.text -ceq $Label -or $_.'resource-id' -like "*/$Label" } | Select-Object -First 1
    if (!$match -or $match.bounds -notmatch '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') {
        throw "Commande automobile introuvable, $Label"
    }
    $x = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
    $y = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
    Invoke-BenchDevice shell input tap $x $y
    Start-Sleep -Milliseconds 580
}
function Assert-CarRows([object[]]$Nodes, [string[]]$Expected) {
    $titles = @($Nodes | Where-Object {
        $_.'resource-id' -like '*/title' -and $_.SelectSingleNode("ancestor::node[contains(@resource-id,'/item_container')]")
    } | ForEach-Object { $_.text })
    if (($titles -join '|') -cne ($Expected -join '|')) { throw "Titres inattendus, $($titles -join ' / ')" }
    Write-Host "Affichage confirmé, $($titles -join ' / ')"
}
function Assert-CarPlayback([string]$Title, [string]$State, [int]$Min, [int]$Max) {
    for ($i = 0; $i -lt 15; $i++) {
        $dump = (Invoke-BenchDevice shell dumpsys media_session) -join "$([char]10)"
        $session = ($dump -split 'ownerPid=') | Where-Object { $_ -match 'package=com\.kava\.mobile\.debug\b' } | Select-Object -First 1
        if ($session -match [regex]::Escape("description=$Title,") -and $session -match "state=$State\(\d+\), position=(\d+)") {
            $position = [int]$Matches[1]
            if ($position -ge $Min -and $position -lt $Max) {
                Write-Host "$Title, $State, $position ms"
                return
            }
        }
        Start-Sleep -Milliseconds 160
    }
    throw "État de lecture inattendu pour $Title ($State, $Min à $Max ms)"
}
$first = 'Les sentiers du littoral'
$second = "La forêt à l’aube"
Invoke-BenchTest 'AutomotiveFixtureTest' 1
Invoke-BenchTest 'CarLibraryDeviceTest' 2
Invoke-BenchDevice shell am force-stop --user $userId com.android.car.media
Invoke-BenchDevice shell am start --user $userId -W -a android.car.intent.action.MEDIA_TEMPLATE --es android.car.intent.extra.MEDIA_COMPONENT com.kava.mobile.debug/com.kava.mobile.PlaybackService | Out-Null
Start-Sleep -Seconds 2
$browserScreen = Get-CarScreen
foreach ($tab in 'Favoris','Playlists','Reprendre') {
    if ($tab -notin $browserScreen.text) { throw "Onglet absent, $tab" }
}
Select-CarControl $browserScreen 'Favoris'
Assert-CarRows (Get-CarScreen) @($first, $second)
Select-CarControl $browserScreen 'Playlists'
$lists = Get-CarScreen
Assert-CarRows $lists @('Sur la route')
Select-CarControl $lists 'Sur la route'
$tracks = Get-CarScreen
Assert-CarRows $tracks @($first, $second)
Select-CarControl $tracks 'car_ui_toolbar_nav_icon_container'
Select-CarControl (Get-CarScreen) 'Reprendre'
$resume = Get-CarScreen
Assert-CarRows $resume @($first)
Select-CarControl $resume $first
Assert-CarPlayback $first 'PLAYING' 42000 50000
Invoke-BenchDevice shell input keyevent KEYCODE_MEDIA_PAUSE
Assert-CarPlayback $first 'PAUSED' 42000 55000
Select-CarControl (Get-CarScreen) 'car_ui_toolbar_nav_icon_container'
Select-CarControl (Get-CarScreen) 'Playlists'
Select-CarControl (Get-CarScreen) 'Sur la route'
Select-CarControl (Get-CarScreen) $first
Assert-CarPlayback $first 'PLAYING' 42000 58000
Invoke-BenchDevice shell input keyevent KEYCODE_MEDIA_NEXT
Assert-CarPlayback $second 'PLAYING' 0 6000
Invoke-BenchDevice shell input keyevent KEYCODE_MEDIA_PAUSE
Assert-CarPlayback $second 'PAUSED' 0 8000
Invoke-BenchDevice shell input keyevent KEYCODE_MEDIA_PREVIOUS
Assert-CarPlayback $first 'PAUSED' 0 2000
Write-Host 'Kava · Android Automotive OS · OK'
