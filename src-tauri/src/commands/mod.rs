use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use anyhow::anyhow;
#[cfg(target_os = "windows")]
use once_cell::sync::Lazy;
#[cfg(target_os = "windows")]
use parking_lot::Mutex;
use sanitize_filename::sanitize;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, Window};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};
use tracing::warn;
use uuid::Uuid;
use walkdir::WalkDir;
#[cfg(target_os = "windows")]
use windows_sys::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
    DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_ROUND,
};
#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_CAPTION, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME,
    WS_EX_STATICEDGE, WS_EX_WINDOWEDGE,
};

use crate::conversion::{emit_conversion_event, emit_conversion_removed, spawn_conversion_worker};
use crate::conversion_plan::ConversionPlan;
use crate::db::{
    utc_now_string, DownloadMetaRecord, FolderRecord, LibraryCacheRecord, LibraryRecord,
    LicenseRecord, PreferencesRecord,
};
use crate::runtime::{self, RuntimeHealthSnapshot};
use crate::state::{
    AppState, AudioFormat, ConversionJob, ConversionStatus, DownloadJob, JobState, PlaylistEdit,
    PlaylistReceipt, Source, TargetKind, VideoFormat,
};
use crate::worker::{emit_job_batch, emit_job_event, emit_job_removed, start_available};
use crate::{
    media::{self, infer_source_from_url, normalize_source, BinaryStatus, PlaylistDetails},
    path_utils::{normalize_path, normalize_path_str},
    player::{MediaKind, PlayerSnapshot},
};

pub(crate) mod index;
#[cfg(test)]
mod index_tests;

#[cfg(target_os = "windows")]
static WINDOW_STYLE_CACHE: Lazy<Mutex<HashMap<isize, (isize, isize)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

const LIBRARY_RESCAN_EVENT: &str = "library://rescan";
pub(crate) static LIBRARY_WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static LIBRARY_RESCAN_RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Serialize, Clone)]
pub struct LibraryRescanEventPayload {
    pub status: String,
    pub items: Option<Vec<LibraryItem>>,
    pub error: Option<String>,
}

fn emit_library_rescan_event(app: &AppHandle, payload: LibraryRescanEventPayload) {
    if let Err(error) = app.emit(LIBRARY_RESCAN_EVENT, payload) {
        tracing::warn!(target = "kava", %error, "failed to emit library rescan event");
    }
}

// Validate at the IPC boundary and again before launching persisted jobs.
pub(crate) fn download_url(raw: &str, single: bool) -> Result<String, String> {
    let value = raw.trim();
    if value.len() > 8192 || value.chars().any(char::is_control) {
        return Err("Invalid URL".into());
    }
    let mut url = url::Url::parse(value).map_err(|_| "Invalid URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Invalid URL".into());
    }
    if matches!(
        crate::instagram::media(url.as_str()),
        Some(crate::instagram::Media::Story | crate::instagram::Media::Collection)
    ) {
        url.set_query(None);
        url.set_fragment(None);
        let _ = url.set_host(Some("www.instagram.com"));
        url.set_path(&format!("{}/", url.path().trim_end_matches('/')));
    }
    let host = url.host_str().unwrap_or_default();
    if single
        && (host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be")
        && (url.path() == "/watch" && url.query_pairs().any(|(k, v)| k == "v" && !v.is_empty())
            || host == "youtu.be" && url.path().len() > 1)
        && url
            .query_pairs()
            .any(|(k, v)| k == "start_radio" || k == "list" && v.starts_with("RD"))
    {
        let params: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| !matches!(k.as_ref(), "list" | "index" | "start_radio"))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        url.set_query(None);
        if !params.is_empty() {
            url.query_pairs_mut().extend_pairs(params);
        }
    }
    Ok(url.into())
}

pub(crate) fn safe_local_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err("Chemin invalide".into());
    }
    let path = PathBuf::from(normalize_path_str(trimmed).as_ref());
    if !path.is_absolute()
        || path.parent().is_none()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err("Chemin absolu local requis".into());
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || path.components().any(
            |p| matches!(p, std::path::Component::Normal(n) if n.to_string_lossy().contains(':')),
        )
    {
        return Err("Chemin local requis".into());
    }
    Ok(path)
}

pub(crate) fn checked_media_path(state: &AppState, path: &Path) -> Result<PathBuf, String> {
    let path = safe_local_path(&path.to_string_lossy())?;
    if infer_kind_from_path(&path).is_none() || !path.is_file() || path.is_symlink() {
        return Err("Fichier multimédia invalide".into());
    }
    let resolved = path.canonicalize().map_err(|e| e.to_string())?;
    let custom = state
        .folders()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|folder| (PathBuf::from(folder.path), "mixed"))
        .collect::<Vec<_>>();
    let in_library = directories_to_scan(state, &custom)
        .iter()
        .any(|(base, _)| resolved.starts_with(base));
    if !in_library
        && !state
            .is_known_media(&normalize_path(&resolved))
            .map_err(|e| e.to_string())?
    {
        return Err("Fichier en dehors de la bibliothèque".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn directory_exists(path: String) -> Result<bool, String> {
    Ok(safe_local_path(&path)?.is_dir())
}

#[tauri::command]
pub async fn directory_create(path: String) -> Result<(), String> {
    tokio::fs::create_dir_all(safe_local_path(&path)?)
        .await
        .map_err(|e| e.to_string())
}

fn source_display_label(source: &str) -> Option<&'static str> {
    match source {
        "youtube" => Some("YouTube"),
        "soundcloud" => Some("SoundCloud"),
        "tiktok" => Some("TikTok"),
        "twitch" => Some("Twitch"),
        "instagram" => Some("Instagram"),
        "twitter" => Some("Twitter / X"),
        "rss" => Some("Podcast RSS"),
        _ => None,
    }
}

fn infer_kind_from_path(path: &Path) -> Option<TargetKind> {
    let ext = path.extension()?.to_str()?.trim();
    if ext.is_empty() {
        return None;
    }
    let lower = ext.to_ascii_lowercase();
    let ext_ref = lower.as_str();
    if AUDIO_EXTENSIONS.contains(&ext_ref) {
        return Some(TargetKind::Audio);
    }
    if VIDEO_EXTENSIONS.contains(&ext_ref) {
        return Some(TargetKind::Video);
    }
    None
}

// A single directory listing per scan, instead of one listing for each song.
#[derive(Default)]
struct CoverIndex {
    folders: HashMap<PathBuf, HashMap<String, (u8, String)>>,
}

impl CoverIndex {
    fn find(&mut self, media: &Path) -> Option<String> {
        let folder = media.parent()?;
        let stem = media.file_stem()?.to_str()?.to_lowercase();
        let entries = self.folders.entry(folder.to_owned()).or_insert_with(|| {
            let mut covers: HashMap<String, (u8, String)> = HashMap::new();
            let Ok(children) = fs::read_dir(folder) else {
                return covers;
            };
            for child in children.flatten() {
                let candidate = child.path();
                let Some(ext) = candidate.extension().and_then(OsStr::to_str) else {
                    continue;
                };
                let priority = match ext.to_ascii_lowercase().as_str() {
                    "png" => 0,
                    "jpg" | "jpeg" => 1,
                    "webp" => 2,
                    "avif" => 3,
                    "bmp" => 4,
                    "gif" => 5,
                    _ => continue,
                };
                if !child.file_type().is_ok_and(|kind| kind.is_file()) {
                    continue;
                }
                let Some(key) = candidate.file_stem().and_then(OsStr::to_str) else {
                    continue;
                };
                let key = key.to_lowercase();
                if covers.get(&key).is_none_or(|(rank, _)| priority < *rank) {
                    covers.insert(key, (priority, normalize_path(&candidate)));
                }
            }
            covers
        });
        entries
            .get(&stem)
            .or_else(|| {
                // A shared album cover is a last resort for music, never for videos.
                matches!(infer_kind_from_path(media), Some(TargetKind::Audio))
                    .then(|| {
                        ["cover", "folder", "front", "album"]
                            .into_iter()
                            .find_map(|key| entries.get(key))
                    })
                    .flatten()
            })
            .map(|(_, path)| path.clone())
    }
}

async fn relocate_media_file(
    source_path: &Path,
    destination_dir: &Path,
) -> Result<PathBuf, String> {
    tokio::fs::create_dir_all(destination_dir)
        .await
        .map_err(|err| format!("MOVE_FAILED: {err}"))?;
    let file_name = source_path
        .file_name()
        .ok_or_else(|| "Nom de fichier introuvable".to_string())?;
    let desired = destination_dir.join(file_name);
    if desired == source_path
        || (source_path.parent().is_some_and(|dir| {
            dir.canonicalize()
                .is_ok_and(|p| Some(p) == destination_dir.canonicalize().ok())
        }))
    {
        return Ok(source_path.to_owned());
    }
    for index in 0..10000 {
        let candidate = crate::path_utils::numbered_path(&desired, index);
        match crate::path_utils::move_no_replace(source_path, &candidate).await {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("MOVE_FAILED: {e}")),
        }
    }
    Err("MOVE_FAILED: Trop de fichiers du même nom".into())
}

const FREE_PLAN_QUOTA: u32 = 10;
const MONTHLY_PLAN_DAYS: i64 = 30;
const DEFAULT_LANGUAGE_CODE: &str = "fr";

#[derive(Debug, Deserialize)]
pub struct AnalyzeUrlPayload {
    pub url: String,
}

