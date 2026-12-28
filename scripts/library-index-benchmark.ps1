#Requires -Version 7.4
<#
.SYNOPSIS
Compare les réanalyses Windows sur 5 000 puis 25 000 fichiers WAV silencieux.
.DESCRIPTION
Exécuter depuis la racine du dépôt Windows avec les outils de compilation de Kava.
    pwsh -File .\scripts\library-index-benchmark.ps1
    node scripts/library-benchmark.mjs 6e346c6a21c7186d731884c67a833145143760d0

Le premier script mesure le moteur Rust. Le second mesure la vue de bibliothèque
dans Edge avec un pont local de test. Les deux utilisent la même référence Git.
Les essais Rust utilisent des fichiers temporaires et une base SQLite en mémoire.
La référence est extraite dans target/library-benchmark, sans changer de branche.
FFprobe, la fenêtre Tauri et les autorisations de pochettes sont exclus des deux
mesures Rust. Le mode chaud ne modifie aucun fichier. Le dernier mode ajoute un
fichier au dossier de 500 titres avant chaque mesure.
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 6)][int]$Pairs = 2
)

$ErrorActionPreference = 'Stop'
$revision = '6e346c6a21c7186d731884c67a833145143760d0'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (!$IsWindows -or (Get-Location).Path -ne $repo) {
    throw 'Lancez ce script sous Windows à la racine du dépôt Kava.'
}
$root = Join-Path $repo 'target/library-benchmark'
$work = Join-Path $root ('native-' + [guid]::NewGuid().ToString('N'))
& git check-ignore -q -- $work
if ($LASTEXITCODE) { throw 'Le dossier des essais doit être ignoré par Git.' }
$null = New-Item -ItemType Directory -Path $work
$archive = Join-Path $work 'reference.tar'
& git archive --format=tar --output $archive $revision -- src-tauri src/data chrome shared
if ($LASTEXITCODE) { throw 'Référence Git indisponible.' }
& tar.exe -xf $archive -C $work
if ($LASTEXITCODE) { throw 'Extraction de la référence impossible.' }
$null = New-Item -ItemType Directory -Path "$work/dist"
Set-Content -LiteralPath "$work/dist/index.html" -Value '<!doctype html>' -Encoding utf8
$configPath = "$work/src-tauri/tauri.windows.conf.json"
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
$config.bundle.resources = @()
$config | ConvertTo-Json -Depth 14 | Set-Content -LiteralPath $configPath -Encoding utf8

# Keep the production reference intact. The adjacent test-only adapter copies
# its rescan function, removing just the two Tauri-specific AppHandle uses.
$commands = "$work/src-tauri/src/commands/mod.rs"
$original = Get-Content -Raw -LiteralPath $commands
$signature = 'async fn run_library_rescan(app: AppHandle, state: AppState)'
$start = $original.IndexOf($signature)
$end = $original.IndexOf('struct CacheDelta', $start)
if ($start -lt 0 -or $end -le $start) { throw 'Référence inattendue.' }
$adapter = $original.Substring($start, $end - $start)
$adapter = $adapter.Replace($signature, 'async fn scan_index(state: &AppState, _root: Option<&str>, _probe: Option<&Path>)')
$adapter = $adapter.Replace('let ffprobe = crate::media::binary_path(&app, crate::media::BinaryKind::Ffprobe);', 'let ffprobe: Option<PathBuf> = None;')
$adapter = $adapter.Replace('allow_library_item_assets(&app, item);', 'let _ = item;')
$adapter = $adapter.Replace('let scan_state = state.clone();', 'let scan_state = (*state).clone();')
if ($adapter -match '\bapp\b') { throw 'Dépendance inattendue à une fenêtre.' }

