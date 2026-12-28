//! Resolve destinations and copies locally. No path, URL, user-supplied
//! database ID or list of media is returned to the browser.
use super::{Choice, Destination, Track};
use crate::state::{AppState, TargetKind};
use serde_json::{json, Value};

use std::{collections::HashMap, sync::LazyLock};
use uuid::Uuid;

static CONNECTION: LazyLock<Uuid> = LazyLock::new(Uuid::new_v4);
fn token(category: &str, id: &str) -> String {
    Uuid::new_v5(&CONNECTION, format!("{category}:{id}").as_bytes()).to_string()
}

// Extractor metadata may default to a playback URL. Keep credentials, file
// paths and temporary links out of tickets, browser replies and saved titles.
pub(super) fn metadata(raw: &str, fallback: &str) -> String {
    let value = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = value.to_ascii_lowercase().replace(' ', "");
    if value.is_empty()
        || value.chars().any(char::is_control)
        || [
            "://",
            "file:",
            "blob:",
            "data:",
            ":\\",
            "\\\\",
            ":/",
            "authorization:",
            "cookie:",
            "cookie=",
            "token=",
            "secret=",
            "key=",
            "sig=",
            "signature=",
            "auth=",
            "jwt=",
            "sessionid=",
            "session=",
            "password=",
        ]
        .iter()
        .any(|marker| lower.contains(marker))
        || value.to_ascii_lowercase().contains("bearer ")
    {
        return fallback.to_owned();
    }
    value
}

fn label(raw: &str, fallback: &str) -> String {
    let value = metadata(raw, fallback);
    if value.contains(['\\', '/']) {
        return fallback.to_owned();
    }
    value.chars().take(90).collect()
}

pub(super) fn settings(state: &AppState) -> Value {
    let (Ok(lists), Ok(folders), Ok(profiles)) = (
        state.playlists(),
        state.folders(),
        crate::intake::profiles(state),
    ) else {
        return json!({"error":"destination"});
    };
    // Keep the single message below Chrome's reply limit even for imported lists.
    let visible_lists = lists
        .iter()
        .take(800)
        .map(|p| {
            json!({
                "id":token("playlist",&p.id), "name":label(&p.name,"Playlist")
            })
        })
        .collect::<Vec<_>>();
    let visible_folders = folders
        .iter()
        .take(300)
        .map(|f| {
            json!({
                "id":token("folder",&f.id), "name":label(&f.name,"Dossier"),"kind":f.kind
            })
        })
        .collect::<Vec<_>>();
    let profiles = profiles
        .into_iter()
        .take(50)
        .map(|p| {
            json!({
                "id":token("profile",&p.id), "name":label(&p.name,"Profil"),"kind":p.kind,
                "height":p.height, "bitrate":p.bitrate, "format":p.format,
                "playlist":p.playlist_id.as_deref().map(|id|token("playlist",id)),
                "folder":p.folder_id.as_deref().map(|id|token("folder",id)), "fallback":p.fallback
            })
        })
        .collect::<Vec<_>>();
    json!({"ok":true,"profiles":profiles,"playlists":visible_lists,"folders":visible_folders,
        "truncated":lists.len()>800 || folders.len()>300})
}

pub(super) fn resolve_list(
    state: &AppState,
    wire: Option<&str>,
) -> Result<Option<String>, &'static str> {
    let Some(wire) = wire else { return Ok(None) };
    state
        .playlists()
        .map_err(|_| "destination")?
        .into_iter()
        .take(800)
        .find(|p| token("playlist", &p.id) == wire)
        .map(|p| Some(p.id))
        .ok_or("destination")
}

