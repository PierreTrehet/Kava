//! Corrections are overlays on the original catalog. Rescans and transfers never
//! rewrite a person's tags or the media file itself.
use crate::{commands::LibraryItem, db::utc_now_string, state::AppState};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

#[derive(Default, Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Details {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub tags: Vec<String>,
    pub notes: Option<String>,
    pub artwork: Option<String>,
    pub updated_at: String,
    pub disc: Option<u32>,
    pub track: Option<u32>,
    pub contributors: Vec<String>,
    pub hide_source: bool,
}

fn text(value: Option<String>, max: usize) -> Option<String> {
    value
        .map(|s| {
            s.trim()
                .chars()
                .filter(|c| !c.is_control() || *c == '\n')
                .take(max)
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
}

fn labels(labels: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    labels
        .into_iter()
        .filter_map(|s| text(Some(s), 80))
        .filter(|s| seen.insert(s.to_lowercase()))
        .take(64)
        .collect()
}

pub(crate) fn validated(mut details: Details) -> Result<Details, String> {
    if details
        .artwork
        .as_deref()
        .is_some_and(|path| !crate::artwork::is_cached(path))
    {
        return Err("Utilisez une image importée dans Kava.".into());
    }
    details.title = text(details.title, 512);
    details.artist = text(details.artist, 256);
    details.album = text(details.album, 256);
    details.notes = text(details.notes, 100_000);
    details.tags = labels(details.tags);
    details.contributors = labels(details.contributors);
    details.updated_at = utc_now_string();
    Ok(details)
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn all_details(state: &AppState) -> Result<HashMap<String, Details>, String> {
    let conn = state.db().connection();
    let mut stmt = conn
        .prepare("SELECT id,data FROM library_details")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?;
    let mut out = HashMap::new();
    for row in rows {
        let (id, data) = row.map_err(err)?;
        out.insert(id, serde_json::from_str(&data).map_err(err)?);
    }
    Ok(out)
}

pub fn overlay(state: &AppState, items: &mut [LibraryItem]) -> Result<(), String> {
    let mut details = all_details(state)?;
    for media in items {
        if let Some(d) = details.remove(&media.id) {
            if let Some(title) = d.title {
                media.title = title
            }
            if let Some(artist) = d.artist {
                media.uploader = artist
            }
            if let Some(artwork) = d.artwork.filter(|path| crate::artwork::is_cached(path)) {
                media.artwork_path = Some(artwork)
            }
            if d.hide_source {
                media.stream_page = false;
            }
            if d.hide_source && !media.saved_link {
                media.webpage_url = None
            }
        }
        if !media.saved_link {
            media.webpage_url = media
                .webpage_url
                .as_deref()
                .and_then(|raw| crate::online::stable_url(raw).ok());
        }
    }
    Ok(())
}

#[cfg(test)]
pub fn save_details(state: &AppState, id: &str, details: Details) -> Result<Details, String> {
    let details = validated(details)?;
    write_many(state, vec![(id.to_owned(), Some(details.clone()))])?;
    Ok(details)
}

fn write_many(state: &AppState, changes: Vec<(String, Option<Details>)>) -> Result<(), String> {
    if changes.is_empty() || changes.len() > 50000 {
        return Err("Sélection vide ou trop longue.".into());
    }
    let mut conn = state.db().connection();
    let tx = conn.transaction().map_err(err)?;
    let mut keys = HashSet::new();
    {
        let mut exists=tx.prepare("SELECT EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done')
            OR EXISTS(SELECT 1 FROM library_cache WHERE id=?1) OR EXISTS(SELECT 1 FROM saved_links WHERE id=?1)").map_err(err)?;
        let mut upsert = tx
            .prepare("INSERT OR REPLACE INTO library_details(id,data) VALUES(?1,?2)")
            .map_err(err)?;
        let mut remove = tx
            .prepare("DELETE FROM library_details WHERE id=?1")
            .map_err(err)?;
        for (id, value) in changes {
            if !keys.insert(id.clone())
                || !exists
                    .query_row([&id], |r| r.get::<_, bool>(0))
                    .map_err(err)?
            {
                return Err("La sélection a changé. Aucune correction enregistrée.".into());
            }
            if let Some(value) = value {
                let json = serde_json::to_string(&validated(value)?).map_err(err)?;
                upsert.execute(params![id, json]).map_err(err)?;
            } else {
                remove.execute([id]).map_err(err)?;
            }
        }
    }
    tx.commit().map_err(err)
}

#[tauri::command]
pub async fn organizer_details(
    state: tauri::State<'_, AppState>,
) -> Result<HashMap<String, Details>, String> {
    all_details(&state)
}

#[tauri::command]
pub async fn organizer_edit(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    changes: Vec<(String, Option<Details>)>,
) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || write_many(&state, changes))
        .await
        .map_err(err)??;
    let _ = app.emit("kava-library-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn organizer_artwork(path: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(path);
    if !p.is_absolute()
        || !p.extension().and_then(|e| e.to_str()).is_some_and(|v| {
            matches!(
                v.to_ascii_lowercase().as_str(),
                "jpg" | "jpeg" | "webp" | "png"
            )
        })
    {
        return Err("Sélectionnez une image PNG, JPEG ou WebP.".into());
    }
    crate::artwork::store_file(&p, None)
        .await
        .ok_or_else(|| "Image illisible ou supérieure à 8 Mio.".to_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub input: Option<String>,
    pub outputs: Vec<String>,
    pub format: Option<String>,
    pub imported: bool,
    pub original_source: Option<String>,
}

#[tauri::command]
pub async fn organizer_origin(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Provenance, String> {
    provenance(&state, &id)
}

fn provenance(state: &AppState, id: &str) -> Result<Provenance, String> {
    let conn = state.db().connection();
    let mut info=conn.query_row("SELECT title,uploader,path,fmt,webpage_url,0 FROM downloads WHERE id=?1 AND status='done'
        UNION ALL SELECT title,uploader,path,NULL,webpage_url,1 FROM library_cache WHERE id=?1
        UNION ALL SELECT json_extract(data,'$.title'),json_extract(data,'$.uploader'),NULL,NULL,url,0 FROM saved_links WHERE id=?1 LIMIT 1",
        [&id],|r|Ok((r.get::<_,Option<String>>(2)?,Provenance{title:r.get(0)?,uploader:r.get(1)?,input:None,outputs:vec![],
            format:r.get(3)?,imported:r.get(5)?,original_source:r.get::<_,Option<String>>(4)?.as_deref().and_then(|s|crate::online::stable_url(s).ok())})))
        .map_err(|_|"Titre absent.".to_owned())?;
    info.1.imported |= crate::db::Database::relinked_import(&conn, id).map_err(err)?;
    drop(conn);
    if let Some(path) = info.0 {
        for job in state.conversions_snapshot() {
            if job.output_path.as_deref() == Some(path.as_str()) {
                info.1.input = Some(job.source_path.clone());
            }
            if job.source_path == path {
                if let Some(out) = job.output_path {
                    info.1.outputs.push(out);
                }
            }
        }
    }
    Ok(info.1)
}

pub(crate) fn hash_file(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(err)?;
    let before = file.metadata().map_err(err)?;
    let mut hash = Sha256::new();
    let mut chunk = vec![0; 256 * 1024];
    loop {
        let count = file.read(&mut chunk).map_err(err)?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    let after = path.metadata().map_err(err)?;
    if before.modified().ok() != after.modified().ok() || before.len() != after.len() {
        return Err("Le fichier a changé. Relancez la vérification.".into());
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn registered(state: &AppState, id: String) -> Result<std::path::PathBuf, String> {
    let path = state
        .selected_media_paths(&HashSet::from([id]))
        .map_err(err)?
        .pop()
        .and_then(|p| p.1)
        .ok_or_else(|| "Copie locale nécessaire.".to_string())?;
    crate::commands::checked_media_path(state, std::path::Path::new(&path))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    size: u64,
    hash: Option<String>,
    format: String,
    album: Option<String>,
    duration: Option<u64>,
    audio: Option<bool>,
    bitrate: Option<u64>,
    height: Option<u32>,
}

#[tauri::command]
pub async fn organizer_inspect(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    checksum: bool,
) -> Result<Inspection, String> {
    let path = registered(&state, id)?;
    let size = path.metadata().map_err(err)?.len();
    let hash = if checksum {
        let p = path.clone();
        Some(
            tokio::task::spawn_blocking(move || hash_file(&p))
                .await
                .map_err(err)??,
        )
    } else {
        None
    };
    let meta = crate::media::prepare_conversion(&app, &path)
        .await
        .ok()
        .map(|report| report.meta);
    let mut format = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_uppercase();
    if let Some(info) = &meta {
        let mut kinds = HashSet::new();
        for stream in &info.streams {
            if !matches!(stream.kind.as_str(), "audio" | "video") || !kinds.insert(&stream.kind) {
                continue;
            }
            if let Some(codec) = stream.codec.as_deref() {
                format.push_str(&format!(" · {codec}"));
            }
            if let (Some(w), Some(h)) = (stream.width, stream.height) {
                format.push_str(&format!(" {w} × {h}"));
            } else if let Some(b) = stream.bitrate {
                format.push_str(&format!(" {} kb/s", b / 1000));
            }
        }
    }
    let audio = meta
        .as_ref()
        .map(|m| m.streams.iter().any(|s| s.kind == "audio"));
    let height = meta.as_ref().and_then(|m| {
        m.streams
            .iter()
            .find(|s| s.kind == "video" && Some(s.index) != m.cover_stream)?
            .height
    });
    let bitrate = meta
        .as_ref()
        .and_then(|m| m.streams.iter().find(|s| s.kind == "audio")?.bitrate)
        .map(|n| (n + 500) / 1000);
    Ok(Inspection {
        size,
        hash,
        format,
        audio,
        height,
        bitrate,
        album: meta.as_ref().and_then(|m| m.album.clone()),
        duration: meta.and_then(|m| m.duration_sec),
    })
}

#[tauri::command]
pub async fn organizer_relink(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    expected: String,
    other: String,
    path: String,
    size: u64,
) -> Result<(), String> {
    let _guard = crate::commands::LIBRARY_WRITE.lock().await;
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let original = crate::commands::safe_local_path(&expected)?;
        if original.try_exists().map_err(err)? {
            return Err("Le fichier d’origine est revenu. Actualisez la bibliothèque.".into());
        }
        let file = registered(&state, other.clone())?;
        if file != crate::commands::safe_local_path(&path)?
            || file.metadata().map_err(err)?.len() != size
        {
            return Err("Fichier modifié. Comparez à nouveau.".into());
        }
        state
            .relink_index(&id, &expected, &other, &path, size)
            .map_err(err)?;
        let _ = app.emit("kava-library-changed", ());
        Ok(())
    })
    .await
    .map_err(err)?
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileTags {
    pub publisher: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub disc: Option<u32>,
    pub track: Option<u32>,
    pub cached: bool,
}

// Viewport-sized pages on demand. Only open a file once per path/size pair.
// The unedited publisher is separate from the artist stored in the file.
#[tauri::command]
pub async fn organizer_tags(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
    force: bool,
) -> Result<HashMap<String, FileTags>, String> {
    let state = state.inner().clone();
    if ids.len() > 500 {
        return Err("500 titres maximum par page.".into());
    }
    tokio::task::spawn_blocking(move||{
        let rows={
            let conn=state.db().connection();
            let mut stmt=conn.prepare("WITH cards AS (
               SELECT d.id,d.uploader,d.path,d.size_bytes FROM downloads d WHERE status='done'
               UNION ALL SELECT c.id,c.uploader,c.path,c.size_bytes FROM library_cache c
               UNION ALL SELECT id,json_extract(data,'$.uploader'),NULL,NULL FROM saved_links)
               SELECT c.id,c.uploader,c.path,m.data FROM cards c LEFT JOIN media_tags m
                ON m.id=c.id AND m.size_bytes IS c.size_bytes AND m.path=c.path
               WHERE c.id IN(SELECT value FROM json_each(?1))").map_err(err)?;
            let rows=stmt.query_map([serde_json::to_string(&ids).map_err(err)?],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,
                r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?))).map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        let mut out=HashMap::new();
        let mut updates=vec![];
        for (id,publisher,path,data) in rows{
            if out.contains_key(&id){continue}
            let old=data.filter(|_|!force).and_then(|s|serde_json::from_str::<FileTags>(&s).ok());
            let mut tags=old.unwrap_or_default();
            tags.publisher=publisher;
            if !tags.cached{
                if let Some(path)=path{
                    if let Ok(p)=crate::commands::safe_local_path(&path){
                        if p.is_file()&&!p.is_symlink() {
                            if let Some(t)=crate::media::read_local_summary(&p){
                                tags.artist=t.artist;tags.album=t.album;tags.disc=t.disc;tags.track=t.track;
                            }
                            tags.cached=true;
                            updates.push((id.clone(),path,serde_json::to_string(&tags).map_err(err)?));
                        }
                    }
                }
            }
            out.insert(id,tags);
        }
        if !updates.is_empty(){
            let mut conn=state.db().connection();
            let tx=conn.transaction().map_err(err)?;
            {
                let mut write=tx.prepare("INSERT OR REPLACE INTO media_tags(id,path,size_bytes,data)
                   SELECT id,path,size_bytes,?3 FROM downloads WHERE id=?1 AND path=?2 AND status='done'
                   UNION ALL SELECT id,path,size_bytes,?3 FROM library_cache WHERE id=?1 AND path=?2").map_err(err)?;
                for (id,path,json) in updates{write.execute(params![id,path,json]).map_err(err)?;}
            }
            tx.commit().map_err(err)?;
        }
        Ok(out)
    }).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::Database,
        online::{save_link, SavedLink},
    };
    #[test]
    fn overlay_changes_metadata_and_tags_without_touching_original_or_other_rows() {
        let state = AppState::from_database(Database::memory().unwrap());
        let link = save_link(
            &state,
            SavedLink {
                url: "https://example.org/watch".into(),
                kind: "audio".into(),
                title: "Enregistrement".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let change = Details {
            title: Some("Chercher ici".into()),
            artist: Some("Artiste".into()),
            tags: vec!["Voyage ".into(), "étude".into(), "voyage".into()],
            ..Default::default()
        };
        let saved = save_details(&state, &link.id, change.clone()).unwrap();
        assert_eq!(saved.tags, vec!["Voyage", "étude"]);
        assert!(write_many(
            &state,
            vec![(link.id.clone(), None), ("unknown".into(), Some(change))]
        )
        .is_err());
        assert_eq!(
            crate::online::by_id(&state, &link.id).unwrap().title,
            "Enregistrement"
        );
        let mut items = Vec::new();
        crate::online::overlay(&state, &mut items).unwrap();
        assert_eq!(items[0].title, "Chercher ici");
        assert_eq!(items[0].uploader, "Artiste");
        assert_eq!(all_details(&state).unwrap().len(), 1);
        write_many(&state, vec![(link.id.clone(), None)]).unwrap();
        assert!(all_details(&state).unwrap().is_empty());
    }
    #[test]
    fn relink_requires_the_exact_confirmed_index_entry_and_keeps_references() {
        let state = AppState::from_database(Database::memory().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let orig = dir.path().join("old.mp3").to_string_lossy().to_string();
        let new = dir.path().join("new.mp3").to_string_lossy().to_string();
        std::fs::write(&new, b"abc").unwrap();
        for (id, path) in [("first", &orig), ("second", &new)] {
            state.db().connection().execute("INSERT INTO library_cache(id,path,kind,source,title,uploader,size_bytes,created_at,updated_at) VALUES(?1,?2,'audio','unknown','Example','Creator',3,'','')",params![id,path]).unwrap();
        }
        state.db().record_missing(&["first".to_owned()]).unwrap();
        state.set_favorite("second", true).unwrap();
        state
            .edit_playlist(crate::state::PlaylistEdit::Collect {
                name: "Route".into(),
                ids: vec!["second".into(), "first".into()],
            })
            .unwrap();
        assert!(state
            .relink_index("first", &orig, "second", &new, 20)
            .is_err());
        assert!(state
            .relink_index("first", &orig, "second", &orig, 3)
            .is_err());
        assert_eq!(state.cached_library_items().unwrap().len(), 2);
        state
            .relink_index("first", &orig, "second", &new, 3)
            .unwrap();
        assert_eq!(state.favorites().unwrap(), ["first"]);
        assert_eq!(state.playlists().unwrap()[0].item_ids, ["first"]);
        let items = state.cached_library_items().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "first");
        assert_eq!(items[0].path, new);
        assert_eq!(
            hash_file(std::path::Path::new(&new)).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
    #[test]
    fn relinked_import_never_becomes_a_disposable_download_after_restart() {
        use crate::commands::removable_copy_path;
        use crate::state::{DownloadJob, JobState, Source, TargetKind};
        let temp = tempfile::tempdir().unwrap();
        let original = temp
            .path()
            .join("unavailable.mp3")
            .to_string_lossy()
            .into_owned();
        let candidate = temp
            .path()
            .join("personal.mp3")
            .to_string_lossy()
            .into_owned();
        std::fs::write(&candidate, b"abc").unwrap();
        let open = || AppState::from_database(Database::open_in(temp.path()).unwrap());
        let state = open();
        let link = save_link(
            &state,
            SavedLink {
                url: "https://example.org/sound".into(),
                kind: "audio".into(),
                title: "Musique".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let id = &link.id;
        let mut job = DownloadJob::new(id.clone(), link.url, Source::Unknown, TargetKind::Audio);
        job.path = Some(original.clone());
        job.state = JobState::Done;
        state.enqueue_job(job).unwrap();
        assert_eq!(removable_copy_path(&state, id).unwrap(), original);
        assert!(!provenance(&state, id).unwrap().imported);
        state.db().connection().execute(
            "INSERT INTO library_cache(id,path,kind,source,title,uploader,size_bytes,created_at,updated_at)
             VALUES('local',?1,'audio','unknown','File','Creator',3,'','')", [&candidate]
        ).unwrap();
        assert!(provenance(&state, "local").unwrap().imported);
        state.db().record_missing(std::slice::from_ref(id)).unwrap();
        state
            .relink_index(id, &original, "local", &candidate, 3)
            .unwrap();
        state.remove_job(id).unwrap();
        drop(state);
        let state = open();
        assert_eq!(
            (
                provenance(&state, id).unwrap().imported,
                removable_copy_path(&state, id).is_err()
            ),
            (true, true)
        );
        assert!(state.detach_offline_copy(id, &candidate).is_err());
        assert_eq!(
            state
                .download_path_and_kind(id)
                .unwrap()
                .unwrap()
                .0
                .as_ref(),
            Some(&candidate)
        );
        assert_eq!(std::fs::read(&candidate).unwrap(), b"abc");
        assert!(crate::online::by_id(&state, id).is_ok());
        // A deliberate removal from the index must not leave orphaned options
        // or remove the imported file.
        state
            .db()
            .remove_library_media(&HashSet::from([id.clone()]), &[], &[])
            .unwrap();
        assert!(!Database::relinked_import(&state.db().connection(), id).unwrap());
        assert_eq!(std::fs::read(&candidate).unwrap(), b"abc");
    }

    #[test]
    fn metadata_preserves_order_and_never_accepts_private_artwork_paths() {
        let raw = Details {
            artwork: Some("C:/external/file".into()),
            ..Default::default()
        };
        assert!(validated(raw).is_err());
        let mut tags = Details::default();
        tags.tags = vec!["A".into(), "B".into(), "a".into()];
        assert_eq!(validated(tags).unwrap().tags, ["A", "B"]);
    }
}