# Share the exact same generator, scan counts and assertions between versions.
$fixture = Get-Content -Raw -LiteralPath 'src-tauri/src/commands/index_tests.rs'
$wave = $fixture.IndexOf('fn write_wave(')
$waveEnd = $fixture.IndexOf('fn folder(', $wave)
$test = $fixture.IndexOf('async fn benchmark_index_refresh(')
$testStart = $fixture.LastIndexOf('#[tokio::test]', $test)
$testEnd = $fixture.IndexOf('#[tokio::test]', $test)
if ($testEnd -eq -1) { $testEnd = $fixture.Length }
if ($wave -lt 0 -or $waveEnd -le $wave -or $testStart -lt 0 -or $testEnd -le $test) {
    throw 'Jeu de données de mesure introuvable.'
}
Add-Content -LiteralPath $commands -Encoding utf8 -Value @(
    ''
    '#[cfg(test)]'
    'mod index_reference {'
    'use super::*;'
    'use crate::db::Database;'
    'use std::time::{Duration, Instant};'
    $adapter
    $fixture.Substring($wave, $waveEnd - $wave)
    $fixture.Substring($testStart, $testEnd - $testStart)
    '}'
)

function Build-KavaIndexTest {
    param([string]$Manifest)
    $artifacts = & cargo test --locked --manifest-path $Manifest --bin kava --no-run --message-format=json-render-diagnostics |
        ForEach-Object { ConvertFrom-Json -InputObject $_ -AsHashtable } |
        Where-Object { $_.reason -eq 'compiler-artifact' -and $_.target.name -eq 'kava' -and
            $_.profile.test -and $_.executable }
    if ($LASTEXITCODE -or @($artifacts).Count -ne 1) { throw 'Compilation Rust en échec.' }
    $binary = (Resolve-Path -LiteralPath $artifacts.executable).Path
    $build = Split-Path -Parent $binary
    while (!(Test-Path -LiteralPath (Join-Path $build 'WebView2Loader.dll'))) {
        $build = Split-Path -Parent $build
        if (!$build) { throw 'WebView2Loader.dll absent de la compilation.' }
    }
    return [pscustomobject]@{ Binary = $binary; Build = $build }
}

function Measure-KavaIndexTest {
    param([string]$Edition, [object]$Tool, [int]$Pair)
    $savedPath = $env:PATH
    try {
        $env:PATH = "$($Tool.Build);$savedPath"
        $output = & $Tool.Binary benchmark_index_refresh --ignored --nocapture
        if ($LASTEXITCODE) { throw "Échec des contrôles de lecture pour $Edition." }
    } finally {
        $env:PATH = $savedPath
    }
    $output | Set-Content -LiteralPath "$work/$Pair-$Edition.log" -Encoding utf8
    $series = foreach ($line in $output) {
        if ($line -match '^KAVA_INDEX (5000|25000) (cold|warm|one_root) (\d+) ms$') {
            [pscustomobject]@{
                edition = $Edition
                pair = $Pair
                size = [int]$Matches[1]
                mode = $Matches[2]
                ms = [long]$Matches[3]
            }
        }
    }
    if (@($series).Count -ne 14) { throw "Série incomplète pour $Edition." }
    return $series
}

$programs = @{
    reference = Build-KavaIndexTest "$work/src-tauri/Cargo.toml"
    current = Build-KavaIndexTest 'src-tauri/Cargo.toml'
}
if ($programs.reference.Binary -eq $programs.current.Binary) {
    throw 'Les exécutables doivent être distincts.'
}
$samples = foreach ($pair in 1..$Pairs) {
    $editions = if ($pair % 2) { 'current', 'reference' } else { 'reference', 'current' }
    foreach ($name in $editions) {
        Measure-KavaIndexTest $name $programs[$name] $pair
    }
}
@{ reference = $revision; samples = $samples } | ConvertTo-Json -Depth 6 |
    Set-Content -LiteralPath "$work/measurements.json" -Encoding utf8
$samples | Group-Object -Property size, mode, edition | Sort-Object Name | ForEach-Object {
    $values = @($_.Group.ms | Sort-Object)
    $mid = [int][Math]::Floor($values.Count / 2)
    $median = if ($values.Count % 2) { $values[$mid] } else { ($values[$mid - 1] + $values[$mid]) / 2 }
    [pscustomobject]@{ Série = $_.Name; Mesures = $values.Count; 'Médiane (ms)' = $median }
} | Format-Table -AutoSize
Write-Output "Mesures natives dans $work"
