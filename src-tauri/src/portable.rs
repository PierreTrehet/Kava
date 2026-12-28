//! Playlist archives shared with Android. All archive names are identifiers,
//! never local destinations chosen by the archive writer.
mod files;
mod packing;
mod parts;
mod publish;
#[cfg(test)]
mod publish_tests;
mod reading;
#[cfg(test)]
mod reading_tests;
mod schema;
#[cfg(test)]
mod tests;

pub(crate) use files::{check_path, Published};
pub(crate) use schema::private_label;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

type Result<T> = std::result::Result<T, String>;

// Names in a manifest describe the received copy, even when the bytes
// contain no tags and a local name collision required a numeric suffix.
// Persist these labels with the new row, never over an existing correction.
pub(crate) fn imported_labels(row: &crate::db::LibraryCacheRecord) -> Result<(String, String)> {
    let details = crate::organizer::validated(crate::organizer::Details {
        title: Some(row.title.clone()),
        artist: Some(row.uploader.clone()),
        ..Default::default()
    })
    .map_err(|_| "link.rollback")?;
    Ok((
        row.id.clone(),
        serde_json::to_string(&details).map_err(|_| "link.rollback")?,
    ))
}

#[derive(Default)]
struct Work {
    cancelled: Arc<AtomicBool>,
    progress: Option<tauri::ipc::Channel<Progress>>,
}
#[derive(Clone, Serialize)]
pub struct Progress {
    label: &'static str,
    done: usize,
    total: usize,
}
impl Work {
    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err("link.operationCancelled".into())
        } else {
            Ok(())
        }
    }
    fn step(&self, label: &'static str, done: usize, total: usize) -> Result<()> {
        self.check()?;
        if let Some(channel) = &self.progress {
            let stride = (total / 250).max(1);
            if done <= 1 || done == total || done % stride == 0 {
                let _ = channel.send(Progress { label, done, total });
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Ready,
    Present,
    Missing,
    Unsupported,
}

#[derive(Clone, Serialize)]
struct Entry {
    title: String,
    kind: String,
    bytes: u64,
    status: Status,
}
use crate::state::AppState;
use parking_lot::Mutex;
use serde::Deserialize;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

const STALE: &str = "link.oldPreview";
const TASK_FAILED: &str = "link.archiveError";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Output {
    Zip,
    Folder,
    Parts,
}

enum Prepared {
    Export {
        plan: packing::Export,
        path: PathBuf,
        output: Output,
    },
    Import {
        plan: reading::Import,
        locations: publish::Locations,
    },
}

#[derive(Default)]
pub struct Portable {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
    pending: Mutex<Option<(String, Instant, Prepared)>>,
}

struct Active<'a> {
    owner: &'a Portable,
    stop: Arc<AtomicBool>,
}

impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.owner.active.lock().take();
    }
}

