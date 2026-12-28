//! Optional, local search. Removing the full-text index must leave the text
//! track available for playback, and the original media untouched.
use crate::{organizer::registered, state::AppState};
use anyhow::{ensure, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub struct Cue {
    start: f64,
    end: f64,
    text: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    media_id: String,
    key: String,
    label: String,
    language: Option<String>,
    indexed: bool,
    cues: Vec<Cue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    media_id: String,
    key: String,
    label: String,
    language: Option<String>,
    indexed: bool,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    media_id: String,
    key: String,
    label: String,
    language: Option<String>,
    at: f64,
    text: String,
}

fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch("
        CREATE TABLE IF NOT EXISTS spoken_tracks(
            media TEXT NOT NULL, name TEXT NOT NULL, label TEXT NOT NULL, language TEXT, indexed INTEGER NOT NULL,
            cue_count INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(media,name)
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS spoken_search USING fts5(
            media UNINDEXED, name UNINDEXED, position UNINDEXED, line, tokenize='unicode61 remove_diacritics 2'
        );")?;
    Ok(())
}

// These hooks participate in the catalog transaction. Leave media on an
// unavailable disk alone, including its optional transcripts and search hits.
fn has_tracks(tx: &rusqlite::Transaction<'_>) -> Result<bool> {
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='spoken_tracks')",
        [],
        |r| r.get(0),
    )?)
}

pub(crate) fn delete_media(tx: &rusqlite::Transaction<'_>, ids_json: &str) -> Result<()> {
    if has_tracks(tx)? {
        tx.execute(
            "DELETE FROM spoken_search WHERE media IN (SELECT value FROM json_each(?1))",
            [ids_json],
        )?;
        tx.execute(
            "DELETE FROM spoken_tracks WHERE media IN (SELECT value FROM json_each(?1))",
            [ids_json],
        )?;
    }
    Ok(())
}

pub(crate) fn relink_media(tx: &rusqlite::Transaction<'_>, old: &str, target: &str) -> Result<()> {
    if !has_tracks(tx)? {
        return Ok(());
    }
    // The target owns its chapter order. A relink without a prior index
    // adopts the source's chapters, never a mix of two timelines.
    if chapters_indexed(tx, target)? {
        tx.execute(
            "DELETE FROM spoken_search WHERE media=?1 AND name=?2",
            params![old, CHAPTERS],
        )?;
    } else {
        tx.execute(
            "UPDATE spoken_search SET media=?1 WHERE media=?2 AND name=?3",
            params![target, old, CHAPTERS],
        )?;
    }
    let incoming = tracks(tx, old)?;
    if incoming.is_empty() {
        return Ok(());
    }
    let existing = tracks(tx, target)?;
    for track in incoming {
        // A common key such as "external.en" may represent different edits.
        // Preserve both under separate keys without writing to either file.
        let key = if existing.iter().any(|t| t.key == track.key) {
            format!("relinked.{}", uuid::Uuid::new_v4())
        } else {
            track.key.clone()
        };
        tx.execute(
            "UPDATE spoken_tracks SET media=?1,name=?2 WHERE media=?3 AND name=?4",
            params![target, key, old, track.key],
        )?;
        tx.execute(
            "UPDATE spoken_search SET media=?1,name=?2 WHERE media=?3 AND name=?4",
            params![target, key, old, track.key],
        )?;
    }
    Ok(())
}

const LIMIT: usize = 16 * 1024 * 1024;
fn save(conn: &mut Connection, track: Track) -> Result<()> {
    let Track {
        media_id,
        key,
        label,
        language,
        indexed,
        cues,
    } = track;
    ensure!(
        !cues.is_empty()
            && cues.len() <= 100_000
            && !key.is_empty()
            && key.len() <= 160
            && key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
            && !label.trim().is_empty()
            && label.len() <= 1024
            && !label.chars().any(char::is_control)
            && language.as_ref().is_none_or(
                |s| s.len() <= 30 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            )
            && cues.iter().all(|c| c.start >= 0.
                && c.end > c.start
                && c.end <= 31536000.
                && !c.text.trim().is_empty()
                && c.text.len() <= 32000
                && !c.text.contains('\0')),
        "Piste de texte invalide."
    );
    let body = serde_json::to_string(&cues)?;
    ensure!(body.len() <= LIMIT, "Piste trop volumineuse.");
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM spoken_search WHERE media=?1 AND name=?2",
        params![media_id, key],
    )?;
    tx.execute("INSERT OR REPLACE INTO spoken_tracks(media,name,label,language,indexed,cue_count,body) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![media_id,key,label,language,indexed,cues.len() as i64,body])?;
    if indexed {
        let mut insert =
            tx.prepare("INSERT INTO spoken_search(media,name,position,line) VALUES(?1,?2,?3,?4)")?;
        for c in cues {
            insert.execute(params![media_id, key, c.start, c.text])?;
        }
    }
    tx.commit()?;
    Ok(())
}

