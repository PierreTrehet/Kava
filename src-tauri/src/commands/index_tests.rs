use super::{
    index, scan_index, AppState, FolderRecord, LibraryItem, PlaylistEdit, PreferencesRecord,
};
use crate::{db::Database, path_utils::normalize_path};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};

fn profile(root: &Path) -> AppState {
    let state = AppState::from_database(Database::memory().unwrap());
    let tracks = root.join("Tracks");
    let clips = root.join("Tracks-long");
    for dir in [&tracks, &clips] {
        fs::create_dir_all(dir.join("Nested")).unwrap();
        write_wave(&dir.join("Nested/one.wav"), 1);
    }
    state
        .save_preferences(&PreferencesRecord {
            audio_dir: Some(normalize_path(&tracks)),
            video_dir: Some(normalize_path(&clips)),
            ..Default::default()
        })
        .unwrap();
    state
}

fn write_wave(path: &Path, seconds: u32) {
    let len = seconds * 8000;
    let mut bytes = b"RIFF".to_vec();
    bytes.extend((36 + len).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(16u32.to_le_bytes());
    bytes.extend([1, 0, 1, 0]);
    bytes.extend(8000u32.to_le_bytes());
    bytes.extend(8000u32.to_le_bytes());
    bytes.extend([1, 0, 8, 0]);
    bytes.extend(b"data");
    bytes.extend(len.to_le_bytes());
    bytes.resize((44 + len) as usize, 128);
    fs::write(path, bytes).unwrap();
}

fn folder(state: &AppState, tail: &str) -> index::IndexFolder {
    index::status(state)
        .unwrap()
        .into_iter()
        .find(|f| Path::new(&f.path).ends_with(tail))
        .unwrap()
}

async fn wait_for_change(state: &AppState, tail: &str) {
    let start = Instant::now();
    while folder(state, tail).state != "changed" {
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "no change received for {tail}: {:?}",
            index::status(state)
        );
        tokio::time::sleep(Duration::from_millis(12)).await;
    }
}

async fn refresh(state: &AppState, scope: Option<&str>) -> Vec<LibraryItem> {
    scan_index(state, scope, None).await.unwrap()
}

#[tokio::test]
async fn fresh_then_incremental_scan_tracks_nested_edits_and_retains_a_clean_neighbour() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    assert_eq!(folder(&state, "Tracks").state, "pending");
    let before = refresh(&state, None).await;
    assert_eq!(before.len(), 2);
    let tracked = before
        .iter()
        .find(|f| Path::new(&f.path).ends_with("Tracks/Nested/one.wav"))
        .unwrap();
    assert_eq!(tracked.duration_sec, Some(1));
    assert!(folder(&state, "Tracks").watched);
    assert_eq!(folder(&state, "Tracks").available, 1);
    let unchanged = refresh(&state, None).await;
    assert_eq!(unchanged.len(), 2);
    for name in ["Tracks", "Tracks-long"] {
        assert_eq!(folder(&state, name).passes, 1);
    }
    let row = state
        .cached_library_items()
        .unwrap()
        .into_iter()
        .find(|r| r.id != tracked.id)
        .unwrap();
    write_wave(&tmp.path().join("Tracks/Nested/one.wav"), 3);
    wait_for_change(&state, "Tracks").await;
    let after = refresh(&state, None).await;
    assert_eq!(
        after
            .iter()
            .find(|f| f.id == tracked.id)
            .unwrap()
            .duration_sec,
        Some(3)
    );
    assert_eq!(folder(&state, "Tracks").passes, 2);
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
    assert!(state.cached_library_items().unwrap().contains(&row));
}

