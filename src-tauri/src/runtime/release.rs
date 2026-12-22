//! Strict upstream/asset mapping. No URL, filename, argument or hash comes from IPC.
use super::{
    compare_version_strings, ensure_executable_permissions, fetch_json, fetch_latest_ytdlp_release,
    managed::{Entry, Generation, Group},
    media, valid_digest, verified_download, AppHandle, BinaryKind, Client, GitHubRelease, Progress,
    RuntimeError,
};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const FFMPEG: &str = "GyanD/codexffmpeg";
const MPV: &str = "shinchiro/mpv-winbuild-cmake";
const MIB: usize = 1024 * 1024;

pub(super) struct ToolRelease {
    pub group: Group,
    pub version: String,
    pub url: String,
    pub digest: String,
    build: Option<String>,
}

pub(super) fn asset(
    release: &GitHubRelease,
    repo: &str,
    name: &str,
) -> Result<(String, String), RuntimeError> {
    let url = format!(
        "https://github.com/{repo}/releases/download/{}/{name}",
        release.tag_name
    );
    let hash = release
        .assets
        .iter()
        .find(|a| a.name == name && a.browser_download_url == url)
        .and_then(|a| a.digest.as_deref())
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| valid_digest(s))
        .ok_or(RuntimeError::InvalidRelease)?;
    Ok((url, hash.to_owned()))
}

fn numeric(v: &str) -> bool {
    !v.is_empty() && v.len() <= 8 && v.bytes().all(|b| b.is_ascii_digit())
}
fn ff_version(value: &str) -> bool {
    (1..=3).contains(&value.split('.').count()) && value.split('.').all(numeric)
}

fn mpv_hash(name: &str, tag: &str) -> Option<String> {
    let hash = name
        .strip_prefix(&format!("mpv-x86_64-{tag}-git-"))?
        .strip_suffix(".7z")?;
    ((7..=40).contains(&hash.len()) && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| hash.to_ascii_lowercase())
}

impl ToolRelease {
    pub async fn fetch(client: &Client, group: Group) -> Result<Self, RuntimeError> {
        let repo = match group {
            Group::YtDlp => {
                let yt = fetch_latest_ytdlp_release(client).await?;
                return Ok(Self {
                    group,
                    version: yt.version,
                    url: yt.asset_url,
                    digest: yt.checksum,
                    build: None,
                });
            }
            Group::Ffmpeg => FFMPEG,
            Group::Mpv => MPV,
            Group::Kava => return Err(RuntimeError::InvalidRelease),
        };
        let url = format!("https://api.github.com/repos/{repo}/releases/latest");
        Self::archive(group, fetch_json(client, &url).await?)
    }

    fn archive(group: Group, release: GitHubRelease) -> Result<Self, RuntimeError> {
        if release.draft || release.prerelease {
            return Err(RuntimeError::InvalidRelease);
        }
        let version = &release.tag_name;
        let (repo, name, build) = match group {
            Group::Ffmpeg if ff_version(version) => (
                FFMPEG,
                format!("ffmpeg-{version}-essentials_build.zip"),
                None,
            ),
            Group::Mpv if version.len() == 8 && numeric(version) => {
                let (name, hash) = release
                    .assets
                    .iter()
                    .find_map(|a| mpv_hash(&a.name, version).map(|h| (a.name.clone(), h)))
                    .ok_or(RuntimeError::InvalidRelease)?;
                (MPV, name, Some(hash))
            }
            _ => return Err(RuntimeError::InvalidRelease),
        };
        let (url, digest) = asset(&release, repo, &name)?;
        Ok(Self {
            group,
            version: version.clone(),
            url,
            digest,
            build,
        })
    }

    fn matches(&self, kind: BinaryKind, output: &str) -> bool {
        match kind {
            BinaryKind::Ffmpeg | BinaryKind::Ffprobe => {
                ff_version_number(output) == Some(self.version.as_str())
            }
            BinaryKind::YtDlp => output == self.version,
            BinaryKind::Mpv => self.build.as_ref().is_some_and(|hash| {
                let Some(commit) = output
                    .split_whitespace()
                    .nth(1)
                    .and_then(|v| v.rsplit_once("-g"))
                    .map(|x| x.1)
                else {
                    return false;
                };
                commit.len() >= 7
                    && commit.bytes().all(|b| b.is_ascii_hexdigit())
                    && (hash.starts_with(commit) || commit.starts_with(hash))
            }),
        }
    }

