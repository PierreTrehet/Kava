pub(crate) mod install;
pub mod maintenance;
pub(crate) mod managed;
pub mod platforms;
mod release;

use semver::Version;
use std::fmt;
use std::io;
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::io::AsyncWriteExt;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::media::{self, BinaryKind, BinarySource, BinaryStatus};

const KAVA_RELEASE_API_URL: &str = "https://api.github.com/repos/PierreTrehet/Kava/releases/latest";
const MAX_METADATA: usize = 2 * 1024 * 1024;
static UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

static TRANSFER_CANCEL: parking_lot::Mutex<Option<tokio::sync::oneshot::Sender<()>>> =
    parking_lot::Mutex::new(None);

#[derive(Debug, Serialize, Clone)]
pub struct UpdateProgress {
    bytes: u64,
    total: Option<u64>,
    verifying: bool,
}

pub fn cancel_transfer() -> bool {
    TRANSFER_CANCEL
        .lock()
        .take()
        .is_some_and(|sender| sender.send(()).is_ok())
}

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
    pub ffprobe: RuntimeBinaryHealth,
    pub mpv: RuntimeBinaryHealth,
}

#[derive(Debug)]
pub enum RuntimeError {
    Busy,
    Signature,
    Cancelled,
    AlreadyExists,
    Network,
    InvalidRelease,
    ChecksumFailed,
    Io,
}

impl RuntimeError {
    pub fn code(&self) -> &'static str {
        match self {
            RuntimeError::Busy => "QUEUE_BUSY",
            RuntimeError::Signature => "SIGNATURE_FAILED",
            RuntimeError::Cancelled => "UPDATE_CANCELLED",
            RuntimeError::AlreadyExists => "INSTALLER_EXISTS",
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
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Debug, Clone)]
struct YtDlpReleaseInfo {
    version: String,
    asset_url: String,
    checksum: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub current_version: String,
    pub available_version: String,
    pub status: &'static str,
    pub can_download: bool,
}

fn stable_version(release: &GitHubRelease) -> Result<Version, RuntimeError> {
    let version = Version::parse(release.tag_name.trim_start_matches('v'))
        .map_err(|_| RuntimeError::InvalidRelease)?;
    if release.draft
        || release.prerelease
        || !version.pre.is_empty()
        || !version.build.is_empty()
        || !(release.tag_name == version.to_string() || release.tag_name == format!("v{version}"))
    {
        return Err(RuntimeError::InvalidRelease);
    }
    Ok(version)
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn installer(release: &GitHubRelease, version: &Version) -> Option<(String, String, String)> {
    let name = format!("Kava_{version}_x64-setup.exe");
    let url = format!(
        "https://github.com/PierreTrehet/Kava/releases/download/{}/{name}",
        release.tag_name
    );
    let asset = release
        .assets
        .iter()
        .find(|a| a.name == name && a.browser_download_url == url)?;
    let digest = asset.digest.as_deref()?.strip_prefix("sha256:")?;
    valid_digest(digest).then(|| (name, url, digest.to_owned()))
}

fn app_update(release: &GitHubRelease, current: &str) -> Result<AppUpdate, RuntimeError> {
    let version = stable_version(release)?;
    let current_version = Version::parse(current).map_err(|_| RuntimeError::InvalidRelease)?;
    let newer = version.cmp_precedence(&current_version).is_gt();
    Ok(AppUpdate {
        current_version: current.to_owned(),
        available_version: version.to_string(),
        status: if newer {
            "update_available"
        } else {
            "up_to_date"
        },
        can_download: newer
            && cfg!(all(windows, target_arch = "x86_64"))
            && installer(release, &version).is_some(),
    })
}

pub async fn check_app_update() -> Result<AppUpdate, RuntimeError> {
    let release = fetch_json(&github_client()?, KAVA_RELEASE_API_URL).await?;
    app_update(&release, env!("CARGO_PKG_VERSION"))
}

pub async fn download_installer(
    expected_version: &str,
    progress: &Channel<UpdateProgress>,
) -> Result<String, RuntimeError> {
    let _update = UPDATE_LOCK.try_lock().map_err(|_| RuntimeError::Io)?;
    let (file, output, folder) = cancellable(async {
        let _ = progress.send(UpdateProgress {
            bytes: 0,
            total: None,
            verifying: false,
        });
        let client = github_client()?;
        let release = fetch_json(&client, KAVA_RELEASE_API_URL).await?;
        let update = app_update(&release, env!("CARGO_PKG_VERSION"))?;
        if !update.can_download || update.available_version != expected_version {
            return Err(RuntimeError::InvalidRelease);
        }
        let (name, url, digest) =
            installer(&release, &stable_version(&release)?).ok_or(RuntimeError::InvalidRelease)?;
        let folder = dirs::download_dir().ok_or(RuntimeError::Io)?;
        let output = folder.join(name);
        if output.try_exists()? {
            return Err(RuntimeError::AlreadyExists);
        }
        let file = verified_download(
            &client,
            &url,
            &digest,
            &folder,
            512 * 1024 * 1024,
            Some(progress),
        )
        .await?;
        Ok((file, output, folder))
    })
    .await?;
    // Do not overwrite files or execute unsigned installers. The user reviews and opens it.
    file.persist_noclobber(&output)
        .map_err(|_| RuntimeError::Io)?;
    let _ = open::that_detached(&folder);
    Ok(output.display().to_string())
}

// UPDATE_LOCK serializes attempts. Register cancellation before fetching
// release metadata, and stop accepting it immediately before the atomic commit.
async fn cancellable<T>(
    operation: impl std::future::Future<Output = Result<T, RuntimeError>>,
) -> Result<T, RuntimeError> {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            TRANSFER_CANCEL.lock().take();
        }
    }
    let (sender, cancelled) = tokio::sync::oneshot::channel();
    *TRANSFER_CANCEL.lock() = Some(sender);
    let _reset = Reset;
    tokio::select! {
        biased;
        _ = cancelled => Err(RuntimeError::Cancelled),
        result = operation => result,
    }
}

