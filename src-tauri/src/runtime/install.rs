//! The GitHub checksum is for transport integrity. Silent execution also requires
//! the publisher's embedded key and a Tauri signature binding the filename AND version.
use super::{
    app_update, fetch_json, fetch_text, installer,
    managed::{self, Generation, Ledger, Pending},
    release::asset,
    stable_version, verified_download, Client, GitHubRelease, Progress, RuntimeError,
    KAVA_RELEASE_API_URL,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::Path,
};

const PUBLIC_KEY: Option<&str> = option_env!("KAVA_UPDATER_PUBLIC_KEY");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_SETUP: usize = 512 * 1024 * 1024;

fn unpack_text(value: &str) -> Result<String, RuntimeError> {
    let bytes = STANDARD
        .decode(value.trim())
        .map_err(|_| RuntimeError::Signature)?;
    String::from_utf8(bytes).map_err(|_| RuntimeError::Signature)
}

fn verify(file: &mut File, version: &str, signature: &str, key: &str) -> Result<(), RuntimeError> {
    let pubkey = PublicKey::decode(&unpack_text(key)?).map_err(|_| RuntimeError::Signature)?;
    let signature =
        Signature::decode(&unpack_text(signature)?).map_err(|_| RuntimeError::Signature)?;
    let mut verifier = pubkey
        .verify_stream(&signature)
        .map_err(|_| RuntimeError::Signature)?;
    let len = file.metadata()?.len();
    if len == 0 || len > MAX_SETUP as u64 {
        return Err(RuntimeError::InvalidRelease);
    }
    let mut buffer = vec![0u8; 256 * 1024];
    let mut reader = file.take(MAX_SETUP as u64 + 1);
    let mut bytes = 0;
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        verifier.update(&buffer[..n]);
    }
    verifier.finalize().map_err(|_| RuntimeError::Signature)?;
    let trusted = signature.trusted_comment();
    let mut fields = trusted.split('\t');
    if bytes != len
        || !fields.next().is_some_and(|v| v.starts_with("timestamp:"))
        || fields.next() != Some(format!("file:Kava_{version}_x64-setup.exe").as_str())
        || fields.next() != Some(format!("version:{version}").as_str())
        || fields.next().is_some()
    {
        return Err(RuntimeError::Signature);
    }
    Ok(())
}

fn newer(version: &str) -> bool {
    let (Ok(next), Ok(current)) = (Version::parse(version), Version::parse(VERSION)) else {
        return false;
    };
    next.pre.is_empty() && next.build.is_empty() && next.cmp_precedence(&current).is_gt()
}

fn installed() -> bool {
    // No silent installer in dev builds, on MSI/portable installations, or in a
    // non-standard location. Keep the existing explicit installer flow available.
    if !cfg!(all(windows, target_arch = "x86_64", not(debug_assertions)))
        || PUBLIC_KEY.is_none_or(|s| s.trim().is_empty())
    {
        return false;
    }
    let (Ok(exe), Some(local)) = (std::env::current_exe(), dirs::data_local_dir()) else {
        return false;
    };
    let Some(folder) = exe.parent() else {
        return false;
    };
    folder.starts_with(&local)
        && managed::real_dir(folder)
        && managed::regular(&folder.join("uninstall.exe"))
}

pub(super) fn ready(root: &Path, pending: &Pending) -> bool {
    let dir = pending.package.path(root);
    newer(&pending.package.version)
        && managed::real_dir(&dir)
        && managed::regular(&dir.join("setup.exe"))
}

