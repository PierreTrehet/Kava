use std::fmt;
use std::io;
use std::path::PathBuf;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::media::{self, BinaryKind, BinarySource, BinaryStatus};

const YTDLP_RELEASE_API_URL: &str = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const YTDLP_CHANNEL_STABLE: &str = "stable";
const YTDLP_CHECKSUMS_ASSET: &str = "SHA2-256SUMS";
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

pub async fn collect_runtime_health(
    app: &AppHandle,
    include_remote: bool,
) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let client = github_client()?;
    let mut remote_checked = false;
    let mut remote_error = None;
    let mut release = None;

    if include_remote {
        remote_checked = true;
        match fetch_latest_ytdlp_release(&client).await {
            Ok(info) => {
                release = Some(info);
            }
            Err(error) => {
                remote_error = Some(error.code().to_string());
            }
        }
    }

    Ok(build_runtime_health(
        app,
        release.as_ref(),
        remote_checked,
        remote_error,
    ))
}

pub async fn update_ytdlp(app: &AppHandle) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let client = github_client()?;
    let release = fetch_latest_ytdlp_release(&client).await?;
    let target_dir = media::runtime_bin_dir();
    tokio::fs::create_dir_all(&target_dir).await?;

    let asset_bytes = fetch_bytes(&client, &release.asset_url).await?;
    let actual_checksum = compute_sha256_hex(&asset_bytes);
    if !actual_checksum.eq_ignore_ascii_case(&release.checksum) {
        return Err(RuntimeError::ChecksumFailed);
    }

    let final_path = target_dir.join(&release.asset_name);
    let temp_path = target_dir.join(format!("{}.download", &release.asset_name));
    tokio::fs::write(&temp_path, &asset_bytes).await?;
    ensure_executable_permissions(&temp_path).await?;

    match tokio::fs::remove_file(&final_path).await {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(RuntimeError::Io),
    }

    tokio::fs::rename(&temp_path, &final_path).await?;

    Ok(build_runtime_health(app, Some(&release), true, None))
}

fn build_runtime_health(
    app: &AppHandle,
    release: Option<&YtDlpReleaseInfo>,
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
        yt_dlp: build_ytdlp_health(&yt_dlp, release),
        ffmpeg: build_binary_health(&ffmpeg),
        mpv: build_binary_health(&mpv),
    }
}

fn build_binary_health(status: &BinaryStatus) -> RuntimeBinaryHealth {
    RuntimeBinaryHealth {
        present: status.present,
        source: if status.present {
            status.source
        } else {
            BinarySource::Missing
        },
        path: status.path.clone(),
        local_version: status.version.clone(),
        status: classify_binary_status(status),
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
    }
}

fn classify_binary_status(status: &BinaryStatus) -> RuntimeHealthStatus {
    if !status.present {
        return RuntimeHealthStatus::Missing;
    }
    if status.version.is_none() {
        return RuntimeHealthStatus::Error;
    }
    RuntimeHealthStatus::Ok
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

fn preferred_ytdlp_asset_names() -> Vec<String> {
    match std::env::consts::OS {
        "windows" => vec!["yt-dlp.exe".into()],
        "macos" => vec!["yt-dlp_macos".into(), "yt-dlp".into()],
        _ => vec!["yt-dlp".into(), "yt-dlp_linux".into()],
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
        classify_ytdlp_status, compare_version_strings, parse_sha256_sums, GitHubRelease,
        RuntimeHealthStatus,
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