#[derive(Debug, Serialize)]
pub struct AnalyzeUrlResponse {
    pub ok: bool,
    pub meta: Option<MediaMeta>,
    pub playlist: Option<PlaylistInfo>,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MediaMeta {
    pub id: String,
    pub source: String,
    pub title: String,
    pub uploader: String,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub formats: Vec<MediaFormat>,
    #[serde(rename = "webpageUrl")]
    pub webpage_url: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct MediaFormat {
    #[serde(rename = "formatId")]
    pub format_id: String,
    pub kind: MediaFormatKind,
    #[serde(rename = "displayExt")]
    pub ext: Option<String>,
    #[serde(rename = "audioCodec")]
    pub acodec: Option<String>,
    #[serde(rename = "videoCodec")]
    pub vcodec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub tbr: Option<f64>,
    pub abr: Option<f64>,
    pub vbr: Option<f64>,
    pub filesize: Option<u64>,
    #[serde(rename = "filesizeApprox")]
    pub filesize_approx: Option<u64>,
    #[serde(rename = "formatNote")]
    pub format_note: Option<String>,
    #[serde(rename = "dynamicRange")]
    pub dynamic_range: Option<String>,
    pub language: Option<String>,
    pub protocol: Option<String>,
    #[serde(rename = "audioChannels")]
    pub audio_channels: Option<u32>,
    #[serde(rename = "isDrm")]
    pub is_drm: bool,
    #[serde(rename = "containerExt")]
    pub container_ext: Option<String>,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MediaFormatKind {
    Audio,
    Video,
    Progressive,
    Subtitle,
    Other,
}

#[derive(Debug, Serialize)]
pub struct PlaylistInfo {
    pub id: String,
    pub title: String,
    pub source: String,
    pub count: usize,
    pub entries: Vec<PlaylistEntryInfo>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PlaylistEntryInfo {
    pub id: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub formats: Vec<MediaFormat>,
    #[serde(rename = "audioIssue", skip_serializing_if = "Option::is_none")]
    pub audio_issue: Option<&'static str>,
    pub title: String,
    pub url: String,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub index: Option<u32>,
}

#[tauri::command]
pub async fn analyze_url(app: AppHandle, mut payload: AnalyzeUrlPayload) -> AnalyzeUrlResponse {
    payload.url = match download_url(&payload.url, true) {
        Ok(url) => url,
        Err(reason) => {
            return AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some(reason),
            }
        }
    };
    tracing::info!(target = "kava", "analyze_url invoked");
    // A YouTube watch URL without a list never needs a separate playlist extraction.
    let single_video = url::Url::parse(&payload.url).ok().is_some_and(|url| {
        let host = url.host_str().unwrap_or_default();
        (host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be")
            && (url.path() == "/watch" || url.path().starts_with("/shorts/") || host == "youtu.be")
            && !url.query_pairs().any(|(k, _)| k == "list")
    });
    let instagram = crate::instagram::media(&payload.url);
    let inspection = if single_video || instagram == Some(crate::instagram::Media::Story) {
        Ok(media::Inspection::Incomplete)
    } else {
        media::inspect_playlist(&app, &payload.url).await
    };
    let analysis = match inspection {
        Ok(media::Inspection::Playlist(details)) => {
            let meta = map_playlist_meta(&payload.url, &details);
            return AnalyzeUrlResponse {
                ok: true,
                meta: Some(meta),
                playlist: Some(map_playlist_details(details)),
                reason: None,
            };
        }
        Ok(media::Inspection::Single(value)) => Ok(value),
        Ok(media::Inspection::Ambiguous) => {
            return AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some("SOURCE_CHANGED".into()),
            };
        }
        Err(error) if instagram == Some(crate::instagram::Media::Collection) => Err(error),
        _ if instagram == Some(crate::instagram::Media::Collection) => {
            // A successful extraction can yield no videos (a photo-only highlight).
            return AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some("INSTAGRAM_EMPTY".into()),
            };
        }
        _ => media::analyze_with_ytdlp(&app, &payload.url).await,
    };
    match analysis {
        Ok(value) => match map_meta(&payload.url, &value) {
            Some(meta)
                if instagram == Some(crate::instagram::Media::Story)
                    && meta
                        .formats
                        .iter()
                        .any(|f| matches!(f.kind, MediaFormatKind::Video))
                    && !meta.formats.iter().any(|f| {
                        matches!(
                            f.kind,
                            MediaFormatKind::Audio | MediaFormatKind::Progressive
                        )
                    }) =>
            {
                AnalyzeUrlResponse {
                    ok: false,
                    meta: None,
                    playlist: None,
                    reason: Some("AUDIO_UNAVAILABLE".into()),
                }
            }
            Some(meta)
                if instagram == Some(crate::instagram::Media::Story)
                    && (value.get("entries").is_some()
                        || !meta.formats.iter().any(|f| {
                            matches!(
                                f.kind,
                                MediaFormatKind::Progressive | MediaFormatKind::Video
                            )
                        })) =>
            {
                AnalyzeUrlResponse {
                    ok: false,
                    meta: None,
                    playlist: None,
                    reason: Some("INSTAGRAM_UNAVAILABLE".into()),
                }
            }
            Some(meta) => AnalyzeUrlResponse {
                ok: true,
                meta: Some(meta),
                playlist: None,
                reason: None,
            },
            None => AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some("Metadata incomplete".into()),
            },
        },
        Err(error) => {
            // Extractor messages may contain a signed query string or a private URL.
            tracing::warn!(target = "kava", "analyze via yt-dlp failed");
            AnalyzeUrlResponse {
                ok: false,
                meta: None,
                playlist: None,
                reason: Some(
                    if instagram.is_some()
                        && error.to_string().contains("KAVA_AUDIO_UNAVAILABLE_MUSIC")
                    {
                        "INSTAGRAM_MUSIC".into()
                    } else if instagram.is_some()
                        && error.to_string().contains("KAVA_AUDIO_UNAVAILABLE")
                    {
                        "AUDIO_UNAVAILABLE".into()
                    } else if instagram.is_some() {
                        "INSTAGRAM_UNAVAILABLE".into()
                    } else {
                        format!("YTDLP_ERROR: {}", error)
                    },
                ),
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPayload {
    pub url: String,
    pub source: Option<String>,
    pub target: TargetKind,
    #[serde(rename = "audioFmt")]
    pub audio_fmt: Option<AudioFormat>,
    #[serde(rename = "videoFmt")]
    pub video_fmt: Option<VideoFormat>,
    #[serde(rename = "formatId")]
    pub format_id: Option<String>,
    pub meta: Option<EnqueueDownloadMeta>,
    pub playlist: Option<EnqueueDownloadPlaylist>,
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadMeta {
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub title: Option<String>,
    pub uploader: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPlaylist {
    pub id: Option<String>,
    pub title: Option<String>,
    pub entries: Vec<EnqueueDownloadPlaylistEntry>,
    pub uploader: Option<String>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EnqueueDownloadPlaylistEntry {
    pub url: Option<String>,
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub uploader: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "thumbUrl")]
    pub thumb_url: Option<String>,
    pub index: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct EnqueueDownloadResponse {
    pub id: String,
    pub ids: Vec<String>,
}

// Compact contiguous ranges to keep large selections within the Windows
// command-line length limit. Never silently expand a missing index to "all".
fn playlist_selection(indices: impl Iterator<Item = Option<u32>>) -> Result<String, String> {
    let mut values: Vec<_> = indices
        .collect::<Option<Vec<_>>>()
        .ok_or("Index de playlist absent")?;
    values.sort_unstable();
    if values.is_empty() || values[0] == 0 || values.windows(2).any(|w| w[0] == w[1]) {
        return Err("Sélection de playlist invalide".into());
    }
    let mut ranges = Vec::new();
    let mut remaining = values.into_iter().peekable();
    while let Some(first) = remaining.next() {
        let mut last = first;
        while let Some(end) = remaining.next_if(|&n| last.checked_add(1) == Some(n)) {
            last = end;
        }
        ranges.push(if first == last {
            first.to_string()
        } else {
            format!("{first}:{last}")
        });
    }
    let selection = ranges.join(",");
    if selection.len() > 16_384 {
        return Err("Sélection de playlist trop longue".into());
    }
    Ok(selection)
}

#[tauri::command]
pub async fn enqueue_download(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: EnqueueDownloadPayload,
) -> Result<EnqueueDownloadResponse, String> {
    enqueue_part(app, state, payload, None).await
}

// A story can move while the viewer is open. Only the ID from an analysed
// Chrome ticket can select one story without creating a desktop playlist.
pub(crate) fn post_selection(
    instagram: Option<crate::instagram::Media>,
    part: Option<u32>,
    video_id: Option<&str>,
) -> Result<Option<String>, String> {
    use crate::instagram::Media;
    match (instagram, part) {
        (_, Some(0)) | (Some(Media::Story), Some(_)) | (Some(Media::Collection), None) => {
            Err("Invalid story scope".into())
        }
        (Some(Media::Collection), Some(_)) => {
            crate::instagram::selection(std::iter::once(video_id)).map(Some)
        }
        _ => Ok(part.map(|index| index.to_string())),
    }
}

// A single track from a multi-video post remains an independent library item.
pub(crate) async fn enqueue_part(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: EnqueueDownloadPayload,
    part: Option<u32>,
) -> Result<EnqueueDownloadResponse, String> {
    let job = queue_download(&state, payload, part, None)?;
    Ok(announce_download(&app, job))
}

pub(crate) fn queue_download(
    state: &AppState,
    payload: EnqueueDownloadPayload,
    part: Option<u32>,
    required: Option<&crate::online::SavedLink>,
) -> Result<DownloadJob, String> {
    let EnqueueDownloadPayload {
        url,
        source: payload_source,
        target,
        audio_fmt,
        video_fmt,
        format_id,
        meta,
        playlist,
        playlist_id,
        folder_id,
    } = payload;

    let url = download_url(&url, playlist.is_none())?;
    if format_id.as_ref().is_some_and(|v| {
        v.is_empty() || v.starts_with('-') || v.len() > 1024 || v.chars().any(char::is_control)
    }) || playlist.as_ref().is_some_and(|p| p.entries.len() > 10000)
    {
        return Err("Sélection invalide".into());
    }
    let source = payload_source
        .as_deref()
        .map(Source::from_str)
        .unwrap_or_default();

    let playlist_entries = playlist
        .as_ref()
        .map(|list| list.entries.len())
        .unwrap_or(0);

    let instagram = crate::instagram::media(&url);
    let playlist_items_arg = match (instagram, &playlist) {
        (_, None) => post_selection(
            instagram,
            part,
            meta.as_ref().and_then(|m| m.video_id.as_deref()),
        )?,
        (Some(crate::instagram::Media::Story), Some(_)) => return Err("Invalid story scope".into()),
        (Some(crate::instagram::Media::Collection), Some(list)) => {
            Some(crate::instagram::selection(
                list.entries.iter().map(|entry| entry.video_id.as_deref()),
            )?)
        }
        (_, Some(list)) => Some(playlist_selection(
            list.entries.iter().map(|entry| entry.index),
        )?),
    };

    tracing::info!(
        target = "kava",

        target_kind = %target.as_str(),
        playlist_entries = playlist_entries,
        "enqueue_download invoked"
    );

    if let Some(ref playlist) = playlist {
        if playlist.entries.is_empty() {
            return Err("Playlist vide ou invalide".into());
        }
    }

    // A request from an existing card must either fill that card or stop.
    // An ordinary download can still request another edition deliberately.
    let card = if let Some(link) = required {
        if playlist.is_some() || link.part != part {
            return Err("SOURCE_CHANGED".into());
        }
        Some(link.id.clone())
    } else if playlist.is_none() {
        crate::online::available_link_id(
            state,
            &url,
            target.as_str(),
            part,
            meta.as_ref().and_then(|m| m.video_id.as_deref()),
        )?
    } else {
        None
    };
    let id = card.unwrap_or_else(|| Uuid::new_v4().to_string());
    let mut job = DownloadJob::new(id.clone(), url.clone(), source, target.clone());
    if let Some(folder_id) = folder_id {
        let folder = state
            .folders()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|f| f.id == folder_id && (f.kind == "mixed" || f.kind == target.as_str()))
            .ok_or("Choisissez un dossier adapté au type de média.")?;
        job.folder_id = Some(folder.id);
        job.folder_name = Some(folder.name);
        job.folder_kind = Some(folder.kind);
        job.folder_path = Some(folder.path);
    }
    if let Some(playlist_id) = playlist_id {
        let list = state
            .playlists()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|p| p.id == playlist_id)
            .ok_or("La playlist a été retirée. Choisissez une autre destination.")?;
        job.playlist_id = Some(list.id);
        job.playlist_name = Some(list.name);
    }
    job.audio_fmt = audio_fmt.clone();
    job.video_fmt = if matches!(target, TargetKind::Video)
        && matches!(
            instagram,
            Some(crate::instagram::Media::Story | crate::instagram::Media::Collection)
        ) {
        Some(VideoFormat::Mp4)
    } else {
        video_fmt
    };
    job.webpage_url = Some(url.clone());
    job.fmt = format_id.clone();
    job.playlist_items = playlist_items_arg;

    if let Some(ref meta) = meta {
        job.video_id = meta.video_id.clone();
        job.title = meta.title.clone();
        job.uploader = meta.uploader.clone();
        job.duration_sec = meta.duration_sec;
        job.license_label = meta.license_label.clone();
        job.thumb_url = meta.thumb_url.clone();
    }

    if let Some(ref playlist) = playlist {
        if job.video_id.is_none() {
            job.video_id.clone_from(&playlist.id);
        }
        let total = playlist.entries.len() as u32;
        job.playlist_total = Some(total);
        job.playlist_completed = Some(0);
        if job.duration_sec.is_none() {
            let total_duration: u64 = playlist
                .entries
                .iter()
                .filter_map(|entry| entry.duration_sec)
                .fold(0u64, u64::saturating_add);
            if total_duration > 0 {
                job.duration_sec = Some(total_duration);
            }
        }
        if job.thumb_url.is_none() {
            job.thumb_url = playlist
                .entries
                .iter()
                .find_map(|entry| entry.thumb_url.clone());
            if job.thumb_url.is_none() {
                job.thumb_url = playlist.thumb_url.clone();
            }
        }
        if job.uploader.is_none() {
            job.uploader = playlist
                .entries
                .iter()
                .find_map(|entry| entry.uploader.clone())
                .or_else(|| playlist.uploader.clone())
                .or_else(|| meta.as_ref().and_then(|m| m.uploader.clone()));
        }
        if let Some(title) = playlist.title.as_deref().filter(|t| !t.trim().is_empty()) {
            job.title = Some(title.to_owned());
        }
    }

    // Untrusted metadata can reference remote artwork, never arbitrary local files.
    job.thumb_url = job.thumb_url.filter(|raw| {
        raw.len() <= 8192
            && url::Url::parse(raw).is_ok_and(|url| {
                url.scheme() == "https"
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
    });
    let job_clone = job.clone();

    let tracks: Vec<_> = playlist
        .iter()
        .flat_map(|list| &list.entries)
        .map(|e| (e.video_id.clone(), e.url.clone(), e.index))
        .collect();
    state
        .enqueue_with_collection(job, &tracks, required)
        .map_err(|err| err.to_string())?;
    if let Err(err) = state.sync_download_meta_from_job(&job_clone) {
        warn!(
            target = "kava",
            job_id = %job_clone.id,
            %err,
            "failed to persist initial download metadata"
        );
    }

    tracing::info!(
        target = "kava",
        job_id = %id,

        target = %target.as_str(),
        "job enqueued"
    );

    Ok(job_clone)
}

pub(crate) fn announce_download(app: &AppHandle, job: DownloadJob) -> EnqueueDownloadResponse {
    emit_job_event(app, &job);
    start_available(app);
    EnqueueDownloadResponse {
        id: job.id.clone(),
        ids: vec![job.id],
    }
}

#[derive(Debug, Deserialize)]
pub struct JobCommandPayload {
    pub id: String,
}

#[derive(Debug, Deserialize)]
pub struct RemoveJobPayload {
    pub id: String,
    #[serde(rename = "deleteFile")]
    pub delete_file: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct CommandStatus {
    pub ok: bool,
}

#[derive(Debug, Deserialize)]
pub struct PlayerLoadPayload {
    pub path: String,
    pub kind: String,
    #[serde(default, rename = "startMs")]
    pub start_ms: u64,
    #[serde(default, rename = "gainDb")]
    pub gain_db: f64,
}

#[derive(Debug, Deserialize)]
pub struct PlayerSeekPayload {
    #[serde(rename = "positionMs")]
    pub position_ms: i64,
}

#[derive(Debug, Deserialize)]
pub struct PlayerVolumePayload {
    pub volume: i32,
}

#[derive(Debug, Serialize, Clone, Hash)]
pub struct LibraryItem {
    pub id: String,
    #[serde(rename = "savedLink")]
    pub saved_link: bool,
    #[serde(rename = "streamPage", skip_serializing_if = "std::ops::Not::not")]
    pub stream_page: bool,
    pub part: Option<u32>,
    pub missing: bool,
    #[serde(rename = "videoId")]
    pub video_id: Option<String>,
    pub source: String,
    #[serde(rename = "sourceLabel", skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    pub kind: String,
    pub title: String,
    pub uploader: String,
    #[serde(rename = "licenseLabel")]
    pub license_label: Option<String>,
    pub path: String,
    #[serde(rename = "artworkPath")]
    pub artwork_path: Option<String>,
    #[serde(rename = "webpageUrl")]
    pub webpage_url: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u64>,
    #[serde(rename = "sizeBytes")]
    pub size_bytes: Option<u64>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
    #[serde(rename = "playlistName")]
    pub playlist_name: Option<String>,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    #[serde(rename = "folderName")]
    pub folder_name: Option<String>,
    #[serde(rename = "folderPath")]
    pub folder_path: Option<String>,
    #[serde(rename = "folderKind")]
    pub folder_kind: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LibraryPlaylist {
    pub id: String,
    pub name: String,
    #[serde(rename = "itemIds")]
    pub item_ids: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LibraryFolder {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

use crate::media::{AUDIO_EXTENSIONS, VIDEO_EXTENSIONS};
const IGNORED_EXTENSIONS: &[&str] = &[
    "part",
    "tmp",
    "temp",
    "partial",
    "crdownload",
    "download",
    "ini",
    "db",
    "lnk",
    "url",
    "json",
    "txt",
    "xml",
    "jpg",
    "jpeg",
    "png",
    "gif",
    "bmp",
    "webp",
    "svg",
    "heic",
];
const IGNORED_FILENAMES: &[&str] = &["desktop.ini", "thumbs.db", ".ds_store"];

#[derive(Clone)]
struct FolderMeta {
    id: String,
    name: String,
    canonical_path: PathBuf,
    path_string: String,
    kind: String,
}

#[derive(Clone)]
struct ScannedLibraryItem {
    item: LibraryItem,
    cache_hit: bool,
}

pub(crate) fn allow_local_path(app: &AppHandle, raw_path: &str) {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return;
    }

    let path = Path::new(trimmed);
    let image = path.extension().and_then(OsStr::to_str).is_some_and(|ext| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "avif" | "bmp" | "gif"
        )
    });
    if path.is_absolute() && (image || infer_kind_from_path(path).is_some()) {
        let _ = app.asset_protocol_scope().allow_file(path);
    }
}

fn allow_library_item_assets(app: &AppHandle, item: &LibraryItem) {
    // Playback authorizes its selected media file at load time.
    if let Some(artwork_path) = item.artwork_path.as_deref() {
        let trimmed = artwork_path.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("data:")
            || trimmed.starts_with("http://")
            || trimmed.starts_with("https://")
            || crate::artwork::is_cached(trimmed)
        {
            return;
        }
        allow_local_path(app, trimmed);
    }
}

fn cache_record_to_library_item(record: LibraryCacheRecord) -> LibraryItem {
    LibraryItem {
        saved_link: false,
        stream_page: false,
        part: None,
        missing: false,
        id: record.id,
        video_id: record.video_id,
        source: record.source,
        source_label: record.source_label,
        kind: record.kind,
        title: record.title,
        uploader: record.uploader,
        license_label: record.license_label,
        path: record.path,
        artwork_path: record.artwork_path,
        webpage_url: record.webpage_url,
        duration_sec: record.duration_sec,
        size_bytes: record.size_bytes,
        created_at: record.created_at,
        playlist_id: record.playlist_id,
        playlist_name: record.playlist_name,
        folder_id: record.folder_id,
        folder_name: record.folder_name,
        folder_path: record.folder_path,
        folder_kind: record.folder_kind,
    }
}

fn library_item_to_cache_record(item: &LibraryItem, updated_at: String) -> LibraryCacheRecord {
    LibraryCacheRecord {
        id: item.id.clone(),
        video_id: item.video_id.clone(),
        source: item.source.clone(),
        source_label: item.source_label.clone(),
        kind: item.kind.clone(),
        title: item.title.clone(),
        uploader: item.uploader.clone(),
        license_label: item.license_label.clone(),
        path: item.path.clone(),
        artwork_path: item.artwork_path.clone(),
        webpage_url: item.webpage_url.clone(),
        duration_sec: item.duration_sec,
        size_bytes: item.size_bytes,
        created_at: item.created_at.clone(),
        playlist_id: item.playlist_id.clone(),
        playlist_name: item.playlist_name.clone(),
        folder_id: item.folder_id.clone(),
        folder_name: item.folder_name.clone(),
        folder_path: item.folder_path.clone(),
        folder_kind: item.folder_kind.clone(),
        updated_at,
    }
}

fn build_download_library_item(record: LibraryRecord) -> Result<Option<LibraryItem>, String> {
    let path = record
        .path
        .as_ref()
        .map(|value| normalize_path_str(value).into_owned())
        .unwrap_or_default();

    if path.trim().is_empty() {
        return Ok(None);
    }

    let path_ref = Path::new(&path);

    let meta = &record.meta;

    let fallback_title = path_ref
        .file_stem()
        .and_then(|os| os.to_str())
        .unwrap_or("Sans titre")
        .to_string();

    let title = record
        .title
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.title.clone())
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or(fallback_title);

    let uploader = record
        .uploader
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.uploader.clone())
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| "Inconnu".to_string());

    let webpage_url = meta
        .as_ref()
        .and_then(|snapshot| snapshot.webpage_url.clone())
        .or_else(|| record.webpage_url.clone());

    let mut source = meta
        .as_ref()
        .and_then(|snapshot| {
            let trimmed = snapshot.source.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .unwrap_or_else(|| record.source.as_str().to_string());

    if source == "unknown" {
        if let Some(ref url) = webpage_url {
            if let Some(detected) = infer_source_from_url(url) {
                source = detected.to_string();
            }
        }
    }

    let source_label = source_display_label(&source)
        .map(|label| label.to_string())
        .or_else(|| {
            webpage_url
                .as_ref()
                .and_then(|url| infer_source_from_url(url))
                .and_then(source_display_label)
                .map(|label| label.to_string())
        });

    let item = LibraryItem {
        saved_link: false,
        stream_page: false,
        part: None,
        missing: false,
        id: record.id,
        video_id: record
            .video_id
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.video_id.clone())),
        source,
        source_label,
        kind: record.target.as_str().to_string(),
        title,
        uploader,
        license_label: record.license_label.or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.license_label.clone())
        }),
        path,
        artwork_path: record.thumb_url.or_else(|| {
            meta.as_ref()
                .and_then(|snapshot| snapshot.thumb_url.clone())
        }),
        webpage_url,
        duration_sec: record
            .duration_sec
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.duration_sec)),
        size_bytes: record
            .size_bytes
            .or_else(|| meta.as_ref().and_then(|snapshot| snapshot.size_bytes)),
        created_at: record.created_at,
        playlist_id: record.playlist_id,
        playlist_name: record.playlist_name,
        folder_id: record.folder_id,
        folder_name: record.folder_name,
        folder_path: record.folder_path,
        folder_kind: record.folder_kind,
    };

    Ok(Some(item))
}

fn classify_extension(extension: Option<&OsStr>, fallback: &'static str) -> Option<&'static str> {
    let ext = extension
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() && IGNORED_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }

    if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        return Some("audio");
    }
    if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        return Some("video");
    }

    match fallback {
        "audio" if ext.is_empty() => Some("audio"),
        "video" if ext.is_empty() => Some("video"),
        _ => None,
    }
}

fn canonical_token(path: &Path) -> Option<String> {
    let candidate = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    Some(normalize_path(&candidate).to_ascii_lowercase())
}

fn system_time_to_iso(time: SystemTime) -> String {
    OffsetDateTime::from(time)
        .replace_nanosecond(0)
        .ok()
        .and_then(|value| value.format(&Rfc3339).ok())
        .unwrap_or_else(utc_now_string)
}

fn metadata_created_at(metadata: &walkdir::Metadata) -> String {
    metadata
        .created()
        .or_else(|_| metadata.modified())
        .map(system_time_to_iso)
        .unwrap_or_else(|_| utc_now_string())
}

fn configured_scan_dirs(state: &AppState) -> Vec<(PathBuf, &'static str)> {
    let prefs = state.preferences().ok().flatten().unwrap_or_default();
    scan_dirs_for(&prefs)
}

fn scan_dirs_for(prefs: &PreferencesRecord) -> Vec<(PathBuf, &'static str)> {
    let audio_fallback = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video_fallback = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();
    let (audio_dir, _) = resolve_path_pref(&prefs.audio_dir, &audio_fallback);
    let (video_dir, _) = resolve_path_pref(&prefs.video_dir, &video_fallback);

    vec![
        (PathBuf::from(audio_dir), "audio"),
        (PathBuf::from(video_dir), "video"),
    ]
}