#[tokio::test]
async fn retry_is_scoped_to_a_declared_root_and_keeps_unrelated_pending_work() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let before = refresh(&state, None).await;
    let id = folder(&state, "Tracks").id;
    for dir in ["Tracks", "Tracks-long"] {
        write_wave(&tmp.path().join(dir).join("Nested/two.wav"), 2);
    }
    wait_for_change(&state, "Tracks-long").await;
    assert!(scan_index(&state, Some(&normalize_path(tmp.path())), None)
        .await
        .is_err());
    assert_eq!(state.cached_library_items().unwrap().len(), before.len());
    let one = refresh(&state, Some(&id)).await;
    assert_eq!(one.len(), 3);
    assert!(one
        .iter()
        .any(|f| Path::new(&f.path).ends_with("Tracks/Nested/two.wav")));
    assert_eq!(folder(&state, "Tracks-long").state, "changed");
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
    let both = refresh(&state, None).await;
    assert_eq!(both.len(), 4);
    assert_eq!(folder(&state, "Tracks-long").passes, 2);
}

#[tokio::test]
async fn a_missing_download_cannot_claim_an_indexed_namesake_or_a_new_import() {
    for indexed in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let state = profile(tmp.path());
        let root = tmp.path().join("Tracks");
        let path = root.join("Nested/one.wav");
        let original = root.join("absent/one.wav");
        let bytes = fs::metadata(&path).unwrap().len();
        let folder_id = folder(&state, "Tracks").id;
        let other = if indexed {
            let rows = refresh(&state, None).await;
            let found = rows
                .iter()
                .find(|r| r.path == normalize_path(&path))
                .unwrap();
            state.set_favorite(&found.id, true).unwrap();
            for name in ["Studio", "Scène"] {
                state
                    .edit_playlist(PlaylistEdit::Collect {
                        name: name.into(),
                        ids: vec![found.id.clone()],
                    })
                    .unwrap();
            }
            state
                .db()
                .connection()
                .execute(
                    "UPDATE library_cache SET webpage_url='https://example.org/studio' WHERE id=?1",
                    [&found.id],
                )
                .unwrap();
            Some(found.id.clone())
        } else {
            None
        };
        state.db().connection().execute(
            "INSERT INTO downloads(id, kind, title, source, webpage_url, path, status, size_bytes, duration_sec, created_at, updated_at)
             VALUES('old-copy', 'audio', 'one', 'unknown', 'https://example.org/concert', ?1, 'done', ?2, 1, ?3, ?3)",
            rusqlite::params![normalize_path(&original), i64::try_from(bytes).unwrap(), crate::db::utc_now_string()]
        ).unwrap();
        let rows = refresh(&state, Some(&folder_id)).await;
        let gone = rows.iter().find(|r| r.id == "old-copy").unwrap();
        assert!(
            gone.missing,
            "scan confused two equal-length recordings: {}",
            gone.path
        );
        assert_eq!(gone.path, normalize_path(&original));
        let found = rows
            .iter()
            .find(|r| r.path == normalize_path(&path))
            .unwrap();
        assert!(!found.missing);
        assert_ne!(found.id, gone.id);
        if let Some(other) = other {
            assert_eq!(found.id, other);
            assert!(state.favorites().unwrap().contains(&other));
            assert_eq!(
                state
                    .playlists()
                    .unwrap()
                    .iter()
                    .filter(|list| list.item_ids.contains(&other))
                    .count(),
                2
            );
        }
        // Reconnecting the original root recovers both identities without a second row.
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        write_wave(&original, 1);
        let restored = refresh(&state, Some(&folder_id)).await;
        assert_eq!(
            restored
                .iter()
                .filter(|r| r.id == "old-copy" && !r.missing && r.path == normalize_path(&original))
                .count(),
            1
        );
        assert_eq!(
            restored
                .iter()
                .filter(|r| r.path == normalize_path(&path) && r.id == found.id)
                .count(),
            1
        );
    }
}