pub(super) async fn check(
    client: &Client,
    root: &Path,
    ledger: &mut Ledger,
    stage: bool,
    retry: bool,
    progress: &dyn Progress,
) -> Result<(String, bool), RuntimeError> {
    let release: GitHubRelease = fetch_json(client, KAVA_RELEASE_API_URL).await?;
    let info = app_update(&release, VERSION)?;
    let available = info.status == "update_available";
    ledger.app_version = VERSION.into();
    ledger.app_downloadable = info.can_download;
    let signed = info.can_download
        && installed()
        && release
            .assets
            .iter()
            .any(|a| a.name == format!("Kava_{}_x64-setup.exe.sig", info.available_version));
    ledger.can_stage_app = signed;
    if ledger
        .pending
        .as_ref()
        .is_some_and(|p| p.package.version != info.available_version || !ready(root, p))
    {
        ledger.pending = None;
    }
    if !stage || !signed {
        return Ok((info.available_version, available));
    }
    if let Some(pending) = ledger.pending.as_ref() {
        if !pending.attempted || !retry {
            return Ok((info.available_version, true));
        }
    }
    let (name, url, digest) =
        installer(&release, &stable_version(&release)?).ok_or(RuntimeError::InvalidRelease)?;
    let (sig_url, sig_digest) = asset(&release, "PierreTrehet/Kava", &format!("{name}.sig"))
        .map_err(|_| RuntimeError::Signature)?;
    let signature = fetch_text(client, &sig_url).await?;
    use sha2::{Digest, Sha256};
    let actual: String = Sha256::digest(signature.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if signature.len() > 32 * 1024 || !sig_digest.eq_ignore_ascii_case(&actual) {
        return Err(RuntimeError::Signature);
    }
    // Reject malformed material before transferring the large installer.
    Signature::decode(&unpack_text(&signature)?).map_err(|_| RuntimeError::Signature)?;
    let key = PUBLIC_KEY.ok_or(RuntimeError::Signature)?;
    let dir = tempfile::Builder::new()
        .prefix(".kava-setup-")
        .tempdir_in(root)?;
    let file =
        verified_download(client, &url, &digest, dir.path(), MAX_SETUP, Some(progress)).await?;
    let mut reader = file.reopen()?;
    let sig = signature.clone();
    let version = info.available_version.clone();
    tokio::task::spawn_blocking(move || verify(&mut reader, &version, &sig, key))
        .await
        .map_err(|_| RuntimeError::Io)??;
    file.persist_noclobber(dir.path().join("setup.exe"))
        .map_err(|_| RuntimeError::Io)?;
    let package = Generation::new(&info.available_version);
    fs::rename(dir.path(), package.path(root))?;
    ledger.pending = Some(Pending {
        package,
        signature,
        attempted: false,
    });
    Ok((info.available_version, true))
}

// Every running release keeps a shared handle. The NSIS pre-install hook requests
// exclusive access *before* Tauri's process check so it never forces an instance closed.
pub(crate) fn session() -> Result<Option<File>, RuntimeError> {
    if !cfg!(all(windows, not(debug_assertions))) {
        return Ok(None);
    }
    let folder = dirs::data_local_dir().ok_or(RuntimeError::Io)?.join("Kava");
    fs::create_dir_all(&folder)?;
    if !managed::real_dir(&folder) {
        return Err(RuntimeError::Io);
    }
    let path = folder.join("updates.session");
    if path.is_symlink() {
        return Err(RuntimeError::Io);
    }
    let mut open = OpenOptions::new();
    open.create(true).truncate(false).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        open.share_mode(3); // FILE_SHARE_READ | FILE_SHARE_WRITE
    }
    Ok(Some(open.open(path)?))
}

pub(crate) fn on_exit() -> Result<(), RuntimeError> {
    if !installed() {
        return Ok(());
    }
    let root = managed::root();
    if !managed::real_dir(&root) {
        return Ok(());
    }
    let _guard = managed::acquire(&root)?;
    let mut ledger = Ledger::load(&root);
    let Some(pending) = ledger.pending.as_mut() else {
        return Ok(());
    };
    if pending.attempted || !ready(&root, pending) {
        return Ok(());
    }
    let version = pending.package.version.clone();
    let folder = pending.package.path(&root);
    let path = folder.join("setup.exe");
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ only, through CreateProcess
    }
    let mut file = options.open(&path)?;
    let result = verify(
        &mut file,
        &version,
        &pending.signature,
        PUBLIC_KEY.ok_or(RuntimeError::Signature)?,
    );
    // No endless retries if Windows refuses an installation or the file was modified.
    pending.attempted = true;
    ledger.save(&root)?;
    result?;
    std::process::Command::new(path)
        .current_dir(folder)
        .args(["/S", "/UPDATE", "/KAVA_BACKGROUND"])
        .stdin(std::process::Stdio::null())
        .spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, Write};

    // Non-executable text signed once with the Tauri CLI and a disposable test key.
    const KEY:&str="dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQxNDk3RDFGOTcwRUM2NTIKUldSU3hnNlhIMzFKMFYzYStSZ3VtQkVyL1dKZHU3TkZaNE5OaXdKKzJSVnlVRFFxYnJ5OUlrdjcK";
    const SIGNATURE:&str="dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSU3hnNlhIMzFKMFlQTzYwVjhOWXYwdTVMY3ZvK2IrQmZxZHpXZlFWZ0s5OE81OWEwc0dYRjZXZE1RNi9Id3ZvL1M5U1ZBbFpQUEFidHFPQTlZK2Q2NUFGcjhMcWM2NHdjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3ODE3OTU4CWZpbGU6S2F2YV8xLjIuM194NjQtc2V0dXAuZXhlCXZlcnNpb246MS4yLjMKeVRkL2o3MmJZOEU4eDRFTWRBMVJIYk1tblBiZE00YXhKaWR0ekxDdVFpRDBXcTBKcC9hVkg3dFREbnpzZnI1SWFXMVQ3eC9DMUpHUUdPRmZ5cE1ERFE9PQo=";

    #[test]
    fn tauri_signature_binds_bytes_and_app_version() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"Kava test fixture (text only)\n").unwrap();
        file.rewind().unwrap();
        verify(&mut file, "1.2.3", SIGNATURE, KEY).unwrap();
        file.rewind().unwrap();
        assert!(verify(&mut file, "9.9.9", SIGNATURE, KEY).is_err());
        file.rewind().unwrap();
        file.write_all(b"changed").unwrap();
        file.rewind().unwrap();
        assert!(verify(&mut file, "1.2.3", SIGNATURE, KEY).is_err());
        assert!(verify(&mut file, "1.2.3", "bad", KEY).is_err());
        assert!(verify(&mut file, "1.2.3", SIGNATURE, "bad").is_err());
    }

    #[test]
    fn no_automatic_downgrade_or_beta() {
        assert!(!newer(VERSION));
        assert!(!newer("0.0.0"));
        assert!(!newer("90.0.0-beta.1"));
        assert!(!newer("../90.0.0"));
        assert!(newer("90.0.0"));
    }
}