impl Portable {
    fn begin(&self, id: &str) -> Result<Active<'_>> {
        if uuid::Uuid::parse_str(id).is_err() {
            return Err(STALE.into());
        }
        let mut current = self.active.lock();
        if current.is_some() {
            return Err("link.archiveBusy".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        *current = Some((id.into(), stop.clone()));
        Ok(Active { owner: self, stop })
    }
    fn cancel(&self, id: &str) {
        if let Some((key, stop)) = &*self.active.lock() {
            if key == id {
                stop.store(true, Ordering::Relaxed);
            }
        }
        let mut pending = self.pending.lock();
        if pending.as_ref().is_some_and(|(key, _, _)| key == id) {
            pending.take();
        }
    }
    fn take(&self, id: &str) -> Result<Prepared> {
        let mut pending = self.pending.lock();
        if pending.as_ref().is_none_or(|(key, _, _)| key != id) {
            return Err(STALE.into());
        }
        let (_, when, prepared) = pending.take().ok_or(STALE)?;
        if when.elapsed() > Duration::from_secs(900) {
            return Err(STALE.into());
        }
        Ok(prepared)
    }
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    ExportZip { ids: Vec<String> },
    ExportFolder { ids: Vec<String> },
    ExportParts { ids: Vec<String> },
    ImportZip,
    ImportFolder,
}

#[derive(Serialize)]
struct Summary {
    name: String,
    count: usize,
}

#[derive(Serialize)]
pub struct Review {
    name: String,
    groups: Vec<Summary>,
    entries: Vec<Entry>,
    volumes: Vec<publish::Volume>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<parts::Layout>,
}

impl Prepared {
    fn review(&self) -> Result<Review> {
        let (manifest, path, volumes, parts) = match self {
            Self::Export { plan, path, output } => {
                let layout = if *output == Output::Parts {
                    Some(parts::Layout::for_archive(&plan.manifest, parts::GIB)?)
                } else {
                    None
                };
                (
                    &plan.manifest,
                    path,
                    vec![plan.volume(path, layout)?],
                    layout,
                )
            }
            Self::Import { plan, locations } => (
                plan.manifest(),
                &plan.path,
                locations.volumes.clone(),
                plan.contents.parts.as_ref().map(parts::Inventory::layout),
            ),
        };
        let groups = manifest
            .groups
            .iter()
            .map(|group| Summary {
                name: group.name.clone(),
                count: group.media_ids.len(),
            })
            .collect();
        let mut entries: Vec<_> = manifest
            .media
            .iter()
            .map(|item| Entry {
                title: item.title.clone(),
                kind: item.kind.clone(),
                bytes: item.bytes,
                status: match self {
                    Self::Export { .. } => Status::Ready,
                    Self::Import { plan, .. } => plan.status(item),
                },
            })
            .collect();
        if let Self::Export { plan, .. } = self {
            entries.extend_from_slice(&plan.omitted);
        }
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(Review {
            name,
            groups,
            entries,
            volumes,
            parts,
        })
    }
}

// Native pickers are the sole authority for input and output paths. The
// renderer holds an expiring opaque request ID, never a writable filesystem path.
#[derive(Deserialize)]
pub struct DialogLabels {
    title: String,
    filter: String,
}

fn choose(
    labels: Option<DialogLabels>,
    app: AppHandle,
    state: AppState,
    request: Request,
    work: &Work,
) -> Result<Option<Prepared>> {
    let dir = matches!(
        &request,
        Request::ImportFolder | Request::ExportFolder { .. } | Request::ExportParts { .. }
    );
    let export = matches!(
        &request,
        Request::ExportFolder { .. } | Request::ExportZip { .. } | Request::ExportParts { .. }
    );
    let labels = labels.as_ref().filter(|words| {
        [&words.title, &words.filter].into_iter().all(|part| {
            (1..=120).contains(&part.chars().count()) && !part.chars().any(char::is_control)
        })
    });
    let title = labels.map(|words| words.title.as_str());
    let filter = labels.map_or("Archive Kava", |words| words.filter.as_str());
    let file = app.dialog().file();
    let chosen = match &request {
        Request::ExportZip { .. } => file
            .add_filter(filter, &["zip"])
            .set_title(title.unwrap_or("Emporter les playlists"))
            .set_file_name("Playlists Kava.zip")
            .blocking_save_file(),
        Request::ImportZip => file
            .add_filter(filter, &["zip"])
            .set_title(title.unwrap_or("Ouvrir une archive Kava"))
            .blocking_pick_file(),
        Request::ExportFolder { .. } | Request::ExportParts { .. } => file
            .set_title(title.unwrap_or("Choisir le dossier où créer la copie"))
            .blocking_pick_folder(),
        Request::ImportFolder => file
            .set_title(title.unwrap_or("Choisir le dossier contenant kava.json ou kava.parts.json"))
            .blocking_pick_folder(),
    };
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    work.check()?;
    let path = chosen.into_path().map_err(|_| "link.localOnly")?;
    let mut path =
        crate::commands::safe_local_path(&path.to_string_lossy()).or_else(|problem| {
            if dir && export && path.parent().is_none() && path.is_absolute() {
                Ok(path)
            } else {
                Err(problem)
            }
        })?;
    if dir && export {
        let parent = path;
        path = (1..10_000)
            .map(|n| {
                if n == 1 {
                    parent.join("Playlists Kava")
                } else {
                    parent.join(format!("Playlists Kava ({n})"))
                }
            })
            .find(|p| p.symlink_metadata().is_err())
            .ok_or("link.chooseAnother")?;
    }
    if !dir
        && !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("link.zipOnly".into());
    }
    let output = match &request {
        Request::ExportFolder { .. } => Output::Folder,
        Request::ExportParts { .. } => Output::Parts,
        _ => Output::Zip,
    };
    let data = match request {
        Request::ExportZip { ids }
        | Request::ExportFolder { ids }
        | Request::ExportParts { ids } => {
            let plan = packing::prepare_export(&state, &ids, work)?;
            Prepared::Export { plan, path, output }
        }
        Request::ImportZip | Request::ImportFolder => {
            if dir != path.is_dir() {
                return Err("link.zipOrFolder".into());
            }
            let plan = reading::prepare_import(&state, &path, work)?;
            let locations = publish::locations(&state, &plan)?;
            Prepared::Import { plan, locations }
        }
    };
    Ok(Some(data))
}