fn directories_to_scan(
    state: &AppState,
    custom: &[(PathBuf, &'static str)],
) -> Vec<(PathBuf, &'static str)> {
    let mut targets = Vec::new();
    let mut seen = HashSet::new();

    let mut push_target = |path: PathBuf, kind: &'static str| {
        if !path.exists() {
            return;
        }
        let canonical = path.canonicalize().unwrap_or(path.clone());
        let token = normalize_path(&canonical).to_ascii_lowercase();
        if seen.insert(token) {
            targets.push((canonical, kind));
        }
    };

    for (path, kind) in configured_scan_dirs(state) {
        push_target(path, kind);
    }

    for (path, kind) in custom {
        push_target(path.clone(), kind);
    }

    targets
}

fn discover_files(
    known_paths: &mut HashSet<String>,
    pending_tokens: &HashSet<String>,
    targets: &[(PathBuf, &'static str)],
    folders: &[FolderMeta],
    playlist_assignments: &HashMap<String, (String, String)>,
    cached_by_token: &HashMap<String, LibraryCacheRecord>,
) -> Vec<ScannedLibraryItem> {
    walk_files(
        known_paths,
        pending_tokens,
        targets,
        folders,
        playlist_assignments,
        cached_by_token,
        &mut index::WalkReport::default(),
    )
}

fn walk_files(
    known_paths: &mut HashSet<String>,
    pending_tokens: &HashSet<String>,
    targets: &[(PathBuf, &'static str)],
    folders: &[FolderMeta],
    playlist_assignments: &HashMap<String, (String, String)>,
    cached_by_token: &HashMap<String, LibraryCacheRecord>,
    report: &mut index::WalkReport,
) -> Vec<ScannedLibraryItem> {
    let mut results = Vec::new();
    let mut covers = CoverIndex::default();
    let existing_ids: HashSet<_> = cached_by_token
        .values()
        .map(|item| item.id.as_str())
        .collect();

    let boundaries = std::mem::take(&mut report.boundaries);
    for (dir, fallback_kind) in targets {
        for entry in WalkDir::new(dir)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|entry| {
                if entry.depth() == 0 || !entry.file_type().is_dir() {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !name.starts_with(".kava-export-")
                    && !name.starts_with(".kava-portable-")
                    && !boundaries.contains(&normalize_path(entry.path()).to_ascii_lowercase())
            })
        {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    report.failed(
                        dir,
                        error
                            .io_error()
                            .map_or(std::io::ErrorKind::Other, |e| e.kind()),
                    );
                    continue;
                }
            };
            if entry.file_type().is_dir() {
                report.entered(dir, entry.path());
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy();
            if file_name.starts_with(".kava-convert-")
                || file_name.starts_with(".kava-move-")
                || file_name.starts_with(".kava-export-")
                || file_name.starts_with(".kava-portable-")
                || file_name
                    .split_once("__")
                    .is_some_and(|(prefix, _)| pending_tokens.contains(prefix))
            {
                continue;
            }
            let Some(kind) = classify_extension(path.extension(), fallback_kind) else {
                continue;
            };
            // Targets are already canonical. WalkDir does not follow symlinks and
            // file_type above excludes links, so no per-file canonicalize is needed.
            let canonical_path = path;
            let display_path = normalize_path(canonical_path);
            let token = display_path.to_ascii_lowercase();
            if known_paths.contains(&token) || pending_tokens.contains(&token) {
                continue;
            }

            if let Some(file_name_os) = path.file_name() {
                if let Some(file_name_str) = file_name_os.to_str() {
                    let lower = file_name_str.to_ascii_lowercase();
                    if IGNORED_FILENAMES.contains(&lower.as_str()) {
                        continue;
                    }
                }
            }

            if display_path.is_empty() {
                continue;
            }

            let metadata = match entry.metadata() {
                Ok(meta) => meta,
                Err(error) => {
                    report.failed(
                        dir,
                        error
                            .io_error()
                            .map_or(std::io::ErrorKind::Other, |e| e.kind()),
                    );
                    continue;
                }
            };
            let size_bytes = Some(metadata.len());
            let created_at = metadata_created_at(&metadata);

            let folder_meta = folders
                .iter()
                .filter(|folder| canonical_path.starts_with(&folder.canonical_path))
                .max_by_key(|folder| folder.canonical_path.as_os_str().len());

            // Keep a moved item linked to its playlists and favorites. A new file
            // reusing the old path must have its own independent identifier.
            let library_id = cached_by_token
                .get(&token)
                // A saved page can acquire a verified local copy on receipt.
                // Keep its original UUID, including any playlist memberships.
                .filter(|entry| !entry.id.is_empty())
                .map(|entry| entry.id.clone())
                .unwrap_or_else(|| {
                    let id = Uuid::new_v5(&Uuid::NAMESPACE_URL, format!("fs:{token}").as_bytes());
                    let id = format!("fs-{id}");
                    if existing_ids.contains(id.as_str()) {
                        format!("fs-{}", Uuid::new_v4())
                    } else {
                        id
                    }
                });
            let playlist_assignment = playlist_assignments.get(&library_id);

            if let Some(cached) = cached_by_token.get(&token) {
                let cache_still_valid = !report.needs_probe(dir, &token)
                    && cached.kind == kind
                    && cached.artwork_path.as_deref().is_none_or(|path| {
                        !crate::artwork::is_cached(path) || Path::new(path).is_file()
                    })
                    && cached.size_bytes == size_bytes
                    && cached.created_at == created_at
                    && metadata.modified().ok().is_none_or(|mtime| {
                        OffsetDateTime::parse(&cached.updated_at, &Rfc3339)
                            .is_ok_and(|indexed| OffsetDateTime::from(mtime) <= indexed)
                    });

                if cache_still_valid {
                    results.push(ScannedLibraryItem {
                        cache_hit: true,
                        item: LibraryItem {
                            saved_link: false,
                            stream_page: false,
                            part: None,
                            missing: false,
                            id: library_id,
                            video_id: cached.video_id.clone(),
                            source: cached.source.clone(),
                            source_label: cached.source_label.clone(),
                            kind: kind.to_string(),
                            title: cached.title.clone(),
                            uploader: cached.uploader.clone(),
                            license_label: cached.license_label.clone(),
                            path: display_path.clone(),
                            artwork_path: cached
                                .artwork_path
                                .as_deref()
                                .filter(|p| {
                                    p.starts_with("data:")
                                        || p.starts_with("https://")
                                        || crate::artwork::is_cached(p)
                                })
                                .map(|p| crate::artwork::compact(p).unwrap_or_else(|| p.to_owned()))
                                .or_else(|| covers.find(path)),
                            webpage_url: cached.webpage_url.clone(),
                            duration_sec: cached.duration_sec,
                            size_bytes,
                            created_at: created_at.clone(),
                            playlist_id: playlist_assignment
                                .map(|(playlist_id, _)| playlist_id.clone()),
                            playlist_name: playlist_assignment
                                .map(|(_, playlist_name)| playlist_name.clone()),
                            folder_id: folder_meta
                                .map(|folder| folder.id.clone())
                                .or_else(|| cached.folder_id.clone()),
                            folder_name: folder_meta
                                .map(|folder| folder.name.clone())
                                .or_else(|| cached.folder_name.clone()),
                            folder_path: folder_meta
                                .map(|folder| folder.path_string.clone())
                                .or_else(|| cached.folder_path.clone()),
                            folder_kind: folder_meta
                                .map(|folder| folder.kind.clone())
                                .or_else(|| cached.folder_kind.clone()),
                        },
                    });
                    known_paths.insert(token);
                    continue;
                }
            }

            let file_stem = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
                .unwrap_or_else(|| "Sans titre".to_string());

            results.push(ScannedLibraryItem {
                cache_hit: false,
                item: LibraryItem {
                    saved_link: false,
                    stream_page: false,
                    part: None,
                    missing: false,
                    id: library_id,
                    video_id: None,
                    source: "unknown".into(),
                    source_label: None,
                    kind: kind.into(),
                    title: file_stem,
                    uploader: "Inconnu".into(),
                    license_label: None,
                    path: display_path.clone(),
                    artwork_path: covers.find(path),
                    webpage_url: None,
                    duration_sec: None,
                    size_bytes,
                    created_at,
                    playlist_id: playlist_assignment.map(|(playlist_id, _)| playlist_id.clone()),
                    playlist_name: playlist_assignment
                        .map(|(_, playlist_name)| playlist_name.clone()),
                    folder_id: folder_meta.map(|folder| folder.id.clone()),
                    folder_name: folder_meta.map(|folder| folder.name.clone()),
                    folder_path: folder_meta.map(|folder| folder.path_string.clone()),
                    folder_kind: folder_meta.map(|folder| folder.kind.clone()),
                },
            });

            known_paths.insert(token);
        }
    }

    results
}

fn cached_files_by_path(state: &AppState) -> anyhow::Result<HashMap<String, LibraryCacheRecord>> {
    Ok(state
        .cached_library_items()?
        .into_iter()
        .map(|record| {
            (
                normalize_path_str(&record.path).to_ascii_lowercase(),
                record,
            )
        })
        .collect())
}

pub(crate) fn downloaded_playlist_id(raw: &str) -> anyhow::Result<String> {
    let mut url = url::Url::parse(raw)?;
    url.set_fragment(None);
    let mut key = url.to_string();
    if infer_source_from_url(raw) == Some("youtube") {
        if let Some((_, list)) = url
            .query_pairs()
            .find(|(k, v)| k == "list" && !v.is_empty())
        {
            key = format!("youtube:{list}");
        }
    }
    Ok(Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("kava:playlist:{key}").as_bytes(),
    )
    .to_string())
}

// One transfer produces many files. Assign exactly those final paths the same
// IDs as the disk scanner, without walking any destination directory here.
fn index_downloaded_playlist(
    state: &AppState,
    job: &DownloadJob,
    files: &[PathBuf],
) -> anyhow::Result<Vec<DownloadJob>> {
    let total = job.playlist_total.unwrap_or(0) as usize;
    if total == 0 {
        return Ok(Vec::new());
    }
    anyhow::ensure!(files.len() == total, "Incomplete playlist");
    let explicit = crate::intake::chosen_playlist(state, &job.id)?;
    let linked = crate::intake::collection_for(state, &job.url)?;
    let id = explicit
        .clone()
        .or_else(|| linked.map(|c| c.playlist_id))
        .unwrap_or(downloaded_playlist_id(&job.url)?);
    let mut targets = Vec::with_capacity(total);
    for file in files {
        anyhow::ensure!(file.symlink_metadata()?.is_file(), "Invalid playlist file");
        targets.push((file.canonicalize()?, job.target.as_str()));
    }
    let cached = cached_files_by_path(state)?;
    let scanned = discover_files(
        &mut HashSet::new(),
        &HashSet::new(),
        &targets,
        &[],
        &HashMap::new(),
        &cached,
    );
    anyhow::ensure!(scanned.len() == total, "Incomplete playlist index");
    let _guard = state.lock_playlists();
    let mut lists = state.playlists()?;
    // A destination deleted during a long download must never be recreated.
    if explicit.is_some() && !lists.iter().any(|p| p.id == id) {
        return Ok(Vec::new());
    }
    // Respect existing manual assignments and keep repeated completion events idempotent.
    let all_ids = scanned
        .iter()
        .map(|r| r.item.id.clone())
        .collect::<Vec<_>>();
    let assigned: HashSet<_> = lists
        .iter()
        .filter(|p| explicit.is_none() || p.id == id)
        .flat_map(|list| &list.item_ids)
        .collect();
    let now = utc_now_string();
    let mut rows = Vec::new();
    let mut ids = Vec::new();
    for scan in scanned {
        if assigned.contains(&scan.item.id) {
            continue;
        }
        if !cached.contains_key(&scan.item.path.to_ascii_lowercase()) {
            let mut row = library_item_to_cache_record(&scan.item, now.clone());
            // Let the normal background rescan enrich tags and artwork once.
            row.size_bytes = None;
            rows.push(row);
        }
        ids.push(scan.item.id);
    }
    if ids.is_empty() {
        crate::intake::associate_collection(
            state,
            &id,
            &job.url,
            &all_ids,
            Some(&job.id),
            explicit.is_none(),
        )?;
        return Ok(Vec::new());
    }
    if let Some(list) = lists.iter_mut().find(|list| list.id == id) {
        list.item_ids.extend(ids);
        list.updated_at = now;
    } else {
        let title = job
            .title
            .as_deref()
            .unwrap_or_default()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let base = if title.is_empty() { "Playlist" } else { &title };
        let mut name = base.to_owned();
        let mut number = 2;
        while lists
            .iter()
            .any(|list| list.name.eq_ignore_ascii_case(&name))
        {
            name = format!("{base} ({number})");
            number += 1;
        }
        lists.push(crate::db::PlaylistRecord {
            id: id.clone(),
            name,
            item_ids: ids,
            created_at: now.clone(),
            updated_at: now,
        });
    }
    state.sync_library_cache(&rows, &[])?;
    let saved = state.save_playlists(&lists)?;
    crate::intake::associate_collection(
        state,
        &id,
        &job.url,
        &all_ids,
        Some(&job.id),
        explicit.is_none(),
    )?;
    Ok(saved)
}

pub(crate) async fn save_downloaded_playlist(
    app: &AppHandle,
    state: &AppState,
    job: &DownloadJob,
    files: Vec<PathBuf>,
) -> anyhow::Result<()> {
    let _guard = LIBRARY_WRITE.lock().await;
    let state = state.clone();
    let job = job.clone();
    let changes =
        tokio::task::spawn_blocking(move || index_downloaded_playlist(&state, &job, &files))
            .await??;
    emit_job_batch(app, changes, false);
    Ok(())
}

async fn enrich_files(results: &mut [ScannedLibraryItem], ffprobe: Option<&Path>) {
    // Each probe can involve its own FFprobe process. Keep concurrency
    // bounded, and skip all process and task creation on a warm scan.
    let mut missing = results.iter_mut().filter(|row| !row.cache_hit);
    while let Some(first) = missing.next() {
        tokio::join!(
            enrich_item(Some(first), ffprobe),
            enrich_item(missing.next(), ffprobe),
            enrich_item(missing.next(), ffprobe),
        );
    }
}

async fn enrich_item(scanned: Option<&mut ScannedLibraryItem>, ffprobe: Option<&Path>) {
    let Some(scan) = scanned else {
        return;
    };
    let item = &mut scan.item;
    let Ok(summary) = crate::media::summarize_file(Path::new(&item.path), ffprobe).await else {
        return;
    };
    if let Some(title) = summary.title {
        item.title = title;
    }
    if let Some(artist) = summary.artist {
        item.uploader = artist;
    }
    if let Some(artwork) = summary.cover_path {
        item.artwork_path = Some(artwork);
    }
    item.duration_sec = summary.duration_sec;
    if let Some(url) = summary.source_url {
        item.source = normalize_source(&url).to_owned();
        item.source_label = source_display_label(&item.source).map(str::to_owned);
        item.webpage_url = Some(url);
    }
}

#[tauri::command]
pub async fn queue_control_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: HashSet<String>,
    action: crate::state::QueueAction,
) -> Result<usize, String> {
    let count = state.control_jobs(ids, action).map_err(|e| e.to_string())?;
    if count != 0 {
        start_available(&app);
    }
    Ok(count)
}

#[tauri::command]
pub async fn pause_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job = state
        .update_job_state(&payload.id, JobState::Paused)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn resume_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job = state
        .resume_job(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    start_available(&app);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn cancel_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: JobCommandPayload,
) -> Result<CommandStatus, String> {
    let job = state
        .cancel_job(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    emit_job_event(&app, &job);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn library_get_items(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LibraryItem>, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let items = local_snapshot(&state)?;
        for item in &items {
            allow_library_item_assets(&app, item);
        }
        Ok(items)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn local_snapshot(state: &AppState) -> Result<Vec<LibraryItem>, String> {
    let records = state.library_items().map_err(|err| err.to_string())?;
    let mut items = Vec::new();
    let mut known_ids = HashSet::new();
    let mut known_paths = HashSet::new();

    for record in records {
        let Some(item) = build_download_library_item(record)? else {
            continue;
        };

        known_ids.insert(item.id.clone());
        known_paths.insert(normalize_path_str(&item.path).to_ascii_lowercase());
        items.push(item);
    }

    let cached_items = state
        .cached_library_items()
        .map_err(|err| err.to_string())?;

    for cached in cached_items {
        if known_ids.contains(&cached.id) {
            continue;
        }

        let token = Some(normalize_path_str(&cached.path).to_ascii_lowercase());
        if token
            .as_ref()
            .map(|value| known_paths.contains(value))
            .unwrap_or(false)
        {
            continue;
        }

        let item = cache_record_to_library_item(cached);
        if let Some(token) = token {
            known_paths.insert(token);
        }
        items.push(item);
    }

    crate::online::overlay(state, &mut items)?;
    items.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(items)
}

#[derive(Debug, Serialize)]
pub struct LibrarySnapshot {
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Vec<LibraryItem>>,
}

// An opaque, process-local change token. It is never used for authentication.
fn snapshot_if_changed(items: Vec<LibraryItem>, known: Option<&str>) -> LibrarySnapshot {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    items.hash(&mut hasher);
    let revision = format!("{:016x}", hasher.finish());
    let unchanged = Some(revision.as_str()) == known;
    LibrarySnapshot {
        revision,
        items: (!unchanged).then_some(items),
    }
}

#[tauri::command]
pub async fn library_sync(
    app: AppHandle,
    state: State<'_, AppState>,
    scan: bool,
    known_revision: Option<String>,
) -> Result<LibrarySnapshot, String> {
    let items = if scan {
        run_library_rescan(app, state.inner().clone()).await?
    } else {
        library_get_items(app, state).await?
    };
    Ok(snapshot_if_changed(items, known_revision.as_deref()))
}

async fn run_library_rescan(app: AppHandle, state: AppState) -> Result<Vec<LibraryItem>, String> {
    let ffprobe = crate::media::binary_path(&app, crate::media::BinaryKind::Ffprobe);
    let items = scan_index(&state, None, ffprobe.as_deref()).await?;
    for item in &items {
        allow_library_item_assets(&app, item);
    }
    Ok(items)
}

#[tauri::command]
pub async fn library_index_status(
    state: State<'_, AppState>,
) -> Result<Vec<index::IndexFolder>, String> {
    index::status(&state)
}

#[tauri::command]
pub async fn library_retry_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<index::IndexFolder>, String> {
    let ffprobe = crate::media::binary_path(&app, crate::media::BinaryKind::Ffprobe);
    scan_index(&state, Some(&id), ffprobe.as_deref()).await?;
    index::status(&state)
}

async fn scan_index(
    state: &AppState,
    selected: Option<&str>,
    ffprobe: Option<&Path>,
) -> Result<Vec<LibraryItem>, String> {
    // Path checks and SQLite deserialization can block on removable drives.
    // Keep this work off the threads serving playback and queue controls.
    let scan_guard = LIBRARY_WRITE.lock().await;
    let state = state.clone();
    let selected = selected.map(str::to_owned);
    let ffprobe = ffprobe.map(Path::to_owned);
    tokio::task::spawn_blocking(move || {
        // Keep the write lock until this worker exits, even if its UI closed.
        let _guard = scan_guard;
        scan_directories(&state, selected.as_deref(), ffprobe.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn scan_directories(
    state: &AppState,
    selected: Option<&str>,
    ffprobe: Option<&Path>,
) -> Result<Vec<LibraryItem>, String> {
    use index::Scope;
    let mut plan = index::prepare(state, selected)?;
    let playlist_records = state.playlists().map_err(|err| err.to_string())?;
    let mut playlist_assignments: HashMap<String, (String, String)> = HashMap::new();

    for playlist in playlist_records {
        for item_id in playlist.item_ids {
            playlist_assignments
                .entry(item_id)
                .or_insert((playlist.id.clone(), playlist.name.clone()));
        }
    }

    let queue_jobs = state.queue_snapshot();
    let jobs_by_id: HashMap<_, _> = queue_jobs
        .iter()
        .map(|job| (job.id.as_str(), job))
        .collect();

    let mut pending_tokens: HashSet<String> = HashSet::new();

    for job in &queue_jobs {
        if !matches!(job.state, JobState::Done) {
            pending_tokens.insert(job.id.clone());
            if let Some(path) = job.path.as_ref() {
                if let Some(token) = canonical_token(Path::new(path)) {
                    pending_tokens.insert(token);
                }
            }
        }
    }

    // Conversions are written to hidden staging files. The requested output may
    // already be a different, finished track and must stay visible until commit.
    let cached_by_token = cached_files_by_path(state).map_err(|err| err.to_string())?;
    let previous_missing = state.db().missing_ids().map_err(|err| err.to_string())?;
    let mut missing_ids = Vec::new();

    let records = state.library_items().map_err(|err| err.to_string())?;

    let mut items = Vec::new();
    let mut known_paths = HashSet::new();

    for record in records {
        let path = record
            .path
            .as_ref()
            .map(|path| normalize_path_str(path).into_owned());

        let Some(path) = path else { continue };

        let path_ref = Path::new(&path);

        let token = path.to_ascii_lowercase();
        let keep = plan.scope(&token) == Scope::Keep;
        if keep || plan.unavailable(&token) || !path_ref.is_file() {
            if let Some(mut item) = build_download_library_item(record)? {
                if !keep || previous_missing.contains(&item.id) {
                    item.missing = true;
                    missing_ids.push(item.id.clone());
                }
                known_paths.insert(token);
                items.push(item);
            }
            continue;
        }
        let token_candidate = canonical_token(path_ref);
        if token_candidate
            .as_ref()
            .map(|token| pending_tokens.contains(token))
            .unwrap_or(false)
        {
            if let Some(mut item) = build_download_library_item(record)? {
                item.missing = true;
                missing_ids.push(item.id.clone());
                items.push(item);
            }
            continue;
        }

        let fallback_title = path_ref
            .file_stem()
            .and_then(|os| os.to_str())
            .unwrap_or("Sans titre")
            .to_string();

        let queue_job = jobs_by_id.get(record.id.as_str()).copied();

        let meta = &record.meta;

        let title = record
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.title.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| fallback_title.clone());

        let uploader = record
            .uploader
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                meta.as_ref()
                    .and_then(|m| m.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .or_else(|| {
                queue_job
                    .and_then(|job| job.uploader.clone())
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_else(|| "Inconnu".to_string());

        let mut webpage_url = meta
            .as_ref()
            .and_then(|m| m.webpage_url.clone())
            .or_else(|| record.webpage_url.clone());
        if webpage_url.is_none() {
            if let Some(job) = queue_job {
                if let Some(ref job_url) = job.webpage_url {
                    webpage_url = Some(job_url.clone());
                } else if !job.url.trim().is_empty() {
                    webpage_url = Some(job.url.clone());
                }
            }
        }

        let mut source = meta
            .as_ref()
            .and_then(|m| {
                let trimmed = m.source.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            })
            .unwrap_or_else(|| record.source.as_str().to_string());

        if source == "unknown" {
            if let Some(job) = queue_job {
                let job_source = job.source.as_str();
                if job_source != "unknown" {
                    source = job_source.to_string();
                }
            }
        }

        if source == "unknown" {
            if let Some(ref url) = webpage_url {
                if let Some(detected) = infer_source_from_url(url) {
                    source = detected.to_string();
                }
            }
        }

        if source == "unknown" {
            if let Some(ref url) = record.webpage_url {
                if let Some(detected) = infer_source_from_url(url) {
                    source = detected.to_string();
                }
            } else if let Some(job) = queue_job {
                if let Some(detected) = infer_source_from_url(&job.url) {
                    source = detected.to_string();
                }
            }
        }

        let artwork_path = record
            .thumb_url
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.thumb_url.clone()))
            .or_else(|| queue_job.and_then(|job| job.thumb_url.clone()));

        let license_label = record
            .license_label
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.license_label.clone()))
            .or_else(|| queue_job.and_then(|job| job.license_label.clone()));

        let duration_sec = record
            .duration_sec
            .or_else(|| meta.as_ref().and_then(|m| m.duration_sec))
            .or_else(|| queue_job.and_then(|job| job.duration_sec));

        let size_bytes = record
            .size_bytes
            .or_else(|| meta.as_ref().and_then(|m| m.size_bytes))
            .or_else(|| queue_job.and_then(|job| job.size_bytes));

        let video_id = record
            .video_id
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.video_id.clone()))
            .or_else(|| queue_job.and_then(|job| job.video_id.clone()));

        if meta.is_none() {
            let now = utc_now_string();
            let created_at = if record.created_at.trim().is_empty() {
                now.clone()
            } else {
                record.created_at.clone()
            };
            let meta_record = DownloadMetaRecord {
                id: record.id.clone(),
                video_id: video_id.clone(),
                source: source.clone(),
                webpage_url: webpage_url.clone(),
                thumb_url: artwork_path.clone(),
                license_label: license_label.clone(),
                title: if title.trim().is_empty() {
                    None
                } else {
                    Some(title.clone())
                },
                uploader: if uploader == "Inconnu" {
                    None
                } else {
                    Some(uploader.clone())
                },
                duration_sec,
                size_bytes,
                created_at,
                updated_at: now,
            };
            if let Err(error) = state.upsert_download_metadata(meta_record) {
                warn!(
                    target = "kava",
                    item_id = %record.id,
                    %error,
                    "library_get_items: failed to create metadata snapshot"
                );
            }
        }

        let source_label = source_display_label(&source)
            .map(|label| label.to_string())
            .or_else(|| {
                webpage_url
                    .as_ref()
                    .and_then(|url| infer_source_from_url(url))
                    .and_then(source_display_label)
                    .map(|label| label.to_string())
            });

        items.push(LibraryItem {
            saved_link: false,
            stream_page: false,
            part: None,
            missing: false,
            id: record.id.clone(),
            video_id,
            source,
            source_label,
            kind: record.target.as_str().to_string(),
            title,
            uploader,
            license_label,
            path: path.clone(),
            artwork_path,
            webpage_url,
            duration_sec,
            size_bytes,
            created_at: record.created_at.clone(),
            playlist_id: record.playlist_id.clone(),
            playlist_name: record.playlist_name.clone(),
            folder_id: record.folder_id.clone(),
            folder_name: record.folder_name.clone(),
            folder_path: record.folder_path.clone(),
            folder_kind: record.folder_kind.clone(),
        });
        if let Some(token) = token_candidate {
            known_paths.insert(token);
        }
    }

    let mut report = plan.report();
    let mut filesystem_items = walk_files(
        &mut known_paths,
        &pending_tokens,
        &plan.targets(),
        &plan.folders,
        &playlist_assignments,
        &cached_by_token,
        &mut report,
    );
    tokio::runtime::Handle::current().block_on(enrich_files(&mut filesystem_items, ffprobe));
    // Titles, sizes, durations and source URLs can all match a different recording.
    // Keep missing downloads and their possible replacements independent. Only an
    // explicit relink may transfer metadata and mark the file as an imported original.
    // Only the visited trees participate in the delta. An unobserved file
    // on a disconnected or inaccessible volume keeps its ID and metadata.
    let mut visited = HashMap::new();
    let download_ids: HashSet<_> = items.iter().map(|item| item.id.clone()).collect();
    known_paths.extend(items.iter().map(|item| item.path.to_ascii_lowercase()));
    for (token, row) in cached_by_token {
        let scope = plan.scope(&token);
        if !known_paths.contains(&token) && !download_ids.contains(&row.id) {
            let keep = scope == Scope::Keep;
            if keep
                || (scope == Scope::Check
                    && (plan.unavailable(&token) || !Path::new(&row.path).is_file()))
            {
                let mut item = cache_record_to_library_item(row);
                item.missing = !keep || previous_missing.contains(&item.id);
                if item.missing {
                    missing_ids.push(item.id.clone());
                }
                items.push(item);
                continue;
            }
        }
        visited.insert(token, row);
    }
    let delta = cache_delta(&filesystem_items, visited);
    let changed = missing_ids.len() != previous_missing.len()
        || missing_ids.iter().any(|id| !previous_missing.contains(id));
    state
        .db()
        .sync_library_index(
            &delta.upserts,
            &delta.removed,
            changed.then_some(missing_ids.as_slice()),
        )
        .map_err(|e| e.to_string())?;

    items.extend(filesystem_items.into_iter().map(|scan| scan.item));

    plan.finish(&items, report);
    crate::online::overlay(state, &mut items)?;
    items.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.id.cmp(&right.id))
    });

    Ok(items)
}

struct CacheDelta {
    upserts: Vec<LibraryCacheRecord>,
    removed: Vec<String>,
}

fn cache_delta(
    scanned: &[ScannedLibraryItem],

    mut previous: HashMap<String, LibraryCacheRecord>,
) -> CacheDelta {
    let indexed_at = utc_now_string();
    let mut upserts = Vec::new();
    for scan in scanned {
        let old = previous.remove(&scan.item.path.to_ascii_lowercase());
        let mut row = library_item_to_cache_record(&scan.item, String::new());
        if let Some(old) = old.filter(|_| scan.cache_hit) {
            row.updated_at.clone_from(&old.updated_at);
            if row == old {
                continue;
            }
        }
        row.updated_at.clone_from(&indexed_at);
        upserts.push(row);
    }
    CacheDelta {
        upserts,
        removed: previous.into_values().map(|row| row.id).collect(),
    }
}

#[tauri::command]
pub async fn library_rescan_items(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LibraryItem>, String> {
    run_library_rescan(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn library_request_rescan(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CommandStatus, String> {
    if LIBRARY_RESCAN_RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(CommandStatus { ok: true });
    }

    let app_handle = app.clone();
    let state_handle = state.inner().clone();
    emit_library_rescan_event(
        &app,
        LibraryRescanEventPayload {
            status: "started".into(),
            items: None,
            error: None,
        },
    );

    tauri::async_runtime::spawn(async move {
        let outcome = run_library_rescan(app_handle.clone(), state_handle).await;
        match outcome {
            Ok(items) => emit_library_rescan_event(
                &app_handle,
                LibraryRescanEventPayload {
                    status: "completed".into(),
                    items: Some(items),
                    error: None,
                },
            ),
            Err(error_message) => emit_library_rescan_event(
                &app_handle,
                LibraryRescanEventPayload {
                    status: "error".into(),
                    items: None,
                    error: Some(error_message),
                },
            ),
        }
        LIBRARY_RESCAN_RUNNING.store(false, Ordering::SeqCst);
    });

    Ok(CommandStatus { ok: true })
}

#[cfg(test)]
mod tests {
    use super::{download_url, safe_local_path, LibraryItem};

    #[test]
    fn x_mp4_unknown_codecs_are_not_absent_tracks() {
        use super::MediaFormatKind::{Audio, Progressive, Video};
        let formats = super::parse_formats(&serde_json::json!({"formats":[
            {"format_id":"hls-audio-128000-Audio","ext":"mp4","protocol":"m3u8_native","vcodec":"none","abr":128,"tbr":128},
            {"format_id":"http-25128","ext":"mp4","protocol":"https","height":2160,"width":1920,"tbr":25128},
            {"format_id":"hls-9916","ext":"mp4","protocol":"m3u8_native","width":1920,"height":2160,"vcodec":"avc1.640032","acodec":"none","abr":0},
            {"format_id":"http-silent","ext":"mp4","protocol":"https","height":720,"acodec":"none"},
            {"format_id":"direct","ext":"mp4","vcodec":null,"acodec":null,"height":480},
            {"format_id":"m4a","ext":"m4a","protocol":"https","vcodec":"none"},
            {"format_id":"muxed","ext":"mp4","height":480,"acodec":"aac"}
        ]}));
        assert_eq!(
            formats.iter().map(|v| v.kind).collect::<Vec<_>>(),
            [
                Audio,
                Progressive,
                Video,
                Video,
                Progressive,
                Audio,
                Progressive
            ]
        );
        assert_eq!(formats[0].acodec, None);
        assert_eq!(formats[1].acodec, None);
        assert_eq!(formats[2].format_id, "hls-9916");
    }

    #[test]
    fn unknown_metadata_keeps_non_media_and_protected_formats_out_of_choices() {
        use super::MediaFormatKind::{Other, Subtitle};
        let formats = super::parse_formats(&serde_json::json!({"formats":[
            {"format_id":"sb0","ext":"mhtml","vcodec":"images","height":90,"format_note":"storyboard"},
            {"format_id":"sb1","ext":"mp4","height":90,"vcodec":"none","acodec":"none","protocol":"https"},
            {"format_id":"captions","ext":"vtt","vcodec":"none"},
            {"format_id":"protected","ext":"mp4","protocol":"https","height":1080,"has_drm":true,"is_drm":false},
            {"format_id":"unusable","ext":"txt","protocol":"https"}
        ]}));
        assert_eq!(formats[0].kind, Other);
        assert_eq!(formats[1].kind, Other);
        assert_eq!(formats[2].kind, Subtitle);
        assert!(formats[3].is_drm);
        assert_eq!(formats[4].kind, Other);
    }

    #[test]
    fn identical_snapshot_omits_all_items_and_keeps_empty_distinct() {
        let row = sample_item("Soleil", "Kava", "audio", None);
        let first = super::snapshot_if_changed(vec![row.clone()], None);
        let known = Some(first.revision.as_str());
        let unchanged = super::snapshot_if_changed(vec![row.clone()], known);
        assert!(unchanged.items.is_none());
        let mut updated = row;
        updated.title = "Lagon".into();
        assert!(super::snapshot_if_changed(vec![updated], known)
            .items
            .is_some());
        assert!(super::snapshot_if_changed(vec![], known)
            .items
            .unwrap()
            .is_empty());
        let repeated = vec![first.items.unwrap()[0].clone(); 5000];
        let sent = super::snapshot_if_changed(repeated.clone(), None);
        let light = super::snapshot_if_changed(repeated, Some(&sent.revision));
        let bytes = serde_json::to_vec(&light).unwrap().len();
        assert!(bytes < 64);
        println!(
            "IPC 5000 items {} bytes, unchanged {bytes} bytes",
            serde_json::to_vec(&sent).unwrap().len()
        );
    }

    #[test]
    fn deep_folders_are_indexed_once_without_staging_files_or_links() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let album = tmp
            .path()
            .join("Label/Artist/Collection/Album/Disc 1/Audio");
        std::fs::create_dir_all(&album)?;
        let track = album.join("Track 1.flac");
        std::fs::write(&track, b"track")?;
        let staging = album.join(".kava-export-ab/media");
        std::fs::create_dir_all(&staging)?;
        std::fs::write(staging.join("001.flac"), b"incomplete archive")?;
        for file in [
            ".kava-convert-ab.flac",
            ".kava-move-ab.mp3",
            "pending__partial.m4a",
            "Track 2.mp3.part",
        ] {
            std::fs::write(album.join(file), b"unfinished")?;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(tmp.path(), album.join("link"))?;
        let root = tmp.path().canonicalize()?;
        let targets = [(root.clone(), "mixed"), (root.join("Label"), "audio")];
        let files = super::discover_files(
            &mut Default::default(),
            &["pending".to_owned()].into_iter().collect(),
            &targets,
            &[],
            &Default::default(),
            &Default::default(),
        );
        assert_eq!(files.len(), 1);
        assert!(files[0].item.path.ends_with("Track 1.flac"));
        Ok(())
    }

    #[tokio::test]
    async fn incremental_library_cache_upserts_only_changes_and_rolls_back_errors() {
        let db = crate::db::Database::memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let audio =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/sample-tone.wav");
        let first = tmp.path().join("first.wav");
        let second = tmp.path().join("second.wav");
        std::fs::copy(&audio, &first).unwrap();
        std::fs::copy(&audio, &second).unwrap();
        let targets = [(tmp.path().canonicalize().unwrap(), "audio")];
        let scan = || async {
            let cached = db
                .list_library_cache()
                .unwrap()
                .into_iter()
                .map(|row| (row.path.to_ascii_lowercase(), row))
                .collect();
            let mut files = super::discover_files(
                &mut Default::default(),
                &Default::default(),
                &targets,
                &[],
                &Default::default(),
                &cached,
            );
            super::enrich_files(&mut files, None).await;
            super::cache_delta(&files, cached)
        };
        let delta = scan().await;
        assert_eq!(delta.upserts.len(), 2);
        db.sync_library_cache(&delta.upserts, &delta.removed)
            .unwrap();
        let same = scan().await;
        assert!(same.upserts.is_empty() && same.removed.is_empty());
        std::fs::remove_file(&first).unwrap();
        std::fs::write(tmp.path().join("second.png"), b"test").unwrap();
        let diff = scan().await;
        assert_eq!((diff.upserts.len(), diff.removed.len()), (1, 1));
        let mut invalid = diff.upserts[0].clone();
        invalid.kind = "invalid".into();
        assert!(db.sync_library_cache(&[invalid], &diff.removed).is_err());
        assert_eq!(db.list_library_cache().unwrap().len(), 2);
        db.sync_library_cache(&diff.upserts, &diff.removed).unwrap();
        assert_eq!(db.list_library_cache().unwrap().len(), 1);
        assert!(scan().await.upserts.is_empty());
    }

    #[tokio::test]
    #[ignore = "benchmarks a generated audio collection"]
    async fn benchmark_library_cache() {
        use std::time::Instant;
        let db = crate::db::Database::memory().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let audio =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/sample-tone.wav");
        let count = std::env::var("KAVA_BENCH_COUNT")
            .ok()
            .and_then(|n| n.parse::<usize>().ok())
            .unwrap_or(500);
        // Limit links to each disposable file as in the index benchmark.
        // A single template cannot support a 5,000-track fixture on NTFS.
        for start in (0..count).step_by(500) {
            let template = tmp.path().join(format!("template-{start}.tmp"));
            std::fs::copy(&audio, &template).unwrap();
            for i in start..(start + 500).min(count) {
                std::fs::hard_link(&template, tmp.path().join(format!("Track {i}.wav"))).unwrap();
            }
        }
        let targets = [(tmp.path().canonicalize().unwrap(), "audio")];
        for pass in 0..4 {
            let start = Instant::now();
            let cached = db
                .list_library_cache()
                .unwrap()
                .into_iter()
                .map(|row| (row.path.to_ascii_lowercase(), row))
                .collect();
            let loaded = start.elapsed();
            let mut files = super::discover_files(
                &mut Default::default(),
                &Default::default(),
                &targets,
                &[],
                &Default::default(),
                &cached,
            );
            super::enrich_files(&mut files, None).await;
            let elapsed = start.elapsed();
            assert_eq!(files.len(), count);
            let delta = super::cache_delta(&files, cached);
            assert_eq!(delta.upserts.len(), if pass == 0 { count } else { 0 });
            db.sync_library_cache(&delta.upserts, &delta.removed)
                .unwrap();
            println!("scan {pass} | {count} tracks | read {loaded:.2?} | walk+metadata {:.2?} | {} writes | total {:.2?}",
                elapsed-loaded, delta.upserts.len(), start.elapsed());
        }
    }

    #[test]
    fn cover_index_uses_one_listing_and_prefers_png() {
        let folder = tempfile::tempdir().unwrap();
        for name in ["A.jpg", "A.PNG", "B.webp", "C.txt"] {
            std::fs::write(folder.path().join(name), b"fixture").unwrap();
        }
        let mut covers = super::CoverIndex::default();
        let cover =
            |index: &mut super::CoverIndex, name: &str| index.find(&folder.path().join(name));
        assert!(cover(&mut covers, "A.mp3").unwrap().ends_with("A.PNG"));
        assert!(cover(&mut covers, "B.wav").unwrap().ends_with("B.webp"));
        assert!(cover(&mut covers, "C.m4a").is_none());
        assert_eq!(covers.folders.len(), 1);
        for name in ["Cover.jpg", "ÉTÉ.png"] {
            std::fs::write(folder.path().join(name), b"fixture").unwrap();
        }
        let mut covers = super::CoverIndex::default();
        assert!(cover(&mut covers, "C.opus").unwrap().ends_with("Cover.jpg"));
        assert!(cover(&mut covers, "été.mp3").unwrap().ends_with("ÉTÉ.png"));
        assert!(cover(&mut covers, "C.mp4").is_none());
    }

    #[test]
    fn downloaded_playlist_keeps_selection_identity_and_renames() -> anyhow::Result<()> {
        use super::{AppState, DownloadJob, PlaylistEdit, Source, TargetKind};
        let state = AppState::from_database(crate::db::Database::memory()?);
        let root = tempfile::tempdir()?;
        let files = [root.path().join("Z.mp3"), root.path().join("A (2).mp3")];
        for file in &files {
            std::fs::write(file, b"media")?;
        }
        std::fs::write(root.path().join("unrelated.mp3"), b"other")?;
        let mut job = DownloadJob::new(
            "group".into(),
            "https://www.youtube.com/playlist?list=PL123&si=first".into(),
            Source::Youtube,
            TargetKind::Audio,
        );
        job.title = Some("Concert".into());
        super::index_downloaded_playlist(&state, &job, &files)?;
        assert!(state.playlists()?.is_empty(), "independent links");
        job.playlist_total = Some(2);
        crate::intake::remember_collection(
            &state,
            &job.id,
            &job.url,
            &[
                (
                    Some("first".into()),
                    Some("https://example.org/watch/1".into()),
                    Some(1),
                ),
                (
                    Some("second".into()),
                    Some("https://example.org/watch/2?token=secret".into()),
                    Some(3),
                ),
            ],
        )?;
        assert!(super::index_downloaded_playlist(&state, &job, &files[..1]).is_err());
        assert!(state.playlists()?.is_empty(), "incomplete download");
        state.edit_playlist(PlaylistEdit::Create {
            name: "Concert".into(),
            ids: vec![],
        })?;
        super::index_downloaded_playlist(&state, &job, &files)?;
        let lists = state.playlists()?;
        assert_eq!(lists.len(), 2);
        assert!(lists
            .iter()
            .any(|p| p.name == "Concert" && p.item_ids.is_empty()));
        let list = lists.iter().find(|p| p.name == "Concert (2)").unwrap();
        let rows = state.cached_library_items()?;
        assert_eq!(rows.len(), 2);
        assert_eq!(list.item_ids.len(), 2);
        for (file, id) in files.iter().zip(&list.item_ids) {
            let row = rows.iter().find(|r| &r.id == id).unwrap();
            assert_eq!(
                std::path::Path::new(&row.path).file_name(),
                file.file_name()
            );
            assert_eq!(row.playlist_id.as_ref(), Some(&list.id));
        }
        state.edit_playlist(PlaylistEdit::Rename {
            id: list.id.clone(),
            name: "Renamed".into(),
        })?;
        job.url = "https://music.youtube.com/playlist?si=second&list=PL123".into();
        super::index_downloaded_playlist(&state, &job, &files)?;
        let after = state.playlists()?;
        assert_eq!(after.len(), 2);
        let updated = after.iter().find(|p| p.name == "Renamed").unwrap();
        assert_eq!(updated.item_ids, list.item_ids);
        let source = crate::intake::collection_for(&state, &job.url)?.unwrap();
        assert_eq!(source.playlist_id, updated.id);
        assert_eq!(source.order, updated.item_ids);
        let rows = crate::intake::collection_members(&state, &job.id)?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, updated.item_ids[0]);
        assert_eq!(rows[1].id, updated.item_ids[1]);
        assert_eq!(rows[1].part, Some(3));
        assert!(rows[1].url.as_deref().is_none_or(|u| !u.contains("secret")));
        Ok(())
    }

    #[test]
    fn playlist_container_cannot_claim_a_track_with_the_same_title() -> anyhow::Result<()> {
        use super::{AppState, DownloadJob, JobState, Source, TargetKind};
        let state = AppState::from_database(crate::db::Database::memory()?);
        let mut job = DownloadJob::new(
            "group".into(),
            "https://example.org/playlist".into(),
            Source::Unknown,
            TargetKind::Video,
        );
        job.state = JobState::Done;
        job.playlist_total = Some(1);
        job.title = Some("Concert".into());
        state.enqueue_job(job)?;
        assert!(state.library_items()?.is_empty());
        Ok(())
    }

    #[test]
    fn playlist_ranges_preserve_only_explicit_selection() {
        let selected = [Some(8), Some(4), Some(3), Some(5)];
        assert_eq!(
            super::playlist_selection(selected.into_iter()).unwrap(),
            "3:5,8"
        );
        assert_eq!(
            super::playlist_selection((1..=10000).map(Some)).unwrap(),
            "1:10000"
        );
        for invalid in [
            vec![],
            vec![Some(0)],
            vec![Some(1), None],
            vec![Some(3), Some(3)],
        ] {
            assert!(super::playlist_selection(invalid.into_iter()).is_err());
        }
    }

    #[test]
    fn youtube_radio_is_one_track_and_real_playlists_survive() {
        let radio = "https://www.youtube.com/watch?v=mMnFLnrNdpo&list=RDmMnFLnrNdpo&start_radio=1";
        assert_eq!(
            download_url(radio, true).unwrap(),
            "https://www.youtube.com/watch?v=mMnFLnrNdpo"
        );
        assert_eq!(download_url(radio, false).unwrap(), radio);
        let single = "https://youtu.be/abcd?list=RDabcd&index=3&t=42";
        assert_eq!(
            download_url(single, true).unwrap(),
            "https://youtu.be/abcd?t=42"
        );
        for url in [
            "https://www.youtube.com/playlist?list=PLabcd",
            "https://www.youtube.com/watch?v=abcd&list=PLabcd&index=4",
            "https://example.org/watch?v=abcd&list=RDabcd",
        ] {
            assert_eq!(download_url(url, true).unwrap(), url);
        }
    }

    #[test]
    fn downloads_and_paths_are_checked_before_use() {
        for url in [
            "file:///tmp/audio",
            "javascript:alert(0)",
            "ftp://example.org/audio",
            "--help",
            "https://name:password@example.com",
            "https://example.org/line\nbreak",
        ] {
            assert!(download_url(url, true).is_err(), "{url}");
        }
        for path in [
            "",
            "relative/file",
            "../../file",
            "https://example.com",
            "nul\0file",
        ] {
            assert!(safe_local_path(path).is_err(), "{path}");
        }
        #[cfg(windows)]
        for path in [
            r"\\server\share\folder",
            r"C:\outside\..\file",
            r"C:\media\file:stream",
        ] {
            assert!(safe_local_path(path).is_err());
        }
        let root = std::env::temp_dir().join("kava");
        assert!(safe_local_path(root.to_str().unwrap()).is_ok());
    }

    #[test]
    fn providers_are_identified_by_host_and_not_query_text() {
        assert_eq!(
            super::infer_source_from_url("https://www.youtube.com/watch?v=mMnFLnrNdpo"),
            Some("youtube")
        );
        assert_eq!(
            super::infer_source_from_url("https://x.com/example/status/1"),
            Some("twitter")
        );
        assert_eq!(
            super::infer_source_from_url("https://www.instagram.com/reel/one"),
            Some("instagram")
        );
        assert_eq!(
            super::infer_source_from_url("https://example.org/?ref=youtube.com"),
            None
        );
        assert_eq!(super::infer_source_from_url("https://box.com/file"), None);
        assert_eq!(
            super::normalize_source("https://youtu.be/example"),
            "youtube"
        );
        assert_eq!(
            super::normalize_source("https://x.com/example/status/1"),
            "twitter"
        );
        assert_eq!(
            super::normalize_source("https://example.org/?ref=instagram.com"),
            "unknown"
        );
    }

    fn sample_item(
        title: &str,
        uploader: &str,
        kind: &str,
        webpage_url: Option<&str>,
    ) -> LibraryItem {
        LibraryItem {
            saved_link: false,
            stream_page: false,
            part: None,
            missing: false,
            id: "fs-test".into(),
            video_id: None,
            source: "unknown".into(),
            source_label: None,
            kind: kind.into(),
            title: title.into(),
            uploader: uploader.into(),
            license_label: None,
            path: "C:/tmp/file.mp3".into(),
            artwork_path: None,
            webpage_url: webpage_url.map(str::to_string),
            duration_sec: None,
            size_bytes: None,
            created_at: "2026-04-06T00:00:00Z".into(),
            playlist_id: None,
            playlist_name: None,
            folder_id: None,
            folder_name: None,
            folder_path: None,
            folder_kind: None,
        }
    }
}

#[tauri::command]
pub async fn library_get_favorites(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.favorites().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn library_set_favorite(
    state: State<'_, AppState>,
    id: String,
    favorite: bool,
) -> Result<(), String> {
    let _guard = LIBRARY_WRITE.lock().await;
    state.set_favorite(&id, favorite).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn library_get_playlists(
    state: State<'_, AppState>,
) -> Result<Vec<LibraryPlaylist>, String> {
    let records = state.playlists().map_err(|err| err.to_string())?;
    let playlists = records
        .into_iter()
        .map(|record| LibraryPlaylist {
            id: record.id,
            name: record.name,
            item_ids: record.item_ids,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
        .collect();
    Ok(playlists)
}

#[tauri::command]
pub async fn library_get_folders(state: State<'_, AppState>) -> Result<Vec<LibraryFolder>, String> {
    let records = state.folders().map_err(|err| err.to_string())?;
    let folders = records
        .into_iter()
        .map(|record| LibraryFolder {
            id: record.id,
            name: record.name,
            kind: record.kind,
            path: record.path,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
        .collect();
    Ok(folders)
}

#[derive(Debug, Serialize)]
pub struct DefaultDownloadPaths {
    pub audio: String,
    pub video: String,
}

#[tauri::command]
pub async fn library_get_default_paths() -> DefaultDownloadPaths {
    let audio = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();
    DefaultDownloadPaths { audio, video }
}

#[derive(Debug, Serialize)]
pub struct PreferencesInfo {
    #[serde(rename = "audioDir")]
    pub audio_dir: String,
    #[serde(rename = "audioDirCustom")]
    pub audio_dir_custom: bool,
    #[serde(rename = "videoDir")]
    pub video_dir: String,
    #[serde(rename = "videoDirCustom")]
    pub video_dir_custom: bool,
    #[serde(rename = "audioDefault")]
    pub audio_default: Option<String>,
    #[serde(rename = "videoDefault")]
    pub video_default: Option<String>,
    #[serde(rename = "downloadQuality")]
    pub download_quality: String,
    #[serde(rename = "parallelDownloads")]
    pub parallel_downloads: u8,
    pub theme: Option<String>,
    #[serde(rename = "language")]
    pub language: String,
    #[serde(rename = "languageAuto")]
    pub language_auto: bool,
    #[serde(rename = "updatesAuto")]
    pub updates_auto: bool,
    #[serde(rename = "filenameTemplate")]
    pub filename_template: Option<String>,
    #[serde(rename = "normLoudness")]
    pub norm_loudness: Option<i64>,
    pub telemetry: Option<i64>,
    #[serde(rename = "savedAt")]
    pub saved_at: Option<String>,
    #[serde(rename = "systemLanguage")]
    pub system_language: String,
}

#[derive(Debug, Deserialize)]
pub struct PreferencesUpdatePayload {
    #[serde(rename = "audioDir")]
    pub audio_dir: Option<String>,
    #[serde(rename = "videoDir")]
    pub video_dir: Option<String>,
    #[serde(rename = "audioDefault")]
    pub audio_default: Option<String>,
    #[serde(rename = "videoDefault")]
    pub video_default: Option<String>,
    #[serde(rename = "downloadQuality")]
    pub download_quality: Option<String>,
    #[serde(rename = "parallelDownloads")]
    pub parallel_downloads: Option<u8>,
    pub theme: Option<String>,
    pub lang: Option<String>,
    #[serde(rename = "langAuto")]
    pub lang_auto: Option<bool>,
    #[serde(rename = "updatesAuto")]
    pub updates_auto: Option<bool>,
    #[serde(rename = "filenameTemplate")]
    pub filename_tpl: Option<String>,
    #[serde(rename = "normLoudness")]
    pub norm_loudness: Option<i64>,
    pub telemetry: Option<i64>,
}

#[tauri::command]
pub async fn prefs_get(state: State<'_, AppState>) -> Result<PreferencesInfo, String> {
    read_preferences(&state)
}

pub(crate) fn read_preferences(state: &AppState) -> Result<PreferencesInfo, String> {
    let record = state.preferences().map_err(|err| err.to_string())?;
    let system_language = sys_locale::get_locale();
    Ok(map_preferences(record, system_language.as_deref()))
}

#[tauri::command]
pub async fn prefs_set(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: PreferencesUpdatePayload,
) -> Result<PreferencesInfo, String> {
    let system_language = sys_locale::get_locale();
    let mut record = state
        .preferences()
        .map_err(|err| err.to_string())?
        .unwrap_or_default();

    let PreferencesUpdatePayload {
        audio_dir,
        video_dir,
        audio_default,
        video_default,
        download_quality,
        parallel_downloads,
        theme,
        lang,
        lang_auto,
        updates_auto,
        filename_tpl,
        norm_loudness,
        telemetry,
    } = payload;

    if let Some(dir) = audio_dir {
        let trimmed = dir.trim();
        record.audio_dir = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_path(&safe_local_path(trimmed)?))
        };
    }

    if let Some(dir) = video_dir {
        let trimmed = dir.trim();
        record.video_dir = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_path(&safe_local_path(trimmed)?))
        };
    }

    if let Some(value) = audio_default {
        let trimmed = value.trim();
        record.audio_default = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = video_default {
        let trimmed = value.trim();
        record.video_default = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = parallel_downloads {
        if !(1..=4).contains(&value) {
            return Err("Invalid download limit".into());
        }
        record.parallel_downloads = value;
    }

    if let Some(value) = download_quality {
        let normalized = normalize_quality(Some(value.as_str()));
        record.download_quality = Some(normalized);
    }

    if let Some(value) = theme {
        let trimmed = value.trim();
        record.theme = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if let Some(value) = lang {
        let trimmed = value.trim();
        record.lang = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_language_code(Some(trimmed)))
        };
    }

    if let Some(flag) = lang_auto {
        record.lang_auto = flag;
    }

    if let Some(flag) = updates_auto {
        record.updates_auto = flag;
    }

    if let Some(value) = filename_tpl {
        let trimmed = value.trim();
        record.filename_tpl = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }

    if norm_loudness.is_some() {
        record.norm_loudness = norm_loudness;
    }

    if telemetry.is_some() {
        record.telemetry = telemetry;
    }

    let saved_at = state
        .save_preferences(&record)
        .map_err(|err| err.to_string())?;
    record.saved_at = Some(saved_at);
    if updates_auto == Some(false) {
        runtime::maintenance::disable();
    }
    if parallel_downloads.is_some() {
        start_available(&app);
    }

    let saved = map_preferences(Some(record), system_language.as_deref());
    #[cfg(windows)]
    crate::desktop::set_language(&app, &saved.language);
    Ok(saved)
}

fn map_preferences(
    record_opt: Option<PreferencesRecord>,
    system_language: Option<&str>,
) -> PreferencesInfo {
    let record = record_opt.unwrap_or_default();
    let audio_fallback = media::default_output_dir("audio")
        .to_string_lossy()
        .to_string();
    let video_fallback = media::default_output_dir("video")
        .to_string_lossy()
        .to_string();

    let (audio_dir, audio_dir_custom) = resolve_path_pref(&record.audio_dir, &audio_fallback);
    let (video_dir, video_dir_custom) = resolve_path_pref(&record.video_dir, &video_fallback);

    let quality = normalize_quality(record.download_quality.as_deref());

    let manual_language = record
        .lang
        .as_deref()
        .map(|value| normalize_language_code(Some(value)));
    let system_language_normalized =
        system_language.map(|value| normalize_language_code(Some(value)));

    let effective_language = if record.lang_auto {
        system_language_normalized
            .clone()
            .or(manual_language.clone())
            .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string())
    } else {
        manual_language
            .clone()
            .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string())
    };
    let system_language_display = system_language_normalized
        .clone()
        .unwrap_or_else(|| DEFAULT_LANGUAGE_CODE.to_string());

    PreferencesInfo {
        audio_dir,
        audio_dir_custom,
        video_dir,
        video_dir_custom,
        audio_default: record.audio_default.clone(),
        video_default: record.video_default.clone(),
        download_quality: quality,
        parallel_downloads: record.parallel_downloads,
        theme: record.theme.clone(),
        language: effective_language,
        language_auto: record.lang_auto,
        updates_auto: record.updates_auto,
        filename_template: record.filename_tpl.clone(),
        norm_loudness: record.norm_loudness,
        telemetry: record.telemetry,
        saved_at: record.saved_at.clone(),
        system_language: system_language_display,
    }
}

fn resolve_path_pref(value: &Option<String>, fallback: &str) -> (String, bool) {
    if let Some(raw) = value {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return (trimmed.to_string(), true);
        }
    }
    (fallback.to_string(), false)
}

fn normalize_quality(value: Option<&str>) -> String {
    value
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|q| matches!(q.as_str(), "low" | "medium" | "high"))
        .unwrap_or_else(|| "high".to_string())
}

pub(crate) fn normalize_language_code(input: Option<&str>) -> String {
    if let Some(value) = input {
        let trimmed = value.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            return DEFAULT_LANGUAGE_CODE.to_string();
        }
        match trimmed.as_str() {
            "pt-br" | "pt_br" => "pt-BR".to_string(),
            "pt" => "pt-BR".to_string(),
            "zh-hans" | "zh_cn" | "zh-cn" | "zh_sg" | "zh-sg" | "zh" => "zh-Hans".to_string(),
            "fr" => "fr".to_string(),
            "en" => "en".to_string(),
            "es" => "es".to_string(),
            "de" => "de".to_string(),
            "it" => "it".to_string(),
            "id" => "id".to_string(),
            "ar" => "ar".to_string(),
            "tr" => "tr".to_string(),
            other => {
                let primary = other.split(['-', '_', '.']).next().unwrap_or(other);
                match primary {
                    "fr" => "fr".to_string(),
                    "en" => "en".to_string(),
                    "es" => "es".to_string(),
                    "pt" => "pt-BR".to_string(),
                    "de" => "de".to_string(),
                    "it" => "it".to_string(),
                    "id" => "id".to_string(),
                    "zh" => "zh-Hans".to_string(),
                    "ar" => "ar".to_string(),
                    "tr" => "tr".to_string(),
                    _ => DEFAULT_LANGUAGE_CODE.to_string(),
                }
            }
        }
    } else {
        DEFAULT_LANGUAGE_CODE.to_string()
    }
}

#[tauri::command]
pub async fn system_maintenance(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: runtime::maintenance::Mode,
    on_progress: tauri::ipc::Channel<runtime::maintenance::Event>,
) -> Result<runtime::maintenance::Report, String> {
    let enabled = state
        .preferences()
        .map_err(|_| "UPDATE_FAILED".to_string())?
        .unwrap_or_default()
        .updates_auto;
    runtime::maintenance::run(&app, mode, enabled, &on_progress)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn system_check_update() -> Result<runtime::AppUpdate, String> {
    runtime::check_app_update()
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn system_cancel_update() -> bool {
    runtime::cancel_transfer()
}

#[tauri::command]
pub async fn system_download_update(
    version: String,
    on_progress: tauri::ipc::Channel<runtime::UpdateProgress>,
) -> Result<String, String> {
    runtime::download_installer(&version, &on_progress)
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn system_show_releases() -> Result<(), String> {
    open::that_detached("https://github.com/PierreTrehet/Kava/releases/latest")
        .map_err(|err| err.to_string())
}

#[derive(Debug, Deserialize)]
pub struct RuntimeCheckPayload {
    #[serde(rename = "includeRemote")]
    pub include_remote: Option<bool>,
}

#[tauri::command]
pub async fn system_probe_platforms(app: AppHandle) -> Option<Vec<&'static str>> {
    runtime::platforms::probes(&app).await
}

#[tauri::command]
pub async fn system_check_platforms(
    app: AppHandle,
    remote: bool,
) -> runtime::platforms::PlatformReport {
    runtime::platforms::check(&app, remote).await
}

#[tauri::command]
pub async fn system_check_runtime(
    app: AppHandle,
    payload: Option<RuntimeCheckPayload>,
) -> Result<RuntimeHealthSnapshot, String> {
    let include_remote = payload
        .and_then(|value| value.include_remote)
        .unwrap_or(false);
    runtime::collect_runtime_health(&app, include_remote)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_update_ytdlp(
    app: AppHandle,
    on_progress: tauri::ipc::Channel<runtime::UpdateProgress>,
    state: State<'_, AppState>,
) -> Result<RuntimeHealthSnapshot, String> {
    if state.has_non_terminal_jobs() {
        return Err("QUEUE_BUSY".to_string());
    }

    runtime::update_ytdlp(&app, &on_progress)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn system_open_logs() -> Result<CommandStatus, String> {
    let mut base_dir = crate::db::resolve_data_dir().map_err(|e| e.to_string())?;
    base_dir.push("logs");

    std::fs::create_dir_all(&base_dir).map_err(|err| err.to_string())?;
    open::that_detached(&base_dir).map_err(|e| e.to_string())?;

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub fn window_set_mini_player_chrome(window: Window, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        fn set_dwm_attribute<T>(
            hwnd: windows_sys::Win32::Foundation::HWND,
            attribute: u32,
            value: &T,
        ) -> Result<(), String> {
            let status = unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    attribute,
                    value as *const T as *const _,
                    std::mem::size_of::<T>() as u32,
                )
            };

            if status < 0 {
                return Err(format!(
                    "failed to set DWM window attribute {attribute} (HRESULT {status})"
                ));
            }

            Ok(())
        }

        fn apply_borderless_resize_frame(
            hwnd: windows_sys::Win32::Foundation::HWND,
            enabled: bool,
        ) -> Result<(), String> {
            let mut cache = WINDOW_STYLE_CACHE.lock();

            if enabled {
                let style = unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) };
                let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
                cache.entry(hwnd as isize).or_insert((style, ex_style));

                let next_style = style & !(WS_CAPTION as isize);
                let next_ex_style = ex_style
                    & !(WS_EX_WINDOWEDGE as isize)
                    & !(WS_EX_DLGMODALFRAME as isize)
                    & !(WS_EX_CLIENTEDGE as isize)
                    & !(WS_EX_STATICEDGE as isize);

                unsafe {
                    SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex_style);
                }
            } else if let Some((style, ex_style)) = cache.remove(&(hwnd as isize)) {
                unsafe {
                    SetWindowLongPtrW(hwnd, GWL_STYLE, style);
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);
                }
            }

            let updated = unsafe {
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
                )
            };

            if updated == 0 {
                return Err("failed to refresh mini player window frame".to_string());
            }

            Ok(())
        }

        let raw_hwnd = window.hwnd().map_err(|err| err.to_string())?.0;
        let border_color = if enabled {
            DWMWA_COLOR_NONE
        } else {
            DWMWA_COLOR_DEFAULT
        };
        let corner_preference = if enabled {
            DWMWCP_ROUND
        } else {
            DWMWCP_DEFAULT
        };

        set_dwm_attribute(raw_hwnd, DWMWA_BORDER_COLOR as u32, &border_color)?;
        set_dwm_attribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner_preference,
        )?;
        apply_borderless_resize_frame(raw_hwnd, enabled)?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, enabled);
    }

    Ok(())
}

