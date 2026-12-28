//! Read-only storage review. Cleanup is limited to the in-memory playback cache.
use crate::{
    commands::safe_local_path,
    intake,
    media::{self, BinaryKind},
    state::{AppState, JobState},
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

fn partial_files(dir: &Path, job_ids: &HashSet<String>) -> std::io::Result<(u64, usize)> {
    let mut bytes = 0u64;
    let mut count = 0;
    if dir.is_symlink() {
        return Ok((0, 0));
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some((owner, tail)) = name.split_once("__") else {
            continue;
        };
        if job_ids.contains(owner)
            && [".part", ".ytdl", ".tmp", ".temp"]
                .iter()
                .any(|ext| tail.ends_with(ext))
            && entry.file_type()?.is_file()
        {
            bytes = bytes.saturating_add(entry.metadata()?.len());
            count += 1;
        }
    }
    Ok((bytes, count))
}

fn file_length(file: &Path) -> Result<u64, &'static str> {
    let meta = file.symlink_metadata().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "missing"
        } else {
            "access"
        }
    })?;
    if !meta.is_file() {
        return Err("access");
    }
    if meta.len() == 0 {
        return Err("empty");
    }
    fs::File::open(file).map_err(|_| "access")?;
    Ok(meta.len())
}

fn playable(streams: &[(&str, bool)]) -> bool {
    streams
        .iter()
        .any(|(kind, cover)| !*cover && matches!(*kind, "audio" | "video"))
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    cache: u64,
    partial: u64,
    fragments: usize,
    jobs: usize,
    unavailable: usize,
    audio: Option<u64>,
    video: Option<u64>,
    shared: bool,
    copy_ids: Vec<String>,
}
fn volume(p: &Path) -> Option<String> {
    let path = p
        .ancestors()
        .find(|a| a.exists())
        .and_then(|a| a.canonicalize().ok())
        .unwrap_or_else(|| p.into());
    Some(
        path.components()
            .next()?
            .as_os_str()
            .to_string_lossy()
            .to_ascii_lowercase(),
    )
}
#[tauri::command]
pub async fn storage_overview(state: tauri::State<'_, AppState>) -> Result<Overview, String> {
    let state = state.inner().clone();
    let mut result=tokio::task::spawn_blocking(move||->Result<Overview,String>{
        let mut r=Overview::default();
        // Use the same provenance as removable_download. Adding a link to
        // an import (or reattaching a missing title to an original file)
        // does not make that file a disposable copy.
        {
            let conn=state.db().connection();
            let mut query=conn.prepare("SELECT d.id FROM saved_links l
                JOIN downloads d ON d.id=l.id
                WHERE d.status='done' AND length(d.path)>0
                AND NOT EXISTS (SELECT 1 FROM library_options WHERE key='relinked_import:' || d.id)")
                .map_err(|e|e.to_string())?;
            r.copy_ids=query.query_map([],|row|row.get(0))
                .map_err(|e|e.to_string())?.collect::<rusqlite::Result<_>>().map_err(|e|e.to_string())?;
        }
        let audio=intake::destination(&state,"audio",None)?;
        let video=intake::destination(&state,"video",None)?;
        r.audio=intake::free_space(&audio);r.video=intake::free_space(&video);r.shared=volume(&audio)==volume(&video);
        let mut roots=HashMap::<PathBuf,HashSet<String>>::new();
        for job in state.queue_snapshot(){
            if !matches!(job.state,JobState::Paused|JobState::Error|JobState::Queued){continue}
            r.jobs+=1;
            let dir=job.folder_path.map(PathBuf::from).unwrap_or_else(||if job.target.as_str()=="audio"{audio.clone()}else{video.clone()});
            roots.entry(dir).or_default().insert(job.id);
        }
        for (dir,ids) in roots{
            match partial_files(&dir,&ids){
                Ok((bytes,count))=>{r.partial=r.partial.saturating_add(bytes);r.fragments+=count;},
                Err(_) =>r.unavailable+=1
            }
        }
        Ok(r)
    }).await.map_err(|e|e.to_string())??;
    result.cache = crate::online::streams::buffer_bytes(false).await;
    Ok(result)
}

#[tauri::command]
pub async fn storage_evict() -> u64 {
    crate::online::streams::buffer_bytes(true).await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    id: String,
    state: &'static str,
    bytes: Option<u64>,
    seconds: Option<u64>,
}

static READERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

#[tauri::command]
pub async fn storage_check(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> Result<Vec<Access>, String> {
    if ids.len() > 40 {
        return Err("Vérifiez les titres par groupes de 40.".into());
    }
    let entries = state
        .db()
        .selected_media_files(&ids.into_iter().collect())
        .map_err(|_| "La sélection a changé. Actualisez la bibliothèque.")?;
    let binary = media::binary_path(&app, BinaryKind::Ffprobe)
        .filter(|p| p.is_file())
        .ok_or("FFprobe doit être installé pour vérifier les pistes.")?;
    let mut results = Vec::with_capacity(entries.len());
    let mut tasks = tokio::task::JoinSet::new();
    for crate::db::IndexedFile { id, path, snapshot } in entries {
        let binary = binary.clone();
        tasks.spawn(async move {
            let _reader = READERS.acquire().await;
            let mut r = Access {
                id,
                state: "access",
                bytes: None,
                seconds: None,
            };
            let Some(file) = path else {
                r.state = "online";
                return r;
            };
            let Ok(local) = safe_local_path(&file) else {
                return r;
            };
            let Ok(length) = tokio::task::spawn_blocking(move || file_length(&local)).await else {
                return r;
            };
            match length {
                Ok(bytes) => r.bytes = Some(bytes),
                Err(reason) => {
                    r.state = reason;
                    return r;
                }
            }
            r.state = "unreadable";
            if let Ok(report) = media::probe_file(&binary, Path::new(&file)).await {
                let streams: Vec<_> = report
                    .meta
                    .streams
                    .iter()
                    .map(|s| (s.kind.as_str(), Some(s.index) == report.meta.cover_stream))
                    .collect();
                if playable(&streams) {
                    let confirmed = tokio::task::spawn_blocking(move || {
                        Path::new(&file)
                            .symlink_metadata()
                            .is_ok_and(|meta| meta.is_file() && snapshot.matches(&meta))
                    })
                    .await
                    .unwrap_or(false);
                    if confirmed {
                        r.state = "ready";
                        r.seconds = report.meta.duration_sec;
                    } else {
                        r.state = "changed";
                    }
                }
            }
            r
        });
    }
    while let Some(task) = tasks.join_next().await {
        results.push(task.map_err(|e| e.to_string())?);
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_only_our_paused_partial_files_and_never_deletes_bytes() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "job__song.mp3.part",
            "job__song.mp3.ytdl",
            "other__song.mp3.part",
            "job__song.mp3",
            "notes.tmp",
        ] {
            std::fs::write(dir.path().join(name), [1_u8; 4]).unwrap();
        }
        let ids = HashSet::from(["job".to_string()]);
        let (bytes, count) = partial_files(dir.path(), &ids).unwrap();
        assert_eq!((bytes, count), (8, 2));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 5);
    }
    #[test]
    fn absence_empty_and_regular_files_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Signal.wav");
        assert_eq!(file_length(&path), Err("missing"));
        std::fs::write(&path, []).unwrap();
        assert_eq!(file_length(&path), Err("empty"));
        std::fs::write(&path, [11_u8; 44]).unwrap();
        assert_eq!(file_length(&path), Ok(44));
        assert!(file_length(dir.path()).is_err());
    }
    #[test]
    fn test_offline_media_requires_a_real_audio_or_video_track() {
        assert!(!playable(&[("video", true), ("subtitle", false)]));
        assert!(playable(&[("video", true), ("audio", false)]));
        assert!(playable(&[("video", false)]));
    }
}
