//! One in-memory watch list per profile. SQLite remains the source of media,
//! including the first paint. An unobserved tree is always checked on the
//! next refresh. Never infer unchanged file contents from a directory mtime.
use super::{normalize_path, scan_dirs_for, utc_now_string, AppState, FolderMeta, LibraryItem};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Instant, SystemTime},
};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexFolder {
    pub id: String,
    pub name: String,
    pub name_key: Option<&'static str>,
    pub path: String,
    pub state: &'static str,
    pub watched: bool,
    pub available: usize,
    pub missing: usize,
    pub passes: u64,
    pub checked_at: Option<String>,
    pub duration_ms: Option<u64>,
    pub problem: Option<&'static str>,
}

struct Root {
    view: IndexFolder,
    kind: &'static str,
    folder: Option<FolderMeta>,
}

fn inventory(state: &AppState) -> Result<Vec<Root>, String> {
    let prefs = state
        .preferences()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    let mut roots: Vec<Root> = Vec::new();
    let mut add = |path: PathBuf, kind: &'static str, name: &str, folder: Option<FolderMeta>| {
        let display = normalize_path(&path);
        let id = Uuid::new_v5(
            &Uuid::NAMESPACE_URL,
            format!("index:{}", display.to_ascii_lowercase()).as_bytes(),
        )
        .to_string();
        if let Some(old) = roots.iter_mut().find(|r| r.view.id == id) {
            if folder.is_some() {
                old.folder = folder;
                old.view.name = name.to_owned();
                old.view.name_key = None;
            } else if old.kind != kind {
                old.view.name = "Audio et vidéo".into();
                old.view.name_key = Some("link.mixed");
            }
            return;
        }
        roots.push(Root {
            view: IndexFolder {
                id,
                name: name.to_owned(),
                name_key: folder.is_none().then_some(if kind == "audio" {
                    "link.audio"
                } else {
                    "link.video"
                }),
                path: display,
                state: "pending",
                watched: false,
                available: 0,
                missing: 0,
                passes: 0,
                checked_at: None,
                duration_ms: None,
                problem: None,
            },
            kind,
            folder,
        });
    };
    for (path, kind) in scan_dirs_for(&prefs) {
        add(
            path,
            kind,
            if kind == "audio" { "Audio" } else { "Vidéo" },
            None,
        );
    }
    for row in state.folders().map_err(|e| e.to_string())? {
        let kind = match row.kind.as_str() {
            "audio" => "audio",
            "video" => "video",
            _ => "mixed",
        };
        let path = PathBuf::from(row.path);
        let folder = FolderMeta {
            id: row.id,
            name: row.name.clone(),
            canonical_path: path.clone(),
            path_string: normalize_path(&path),
            kind: kind.to_owned(),
        };
        add(path, kind, &row.name, Some(folder));
    }
    Ok(roots)
}

#[derive(Default)]
pub(crate) struct DirectoryIndex {
    watcher: Mutex<Option<RecommendedWatcher>>,
    observed: Arc<Mutex<HashMap<String, Observation>>>,
}

struct Observation {
    view: IndexFolder,
    canonical: PathBuf,
    token: String,
    stamp: Option<(SystemTime, SystemTime)>,
    kind: &'static str,
    folder: Option<(String, String)>,
    changed: bool,
    restart: bool,
    directories: HashSet<String>,
    edits: HashSet<String>,
}

impl Observation {
    fn same_registration(&self, root: &Root) -> bool {
        self.kind == root.kind
            && self.view.name == root.view.name
            && self.view.name_key == root.view.name_key
            && self.folder.as_ref().map(|(id, kind)| (id, kind))
                == root
                    .folder
                    .as_ref()
                    .map(|folder| (&folder.id, &folder.kind))
    }

    fn status(&self, root: &Root) -> IndexFolder {
        let mut view = self.view.clone();
        if (self.changed || !self.same_registration(root)) && view.state == "ready" {
            view.state = "changed";
        }
        view.name.clone_from(&root.view.name);
        view.name_key = root.view.name_key;
        view
    }
}