#[tauri::command]
pub fn window_set_transitions_disabled(window: Window, disabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let raw_hwnd = window.hwnd().map_err(|err| err.to_string())?.0;
        let disabled_flag: i32 = if disabled { 1 } else { 0 };
        let status = unsafe {
            DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                &disabled_flag as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            )
        };

        if status < 0 {
            return Err(format!(
                "failed to set window transition policy (HRESULT {status})"
            ));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, disabled);
    }

    Ok(())
}

#[derive(Debug, Serialize)]
pub struct LicenseStatusResponse {
    pub status: String,
    pub plan: String,
    #[serde(rename = "tokenPresent")]
    pub token_present: bool,
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<String>,
    #[serde(rename = "lastCheckedAt")]
    pub last_checked_at: Option<String>,
    #[serde(rename = "deviceCount")]
    pub device_count: Option<u32>,
    #[serde(rename = "deviceLimit")]
    pub device_limit: Option<u32>,
    pub email: Option<String>,
    #[serde(rename = "quotaRemaining")]
    pub quota_remaining: Option<u32>,
    #[serde(rename = "quotaLimit")]
    pub quota_limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseActivatePayload {
    pub key: String,
    pub email: Option<String>,
}

#[tauri::command]
pub async fn license_status(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    let record = state.license().map_err(|err| err.to_string())?;
    license_status_internal(&state, record)
}

#[tauri::command]
pub async fn license_activate(
    state: State<'_, AppState>,
    payload: LicenseActivatePayload,
) -> Result<LicenseStatusResponse, String> {
    let key = payload.key.trim();
    if key.is_empty() {
        return Err("LICENSE_INVALID".into());
    }

    let normalized = key.to_ascii_uppercase();
    let (plan, status, expires_at, device_limit) = if normalized.starts_with("LIFE-") {
        ("lifetime".to_string(), "active".to_string(), None, Some(5))
    } else if normalized.starts_with("MONTH-") {
        let expiry = (OffsetDateTime::now_utc() + Duration::days(MONTHLY_PLAN_DAYS))
            .format(&Rfc3339)
            .map_err(|e| e.to_string())?;
        (
            "monthly".to_string(),
            "active".to_string(),
            Some(expiry),
            Some(3),
        )
    } else if normalized.starts_with("FREE-") {
        ("free".to_string(), "free".to_string(), None, Some(1))
    } else {
        return Err("LICENSE_INVALID".into());
    };

    let email = payload
        .email
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let record = LicenseRecord {
        token: Some(key.to_string()),
        plan: Some(plan.clone()),
        status: Some(status.clone()),
        expires_at,
        last_checked_at: Some(utc_now_string()),
        device_count: Some(1),
        device_limit: device_limit.map(|value| value as i64),
        email,
    };

    state.save_license(&record).map_err(|err| err.to_string())?;

    license_status_internal(&state, state.license().map_err(|err| err.to_string())?)
}

#[tauri::command]
pub async fn license_verify(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    let mut record = state
        .license()
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "LICENSE_MISSING".to_string())?;