    // A changed channel or an older cached release must never downgrade an installed tool.
    pub async fn needed(&self, app: &AppHandle, entry: &Entry) -> bool {
        if entry
            .current
            .as_ref()
            .is_some_and(|s| compare_version_strings(&s.version, &self.version).is_gt())
        {
            return false;
        }
        let mut changed = false;
        for &kind in self.group.tools() {
            let Some(path) = media::binary_path(app, kind) else {
                changed = true;
                continue;
            };
            let Some(output) = media::version_output(&path, kind).await else {
                changed = true;
                continue;
            };
            let first = output.lines().next().unwrap_or("");
            if self.matches(kind, first) {
                continue;
            }
            let parsed = match kind {
                BinaryKind::Ffmpeg | BinaryKind::Ffprobe => {
                    ff_version_number(first).map(str::to_string)
                }
                BinaryKind::YtDlp => Some(first.to_owned()),
                BinaryKind::Mpv => mpv_build_date(&output),
            };
            if parsed
                .as_deref()
                .is_some_and(|v| compare_version_strings(v, &self.version).is_gt())
            {
                return false;
            }
            changed = true;
        }
        changed
    }

    fn member(&self, kind: BinaryKind) -> Result<String, RuntimeError> {
        match (self.group, kind) {
            (Group::Ffmpeg, BinaryKind::Ffmpeg) => Ok(format!(
                "ffmpeg-{}-essentials_build/bin/ffmpeg.exe",
                self.version
            )),
            (Group::Ffmpeg, BinaryKind::Ffprobe) => Ok(format!(
                "ffmpeg-{}-essentials_build/bin/ffprobe.exe",
                self.version
            )),
            (Group::Mpv, BinaryKind::Mpv) => Ok("mpv.exe".into()),
            _ => Err(RuntimeError::InvalidRelease),
        }
    }

    pub async fn download(
        &self,
        client: &Client,
        root: &Path,
        progress: &dyn Progress,
    ) -> Result<Generation, RuntimeError> {
        let stage = tempfile::Builder::new()
            .prefix(".kava-check-")
            .tempdir_in(root)?;
        let limit = if self.group == Group::Ffmpeg {
            256 * MIB
        } else {
            100 * MIB
        };
        let file = verified_download(
            client,
            &self.url,
            &self.digest,
            stage.path(),
            limit,
            Some(progress),
        )
        .await?;
        if self.group == Group::YtDlp {
            let path = stage.path().join(BinaryKind::YtDlp.filename());
            file.into_temp_path()
                .persist_noclobber(&path)
                .map_err(|_| RuntimeError::Io)?;
            ensure_executable_permissions(&path).await?;
        } else {
            let tar = archive_tool()?;
            for &kind in self.group.tools() {
                extract(
                    &tar,
                    file.path(),
                    &self.member(kind)?,
                    &stage.path().join(kind.filename()),
                )
                .await?;
            }
            file.close()?;
        }
        for &kind in self.group.tools() {
            let result = media::extract_version(&stage.path().join(kind.filename()), kind).await;
            if !result
                .as_deref()
                .is_some_and(|line| self.matches(kind, line))
            {
                return Err(RuntimeError::InvalidRelease);
            }
        }
        let set = Generation::new(&self.version);
        std::fs::rename(stage.path(), set.path(root))?;
        Ok(set)
    }
}

fn ff_version_number(line: &str) -> Option<&str> {
    let v = line.split_whitespace().nth(2)?.split('-').next()?;
    ff_version(v).then_some(v)
}

fn mpv_build_date(output: &str) -> Option<String> {
    let mut parts = output
        .lines()
        .find_map(|l| l.trim().strip_prefix("built on "))?
        .split_whitespace();
    let month = parts.next()?;
    let day = parts.next()?.parse::<u32>().ok()?;
    let year = parts.next()?.parse::<u32>().ok()?;
    let idx = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    .iter()
    .position(|&m| m == month)?
        + 1;
    Some(format!("{year:04}{idx:02}{day:02}"))
}

#[cfg(windows)]
fn archive_tool() -> Result<PathBuf, RuntimeError> {
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut path = [0u16; 1024];
    // SAFETY: the Windows API writes at most the supplied number of UTF-16 units.
    let len = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    if len == 0 || len >= path.len() {
        return Err(RuntimeError::Io);
    }
    let dir = String::from_utf16(&path[..len]).map_err(|_| RuntimeError::Io)?;
    Ok(PathBuf::from(dir).join("tar.exe"))
}
#[cfg(not(windows))]
fn archive_tool() -> Result<PathBuf, RuntimeError> {
    Err(RuntimeError::InvalidRelease)
}

