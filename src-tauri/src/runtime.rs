use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::media::{self, BinaryKind, BinarySource, BinaryStatus};
use crate::process::configure_background_command;

const YTDLP_RELEASE_API_URL: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const MPV_WINBUILD_RELEASE_API_URL: &str =
    "https://api.github.com/repos/zhongfly/mpv-winbuild/releases/latest";
const YTDLP_CHANNEL_STABLE: &str = "stable";
const YTDLP_CHECKSUMS_ASSET: &str = "SHA2-256SUMS";
const WINBUILD_CHECKSUMS_ASSET: &str = "sha256.txt";
const SEVEN_ZIP_STANDALONE_URL: &str = "https://www.7-zip.org/a/7zr.exe";
const USER_AGENT: &str = concat!("Kava/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeHealthStatus {
    Ok,
    Missing,
    UpdateAvailable,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeBinaryHealth {
    pub present: bool,
    pub source: BinarySource,
    pub path: Option<String>,
    pub local_version: Option<String>,
    pub status: RuntimeHealthStatus,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub update_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeYtDlpHealth {
    pub present: bool,
    pub source: BinarySource,
    pub path: Option<String>,
    pub local_version: Option<String>,
    pub status: RuntimeHealthStatus,
    pub latest_version: Option<String>,
    pub channel: String,
    pub update_available: bool,
    pub update_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeHealthSnapshot {
    pub checked_at: String,
    pub remote_checked: bool,
    pub remote_error: Option<String>,
    pub yt_dlp: RuntimeYtDlpHealth,
    pub ffmpeg: RuntimeBinaryHealth,
    pub mpv: RuntimeBinaryHealth,
}

#[derive(Debug)]
pub enum RuntimeError {
    Network,
    InvalidRelease,
    ChecksumFailed,
    Io,
}

impl RuntimeError {
    pub fn code(&self) -> &'static str {
        match self {
            RuntimeError::Network => "NETWORK_FAILED",
            RuntimeError::InvalidRelease => "UPDATE_FAILED",
            RuntimeError::ChecksumFailed => "CHECKSUM_FAILED",
            RuntimeError::Io => "UPDATE_FAILED",
        }
    }
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for RuntimeError {}

impl From<io::Error> for RuntimeError {
    fn from(_: io::Error) -> Self {
        RuntimeError::Io
    }
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Clone)]
struct YtDlpReleaseInfo {
    version: String,
    asset_name: String,
    asset_url: String,
    checksum: String,
}

#[derive(Debug, Clone)]
struct ManagedArchiveReleaseInfo {
    display_version: String,
    comparison_token: String,
    asset_name: String,
    asset_url: String,
    checksum: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ManagedRuntimeKind {
    YtDlp,
    Ffmpeg,
    Mpv,
}

pub async fn collect_runtime_health(
    app: &AppHandle,
    include_remote: bool,
) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let client = github_client()?;
    let mut remote_checked = false;
    let mut remote_error = None;
    let mut yt_dlp_release = None;
    let mut ffmpeg_release = None;
    let mut mpv_release = None;

    if include_remote {
        remote_checked = true;
        match fetch_latest_ytdlp_release(&client).await {
            Ok(info) => {
                yt_dlp_release = Some(info);
            }
            Err(error) => {
                remote_error = Some(error.code().to_string());
            }
        }

        if supports_managed_update(ManagedRuntimeKind::Ffmpeg) {
            match fetch_latest_winbuild_releases(&client).await {
                Ok((ffmpeg, mpv)) => {
                    ffmpeg_release = Some(ffmpeg);
                    mpv_release = Some(mpv);
                }
                Err(error) => {
                    if remote_error.is_none() {
                        remote_error = Some(error.code().to_string());
                    }
                }
            }
        }
    }

    Ok(build_runtime_health(
        app,
        yt_dlp_release.as_ref(),
        ffmpeg_release.as_ref(),
        mpv_release.as_ref(),
        remote_checked,
        remote_error,
    ))
}

pub async fn update_ytdlp(app: &AppHandle) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    update_managed_binary(app, ManagedRuntimeKind::YtDlp).await
}

pub async fn update_ffmpeg(app: &AppHandle) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    update_managed_binary(app, ManagedRuntimeKind::Ffmpeg).await
}

pub async fn update_mpv(app: &AppHandle) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    update_managed_binary(app, ManagedRuntimeKind::Mpv).await
}