trait Progress: Sync {
    fn report(&self, value: UpdateProgress);
    fn background(&self) -> bool {
        false
    }
    fn media_busy(&self) -> bool {
        false
    }
}
impl Progress for Channel<UpdateProgress> {
    fn report(&self, value: UpdateProgress) {
        let _ = self.send(value);
    }
}

fn background_rate(busy: bool) -> usize {
    if busy {
        768 * 1024
    } else {
        6 * 1024 * 1024
    }
}

// Only retry a transient error before the first byte. Respect rate limiting,
// Retry-After and permanent errors. Never log a signed asset URL.
async fn request(
    client: &Client,
    url: &str,
    timeout: u64,
) -> Result<reqwest::Response, RuntimeError> {
    for first in [true, false] {
        let result = client
            .get(url)
            .timeout(Duration::from_secs(timeout))
            .send()
            .await;
        match result {
            Ok(response) if response.status().is_success() => return Ok(response),
            Ok(response) => {
                let status = response.status().as_u16();
                if !first
                    || !matches!(status, 408 | 500 | 502 | 503 | 504)
                    || response
                        .headers()
                        .contains_key(reqwest::header::RETRY_AFTER)
                {
                    tracing::debug!(status, "updater request declined");
                    return Err(RuntimeError::Network);
                }
            }
            Err(error) if !first || !(error.is_connect() || error.is_timeout()) => {
                return Err(RuntimeError::Network)
            }
            Err(_) => {}
        }
        tokio::time::sleep(Duration::from_millis(900)).await;
    }
    Err(RuntimeError::Network)
}