#[tokio::test]
async fn offline_root_recovers_without_replacing_links_metadata_or_missing_flags() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let before = refresh(&state, None).await;
    let id = before
        .iter()
        .find(|f| Path::new(&f.path).ends_with("Tracks/Nested/one.wav"))
        .unwrap()
        .id
        .clone();
    state.set_favorite(&id, true).unwrap();
    for name in ["Pairs", "Impair"] {
        state
            .edit_playlist(PlaylistEdit::Collect {
                name: name.to_owned(),
                ids: vec![id.clone()],
            })
            .unwrap();
    }
    crate::organizer::save_details(
        &state,
        &id,
        crate::organizer::Details {
            title: Some("Mon titre".to_owned()),
            artist: Some("Écho".to_owned()),
            ..Default::default()
        },
    )
    .unwrap();
    let remote = crate::online::save_link(
        &state,
        crate::online::SavedLink {
            title: "Un lien sans copie".to_owned(),
            url: "https://www.youtube.com/watch?v=abcdef12345".to_owned(),
            kind: "audio".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let root = folder(&state, "Tracks");
    fs::rename(tmp.path().join("Tracks"), tmp.path().join("unplugged")).unwrap();
    let gone = refresh(&state, Some(&root.id)).await;
    let offline = folder(&state, "Tracks");
    assert_eq!(
        (offline.state, offline.available, offline.missing),
        ("offline", 0, 1)
    );
    let item = gone.iter().find(|f| f.id == id).unwrap();
    assert!(item.missing);
    assert_eq!(item.title, "Mon titre");
    assert!(gone
        .iter()
        .any(|f| f.id == remote.id && f.saved_link && !f.missing && f.path.is_empty()));
    let other = refresh(&state, Some(&folder(&state, "Tracks-long").id)).await;
    assert!(other.iter().any(|f| f.id == id && f.missing));
    fs::rename(tmp.path().join("unplugged"), tmp.path().join("Tracks")).unwrap();
    let restored = refresh(&state, Some(&root.id)).await;
    assert_eq!(restored.len(), 3);
    assert!(restored
        .iter()
        .any(|f| f.id == id && !f.missing && f.uploader == "Écho"));
    assert_eq!(state.favorites().unwrap(), vec![id.clone()]);
    assert_eq!(
        state
            .playlists()
            .unwrap()
            .iter()
            .filter(|p| p.item_ids.contains(&id))
            .count(),
        2
    );
    assert_eq!(folder(&state, "Tracks").state, "ready");
    assert_eq!(folder(&state, "Tracks").missing, 0);
}
#[tokio::test]
async fn child_roots_are_not_walked_twice_or_hidden_when_their_parent_is_checked() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let nested = tmp.path().join("Tracks/Nested");
    state
        .upsert_folder(&FolderRecord {
            id: "solo".into(),
            name: "Solo".into(),
            kind: "mixed".into(),
            path: nested
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            created_at: crate::db::utc_now_string(),
            updated_at: crate::db::utc_now_string(),
        })
        .unwrap();
    let first = refresh(&state, None).await;
    assert_eq!(first.len(), 2);
    assert_eq!(
        first
            .iter()
            .filter(|f| f.folder_id.as_deref() == Some("solo"))
            .count(),
        1
    );
    assert_eq!(folder(&state, "Tracks").available, 0);
    assert_eq!(folder(&state, "Tracks/Nested").available, 1);
    write_wave(&nested.join("three.wav"), 3);
    wait_for_change(&state, "Tracks/Nested").await;
    let second = refresh(&state, None).await;
    assert_eq!(second.len(), 3);
    assert_eq!(folder(&state, "Tracks").passes, 1);
    assert_eq!(folder(&state, "Tracks/Nested").passes, 2);
    let all = refresh(&state, Some(&folder(&state, "Tracks").id)).await;
    assert_eq!(all.len(), 3);
    assert_eq!(
        all.iter()
            .filter(|f| f.folder_id.as_deref() == Some("solo"))
            .count(),
        2
    );
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
}