// The colon is outside the alphabet allowed for subtitle keys. Chapters
// are search hits only and must never appear as playable caption tracks.
const CHAPTERS: &str = ":chapters";
fn chapters_indexed(conn: &Connection, id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM spoken_search WHERE media=?1 AND name=?2)",
        params![id, CHAPTERS],
        |r| r.get(0),
    )?)
}

fn index_chapters(conn: &mut Connection, id: &str, cues: &[Cue]) -> Result<()> {
    ensure!(
        cues.len() <= 10000
            && cues.iter().all(|c| c.start >= 0.0
                && c.end > c.start
                && c.end <= 31536000.0
                && !c.text.trim().is_empty()
                && c.text.len() <= 4096
                && !c.text.contains('\0'))
            && cues.iter().map(|c| c.text.len()).sum::<usize>() <= LIMIT,
        "Chapitres invalides ou trop nombreux."
    );
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM spoken_search WHERE media=?1 AND name=?2",
        params![id, CHAPTERS],
    )?;
    if !cues.is_empty() {
        let mut statement =
            tx.prepare("INSERT INTO spoken_search(media,name,position,line) VALUES(?1,?2,?3,?4)")?;
        for c in cues {
            statement.execute(params![id, CHAPTERS, c.start, c.text])?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn search(conn: &Connection, query: &str) -> Result<Vec<Hit>> {
    // Match prefix tokens only. Raw input is never interpreted as FTS syntax.
    let terms = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .take(16)
        .map(|s| format!("\"{}\"*", s.chars().take(128).collect::<String>()))
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Ok(vec![]);
    }
    // Keep the intermediate rows narrow. A frequent term can match thousands
    // of cues in the first episode, but the best hit in each episode comes first.
    let mut stmt = conn.prepare(
        "WITH hits AS (
        SELECT rowid AS cue_id, media, rank AS score, position,
          row_number() OVER (PARTITION BY media ORDER BY rank,position,rowid) AS hit
        FROM spoken_search WHERE spoken_search MATCH ?1
      ), selected AS (
        SELECT cue_id, score, hit FROM hits ORDER BY hit>1,score,position,cue_id LIMIT 250
      )
      SELECT s.media,s.name,COALESCE(t.label,''),t.language,s.position,s.line
        FROM selected AS h JOIN spoken_search AS s ON s.rowid=h.cue_id
        LEFT JOIN spoken_tracks AS t ON s.media=t.media AND s.name=t.name
        WHERE s.name=?2 OR t.indexed=1 ORDER BY h.hit>1,h.score,s.position,h.cue_id",
    )?;
    let values = stmt
        .query_map([terms.join(" AND "), CHAPTERS.to_owned()], |row| {
            Ok(Hit {
                media_id: row.get(0)?,
                key: row.get(1)?,
                label: row.get(2)?,
                language: row.get(3)?,
                at: row.get(4)?,
                text: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(values)
}

fn read(conn: &Connection, id: &str, key: &str) -> Result<Track> {
    let (label, language, indexed, body): (String, Option<String>, bool, String) = conn.query_row(
        "SELECT label,language,indexed,body FROM spoken_tracks WHERE media=?1 AND name=?2",
        params![id, key],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )?;
    Ok(Track {
        media_id: id.to_owned(),
        key: key.to_owned(),
        label,
        language,
        indexed,
        cues: serde_json::from_str(&body)?,
    })
}

fn tracks(conn: &Connection, id: &str) -> Result<Vec<Info>> {
    let mut stmt=conn.prepare("SELECT name,label,language,indexed,cue_count FROM spoken_tracks WHERE media=?1 ORDER BY label COLLATE NOCASE")?;
    let values = stmt
        .query_map([id], |r| {
            Ok(Info {
                media_id: id.to_owned(),
                key: r.get(0)?,
                label: r.get(1)?,
                language: r.get(2)?,
                indexed: r.get(3)?,
                count: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(values)
}

fn clear(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM spoken_search", [])?;
    tx.execute("UPDATE spoken_tracks SET indexed=0 WHERE indexed!=0", [])?;
    tx.commit()?;
    Ok(())
}

fn remove(conn: &mut Connection, id: &str, key: &str) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM spoken_search WHERE media=?1 AND name=?2",
        params![id, key],
    )?;
    tx.execute(
        "DELETE FROM spoken_tracks WHERE media=?1 AND name=?2",
        params![id, key],
    )?;
    tx.commit()?;
    Ok(())
}

fn matching(file: &Path, target: &Path) -> bool {
    let Some(stem) = file.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    let Some(other) = target.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    if !target
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("vtt") || e.eq_ignore_ascii_case("srt"))
    {
        return false;
    }
    let Some(suffix) = other
        .to_lowercase()
        .strip_prefix(&stem.to_lowercase())
        .map(str::to_owned)
    else {
        return false;
    };
    suffix.is_empty()
        || suffix.starts_with('.')
            && suffix.len() <= 48
            && suffix[1..].split('.').all(|s| {
                !s.is_empty()
                    && s.len() <= 16
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            })
}

fn adjacent(file: &Path, name: &str) -> Result<PathBuf> {
    ensure!(
        !name.contains(['\\', '/', ':', '\0']) && matching(file, Path::new(name)),
        "Nom de sous-titre incorrect."
    );
    let folder = file
        .parent()
        .ok_or_else(|| anyhow::anyhow!("Dossier introuvable."))?;
    let path = folder.join(name);
    let meta = fs::symlink_metadata(&path)?;
    ensure!(
        meta.is_file()
            && !meta.is_symlink()
            && meta.len() <= LIMIT as u64
            && path.canonicalize()?.parent() == Some(folder.canonicalize()?.as_path()),
        "Document local attendu."
    );
    Ok(path)
}
fn nearby(file: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    if let Some(dir) = file.parent() {
        for entry in fs::read_dir(dir)?.flatten() {
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if adjacent(file, &name).is_ok() {
                names.push(name);
            }
            if names.len() == 80 {
                break;
            }
        }
    }
    names.sort();
    Ok(names)
}
fn contents(file: &Path, name: &str) -> Result<String> {
    let path = adjacent(file, name)?;
    let mut text = String::new();
    fs::File::open(path)?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut text)?;
    ensure!(
        text.len() <= LIMIT && !text.contains('\0'),
        "Fichier UTF-8 attendu."
    );
    Ok(text)
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    List { id: String },
    Get { id: String, key: String },
    Remove { id: String, key: String },
    Save { track: Track },
    ChapterStatus { id: String },
    SetChapters { id: String, cues: Vec<Cue> },
    Search { query: String },
    Clear,
    Nearby { id: String },
    Read { id: String, name: String },
}
fn ensure_known(conn: &Connection, id: &str) -> Result<()> {
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM library_cache WHERE id=?1)
        OR EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done')
        OR EXISTS(SELECT 1 FROM saved_links WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?;
    ensure!(known, "Le titre n’est plus dans la bibliothèque.");
    Ok(())
}
fn perform(state: &AppState, action: Action) -> Result<serde_json::Value> {
    use serde_json::{to_value, Value};
    match action {
        Action::Nearby { id } => {
            return Ok(to_value(nearby(
                &registered(state, id).map_err(anyhow::Error::msg)?,
            )?)?)
        }
        Action::Read { id, name } => {
            return Ok(to_value(contents(
                &registered(state, id).map_err(anyhow::Error::msg)?,
                &name,
            )?)?)
        }

        _ => (),
    }
    let mut conn = state.db().connection();
    ensure_schema(&conn)?;
    match action {
        Action::List { id } => return Ok(to_value(tracks(&conn, &id)?)?),
        Action::Get { id, key } => return Ok(to_value(read(&conn, &id, &key)?)?),
        Action::Remove { id, key } => remove(&mut conn, &id, &key)?,
        Action::ChapterStatus { id } => return Ok(to_value(chapters_indexed(&conn, &id)?)?),
        Action::SetChapters { id, cues } => {
            if !cues.is_empty() {
                ensure_known(&conn, &id)?;
            }
            index_chapters(&mut conn, &id, &cues)?;
        }
        Action::Save { track } => {
            ensure_known(&conn, &track.media_id)?;
            save(&mut conn, track)?;
        }
        Action::Search { query } => return Ok(to_value(search(&conn, &query)?)?),
        Action::Clear => clear(&mut conn)?,
        _ => unreachable!(),
    }
    Ok(Value::Null)
}
#[tauri::command]
pub async fn caption_library(
    state: tauri::State<'_, AppState>,
    action: Action,
) -> Result<serde_json::Value, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move||perform(&state,action)).await.map_err(|e|e.to_string())?
        .map_err(|_|"Piste introuvable, illisible ou trop volumineuse. Vérifiez le fichier et son encodage UTF-8.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frequent_words_do_not_hide_the_next_episode() {
        let mut conn = Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();
        let mut a = sample("a", "fr");
        a.cues = (0..300)
            .map(|i| Cue {
                start: i as f64,
                end: (i + 1) as f64,
                text: "Leçon".into(),
            })
            .collect();
        save(&mut conn, a).unwrap();
        save(&mut conn, sample("b", "fr")).unwrap();
        let hits = search(&conn, "lecon").unwrap();
        assert_eq!(hits.len(), 250);
        assert!(hits
            .iter()
            .take(2)
            .any(|h| h.media_id == "b" && h.at == 1.501));
    }
    fn sample(id: &str, language: &str) -> Track {
        Track {
            media_id: id.into(),
            key: "manual.1".into(),
            label: "Notes et parole".into(),
            language: Some(language.to_owned()),
            indexed: true,
            cues: vec![
                Cue {
                    start: 1.501,
                    end: 3.5,
                    text: "Leçon de la semaine.".into(),
                },
                Cue {
                    start: 9.,
                    end: 10.,
                    text: "Fin".into(),
                },
            ],
        }
    }
    #[test]
    fn indexed_chapters_are_searchable_not_subtitles_and_follow_catalog_lifetime() {
        let (state, _dir, old, new) = catalog_fixture();
        let indexed = |id: &str| {
            perform(
                &state,
                serde_json::from_value(serde_json::json!({"type":"chapterStatus","id":id}))
                    .unwrap(),
            )
            .unwrap()
        };
        let chapters = |id: &str, start: f64| {
            perform(
                &state,
                serde_json::from_value(serde_json::json!({"type":"setChapters","id":id,
            "cues":[{"start":start,"end":40.0,"text":"L’été à Montréal"}]}))
                .unwrap(),
            )
        };
        assert_eq!(indexed("new"), false);
        assert!(chapters("unknown", 30.).is_err());
        chapters("new", 20.).unwrap();
        chapters("new", 21.).unwrap();
        assert!(chapters("new", -1.).is_err());
        assert_eq!(indexed("new"), true);
        {
            let db = state.db().connection();
            let hits = search(&db, "ete mont").unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].at, 21.);
            assert_eq!(tracks(&db, "new").unwrap().len(), 1);
        }
        state.db().record_missing(&["old".into()]).unwrap();
        state.relink_index("old", &old, "new", &new, 3).unwrap();
        assert_eq!(indexed("new"), false);
        assert_eq!(indexed("old"), true);
        perform(&state, Action::Clear).unwrap();
        assert_eq!(indexed("old"), false);
        assert_eq!(tracks(&state.db().connection(), "old").unwrap().len(), 2);
        chapters("old", 20.).unwrap();
        state
            .remove_library_media(&["old".to_owned()].into_iter().collect(), &[], &[])
            .unwrap();
        assert_eq!(indexed("old"), false);
    }

    fn catalog_fixture() -> (AppState, tempfile::TempDir, String, String) {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.mp3").to_string_lossy().into_owned();
        let new = dir.path().join("new.mp3").to_string_lossy().into_owned();
        std::fs::write(&new, b"abc").unwrap();
        {
            let mut conn = state.db().connection();
            ensure_schema(&conn).unwrap();
            for (id, path) in [("old", &old), ("new", &new)] {
                conn.execute("INSERT INTO library_cache(id,path,kind,source,title,uploader,size_bytes,created_at,updated_at)
                    VALUES(?1,?2,'audio','unknown','Example','Creator',3,'','')",params![id,path]).unwrap();
                save(&mut conn, sample(id, if id == "old" { "fr" } else { "en" })).unwrap();
            }
        }
        (state, dir, old, new)
    }

    #[test]
    fn catalog_delete_removes_only_the_chosen_text_and_search_index() {
        let (state, _dir, _, _) = catalog_fixture();
        let ids = ["old".to_string()].into_iter().collect();
        state.remove_library_media(&ids, &[], &[]).unwrap();
        let conn = state.db().connection();
        assert!(tracks(&conn, "old").unwrap().is_empty());
        assert_eq!(tracks(&conn, "new").unwrap().len(), 1);
        assert_eq!(search(&conn, "leçon").unwrap().len(), 1);
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM spoken_search WHERE media='old'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
    #[test]
    fn catalog_relink_keeps_distinct_tracks_even_with_the_same_key() {
        let (state, _dir, old, new) = catalog_fixture();
        state.db().record_missing(&["old".into()]).unwrap();
        state.relink_index("old", &old, "new", &new, 3).unwrap();
        let conn = state.db().connection();
        assert!(tracks(&conn, "new").unwrap().is_empty());
        assert_eq!(tracks(&conn, "old").unwrap().len(), 2);
        assert_eq!(
            read(&conn, "old", "manual.1").unwrap().language.as_deref(),
            Some("fr")
        );
        let hits = search(&conn, "leçon").unwrap();
        assert_eq!(hits.len(), 2);
        assert!(hits.iter().all(|h| h.media_id == "old"));
        assert_ne!(hits[0].key, hits[1].key);
    }
    #[test]
    fn finds_both_episodes_and_clears_only_the_index() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();
        for id in ["a", "b"] {
            save(&mut conn, sample(id, "fr")).unwrap();
        }
        let results = search(&conn, "SEMAI lecon").unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].at, 1.501);
        assert_eq!(results[0].language.as_deref(), Some("fr"));
        assert!(search(&conn, "' OR * NOT").unwrap().is_empty());
        save(&mut conn, sample("b", "fr")).unwrap();
        assert_eq!(search(&conn, "leçon").unwrap().len(), 2);
        clear(&mut conn).unwrap();
        assert!(search(&conn, "leçon").unwrap().is_empty());
        let track = read(&conn, "a", "manual.1").unwrap();
        assert_eq!(track.cues.len(), 2);
        assert!(!track.indexed);
        save(&mut conn, sample("a", "fr")).unwrap();
        remove(&mut conn, "a", "manual.1").unwrap();
        assert!(read(&conn, "a", "manual.1").is_err());
        assert!(search(&conn, "leçon").unwrap().is_empty());
        assert!(read(&conn, "b", "manual.1").is_ok());
    }
    #[test]
    fn invalid_cues_do_not_remove_previous_version() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();
        save(&mut conn, sample("a", "fr")).unwrap();
        let mut bad = sample("a", "fr");
        bad.cues[0].start = 90.;
        assert!(save(&mut conn, bad).is_err());
        assert_eq!(search(&conn, "leçon").unwrap().len(), 1);
    }
    #[test]
    fn adjacent_track_must_belong_to_the_same_file() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "lesson.mp4",
            "lesson.srt",
            "lesson.fr-FR.VTT",
            "lesson final.srt",
            "lesson.srt.exe",
            "lessons.srt",
            "other.vtt",
            "lesson.txt",
        ] {
            std::fs::write(dir.path().join(name), b"captions").unwrap();
        }
        let file = dir.path().join("lesson.mp4");
        let list = nearby(&file).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(contents(&file, "lesson.srt").unwrap(), "captions");
        for name in [
            "..\\lesson.srt",
            "lesson final.srt",
            "other.vtt",
            "lesson.txt",
            "lesson.mp4",
            "lesson.srt:alternate",
        ] {
            assert!(contents(&file, name).is_err());
        }
    }
}