pub async fn update_runtime(app: &AppHandle) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let client = github_client()?;
    let yt_dlp_release = fetch_latest_ytdlp_release(&client).await?;
    let (ffmpeg_release, mpv_release) = if supports_managed_update(ManagedRuntimeKind::Ffmpeg) {
        let (ffmpeg, mpv) = fetch_latest_winbuild_releases(&client).await?;
        (Some(ffmpeg), Some(mpv))
    } else {
        (None, None)
    };

    let snapshot = build_runtime_health(
        app,
        Some(&yt_dlp_release),
        ffmpeg_release.as_ref(),
        mpv_release.as_ref(),
        true,
        None,
    );

    let target_dir = media::runtime_bin_dir();
    tokio::fs::create_dir_all(&target_dir).await?;

    if !snapshot.yt_dlp.present || snapshot.yt_dlp.update_available {
        install_single_binary_release(
            &client,
            &target_dir,
            &yt_dlp_release.asset_name,
            &yt_dlp_release.asset_url,
            &yt_dlp_release.checksum,
        )
        .await?;
    }

    if let Some(release) = ffmpeg_release.as_ref() {
        if snapshot.ffmpeg.update_supported
            && (!snapshot.ffmpeg.present || snapshot.ffmpeg.update_available)
        {
            install_archive_release(&client, &target_dir, release).await?;
        }
    }

    if let Some(release) = mpv_release.as_ref() {
        if snapshot.mpv.update_supported && (!snapshot.mpv.present || snapshot.mpv.update_available)
        {
            install_archive_release(&client, &target_dir, release).await?;
        }
    }

    collect_runtime_health(app, true).await
}

fn build_runtime_health(
    app: &AppHandle,
    yt_dlp_release: Option<&YtDlpReleaseInfo>,
    ffmpeg_release: Option<&ManagedArchiveReleaseInfo>,
    mpv_release: Option<&ManagedArchiveReleaseInfo>,
    remote_checked: bool,
    remote_error: Option<String>,
) -> RuntimeHealthSnapshot {
    let yt_dlp = media::probe_binary(app, BinaryKind::YtDlp);
    let ffmpeg = media::probe_binary(app, BinaryKind::Ffmpeg);
    let mpv = media::probe_binary(app, BinaryKind::Mpv);

    RuntimeHealthSnapshot {
        checked_at: Utc::now().to_rfc3339(),
        remote_checked,
        remote_error,
        yt_dlp: build_ytdlp_health(&yt_dlp, yt_dlp_release),
        ffmpeg: build_binary_health(&ffmpeg, ffmpeg_release, ManagedRuntimeKind::Ffmpeg),
        mpv: build_binary_health(&mpv, mpv_release, ManagedRuntimeKind::Mpv),
    }
}

fn build_binary_health(
    status: &BinaryStatus,
    release: Option<&ManagedArchiveReleaseInfo>,
    kind: ManagedRuntimeKind,
) -> RuntimeBinaryHealth {
    let local_version = format_local_binary_version(status, kind);
    let latest_version = release.map(|value| value.display_version.clone());
    let latest_comparison_token = release.map(|value| value.comparison_token.as_str());
    let update_supported = supports_managed_update(kind);
    let (health_status, update_available) = classify_managed_binary_status(
        kind,
        status.present,
        status.version.as_deref(),
        local_version.as_deref(),
        latest_comparison_token,
        latest_version.as_deref(),
        update_supported,
    );

    RuntimeBinaryHealth {
        present: status.present,
        source: if status.present {
            status.source
        } else {
            BinarySource::Missing
        },
        path: status.path.clone(),
        local_version,
        status: health_status,
        latest_version,
        update_available,
        update_supported,
    }
}

fn build_ytdlp_health(
    status: &BinaryStatus,
    release: Option<&YtDlpReleaseInfo>,
) -> RuntimeYtDlpHealth {
    let latest_version = release.map(|value| value.version.clone());
    let (health_status, update_available) = classify_ytdlp_status(
        status.present,
        status.version.as_deref(),
        latest_version.as_deref(),
    );

    RuntimeYtDlpHealth {
        present: status.present,
        source: if status.present {
            status.source
        } else {
            BinarySource::Missing
        },
        path: status.path.clone(),
        local_version: status.version.clone(),
        status: health_status,
        latest_version,
        channel: YTDLP_CHANNEL_STABLE.to_string(),
        update_available,
        update_supported: true,
    }
}

