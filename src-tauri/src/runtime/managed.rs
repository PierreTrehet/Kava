//! The updater never overwrites a running binary. Each validated tool set lives in a
//! unique directory, and one atomic metadata replacement selects the whole generation.
use super::{BinaryKind, RuntimeError};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::LazyLock,
};
use uuid::Uuid;

pub(super) const WEEK: i64 = 7 * 24 * 3600;
const RETRY: i64 = 3600;
const MAX_LEDGER: u64 = 128 * 1024;
const LEDGER: &str = "maintenance-v1.json";

#[derive(Debug, Clone, Copy, Ord, PartialOrd, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    YtDlp,
    Ffmpeg,
    Mpv,
    Kava,
}

impl Group {
    pub(super) fn for_tool(kind: BinaryKind) -> Self {
        match kind {
            BinaryKind::YtDlp => Self::YtDlp,
            BinaryKind::Ffmpeg | BinaryKind::Ffprobe => Self::Ffmpeg,
            BinaryKind::Mpv => Self::Mpv,
        }
    }
    pub(super) fn tools(self) -> &'static [BinaryKind] {
        match self {
            Self::YtDlp => &[BinaryKind::YtDlp],
            Self::Ffmpeg => &[BinaryKind::Ffmpeg, BinaryKind::Ffprobe],
            Self::Mpv => &[BinaryKind::Mpv],
            Self::Kava => &[],
        }
    }
}

pub(super) fn groups() -> &'static [Group] {
    if cfg!(all(windows, target_arch = "x86_64")) {
        &[Group::YtDlp, Group::Ffmpeg, Group::Mpv, Group::Kava]
    } else {
        // Other desktop targets do not ship the Windows-only FFmpeg/mpv archives.
        &[Group::YtDlp, Group::Kava]
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(super) struct Generation {
    id: Uuid,
    pub version: String,
}

impl Generation {
    pub fn new(version: &str) -> Self {
        Self {
            id: Uuid::new_v4(),
            version: version.to_owned(),
        }
    }
    pub fn path(&self, root: &Path) -> PathBuf {
        root.join(format!("set-{}", self.id))
    }
    pub fn complete(&self, root: &Path, group: Group) -> bool {
        let dir = self.path(root);
        real_dir(&dir)
            && !group.tools().is_empty()
            && group
                .tools()
                .iter()
                .all(|kind| regular(&dir.join(kind.filename())))
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub(super) struct Pending {
    pub package: Generation,
    pub signature: String,
    pub attempted: bool,
}

#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub(super) struct Entry {
    pub checked: Option<i64>,
    pub failed: Option<i64>,
    pub latest: Option<String>,
    pub error: Option<String>,
    pub available: bool,
    pub preview: bool,
    pub current: Option<Generation>,
    pub previous: Option<Generation>,
}

impl Entry {
    // An offline check must neither consume a week nor hammer GitHub on every reopen.
    // A clock reset invalidates dates in the future.
    pub fn eligible_at(&self, now: i64) -> i64 {
        if let Some(failed) = self.failed.filter(|&t| t > 0 && t <= now) {
            return failed.saturating_add(RETRY);
        }
        if self.preview {
            return 0;
        }
        self.checked
            .filter(|&t| t > 0 && t <= now)
            .map(|t| t.saturating_add(WEEK))
            .unwrap_or(0)
    }
    pub fn activate(&mut self, set: Generation) {
        self.previous = self.current.replace(set);
        self.available = false;
    }
    pub fn success(&mut self, now: i64, version: String, available: bool) {
        self.checked = Some(now);
        self.error = None;
        self.preview = false;
        self.failed = None;
        self.latest = Some(version);
        self.available = available;
    }
    pub fn failure(&mut self, now: i64, err: &RuntimeError) {
        self.failed = Some(now);
        self.error = Some(err.code().into());
    }
}

#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub(super) struct Ledger {
    pub entries: BTreeMap<Group, Entry>,
    pub pending: Option<Pending>,
    pub app_downloadable: bool,
    pub can_stage_app: bool,
    pub app_version: String,
}

pub(super) fn regular(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0)
}
pub(super) fn real_dir(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !is_reparse(&m))
}
#[cfg(windows)]
fn is_reparse(m: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    m.file_attributes() & 0x400 != 0
}
#[cfg(not(windows))]
fn is_reparse(_: &fs::Metadata) -> bool {
    false
}

pub(super) fn root() -> PathBuf {
    crate::media::runtime_bin_dir().join("managed")
}