#[tokio::test]
async fn cache_and_missing_markers_rollback_together_and_the_tree_can_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    refresh(&state, None).await;
    let id = folder(&state, "Tracks").id;
    let before = state.cached_library_items().unwrap();
    fs::remove_file(tmp.path().join("Tracks/Nested/one.wav")).unwrap();
    write_wave(&tmp.path().join("Tracks/Nested/new.wav"), 2);
    state
        .db()
        .connection()
        .execute_batch(
            "CREATE TRIGGER simulate_disk_full BEFORE INSERT ON library_cache
        BEGIN SELECT RAISE(ABORT,'out of space'); END;",
        )
        .unwrap();
    let failed = scan_index(&state, Some(&id), None).await;
    assert!(failed.is_err());
    assert_eq!(state.cached_library_items().unwrap(), before);
    assert_eq!(
        state
            .db()
            .connection()
            .query_row("SELECT COUNT(*) FROM missing_media", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(folder(&state, "Tracks").state, "failed");
    state
        .db()
        .connection()
        .execute_batch("DROP TRIGGER simulate_disk_full")
        .unwrap();
    let next = refresh(&state, Some(&id)).await;
    assert_eq!(next.len(), 3);
    assert_eq!(next.iter().filter(|f| f.missing).count(), 1);
    assert_eq!(folder(&state, "Tracks").state, "ready");
    assert_eq!(folder(&state, "Tracks").missing, 1);
}
#[tokio::test]
#[ignore = "builds a disposable collection with 5,000 then 25,000 local WAV files"]
async fn benchmark_index_refresh() {
    // One template per batch stays below the Windows hard-link limit. Files,
    // SQLite and default output paths are isolated from the installed app.
    for count in [5000, 25000] {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("Main");
        let second = tmp.path().join("Changes");
        for group in 0..count / 500 {
            let template = tmp.path().join(format!("silent-{group}.bin"));
            write_wave(&template, 1);
            let dir = if group == 0 {
                second.clone()
            } else {
                main.join(format!("Batch-{group}"))
            };
            fs::create_dir_all(&dir).unwrap();
            for i in 0..500 {
                fs::hard_link(&template, dir.join(format!("{i:03}.wav"))).unwrap();
            }
        }
        let state = AppState::from_database(Database::memory().unwrap());
        state
            .save_preferences(&PreferencesRecord {
                audio_dir: Some(normalize_path(&main)),
                video_dir: Some(normalize_path(&second)),
                ..Default::default()
            })
            .unwrap();
        for pass in 0..7 {
            if pass >= 4 {
                write_wave(&second.join(format!("new-{pass}.wav")), 1);
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            let start = Instant::now();
            let items = scan_index(&state, None, None).await.unwrap();
            let millis = start.elapsed().as_millis();
            let added = if pass < 4 { 0 } else { pass - 3 };
            assert_eq!(items.len(), count + added);
            assert!(items.iter().all(|i| i.duration_sec == Some(1)));
            let mode = match pass {
                0 => "cold",
                1..=3 => "warm",
                _ => "one_root",
            };
            println!("KAVA_INDEX {count} {mode} {millis} ms");
        }
    }
}
#[tokio::test]
async fn changed_file_with_original_size_and_write_time_is_still_reprobed() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let path = tmp.path().join("Tracks/Nested/one.wav");
    let before = refresh(&state, None).await;
    let original = before
        .iter()
        .find(|r| Path::new(&r.path).ends_with("Tracks/Nested/one.wav"))
        .unwrap();
    // Simulate an editor that replaces bytes in place and restores timestamps.
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let mut bytes = fs::read(&path).unwrap();
    bytes[24..28].copy_from_slice(&4000u32.to_le_bytes());
    bytes[28..32].copy_from_slice(&4000u32.to_le_bytes());
    fs::write(&path, &bytes).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    wait_for_change(&state, "Tracks").await;
    let after = refresh(&state, None).await;
    let edited = after.iter().find(|r| r.id == original.id).unwrap();
    assert_eq!(edited.duration_sec, Some(2));
    assert_eq!(edited.size_bytes, original.size_bytes);
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
}

#[tokio::test]
async fn local_snapshot_is_available_before_retrying_a_disconnected_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    refresh(&state, None).await;
    fs::rename(tmp.path().join("Tracks"), tmp.path().join("Removed")).unwrap();
    let local = super::local_snapshot(&state).unwrap();
    assert_eq!(local.len(), 2);
    assert!(local.iter().all(|r| !r.missing));
    assert_eq!(folder(&state, "Tracks").passes, 1);
    let fresh = refresh(&state, None).await;
    assert_eq!(fresh.iter().filter(|r| r.missing).count(), 1);
    assert_eq!(folder(&state, "Tracks").passes, 2);
}