    let now = OffsetDateTime::now_utc();
    if let Some(ref expires_at) = record.expires_at {
        if let Ok(expiry_utc) = OffsetDateTime::parse(expires_at, &Rfc3339) {
            if expiry_utc < now {
                record.status = Some("expired".to_string());
            } else if record
                .plan
                .as_deref()
                .map(|value| !value.eq_ignore_ascii_case("free"))
                .unwrap_or(false)
            {
                record.status = Some("active".to_string());
            }
        }
    }

    record.last_checked_at = Some(utc_now_string());

    state.save_license(&record).map_err(|err| err.to_string())?;

    license_status_internal(&state, Some(record))
}

#[tauri::command]
pub async fn license_remove(state: State<'_, AppState>) -> Result<LicenseStatusResponse, String> {
    state.clear_license().map_err(|err| err.to_string())?;
    license_status_internal(&state, None)
}

fn license_status_internal(
    state: &AppState,
    record: Option<LicenseRecord>,
) -> Result<LicenseStatusResponse, String> {
    let completed = state
        .completed_download_count()
        .map_err(|err| err.to_string())? as u32;

    let mut plan = "free".to_string();
    let mut status = "free".to_string();
    let mut token_present = false;
    let mut expires_at = None;
    let mut last_checked_at = None;
    let mut device_count = None;
    let mut device_limit = None;
    let mut email = None;

    if let Some(record) = record {
        if let Some(plan_value) = record.plan {
            plan = plan_value;
        }
        if let Some(status_value) = record.status {
            status = status_value;
        } else if !plan.eq_ignore_ascii_case("free") {
            status = "active".to_string();
        }
        token_present = record.token.is_some();
        expires_at = record.expires_at;
        last_checked_at = record.last_checked_at;
        device_count = record.device_count.map(|value| value.max(0) as u32);
        device_limit = record.device_limit.map(|value| value.max(0) as u32);
        email = record.email;
    }

    let is_free_plan = plan.eq_ignore_ascii_case("free") || status.eq_ignore_ascii_case("free");
    let quota_limit = if is_free_plan {
        Some(FREE_PLAN_QUOTA)
    } else {
        None
    };

    let quota_remaining = quota_limit.map(|limit| {
        let consumed = completed.min(limit);
        limit.saturating_sub(consumed)
    });

    Ok(LicenseStatusResponse {
        status,
        plan,
        token_present,
        expires_at,
        last_checked_at,
        device_count,
        device_limit,
        email,
        quota_remaining,
        quota_limit,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryCreateFolderPayload {
    pub name: String,
    pub kind: String,
    pub path: String,
}

#[tauri::command]
pub async fn library_create_folder(
    state: State<'_, AppState>,
    payload: LibraryCreateFolderPayload,
) -> Result<LibraryFolder, String> {
    let _guard = LIBRARY_WRITE.lock().await;
    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Nom du dossier requis".into());
    }

    let kind = match payload.kind.to_ascii_lowercase().as_str() {
        "audio" => "audio",
        "video" => "video",
        "mixed" => "mixed",
        _ => return Err("Type de dossier invalide".into()),
    };

    let raw_path = payload.path.trim();
    if raw_path.is_empty() {
        return Err("Chemin de dossier requis".into());
    }

    let path_buf = safe_local_path(raw_path)?;
    if path_buf.as_os_str().is_empty() {
        return Err("Chemin de dossier invalide".into());
    }

    if let Err(error) = fs::create_dir_all(&path_buf) {
        return Err(format!("CREATE_FOLDER_FAILED: {}", error));
    }

    let canonical = path_buf.canonicalize().unwrap_or_else(|_| path_buf.clone());
    let canonical_str = canonical.to_string_lossy().to_string();

    let existing = state
        .find_folder_by_path(&canonical_str)
        .map_err(|err| err.to_string())?;

    if let Some(mut record) = existing {
        let mut updated = false;
        if record.name != name {
            record.name = name.to_string();
            updated = true;
        }
        if record.kind != kind {
            record.kind = kind.to_string();
            updated = true;
        }
        if updated {
            record.updated_at = utc_now_string();
            state
                .upsert_folder(&record)
                .map_err(|err| err.to_string())?;
        }
        return Ok(LibraryFolder {
            id: record.id,
            name: record.name,
            kind: record.kind,
            path: record.path,
            created_at: record.created_at,
            updated_at: record.updated_at,
        });
    }

    let now = utc_now_string();
    let record = FolderRecord {
        id: Uuid::new_v4().to_string(),
        name: name.to_string(),
        kind: kind.to_string(),
        path: canonical_str,
        created_at: now.clone(),
        updated_at: now,
    };

    state
        .upsert_folder(&record)
        .map_err(|err| err.to_string())?;

    Ok(LibraryFolder {
        id: record.id,
        name: record.name,
        kind: record.kind,
        path: record.path,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryUpdateFolderPayload {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
}

#[tauri::command]
pub async fn library_update_folder(
    state: State<'_, AppState>,
    payload: LibraryUpdateFolderPayload,
) -> Result<LibraryFolder, String> {
    let _guard = LIBRARY_WRITE.lock().await;
    let mut record = state
        .get_folder(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "Dossier introuvable".to_string())?;

    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Nom du dossier requis".into());
    }

    let kind = match payload.kind.to_ascii_lowercase().as_str() {
        "audio" => "audio",
        "video" => "video",
        "mixed" => "mixed",
        _ => return Err("Type de dossier invalide".into()),
    };

    let candidate_path = payload.path.trim();
    if candidate_path.is_empty() {
        return Err("Chemin de dossier requis".into());
    }

    let path_buf = safe_local_path(candidate_path)?;
    if path_buf.as_os_str().is_empty() {
        return Err("Chemin de dossier invalide".into());
    }

    if let Err(error) = fs::create_dir_all(&path_buf) {
        return Err(format!("CREATE_FOLDER_FAILED: {}", error));
    }

    let canonical = path_buf.canonicalize().unwrap_or_else(|_| path_buf.clone());
    let canonical_str = canonical.to_string_lossy().to_string();

    if let Some(existing) = state
        .find_folder_by_path(&canonical_str)
        .map_err(|err| err.to_string())?
    {
        if existing.id != record.id {
            return Err("Un autre dossier utilise déjà ce chemin.".into());
        }
    }

    record.name = name.to_string();
    record.kind = kind.to_string();
    record.path = canonical_str;
    record.updated_at = utc_now_string();

    state
        .upsert_folder(&record)
        .map_err(|err| err.to_string())?;

    Ok(LibraryFolder {
        id: record.id,
        name: record.name,
        kind: record.kind,
        path: record.path,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

#[derive(Debug, Deserialize)]
pub struct LibraryDeleteFolderPayload {
    pub id: String,
}

#[tauri::command]
pub async fn library_delete_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: LibraryDeleteFolderPayload,
) -> Result<CommandStatus, String> {
    // This is an index operation. Never remove the user's directory or its contents.
    let _guard = LIBRARY_WRITE.lock().await;
    let updated_jobs = state
        .delete_folder(&payload.id)
        .map_err(|err| err.to_string())?;
    emit_job_batch(&app, updated_jobs, false);

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct DownloadSetPlaylistPayload {
    pub id: Option<String>,
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PlaylistAssociationResponse {
    #[serde(rename = "playlistId")]
    pub playlist_id: Option<String>,
    #[serde(rename = "playlistName")]
    pub playlist_name: Option<String>,
}

#[tauri::command]
pub async fn downloads_set_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: DownloadSetPlaylistPayload,
) -> Result<PlaylistAssociationResponse, String> {
    let guard = LIBRARY_WRITE.lock().await;
    let ids = match payload.id {
        Some(id) if payload.ids.is_empty() => vec![id],
        Some(_) => return Err("Invalid selection".into()),
        None => payload.ids,
    };
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let (playlist_name, changed) = state
            .assign_playlist(ids, payload.playlist_id.as_deref())
            .map_err(|err| err.to_string())?;
        emit_job_batch(&app, changed, false);
        Ok(PlaylistAssociationResponse {
            playlist_id: payload.playlist_id,
            playlist_name,
        })
    })
    .await
    .map_err(|err| err.to_string())?
}

#[derive(Debug, Deserialize)]
pub struct DownloadSetFolderPayload {
    pub id: String,
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    pub path: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FolderAssociationResponse {
    #[serde(rename = "folderId")]
    pub folder_id: Option<String>,
    #[serde(rename = "folderName")]
    pub folder_name: Option<String>,
    #[serde(rename = "folderPath")]
    pub folder_path: Option<String>,
    #[serde(rename = "folderKind")]
    pub folder_kind: Option<String>,
    #[serde(rename = "folderCreatedAt")]
    pub folder_created_at: Option<String>,
    #[serde(rename = "folderUpdatedAt")]
    pub folder_updated_at: Option<String>,
    #[serde(rename = "resolvedPath")]
    pub resolved_path: Option<String>,
}

#[tauri::command]
pub async fn downloads_set_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: DownloadSetFolderPayload,
) -> Result<FolderAssociationResponse, String> {
    let _guard = LIBRARY_WRITE.lock().await;
    let job_id = payload.id.clone();
    // File paths supplied by the webview are hints, never authorities for file moves.
    let provided_path = state
        .cached_media_path(&job_id)
        .map_err(|e| e.to_string())?;
    let provided_kind =
        payload
            .kind
            .as_ref()
            .and_then(|value| match value.trim().to_ascii_lowercase().as_str() {
                "audio" => Some(TargetKind::Audio),
                "video" => Some(TargetKind::Video),
                _ => None,
            });
    let current_job = state.get_job(&job_id);
    let queue_job_exists = current_job.is_some();

    let db_info = if queue_job_exists {
        None
    } else {
        state
            .download_path_and_kind(&job_id)
            .map_err(|err| err.to_string())?
    };

    let mut effective_target = current_job.as_ref().map(|job| job.target.clone());
    if effective_target.is_none() {
        if let Some((_path, kind)) = db_info.as_ref() {
            effective_target = Some(kind.clone());
        }
    }

    if effective_target.is_none() {
        if let Some(kind) = provided_kind.clone() {
            effective_target = Some(kind);
        }
    }

    let mut existing_path = current_job
        .as_ref()
        .and_then(|job| job.path.clone())
        .or_else(|| db_info.as_ref().and_then(|(path, _)| path.clone()));
    if existing_path.is_none() {
        existing_path = provided_path.clone();
    }
    if effective_target.is_none() {
        if let Some(ref path_str) = existing_path {
            let candidate_path = PathBuf::from(path_str);
            if let Some(kind) = infer_kind_from_path(&candidate_path) {
                effective_target = Some(kind);
            }
        }
    }

    if let Some(ref path) = existing_path {
        checked_media_path(&state, Path::new(path))?;
        if let Some(requested) = payload.path.as_deref() {
            if safe_local_path(requested)? != safe_local_path(path)? {
                return Err("Media path changed".into());
            }
        }
    }
    let folder_record = if let Some(ref folder_id) = payload.folder_id {
        Some(
            state
                .get_folder(folder_id)
                .map_err(|err| err.to_string())?
                .ok_or_else(|| "Dossier introuvable".to_string())?,
        )
    } else {
        None
    };

    let mut resolved_path = existing_path.clone();
    if let Some(old) = existing_path.as_deref() {
        let source = safe_local_path(old)?;
        let destination = match &folder_record {
            Some(folder) => safe_local_path(&folder.path)?,
            None => {
                let kind = effective_target
                    .as_ref()
                    .map(TargetKind::as_str)
                    .unwrap_or("audio");
                configured_scan_dirs(&state)
                    .into_iter()
                    .find_map(|(dir, k)| (k == kind).then_some(dir))
                    .unwrap_or_else(|| media::default_output_dir(kind))
            }
        };
        let moved = relocate_media_file(&source, &destination).await?;
        resolved_path = Some(normalize_path(&moved));
    }
    match state.associate_media(&job_id, folder_record.as_ref(), resolved_path.as_deref()) {
        Ok(Some(job)) => emit_job_event(&app, &job),
        Ok(None) => (),
        Err(err) => {
            if let (Some(before), Some(after)) =
                (existing_path.as_deref(), resolved_path.as_deref())
            {
                if normalize_path_str(before) != normalize_path_str(after) {
                    crate::path_utils::move_no_replace(Path::new(after), Path::new(before))
                        .await
                        .map_err(|_| format!("Le média reste dans {after}"))?;
                }
            }
            return Err(err.to_string());
        }
    }
    if let Some(path) = &resolved_path {
        allow_local_path(&app, path);
    }

    Ok(FolderAssociationResponse {
        folder_id: folder_record.as_ref().map(|folder| folder.id.clone()),
        folder_name: folder_record.as_ref().map(|folder| folder.name.clone()),
        folder_path: folder_record.as_ref().map(|folder| folder.path.clone()),
        folder_kind: folder_record.as_ref().map(|folder| folder.kind.clone()),
        folder_created_at: folder_record
            .as_ref()
            .map(|folder| folder.created_at.clone()),
        folder_updated_at: folder_record
            .as_ref()
            .map(|folder| folder.updated_at.clone()),
        resolved_path,
    })
}

#[derive(Debug, Deserialize)]
pub struct ConvertPreparePayload {
    pub path: String,
}

#[tauri::command]
pub async fn convert_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ConvertPreparePayload,
) -> Result<media::ConversionPreparation, String> {
    let (path, _lease) = crate::dropped::conversion_source(&app, &state, Path::new(&payload.path))?;
    if !path.is_file() {
        return Err("Fichier introuvable".into());
    }
    media::prepare_conversion(&app, path.as_path())
        .await
        .map_err(|err| err.to_string())
}

#[derive(Debug, Serialize)]
pub struct ConvertEnqueueResponse {
    #[serde(rename = "jobId")]
    pub job_id: String,
}

#[tauri::command]
pub async fn convert_enqueue(
    app: AppHandle,
    state: State<'_, AppState>,
    plan: ConversionPlan,
) -> Result<ConvertEnqueueResponse, String> {
    let (source_path, dropped) =
        crate::dropped::conversion_source(&app, &state, Path::new(&plan.source_path))?;
    if dropped.is_some() {
        crate::dropped::check_destination(&state, &plan)?;
    }
    if !source_path.is_file() {
        return Err("Fichier source introuvable".into());
    }

    let preparation = media::prepare_conversion(&app, source_path.as_path())
        .await
        .map_err(|err| err.to_string())?;

    let mut selection = crate::conversion::validate_plan(&plan, &preparation)?;
    selection.dropped = dropped;
    let job_id = Uuid::new_v4().to_string();
    let desired_path =
        render_conversion_output(&plan, &preparation.meta, &job_id, source_path.as_path())
            .map_err(|err| err.to_string())?;

    let desired_path = safe_local_path(&desired_path.to_string_lossy())?;
    if infer_kind_from_path(&desired_path).is_none()
        || desired_path.is_symlink()
        || desired_path
            .canonicalize()
            .ok()
            .is_some_and(|p| Some(p) == source_path.canonicalize().ok())
    {
        return Err("Destination de conversion invalide".into());
    }
    let params_json = serde_json::to_string(&plan).map_err(|err| err.to_string())?;

    let mut job = ConversionJob::new(
        job_id.clone(),
        source_path.display().to_string(),
        desired_path.display().to_string(),
        params_json,
        preparation.meta.kind.clone(),
        plan.target.container.clone(),
        plan.out.overwrite,
    );

    job.duration_sec = preparation.meta.duration_sec;
    job.stage = Some("queued".into());

    state
        .enqueue_conversion(job.clone())
        .map_err(|err| err.to_string())?;

    emit_conversion_event(&app, &job);
    spawn_conversion_worker(app.clone(), job_id.clone(), selection);

    Ok(ConvertEnqueueResponse { job_id })
}

#[derive(Debug, Deserialize)]
pub struct ConvertControlPayload {
    #[serde(rename = "jobId")]
    pub job_id: String,
    pub cmd: String,
}

#[tauri::command]
pub async fn convert_control(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ConvertControlPayload,
) -> Result<CommandStatus, String> {
    match payload.cmd.as_str() {
        "cancel" => {
            let updated = state
                .update_conversion_status(&payload.job_id, ConversionStatus::Canceled)
                .map_err(|err| err.to_string())?;
            if let Some(job) = updated {
                emit_conversion_event(&app, &job);
            } else {
                return Err("Conversion introuvable".into());
            }
        }
        "pause" | "resume" => {
            return Err("Commande non prise en charge".into());
        }
        other => {
            return Err(format!("Commande inconnue: {}", other));
        }
    }

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct ConvertRemovePayload {
    #[serde(rename = "jobId")]
    pub job_id: String,
}

#[tauri::command]
pub async fn convert_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ConvertRemovePayload,
) -> Result<CommandStatus, String> {
    let removed = state
        .remove_conversion(&payload.job_id)
        .map_err(|err| err.to_string())?;
    if let Some(job) = removed {
        emit_conversion_removed(&app, &job);
        Ok(CommandStatus { ok: true })
    } else {
        Err("Conversion introuvable".into())
    }
}

#[tauri::command]
pub fn convert_list(state: State<'_, AppState>) -> Vec<ConversionJob> {
    state.conversions_snapshot()
}

fn render_conversion_output(
    plan: &ConversionPlan,
    meta: &media::ProbeMeta,
    job_id: &str,
    source_path: &Path,
) -> Result<PathBuf, anyhow::Error> {
    let container = plan.target.container.trim();
    if container.is_empty() {
        return Err(anyhow!("Format cible manquant"));
    }
    let extension = container.to_lowercase();

    let raw_title = meta
        .title
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            source_path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "Sans titre".into());

    let raw_artist = meta
        .artist
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "".into());

    let mut template = plan.out.template.clone();
    if template.trim().is_empty() {
        template = "%(title)s [conv-%(fmt)s].%(ext)s".into();
    }

    let sanitized_title = sanitize(raw_title);
    let sanitized_artist = sanitize(raw_artist);
    let sanitized_id = sanitize(job_id);
    let sanitized_container = sanitize(container);

    let mut filename = template
        .replace("%(title)s", sanitized_title.trim())
        .replace("%(uploader)s", sanitized_artist.trim())
        .replace("%(id)s", sanitized_id.trim())
        .replace("%(container)s", sanitized_container.trim())
        .replace("%(fmt)s", sanitized_container.trim())
        .replace("%(ext)s", extension.as_str());

    filename = filename.trim().trim_matches('.').to_string();

    if !Path::new(&filename)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(OsStr::new(&extension)))
    {
        if !filename.is_empty() {
            filename.push('.');
            filename.push_str(&extension);
        } else {
            filename = format!("{}.{}", sanitized_id, extension);
        }
    }

    let sanitized_name = {
        let cleaned = sanitize(filename);
        if cleaned.is_empty() {
            format!("{}.{}", sanitized_id, extension)
        } else {
            cleaned
        }
    };

    let mut dir = PathBuf::from(plan.out.dir.trim());
    if dir.as_os_str().is_empty() {
        dir = media::default_output_dir(if meta.kind == "video" {
            "video"
        } else {
            "audio"
        });
    }

    Ok(dir.join(sanitized_name))
}

#[tauri::command]
pub async fn shell_open_path(
    state: State<'_, AppState>,
    path: String,
) -> Result<CommandStatus, String> {
    let target = safe_local_path(&path)?;
    if !target.is_dir() {
        checked_media_path(&state, &target)?;
    }
    open::that_detached(&target).map_err(|err| err.to_string())?;
    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Deserialize)]