// Match a complete path component (e.g. Music is not Music-old).
fn inside(token: &str, root: &str) -> bool {
    Path::new(token).starts_with(root)
}

fn note_event(observed: &mut HashMap<String, Observation>, event: notify::Result<notify::Event>) {
    let Ok(event) = event else {
        for row in observed.values_mut() {
            row.restart = true;
            row.changed = true;
        }
        return;
    };
    if event.need_rescan() || event.paths.is_empty() {
        for row in observed.values_mut() {
            row.changed = true;
            row.restart = true;
        }
        return;
    }
    if event.kind.is_access() {
        return;
    }
    for path in event.paths {
        let key = normalize_path(&path).to_ascii_lowercase();
        let owner = observed
            .values_mut()
            .filter(|row| inside(&key, &row.token))
            .max_by_key(|row| row.token.len());
        if let Some(owner) = owner {
            // Windows can report an attribute write on the first enumeration
            // of a new directory. Creates, removes and renames come as their
            // own events. Keep file writes made during the walk, even with
            // the same size. Never do I/O on this callback thread.
            let modification = matches!(
                event.kind,
                notify::EventKind::Modify(notify::event::ModifyKind::Any)
            );
            if modification && owner.directories.contains(&key) {
                continue;
            }
            if owner.edits.len() >= 4096 || (owner.token == key && event.kind.is_remove()) {
                // Keep memory bounded during a bulk import. Fall back to a
                // fresh probe if we can no longer trust the list of edits.
                owner.restart = true;
                owner.changed = true;
            } else {
                owner.edits.insert(key);
                if !modification || owner.view.state != "scanning" {
                    owner.changed = true;
                }
            }
        }
    }
}

pub(super) fn status(state: &AppState) -> Result<Vec<IndexFolder>, String> {
    // No path probes and no dependency on a slow recursive enumeration.
    let roots = inventory(state)?;
    let rows = state.directory_index().observed.lock();
    Ok(roots
        .into_iter()
        .map(|root| {
            rows.get(&root.view.id)
                .map(|row| row.status(&root))
                .unwrap_or(root.view)
        })
        .collect())
}

struct Tree {
    id: String,
    token: String,
    path: PathBuf,
    kind: &'static str,
    active: bool,
    fault: Option<&'static str>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum Scope {
    Check,
    Keep,
    Outside,
}

pub(super) struct Plan {
    observed: Arc<Mutex<HashMap<String, Observation>>>,
    trees: Vec<Tree>,
    report: WalkReport,
    selected: bool,
    pub folders: Vec<FolderMeta>,
    started: Instant,
    finalized: bool,
}

const GONE: &str = "link.indexGone";
fn describe(kind: ErrorKind) -> &'static str {
    match kind {
        ErrorKind::NotFound => GONE,
        ErrorKind::PermissionDenied => "link.indexAccess",
        _ => "link.indexRead",
    }
}