#[tokio::test]
async fn removing_a_nested_root_reassigns_cached_files_to_the_correct_parent() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    for (id, dir) in [("parent", "Tracks"), ("child", "Tracks/Nested")] {
        state
            .upsert_folder(&FolderRecord {
                id: id.into(),
                name: id.into(),
                kind: "mixed".into(),
                path: tmp
                    .path()
                    .join(dir)
                    .canonicalize()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
                created_at: crate::db::utc_now_string(),
                updated_at: crate::db::utc_now_string(),
            })
            .unwrap();
    }
    let before = refresh(&state, None).await;
    let tracked = before
        .iter()
        .find(|r| r.folder_id.as_deref() == Some("child"))
        .unwrap();
    state.delete_folder("child").unwrap();
    let after = refresh(&state, None).await;
    assert!(after
        .iter()
        .any(|r| r.id == tracked.id && r.folder_id.as_deref() == Some("parent")));
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
}

#[tokio::test]
async fn replacing_a_folder_registration_with_the_same_path_refreshes_memberships() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let attach = |id: &str| {
        state
            .upsert_folder(&FolderRecord {
                id: id.into(),
                name: "Concerts".into(),
                kind: "audio".into(),
                path: normalize_path(&tmp.path().join("Tracks")),
                created_at: crate::db::utc_now_string(),
                updated_at: crate::db::utc_now_string(),
            })
            .unwrap();
    };
    attach("old");
    let id = refresh(&state, None)
        .await
        .into_iter()
        .find(|r| r.folder_id.as_deref() == Some("old"))
        .unwrap()
        .id;
    state.delete_folder("old").unwrap();
    attach("new");
    assert_eq!(folder(&state, "Tracks").state, "changed");
    let after = refresh(&state, None).await;
    assert!(after
        .iter()
        .any(|r| r.id == id && r.folder_id.as_deref() == Some("new")));
    assert_eq!(folder(&state, "Tracks-long").passes, 1);
}

#[tokio::test]
async fn a_received_file_attached_to_a_link_keeps_its_id_across_folder_checks() {
    let tmp = tempfile::tempdir().unwrap();
    let state = profile(tmp.path());
    let page = crate::online::save_link(
        &state,
        crate::online::SavedLink {
            title: "Mon lien".into(),
            url: "https://example.org/recording".into(),
            kind: "audio".into(),
            ..Default::default()
        },
    )
    .unwrap();
    state.set_favorite(&page.id, true).unwrap();
    state
        .edit_playlist(PlaylistEdit::Collect {
            name: "Liste suivie".to_owned(),
            ids: vec![page.id.clone()],
        })
        .unwrap();
    let path = tmp.path().join("Tracks/Nested/one.wav");
    let row = crate::db::LibraryCacheRecord {
        id: page.id.clone(),
        video_id: None,
        source: "unknown".into(),
        source_label: Some("Téléphone".into()),
        kind: "audio".into(),
        title: "Copie".into(),
        uploader: "Exemple".into(),
        path: normalize_path(&path),
        license_label: None,
        artwork_path: None,
        webpage_url: None,
        duration_sec: Some(1),
        size_bytes: Some(fs::metadata(&path).unwrap().len()),
        created_at: crate::db::utc_now_string(),
        playlist_id: None,
        playlist_name: None,
        folder_id: None,
        folder_name: None,
        folder_path: None,
        folder_kind: None,
        updated_at: crate::db::utc_now_string(),
    };
    state.sync_library_cache(&[row], &[]).unwrap();
    for scope in [None, Some(folder(&state, "Tracks").id)] {
        let rows = refresh(&state, scope.as_deref()).await;
        assert_eq!(rows.len(), 2);
        let entry = rows.iter().find(|item| item.id == page.id).unwrap();
        assert_eq!(entry.path, normalize_path(&path));
        assert_eq!(entry.playlist_name.as_deref(), Some("Liste suivie"));
        assert!(entry.saved_link);
        assert_eq!(state.favorites().unwrap(), vec![entry.id.clone()]);
        assert_eq!(state.cached_library_items().unwrap().len(), 2);
    }
}