async fn verified_download(
    client: &Client,
    url: &str,
    checksum: &str,
    folder: &std::path::Path,
    limit: usize,
    progress: Option<&dyn Progress>,
) -> Result<tempfile::NamedTempFile, RuntimeError> {
    if !valid_digest(checksum) {
        return Err(RuntimeError::InvalidRelease);
    }
    let background = progress.is_some_and(Progress::background);
    let mut response = request(client, url, if background { 1800 } else { 300 }).await?;
    let total = response.content_length();
    if total.is_some_and(|n| n > limit as u64) {
        return Err(RuntimeError::InvalidRelease);
    }
    let file = tempfile::Builder::new()
        .prefix(".kava-update-")
        .suffix(".part")
        .tempfile_in(folder)?;
    let mut writer =
        tokio::io::BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file.reopen()?));
    let report = |bytes, verifying| {
        if let Some(channel) = progress {
            channel.report(UpdateProgress {
                bytes,
                total,
                verifying,
            });
        }
    };
    report(0, false);
    let mut window = std::time::Instant::now();
    let mut last = window;
    let mut rate = background_rate(progress.is_some_and(Progress::media_busy));
    let mut window_bytes = 0;

    let mut hash = Sha256::new();
    let mut remaining = limit;
    while let Some(chunk) = response.chunk().await.map_err(|_| RuntimeError::Network)? {
        remaining = remaining
            .checked_sub(chunk.len())
            .ok_or(RuntimeError::InvalidRelease)?;
        hash.update(&chunk);
        writer.write_all(&chunk).await?;
        // One-second windows keep the cap responsive to a media job starting or
        // ending. Time lost on a slow connection does not buy a later burst.
        if background {
            window_bytes += chunk.len();
            let target = Duration::from_secs_f64(window_bytes as f64 / rate as f64);
            if let Some(delay) = target
                .checked_sub(window.elapsed())
                .filter(|d| *d >= Duration::from_millis(25))
            {
                tokio::time::sleep(delay).await;
            }
            if window.elapsed() >= Duration::from_secs(1) {
                rate = background_rate(progress.is_some_and(Progress::media_busy));
                window_bytes = 0;
                window = std::time::Instant::now();
            }
        }
        if last.elapsed() >= Duration::from_millis(160) {
            report((limit - remaining) as u64, false);
            last = std::time::Instant::now();
        }
    }
    report((limit - remaining) as u64, true);
    writer.flush().await?;
    let actual: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if remaining == limit || !actual.eq_ignore_ascii_case(checksum) {
        return Err(RuntimeError::ChecksumFailed);
    }
    writer.get_ref().sync_all().await?;
    drop(writer);
    Ok(file)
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

    Ok(build_runtime_health(app, release.as_ref(), remote_checked, remote_error).await)
}

pub async fn update_ytdlp(
    app: &AppHandle,
    progress: &Channel<UpdateProgress>,
) -> Result<RuntimeHealthSnapshot, RuntimeError> {
    let _update = UPDATE_LOCK.try_lock().map_err(|_| RuntimeError::Io)?;
    let root = managed::root();
    let _lease = managed::acquire(&root)?;
    let mut ledger = managed::Ledger::load(&root);
    let release = cancellable(async {
        progress.report(UpdateProgress {
            bytes: 0,
            total: None,
            verifying: false,
        });
        let client = github_client()?;
        let tool = release::ToolRelease::fetch(&client, managed::Group::YtDlp).await?;
        let entry = ledger.entries.entry(tool.group).or_default();
        if tool.needed(app, entry).await {
            let set = tool.download(&client, &root, progress).await?;
            entry.activate(set);
        }
        entry.success(maintenance::now(), tool.version.clone(), false);
        ledger.save(&root)?;
        Ok(YtDlpReleaseInfo {
            version: tool.version,
            asset_url: tool.url,
            checksum: tool.digest,
        })
    })
    .await?;
    Ok(build_runtime_health(app, Some(&release), true, None).await)
}