fn classify_ytdlp_status(
    present: bool,
    local_version: Option<&str>,
    latest_version: Option<&str>,
) -> (RuntimeHealthStatus, bool) {
    if !present {
        return (RuntimeHealthStatus::Missing, true);
    }

    let Some(local_version) = local_version else {
        return (RuntimeHealthStatus::Error, true);
    };

    if let Some(latest_version) = latest_version {
        if compare_version_strings(local_version, latest_version).is_lt() {
            return (RuntimeHealthStatus::UpdateAvailable, true);
        }
    }

    (RuntimeHealthStatus::Ok, false)
}

fn classify_managed_binary_status(
    kind: ManagedRuntimeKind,
    present: bool,
    local_version: Option<&str>,
    local_display_version: Option<&str>,
    latest_version: Option<&str>,
    latest_display_version: Option<&str>,
    update_supported: bool,
) -> (RuntimeHealthStatus, bool) {
    if !present {
        return (RuntimeHealthStatus::Missing, update_supported);
    }

    let Some(local_version) = local_version else {
        return (
            RuntimeHealthStatus::Error,
            latest_version.is_some() || update_supported,
        );
    };

    let Some(latest_version) = latest_version else {
        return (RuntimeHealthStatus::Ok, false);
    };

    if matches!(
        (local_display_version, latest_display_version),
        (Some(left), Some(right)) if left.trim().eq_ignore_ascii_case(right.trim())
    ) {
        return (RuntimeHealthStatus::Ok, false);
    }

    if managed_binary_is_outdated(kind, local_version, latest_version) {
        return (RuntimeHealthStatus::UpdateAvailable, true);
    }

    (RuntimeHealthStatus::Ok, false)
}

fn github_client() -> Result<Client, RuntimeError> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|_| RuntimeError::Network)
}

async fn fetch_latest_ytdlp_release(client: &Client) -> Result<YtDlpReleaseInfo, RuntimeError> {
    let release = fetch_json::<GitHubRelease>(client, YTDLP_RELEASE_API_URL).await?;
    let asset_name = preferred_ytdlp_asset_names()
        .into_iter()
        .find(|candidate| release.assets.iter().any(|asset| asset.name == *candidate))
        .ok_or(RuntimeError::InvalidRelease)?;

    let asset_url = release
        .assets
        .iter()
        .find(|asset| asset.name == asset_name)
        .map(|asset| asset.browser_download_url.clone())
        .ok_or(RuntimeError::InvalidRelease)?;

    let checksums_url = release
        .assets
        .iter()
        .find(|asset| asset.name == YTDLP_CHECKSUMS_ASSET)
        .map(|asset| asset.browser_download_url.clone())
        .ok_or(RuntimeError::InvalidRelease)?;

    let checksum_body = fetch_text(client, &checksums_url).await?;
    let checksum =
        parse_sha256_sums(&checksum_body, &asset_name).ok_or(RuntimeError::InvalidRelease)?;

    Ok(YtDlpReleaseInfo {
        version: release.tag_name,
        asset_name,
        asset_url,
        checksum,
    })
}

async fn fetch_latest_winbuild_releases(
    client: &Client,
) -> Result<(ManagedArchiveReleaseInfo, ManagedArchiveReleaseInfo), RuntimeError> {
    let release = fetch_json::<GitHubRelease>(client, MPV_WINBUILD_RELEASE_API_URL).await?;
    let ffmpeg_asset = select_winbuild_asset(&release, ManagedRuntimeKind::Ffmpeg)
        .ok_or(RuntimeError::InvalidRelease)?;
    let mpv_asset = select_winbuild_asset(&release, ManagedRuntimeKind::Mpv)
        .ok_or(RuntimeError::InvalidRelease)?;
    let display_version =
        parse_winbuild_release_date(&release.tag_name).ok_or(RuntimeError::InvalidRelease)?;
    let mut checksum_cache = None;

    let ffmpeg_checksum =
        resolve_release_asset_checksum(client, &release, ffmpeg_asset, &mut checksum_cache).await?;
    let mpv_checksum =
        resolve_release_asset_checksum(client, &release, mpv_asset, &mut checksum_cache).await?;

    Ok((
        ManagedArchiveReleaseInfo {
            display_version: display_version.clone(),
            comparison_token: parse_winbuild_release_version(
                ManagedRuntimeKind::Ffmpeg,
                &ffmpeg_asset.name,
            )
            .ok_or(RuntimeError::InvalidRelease)?,
            asset_name: ffmpeg_asset.name.clone(),
            asset_url: ffmpeg_asset.browser_download_url.clone(),
            checksum: ffmpeg_checksum,
        },
        ManagedArchiveReleaseInfo {
            display_version,
            comparison_token: parse_winbuild_release_version(
                ManagedRuntimeKind::Mpv,
                &mpv_asset.name,
            )
            .ok_or(RuntimeError::InvalidRelease)?,
            asset_name: mpv_asset.name.clone(),
            asset_url: mpv_asset.browser_download_url.clone(),
            checksum: mpv_checksum,
        },
    ))
}