// libarchive only writes bytes to stdout. It never gets to create archive-controlled
// paths, symlinks, scripts or auxiliary DLLs on disk. Cap actual output, not just headers.
async fn extract(
    tar: &Path,
    archive: &Path,
    member: &str,
    destination: &Path,
) -> Result<(), RuntimeError> {
    const LIMIT: u64 = 384 * 1024 * 1024;
    let mut out = tokio::fs::File::create_new(destination).await?;
    let mut command = Command::new(tar);
    command
        .arg("-xOf")
        .arg(archive)
        .arg("--")
        .arg(member)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    crate::process::configure_background_tokio_command(&mut command);
    let mut child = command.spawn()?;
    let mut reader = child.stdout.take().ok_or(RuntimeError::Io)?.take(LIMIT + 1);
    tokio::time::timeout(Duration::from_secs(120), async {
        let mut buf = vec![0u8; 256 * 1024];
        let mut len = 0u64;
        loop {
            let n = reader.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            len += n as u64;
            if len > LIMIT {
                return Err(RuntimeError::InvalidRelease);
            }
            out.write_all(&buf[..n]).await?;
        }
        if len == 0 || !child.wait().await?.success() {
            return Err(RuntimeError::InvalidRelease);
        }
        out.sync_all().await?;
        Ok(())
    })
    .await
    .map_err(|_| RuntimeError::Io)?
}

#[cfg(test)]
mod tests {
    use super::super::{github_client, GitHubReleaseAsset};
    use super::*;
    use sha2::{Digest, Sha256};