async fn build_runtime_health(
    app: &AppHandle,
    release: Option<&YtDlpReleaseInfo>,
    remote_checked: bool,
    remote_error: Option<String>,
) -> RuntimeHealthSnapshot {
    let (yt_dlp, ffmpeg, mpv, ffprobe) = tokio::join!(
        media::probe_binary(app, BinaryKind::YtDlp),
        media::probe_binary(app, BinaryKind::Ffmpeg),
        media::probe_binary(app, BinaryKind::Mpv),
        media::probe_binary(app, BinaryKind::Ffprobe),
    );

    RuntimeHealthSnapshot {
        checked_at: crate::db::utc_now_string(),
        remote_checked,
        remote_error,
        yt_dlp: build_ytdlp_health(&yt_dlp, release),
        ffmpeg: build_binary_health(&ffmpeg),
        ffprobe: build_binary_health(&ffprobe),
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
    static CLIENT: std::sync::OnceLock<Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(35))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let host = attempt.url().host_str().unwrap_or_default();
            if attempt.previous().len() > 5
                || attempt.url().scheme() != "https"
                || !matches!(
                    host,
                    "api.github.com"
                        | "github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                )
            {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|_| RuntimeError::Network)?;
    Ok(CLIENT.get_or_init(|| client).clone())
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
        .ok_or(RuntimeError::InvalidRelease)?;
    let github_digest = asset_url.digest.as_deref();
    let asset_url = asset_url.browser_download_url.clone();

    let checksums_url = release
        .assets
        .iter()
        .find(|asset| asset.name == YTDLP_CHECKSUMS_ASSET)
        .map(|asset| asset.browser_download_url.clone())
        .ok_or(RuntimeError::InvalidRelease)?;

    if release.draft
        || release.prerelease
        || release.tag_name.len() > 32
        || release.tag_name.split('.').count() < 3
        || release.tag_name.split('.').any(|s| s.is_empty())
        || !release
            .tag_name
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'.')
    {
        return Err(RuntimeError::InvalidRelease);
    }
    let base = format!(
        "https://github.com/yt-dlp/yt-dlp/releases/download/{}/",
        release.tag_name
    );
    if asset_url != format!("{base}{asset_name}")
        || checksums_url != format!("{base}{YTDLP_CHECKSUMS_ASSET}")
    {
        return Err(RuntimeError::InvalidRelease);
    }
    let checksum_body = fetch_text(client, &checksums_url).await?;
    let checksum =
        parse_sha256_sums(&checksum_body, &asset_name).ok_or(RuntimeError::InvalidRelease)?;

    if !valid_digest(&checksum)
        || github_digest.is_some_and(|d| !d.eq_ignore_ascii_case(&format!("sha256:{checksum}")))
    {
        return Err(RuntimeError::InvalidRelease);
    }
    Ok(YtDlpReleaseInfo {
        version: release.tag_name,
        asset_url,
        checksum,
    })
}

async fn fetch_json<T: for<'de> Deserialize<'de>>(
    client: &Client,
    url: &str,
) -> Result<T, RuntimeError> {
    let body = fetch_text(client, url).await?;
    serde_json::from_str(&body).map_err(|_| RuntimeError::InvalidRelease)
}

async fn fetch_text(client: &Client, url: &str) -> Result<String, RuntimeError> {
    let mut response = request(client, url, 20).await?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| RuntimeError::Network)? {
        if body.len() + chunk.len() > MAX_METADATA {
            return Err(RuntimeError::InvalidRelease);
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| RuntimeError::InvalidRelease)
}

fn preferred_ytdlp_asset_names() -> Vec<String> {
    match std::env::consts::OS {
        "windows" => vec!["yt-dlp.exe".into()],
        "macos" => vec!["yt-dlp_macos".into(), "yt-dlp".into()],
        _ => vec!["yt-dlp".into(), "yt-dlp_linux".into()],
    }
}

fn parse_sha256_sums(input: &str, asset_name: &str) -> Option<String> {
    input.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let digest = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == asset_name).then(|| digest.to_owned())
    })
}