pub(super) fn prepare(state: &AppState, selected: Option<&str>) -> Result<Plan, String> {
    let mut roots = inventory(state)?;
    if selected.is_some_and(|id| !roots.iter().any(|r| r.view.id == id)) {
        return Err("link.indexRemoved".into());
    }
    let index = state.directory_index();
    let observed = index.observed.clone();
    let mut plan = Plan {
        observed: observed.clone(),
        selected: selected.is_some(),
        trees: Vec::new(),
        report: WalkReport::default(),
        folders: Vec::new(),
        started: Instant::now(),
        finalized: false,
    };
    let mut watcher = index.watcher.lock();
    if watcher.is_none() {
        let marks = observed.clone();
        *watcher =
            notify::recommended_watcher(move |event| note_event(&mut marks.lock(), event)).ok();
    }
    // Don't hold the callback's mutex while changing OS registrations.
    let mut retired = Vec::new();
    {
        let mut rows = observed.lock();
        let mut removed = Vec::new();
        rows.retain(|id, old| {
            let keep = roots.iter().any(|r| r.view.id == *id);
            if !keep {
                removed.push(old.token.clone());
                if old.view.watched {
                    retired.push(old.canonical.clone());
                }
            }
            keep
        });
        for token in removed {
            // A detached subfolder becomes part of its nearest remaining
            // parent. Refresh that parent to restore the right memberships.
            if let Some(parent) = rows
                .values_mut()
                .filter(|r| inside(&token, &r.token))
                .max_by_key(|r| r.token.len())
            {
                parent.changed = true;
            }
        }
    }
    if let Some(watcher) = watcher.as_mut() {
        for path in retired {
            let _ = watcher.unwatch(&path);
        }
    }

    for root in &mut roots {
        let id = &root.view.id;
        if selected.is_some_and(|target| target != id) {
            let rows = observed.lock();
            let path = rows
                .get(id)
                .map(|row| row.canonical.clone())
                .unwrap_or_else(|| PathBuf::from(&root.view.path));
            plan.push(root, path, false, None);
            continue;
        }
        let raw = Path::new(&root.view.path);
        let canonical = raw.canonicalize().unwrap_or_else(|_| raw.to_owned());
        let meta = canonical.metadata();
        let fault = match &meta {
            Ok(m) if m.is_dir() => None,
            Ok(_) => Some("link.indexNotFolder"),
            Err(e) => Some(describe(e.kind())),
        };
        let stamp = meta
            .as_ref()
            .ok()
            .and_then(|m| Some((m.created().ok()?, m.modified().ok()?)));
        let token = normalize_path(&canonical).to_ascii_lowercase();
        let mut release = None;
        let (active, register) = {
            let mut marks = observed.lock();
            let row = marks.entry(id.clone()).or_insert_with(|| Observation {
                view: root.view.clone(),
                canonical: canonical.clone(),
                token: token.clone(),
                stamp: None,
                kind: root.kind,
                folder: None,
                changed: true,
                restart: false,
                directories: HashSet::new(),
                edits: HashSet::new(),
            });
            let replaced =
                row.canonical != canonical || row.stamp.map(|v| v.0) != stamp.map(|v| v.0);
            if row.view.watched && (replaced || row.restart || fault.is_some()) {
                release = Some(row.canonical.clone());
                row.view.watched = false;
            }
            let active = selected.is_some()
                || !row.view.watched
                || row.changed
                || row.stamp != stamp
                || row.view.state != "ready"
                || !row.same_registration(root);
            if active {
                // Consume the notification *before* the walk. A second write
                // arriving while files are probed queues the next pass.
                if row.restart || (replaced && row.view.passes > 0) {
                    plan.report.force.insert(canonical.clone());
                }
                plan.report.edits.extend(row.edits.drain());
                row.changed = false;
                row.restart = false;
                if replaced {
                    row.directories.clear();
                }
                row.canonical = canonical.clone();
                row.token = token;
                row.kind = root.kind;
                row.folder = root.folder.as_ref().map(|f| (f.id.clone(), f.kind.clone()));
                row.stamp = stamp;
                row.view.state = "scanning";
                row.view.name.clone_from(&root.view.name);
                row.view.name_key = root.view.name_key;
                row.view.passes += 1;
                row.view.problem = None;
            }
            (active, active && fault.is_none() && !row.view.watched)
        };
        if let Some(watcher) = watcher.as_mut() {
            if let Some(old) = release {
                let _ = watcher.unwatch(&old);
            }
            if register && watcher.watch(&canonical, RecursiveMode::Recursive).is_ok() {
                if let Some(row) = observed.lock().get_mut(id) {
                    row.view.watched = true;
                }
            }
        }
        plan.push(root, canonical, active, fault);
    }
    plan.trees
        .sort_by_key(|root| std::cmp::Reverse(root.token.len()));
    Ok(plan)
}
impl Plan {
    fn push(&mut self, root: &mut Root, path: PathBuf, active: bool, fault: Option<&'static str>) {
        let token = normalize_path(&path).to_ascii_lowercase();
        if let Some(mut folder) = root.folder.take() {
            folder.canonical_path = path.clone();
            self.folders.push(folder);
        }
        self.trees.push(Tree {
            id: root.view.id.clone(),
            token,
            path,
            kind: root.kind,
            active,
            fault,
        });
    }

