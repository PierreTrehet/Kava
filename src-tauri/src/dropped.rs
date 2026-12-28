//! Files dropped from Explorer are untrusted input, even on a local disk.
//! Only WebView2 supplies paths. The renderer confirms opaque item IDs and
//! the purpose of access, or cancels without changing the library.
use crate::{
    commands::{checked_media_path, safe_local_path},
    media,
    state::AppState,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

mod files;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod webview;
pub(crate) use files::Picked;
use files::*;

/// Reuse the import checks before opening a single local file for the TV.
/// This does not grant library access or check a phone's sharing permissions.
pub(crate) fn local_media_path(path: &Path) -> bool {
    files::local_path(path, false) && path.is_file()
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Play,
    Convert,
    Copy,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    checked: usize,
    total: usize,
    folders: Vec<String>,
    skipped: usize,
    duplicates: usize,
    truncated: bool,
    items: Option<Vec<Item>>,
    destinations: Option<Destinations>,
    error: Option<&'static str>,
}
struct Review {
    ticket: String,
    status: Status,
    files: Vec<Arc<Picked>>,
}
struct Grant {
    ticket: String,
    action: Action,
    files: Vec<Arc<Picked>>,
}
#[derive(Default)]
pub struct Inbox {
    review: Mutex<Option<Review>>,
    grants: Mutex<Vec<Grant>>,
}
impl Inbox {
    fn begin(&self, ticket: &str) {
        self.review.lock().replace(Review {
            ticket: ticket.into(),
            status: Status::default(),
            files: Vec::new(),
        });
    }
    fn update(&self, ticket: &str, edit: impl FnOnce(&mut Review)) -> bool {
        let mut pending = self.review.lock();
        let Some(review) = pending.as_mut().filter(|r| r.ticket == ticket) else {
            return false;
        };
        edit(review);
        true
    }
    fn finish(&self, ticket: &str, files: Vec<Arc<Picked>>, destinations: Option<Destinations>) {
        self.update(ticket, |review| {
            review.status.items = Some(files.iter().map(|file| file.item.clone()).collect());
            review.status.destinations = destinations;
            review.files = files;
        });
    }
    fn take(&self, ticket: &str, ids: &[String]) -> Result<Vec<Arc<Picked>>, String> {
        let mut current = self.review.lock();
        let review = current
            .as_ref()
            .filter(|r| r.ticket == ticket && r.status.items.is_some())
            .ok_or("EXPIRED")?;
        let wanted = ids.iter().collect::<HashSet<_>>();
        if wanted.len() != ids.len() || wanted.is_empty() {
            return Err("SELECTION".into());
        }
        let picked: Vec<_> = review
            .files
            .iter()
            .filter(|item| wanted.contains(&item.item.id))
            .cloned()
            .collect();
        if picked.len() != wanted.len() {
            return Err("SELECTION".into());
        }
        current.take();
        Ok(picked)
    }
    fn grant(&self, ticket: &str, action: Action, files: Vec<Arc<Picked>>) {
        let mut grants = self.grants.lock();
        grants.retain(|grant| grant.action != action);
        grants.push(Grant {
            ticket: ticket.into(),
            action,
            files,
        });
    }
    fn lease(&self, path: &Path, action: Action) -> Option<Arc<Picked>> {
        let selected = self
            .grants
            .lock()
            .iter()
            .find(|grant| grant.action == action)
            .and_then(|grant| grant.files.iter().find(|file| file.path == path))
            .cloned();
        selected.filter(|file| file.intact())
    }
    fn forget(&self, ticket: &str) {
        let mut pending = self.review.lock();
        if pending.as_ref().is_some_and(|r| r.ticket == ticket) {
            pending.take();
        }
        self.grants.lock().retain(|g| g.ticket != ticket);
    }
    fn clear(&self) {
        self.review.lock().take();
        self.grants.lock().clear();
    }
}

fn trusted_source(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    url.username().is_empty()
        && url.password().is_none()
        && (matches!(
            url.origin().ascii_serialization().as_str(),
            "http://tauri.localhost" | "https://tauri.localhost"
        ) || cfg!(debug_assertions)
            && url.origin().ascii_serialization() == "http://127.0.0.1:1420")
}

pub fn setup(webview: tauri::Webview) {
    #[cfg(windows)]
    if webview.label() == "main" {
        webview::attach(webview);
    }
    #[cfg(not(windows))]
    let _ = webview;
}

pub fn page_loaded(webview: &tauri::Webview, page: &tauri::webview::PageLoadPayload<'_>) {
    #[cfg(windows)]
    if webview.label() == "main"
        && matches!(page.event(), tauri::webview::PageLoadEvent::Finished)
        && trusted_source(page.url().as_str())
    {
        webview::install_bridge(webview, &page.url().origin().ascii_serialization());
    }
    #[cfg(not(windows))]
    let _ = (webview, page);
}

pub fn clear(app: &AppHandle) {
    app.state::<Inbox>().clear();
}

fn begin_scan(app: AppHandle, ticket: String, selected: Vec<PathBuf>) {
    app.state::<Inbox>().begin(&ticket);
    let handle = app.clone();
    let expiring = ticket.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20 * 60)).await;
        let inbox = handle.state::<Inbox>();
        let mut review = inbox.review.lock();
        if review.as_ref().is_some_and(|r| r.ticket == expiring) {
            review.take();
        }
        inbox
            .grants
            .lock()
            .retain(|grant| grant.ticket != expiring || grant.action == Action::Play);
    });
    tauri::async_runtime::spawn(async move {
        let inbox = app.state::<Inbox>();
        let state = app.state::<AppState>();
        let Some(probe) = media::binary_path(&app, media::BinaryKind::Ffprobe) else {
            inbox.update(&ticket, |r| r.status.error = Some("FFPROBE_MISSING"));
            return;
        };
        let Ok(found) = tauri::async_runtime::spawn_blocking(move || discover(selected)).await
        else {
            inbox.update(&ticket, |r| r.status.error = Some("READ"));
            return;
        };
        if !inbox.update(&ticket, |r| {
            r.status.folders = found.folders;
            r.status.total = found.paths.len();
            r.status.skipped = found.skipped;
            r.status.duplicates = found.duplicates;
            r.status.truncated = found.truncated;
        }) {
            return;
        }
        let mut files = Vec::new();
        for (path, parent) in found.paths {
            let result = inspect(&state, &path, parent, &probe).await;
            if !inbox.update(&ticket, |r| {
                r.status.checked += 1;
                if result.is_none() {
                    r.status.skipped += 1;
                }
            }) {
                return;
            }
            if let Some(file) = result {
                files.push(file)
            }
        }
        inbox.finish(&ticket, files, Destinations::read(&state));
    });
}