async fn ensure_executable_permissions(path: &std::path::Path) -> Result<(), RuntimeError> {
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
    use super::*;
    use serde_json::json;

    #[test]
    fn active_downloads_reduce_only_the_background_budget() {
        assert_eq!(background_rate(true), 768 * 1024);
        assert_eq!(background_rate(false), 8 * background_rate(true));
    }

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

    fn fixture_release() -> GitHubRelease {
        serde_json::from_value(json!({
            "tag_name": "v1.12.0",
            "assets": [{
                "name": "Kava_1.12.0_x64-setup.exe",
                "browser_download_url": "https://github.com/PierreTrehet/Kava/releases/download/v1.12.0/Kava_1.12.0_x64-setup.exe",
                "digest": format!("sha256:{}", "ab".repeat(32))
            }]
        })).unwrap()
    }

    #[test]
    fn does_not_offer_older_or_prerelease_versions() {
        let mut release = fixture_release();
        assert_eq!(
            app_update(&release, "1.9.1").unwrap().status,
            "update_available"
        );
        for current in ["1.12.0", "1.12.0+test", "2.0.0-beta.1"] {
            let update = app_update(&release, current).unwrap();
            assert_eq!(update.status, "up_to_date");
            assert!(!update.can_download);
        }
        release.draft = true;
        assert!(app_update(&release, "1.9.1").is_err());
        release.draft = false;
        release.tag_name = "v1.13.0-rc.1".to_owned();
        assert!(app_update(&release, "1.9.1").is_err());
    }

    #[test]
    fn installer_requires_exact_name_origin_and_digest() {
        let mut release = fixture_release();
        let version = stable_version(&release).unwrap();
        assert!(installer(&release, &version).is_some());
        release.assets[0].digest = Some("sha256:abc".to_owned());
        assert!(installer(&release, &version).is_none());
        release.assets[0].digest = None;
        assert!(installer(&release, &version).is_none());
        release = fixture_release();
        release.assets[0].browser_download_url =
            "https://example.org/Kava_1.12.0_x64-setup.exe".to_owned();
        assert!(installer(&release, &version).is_none());
    }

    #[tokio::test]
    async fn cancellation_interrupts_metadata_and_does_not_affect_the_next_check() {
        let _guard = UPDATE_LOCK.lock().await;
        let operation = cancellable(std::future::pending::<Result<(), RuntimeError>>());
        let (outcome, _) = tokio::join!(biased; operation, async { assert!(cancel_transfer()); });
        assert_eq!(outcome.unwrap_err().code(), "UPDATE_CANCELLED");
        assert!(!cancel_transfer());
        assert_eq!(cancellable(async { Ok(42) }).await.unwrap(), 42);
        assert!(!cancel_transfer());
    }

    #[tokio::test]
    async fn transient_http_retry_is_bounded_and_rate_limits_are_respected() {
        use std::io::{Read, Write};
        let client = Client::builder().no_proxy().build().unwrap();
        for (code, header, retry) in [
            (503, "", true),
            (503, "Retry-After: 60\r\n", false),
            (429, "", false),
            (404, "", false),
        ] {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", server.local_addr().unwrap());
            let responder = std::thread::spawn(move || {
                let (mut socket, _) = server.accept().unwrap();
                let _ = socket.read(&mut [0u8; 4096]);
                write!(socket,"HTTP/1.1 {code} Error\r\n{header}Content-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                drop(socket);
                if retry {
                    let (mut socket, _) = server.accept().unwrap();
                    let _ = socket.read(&mut [0u8; 4096]);
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ntest").unwrap();
                }
            });
            let start = std::time::Instant::now();
            let result = fetch_text(&client, &url).await;
            if retry {
                assert_eq!(result.unwrap(), "test");
            } else {
                assert!(matches!(result, Err(RuntimeError::Network)));
                assert!(start.elapsed() < Duration::from_millis(850));
            }
            responder.join().unwrap();
        }
    }
    #[tokio::test]
    async fn invalid_transfer_leaves_no_file_or_overwrite() {
        use std::io::{Read, Write};
        let client = Client::builder().no_proxy().build().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("kava.original");
        std::fs::write(&original, b"keep").unwrap();
        for limit in [2, 64] {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", server.local_addr().unwrap());
            let responder = std::thread::spawn(move || {
                let (mut socket, _) = server.accept().unwrap();
                let _ = socket.read(&mut [0u8; 4096]);
                socket
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ntest",
                    )
                    .unwrap();
            });
            let err = verified_download(&client, &url, &"00".repeat(32), dir.path(), limit, None)
                .await
                .unwrap_err();
            responder.join().unwrap();
            assert_eq!(
                err.code(),
                if limit == 2 {
                    "UPDATE_FAILED"
                } else {
                    "CHECKSUM_FAILED"
                }
            );
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
            assert_eq!(std::fs::read(&original).unwrap(), b"keep");
        }
    }

    #[tokio::test]
    #[ignore = "requires GitHub network access"]
    async fn live_github_release_checks() -> Result<(), RuntimeError> {
        let client = github_client()?;
        let release: GitHubRelease = fetch_json(&client, KAVA_RELEASE_API_URL).await?;
        let version = stable_version(&release)?;
        let (name, url, digest) =
            installer(&release, &version).ok_or(RuntimeError::InvalidRelease)?;
        let tool = fetch_latest_ytdlp_release(&client).await?;
        assert!(valid_digest(&digest));
        assert!(valid_digest(&tool.checksum));
        if std::env::var_os("KAVA_VERIFY_INSTALLER").is_some() {
            let scratch = tempfile::tempdir()?;
            let verified = verified_download(
                &client,
                &url,
                &digest,
                scratch.path(),
                512 * 1024 * 1024,
                None,
            )
            .await?;
            println!(
                "installer {} verified, {} bytes, no execution",
                name,
                verified.as_file().metadata()?.len()
            );
        }
        println!(
            "{} and yt-dlp {} have valid release metadata",
            name, tool.version
        );
        Ok(())
    }
}