impl Destination {
    pub(super) fn resolve(&self, state: &AppState) -> Result<Self, &'static str> {
        let folder = |wire: &Option<String>, kind: &str| -> Result<Option<String>, &'static str> {
            let Some(wire) = wire else { return Ok(None) };
            state
                .folders()
                .map_err(|_| "destination")?
                .into_iter()
                .take(300)
                .find(|f| token("folder", &f.id) == *wire && (f.kind == kind || f.kind == "mixed"))
                .map(|f| Some(f.id))
                .ok_or("destination")
        };
        Ok(Self {
            playlist: resolve_list(state, self.playlist.as_deref())?,
            audio: folder(&self.audio, "audio")?,
            video: folder(&self.video, "video")?,
        })
    }

    pub(super) fn folder(&self, target: &TargetKind) -> Option<&str> {
        match target {
            TargetKind::Audio => self.audio.as_deref(),
            TargetKind::Video => self.video.as_deref(),
        }
    }

    // Sum both roots when they share a volume. Never send a local path or
    // the contents of a volume to the extension.
    pub(super) fn check_space<'a>(
        &self,
        state: &AppState,
        choices: impl Iterator<Item = (&'a Track, &'a Choice)>,
    ) -> Result<(), &'static str> {
        let mut by_kind = HashMap::<&str, (Option<&str>, u64)>::new();
        for (track, choice) in choices {
            let total = by_kind
                .entry(choice.target.as_str())
                .or_insert((self.folder(&choice.target), 0));
            total.1 = total.1.saturating_add(crate::intake::space_required(
                track.required_bytes(choice),
                true,
            ));
        }
        let mut volumes = HashMap::new();
        for (kind, (folder, required)) in by_kind {
            let dir = crate::intake::destination(state, kind, folder).map_err(|_| "destination")?;
            if let Some(free) = crate::intake::free_space(&dir) {
                let volume = dir
                    .components()
                    .next()
                    .map(|c| c.as_os_str().to_string_lossy().to_lowercase());
                let used = volumes.entry(volume).or_insert(0u64);
                *used = used.saturating_add(required);
                if *used > free {
                    return Err("space");
                }
            }
        }
        Ok(())
    }
}

pub(super) fn playable(path: Option<&str>) -> bool {
    path.and_then(|p| std::fs::metadata(p).ok())
        .is_some_and(|m| m.is_file() && m.len() > 0)
}