async fn fetch_json<T: for<'de> Deserialize<'de>>(
    client: &Client,
    url: &str,
) -> Result<T, RuntimeError> {
    let response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| RuntimeError::Network)?;

    if !response.status().is_success() {
        return Err(RuntimeError::Network);
    }

    response
        .json::<T>()
        .await
        .map_err(|_| RuntimeError::Network)
}

async fn fetch_text(client: &Client, url: &str) -> Result<String, RuntimeError> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| RuntimeError::Network)?;

    if !response.status().is_success() {
        return Err(RuntimeError::Network);
    }

    response.text().await.map_err(|_| RuntimeError::Network)
}

async fn fetch_bytes(client: &Client, url: &str) -> Result<Vec<u8>, RuntimeError> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| RuntimeError::Network)?;

    if !response.status().is_success() {
        return Err(RuntimeError::Network);
    }

    response
        .bytes()
        .await
        .map(|value| value.to_vec())
        .map_err(|_| RuntimeError::Network)
}

async fn update_managed_binary(
    app: &AppHandle,
    kind: ManagedRuntimeKind,
) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let client = github_client()?;
    let target_dir = media::runtime_bin_dir();
    tokio::fs::create_dir_all(&target_dir).await?;

    match kind {
        ManagedRuntimeKind::YtDlp => {
            let release = fetch_latest_ytdlp_release(&client).await?;
            install_single_binary_release(
                &client,
                &target_dir,
                &release.asset_name,
                &release.asset_url,
                &release.checksum,
            )
            .await?;
        }
        ManagedRuntimeKind::Ffmpeg | ManagedRuntimeKind::Mpv => {
            if !supports_managed_update(kind) {
                return Err(RuntimeError::Io);
            }
            let (ffmpeg_release, mpv_release) = fetch_latest_winbuild_releases(&client).await?;
            let release = match kind {
                ManagedRuntimeKind::Ffmpeg => &ffmpeg_release,
                ManagedRuntimeKind::Mpv => &mpv_release,
                ManagedRuntimeKind::YtDlp => unreachable!("handled above"),
            };
            install_archive_release(&client, &target_dir, release).await?;
        }
    }

    collect_runtime_health(app, true).await
}

async fn install_single_binary_release(
    client: &Client,
    target_dir: &PathBuf,
    asset_name: &str,
    asset_url: &str,
    checksum: &str,
) -> Result<(), RuntimeError> {
    let asset_bytes = fetch_bytes(client, asset_url).await?;
    verify_checksum(&asset_bytes, checksum)?;

    let final_path = target_dir.join(asset_name);
    let temp_path = target_dir.join(format!("{asset_name}.download"));
    tokio::fs::write(&temp_path, &asset_bytes).await?;
    ensure_executable_permissions(&temp_path).await?;

    match tokio::fs::remove_file(&final_path).await {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(RuntimeError::Io),
    }

    tokio::fs::rename(&temp_path, &final_path).await?;
    Ok(())
}

async fn install_archive_release(
    client: &Client,
    target_dir: &PathBuf,
    release: &ManagedArchiveReleaseInfo,
) -> Result<(), RuntimeError> {
    let archive_bytes = fetch_bytes(client, &release.asset_url).await?;
    verify_checksum(&archive_bytes, &release.checksum)?;

    let archive_path = target_dir.join(format!("{}.download", release.asset_name));
    tokio::fs::write(&archive_path, &archive_bytes).await?;

    let seven_zip_path = ensure_seven_zip_extractor(client, target_dir).await?;
    extract_archive_with_7zr(&seven_zip_path, &archive_path, target_dir).await?;

    match tokio::fs::remove_file(&archive_path).await {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(RuntimeError::Io),
    }

    Ok(())
}

