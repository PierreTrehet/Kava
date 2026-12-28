//! UTF-8 documents chosen by the user. A renderer never supplies a write path.
//! A short-lived, single-use destination lets M3U8 use relative paths.
use parking_lot::Mutex;
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::{Duration, Instant},
};
use tauri_plugin_dialog::DialogExt;

type Pending = HashMap<String, (Instant, PathBuf)>;
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static LAST_NOTE: Mutex<Option<(Instant, PathBuf)>> = Mutex::new(None);
const VALIDITY: Duration = Duration::from_secs(180);
const MAX: usize = 16 * 1024 * 1024;

fn extensions(kind: &str) -> Result<&'static [&'static str], String> {
    match kind {
        "batch" | "report" => Ok(&["txt"]),
        "playlist" => Ok(&["m3u8", "m3u"]),
        "captions" => Ok(&["srt", "vtt"]),
        "notes" => Ok(&["md", "txt"]),
        "backup" => Ok(&["json"]),
        "transcript" => Ok(&["vtt", "txt"]),
        _ => Err("Format de document inconnu.".into()),
    }
}
fn checked(kind: &str, path: &Path) -> Result<PathBuf, String> {
    let path = crate::commands::safe_local_path(&path.to_string_lossy())?;
    let exts = extensions(kind)?;
    if path.is_symlink()
        || !path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| exts.iter().any(|e| e.eq_ignore_ascii_case(ext)))
    {
        return Err(format!("Sélectionnez un fichier {}.", exts.join(" ou ")));
    }
    Ok(path)
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Serialize)]
pub struct Document {
    path: String,
    content: String,
}
#[derive(Serialize)]
pub struct Destination {
    path: String,
    token: String,
}

fn choose(
    app: &tauri::AppHandle,
    kind: &str,
    name: Option<String>,
) -> Result<Option<PathBuf>, String> {
    let suffixes = extensions(kind)?;
    // The native test lab has its own application data root and its own WebView2.
    // Only the system file picker is replaced. Normal path checks, user-scoped
    // grants, no-clobber writes and import validation still run in the tests.
    #[cfg(debug_assertions)]
    if crate::isolated_ui_test() {
        let root =
            PathBuf::from(std::env::var_os("KAVA_TEST_DATA_DIR").ok_or("Missing test directory")?);
        let file = match kind {
            "backup" => "backup.json",
            "playlist" => "library.m3u8",
            "notes" => "notes.md",
            "transcript" => "export.vtt",
            "report" => "report.txt",
            "batch" => "batch.txt",
            "captions" => "track.vtt",
            _ => return Ok(None),
        };
        return checked(kind, &root.join(file)).map(Some);
    }
    let picker = app.dialog().file().add_filter("Document", suffixes);
    let selected = match name {
        Some(name) => picker
            .set_file_name(sanitize_filename::sanitize(name))
            .blocking_save_file(),
        None => picker.blocking_pick_file(),
    };
    selected
        .map(|chosen| checked(kind, &chosen.into_path().map_err(err)?))
        .transpose()
}

#[tauri::command]
pub async fn document_open(
    app: tauri::AppHandle,
    kind: String,
) -> Result<Option<Document>, String> {
    tokio::task::spawn_blocking(move || {
        let Some(path) = choose(&app, &kind, None)? else {
            return Ok(None);
        };
        let mut content = String::new();
        std::fs::File::open(&path)
            .map_err(err)?
            .take((MAX + 1) as u64)
            .read_to_string(&mut content)
            .map_err(|_| "Utilisez un document UTF-8 lisible.".to_string())?;
        if content.len() > MAX || content.contains('\0') {
            return Err("Fichier texte invalide ou supérieur à 16 Mio.".into());
        }
        Ok(Some(Document {
            path: path.to_string_lossy().into_owned(),
            content: content.trim_start_matches('\u{feff}').to_owned(),
        }))
    })
    .await
    .map_err(err)?
}
fn authorize(path: PathBuf) -> Result<Destination, String> {
    if path.try_exists().map_err(err)? {
        return Err(
            "Ce fichier existe déjà. Choisissez un nouveau nom afin de le conserver.".into(),
        );
    }
    let mut pending = PENDING.lock();
    pending.retain(|_, (when, _)| when.elapsed() < VALIDITY);
    if pending.len() >= 32 {
        return Err("Trop d’enregistrements en attente.".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    let dest = Destination {
        path: path.to_string_lossy().into_owned(),
        token: token.clone(),
    };
    pending.insert(token, (Instant::now(), path));
    Ok(dest)
}
#[tauri::command]
pub async fn document_destination(
    app: tauri::AppHandle,
    kind: String,
    name: String,
) -> Result<Option<Destination>, String> {
    tokio::task::spawn_blocking(move || choose(&app, &kind, Some(name))?.map(authorize).transpose())
        .await
        .map_err(err)?
}
fn write(token: String, content: String) -> Result<(), String> {
    let (_, path) = PENDING
        .lock()
        .remove(&token)
        .filter(|(when, _)| when.elapsed() < VALIDITY)
        .ok_or_else(|| "Destination expirée. Choisissez à nouveau le fichier.".to_string())?;
    if content.len() > MAX || content.contains('\0') {
        return Err("Document invalide ou supérieur à 16 Mio.".into());
    }
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Dossier invalide.")?).map_err(err)?;
    tmp.write_all(content.as_bytes()).map_err(err)?;
    tmp.as_file_mut().sync_all().map_err(err)?;
    tmp.persist_noclobber(&path).map_err(err)?;
    if checked("notes", &path).is_ok() {
        *LAST_NOTE.lock() = Some((Instant::now(), path));
    }
    Ok(())
}
/// Only a just-exported text document can be opened, by explicit request.
#[tauri::command]
pub async fn document_open_note() -> Result<(), String> {
    let (_, path) = LAST_NOTE
        .lock()
        .take()
        .filter(|(time, _)| time.elapsed() < VALIDITY)
        .ok_or("Cet export n’est plus disponible ici. Ouvrez-le dans son dossier.")?;
    let note = checked("notes", &path)?;
    if !note.is_file() {
        return Err("Note introuvable.".into());
    }
    open::that_detached(note).map_err(err)
}

#[tauri::command]
pub async fn document_write(token: String, content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || write(token, content))
        .await
        .map_err(err)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exports_are_user_scoped_one_shot_and_do_not_clobber() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("écoute.m3u8");
        assert!(checked("playlist", &dir.path().join("bad.exe")).is_err());
        assert!(checked("playlist", &path).is_ok());
        let a = authorize(path.clone()).unwrap();
        let b = authorize(path.clone()).unwrap();
        write(a.token.clone(), "Écoute".into()).unwrap();
        assert!(write(a.token, "autre".into()).is_err());
        assert!(write(b.token, "autre".into()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Écoute");
        assert!(authorize(path).is_err());
    }
}