pub(super) fn acquire(root: &Path) -> Result<File, RuntimeError> {
    let parent = root.parent().ok_or(RuntimeError::Io)?;
    fs::create_dir_all(parent)?;
    if !real_dir(parent) {
        return Err(RuntimeError::Io);
    }
    fs::create_dir_all(root)?;
    if !real_dir(root) {
        return Err(RuntimeError::Io);
    }
    let path = root.join("maintenance.lock");
    if path.is_symlink() {
        return Err(RuntimeError::Io);
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    file.try_lock().map_err(|_| RuntimeError::Busy)?;
    Ok(file)
}

fn temp_name(name: &str, prefix: &str, suffix: &str) -> bool {
    name.strip_prefix(prefix)
        .and_then(|n| n.strip_suffix(suffix))
        .is_some_and(|id| {
            (6..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

fn remove_known_files(dir: &Path, staging: bool) {
    if !real_dir(dir) {
        return;
    }
    let Ok(children) = fs::read_dir(dir) else {
        return;
    };
    for child in children.flatten().take(8) {
        let path = child.path();
        let Some(name) = path.file_name().and_then(|v| v.to_str()) else {
            continue;
        };
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && !is_reparse(&m))
        {
            continue;
        }
        if name == "setup.exe"
            || (staging && temp_name(name, ".kava-update-", ".part"))
            || [
                BinaryKind::YtDlp,
                BinaryKind::Ffmpeg,
                BinaryKind::Ffprobe,
                BinaryKind::Mpv,
            ]
            .iter()
            .any(|k| k.filename() == name)
        {
            let _ = fs::remove_file(path);
        }
    }
    // An unexpected file or a busy executable keeps its directory.
    let _ = fs::remove_dir(dir);
}

impl Ledger {
    pub fn load(root: &Path) -> Self {
        let path = root.join(LEDGER);
        if !real_dir(root)
            || !path
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= MAX_LEDGER)
        {
            return Self::default();
        }
        fs::read(path)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or_default()
    }
    pub fn save(&self, root: &Path) -> Result<(), RuntimeError> {
        let mut file = tempfile::Builder::new()
            .prefix(".ledger-")
            .tempfile_in(root)?;
        serde_json::to_writer(file.as_file_mut(), self).map_err(|_| RuntimeError::Io)?;
        file.flush()?;
        file.as_file().sync_all()?;
        file.persist(root.join(LEDGER))
            .map_err(|_| RuntimeError::Io)?;
        if root == self::root() {
            *LIVE.write() = self.clone();
        }
        Ok(())
    }
    pub fn tool(&self, root: &Path, kind: BinaryKind) -> Option<PathBuf> {
        let group = Group::for_tool(kind);
        let entry = self.entries.get(&group)?;
        if !real_dir(root) {
            return None;
        }
        [&entry.current, &entry.previous]
            .into_iter()
            .flatten()
            .find(|set| set.complete(root, group))
            .map(|set| set.path(root).join(kind.filename()))
    }
    // Only collect obsolete Kava-owned sets, only after a grace period and never follow
    // links or delete a foreign file. A locked executable is simply left for another run.
    pub fn cleanup(&self, root: &Path) {
        let Ok(children) = fs::read_dir(root) else {
            return;
        };
        for entry in children.flatten().take(1024) {
            let dir = entry.path();
            let Some(name) = dir.file_name().and_then(|v| v.to_str()) else {
                continue;
            };
            // The inter-process lock is held. Leftover scratch files cannot belong
            // to a live transfer. Never inspect the user's Downloads directory.
            if temp_name(name, ".kava-check-", "") || temp_name(name, ".kava-setup-", "") {
                remove_known_files(&dir, true);
                continue;
            }
            if temp_name(name, ".ledger-", "")
                && dir
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && !is_reparse(&m))
            {
                let _ = fs::remove_file(dir);
                continue;
            }
            let Some(id) = name
                .strip_prefix("set-")
                .and_then(|s| Uuid::parse_str(s).ok())
            else {
                continue;
            };
            let in_use = self
                .entries
                .values()
                .flat_map(|v| [&v.current, &v.previous])
                .flatten()
                .any(|s| s.id == id)
                || self.pending.as_ref().is_some_and(|p| p.package.id == id);
            if in_use
                || !real_dir(&dir)
                || !dir
                    .metadata()
                    .and_then(|v| v.modified())
                    .ok()
                    .and_then(|v| v.elapsed().ok())
                    .is_some_and(|d| d.as_secs() >= WEEK as u64)
            {
                continue;
            }
            remove_known_files(&dir, false);
        }
    }
}

static LIVE: LazyLock<parking_lot::RwLock<Ledger>> =
    LazyLock::new(|| parking_lot::RwLock::new(Ledger::load(&root())));

pub(crate) fn selected(kind: BinaryKind) -> Option<PathBuf> {
    LIVE.read().tool(&root(), kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn successful_checks_survive_reopen_failures_retry_separately() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let start = 1750000000;
        let mut ledger = Ledger::default();
        let entry = ledger.entries.entry(Group::Ffmpeg).or_default();
        assert_eq!(entry.eligible_at(start), 0);
        entry.success(start, "9.1".into(), false);
        ledger
            .entries
            .entry(Group::Mpv)
            .or_default()
            .failure(start, &RuntimeError::Network);
        ledger.save(root).unwrap();
        let ledger = Ledger::load(root);
        let ff = &ledger.entries[&Group::Ffmpeg];
        assert!(ff.eligible_at(start + WEEK - 1) > start + WEEK - 1);
        assert_eq!(ff.eligible_at(start + WEEK), start + WEEK);
        assert_eq!(ff.eligible_at(start - 1), 0);
        let mpv = &ledger.entries[&Group::Mpv];
        assert_eq!(mpv.eligible_at(start + 1), start + RETRY);
        assert_eq!(mpv.checked, None);
        assert_eq!(mpv.error.as_deref(), Some("NETWORK_FAILED"));
        let mut read_only = ff.clone();
        read_only.preview = true;
        assert_eq!(read_only.eligible_at(start + 1), 0);
    }

    #[test]
    fn activation_is_atomic_and_ffmpeg_fallback_is_always_a_pair() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut ledger = Ledger::default();
        let first = Generation::new("9.0");
        let second = Generation::new("9.1");
        for set in [&first, &second] {
            fs::create_dir(set.path(root)).unwrap();
            for &tool in Group::Ffmpeg.tools() {
                fs::write(set.path(root).join(tool.filename()), &set.version).unwrap();
            }
        }
        ledger
            .entries
            .entry(Group::Ffmpeg)
            .or_default()
            .activate(first.clone());
        ledger.save(root).unwrap();
        let running = ledger.tool(root, BinaryKind::Ffmpeg).unwrap();
        ledger
            .entries
            .get_mut(&Group::Ffmpeg)
            .unwrap()
            .activate(second.clone());
        assert_eq!(
            Ledger::load(root).tool(root, BinaryKind::Ffmpeg),
            Some(running.clone())
        );
        ledger.save(root).unwrap();
        let reopened = Ledger::load(root);
        assert_eq!(fs::read_to_string(&running).unwrap(), "9.0");
        assert_eq!(
            reopened.tool(root, BinaryKind::Ffmpeg).unwrap().parent(),
            Some(second.path(root).as_path())
        );
        fs::remove_file(second.path(root).join(BinaryKind::Ffprobe.filename())).unwrap();
        for &tool in Group::Ffmpeg.tools() {
            assert_eq!(
                reopened.tool(root, tool).unwrap().parent(),
                Some(first.path(root).as_path())
            );
        }
        fs::write(root.join(LEDGER), b"bad data").unwrap();
        assert!(Ledger::load(root).tool(root, BinaryKind::Ffmpeg).is_none());
    }

    #[test]
    fn interrupted_transfers_leave_no_scratch_data_and_never_delete_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let scratch = tempfile::Builder::new()
            .prefix(".kava-check-")
            .tempdir_in(root)
            .unwrap()
            .keep();
        let pending = tempfile::Builder::new()
            .prefix(".kava-setup-")
            .tempdir_in(root)
            .unwrap()
            .keep();
        fs::write(scratch.join(BinaryKind::Ffmpeg.filename()), "partial").unwrap();
        fs::write(pending.join(".kava-update-abc012.part"), "partial").unwrap();
        fs::write(pending.join("vacation.mp4"), "preserve").unwrap();
        fs::write(root.join(".ledger-abcABC"), "partial").unwrap();
        fs::write(root.join(".kava-update-abc012.part"), "outside").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, pending.join("ffmpeg")).unwrap();
        Ledger::default().cleanup(root);
        assert!(!scratch.exists());
        assert!(!pending.join(".kava-update-abc012.part").exists());
        assert!(!root.join(".ledger-abcABC").exists());
        assert_eq!(
            fs::read(root.join(".kava-update-abc012.part")).unwrap(),
            b"outside"
        );
        assert_eq!(fs::read(pending.join("vacation.mp4")).unwrap(), b"preserve");
        #[cfg(unix)]
        assert!(pending.join("ffmpeg").is_symlink());
    }
    #[test]
    fn concurrent_instances_cannot_commit_together() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("managed");
        let first = acquire(&root).unwrap();
        assert!(acquire(&root).is_err());
        drop(first);
        assert!(acquire(&root).is_ok());
    }
    #[cfg(unix)]
    #[test]
    fn managed_paths_reject_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("managed");
        std::os::unix::fs::symlink(dir.path(), &root).unwrap();
        assert!(acquire(&root).is_err());
    }
}