async fn ensure_seven_zip_extractor(
    client: &Client,
    target_dir: &PathBuf,
) -> Result<PathBuf, RuntimeError> {
    let helper_dir = target_dir.join("7z");
    let helper_path = helper_dir.join("7zr.exe");
    if helper_path.is_file() {
        return Ok(helper_path);
    }

    tokio::fs::create_dir_all(&helper_dir).await?;
    let bytes = fetch_bytes(client, SEVEN_ZIP_STANDALONE_URL).await?;
    let temp_path = helper_dir.join("7zr.exe.download");
    tokio::fs::write(&temp_path, &bytes).await?;
    ensure_executable_permissions(&temp_path).await?;
    tokio::fs::rename(&temp_path, &helper_path).await?;
    Ok(helper_path)
}

async fn extract_archive_with_7zr(
    seven_zip_path: &PathBuf,
    archive_path: &PathBuf,
    target_dir: &PathBuf,
) -> Result<(), RuntimeError> {
    let seven_zip_path = seven_zip_path.clone();
    let archive_path = archive_path.clone();
    let output_arg = format!("-o{}", target_dir.display());

    let output = tokio::task::spawn_blocking(move || {
        let mut command = std::process::Command::new(seven_zip_path);
        configure_background_command(&mut command);
        command
            .arg("x")
            .arg("-y")
            .arg("-aoa")
            .arg(archive_path)
            .arg(output_arg)
            .output()
    })
    .await
    .map_err(|_| RuntimeError::Io)?
    .map_err(|_| RuntimeError::Io)?;

    if !output.status.success() {
        return Err(RuntimeError::Io);
    }

    Ok(())
}

fn preferred_ytdlp_asset_names() -> Vec<String> {
    match std::env::consts::OS {
        "windows" => vec!["yt-dlp.exe".into()],
        "macos" => vec!["yt-dlp_macos".into(), "yt-dlp".into()],
        _ => vec!["yt-dlp".into(), "yt-dlp_linux".into()],
    }
}

fn supports_managed_update(kind: ManagedRuntimeKind) -> bool {
    match kind {
        ManagedRuntimeKind::YtDlp => true,
        ManagedRuntimeKind::Ffmpeg | ManagedRuntimeKind::Mpv => winbuild_arch().is_some(),
    }
}

fn winbuild_arch() -> Option<&'static str> {
    if !cfg!(target_os = "windows") {
        return None;
    }

    match std::env::consts::ARCH {
        "x86_64" | "amd64" => Some("x86_64"),
        "aarch64" | "arm64" => Some("aarch64"),
        _ => None,
    }
}

fn select_winbuild_asset<'a>(
    release: &'a GitHubRelease,
    kind: ManagedRuntimeKind,
) -> Option<&'a GitHubReleaseAsset> {
    let arch = winbuild_arch()?;
    release.assets.iter().find(|asset| match kind {
        ManagedRuntimeKind::Ffmpeg => {
            asset.name.starts_with(&format!("ffmpeg-{arch}-git-")) && asset.name.ends_with(".7z")
        }
        ManagedRuntimeKind::Mpv => {
            asset.name.starts_with(&format!("mpv-{arch}-"))
                && asset.name.ends_with(".7z")
                && !asset.name.contains("-debug-")
                && !asset.name.contains("-dev-")
                && !asset.name.contains("-lgpl-")
                && !asset.name.contains("-v3-")
        }
        ManagedRuntimeKind::YtDlp => false,
    })
}

async fn resolve_release_asset_checksum(
    client: &Client,
    release: &GitHubRelease,
    asset: &GitHubReleaseAsset,
    checksum_cache: &mut Option<String>,
) -> Result<String, RuntimeError> {
    if let Some(digest) = asset
        .digest
        .as_deref()
        .and_then(|value| value.strip_prefix("sha256:"))
    {
        return Ok(digest.to_string());
    }

    let checksums_url = release
        .assets
        .iter()
        .find(|candidate| candidate.name == WINBUILD_CHECKSUMS_ASSET)
        .map(|candidate| candidate.browser_download_url.clone())
        .ok_or(RuntimeError::InvalidRelease)?;

    if checksum_cache.is_none() {
        *checksum_cache = Some(fetch_text(client, &checksums_url).await?);
    }

    parse_sha256_sums(checksum_cache.as_deref().unwrap_or_default(), &asset.name)
        .ok_or(RuntimeError::InvalidRelease)
}

