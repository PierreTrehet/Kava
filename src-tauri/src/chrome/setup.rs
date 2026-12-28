//! Explicit per-user installation. The WebView supplies only an operation,
//! never a registry path, executable, extension directory or command line.
use super::pipe;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::{self, Write},
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{Duration, Instant},
};
use tauri::AppHandle;

const REG_KEY: &str = r"Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop";
const HOST: &str = "com.kava.desktop";
pub(super) const PANEL: &str = "1.2.0";
const PACKAGE: &[(&str, &[u8])] = &[
    (
        "manifest.json",
        include_bytes!("../../../chrome/manifest.json"),
    ),
    ("worker.js", include_bytes!("../../../chrome/worker.js")),
    ("panel.js", include_bytes!("../../../chrome/panel.js")),
    ("panel.html", include_bytes!("../../../chrome/panel.html")),
    ("panel.css", include_bytes!("../../../chrome/panel.css")),
    ("detect.js", include_bytes!("../../../chrome/detect.js")),
    (
        "observation.js",
        include_bytes!("../../../chrome/observation.js"),
    ),
    (
        "selection.js",
        include_bytes!("../../../chrome/selection.js"),
    ),
    ("options.js", include_bytes!("../../../chrome/options.js")),
    ("tracking.js", include_bytes!("../../../chrome/tracking.js")),
    ("icon32.png", include_bytes!("../../../chrome/icon32.png")),
    ("icon128.png", include_bytes!("../../../chrome/icon128.png")),
    (
        "assets/icons.svg",
        include_bytes!("../../../chrome/assets/icons.svg"),
    ),
    (
        "assets/kava.svg",
        include_bytes!("../../../chrome/assets/kava.svg"),
    ),
    (
        "assets/hibiscus.webp",
        include_bytes!("../../../chrome/assets/hibiscus.webp"),
    ),
    (
        "assets/manrope.woff2",
        include_bytes!("../../../chrome/assets/manrope.woff2"),
    ),
    (
        "assets/Manrope-LICENSE.txt",
        include_bytes!("../../../chrome/assets/Manrope-LICENSE.txt"),
    ),
    (
        "assets/Lucide-LICENSE.txt",
        include_bytes!("../../../chrome/assets/Lucide-LICENSE.txt"),
    ),
];

#[derive(Clone)]
struct Installation {
    dir: PathBuf,
    exe: PathBuf,
    registry: Registry,
}

#[derive(Clone)]
enum Registry {
    CurrentUser,
    #[cfg(any(test, debug_assertions))]
    Fixture(PathBuf),
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain([0]).collect()
}
fn denied() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}

impl Registry {
    fn get(&self) -> io::Result<Option<PathBuf>> {
        use windows_sys::Win32::{Foundation::*, System::Registry::*};
        match self {
            #[cfg(any(test, debug_assertions))]
            Self::Fixture(path) => {
                return match fs::read_to_string(path) {
                    Ok(value) => Ok(Some(value.into())),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
                    Err(e) => Err(e),
                }
            }
            Self::CurrentUser => (),
        }
        let key = wide(OsStr::new(REG_KEY));
        let mut data = vec![0u16; 32768];
        let mut bytes = (data.len() * 2) as u32;
        // SAFETY: the fixed registry key is terminated. The API writes at most
        // bytes bytes to the owned buffer. Only the default string is queried.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                std::ptr::null(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                data.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        match status {
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
            ERROR_SUCCESS => {
                let value = OsString::from_wide(
                    &data[..data.iter().position(|v| *v == 0).unwrap_or(data.len())],
                );
                Ok((!value.is_empty()).then(|| PathBuf::from(value)))
            }
            _ => Err(io::Error::from_raw_os_error(status as i32)),
        }
    }

    fn set(&self, path: Option<&Path>) -> io::Result<()> {
        use windows_sys::Win32::{Foundation::*, System::Registry::*};
        match self {
            #[cfg(any(test, debug_assertions))]
            Self::Fixture(file) => {
                return match path {
                    Some(path) => fs::write(file, path.to_string_lossy().as_bytes()),
                    None => remove(file),
                }
            }
            Self::CurrentUser => (),
        }
        let key = wide(OsStr::new(REG_KEY));
        // SAFETY: fixed, terminated subkey. The only written string is the
        // application's known manifest path, including its NUL terminator.
        let status = unsafe {
            if let Some(path) = path {
                let data = wide(path.as_os_str());
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    std::ptr::null(),
                    REG_SZ,
                    data.as_ptr().cast(),
                    (data.len() * 2) as u32,
                )
            } else {
                // Preserve any non-default value added by the administrator.
                RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), std::ptr::null())
            }
        };
        match status {
            ERROR_SUCCESS => Ok(()),
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND if path.is_none() => Ok(()),
            _ => Err(io::Error::from_raw_os_error(status as i32)),
        }
    }
}

fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

fn write(file: &Path, bytes: &[u8]) -> io::Result<()> {
    if file.is_symlink() {
        return Err(denied());
    }
    let mut staging = tempfile::NamedTempFile::new_in(file.parent().ok_or_else(denied)?)?;
    staging.write_all(bytes)?;
    staging.persist(file).map_err(|e| e.error)?;
    Ok(())
}

pub(super) fn directory() -> io::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if std::env::var_os("KAVA_CHROME_ISOLATED_BRIDGE").is_some() {
        return std::env::var_os("KAVA_TEST_DATA_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .map(|p| p.join("Chrome"))
            .ok_or_else(denied);
    }
    Ok(dirs::data_local_dir()
        .ok_or_else(denied)?
        .join("Kava/Chrome"))
}

pub(super) fn manifest(file: &Path) -> Option<Value> {
    if file.is_symlink() || file.metadata().ok()?.len() > 65536 {
        return None;
    }
    let data: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    let exe = Path::new(data["path"].as_str()?);
    (data["name"] == HOST
        && data["type"] == "stdio"
        && data["allowed_origins"] == json!([pipe::ORIGIN])
        && exe.is_absolute()
        && exe.file_name()?.to_str()?.eq_ignore_ascii_case("kava.exe"))
    .then_some(data)
}

impl Installation {
    fn current() -> io::Result<Self> {
        let dir = directory()?;
        let registry = Registry::CurrentUser;
        #[cfg(debug_assertions)]
        let registry = if std::env::var_os("KAVA_CHROME_ISOLATED_BRIDGE").is_some() {
            Registry::Fixture(dir.join("registry.fixture"))
        } else {
            registry
        };
        Ok(Self {
            dir,
            registry,
            exe: std::env::current_exe()?,
        })
    }

    fn host(&self) -> PathBuf {
        self.dir.join("host.json")
    }
    fn panel(&self) -> PathBuf {
        self.dir.join("panel")
    }
    fn other(&self) -> io::Result<bool> {
        Ok(self.registry.get()?.is_some_and(|path| path != self.host()))
    }

