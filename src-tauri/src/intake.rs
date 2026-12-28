//! Transfer preferences shared by the desktop and the extension. Only local IDs
//! cross the native messaging boundary, never paths or session material.
pub mod retry;
use crate::state::{AppState, AudioFormat, VideoFormat};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub height: Option<u32>,
    pub bitrate: Option<u16>,
    pub format: String,
    pub playlist_id: Option<String>,
    pub folder_id: Option<String>,
    pub fallback: String,
}

pub fn profiles(state: &AppState) -> Result<Vec<Profile>, String> {
    let json: Option<String> = state
        .db()
        .connection()
        .query_row(
            "SELECT value FROM library_options WHERE key='profiles'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    serde_json::from_str(json.as_deref().unwrap_or("[]")).map_err(|e| e.to_string())
}

fn save_profiles(state: &AppState, items: &[Profile]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    let mut labels = std::collections::HashSet::new();
    let lists = state.playlists().map_err(|e| e.to_string())?;
    let folders = state.folders().map_err(|e| e.to_string())?;
    if items.len() > 50 {
        return Err("Limite de 50 profils atteinte.".into());
    }
    for p in items {
        let format_ok = match p.kind.as_str() {
            "audio" => {
                p.height.is_none()
                    && (p.format == "original" || AudioFormat::from_str(&p.format).is_some())
                    && p.bitrate.is_none_or(|v| {
                        p.format == "mp3" && crate::media::MP3_BITRATES.contains(&v)
                    })
            }
            "video" => {
                p.bitrate.is_none()
                    && VideoFormat::from_str(&p.format).is_some()
                    && p.height.is_none_or(|v| (1..=16384).contains(&v))
            }
            _ => false,
        };
        if !format_ok
            || p.id.is_empty()
            || p.id.len() > 64
            || !p
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            || !ids.insert(&p.id)
            || p.name.trim().is_empty()
            || p.name.chars().count() > 60
            || p.name.chars().any(char::is_control)
            || !labels.insert(p.name.trim().to_lowercase())
            || !matches!(p.fallback.as_str(), "lower" | "nearest" | "strict")
        {
            return Err("Profil invalide. Vérifiez le nom, le format et la qualité.".into());
        }
        if p.playlist_id
            .as_ref()
            .is_some_and(|id| !lists.iter().any(|l| &l.id == id))
            || p.folder_id.as_ref().is_some_and(|id| {
                !folders
                    .iter()
                    .any(|f| &f.id == id && (f.kind == "mixed" || f.kind == p.kind))
            })
        {
            return Err("Choisissez une destination disponible pour ce format.".into());
        }
    }
    state
        .db()
        .connection()
        .execute(
            "INSERT OR REPLACE INTO library_options(key,value) VALUES('profiles',?1)",
            [serde_json::to_string(items).map_err(|e| e.to_string())?],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn intake_profiles(state: tauri::State<'_, AppState>) -> Result<Vec<Profile>, String> {
    profiles(&state)
}

#[tauri::command]
pub fn intake_save_profiles(
    state: tauri::State<'_, AppState>,
    items: Vec<Profile>,
) -> Result<(), String> {
    save_profiles(&state, &items)
}

pub fn space_required(known_bytes: u64, merging: bool) -> u64 {
    // One working copy, and a second one during assembly. Keep room for tags,
    // filesystem allocation and a small variance in the extractor's estimate.
    let working = if merging {
        known_bytes.saturating_mul(2)
    } else {
        known_bytes
    };
    working
        .saturating_add(known_bytes / 20)
        .saturating_add(8 * 1024 * 1024)
}

#[cfg(windows)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let existing = dir.ancestors().find(|p| p.is_dir())?;
    let wide: Vec<_> = existing.as_os_str().encode_wide().chain([0]).collect();
    let mut bytes = 0u64;
    // SAFETY: the buffer is NUL-terminated and lives for the duration of this call.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut bytes, null_mut(), null_mut()) };
    (ok != 0).then_some(bytes)
}
#[cfg(not(windows))]
pub fn free_space(_: &Path) -> Option<u64> {
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceReport {
    pub available: Option<u64>,
    pub required: u64,
}

pub fn destination(
    state: &AppState,
    kind: &str,
    id: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    if !matches!(kind, "audio" | "video") {
        return Err("Type de média inconnu.".into());
    }
    if let Some(id) = id {
        let folder = state
            .folders()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|f| f.id == id && (f.kind == kind || f.kind == "mixed"))
            .ok_or("Ce dossier a été retiré ou ne correspond pas au type de média.")?;
        return Ok(folder.path.into());
    }
    let prefs = state
        .preferences()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    Ok(if kind == "audio" {
        prefs.audio_dir
    } else {
        prefs.video_dir
    }
    .filter(|v| !v.trim().is_empty())
    .map(Into::into)
    .unwrap_or_else(|| crate::media::default_output_dir(kind)))
}

#[tauri::command]
pub async fn intake_space(
    state: tauri::State<'_, AppState>,
    kind: String,
    folder_id: Option<String>,
    bytes: u64,
    merging: bool,
) -> Result<SpaceReport, String> {
    let dir = destination(&state, &kind, folder_id.as_deref())?;
    let available = tokio::task::spawn_blocking(move || free_space(&dir))
        .await
        .map_err(|e| e.to_string())?;
    Ok(SpaceReport {
        available,
        required: space_required(bytes, merging),
    })
}

pub fn chosen_playlist(state: &AppState, job: &str) -> anyhow::Result<Option<String>> {
    Ok(state
        .db()
        .connection()
        .query_row(
            "SELECT playlist_id FROM transfer_destinations WHERE id=?1",
            [job],
            |r| r.get(0),
        )
        .optional()?)
}

pub fn finalize_playlist(
    state: &AppState,
    id: &str,
) -> anyhow::Result<Vec<crate::state::DownloadJob>> {
    let Some(target) = chosen_playlist(state, id)? else {
        return Ok(vec![]);
    };
    let changes = if state.playlists()?.iter().any(|p| p.id == target) {
        state.add_to_playlist(vec![id.to_owned()], &target)?
    } else {
        vec![]
    };
    state
        .db()
        .connection()
        .execute("DELETE FROM transfer_destinations WHERE id=?1", [id])?;
    Ok(changes)
}

use crate::commands::downloaded_playlist_id;
use crate::online::stable_url;
use rusqlite::params;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub playlist_id: String,
    pub url: String,
    pub order: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: String,
    pub url: Option<String>,
    pub video_id: Option<String>,
    pub part: Option<u32>,
}

pub(crate) type CollectionTrack = (Option<String>, Option<String>, Option<u32>);

#[cfg(test)]
pub fn remember_collection(
    state: &AppState,
    job: &str,
    raw: &str,
    entries: &[CollectionTrack],
) -> anyhow::Result<()> {
    let mut db = state.db().connection();
    let tx = db.transaction()?;
    write_collection(&tx, job, raw, entries)?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn write_collection(
    tx: &rusqlite::Transaction<'_>,
    job: &str,
    raw: &str,
    entries: &[CollectionTrack],
) -> anyhow::Result<()> {
    let stable = stable_url(raw).ok();
    {
        let mut put=tx.prepare("INSERT OR REPLACE INTO collection_entries(job_id,seq,page,source_video,part) VALUES(?1,?2,?3,?4,?5)")?;
        for (n, (video, url, part)) in entries.iter().enumerate() {
            let url = url
                .as_deref()
                .and_then(|u| stable_url(u).ok())
                .or_else(|| stable.clone());
            let part = if url == stable { *part } else { None };
            let video = video.as_deref().filter(|s| {
                s.len() <= 256 && !s.chars().any(char::is_control) && !s.contains("://")
            });
            put.execute(params![job, n as i64, url, video, part])?;
        }
    }
    Ok(())
}
pub fn collection_members(state: &AppState, job: &str) -> anyhow::Result<Vec<Member>> {
    let db = state.db().connection();
    let mut query=db.prepare("SELECT media_id,page,source_video,part FROM collection_entries WHERE job_id=?1 AND media_id IS NOT NULL ORDER BY seq")?;
    let rows = query.query_map([job], |r| {
        Ok(Member {
            id: r.get(0)?,
            url: r.get(1)?,
            video_id: r.get(2)?,
            part: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
pub fn collection_for(state: &AppState, raw: &str) -> anyhow::Result<Option<Collection>> {
    let Ok(url) = stable_url(raw) else {
        return Ok(None);
    };
    let id = downloaded_playlist_id(&url)?;
    let db = state.db().connection();
    let row=db.query_row("SELECT s.url,s.playlist_id,s.source_order FROM collection_sources s JOIN library_playlists p ON p.id=s.playlist_id WHERE s.source_id=?1",
        [&id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?))).optional()?;
    if let Some((url, playlist_id, order)) = row {
        return Ok(Some(Collection {
            url,
            playlist_id,
            order: serde_json::from_str(&order)?,
        }));
    }
    // Legacy downloaded lists used a deterministic source ID before this table existed.
    let order = db
        .query_row(
            "SELECT item_ids FROM library_playlists WHERE id=?1",
            [&id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    Ok(order.map(|value| Collection {
        url,
        playlist_id: id,
        order: serde_json::from_str(&value).unwrap_or_default(),
    }))
}

pub fn associate_collection(
    state: &AppState,
    playlist: &str,
    raw: &str,
    ids: &[String],
    job: Option<&str>,
    linked: bool,
) -> anyhow::Result<()> {
    let stable = stable_url(raw).ok();
    let mut order = if linked {
        collection_for(state, raw)?
            .filter(|c| c.playlist_id == playlist)
            .map(|c| c.order)
            .unwrap_or_default()
    } else {
        vec![]
    };
    let mut seen = order
        .iter()
        .cloned()
        .collect::<std::collections::HashSet<_>>();
    order.extend(ids.iter().filter(|id| seen.insert((*id).clone())).cloned());
    let mut db = state.db().connection();
    let tx = db.transaction()?;
    if let Some(job) = job {
        let mut update =
            tx.prepare("UPDATE collection_entries SET media_id=?3 WHERE job_id=?1 AND seq=?2")?;
        for (n, id) in ids.iter().enumerate() {
            update.execute(params![job, n as i64, id])?;
        }
    }
    if let Some(url) = stable.filter(|_| linked) {
        tx.execute("INSERT OR REPLACE INTO collection_sources(source_id,url,playlist_id,source_order) VALUES(?1,?2,?3,?4)",
            params![downloaded_playlist_id(&url)?,url,playlist,serde_json::to_string(&order)?])?;
    }
    tx.commit()?;
    Ok(())
}
#[tauri::command]
pub fn intake_members(
    state: tauri::State<'_, AppState>,
    job: String,
) -> Result<Vec<Member>, String> {
    collection_members(&state, &job).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn intake_collection(
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<Option<Collection>, String> {
    collection_for(&state, &url).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn intake_collections(state: tauri::State<'_, AppState>) -> Result<Vec<Collection>, String> {
    let db = state.db().connection();
    let mut query=db.prepare("SELECT s.url,s.playlist_id,s.source_order FROM collection_sources s JOIN library_playlists p ON p.id=s.playlist_id").map_err(|e|e.to_string())?;
    let rows = query
        .query_map([], |r| {
            Ok(Collection {
                url: r.get(0)?,
                playlist_id: r.get(1)?,
                order: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn intake_link_collection(
    state: tauri::State<'_, AppState>,
    url: String,
    playlist_id: String,
    ids: Vec<String>,
) -> Result<(), String> {
    let _guard = state.lock_playlists();
    let list = state
        .playlists()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|p| p.id == playlist_id)
        .ok_or("Playlist absente.")?;
    let members = list
        .item_ids
        .into_iter()
        .collect::<std::collections::HashSet<_>>();
    if ids.is_empty() || ids.len() > 10000 || ids.iter().any(|id| !members.contains(id)) {
        return Err("Sélection non classée.".into());
    }
    if collection_for(&state, &url)
        .map_err(|e| e.to_string())?
        .is_some_and(|c| c.playlist_id != playlist_id)
    {
        return Err("Cette source est déjà associée à une autre playlist.".into());
    }
    associate_collection(&state, &playlist_id, &stable_url(&url)?, &ids, None, true)
        .map_err(|e| e.to_string())
}

fn validate_feed(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Flux supérieur à 4 Mio.".into());
    }
    let content = String::from_utf8(bytes).map_err(|_| "Ce flux nécessite un encodage UTF-8.")?;
    let lower = content.to_ascii_lowercase();
    if lower.contains("<!doctype")
        || lower.contains("<!entity")
        || lower.contains("<?xml-stylesheet")
        || content.contains('\0')
    {
        return Err("Déclaration XML externe refusée.".into());
    }
    if !lower.contains("<rss") && !lower.contains("<feed") && !lower.contains("<rdf:rdf") {
        return Err("Flux RSS ou Atom introuvable. Essayez le mode chaîne.".into());
    }
    Ok(content)
}

/// XML is parsed as data on the client. No cookies, no external entities.
/// Pin each redirect independently and reject downgrades to plain HTTP.
#[tauri::command]
pub async fn intake_feed(url: String) -> Result<String, String> {
    let stable = stable_url(&url)?;
    let mut target = url::Url::parse(&stable).map_err(|_| "Adresse de flux invalide.")?;
    tokio::time::timeout(std::time::Duration::from_secs(25), async {
        for _ in 0..5 {
            let client = crate::online::public_client(&target).await?;
            let mut response = client
                .get(target.clone())
                .header(
                    "Accept",
                    "application/atom+xml, application/rss+xml, application/xml, text/xml",
                )
                .send()
                .await
                .map_err(|_| "Flux inaccessible. Les épisodes connus ont été conservés.")?;
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get("location")
                    .and_then(|s| s.to_str().ok())
                    .ok_or("Redirection manquante.")?;
                let next = target.join(location).map_err(|_| "Redirection invalide.")?;
                if target.scheme() == "https" && next.scheme() != "https" {
                    return Err("Redirection non sécurisée.".into());
                }
                target = next;
                continue;
            }
            if !response.status().is_success() {
                return Err("Vérifiez l’accès au flux ou réessayez plus tard.".into());
            }
            let mut body = Vec::new();
            while let Some(bytes) = response
                .chunk()
                .await
                .map_err(|_| "Lecture du flux interrompue.")?
            {
                if bytes.len() + body.len() > 4 * 1024 * 1024 {
                    return Err("Flux supérieur à 4 Mio.".into());
                }
                body.extend_from_slice(&bytes);
            }
            return validate_feed(body);
        }
        Err("Trop de redirections.".into())
    })
    .await
    .map_err(|_| "Le flux ne répond pas. Vos épisodes sont conservés.".to_owned())?
}
#[tauri::command]
pub async fn intake_validate_endpoint(url: String) -> Result<(), String> {
    let stable = stable_url(&url)?;
    let target = url::Url::parse(&stable).map_err(|_| "Adresse invalide.")?;
    crate::online::public_client(&target).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db::Database, state::AppState};

    #[test]
    fn feed_parser_rejects_external_entities_nonfeeds_and_large_content() {
        assert!(validate_feed(b"<rss><channel/></rss>".to_vec()).is_ok());
        assert!(validate_feed(b"<feed></feed>".to_vec()).is_ok());
        assert!(validate_feed(b"<!DOCTYPE rss><rss/>".to_vec()).is_err());
        assert!(validate_feed(b"<html>Oops</html>".to_vec()).is_err());
        assert!(validate_feed(vec![0; 4 * 1024 * 1024 + 1]).is_err());
    }
    #[test]
    fn estimate_always_reserves_space_for_assembly_and_never_overflows() {
        assert_eq!(space_required(u64::MAX, true), u64::MAX);
        assert!(space_required(1000, true) >= 2000);
        assert!(space_required(1000, false) < space_required(1000, true));
        assert!(free_space(tempfile::tempdir().unwrap().path()).unwrap() > 0);
    }

    #[test]
    fn profiles_refuse_paths_duplicates_and_invalid_presets_atomically() {
        let state = AppState::from_database(Database::memory().unwrap());
        let valid = Profile {
            id: "concert".into(),
            name: "Concert".into(),
            kind: "video".into(),
            format: "mp4".into(),
            height: Some(720),
            bitrate: None,
            playlist_id: None,
            folder_id: None,
            fallback: "lower".into(),
        };
        save_profiles(&state, &[valid.clone()]).unwrap();
        assert!(save_profiles(&state, &[valid.clone(), valid.clone()]).is_err());
        assert!(save_profiles(
            &state,
            &[Profile {
                folder_id: Some("C:/secret".into()),
                ..valid.clone()
            }]
        )
        .is_err());
        assert!(save_profiles(
            &state,
            &[Profile {
                height: Some(0),
                ..valid
            }]
        )
        .is_err());
        assert_eq!(profiles(&state).unwrap()[0].height, Some(720));
        let native = Profile {
            kind: "audio".into(),
            height: None,
            format: "original".into(),
            ..profiles(&state).unwrap()[0].clone()
        };
        save_profiles(&state, &[native.clone()]).unwrap();
        assert!(save_profiles(
            &state,
            &[Profile {
                bitrate: Some(192),
                ..native
            }]
        )
        .is_err());
        assert_eq!(profiles(&state).unwrap()[0].format, "original");
    }
}