fn parse_winbuild_release_version(kind: ManagedRuntimeKind, asset_name: &str) -> Option<String> {
    let stem = asset_name.strip_suffix(".7z")?;

    match kind {
        ManagedRuntimeKind::Ffmpeg => {
            let suffix = stem.strip_prefix("ffmpeg-")?;
            let git_index = suffix.find("-git-")?;
            Some(suffix[git_index + 1..].to_string())
        }
        ManagedRuntimeKind::Mpv => {
            let suffix = stem.strip_prefix("mpv-")?;
            let first_dash = suffix.find('-')?;
            Some(suffix[first_dash + 1..].to_string())
        }
        ManagedRuntimeKind::YtDlp => None,
    }
}

fn parse_winbuild_release_date(tag_name: &str) -> Option<String> {
    let prefix = tag_name.get(0..10)?;
    if prefix.as_bytes().get(4) == Some(&b'-') && prefix.as_bytes().get(7) == Some(&b'-') {
        Some(prefix.to_string())
    } else {
        None
    }
}

fn parse_sha256_sums(input: &str, asset_name: &str) -> Option<String> {
    for line in input.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let checksum = parts.next()?;
        let file_name = parts.next()?.trim_start_matches('*');
        if file_name == asset_name {
            return Some(checksum.to_string());
        }
    }

    None
}

fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    format!("{:x}", digest)
}

fn verify_checksum(bytes: &[u8], expected: &str) -> Result<(), RuntimeError> {
    let actual_checksum = compute_sha256_hex(bytes);
    if !actual_checksum.eq_ignore_ascii_case(expected) {
        return Err(RuntimeError::ChecksumFailed);
    }

    Ok(())
}

fn format_local_binary_version(status: &BinaryStatus, kind: ManagedRuntimeKind) -> Option<String> {
    match kind {
        ManagedRuntimeKind::YtDlp => status.version.clone(),
        ManagedRuntimeKind::Ffmpeg | ManagedRuntimeKind::Mpv => status
            .path
            .as_deref()
            .and_then(file_modified_date_label)
            .or_else(|| compact_local_version_fallback(status.version.as_deref(), kind)),
    }
}

fn file_modified_date_label(path: &str) -> Option<String> {
    let modified = std::fs::metadata(Path::new(path)).ok()?.modified().ok()?;
    system_time_to_iso_date(modified)
}

fn system_time_to_iso_date(value: SystemTime) -> Option<String> {
    let timestamp = chrono::DateTime::<Utc>::from(value);
    Some(timestamp.format("%Y-%m-%d").to_string())
}

fn compact_local_version_fallback(value: Option<&str>, kind: ManagedRuntimeKind) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }

    match kind {
        ManagedRuntimeKind::YtDlp => Some(value.to_string()),
        ManagedRuntimeKind::Ffmpeg => value
            .split_whitespace()
            .collect::<Vec<_>>()
            .windows(2)
            .find_map(|pair| {
                if pair[0].eq_ignore_ascii_case("version") {
                    Some(pair[1].to_string())
                } else {
                    None
                }
            })
            .or_else(|| value.split_whitespace().next().map(|part| part.to_string())),
        ManagedRuntimeKind::Mpv => value
            .split_whitespace()
            .nth(1)
            .map(|part| part.to_string())
            .or_else(|| value.split_whitespace().next().map(|part| part.to_string())),
    }
}

async fn ensure_executable_permissions(path: &PathBuf) -> Result<(), RuntimeError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let permissions = std::fs::Permissions::from_mode(0o755);
        tokio::fs::set_permissions(path, permissions).await?;
    }

    #[cfg(not(unix))]
    {
        let _ = path;
    }

    Ok(())
}