pub struct LibraryRemovePayload {
    pub ids: Vec<String>,
    #[serde(default)]
    pub paths: Option<HashMap<String, String>>,
    #[serde(rename = "deleteFiles")]
    #[serde(default)]
    pub delete_files: Option<bool>,
}

/// Only a finished, Kava-created file may be detached. Imported media retain
/// their original and use the normal, explicitly confirmed library actions.
pub(crate) fn removable_copy_path(state: &AppState, id: &str) -> Result<String, String> {
    let _link = crate::online::by_id(state, id)?;
    let Some(path) = state
        .db()
        .removable_download(id)
        .map_err(|e| e.to_string())?
    else {
        return Err("Cette copie est un import. Utilisez le menu du fichier d’origine.".into());
    };
    Ok(path)
}

/// Check the entire selection again just before handing it to the shell.
/// A file replaced since indexing must not be recycled under the old title.
fn recycle_unchanged(files: Vec<(PathBuf, crate::db::FileSnapshot)>) -> Result<(), String> {
    let mut paths = HashSet::with_capacity(files.len());
    for (file, snapshot) in files {
        let valid = file
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file() && snapshot.matches(&meta));
        if !valid {
            return Err("Le fichier a changé. Vérifiez la sélection dans la bibliothèque.".into());
        }
        paths.insert(file);
    }
    crate::recycle::move_to_trash(paths.into_iter().collect())
        .map_err(|e| format!("DELETE_FAILED: {e}"))
}