    pub fn targets(&self) -> Vec<(PathBuf, &'static str)> {
        self.trees
            .iter()
            .filter(|r| r.active && r.fault.is_none())
            .map(|r| (r.path.clone(), r.kind))
            .collect()
    }

    pub fn report(&mut self) -> WalkReport {
        self.report.boundaries = self.trees.iter().map(|r| r.token.clone()).collect();
        std::mem::take(&mut self.report)
    }

    fn owner(&self, token: &str) -> Option<&Tree> {
        self.trees.iter().find(|tree| inside(token, &tree.token))
    }

    pub fn scope(&self, token: &str) -> Scope {
        match self.owner(token) {
            Some(r) if r.active => Scope::Check,
            Some(_) => Scope::Keep,
            None if self.selected => Scope::Keep,
            None => Scope::Outside,
        }
    }

    pub fn unavailable(&self, token: &str) -> bool {
        self.owner(token).is_some_and(|r| r.fault.is_some())
    }

    pub fn finish(mut self, items: &[LibraryItem], mut report: WalkReport) {
        let now = utc_now_string();
        let duration = self.started.elapsed().as_millis() as u64;
        let mut counts: HashMap<&str, (usize, usize)> = HashMap::new();
        for item in items {
            if item.path.is_empty() {
                continue;
            }
            if let Some(tree) = self.owner(&item.path.to_ascii_lowercase()) {
                let count = counts.entry(&tree.id).or_default();
                if item.missing {
                    count.1 += 1;
                } else {
                    count.0 += 1;
                }
            }
        }
        {
            let mut marks = self.observed.lock();
            for tree in &self.trees {
                if let Some(row) = marks.get_mut(&tree.id) {
                    let view = &mut row.view;
                    (view.available, view.missing) =
                        counts.get(tree.id.as_str()).copied().unwrap_or_default();
                    if !tree.active {
                        continue;
                    }
                    row.directories = report.directories.remove(&tree.path).unwrap_or_default();
                    row.edits.retain(|key| !row.directories.contains(key));
                    row.changed |= !row.edits.is_empty();
                    let partial = report.errors.get(&tree.path).copied();
                    view.state = if tree.fault.is_some() {
                        "offline"
                    } else if partial.is_some() {
                        "partial"
                    } else {
                        "ready"
                    };
                    view.problem = tree.fault.or(partial);
                    view.checked_at = Some(now.clone());
                    view.duration_ms = Some(duration);
                }
            }
        }
        self.finalized = true;
    }
}

impl Drop for Plan {
    fn drop(&mut self) {
        if self.finalized {
            return;
        }
        let mut marks = self.observed.lock();
        for tree in self.trees.iter().filter(|r| r.active) {
            if let Some(row) = marks.get_mut(&tree.id) {
                row.restart = true;
                row.view.state = "failed";
                row.view.problem = Some("link.indexRefreshFailed");
                row.view.checked_at = Some(utc_now_string());
            }
        }
    }
}

#[derive(Default)]
pub(super) struct WalkReport {
    pub boundaries: HashSet<String>,
    pub errors: HashMap<PathBuf, &'static str>,
    directories: HashMap<PathBuf, HashSet<String>>,
    edits: HashSet<String>,
    force: HashSet<PathBuf>,
}

impl WalkReport {
    pub fn needs_probe(&self, root: &Path, token: &str) -> bool {
        self.edits.contains(token) || self.force.contains(root)
    }

    pub fn entered(&mut self, root: &Path, dir: &Path) {
        self.directories
            .entry(root.to_owned())
            .or_default()
            .insert(normalize_path(dir).to_ascii_lowercase());
    }

    pub fn failed(&mut self, root: &Path, kind: ErrorKind) {
        self.errors
            .entry(root.to_owned())
            .or_insert_with(|| describe(kind));
    }
}
