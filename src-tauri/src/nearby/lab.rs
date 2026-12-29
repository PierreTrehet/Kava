//! End-to-end companion for NearbyInteropTest. Excluded from production and
//! ignored by normal test runs. It listens on IPv4 loopback in a fresh profile.
use super::{
    catalog, identity, incoming, invitation,
    protocol::*,
    registry::*,
    server::{listen, Listening, Service},
};
use crate::{
    db::{Database, PlaylistRecord, PreferencesRecord},
    online::{save_record, SavedLink},
    state::AppState,
};
use std::{
    env, fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::time::{sleep, timeout};

async fn until<T>(mut action: impl FnMut() -> Option<T>) -> T {
    timeout(Duration::from_secs(180), async {
        loop {
            if let Some(value) = action() {
                return value;
            }
            sleep(Duration::from_millis(125)).await;
        }
    })
    .await
    .expect("Prochaine étape du test Android non reçue")
}

// Exercise the public Android scanner, with a generated frame supplied to
// the emulator's camera. The test server never binds to a LAN interface.
// Only the companion driver reads the one-time matrix and compares the code.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Requires an isolated emulator with a synthetic camera"]
async fn android_camera() {
    let folder = PathBuf::from(env::var_os("KAVA_NEARBY_CAMERA_LAB").expect("Camera lab missing"));
    assert!(folder.is_absolute() && folder.is_dir() && !folder.is_symlink());
    assert!(folder
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("camera-lab-"));
    let root = tempfile::tempdir_in(&folder).unwrap();
    let state = AppState::from_database(Database::open_in(root.path()).unwrap());
    let service = Service::new(state.clone(), None, root.path().to_owned());
    let live = listen(service.clone(), Ipv4Addr::LOCALHOST, identity::temporary())
        .await
        .unwrap();
    *service.invitation.lock() = Some(Invitation::new(now()));
    let matrix = invitation(&live).unwrap();
    let handoff = folder.join("matrix.json");
    let signature = folder.join("confirmed.txt");
    assert!(!handoff.exists() && !signature.exists());
    let temp = folder.join("pending.json");
    fs::write(
        &temp,
        serde_json::to_vec(&serde_json::json!({
            "cells": matrix["cells"],
            "width": matrix["width"],
        }))
        .unwrap(),
    )
    .unwrap();
    fs::rename(temp, &handoff).unwrap();
    let pending = until(|| {
        service
            .invitation
            .lock()
            .as_ref()
            .and_then(|i| i.pending.clone())
    })
    .await;
    assert!(read(&state).unwrap().peers.is_empty());
    // The driver copies the on-screen confirmation to this disposable lab,
    // without passing it as an argument or printing it to a build log.
    let displayed = until(|| {
        fs::read_to_string(&signature)
            .ok()
            .filter(|s| !s.is_empty())
    })
    .await;
    fs::remove_file(signature).unwrap();
    assert!(
        displayed.trim() == pending.comparison,
        "PC and Android disagree"
    );
    service
        .invitation
        .lock()
        .as_mut()
        .unwrap()
        .decide(&pending.id, true, now())
        .unwrap();
    until(|| {
        service
            .projections
            .lock()
            .get(&pending.id)
            .filter(|v| v.resources.is_empty())
            .map(|_| ())
    })
    .await;
    assert!(invitation(&live).is_none());
    assert_eq!(read(&state).unwrap().peers.len(), 1);
    until(|| folder.join("seen").exists().then_some(())).await;
    forget(&state, &pending.id).unwrap();
    assert!(read(&state).unwrap().peers.is_empty());
    eprintln!("LAB scanner, matching code, empty catalogue and revocation OK");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Opt-in only. Requires NearbyInteropTest on an isolated Android emulator"]
async fn android_interop() {
    let folder =
        PathBuf::from(env::var_os("KAVA_NEARBY_LAB").expect("Missing temporary lab directory"));
    assert!(folder.is_absolute() && folder.is_dir() && !folder.is_symlink());
    assert!(folder
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("nearby-lab-"));
    assert!(folder.join("isolated.emulator").is_file());
    let label = fs::read_to_string(folder.join("isolated.emulator")).unwrap();
    let phone = label.trim();
    assert!(matches!(
        phone,
        "KavaNearbyQA50" | "KavaNearbyQA51" | "KavaNearbyQA52"
    ));
    let chrome = folder.join("chrome.enabled").exists();
    let tmp = tempfile::Builder::new()
        .prefix("native-")
        .tempdir_in(&folder)
        .unwrap();
    let state = AppState::from_database(Database::open_in(tmp.path()).unwrap());
    let destination = tmp.path().join("received");
    let path = crate::path_utils::normalize_path(&destination);
    state
        .save_preferences(&PreferencesRecord {
            audio_dir: Some(path.clone()),
            video_dir: Some(path),
            ..Default::default()
        })
        .unwrap();
    for kind in ["audio", "video"] {
        assert_eq!(
            crate::intake::destination(&state, kind, None).unwrap(),
            destination
        );
    }
    let clip = folder.join("clip.mp4");
    let mut card = catalog::fixture("pc-clip", &clip, "Essai local Kava");
    let size = clip.metadata().unwrap().len();
    assert!(size > CHUNK as u64);
    card.kind = "video".into();
    card.size_bytes = Some(size);
    card.duration_sec = Some(16);
    let public = "https://example.org/kava-local-test";
    card.webpage_url = Some(public.to_owned());
    let private = catalog::fixture("secret-id", &folder.join("private.mp3"), "Ne pas partager");
    let stream = folder.join("stream.mp3");
    let mut rows = vec![card, private];
    if stream.is_file() {
        let mut audio = catalog::fixture("pc-stream", &stream, "Écoute depuis Windows");
        audio.duration_sec = Some(24);
        rows.push(audio);
    }
    state.sync_library_cache(&rows, &[]).unwrap();
    let link = save_record(
        &state,
        SavedLink {
            title: "Essai local Kava".into(),
            kind: "video".into(),
            url: public.into(),
            duration_sec: Some(16),
            ..Default::default()
        },
        Some("pc-clip"),
    )
    .unwrap();
    let groups = ["Découvertes", "À regarder"].map(|name| PlaylistRecord {
        id: fresh_id(),
        name: name.into(),
        item_ids: vec![link.id.clone()],
        created_at: "2026".into(),
        updated_at: "2026".into(),
    });
    state.save_playlists(&groups).unwrap();
    let service = Service::new(state.clone(), None, tmp.path().to_owned());
    // Android Emulator routes the host loopback at 10.0.2.2. A changed
    // endpoint here uses a different TCP port on that same private alias.
    let pin = identity::temporary();
    let moved = listen(service.clone(), Ipv4Addr::LOCALHOST, pin.clone())
        .await
        .unwrap();
    let decoy = listen(
        Service::new(
            AppState::from_database(Database::memory().unwrap()),
            None,
            tmp.path().to_owned(),
        ),
        Ipv4Addr::LOCALHOST,
        identity::temporary(),
    )
    .await
    .unwrap();
    let live = listen(service.clone(), Ipv4Addr::LOCALHOST, pin)
        .await
        .unwrap();
    *service.invitation.lock() = Some(Invitation::new(now()));
    let mut qr = invitation(&live).unwrap();
    qr["endpoint"] = serde_json::Value::String(live.endpoint());
    qr["moved"] = serde_json::Value::String(moved.endpoint());
    qr["decoy"] = serde_json::Value::String(decoy.endpoint());
    if chrome {
        // Only a disposable profile name. The real debug bridge opens this
        // SQLite database. It never gets access to a personal Windows profile.
        fs::write(
            folder.join("chrome.profile"),
            tmp.path().file_name().unwrap().to_str().unwrap(),
        )
        .unwrap();
    }
    let handoff = folder.join("qr.json");
    assert!(!handoff.exists());
    let scratch = folder.join("pending.json");
    fs::write(&scratch, serde_json::to_vec(&qr).unwrap()).unwrap();
    fs::rename(scratch, &handoff).unwrap();
    eprintln!("LAB QR ready");
    let id = until(|| {
        service.invitation.lock().as_ref().and_then(|i| {
            i.pending
                .as_ref()
                .filter(|p| p.name == phone && p.remember)
                .map(|p| p.id.clone())
        })
    })
    .await;
    let _ = fs::remove_file(handoff);
    service
        .invitation
        .lock()
        .as_mut()
        .unwrap()
        .decide(&id, true, now())
        .unwrap();
    until(|| {
        service
            .projections
            .lock()
            .get(&id)
            .filter(|view| view.resources.is_empty())
            .map(|_| ())
    })
    .await;
    eprintln!("LAB paired with an empty initial projection");
    change(&state, true, |data| {
        let phone = data.peers.iter_mut().find(|p| p.id == id).unwrap();
        phone.selection.playlist_ids = groups.iter().map(|p| p.id.clone()).collect();
        if stream.is_file() {
            phone.streaming.ids.push("pc-stream".into());
        }
        phone.policy = Policy {
            stream: true,
            links: true,
            positions: true,
            favorites: true,
            metadata: true,
            writable: true,
        };
        data.positions.insert(
            link.id.clone(),
            Position {
                millis: 9000,
                duration: 16000,
                updated_at: now(),
            },
        );
        Ok(())
    })
    .unwrap();
    let batch = if chrome {
        assert!(read(&state).unwrap().outbox.is_empty());
        fs::write(folder.join("phone.ready"), b"").unwrap();
        let batch = until(|| read(&state).unwrap().outbox.into_iter().next()).await;
        assert_eq!(batch.origin, "chrome");
        assert_eq!(batch.peer, id);
        assert_eq!(batch.ids, vec![link.id]);
        assert!(batch.links);
        batch.id
    } else {
        queue_mobile(&state, vec![link]).unwrap()
    };
    until(|| (mobile_status(&state, &batch).unwrap() == "received").then_some(())).await;
    eprintln!("LAB Chrome batch received");
    if stream.is_file() {
        crate::nearby::set_streaming(&state, &id, Default::default()).unwrap();
    }
    for n in 0..3 {
        let next = until(|| {
            read(&state)
                .unwrap()
                .inbox
                .into_iter()
                .find(|row| row.status == "waiting")
        })
        .await;
        assert_eq!(read(&state).unwrap().positions["pc-clip"].millis, 3000);
        assert_eq!(next.items.len(), 2);
        incoming::review(&state, tmp.path(), &next.id, false).unwrap();
        let reviewed = read(&state)
            .unwrap()
            .inbox
            .into_iter()
            .find(|row| row.id == next.id)
            .unwrap();
        assert!(reviewed.reviewed);
        assert_eq!(reviewed.duplicates, (n + 1).min(2));
        if n == 2 {
            assert_eq!(reviewed.queue_position, Some(6500));
            assert_eq!(reviewed.items[0].size, 0);
        }
        if n == 0 {
            assert!(reviewed.required > 0)
        } else {
            assert_eq!(reviewed.required, 0)
        }
        incoming::review(&state, tmp.path(), &next.id, true).unwrap();
        let received = until(|| {
            read(&state)
                .unwrap()
                .inbox
                .into_iter()
                .find(|row| row.id == next.id && row.status == "received")
        })
        .await;
        if n == 2 {
            assert_eq!(received.local[&received.items[0].id], "pc-clip");
        }
        eprintln!("LAB phone offer {} received", n + 1);
    }
    follow_up(&state, &id, live, &folder, tmp.path()).await;
    until(|| (read(&state).unwrap().peers.is_empty()).then_some(())).await;
    assert!(read(&state).unwrap().positions.is_empty());
    assert!(state.favorites().unwrap().contains(&"pc-clip".to_string()));
    assert_eq!(
        crate::organizer::all_details(&state).unwrap()["pc-clip"]
            .title
            .as_deref(),
        Some("Titre corrigé")
    );
    assert_eq!(state.playlists().unwrap().len(), 5);
    let imported = state
        .playlists()
        .unwrap()
        .into_iter()
        .find(|p| p.name == "Du téléphone")
        .unwrap();
    assert_eq!(imported.item_ids.len(), 2);
    assert_eq!(fs::read_dir(destination).unwrap().count(), 1);
    eprintln!("LAB sync, revocation, duplicate suppression and uploads verified");
    // Keep listening until Android confirms the credentials were rejected.
    until(|| folder.join("complete.emulator").is_file().then_some(())).await;
    drop((moved, decoy));
}
async fn follow_up(state: &AppState, peer: &str, original: Listening, folder: &Path, root: &Path) {
    let page = "https://example.org/nearby/second";
    let mut row = catalog::fixture("pc-second", &folder.join("page.wav"), "Extrait du PC");
    row.duration_sec = Some(1);
    row.webpage_url = Some(page.into());
    state.sync_library_cache(&[row], &[]).unwrap();
    let second = save_record(
        state,
        SavedLink {
            url: page.into(),
            title: "Extrait du PC".into(),
            kind: "audio".into(),
            duration_sec: Some(1),
            ..Default::default()
        },
        Some("pc-second"),
    )
    .unwrap();
    let file = queue_mobile(state, vec![second.clone()]).unwrap();
    until(|| (mobile_status(state, &file).unwrap() == "received").then_some(())).await;
    eprintln!("LAB file-only receipt");
    let songs = ["Alpha", "Bravo", "Charlie"].map(|name| {
        crate::online::save_link(
            state,
            SavedLink {
                url: format!("https://example.org/nearby/{name}"),
                title: name.into(),
                kind: "audio".into(),
                duration_sec: Some(60),
                ..Default::default()
            },
        )
        .unwrap()
    });
    let order = |indices: [usize; 3]| indices.map(|n| songs[n].id.clone()).to_vec();
    let list_id = fresh_id();
    let mut lists = state.playlists().unwrap();
    lists.push(PlaylistRecord {
        id: list_id.clone(),
        name: "Atelier hors ligne".into(),
        item_ids: order([0, 1, 2]),
        created_at: "2026".into(),
        updated_at: "2026".into(),
    });
    state.save_playlists(&lists).unwrap();
    change(state, true, |data| {
        let phone = data.peers.iter_mut().find(|p| p.id == peer).unwrap();
        phone.selection.playlist_ids.push(list_id.clone());
        Ok(())
    })
    .unwrap();
    let links = queue_mobile(
        state,
        std::iter::once(second).chain(songs.clone()).collect(),
    )
    .unwrap();
    until(|| (mobile_status(state, &links).unwrap() == "received").then_some(())).await;
    eprintln!("LAB links-only receipt");
    for with_file in [false, true] {
        let next = until(|| {
            read(state)
                .unwrap()
                .inbox
                .into_iter()
                .find(|row| row.status == "waiting")
        })
        .await;
        assert_eq!(next.items.len(), 1);
        assert_eq!(next.items[0].link, "https://example.org/kava-local-test");
        assert_eq!(next.items[0].size > 0, with_file);
        assert_eq!(!next.items[0].digest.is_empty(), with_file);
        assert_eq!(!next.items[0].format.is_empty(), with_file);
        incoming::review(state, root, &next.id, true).unwrap();
        let finished = until(|| {
            read(state)
                .unwrap()
                .inbox
                .into_iter()
                .find(|row| row.id == next.id && row.status == "received")
        })
        .await;
        assert_eq!(finished.local[&finished.items[0].id], "pc-clip");
        assert_eq!(finished.required, 0);
    }
    eprintln!("LAB Android-to-Windows link and combined proposals");
    let during_move = queue_mobile(state, vec![songs[0].clone()]).unwrap();
    until(|| (mobile_status(state, &during_move).unwrap() == "accepted").then_some(())).await;
    // Let the HTTP response finish, then close the old listener entirely.
    sleep(Duration::from_millis(250)).await;
    drop(original);
    let set_order = |indices| {
        let mut lists = state.playlists().unwrap();
        let group = lists.iter_mut().find(|l| l.id == list_id).unwrap();
        group.item_ids = order(indices);
        state.save_playlists(&lists).unwrap();
    };
    state.set_favorite(&songs[1].id, true).unwrap();
    set_order([1, 0, 2]);
    until(|| (mobile_status(state, &during_move).unwrap() == "received").then_some(())).await;
    let favorites = state.favorites().unwrap();
    assert!(favorites.contains(&songs[0].id) && favorites.contains(&songs[1].id));
    set_order([0, 1, 2]);
    until(|| {
        state
            .playlists()
            .unwrap()
            .into_iter()
            .find(|l| l.id == list_id && l.item_ids == order([2, 0, 1]))
    })
    .await;
    let alternate = state
        .playlists()
        .unwrap()
        .into_iter()
        .find(|l| l.name.contains("Ordre PC conservé"))
        .unwrap();
    assert_eq!(alternate.item_ids, order([0, 1, 2]));
    eprintln!(
        "LAB migrated endpoint, merged offline favorites and preserved both conflicting orders"
    );
    // A former member is no longer part of any shared list. It remains
    // in both libraries. The phone acknowledges only one of two offers.
    let set_members = |ids| {
        let mut groups = state.playlists().unwrap();
        groups
            .iter_mut()
            .find(|p| p.id == list_id)
            .unwrap()
            .item_ids = ids;
        state.save_playlists(&groups).unwrap();
    };
    set_members(vec![songs[2].id.clone(), songs[1].id.clone()]);
    let partial = queue_mobile(state, vec![songs[2].clone(), songs[1].clone()]).unwrap();
    until(|| (mobile_status(state, &partial).unwrap() == "received").then_some(())).await;
    assert_eq!(
        mobile_receipt(state, &partial).unwrap(),
        ("received".into(), Some(1), 2)
    );
    assert!(state.favorites().unwrap().contains(&songs[0].id));
    assert!(crate::online::by_id(state, &songs[0].id).is_ok());
    let added = crate::online::save_link(
        state,
        SavedLink {
            url: "https://example.org/nearby/Delta".into(),
            title: "Delta".into(),
            kind: "audio".into(),
            duration_sec: Some(10),
            ..Default::default()
        },
    )
    .unwrap();
    set_members(vec![
        songs[2].id.clone(),
        added.id.clone(),
        songs[1].id.clone(),
    ]);
    let signal = queue_mobile(state, vec![added]).unwrap();
    until(|| (mobile_status(state, &signal).unwrap() == "received").then_some(())).await;
    eprintln!("LAB removed membership, partial receipt and middle insertion verified");
    // Populate the selected collection with cheap hard links. NTFS limits
    // links per file, so start a fresh backing sample for each 500 entries.
    let mut rows = Vec::new();
    for index in 0..4996 {
        let id = format!("catalog-{index:04}");
        let path = root.join(format!("{id}.wav"));
        let starter = root.join(format!("catalog-{:04}.wav", (index / 500) * 500));
        if index % 500 == 0 {
            fs::copy(folder.join("page.wav"), &path).unwrap();
        } else {
            fs::hard_link(starter, &path).unwrap();
        }
        let mut row = catalog::fixture(&id, &path, &format!("Archive {index:04}"));
        row.duration_sec = Some(1);
        row.size_bytes = Some(fs::metadata(path).unwrap().len());
        rows.push(row);
    }
    state.sync_library_cache(&rows, &[]).unwrap();
    change(state, true, |data| {
        let phone = data.peers.iter_mut().find(|p| p.id == peer).unwrap();
        phone.selection.ids = rows.into_iter().map(|r| r.id).collect();
        Ok(())
    })
    .unwrap();
    eprintln!("LAB 5000 selected entries ready");
}
