#Requires -Version 7.0
# Use the exact allowlist embedded in the Windows installer, not the working
# directory. Never include a locally generated browser profile or registry file.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$project = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$manifest = Get-Content -LiteralPath (Join-Path $project 'chrome/manifest.json') -Raw | ConvertFrom-Json
$version = $manifest.version
$setup = Get-Content -LiteralPath (Join-Path $project 'src-tauri/src/chrome/setup.rs') -Raw
if ($version -notmatch '^\d+\.\d+\.\d+(?:\.\d+)?$' -or -not $setup.Contains("const PANEL: &str = ""$version"";")) {
    throw 'La version intégrée au PC diffère de celle du manifeste Chrome.'
}
$includes = [regex]::Matches($setup, 'include_bytes!\("\.\./\.\./\.\./chrome/([^"]+)"\)')
$files = [ordered]@{}
foreach ($match in $includes) {
    $entry = $match.Groups[1].Value
    if ($entry -cnotmatch '^(?:assets/)?[A-Za-z0-9_-]+\.(?:json|js|html|css|png|svg|webp|woff2|txt)$' -or $files.Contains($entry)) {
        throw "Entrée Chrome non prise en charge ou répétée ($entry)."
    }
    $files.Add($entry, "chrome/$entry")
}
foreach ($entry in @('manifest.json', $manifest.background.service_worker, $manifest.side_panel.default_path, 'panel.js', 'panel.css', 'detect.js')) {
    if (-not $files.Contains($entry)) { throw "Fichier Chrome absent ($entry)." }
}
# Preserve the directory structure of 1.1.1. Only chrome/ is loaded in
# Chromium. The allowlist above never includes installation aids.
$payload = [ordered]@{}
foreach ($name in $files.Values) { $payload.Add($name, $name) }
foreach ($name in @('docs/chrome.md', 'scripts/connect-chrome.ps1', 'LICENSE')) { $payload.Add($name, $name) }
$payload.Add('INSTALLATION.txt', 'docs/installation-chrome.txt')
$hashes = @{}
foreach ($name in $payload.Keys) {
    $hashes[$name] = (Get-FileHash -LiteralPath (Join-Path $project $payload[$name]) -Algorithm SHA256).Hash
}
$build = Join-Path $project 'target/chrome-bundle'
[void][System.IO.Directory]::CreateDirectory($build)
$final = Join-Path $build "Kava-Chrome-$version.zip"
$pending = Join-Path $build ([System.IO.Path]::GetRandomFileName() + '.tmp')
try {
    $zip = [System.IO.Compression.ZipFile]::Open($pending, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($entry in $payload.Keys) {
            $file = $zip.CreateEntry($entry, [System.IO.Compression.CompressionLevel]::Optimal)
            $file.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $inputFile = [System.IO.File]::OpenRead((Join-Path $project $payload[$entry]))
            try {
                $destination = $file.Open()
                try { $inputFile.CopyTo($destination) }
                finally { $destination.Dispose() }
            } finally { $inputFile.Dispose() }
        }
    } finally { $zip.Dispose() }
    $zip = [System.IO.Compression.ZipFile]::OpenRead($pending)
    try {
        if ($zip.Entries.Count -ne $payload.Count) { throw 'Archive Chrome incomplète.' }
        foreach ($entry in $zip.Entries) {
            $stream = $entry.Open()
            try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($hash -cne $hashes[$entry.FullName]) { throw "Lecture incorrecte de $($entry.FullName)." }
        }
    } finally { $zip.Dispose() }
    [System.IO.File]::Move($pending, $final, $true)
    Write-Output "$final ($($files.Count) fichiers du panneau et 4 fichiers d’installation vérifiés)"
} finally {
    if (Test-Path -LiteralPath $pending -PathType Leaf) { Remove-Item -LiteralPath $pending }
}