fn compare_version_strings(left: &str, right: &str) -> std::cmp::Ordering {
    let left_parts = parse_version_parts(left);
    let right_parts = parse_version_parts(right);
    let max_len = left_parts.len().max(right_parts.len());

    for index in 0..max_len {
        let left_value = left_parts.get(index).copied().unwrap_or(0);
        let right_value = right_parts.get(index).copied().unwrap_or(0);
        match left_value.cmp(&right_value) {
            std::cmp::Ordering::Equal => continue,
            ordering => return ordering,
        }
    }

    std::cmp::Ordering::Equal
}

fn managed_binary_is_outdated(
    kind: ManagedRuntimeKind,
    local_version: &str,
    latest_version: &str,
) -> bool {
    match kind {
        ManagedRuntimeKind::YtDlp => compare_version_strings(local_version, latest_version).is_lt(),
        ManagedRuntimeKind::Ffmpeg => !ffmpeg_versions_match(local_version, latest_version),
        ManagedRuntimeKind::Mpv => !mpv_versions_match(local_version, latest_version),
    }
}

fn ffmpeg_versions_match(local_version: &str, latest_version: &str) -> bool {
    if local_version
        .trim()
        .eq_ignore_ascii_case(latest_version.trim())
    {
        return true;
    }

    match (
        extract_ffmpeg_local_commit(local_version),
        extract_ffmpeg_remote_commit(latest_version),
    ) {
        (Some(left), Some(right)) => left.eq_ignore_ascii_case(&right),
        _ => false,
    }
}

fn mpv_versions_match(local_version: &str, latest_version: &str) -> bool {
    if local_version
        .trim()
        .eq_ignore_ascii_case(latest_version.trim())
    {
        return true;
    }

    match (
        extract_commit_after_marker(local_version, "-g"),
        extract_mpv_remote_commit(latest_version),
    ) {
        (Some(left), Some(right)) => left.eq_ignore_ascii_case(&right),
        _ => false,
    }
}

fn extract_ffmpeg_local_commit(value: &str) -> Option<String> {
    for token in value.split_whitespace() {
        if let Some(commit) = extract_commit_after_marker(token, "-g") {
            return Some(commit);
        }
        if let Some(raw_tail) = token
            .split("git-")
            .nth(1)
            .map(trim_non_alnum_edges)
            .filter(|tail| !tail.is_empty())
        {
            if let Some(commit) = raw_tail.rsplit('-').next() {
                let normalized = commit
                    .chars()
                    .take_while(|character| character.is_ascii_alphanumeric())
                    .collect::<String>();
                if !normalized.is_empty() {
                    return Some(normalized.to_ascii_lowercase());
                }
            }
        }
    }

    None
}

fn extract_ffmpeg_remote_commit(value: &str) -> Option<String> {
    value
        .trim()
        .strip_prefix("git-")
        .map(trim_non_alnum_edges)
        .filter(|commit| !commit.is_empty())
        .map(|commit| commit.to_ascii_lowercase())
}

fn extract_mpv_remote_commit(value: &str) -> Option<String> {
    extract_commit_after_marker(value, "-git-")
}

fn extract_commit_after_marker(value: &str, marker: &str) -> Option<String> {
    let tail = value.split(marker).nth(1)?;
    let commit = tail
        .chars()
        .take_while(|character| character.is_ascii_alphanumeric())
        .collect::<String>();
    if commit.is_empty() {
        None
    } else {
        Some(commit.to_ascii_lowercase())
    }
}

fn trim_non_alnum_edges(value: &str) -> &str {
    value.trim_matches(|character: char| !character.is_ascii_alphanumeric() && character != '-')
}