#[tauri::command]
pub async fn portable_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    portable: State<'_, Portable>,
    id: String,
    request: Request,
    labels: Option<DialogLabels>,
    progress: tauri::ipc::Channel<Progress>,
) -> Result<Option<Review>> {
    let guard = portable.begin(&id)?;
    portable.pending.lock().take();
    let work = Work {
        cancelled: guard.stop.clone(),
        progress: Some(progress),
    };
    let state = state.inner().clone();
    let selected = tokio::task::spawn_blocking(move || choose(labels, app, state, request, &work))
        .await
        .map_err(|_| TASK_FAILED)??;
    if let Some(plan) = selected {
        let review = plan.review()?;
        let mut pending = portable.pending.lock();
        if guard.stop.load(Ordering::Relaxed) {
            return Err("link.operationCancelled".into());
        }
        *pending = Some((id, Instant::now(), plan));
        Ok(Some(review))
    } else {
        Ok(None)
    }
}

#[derive(Serialize)]
pub struct Receipt {
    files: usize,
    created: usize,
    linked: usize,
}

#[tauri::command]
pub async fn portable_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    portable: State<'_, Portable>,
    id: String,
    progress: tauri::ipc::Channel<Progress>,
) -> Result<Receipt> {
    let guard = portable.begin(&id)?;
    let data = portable.take(&id)?;
    let state = state.inner().clone();
    let work = Work {
        cancelled: guard.stop.clone(),
        progress: Some(progress),
    };
    match data {
        Prepared::Export { plan, path, output } => tokio::task::spawn_blocking(move || {
            plan.validate_sources(&state)?;
            match output {
                Output::Folder => plan.write_folder(&path, &work)?,
                Output::Parts => plan.write_parts(&path, parts::GIB, &work)?,
                Output::Zip => plan.write_zip(&path, &work)?,
            }
            Ok(Receipt {
                files: plan.manifest.media.len(),
                created: plan.manifest.groups.len(),
                linked: plan.manifest.groups.iter().map(|g| g.media_ids.len()).sum(),
            })
        })
        .await
        .map_err(|_| TASK_FAILED)?,
        Prepared::Import { plan, locations } => {
            let (staged, work, state, plan) = tokio::task::spawn_blocking(move || {
                publish::stage(&state, &plan, &locations, &work)
                    .map(|prepared| (prepared, work, state, plan))
            })
            .await
            .map_err(|_| TASK_FAILED)??;
            let ffprobe = crate::media::binary_path(&app, crate::media::BinaryKind::Ffprobe)
                .unwrap_or_default();
            let verified = staged.verify(&ffprobe, &work).await?;
            let write = crate::commands::LIBRARY_WRITE.lock().await;
            let imported = tokio::task::spawn_blocking(move || {
                // Keep the lock until the commit or rollback finishes
                // even if the requesting window closes first.
                let _write = write;
                verified.publish(&state, &plan, &work)
            })
            .await
            .map_err(|_| TASK_FAILED)??;
            crate::worker::emit_job_batch(&app, imported.jobs, false);
            let _ = app.emit("kava-library-changed", ());
            Ok(Receipt {
                files: imported.files,
                created: imported.created,
                linked: imported.linked,
            })
        }
    }
}

#[tauri::command]
pub fn portable_cancel(portable: State<'_, Portable>, id: String) {
    portable.cancel(&id);
}