    fn attach(&self) -> io::Result<()> {
        if self.other()?
            || self.dir.is_symlink()
            || self.panel().is_symlink()
            || self.panel().join("assets").is_symlink()
            || self.dir.join("bridge.id").is_symlink()
            || !self
                .exe
                .file_name()
                .is_some_and(|s| s.eq_ignore_ascii_case("Kava.exe"))
        {
            return Err(denied());
        }
        let old = self.host();
        let previous = self.dir.join("previous.json");
        let current = if old.exists() {
            Some(manifest(&old).ok_or_else(denied)?)
        } else {
            None
        };
        if self.panel().exists() && !self.dir.join("panel.managed").is_file() {
            return Err(denied());
        }
        fs::create_dir_all(&self.dir)?;
        write(&self.dir.join("panel.managed"), PANEL.as_bytes())?;
        fs::create_dir_all(self.panel().join("assets"))?;
        for (name, contents) in PACKAGE {
            if *name != "manifest.json" {
                write(&self.panel().join(name), contents)?
            }
        }
        write(&self.panel().join("manifest.json"), PACKAGE[0].1)?;
        let bridge = self.dir.join("bridge.id");
        if !fs::read_to_string(&bridge)
            .ok()
            .is_some_and(|s| uuid::Uuid::parse_str(s.trim()).is_ok())
        {
            write(&bridge, uuid::Uuid::new_v4().to_string().as_bytes())?;
        }
        if let Some(value) = &current {
            if value["path"].as_str().map(Path::new) != Some(&self.exe)
                && self.registry.get()?.as_ref() == Some(&old)
            {
                write(&previous, &serde_json::to_vec(value)?)?;
            }
        }
        let document = json!({"name":HOST,"description":"Kava for Chrome","type":"stdio",
            "path":self.exe,"allowed_origins":[pipe::ORIGIN]});
        write(&old, &serde_json::to_vec_pretty(&document)?)?;
        if let Err(error) = self.registry.set(Some(&old)) {
            if let Some(value) = current {
                write(&old, &serde_json::to_vec(&value)?)?
            } else {
                remove(&old)?
            }
            return Err(error);
        }
        Ok(())
    }

    fn detach(&self) -> io::Result<()> {
        if self.other()? || self.dir.is_symlink() {
            return Err(denied());
        }
        let host = self.host();
        let own = manifest(&host).ok_or_else(denied)?;
        if own["path"].as_str().map(Path::new) != Some(&self.exe) {
            return Err(denied());
        }
        let previous = self.dir.join("previous.json");
        if let Some(value) = manifest(&previous)
            .filter(|v| v["path"].as_str().is_some_and(|p| Path::new(p).is_file()))
        {
            write(&host, &serde_json::to_vec(&value)?)?;
            remove(&previous)?;
            return Ok(());
        }
        self.registry.set(None)?;
        remove(&host)?;
        remove(&self.dir.join("bridge.id"))?;
        remove(&previous)
    }

    fn status(&self, active: bool, extension: Option<&str>, no_engine: bool) -> &'static str {
        match self.registry.get() {
            Ok(None) => return "host",
            Ok(Some(path)) if path == self.host() => (),
            _ => return "other",
        }
        let Some(value) = manifest(&self.host()) else {
            return "host";
        };
        if value["path"].as_str().map(Path::new) != Some(&self.exe) {
            return "other";
        }
        if !active {
            return "offline";
        }
        let Some(extension) = extension else {
            return "absent";
        };
        if extension != PANEL {
            return "legacy";
        }
        if no_engine {
            return "engine";
        }
        "ready"
    }
}

static PANEL_CONTACT: Mutex<Option<(Instant, String)>> = Mutex::new(None);
// Earlier panels send ping without a version. A subsequent hello will replace
// this empty marker, never guess the version of an unversioned installation.
pub(super) fn ping() {
    *PANEL_CONTACT.lock() = Some((Instant::now(), String::new()));
}
pub(super) fn hello(version: &str) -> Value {
    if version.len() > 24
        || !version.chars().all(|ch| ch.is_ascii_digit() || ch == '.')
        || semver::Version::parse(version).is_err()
    {
        return json!({"error":"invalid"});
    }
    *PANEL_CONTACT.lock() = Some((Instant::now(), version.to_owned()));
    json!({"ok":true,"compatible":version==PANEL})
}

fn short_version(raw: Option<String>) -> Option<String> {
    let value = raw?;
    let version = value
        .split_whitespace()
        .find(|s| s.as_bytes().first().is_some_and(|b| b.is_ascii_digit()))?
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .next()?
        .trim_matches('.');
    (!version.is_empty() && version.len() <= 24).then(|| version.to_owned())
}

pub(super) async fn versions(app: &AppHandle) -> Value {
    use crate::media::{probe_binary, BinaryKind::*};
    let (extract, encode, probe) = tokio::join!(
        probe_binary(app, YtDlp),
        probe_binary(app, Ffmpeg),
        probe_binary(app, Ffprobe)
    );
    json!({"app":env!("CARGO_PKG_VERSION"),"supported":PANEL,"ytDlp":short_version(extract.version),
        "ffmpeg":short_version(encode.version),"ffprobe":short_version(probe.version)})
}

