use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tokio::fs;
use uuid::Uuid;

use crate::process::configure_background_command;
use crate::runtime::RuntimeHealthStatus;

const APP_RELEASE_API_URL: &str = "https://api.github.com/repos/PierreTrehet/Kava/releases/latest";
const USER_AGENT: &str = concat!("Kava/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateStatus {
    pub checked_at: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub status: RuntimeHealthStatus,
    pub update_available: bool,
    pub update_supported: bool,
    pub remote_error: Option<String>,
    pub release_url: Option<String>,
}

#[derive(Debug)]
pub enum AppUpdateError {
    Network,
    InvalidRelease,
    UnsupportedEnv,
    ChecksumFailed,
    Io,
}

impl AppUpdateError {
    pub fn code(&self) -> &'static str {
        match self {
            AppUpdateError::Network => "NETWORK_FAILED",
            AppUpdateError::InvalidRelease => "UPDATE_FAILED",
            AppUpdateError::UnsupportedEnv => "UNSUPPORTED_ENV",
            AppUpdateError::ChecksumFailed => "CHECKSUM_FAILED",
            AppUpdateError::Io => "UPDATE_FAILED",
        }
    }
}

impl fmt::Display for AppUpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for AppUpdateError {}

impl From<io::Error> for AppUpdateError {
    fn from(_: io::Error) -> Self {
        AppUpdateError::Io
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
    html_url: Option<String>,
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Clone, Copy)]
enum InstallerKind {
    Nsis,
    Msi,
}

#[derive(Debug, Clone)]
struct InstallerAsset {
    name: String,
    url: String,
    checksum: Option<String>,
    kind: InstallerKind,
}

pub async fn collect_app_update_status(app: &AppHandle) -> AppUpdateStatus {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let installed_app = supports_self_update(app);
    let checked_at = Utc::now().to_rfc3339();

    match fetch_latest_release().await {
        Ok(release) => {
            let latest_version = normalize_release_version(&release.tag_name);
            let update_available =
                compare_version_strings(&current_version, &latest_version).is_lt();
            let installer = select_installer_asset(&release);

            AppUpdateStatus {
                checked_at,
                current_version,
                latest_version: Some(latest_version),
                status: if update_available {
                    RuntimeHealthStatus::UpdateAvailable
                } else {
                    RuntimeHealthStatus::Ok
                },
                update_available,
                update_supported: update_available && installed_app && installer.is_some(),
                remote_error: None,
                release_url: release.html_url.clone(),
            }
        }
        Err(error) => AppUpdateStatus {
            checked_at,
            current_version,
            latest_version: None,
            status: RuntimeHealthStatus::Error,
            update_available: false,
            update_supported: installed_app,
            remote_error: Some(error.code().to_string()),
            release_url: None,
        },
    }
}

pub async fn schedule_app_update(app: &AppHandle) -> Result<bool, AppUpdateError> {
    if !supports_self_update(app) {
        return Err(AppUpdateError::UnsupportedEnv);
    }

    let release = fetch_latest_release().await?;
    let latest_version = normalize_release_version(&release.tag_name);
    let current_version = env!("CARGO_PKG_VERSION");
    if !compare_version_strings(current_version, &latest_version).is_lt() {
        return Ok(false);
    }

    let installer = select_installer_asset(&release).ok_or(AppUpdateError::InvalidRelease)?;
    let client = github_client()?;
    let installer_bytes = fetch_bytes(&client, &installer.url).await?;
    if let Some(checksum) = installer.checksum.as_deref() {
        verify_checksum(&installer_bytes, checksum)?;
    }

    let stage_dir = std::env::temp_dir()
        .join("Kava")
        .join("self-update")
        .join(Uuid::new_v4().to_string());
    fs::create_dir_all(&stage_dir).await?;

    let installer_path = stage_dir.join(&installer.name);
    fs::write(&installer_path, &installer_bytes).await?;

    let current_exe = std::env::current_exe().map_err(|_| AppUpdateError::Io)?;
    let script_path = stage_dir.join("install-update.ps1");
    let script_body = build_install_script(
        std::process::id(),
        &installer_path,
        installer.kind,
        &current_exe,
    );
    fs::write(&script_path, script_body).await?;

    launch_install_script(&script_path)?;
    Ok(true)
}

fn supports_self_update(_app: &AppHandle) -> bool {
    if !cfg!(target_os = "windows") {
        return false;
    }

    let Ok(current_exe) = std::env::current_exe() else {
        return false;
    };

    !current_exe.components().any(|component| {
        component
            .as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case("target")
    })
}

async fn fetch_latest_release() -> Result<GitHubRelease, AppUpdateError> {
    let client = github_client()?;
    fetch_json::<GitHubRelease>(&client, APP_RELEASE_API_URL).await
}

fn github_client() -> Result<Client, AppUpdateError> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|_| AppUpdateError::Network)
}

async fn fetch_json<T: for<'de> Deserialize<'de>>(
    client: &Client,
    url: &str,
) -> Result<T, AppUpdateError> {
    let response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| AppUpdateError::Network)?;

    if !response.status().is_success() {
        return Err(AppUpdateError::Network);
    }

    response
        .json::<T>()
        .await
        .map_err(|_| AppUpdateError::Network)
}

async fn fetch_bytes(client: &Client, url: &str) -> Result<Vec<u8>, AppUpdateError> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| AppUpdateError::Network)?;

    if !response.status().is_success() {
        return Err(AppUpdateError::Network);
    }

    response
        .bytes()
        .await
        .map(|value| value.to_vec())
        .map_err(|_| AppUpdateError::Network)
}