#[tauri::command]
pub async fn online_drop_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    expected_path: String,
) -> Result<(), String> {
    let _guard = LIBRARY_WRITE.lock().await;
    let path = removable_copy_path(&state, &id)?;
    let registered = safe_local_path(&path)?;
    if registered != safe_local_path(&expected_path)?
        || infer_kind_from_path(&registered).is_none()
        || !state
            .library_items()
            .map_err(|e| e.to_string())?
            .iter()
            .any(|m| m.id == id && m.path.as_deref() == Some(path.as_str()))
    {
        return Err("La copie a changé. Actualisez la bibliothèque.".into());
    }
    if registered.try_exists().map_err(|e| e.to_string())? {
        let verified = checked_media_path(&state, &registered)?;
        let resolved = verified.canonicalize().map_err(|e| e.to_string())?;
        if !normalize_path(&resolved).eq_ignore_ascii_case(&normalize_path(&registered)) {
            return Err("Fichier non reconnu.".into());
        }
        let snapshot = state
            .db()
            .selected_media_files(&HashSet::from([id.clone()]))
            .map_err(|e| e.to_string())?
            .pop()
            .filter(|row| row.path.as_deref() == Some(path.as_str()))
            .ok_or("La copie a changé. Actualisez la bibliothèque.")?
            .snapshot;
        tokio::task::spawn_blocking(move || recycle_unchanged(vec![(registered, snapshot)]))
            .await
            .map_err(|e| e.to_string())??;
    }
    if let Some(job) = state
        .detach_offline_copy(&id, &path)
        .map_err(|e| e.to_string())?
    {
        crate::worker::emit_job_removed(&app, &job);
    }
    let _ = app.emit("kava-library-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn library_remove_items(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: LibraryRemovePayload,
) -> Result<CommandStatus, String> {
    let _guard = LIBRARY_WRITE.lock().await;
    if payload.ids.is_empty() {
        return Ok(CommandStatus { ok: true });
    }

    let delete_files = payload.delete_files.unwrap_or(false);
    let ids: HashSet<_> = payload.ids.into_iter().collect();
    let mut paths = Vec::new();
    let mut files = Vec::new();
    // Use the current database path, and require it to match the confirmation.
    // Normalized registered paths avoid re-reading every folder for each item.
    for crate::db::IndexedFile { id, path, snapshot } in state
        .db()
        .selected_media_files(&ids)
        .map_err(|e| e.to_string())?
    {
        let Some(path) = path else {
            if delete_files && crate::online::by_id(&state, &id).is_err() {
                return Err("Media path changed".into());
            }
            continue;
        };
        let media_path = safe_local_path(&path)?;
        if delete_files {
            let expected = payload
                .paths
                .as_ref()
                .and_then(|p| p.get(&id))
                .ok_or("Media path changed")?;
            if safe_local_path(expected)? != media_path {
                return Err("Media path changed".into());
            }
            if media_path.try_exists().map_err(|e| e.to_string())? {
                if infer_kind_from_path(&media_path).is_none()
                    || !media_path.is_file()
                    || media_path.is_symlink()
                {
                    return Err("Fichier multimédia invalide".into());
                }
                let absolute = media_path.canonicalize().map_err(|e| e.to_string())?;
                if !normalize_path(&absolute).eq_ignore_ascii_case(&normalize_path(&media_path)) {
                    checked_media_path(&state, &media_path)?;
                }
                files.push((media_path.clone(), snapshot));
            }
        }
        paths.push(normalize_path(&media_path));
    }

    if !files.is_empty() {
        tauri::async_runtime::spawn_blocking(move || recycle_unchanged(files))
            .await
            .map_err(|e| e.to_string())??;
    }
    let _lists = state.lock_playlists();
    let mut playlists = state.playlists().map_err(|err| err.to_string())?;
    let now = utc_now_string();
    playlists.retain_mut(|playlist| {
        let before = playlist.item_ids.len();
        playlist.item_ids.retain(|value| !ids.contains(value));
        if playlist.item_ids.len() == before {
            return false;
        }
        playlist.updated_at.clone_from(&now);
        true
    });
    let removed = state
        .remove_library_media(&ids, &paths, &playlists)
        .map_err(|e| e.to_string())?;
    emit_job_batch(&app, removed, true);

    Ok(CommandStatus { ok: true })
}

#[tauri::command]
pub async fn library_edit_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: PlaylistEdit,
) -> Result<PlaylistReceipt, String> {
    let state = state.inner().clone();
    let guard = LIBRARY_WRITE.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let (receipt, changed) = state
            .edit_playlist(payload)
            .map_err(|err| err.to_string())?;
        emit_job_batch(&app, changed, false);
        Ok(receipt)
    })
    .await
    .map_err(|err| err.to_string())?
}

