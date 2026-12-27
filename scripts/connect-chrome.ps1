[CmdletBinding(DefaultParameterSetName='Connect')]
param(
  [Parameter(ParameterSetName='Connect',Mandatory)][string]$KavaExe,
  [Parameter(ParameterSetName='Disconnect',Mandatory)][switch]$Disconnect
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Kava\Chrome'
$hostFile = Join-Path $dir 'host.json'
$bridge = Join-Path $dir 'bridge.id'
$key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop'
$origin = 'chrome-extension://lggmppheocpgaofkknaoaaioiegmpgcn/'
if (Test-Path -LiteralPath $key) {
    $previous = (Get-Item -LiteralPath $key).GetValue('')
    if ($previous -and $previous -ne $hostFile) { throw 'Another Kava host is registered. No changes made.' }
}
if ($Disconnect) {
    if (Test-Path -LiteralPath $key) {
        Remove-Item -LiteralPath $key
    }
    foreach ($file in @($hostFile,$bridge)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Output 'Kava disconnected. Restart Kava to close the local connection.'
    return
}
$exe = Get-Item -LiteralPath $KavaExe
if ($exe.Name -ne 'Kava.exe' -or $exe.PSIsContainer) { throw 'Expected Kava.exe' }
$null = New-Item -ItemType Directory -Force -Path $dir
$utf8 = [System.Text.UTF8Encoding]::new($false)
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
[System.IO.File]::WriteAllText($hostFile, ($manifest | ConvertTo-Json), $utf8)
$null = New-Item -Path $key -Force
Set-Item -LiteralPath $key -Value $hostFile
Write-Output "Chrome -> $($exe.FullName)"
Write-Output 'Restart Kava, then load the chrome folder at chrome://extensions.'