#[tauri::command]
pub fn drop_status(inbox: State<'_, Inbox>, ticket: String) -> Option<Status> {
    inbox
        .review
        .lock()
        .as_ref()
        .filter(|review| review.ticket == ticket)
        .map(|review| review.status.clone())
}

#[tauri::command]
pub fn drop_forget(inbox: State<'_, Inbox>, ticket: String) {
    inbox.forget(&ticket);
}

#[derive(Serialize)]
struct Accepted {
    #[serde(flatten)]
    item: Item,
    path: PathBuf,
}
#[derive(Serialize, Default)]
pub struct Receipt {
    media: Vec<Accepted>,
    copied: usize,
    skipped: usize,
    failed: usize,
}
fn copy_selected(
    state: &AppState,
    files: Vec<Arc<Picked>>,
    expected: &Destinations,
) -> Result<Receipt, String> {
    let destinations = Destinations::read(state).ok_or("DIRECTORY")?;
    if expected.audio.path != destinations.audio.path
        || expected.video.path != destinations.video.path
    {
        return Err("CHANGED".into());
    }
    let mut receipt = Receipt::default();
    let mut total_audio = 0u64;
    let mut total_video = 0u64;
    let mut queue = Vec::new();
    for file in files {
        if file.item.known || checked_media_path(state, &file.path).is_ok() {
            receipt.skipped += 1;
            continue;
        }
        let total = if file.item.kind == "audio" {
            &mut total_audio
        } else {
            &mut total_video
        };
        *total = total.saturating_add(file.item.bytes);
        queue.push(file);
    }
    if !destinations.fits(total_audio, total_video) {
        return Err("DISK_FULL".into());
    }
    for file in queue {
        let dir = destinations.for_kind(&file.item.kind);
        match publish_copy(&file, dir) {
            Ok(true) => receipt.copied += 1,
            Ok(false) => receipt.skipped += 1,
            Err(_) => receipt.failed += 1,
        }
    }
    Ok(receipt)
}

#[tauri::command]
pub async fn drop_accept(
    state: State<'_, AppState>,
    inbox: State<'_, Inbox>,
    ticket: String,
    ids: Vec<String>,
    action: Action,
) -> Result<Receipt, String> {
    let destinations = inbox
        .review
        .lock()
        .as_ref()
        .filter(|r| r.ticket == ticket)
        .and_then(|r| r.status.destinations.clone());
    let selected = inbox.take(&ticket, &ids)?;
    if selected.iter().any(|file| !file.intact()) {
        return Err("CHANGED".into());
    }
    if action == Action::Copy {
        let expected = destinations.ok_or("DIRECTORY")?;
        let state = state.inner().clone();
        let _guard = crate::commands::LIBRARY_WRITE.lock().await;
        return tauri::async_runtime::spawn_blocking(move || {
            copy_selected(&state, selected, &expected)
        })
        .await
        .map_err(|_| "COPY_FAILED")?;
    }
    let media = selected
        .iter()
        .map(|file| Accepted {
            item: file.item.clone(),
            path: file.path.clone(),
        })
        .collect();
    inbox.grant(&ticket, action, selected);
    Ok(Receipt {
        media,
        ..Receipt::default()
    })
}

pub(crate) fn playback_path(
    app: &AppHandle,
    state: &AppState,
    path: &Path,
) -> Result<PathBuf, String> {
    if app.state::<Inbox>().lease(path, Action::Play).is_some() {
        return Ok(path.to_owned());
    }
    checked_media_path(state, path)
}

pub(crate) fn conversion_source(
    app: &AppHandle,
    state: &AppState,
    path: &Path,
) -> Result<(PathBuf, Option<Arc<Picked>>), String> {
    if let Some(lease) = app.state::<Inbox>().lease(path, Action::Convert) {
        return Ok((path.to_owned(), Some(lease)));
    }
    checked_media_path(state, path).map(|path| (path, None))
}

pub(crate) fn check_destination(
    state: &AppState,
    plan: &crate::conversion_plan::ConversionPlan,
) -> Result<(), String> {
    let kind = if plan.target.video_codec.is_some() {
        "video"
    } else {
        "audio"
    };
    let actual = safe_local_path(&plan.out.dir)?;
    if plan.batch.is_none()
        || plan.out.overwrite
        || !local_path(&actual, true)
        || actual != crate::intake::destination(state, kind, None)?
    {
        return Err("Destination de conversion invalide".into());
    }
    Ok(())
}