// Named pipe and process calls are synchronous on Windows. Never run them on
// a Tauri async worker needed by active downloads or video stream reads.
async fn player_call(
    state: State<'_, AppState>,
    op: impl FnOnce(&AppState) -> Result<PlayerSnapshot, String> + Send + 'static,
) -> Result<PlayerSnapshot, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || op(&state))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn player_load(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: PlayerLoadPayload,
) -> Result<PlayerSnapshot, String> {
    player_call(state, move |state| {
        let path = normalize_path(&crate::dropped::playback_path(
            &app,
            state,
            Path::new(&payload.path),
        )?);
        let kind = MediaKind::from(payload.kind.as_str());
        if payload.start_ms > 31_536_000_000 {
            return Err("Position invalide".into());
        }
        state
            .player()
            .load(&app, &path, kind, payload.start_ms, payload.gain_db)
            .map_err(|err| err.to_string())
    })
    .await
}

#[tauri::command]
pub async fn player_play(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    player_call(state, |s| s.player().play().map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn player_pause(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    player_call(state, |s| s.player().pause().map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn player_stop(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    player_call(state, |s| s.player().stop().map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn player_seek(
    state: State<'_, AppState>,
    payload: PlayerSeekPayload,
) -> Result<PlayerSnapshot, String> {
    player_call(state, move |s| {
        s.player()
            .seek(payload.position_ms)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn player_set_volume(
    state: State<'_, AppState>,
    payload: PlayerVolumePayload,
) -> Result<PlayerSnapshot, String> {
    player_call(state, move |s| {
        s.player()
            .set_volume(payload.volume)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn player_state(state: State<'_, AppState>) -> Result<PlayerSnapshot, String> {
    player_call(state, |s| Ok(s.player().snapshot())).await
}

#[tauri::command]
pub async fn remove_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: RemoveJobPayload,
) -> Result<CommandStatus, String> {
    let removed = state
        .remove_job(&payload.id)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "job not found".to_string())?;

    // TODO: delete file from disk when delete_file is true
    let _delete_file = payload.delete_file.unwrap_or(false);

    emit_job_removed(&app, &removed);

    Ok(CommandStatus { ok: true })
}

#[derive(Debug, Serialize)]
pub struct DiagnosticsInfo {
    pub app_version: String,
    pub tauri_version: String,
    pub os: String,
    pub yt_dlp: String,
    pub ffmpeg: String,
    pub ffprobe: String,
    pub mpv: String,
}

// Settings already queries runtime health. Reading the three version labels
// separately must not launch the same tools a second time.
#[derive(Serialize)]
pub struct SystemInfo {
    app_version: &'static str,
    tauri_version: &'static str,
    os: String,
}

#[tauri::command]
pub fn system_info() -> SystemInfo {
    SystemInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        tauri_version: tauri::VERSION,
        os: format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH),
    }
}

#[tauri::command]
pub async fn diagnostics_get(app: tauri::AppHandle) -> DiagnosticsInfo {
    let snapshot = crate::diagnostics::collect(&app).await;
    DiagnosticsInfo {
        app_version: snapshot.app_version,
        tauri_version: snapshot.tauri_version,
        os: format!("{}/{}", snapshot.os, snapshot.arch),
        yt_dlp: format_status(&snapshot.yt_dlp),
        ffmpeg: format_status(&snapshot.ffmpeg),
        ffprobe: format_status(&snapshot.ffprobe),
        mpv: format_status(&snapshot.mpv),
    }
}

fn format_status(status: &BinaryStatus) -> String {
    if !status.present {
        return "absent".into();
    }
    match (&status.version, &status.path) {
        (Some(version), Some(path)) => format!("present ({}) - {}", version, path),
        (None, Some(path)) => format!("present - {}", path),
        _ => "present".into(),
    }
}

#[derive(Debug, Serialize)]
pub struct QueueSnapshot {
    pub jobs: Vec<DownloadJob>,
}

#[tauri::command]
pub fn get_queue_snapshot(state: State<'_, AppState>) -> QueueSnapshot {
    QueueSnapshot {
        jobs: state.queue_snapshot(),
    }
}

fn map_meta(url: &str, value: &Value) -> Option<MediaMeta> {
    let id = media::html5::single_id(value)?;
    let title = value.get("title")?.as_str()?.to_string();
    let uploader = value
        .get("uploader")
        .and_then(Value::as_str)
        .unwrap_or("Inconnu")
        .to_string();
    let license_label = value
        .get("license")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let thumb_url = media::preferred_thumbnail(value);
    let source_raw = value
        .get("extractor")
        .or_else(|| value.get("extractor_key"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let source = infer_source_from_url(url)
        .unwrap_or_else(|| normalize_source(source_raw))
        .to_string();
    let duration_sec = value
        .get("duration")
        .and_then(Value::as_f64)
        .map(|d| d as u64);
    let formats = if media::html5::is_key(&id) {
        media::html5::formats(value)
    } else {
        parse_formats(value)
    };
    let webpage_url = value
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(url)
        .to_string();

    Some(MediaMeta {
        id,
        source,
        title,
        uploader,
        duration_sec,
        license_label,
        thumb_url,
        formats,
        webpage_url,
    })
}

fn map_playlist_meta(url: &str, details: &PlaylistDetails) -> MediaMeta {
    let source = details.source.clone();
    let duration_sec = details
        .entries
        .iter()
        .filter_map(|entry| entry.duration_sec)
        .fold(0u64, u64::saturating_add);
    let uploader = details
        .uploader
        .clone()
        .or_else(|| {
            details
                .entries
                .iter()
                .find_map(|entry| entry.uploader.clone())
        })
        .unwrap_or_else(|| "Inconnu".into());
    let thumb_url = details.thumb_url.clone().or_else(|| {
        details
            .entries
            .first()
            .and_then(|entry| entry.thumb_url.clone())
    });

    MediaMeta {
        id: details.id.clone(),
        source,
        title: details.title.clone(),
        uploader,
        duration_sec: if duration_sec > 0 {
            Some(duration_sec)
        } else {
            None
        },
        license_label: None,
        thumb_url,
        formats: Vec::new(),
        webpage_url: url.to_string(),
    }
}

fn map_playlist_details(details: PlaylistDetails) -> PlaylistInfo {
    let PlaylistDetails {
        id,
        title,
        source,
        uploader,
        thumb_url,
        entries,
    } = details;

    let entries: Vec<PlaylistEntryInfo> = entries
        .into_iter()
        .map(|entry| PlaylistEntryInfo {
            id: entry.id,
            formats: entry.formats,
            audio_issue: entry.audio_issue,
            title: entry.title,
            url: entry.url,
            duration_sec: entry.duration_sec,
            uploader: entry.uploader,
            thumb_url: entry.thumb_url,
            index: entry.index,
        })
        .collect();

    PlaylistInfo {
        id,
        title,
        source,
        count: entries.len(),
        entries,
        uploader,
        thumb_url,
    }
}

pub(crate) fn parse_formats(value: &Value) -> Vec<MediaFormat> {
    let Some(items) = value.get("formats").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut seen = HashSet::new();
    let mut result = Vec::new();

    for entry in items {
        let Some(format_id) = entry.get("format_id").and_then(Value::as_str) else {
            continue;
        };
        let format_id = format_id.to_string();
        if !seen.insert(format_id.clone()) {
            continue;
        }

        let ext = entry
            .get("ext")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let container_ext = entry
            .get("container")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let vcodec = normalize_codec(entry.get("vcodec"));
        let acodec = normalize_codec(entry.get("acodec"));
        let format_note = entry
            .get("format_note")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let dynamic_range = entry
            .get("dynamic_range")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let language = entry
            .get("language")
            .or_else(|| entry.get("audio_language"))
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let protocol = entry
            .get("protocol")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());

        let width = entry.get("width").and_then(value_to_u32);
        let height = entry.get("height").and_then(value_to_u32);
        let fps = entry.get("fps").and_then(value_to_f64);
        let tbr = entry.get("tbr").and_then(value_to_f64);
        let abr = entry
            .get("abr")
            .or_else(|| entry.get("audio_bitrate"))
            .and_then(value_to_f64);
        let vbr = entry.get("vbr").and_then(value_to_f64);
        let filesize = entry.get("filesize").and_then(value_to_u64);
        let filesize_approx = entry
            .get("filesize_approx")
            .or_else(|| entry.get("filesizeApprox"))
            .and_then(value_to_u64);
        let audio_channels = entry
            .get("audio_channels")
            .or_else(|| entry.get("channels"))
            .and_then(value_to_u32);
        let is_drm = ["has_drm", "is_drm", "drm"]
            .iter()
            .any(|key| entry.get(key).and_then(Value::as_bool) == Some(true));
        let mut format = MediaFormat {
            format_id,
            kind: MediaFormatKind::Other,
            ext,
            acodec,
            vcodec,
            width,
            height,
            fps,
            tbr,
            abr,
            vbr,
            filesize,
            filesize_approx,
            format_note,
            dynamic_range,
            language,
            protocol,
            audio_channels,
            is_drm,
            container_ext,
        };
        format.kind = classify_format(&format, entry);
        result.push(format);
    }

    result
}

fn normalize_codec(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
        .map(|s| s.to_string())
}

// yt-dlp uses the literal "none" for an absent stream. Missing codec
// metadata means unknown. X, for example, returns audio-only HLS variants
// with abr but no acodec, and direct MP4s with dimensions but neither codec.
fn classify_format(format: &MediaFormat, raw: &Value) -> MediaFormatKind {
    use MediaFormatKind::{Audio, Other, Progressive, Subtitle, Video};
    let ext = format
        .ext
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let note = format
        .format_note
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(
        ext.as_str(),
        "srt"
            | "vtt"
            | "ttml"
            | "tt"
            | "ass"
            | "ssa"
            | "lrc"
            | "json"
            | "dfxp"
            | "xml"
            | "scc"
            | "sbv"
    ) || ["subtitle", "subrip", "captions"]
        .iter()
        .any(|tag| note.contains(tag))
    {
        return Subtitle;
    }
    if matches!(
        ext.as_str(),
        "mhtml" | "html" | "jpg" | "jpeg" | "png" | "webp" | "avif"
    ) || format.vcodec.as_deref() == Some("images")
        || note.contains("storyboard")
    {
        return Other;
    }

    let absent = |key: &str| {
        raw.get(key)
            .and_then(Value::as_str)
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("none"))
    };
    let no_video = absent("vcodec");
    let no_audio = absent("acodec");
    let has_size = format.width.unwrap_or(0) > 0 || format.height.unwrap_or(0) > 0;
    let video_file = matches!(
        ext.as_str(),
        "mp4" | "m4v" | "mov" | "webm" | "mkv" | "flv" | "avi" | "ts" | "3gp"
    );
    let audio_file = matches!(
        ext.as_str(),
        "mp3"
            | "m4a"
            | "aac"
            | "ogg"
            | "oga"
            | "flac"
            | "opus"
            | "wav"
            | "weba"
            | "mka"
            | "alac"
            | "wma"
            | "aiff"
    );
    let video =
        !no_video && (format.vcodec.is_some() || has_size || format.vbr.is_some_and(|v| v > 0.0));
    let audio = !no_audio
        && (format.acodec.is_some()
            || format.abr.is_some_and(|v| v > 0.0)
            || format.audio_channels.unwrap_or(0) > 0
            || raw
                .get("asr")
                .and_then(value_to_f64)
                .is_some_and(|v| v > 0.0)
            || audio_file
            || note.contains("audio only")
            || (no_video && video_file));
    if !video && audio {
        return Audio;
    }
    if no_video {
        return Other;
    }
    if video && audio {
        return Progressive;
    }
    // Do not add a second soundtrack to a direct file with unknown codecs.
    // The UI does not promise an audio track when its metadata is missing.
    let direct = matches!(format.protocol.as_deref(), Some("http" | "https"));
    if video_file && (direct || (has_size && format.vcodec.is_none() && format.protocol.is_none()))
    {
        return if no_audio || note.contains("video only") {
            Video
        } else {
            Progressive
        };
    }
    if video {
        Video
    } else {
        Other
    }
}

fn value_to_u32(value: &Value) -> Option<u32> {
    if let Some(u) = value.as_u64() {
        return Some(u.min(u32::MAX as u64) as u32);
    }
    if let Some(i) = value.as_i64() {
        if i >= 0 {
            return Some((i as u64).min(u32::MAX as u64) as u32);
        }
    }
    None
}

fn value_to_u64(value: &Value) -> Option<u64> {
    if let Some(u) = value.as_u64() {
        return Some(u);
    }
    if let Some(i) = value.as_i64() {
        if i >= 0 {
            return Some(i as u64);
        }
    }
    value.as_f64().and_then(|f| {
        if f.is_finite() && f >= 0.0 {
            Some(f as u64)
        } else {
            None
        }
    })
}

fn value_to_f64(value: &Value) -> Option<f64> {
    if let Some(f) = value.as_f64() {
        return Some(f);
    }
    if let Some(i) = value.as_i64() {
        return Some(i as f64);
    }
    value.as_str().and_then(|s| s.parse::<f64>().ok())
}