fn normalize_release_version(tag_name: &str) -> String {
    tag_name
        .trim()
        .trim_start_matches(|character| matches!(character, 'v' | 'V'))
        .to_string()
}

fn select_installer_asset(release: &GitHubRelease) -> Option<InstallerAsset> {
    let arch_markers = windows_arch_markers();

    let nsis_asset = release
        .assets
        .iter()
        .find(|asset| {
            let name = asset.name.to_ascii_lowercase();
            arch_markers
                .iter()
                .any(|marker| name.ends_with(&format!("_{marker}-setup.exe")))
        })
        .or_else(|| {
            release
                .assets
                .iter()
                .find(|asset| asset.name.to_ascii_lowercase().ends_with("-setup.exe"))
        });

    if let Some(asset) = nsis_asset {
        return Some(InstallerAsset {
            name: asset.name.clone(),
            url: asset.browser_download_url.clone(),
            checksum: asset
                .digest
                .as_deref()
                .and_then(|value| value.strip_prefix("sha256:"))
                .map(|value| value.to_string()),
            kind: InstallerKind::Nsis,
        });
    }

    release
        .assets
        .iter()
        .find(|asset| {
            let name = asset.name.to_ascii_lowercase();
            arch_markers
                .iter()
                .any(|marker| name.contains(&format!("_{marker}_")) && name.ends_with(".msi"))
        })
        .or_else(|| {
            release
                .assets
                .iter()
                .find(|asset| asset.name.to_ascii_lowercase().ends_with(".msi"))
        })
        .map(|asset| InstallerAsset {
            name: asset.name.clone(),
            url: asset.browser_download_url.clone(),
            checksum: asset
                .digest
                .as_deref()
                .and_then(|value| value.strip_prefix("sha256:"))
                .map(|value| value.to_string()),
            kind: InstallerKind::Msi,
        })
}

fn windows_arch_markers() -> &'static [&'static str] {
    match std::env::consts::ARCH {
        "x86_64" | "amd64" => &["x64"],
        "aarch64" | "arm64" => &["arm64", "aarch64"],
        _ => &[],
    }
}

fn build_install_script(
    parent_pid: u32,
    installer_path: &Path,
    installer_kind: InstallerKind,
    app_path: &Path,
) -> String {
    let installer_literal = powershell_single_quoted(installer_path);
    let app_literal = powershell_single_quoted(app_path);
    let install_statement = match installer_kind {
        InstallerKind::Nsis => format!(
            "$process = Start-Process -FilePath {installer_literal} -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait"
        ),
        InstallerKind::Msi => format!(
            "$process = Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i', {installer_literal}, '/qn', '/norestart' -WindowStyle Hidden -PassThru -Wait"
        ),
    };

    format!(
        r#"$ErrorActionPreference = 'Stop'
$parentPid = {parent_pid}
$appPath = {app_literal}

try {{
    Wait-Process -Id $parentPid -ErrorAction SilentlyContinue
}} catch {{
}}

$exitCode = 0
try {{
    {install_statement}
    if ($process.ExitCode -ne 0) {{
        $exitCode = $process.ExitCode
    }}
}} catch {{
    $exitCode = 1
}}

Start-Sleep -Milliseconds 800
if (Test-Path -LiteralPath $appPath) {{
    Start-Process -FilePath $appPath | Out-Null
}}

exit $exitCode
"#
    )
}

fn powershell_single_quoted(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "''"))
}

fn launch_install_script(script_path: &PathBuf) -> Result<(), AppUpdateError> {
    let mut command = std::process::Command::new("powershell.exe");
    configure_background_command(&mut command);
    command
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-WindowStyle")
        .arg("Hidden")
        .arg("-File")
        .arg(script_path);
    command.spawn().map_err(|_| AppUpdateError::Io)?;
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

fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    format!("{:x}", digest)
}

fn verify_checksum(bytes: &[u8], expected: &str) -> Result<(), AppUpdateError> {
    let actual_checksum = compute_sha256_hex(bytes);
    if !actual_checksum.eq_ignore_ascii_case(expected) {
        return Err(AppUpdateError::ChecksumFailed);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        compare_version_strings, normalize_release_version, select_installer_asset, GitHubRelease,
    };
    use serde_json::json;

    #[test]
    fn compare_version_strings_orders_numeric_segments() {
        assert!(compare_version_strings("0.1.0", "0.1.1").is_lt());
        assert!(compare_version_strings("0.2.0", "0.1.9").is_gt());
        assert!(compare_version_strings("0.1.0", "0.1.0").is_eq());
    }

    #[test]
    fn normalize_release_version_strips_v_prefix() {
        assert_eq!(normalize_release_version("v0.2.0"), "0.2.0");
        assert_eq!(normalize_release_version("0.2.0"), "0.2.0");
    }

    #[test]
    fn select_installer_asset_prefers_nsis_setup() {
        let release: GitHubRelease = serde_json::from_value(json!({
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/PierreTrehet/Kava/releases/tag/v0.2.0",
            "assets": [
                {
                    "name": "Kava_0.2.0_x64_fr-FR.msi",
                    "browser_download_url": "https://example.test/Kava_0.2.0_x64_fr-FR.msi"
                },
                {
                    "name": "Kava_0.2.0_x64-setup.exe",
                    "browser_download_url": "https://example.test/Kava_0.2.0_x64-setup.exe"
                }
            ]
        }))
        .expect("valid release");

        let asset = select_installer_asset(&release).expect("installer asset");
        assert_eq!(asset.name, "Kava_0.2.0_x64-setup.exe");
    }
}
