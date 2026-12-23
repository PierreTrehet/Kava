# Build and sign the personal Android APKs on Windows. No upload or device access.
#Requires -Version 7.0
[CmdletBinding()]
param(
    [string]$SdkRoot = $env:ANDROID_HOME,
    [string]$JdkRoot = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This signing helper uses Windows DPAPI.' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$cache = Join-Path $root 'target\kava-android'
$artifacts = Join-Path $root 'output\android'
$signing = Join-Path $env:LOCALAPPDATA 'KavaAndroid\signing'
$keystore = Join-Path $signing 'Kava.p12'
$secret = Join-Path $signing 'password.dpapi'
if (-not $SdkRoot) { $SdkRoot = $env:ANDROID_SDK_ROOT }
if (-not $SdkRoot) {
    $SdkRoot = Join-Path $cache 'sdk'
    if (-not (Test-Path -LiteralPath $SdkRoot)) { $SdkRoot = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
}
if (-not $JdkRoot) { $JdkRoot = Join-Path $env:ProgramFiles 'Java\jdk-17' }
$SdkRoot = (Resolve-Path -LiteralPath $SdkRoot).Path
$JdkRoot = (Resolve-Path -LiteralPath $JdkRoot).Path
$buildTools = Join-Path $SdkRoot 'build-tools\35.0.0'
$signer = Join-Path $buildTools 'lib\apksigner.jar'
$align = Join-Path $buildTools 'zipalign.exe'
$java = Join-Path $JdkRoot 'bin\java.exe'
$keytool = Join-Path $JdkRoot 'bin\keytool.exe'
foreach ($item in @($signer, $align, $java, $keytool, (Join-Path $SdkRoot 'platforms\android-36\android.jar'))) {
    if (-not (Test-Path -LiteralPath $item -PathType Leaf)) { throw "Required file missing: $item" }
}

function Invoke-KavaAndroidBuild([string]$abis, [string[]]$tasks) {
    & .\android\gradlew.bat -p android --console=plain --no-watch-fs --max-workers=3 "-PkavaAbis=$abis" @tasks
    if ($LASTEXITCODE -ne 0) { throw "Gradle failed for $abis" }
}

function Initialize-KavaSigningKey {
    if ((Test-Path -LiteralPath $keystore) -and (Test-Path -LiteralPath $secret)) { return }
    if ((Test-Path -LiteralPath $signing) -or (Get-ChildItem -LiteralPath $artifacts -Filter '*.apk')) {
        throw "Existing signing state is incomplete. Restore the original signing files in $signing."
    }
    New-Item -ItemType Directory -Path $signing -Force | Out-Null
    $bytes = [byte[]]::new(32)
    [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    $env:KAVA_ANDROID_PASS = [Convert]::ToBase64String($bytes)
    try {
        ConvertTo-SecureString $env:KAVA_ANDROID_PASS -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $secret -NoNewline -Encoding ascii
        & $keytool -genkeypair -storetype PKCS12 -keystore $keystore -alias kava -keyalg RSA -keysize 3072 `
            -validity 10950 -storepass:env KAVA_ANDROID_PASS -keypass:env KAVA_ANDROID_PASS `
            -dname 'CN=Kava Android Personal' -noprompt
        if ($LASTEXITCODE -ne 0) { throw 'Signing key creation failed.' }
    } finally {
        $env:KAVA_ANDROID_PASS = $null
    }
}

function New-KavaSignedApk([string]$variant) {
    $release = Join-Path $root 'android\app\build\outputs\apk\release'
    $info = Get-Content -LiteralPath (Join-Path $release 'output-metadata.json') -Raw | ConvertFrom-Json
    $entry = $info.elements[0]
    if ($info.applicationId -ne 'com.kava.mobile' -or $entry.versionName -notmatch '^[\d.]+$') {
        throw 'Unexpected Android release metadata.'
    }
    $unsigned = Join-Path $release $entry.outputFile
    $apk = Join-Path $cache "Kava-$($entry.versionName)-$variant.apk"
    $password = Get-Content -LiteralPath $secret -Raw | ConvertTo-SecureString
    try {
        $env:KAVA_ANDROID_PASS = [PSCredential]::new('kava', $password).GetNetworkCredential().Password
        & $java -jar $signer sign --ks $keystore --ks-key-alias kava --ks-pass env:KAVA_ANDROID_PASS `
            --key-pass env:KAVA_ANDROID_PASS --v4-signing-enabled false --out $apk $unsigned
        if ($LASTEXITCODE -ne 0) { throw "Could not sign $variant." }
    } finally {
        $env:KAVA_ANDROID_PASS = $null
        $password.Dispose()
    }
    & $align -c -P 16 4 $apk | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "ZIP alignment failed for $variant." }
    & $java -jar $signer verify --verbose --print-certs $apk | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Signature verification failed for $variant." }
    return Get-Item -LiteralPath $apk
}

$environment = @{
    JAVA_HOME = $JdkRoot
    ANDROID_HOME = $SdkRoot
    ANDROID_SDK_ROOT = $SdkRoot
    GRADLE_USER_HOME = (Join-Path $cache 'gradle-home')
    ANDROID_USER_HOME = (Join-Path $cache 'android-user')
    KOTLIN_USER_HOME = (Join-Path $cache 'kotlin-home')
    KAVA_ANDROID_PASS = $null
}
$before = @{}
Push-Location -LiteralPath $root
try {
    foreach ($var in $environment.Keys) {
        $before[$var] = [Environment]::GetEnvironmentVariable($var, 'Process')
        [Environment]::SetEnvironmentVariable($var, $environment[$var], 'Process')
    }
    New-Item -ItemType Directory -Path $cache, $artifacts -Force | Out-Null
    Invoke-KavaAndroidBuild 'arm64-v8a' @(':app:testDebugUnitTest', ':app:lintDebug', ':app:verifyReleaseApk')
    Initialize-KavaSigningKey
    $arm = New-KavaSignedApk 'arm64-v8a'
    Invoke-KavaAndroidBuild 'arm64-v8a,armeabi-v7a,x86_64' @(':app:verifyReleaseApk')
    $universal = New-KavaSignedApk 'universal'
    $digests = foreach ($file in @($arm, $universal)) {
        Copy-Item -LiteralPath $file.FullName -Destination $artifacts -Force
        $hash = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $artifacts $file.Name)
        "$($hash.Hash.ToLowerInvariant())  $($file.Name)"
    }
    $digests | Set-Content -LiteralPath (Join-Path $artifacts 'SHA256SUMS.txt') -Encoding ascii
    $digests
    Write-Host "Verified private APKs in $artifacts"
} finally {
    foreach ($var in $before.Keys) { [Environment]::SetEnvironmentVariable($var, $before[$var], 'Process') }
    Pop-Location
}
