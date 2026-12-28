[CmdletBinding(DefaultParameterSetName='Connect')]
param(
  [Parameter(ParameterSetName='Connect', Mandatory)][string]$KavaExe,
  [Parameter(ParameterSetName='Disconnect', Mandatory)][switch]$Disconnect
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Kava\Chrome'
$hostFile = Join-Path $dir 'host.json'
$backup = Join-Path $dir 'previous.json'
$bridge = Join-Path $dir 'bridge.id'
$origin = 'chrome-extension://lggmppheocpgaofkknaoaaioiegmpgcn/'
$utf8 = [System.Text.UTF8Encoding]::new($false)

# BEGIN registry adapter
$key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop'
function Read-KavaRegistration {
    if (Test-Path -LiteralPath $key) {
        return (Get-Item -LiteralPath $key).GetValue('')
    }
}
function Write-KavaRegistration([string]$path) {
    if (!(Test-Path -LiteralPath $key)) {
        $null = New-Item -Path $key -Force
    }
    Set-Item -LiteralPath $key -Value $path
}
function Remove-KavaRegistration {
    if (!(Test-Path -LiteralPath $key)) { return }
    $existing = Get-Item -LiteralPath $key
    if ($existing.SubKeyCount -gt 0 -or $existing.ValueCount -gt 1) {
        throw 'Other registry entries exist. Nothing was removed.'
    }
    Remove-Item -LiteralPath $key
}
# END registry adapter

function Read-KavaManifest([string]$file) {
    if (!(Test-Path -LiteralPath $file)) { return }
    if ((Get-Item -LiteralPath $file).Length -gt 65536) { throw 'Invalid host manifest.' }
    $manifest = [System.IO.File]::ReadAllText($file, $utf8) | ConvertFrom-Json
    if ($manifest.name -cne 'com.kava.desktop' -or $manifest.type -cne 'stdio' -or
        $manifest.allowed_origins -isnot [array] -or $manifest.allowed_origins.Count -ne 1 -or
        $manifest.allowed_origins[0] -cne $origin -or
        ![System.IO.Path]::IsPathRooted($manifest.path) -or
        [System.IO.Path]::GetFileName($manifest.path) -ne 'Kava.exe') {
        throw 'Unexpected host manifest. No changes made.'
    }
    return $manifest
}
function Write-KavaManifest([string]$file, $manifest) {
    $temp = Join-Path $dir ([guid]::NewGuid().ToString() + '.tmp')
    try {
        [System.IO.File]::WriteAllText($temp, ($manifest | ConvertTo-Json -Depth 4), $utf8)
        if ([System.IO.File]::Exists($file)) {
            [System.IO.File]::Replace($temp, $file, [NullString]::Value)
        } else {
            [System.IO.File]::Move($temp, $file)
        }
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
    }
}

$registration = Read-KavaRegistration
# Older Windows builds wrote Kava/Chrome\host.json. Accept either separator
# for this exact path only. Never follow a different registration.
if ($registration -and ($registration -isnot [string] -or $registration.Replace('/', '\') -ne $hostFile)) {
    throw 'Another Kava host is registered. No changes made.'
}
foreach ($item in @($dir, $hostFile, $bridge, $backup)) {
    if ((Test-Path -LiteralPath $item) -and
        ((Get-Item -LiteralPath $item -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected link in the Chrome connector directory.'
    }
}
$current = Read-KavaManifest $hostFile
$previous = Read-KavaManifest $backup
if ($Disconnect) {
    if ($current -and $registration -and $previous -and $previous.path -ne $current.path -and
        [System.IO.File]::Exists($previous.path)) {
        Write-KavaManifest $hostFile $previous
        Remove-Item -LiteralPath $backup
        Write-Output "Previous Kava connection restored: $($previous.path)"
        return
    }
    if ($registration -and !$current) { throw 'Missing host manifest. No changes made.' }
    if ($registration) { Remove-KavaRegistration }
    foreach ($file in @($hostFile, $bridge, $backup)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Output 'Kava disconnected. Restart Kava to close the local connection.'
    return
}
$exe = Get-Item -LiteralPath $KavaExe
if ($exe.Name -ne 'Kava.exe' -or $exe.PSIsContainer) { throw 'Expected Kava.exe' }
$null = New-Item -ItemType Directory -Force -Path $dir
if (!(Test-Path -LiteralPath $bridge)) {
    [System.IO.File]::WriteAllText($bridge, [guid]::NewGuid().ToString(), $utf8)
}
$manifest = [ordered]@{
    name='com.kava.desktop'
    description='Kava for Chrome'
    path=$exe.FullName
    type='stdio'
    allowed_origins=@($origin)
}
if ($registration -and $current -and $current.path -ne $exe.FullName) {
    Write-KavaManifest $backup $current
}
Write-KavaManifest $hostFile $manifest
try {
    Write-KavaRegistration $hostFile
} catch {
    if ($current) { Write-KavaManifest $hostFile $current }
    else { Remove-Item -LiteralPath $hostFile }
    throw
}
Write-Output "Chrome -> $($exe.FullName)"
Write-Output 'Restart Kava, then load the chrome folder at chrome://extensions.'