    fn archive(repo: &str, tag: &str, name: &str) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![GitHubReleaseAsset {
                name: name.into(),
                browser_download_url: format!(
                    "https://github.com/{repo}/releases/download/{tag}/{name}"
                ),
                digest: Some(format!("sha256:{}", "12".repeat(32))),
            }],
        }
    }
    #[test]
    fn only_stable_exact_archive_with_a_digest_for_the_right_architecture() {
        let ff = || archive(FFMPEG, "9.1", "ffmpeg-9.1-essentials_build.zip");
        let tool = ToolRelease::archive(Group::Ffmpeg, ff()).unwrap();
        assert!(tool.matches(
            BinaryKind::Ffmpeg,
            "ffmpeg version 9.1-essentials_build-www.gyan.dev"
        ));
        assert!(!tool.matches(BinaryKind::Ffprobe, "ffprobe version 9.0-full"));
        let mut bad = ff();
        bad.assets[0].digest = None;
        assert!(ToolRelease::archive(Group::Ffmpeg, bad).is_err());
        let mut bad = ff();
        bad.prerelease = true;
        assert!(ToolRelease::archive(Group::Ffmpeg, bad).is_err());
        let mut bad = ff();
        bad.assets[0].browser_download_url += "?elsewhere";
        assert!(ToolRelease::archive(Group::Ffmpeg, bad).is_err());
        assert!(ToolRelease::archive(
            Group::Ffmpeg,
            archive(FFMPEG, "9.1/..", "ffmpeg-9.1/..-essentials_build.zip")
        )
        .is_err());
        assert!(ToolRelease::archive(
            Group::Mpv,
            archive(MPV, "20261210", "mpv-x86_64-v3-20261210-git-afd386480c.7z")
        )
        .is_err());
        let mpv = ToolRelease::archive(
            Group::Mpv,
            archive(MPV, "20261210", "mpv-x86_64-20261210-git-afd386480c.7z"),
        )
        .unwrap();
        assert!(mpv.matches(BinaryKind::Mpv, "mpv v0.42.0-269-gafd386480 Copyright"));
        assert!(!mpv.matches(BinaryKind::Mpv, "mpv v0.42.0-269-g012345678 Copyright"));
        assert_eq!(
            mpv_build_date("mpv v0.42.0\n built on Dec 10 2026 00:31:08\n").as_deref(),
            Some("20261210")
        );
    }

    #[tokio::test]
    #[ignore = "requires public GitHub metadata"]
    async fn upstream_archive_metadata_matches_windows_contract() -> Result<(), RuntimeError> {
        let client = github_client()?;
        for group in [Group::Ffmpeg, Group::Mpv] {
            let tool = ToolRelease::fetch(&client, group).await?;
            println!("verified archive metadata {group:?} {}", tool.version);
        }
        Ok(())
    }

    fn hash(path: &Path) -> String {
        let mut hasher = Sha256::new();
        let mut file = std::fs::File::open(path).unwrap();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = std::io::Read::read(&mut file, &mut buf).unwrap();
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    #[tokio::test]
    #[ignore = "requires pinned archives from npm run runtime:windows and libarchive bsdtar"]
    async fn real_archives_yield_only_expected_bytes() -> Result<(), RuntimeError> {
        let Some(cache) = std::env::var_os("KAVA_TEST_RUNTIME_CACHE").map(PathBuf::from) else {
            return Ok(());
        };
        let tar = std::env::var_os("KAVA_TEST_BSDTAR")
            .map(PathBuf::from)
            .map_or_else(archive_tool, Ok)?;
        let dir = tempfile::tempdir()?;
        for (group, repo, tag, name, digest, expected) in [
            (
                Group::Ffmpeg,
                FFMPEG,
                "9.1",
                "ffmpeg-9.1-essentials_build.zip",
                "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
                vec![
                    "ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07",
                    "df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08",
                ],
            ),
            (
                Group::Mpv,
                MPV,
                "20261210",
                "mpv-x86_64-20261210-git-afd386480c.7z",
                "f91b579ecbbf620c7dcd4de100e5a79589fb5ea224e9d2e95c78c792d5eea63a",
                vec!["96339a3869bdbaeb4dde87bd38bada73dfdd7ac36a9b8b3139a27d947e5dc1f0"],
            ),
        ] {
            let tool = ToolRelease::archive(group, archive(repo, tag, name))?;
            let source = cache.join(name);
            assert_eq!(hash(&source), digest);
            for (&kind, expected) in group.tools().iter().zip(expected) {
                let out = dir.path().join(kind.filename());
                extract(&tar, &source, &tool.member(kind)?, &out).await?;
                assert_eq!(hash(&out), expected);
                println!("verified {kind:?}, {} bytes", out.metadata()?.len());
            }
        }
        assert_eq!(dir.path().read_dir()?.count(), 3);
        Ok(())
    }

    #[tokio::test]
    #[ignore = "downloads the stable official yt-dlp tool in an isolated test directory"]
    async fn live_yt_download_version_activation_reopen_and_cleanup() -> Result<(), RuntimeError> {
        use super::super::{managed::Ledger, UpdateProgress};
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
        if std::env::var_os("KAVA_TEST_UPDATER").is_none() {
            return Ok(());
        }
        #[derive(Default)]
        struct TestProgress {
            bytes: AtomicU64,
            verified: AtomicBool,
        }
        impl Progress for TestProgress {
            fn report(&self, value: UpdateProgress) {
                self.bytes.store(value.bytes, Ordering::Relaxed);
                self.verified.store(value.verifying, Ordering::Relaxed);
            }
            fn background(&self) -> bool {
                true
            }
        }
        let root = tempfile::tempdir()?;
        let client = github_client()?;
        let tool = ToolRelease::fetch(&client, Group::YtDlp).await?;
        let progress = TestProgress::default();
        let mut cache = Ledger::default();
        let set = tool.download(&client, root.path(), &progress).await?;
        assert!(progress.verified.load(Ordering::Relaxed));
        assert!(progress.bytes.load(Ordering::Relaxed) > 0);
        assert_eq!(root.path().read_dir()?.count(), 1);
        let yt = cache.entries.entry(Group::YtDlp).or_default();
        yt.activate(set);
        yt.success(1234567890, tool.version.clone(), false);
        cache.save(root.path())?;
        let cache = Ledger::load(root.path());
        let path = cache.tool(root.path(), BinaryKind::YtDlp).unwrap();
        assert_eq!(
            media::extract_version(&path, BinaryKind::YtDlp)
                .await
                .as_deref(),
            Some(tool.version.as_str())
        );
        assert!(cache.entries[&Group::YtDlp].eligible_at(1234567891) > 1234567891);
        println!("isolated background download {} bytes, yt-dlp {} activated and recovered after reopening",progress.bytes.load(Ordering::Relaxed),tool.version);
        root.close()?;
        Ok(())
    }
}