fn parse_version_parts(value: &str) -> Vec<u64> {
    value
        .split(|character: char| !character.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        classify_managed_binary_status, classify_ytdlp_status, compare_version_strings,
        ffmpeg_versions_match, mpv_versions_match, parse_sha256_sums,
        parse_winbuild_release_version, GitHubRelease, ManagedRuntimeKind, RuntimeHealthStatus,
    };
    use serde_json::json;

    #[test]
    fn compare_version_strings_orders_numeric_segments() {
        assert!(compare_version_strings("2025.10.22", "2026.03.17").is_lt());
        assert!(compare_version_strings("2026.03.17", "2026.03.17").is_eq());
        assert!(compare_version_strings("2026.04.01", "2026.03.17").is_gt());
    }

    #[test]
    fn parse_sha256_sums_extracts_star_prefixed_names() {
        let checksum =
            parse_sha256_sums("abc123 *yt-dlp.exe\nfff999 *yt-dlp_linux\n", "yt-dlp.exe");

        assert_eq!(checksum.as_deref(), Some("abc123"));
    }

    #[test]
    fn classify_ytdlp_status_marks_missing_and_updates() {
        let missing = classify_ytdlp_status(false, None, Some("2026.03.17"));
        assert!(matches!(missing.0, RuntimeHealthStatus::Missing));
        assert!(missing.1);

        let outdated = classify_ytdlp_status(true, Some("2025.10.22"), Some("2026.03.17"));
        assert!(matches!(outdated.0, RuntimeHealthStatus::UpdateAvailable));
        assert!(outdated.1);

        let invalid = classify_ytdlp_status(true, None, Some("2026.03.17"));
        assert!(matches!(invalid.0, RuntimeHealthStatus::Error));
        assert!(invalid.1);
    }

    #[test]
    fn classify_managed_binary_status_marks_missing_and_updates() {
        let missing = classify_managed_binary_status(
            ManagedRuntimeKind::Ffmpeg,
            false,
            None,
            None,
            Some("git-25e187f84"),
            Some("2026-04-11"),
            true,
        );
        assert!(matches!(missing.0, RuntimeHealthStatus::Missing));
        assert!(missing.1);

        let outdated = classify_managed_binary_status(
            ManagedRuntimeKind::Mpv,
            true,
            Some("mpv 0.40.0-402-gaa2dad035"),
            Some("2026-04-10"),
            Some("20260410-git-75939c2"),
            Some("2026-04-11"),
            true,
        );
        assert!(matches!(outdated.0, RuntimeHealthStatus::UpdateAvailable));
        assert!(outdated.1);
    }

    #[test]
    fn classify_managed_binary_status_prefers_matching_display_dates() {
        let up_to_date = classify_managed_binary_status(
            ManagedRuntimeKind::Mpv,
            true,
            Some("mpv 0.40.0-402-gaa2dad035"),
            Some("2026-04-11"),
            Some("20260410-git-75939c2"),
            Some("2026-04-11"),
            true,
        );
        assert!(matches!(up_to_date.0, RuntimeHealthStatus::Ok));
        assert!(!up_to_date.1);
    }

    #[test]
    fn winbuild_asset_versions_are_compacted() {
        assert_eq!(
            parse_winbuild_release_version(
                ManagedRuntimeKind::Ffmpeg,
                "ffmpeg-x86_64-git-25e187f84.7z"
            ),
            Some("git-25e187f84".to_string())
        );
        assert_eq!(
            parse_winbuild_release_version(
                ManagedRuntimeKind::Mpv,
                "mpv-x86_64-20260410-git-75939c2.7z"
            ),
            Some("20260410-git-75939c2".to_string())
        );
    }

    #[test]
    fn ffmpeg_versions_match_known_git_patterns() {
        assert!(ffmpeg_versions_match(
            "ffmpeg version N-109751-g9a820ec8b Copyright",
            "git-9a820ec8b"
        ));
        assert!(ffmpeg_versions_match(
            "ffmpeg version git-2023-01-02-cc2b1a325",
            "git-cc2b1a325"
        ));
        assert!(!ffmpeg_versions_match(
            "ffmpeg version 8.0-full_build-www.gyan.dev",
            "git-25e187f84"
        ));
    }

    #[test]
    fn mpv_versions_match_git_hashes() {
        assert!(mpv_versions_match(
            "mpv 0.40.0-402-g75939c2 Copyright",
            "20260410-git-75939c2"
        ));
        assert!(!mpv_versions_match(
            "mpv 0.40.0-402-gaa2dad035 Copyright",
            "20260410-git-75939c2"
        ));
    }

    #[test]
    fn parse_release_payload_keeps_release_tag() {
        let payload = json!({
            "tag_name": "2026.03.17",
            "assets": [
                {
                    "name": "yt-dlp.exe",
                    "browser_download_url": "https://example.test/yt-dlp.exe"
                },
                {
                    "name": "SHA2-256SUMS",
                    "browser_download_url": "https://example.test/SHA2-256SUMS"
                }
            ]
        });

        let release: GitHubRelease =
            serde_json::from_value(payload).expect("valid release payload");
        assert_eq!(release.tag_name, "2026.03.17");
        assert_eq!(release.assets.len(), 2);
        assert_eq!(release.assets[0].name, "yt-dlp.exe");
    }
}