pub(super) fn local_copy(state: &AppState, track: &Track, target: &TargetKind) -> Option<String> {
    let kind = target.as_str();
    // A cleared history sets queue_hidden. The file and part still live in
    // downloads. An unrelated import with only the same title is never a match.
    let candidates = {
        let db = state.db().connection();
        let mut query = db
            .prepare_cached(
                "WITH files(id,path,page,video,selection) AS (
                    SELECT id,path,COALESCE(url,webpage_url),video_id,playlist_items
                    FROM downloads WHERE status='done' AND playlist_total IS NULL AND kind=?1
                    UNION ALL
                    SELECT l.id,l.path,COALESCE(e.page,l.webpage_url),COALESCE(e.source_video,l.video_id),CAST(e.part AS TEXT)
                    FROM library_cache l LEFT JOIN collection_entries e ON e.media_id=l.id
                    WHERE l.kind=?1 AND l.id NOT IN (SELECT id FROM downloads)
                 )
                 SELECT f.id,f.path,f.page,f.video,f.selection,s.data FROM files f
                 LEFT JOIN saved_links s ON s.id=f.id AND s.kind=?1
                 WHERE f.id NOT IN (SELECT id FROM missing_media) AND
                   (s.url=?2 OR f.page=?2 OR
                     (?3<>'' AND (f.video=?3 OR json_extract(s.data,'$.videoId')=?3)))",
            )
            .ok()?;
        let rows = query
            .query_map(rusqlite::params![kind, track.url, track.id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .ok()?;
        rows.filter_map(Result::ok).collect::<Vec<_>>()
    };
    for (id, path, url, video, selection, data) in candidates {
        // The repaired card is authoritative. An old URL, video ID or part
        // from transfer history must not override the user's new reference.
        let (url, video, selection, repaired) = if let Some(data) = data {
            let Ok(link) = serde_json::from_str::<crate::online::SavedLink>(&data) else {
                continue;
            };
            let Ok(selected) = crate::commands::post_selection(
                crate::instagram::media(&link.url),
                link.part,
                link.video_id.as_deref(),
            ) else {
                continue;
            };
            let changed = url.as_deref() != Some(link.url.as_str());
            (Some(link.url), link.video_id, selected, changed)
        } else {
            (url, video, selection, false)
        };
        if !track.same_entry(video.as_deref(), selection.as_deref())
            || video
                .as_deref()
                .filter(|v| !v.is_empty())
                .is_some_and(|v| !track.id.is_empty() && v != track.id)
        {
            continue;
        }
        let Some(raw) = url else { continue };
        let exact = raw == track.url
            || crate::online::stable_url(&raw).as_deref() == Ok(track.url.as_str());
        let alias = !repaired
            && !track.id.is_empty()
            && video.as_deref() == Some(track.id.as_str())
            && crate::media::infer_source_from_url(&track.url).is_some_and(|service| {
                matches!(
                    service,
                    "youtube" | "instagram" | "twitter" | "tiktok" | "soundcloud"
                ) && crate::media::infer_source_from_url(&raw) == Some(service)
            });
        if (exact || alias) && playable(path.as_deref()) {
            return Some(id);
        }
    }
    None
}

pub(super) fn identity(track: &Track) -> String {
    if crate::media::html5::is_key(&track.id) {
        return token("identity", &format!("{}\nhtml5\n{}", track.url, track.id));
    }
    token(
        "identity",
        &format!(
            "{}\n{}\n{}",
            track.url,
            track.selection.as_deref().unwrap_or_default(),
            track.id
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chrome::tests::sample_track;
    use crate::{
        db::{Database, FolderRecord},
        state::{DownloadJob, JobState, PlaylistEdit, Source},
    };

    #[test]
    fn metadata_is_plain_text_not_a_private_endpoint() {
        for value in [
            "https://example.org/clip?token=private",
            r"C:\Users\someone",
            "token=hidden",
            "Authorization: Bearer hidden",
            "Cookie: test",
        ] {
            assert_eq!(label(value, "Média"), "Média");
        }
        assert_eq!(label("  Pistes  ", "Média"), "Pistes");
        assert_eq!(metadata("AC/DC  en\nconcert", ""), "AC/DC en concert");
    }

    #[test]
    fn history_cleanup_preserves_the_right_copy_and_losing_the_file_allows_retry() {
        let state = AppState::from_database(Database::memory().unwrap());
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("title.mp4");
        std::fs::write(&file, b"media").unwrap();
        let track = sample_track();
        let mut job = DownloadJob::new(
            "episode1".into(),
            track.url.clone(),
            Source::Twitter,
            TargetKind::Video,
        );
        job.video_id = Some(track.id.clone());
        job.playlist_items = Some("1".into());
        job.path = Some(file.to_string_lossy().into_owned());
        job.state = JobState::Done;
        state.enqueue_job(job).unwrap();
        state.remove_job("episode1").unwrap();
        assert!(state.queue_snapshot().is_empty());
        assert_eq!(
            local_copy(&state, &track, &TargetKind::Video).as_deref(),
            Some("episode1")
        );
        assert!(local_copy(&state, &track, &TargetKind::Audio).is_none());
        let mut second = track.clone();
        second.part = Some(2);
        second.selection = Some("2".into());
        assert!(local_copy(&state, &second, &TargetKind::Video).is_none());
        std::fs::remove_file(file).unwrap();
        assert!(local_copy(&state, &track, &TargetKind::Video).is_none());
    }

    #[test]
    fn batch_member_follows_a_moved_player_and_releases_the_former_source_on_repair() {
        let state = AppState::from_database(Database::memory().unwrap());
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("clip.mp4");
        std::fs::write(&file, b"abc").unwrap();
        let mut b = sample_track();
        b.url = "https://example.org/multiple".into();
        b.id = format!("kava-html5-v1-{}", "b".repeat(64));
        // The original download came from the second player. It is now first.
        b.part = Some(1);
        b.selection = Some("1".into());
        let kind = TargetKind::Video;
        {
            let db = state.db().connection();
            db.execute("INSERT INTO library_cache(id,path,kind,source,title,uploader,size_bytes,created_at,updated_at)
                  VALUES('clip',?1,'video','unknown','Clip','Test',3,'','')",[file.to_str().unwrap()]).unwrap();
            db.execute(
                "INSERT INTO collection_entries(job_id,seq,media_id,page,source_video,part)
                  VALUES('batch',0,'clip',?1,?2,2)",
                rusqlite::params![b.url, b.id],
            )
            .unwrap();
        }
        let matches = |track: &Track| local_copy(&state, track, &kind).as_deref() == Some("clip");
        assert!(matches(&b));
        let mut c = b.clone();
        c.id = format!("kava-html5-v1-{}", "c".repeat(64));
        c.part = Some(2);
        c.selection = Some("2".into());
        assert!(!matches(&c));
        crate::online::save_record(&state, b.saved(&kind), Some("clip")).unwrap();
        crate::online::replace_source(&state, "clip", &c.url, c.part, Some(c.id.clone())).unwrap();
        assert!(matches(&c));
        assert!(!matches(&b));
        let selected = crate::intake::collection_members(&state, "batch")
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(selected.video_id.as_deref(), Some(c.id.as_str()));
        let new_b = crate::online::save_link(&state, b.saved(&kind)).unwrap();
        assert_ne!(new_b.id, "clip");
        state.forget_page("clip").unwrap();
        assert!(!matches(&b) && !matches(&c));
        let removed = crate::intake::collection_members(&state, "batch")
            .unwrap()
            .pop()
            .unwrap();
        assert!(removed.url.is_none() && removed.video_id.is_none() && removed.part.is_none());
    }

    fn repaired_copy(downloaded: bool) {
        let state = AppState::from_database(Database::memory().unwrap());
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("video.mp4");
        std::fs::write(&file, b"abc").unwrap();
        let path = file.to_str().unwrap();
        let old = sample_track();
        let kind = TargetKind::Video;
        if downloaded {
            let mut job = DownloadJob::new(
                "copy".into(),
                old.url.clone(),
                Source::Twitter,
                kind.clone(),
            );
            job.path = Some(path.into());
            job.video_id = Some(old.id.clone());
            job.playlist_items = old.selection.clone();
            job.state = JobState::Done;
            state.enqueue_job(job).unwrap();
            state.remove_job("copy").unwrap();
        } else {
            state.db().connection().execute(
                "INSERT INTO library_cache(id,path,kind,source,title,uploader,size_bytes,created_at,updated_at,webpage_url,video_id)
                 VALUES('copy',?1,'video','twitter','Title','Creator',3,'','',?2,?3)",
                 rusqlite::params![path,old.url,old.id]
            ).unwrap();
        }
        crate::online::save_record(&state, old.saved(&kind), Some("copy")).unwrap();
        let matches = |track: &Track| local_copy(&state, track, &kind).as_deref() == Some("copy");
        let change = |track: &Track| {
            crate::online::replace_source(
                &state,
                "copy",
                &track.url,
                track.part,
                Some(track.id.clone()),
            )
            .unwrap()
        };
        assert!(matches(&old));
        let mut current = old.clone();
        current.url = "https://x.com/b/status/45".into();
        current.id = "456".into();
        current.part = Some(2);
        current.selection = Some("2".into());
        change(&current);
        assert_eq!((matches(&old), matches(&current)), (false, true));
        let mut wrong = current.clone();
        wrong.part = Some(1);
        wrong.selection = Some("1".into());
        assert!(!matches(&wrong));
        wrong = current.clone();
        wrong.id = "other".into();
        assert!(!matches(&wrong));
        assert!(local_copy(&state, &current, &TargetKind::Audio).is_none());
        // A replacement can also keep the old extractor ID and part. Do not
        // let the provider-alias rule bring the former URL back.
        let mut moved = old.clone();
        moved.url = "https://x.com/a/status/789".into();
        change(&moved);
        assert_eq!((matches(&moved), matches(&old)), (true, false));
        let mut story = current.clone();
        story.url = "https://www.instagram.com/stories/highlights/123/".into();
        story.id = "987".into();
        story.selection = Some("stories:987".into());
        change(&story);
        story.part = Some(3);
        assert!(matches(&story));
        story.id = "988".into();
        story.selection = Some("stories:988".into());
        assert!(!matches(&story));
    }

    #[test]
    fn repaired_download_replaces_previous_source_and_keeps_story_identity() {
        repaired_copy(true);
    }

    #[test]
    fn repaired_import_replaces_previous_source_and_keeps_story_identity() {
        repaired_copy(false);
    }

    #[test]
    fn destination_scope_never_leaks_a_path_or_accepts_another_type() {
        let state = AppState::from_database(Database::memory().unwrap());
        state
            .upsert_folder(&FolderRecord {
                id: "source-folder-123".into(),
                name: "Radio".into(),
                path: "C:/private/audio".into(),
                kind: "audio".into(),
                created_at: "now".into(),
                updated_at: "now".into(),
            })
            .unwrap();
        state
            .edit_playlist(PlaylistEdit::Create {
                name: "Cours".to_owned(),
                ids: vec![],
            })
            .unwrap();
        let options = settings(&state);
        let wire = options.to_string();
        assert!(wire.contains("Cours") && wire.contains("Radio"));
        assert!(!wire.contains("private") && !wire.contains("source-folder-123"));
        let token = options["folders"][0]["id"].as_str().unwrap().to_string();
        let ok = Destination {
            audio: Some(token.clone()),
            ..Default::default()
        };
        assert_eq!(
            ok.resolve(&state).unwrap().audio.as_deref(),
            Some("source-folder-123")
        );
        for id in [
            token.to_owned(),
            "source-folder-123".to_owned(),
            "C:/private/video".to_owned(),
        ] {
            let invalid = Destination {
                video: Some(id),
                ..Default::default()
            };
            assert!(invalid.resolve(&state).is_err());
        }
        state.delete_folder("source-folder-123").unwrap();
        assert!(ok.resolve(&state).is_err());
    }
}