pub(super) async fn test(app: &AppHandle) -> Result<Value, String> {
    let bridge = Installation::current().map_err(|_| "host")?;
    let mut info = versions(app).await;
    let extension = PANEL_CONTACT
        .lock()
        .as_ref()
        .filter(|(when, _)| when.elapsed() < Duration::from_secs(180))
        .map(|(_, version)| version.clone());
    let missing = info["ytDlp"].is_null() || info["ffmpeg"].is_null() || info["ffprobe"].is_null();
    info["status"] = json!(bridge.status(pipe::connected(), extension.as_deref(), missing));
    info["path"] = json!(bridge.exe);
    info["extension"] = json!(extension.filter(|version| !version.is_empty()));
    Ok(info)
}

static INSTALL: LazyLock<Mutex<()>> = LazyLock::new(Default::default);
pub(super) fn configure(app: &AppHandle, operation: &str) -> Result<(), String> {
    let _guard = INSTALL.lock();
    let bridge = Installation::current().map_err(|_| "host")?;
    match operation {
        "link" => {
            bridge.attach().map_err(|_| "host")?;
            pipe::attach(app).map_err(|_| "offline")?;
        }
        "unlink" => {
            bridge.detach().map_err(|_| "host")?;
            pipe::disconnect();
            *PANEL_CONTACT.lock() = None;
        }
        "folder" => {
            if !bridge.panel().is_dir()
                || bridge.panel().is_symlink()
                || !bridge.dir.join("panel.managed").is_file()
            {
                return Err("host".to_owned());
            }
            open::that(bridge.panel()).map_err(|_| "host")?;
        }
        _ => return Err("invalid".to_owned()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(root: &Path, copy: &str) -> Installation {
        let exe = root.join(copy).join("Kava.exe");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, b"app").unwrap();
        Installation {
            dir: root.join("Chrome"),
            exe,
            registry: Registry::Fixture(root.join("test-registry")),
        }
    }

    #[test]
    fn attach_move_detect_incompatibility_and_restore_previous_installation() {
        let temp = tempfile::tempdir().unwrap();
        let first = fixture(temp.path(), "first");
        assert_eq!(first.status(false, None, false), "host");
        first.attach().unwrap();
        assert_eq!(first.status(false, None, false), "offline");
        assert_eq!(first.status(true, None, false), "absent");
        assert_eq!(first.status(true, Some("1.1.1"), false), "legacy");
        assert_eq!(first.status(true, Some(PANEL), false), "ready");
        assert_eq!(first.status(true, Some(PANEL), true), "engine");
        let manifest: Value =
            serde_json::from_slice(&fs::read(first.dir.join("panel/manifest.json")).unwrap())
                .unwrap();
        assert_eq!(manifest["version"], PANEL);
        let second = fixture(temp.path(), "other");
        assert_eq!(second.status(true, Some(PANEL), false), "other");
        second.attach().unwrap();
        assert_eq!(second.status(true, Some(PANEL), false), "ready");
        assert_eq!(first.status(true, Some(PANEL), false), "other");
        second.detach().unwrap();
        assert_eq!(first.status(true, Some(PANEL), false), "ready");
        first.detach().unwrap();
        assert_eq!(first.status(false, None, false), "host");
        assert!(first.exe.is_file() && second.exe.is_file());
    }

    #[test]
    fn an_unrelated_host_is_not_replaced_or_deleted() {
        let temp = tempfile::tempdir().unwrap();
        let copy = fixture(temp.path(), "app");
        let foreign = temp.path().join("different-host.json");
        copy.registry.set(Some(&foreign)).unwrap();
        assert!(copy.attach().is_err());
        assert!(copy.detach().is_err());
        assert_eq!(copy.registry.get().unwrap(), Some(foreign));
    }
}
