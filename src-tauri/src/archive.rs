//! Restore playlist order, favorites and non-sensitive corrections together.
use crate::{
    db::{utc_now_string, PlaylistRecord},
    organizer::{self, Details},
    state::{AppState, DownloadJob},
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BackupList {
    id: String,
    name: String,
    item_ids: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Metadata {
    playlists: Vec<BackupList>,
    favorites: Vec<String>,
    details: HashMap<String, Details>,
}

fn restore(state: &AppState, data: Metadata) -> anyhow::Result<Vec<DownloadJob>> {
    let _guard = state.lock_playlists();
    anyhow::ensure!(
        data.playlists.len() <= 10000
            && data.details.len() <= 100000
            && data.favorites.len() <= 100000,
        "Sauvegarde trop volumineuse."
    );
    let mut lists = state.playlists()?;
    let existing: HashMap<_, _> = lists
        .iter()
        .enumerate()
        .map(|(n, l)| (l.id.clone(), n))
        .collect();
    let mut referenced: HashSet<String> = data
        .favorites
        .iter()
        .chain(data.details.keys())
        .cloned()
        .collect();
    let mut seen = HashSet::<String>::new();
    let now = utc_now_string();
    for row in data.playlists {
        anyhow::ensure!(
            row.id.len() <= 180
                && !row.id.is_empty()
                && row
                    .id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
                && seen.insert(row.id.clone())
                && !row.name.trim().is_empty()
                && !row.name.chars().any(char::is_control)
                && row.name.chars().count() <= 512
                && row.item_ids.len() <= 100000,
            "Playlist invalide ou répétée."
        );
        referenced.extend(row.item_ids.iter().cloned());
        let mut ids = row.item_ids;
        let mut known: HashSet<_> = ids.iter().cloned().collect();
        anyhow::ensure!(known.len() == ids.len(), "Titre répété dans une playlist.");
        if let Some(&at) = existing.get(&row.id) {
            let local = &mut lists[at];
            ids.extend(
                local
                    .item_ids
                    .iter()
                    .filter(|id| known.insert((*id).clone()))
                    .cloned(),
            );
            if local.item_ids != ids {
                local.item_ids = ids;
                local.updated_at.clone_from(&now);
            }
        } else {
            lists.push(PlaylistRecord {
                id: row.id,
                name: row.name,
                item_ids: ids,
                created_at: now.clone(),
                updated_at: now.clone(),
            });
        }
    }
    anyhow::ensure!(referenced.len() <= 100000, "Trop de titres à restaurer.");
    state.selected_media_paths(&referenced)?;
    let mut details = Vec::with_capacity(data.details.len());
    for (id, value) in data.details {
        anyhow::ensure!(
            value.artwork.is_none() && value.notes.is_none(),
            "Une sauvegarde ne doit contenir ni chemin ni texte privé."
        );
        let checked = organizer::validated(value).map_err(anyhow::Error::msg)?;
        details.push((id, serde_json::to_string(&checked)?));
    }
    state.save_catalog(&lists, &data.favorites, &details)
}

#[tauri::command]
pub async fn archive_restore(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    data: Metadata,
) -> Result<(), String> {
    let state = state.inner().clone();
    let _guard = crate::commands::LIBRARY_WRITE.lock().await;
    let jobs=tokio::task::spawn_blocking(move||restore(&state,data)).await.map_err(|e|e.to_string())?
        .map_err(|_|"Cette sauvegarde ne correspond plus à la bibliothèque. Aucune modification enregistrée.".to_owned())?;
    crate::worker::emit_job_batch(&app, jobs, false);
    let _ = app.emit("kava-library-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn archive_hashes(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    if ids.len() > 32 {
        return Err("Vérifiez au plus 32 fichiers à la fois.".into());
    }
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let paths = state
            .db()
            .selected_media_files(&ids.into_iter().collect())
            .map_err(|_| "Sélection modifiée.".to_owned())?;
        let mut hashes = HashMap::new();
        for crate::db::IndexedFile {
            id,
            path: raw,
            snapshot,
        } in paths
        {
            let Some(path) = raw.and_then(|s| crate::commands::safe_local_path(&s).ok()) else {
                continue;
            };
            if path
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_file() && snapshot.matches(&meta))
            {
                if let Ok(hash) = organizer::hash_file(&path) {
                    hashes.insert(id, hash);
                }
            }
        }
        Ok(hashes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::Database,
        online::{save_record, SavedLink},
    };
    fn setup() -> (AppState, String) {
        let state = AppState::from_database(Database::memory().unwrap());
        let id = save_record(
            &state,
            SavedLink {
                url: "https://example.org/item".into(),
                title: "Un".into(),
                kind: "audio".into(),
                ..Default::default()
            },
            None,
        )
        .unwrap()
        .id;
        (state, id)
    }
    fn package(id: &str) -> Metadata {
        Metadata {
            playlists: ["a", "b"]
                .into_iter()
                .map(|name| BackupList {
                    id: name.to_owned(),
                    name: name.to_owned(),
                    item_ids: vec![id.to_owned()],
                })
                .collect(),
            favorites: vec![id.to_string()],
            details: HashMap::from([(
                id.to_owned(),
                Details {
                    artist: Some("Auteur".into()),
                    ..Default::default()
                },
            )]),
        }
    }
    #[test]
    fn restores_once_and_preserves_manual_lists_on_replay() {
        let (s, id) = setup();
        restore(&s, package(&id)).unwrap();
        s.edit_playlist(crate::state::PlaylistEdit::Rename {
            id: "a".into(),
            name: "Personnel".into(),
        })
        .unwrap();
        restore(&s, package(&id)).unwrap();
        let lists = s.playlists().unwrap();
        assert_eq!(lists.len(), 2);
        assert!(lists.iter().all(|p| p.item_ids == vec![id.clone()]));
        assert_eq!(
            lists.iter().find(|p| p.id == "a").unwrap().name,
            "Personnel"
        );
        assert_eq!(s.favorites().unwrap(), vec![id.clone()]);
        assert_eq!(
            crate::organizer::all_details(&s).unwrap()[&id]
                .artist
                .as_deref(),
            Some("Auteur")
        );
    }
    #[test]
    fn refuses_stale_or_invalid_metadata_before_mutating() {
        let (s, id) = setup();
        assert!(restore(&s, package("missing")).is_err());
        let mut payload = package(&id);
        payload.details.get_mut(&id).unwrap().artwork = Some("D:/anything".into());
        assert!(restore(&s, payload).is_err());
        assert!(s.favorites().unwrap().is_empty() && s.playlists().unwrap().is_empty());
    }
    #[test]
    fn database_failure_rolls_back_all_three_tables() {
        let (s, id) = setup();
        s.db().connection().execute_batch("CREATE TRIGGER abort_restore BEFORE INSERT ON library_details BEGIN SELECT RAISE(ABORT,'test refusal'); END;").unwrap();
        assert!(restore(&s, package(&id)).is_err());
        assert!(s.favorites().unwrap().is_empty() && s.playlists().unwrap().is_empty());
    }
}
