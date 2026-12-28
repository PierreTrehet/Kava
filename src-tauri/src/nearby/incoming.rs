//! Android is the HTTPS client in both directions. Before local consent an
//! upload is only a bounded proposal. No existence oracle, writes or URL access.
use super::{
    catalog::{file_digest, library},
    protocol::*,
    registry::*,
    server::Service,
};
use crate::{
    db::{utc_now_string, PlaylistRecord},
    online::SavedLink,
    path_utils::normalize_path,
    state::AppState,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[path = "publish.rs"]
mod publication;
use publication::publish_file;
#[cfg(test)]
#[path = "incoming_tests.rs"]
mod acceptance;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_resume_without_overwriting_and_never_acknowledge_corruption() {
        let tmp = tempfile::tempdir().unwrap();
        let offer = Incoming {
            id: fresh_id(),
            peer: fresh_id(),
            ..Default::default()
        };
        let upload = Upload {
            digest: hash(b"0123456789"),
            size: 10,
            format: "mp3".into(),
            kind: "audio".into(),
            ..Default::default()
        };
        let path = staging(tmp.path(), &offer, &upload).unwrap();
        assert_eq!(append(&path, &upload, 0, b"0123").unwrap(), 4);
        assert!(append(&path, &upload, 0, b"0123").is_err());
        assert_eq!(append(&path, &upload, 4, b"456789").unwrap(), 10);
        verify(&path, &upload).unwrap();
        fs::write(&path, b"0123456780").unwrap();
        assert_eq!(verify(&path, &upload).unwrap_err(), 422);
        assert!(!path.exists());
    }

    #[test]
    fn no_file_paths_or_temp_web_urls_in_an_incoming_offer() {
        let mut file = Upload {
            id: fresh_id(),
            title: "Exemple".into(),
            digest: hash(b"passage"),
            size: 7,
            kind: "audio".into(),
            format: "mp3".into(),
            ..Default::default()
        };
        assert!(validate(&mut file).is_ok());
        file.format = "../mp3".into();
        assert!(validate(&mut file).is_err());
        file.format = "mp3".into();
        file.link = "https://example.org/track?signature=private".into();
        assert!(validate(&mut file).is_err());
        file.link = String::new();
        file.id = "file://unsafe".into();
        assert!(validate(&mut file).is_err());
    }

    #[test]
    fn second_copy_is_reused_only_by_digest() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("renamed.mp3");
        fs::write(&path, b"passage").unwrap();
        state
            .sync_library_cache(
                &[super::super::catalog::fixture("a", &path, "Atelier")],
                &[],
            )
            .unwrap();
        let file = Upload {
            id: fresh_id(),
            title: "Atelier".into(),
            digest: hash(b"passage"),
            size: 7,
            kind: "audio".into(),
            format: "mp3".into(),
            ..Default::default()
        };
        let different = Upload {
            id: fresh_id(),
            digest: hash(b"remixed"),
            ..file.clone()
        };
        let found = duplicates(&state, &[file.clone(), different.clone()]).unwrap();
        assert_eq!(found.get(&file.id).unwrap(), "a");
        assert!(!found.contains_key(&different.id));
    }

    #[test]
    fn a_received_link_is_attached_to_the_verified_duplicate_and_never_replaces_its_source() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let path = tmp.path().join("renamed.mp3");
        fs::write(&path, b"passage").unwrap();
        let mut row = super::super::catalog::fixture("same", &path, "Exemple");
        row.webpage_url = None;
        state.sync_library_cache(&[row], &[]).unwrap();
        let peer = fresh_id();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: peer.clone(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        for (i, url) in ["", "https://example.org/one", "https://example.org/other"]
            .iter()
            .enumerate()
        {
            let id = fresh_id();
            let payload = json!({
                "id":id,"title":"Suite",
                "items":[{"id":fresh_id(),"kind":"audio","title":"Exemple",
                    "digest":hash(b"passage"),"format":"mp3","size":7,"link":url}]
            });
            propose(&state, &peer, serde_json::from_value(payload).unwrap()).unwrap();
            review(&state, tmp.path(), &id, true).unwrap();
            assert_eq!(read(&state).unwrap().inbox[0].required, 0);
            complete(&service, &peer, &id).unwrap();
            let links = crate::online::list_links(&state).unwrap();
            assert_eq!(links.len(), i);
            if i > 0 {
                assert_eq!(
                    crate::online::by_id(&state, "same").unwrap().url,
                    "https://example.org/one"
                );
            }
            assert_eq!(state.cached_library_items().unwrap().len(), 1);
        }
    }

    #[test]
    fn never_acknowledge_a_same_size_replacement_of_a_duplicate() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let peer = fresh_id();
        let path = tmp.path().join("renamed.mp3");
        fs::write(&path, b"passage").unwrap();
        state
            .sync_library_cache(&[super::super::catalog::fixture("a", &path, "Test")], &[])
            .unwrap();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: peer.clone(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let id = fresh_id();
        let payload = json!({
            "id":id, "title":"Test", "playlist":"À écouter",
            "items":[{"id":fresh_id(),"kind":"audio","title":"Test",
                "digest":hash(b"passage"),"format":"mp3","size":7}]
        });
        propose(&state, &peer, serde_json::from_value(payload).unwrap()).unwrap();
        review(&state, tmp.path(), &id, true).unwrap();
        fs::write(&path, b"remixed").unwrap();
        assert!(complete(&service, &peer, &id).is_err());
        assert!(state.playlists().unwrap().is_empty());
        assert_eq!(read(&state).unwrap().inbox[0].status, "waiting");
        state
            .save_preferences(&crate::db::PreferencesRecord {
                audio_dir: Some(normalize_path(tmp.path())),
                ..Default::default()
            })
            .unwrap();
        review(&state, tmp.path(), &id, false).unwrap();
        assert_eq!(read(&state).unwrap().inbox[0].required, 7);
        assert_eq!(fs::read(path).unwrap(), b"remixed");
    }

    #[test]
    fn sending_a_playlist_twice_preserves_a_single_local_list_and_user_additions() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let peer = fresh_id();
        let group = fresh_id();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: peer.clone(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        for number in 0..2 {
            let id = fresh_id();
            let payload = json!({
                "id":id,"title":"Cours","playlist":"Cours","playlistKey":group,
                "items":[{"id":fresh_id(),"kind":"video","title":"Un cours",
                    "link":"https://example.org/cours","size":0}]
            });
            propose(&state, &peer, serde_json::from_value(payload).unwrap()).unwrap();
            review(&state, tmp.path(), &id, true).unwrap();
            let item = read(&state).unwrap().inbox[0].items[0].clone();
            let saved = crate::online::save_link(&state, as_link(&item)).unwrap();
            change(&state, false, |data| {
                data.inbox[0].local.insert(item.id, saved.id);
                Ok(())
            })
            .unwrap();
            complete(&service, &peer, &id).unwrap();
            if number == 0 {
                let mut lists = state.playlists().unwrap();
                lists[0].item_ids.push("local-only".into());
                lists[0].name = "Nom personnel".into();
                state.save_playlists(&lists).unwrap();
            }
        }
        let lists = state.playlists().unwrap();
        assert_eq!(lists.len(), 1);
        assert_eq!(lists[0].name, "Nom personnel");
        assert_eq!(lists[0].item_ids.len(), 2);
        assert_eq!(lists[0].item_ids[1], "local-only");
    }

    #[test]
    fn handoff_of_pc_stream_uses_only_the_shared_matching_edition_and_no_upload() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let path = tmp.path().join("sample.mp3");
        fs::write(&path, b"test audio").unwrap();
        state
            .sync_library_cache(
                &[super::super::catalog::fixture("pc", &path, "Extrait")],
                &[],
            )
            .unwrap();
        let peer = fresh_id();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: peer.clone(),
                selection: Selection {
                    ids: vec!["pc".into()],
                    ..Default::default()
                },
                policy: Policy {
                    stream: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let (_, json) = super::super::catalog::build(&state, &peer).unwrap();
        let card = &json["items"][0];
        let reference = |id: &str, edition: Value| {
            serde_json::from_value(json!({
                "id":id,"title":"Suite de la lecture","queuePosition":1000,
                "items":[{"id":fresh_id(),"kind":"audio","title":"Extrait",
                    "origin":card["id"],"edition":edition,"size":0}]
            }))
            .unwrap()
        };
        let id = fresh_id();
        assert!(propose(&state, &peer, reference(&id, json!(hash("wrong")))).is_err());
        propose(&state, &peer, reference(&id, card["version"].clone())).unwrap();
        review(&state, tmp.path(), &id, true).unwrap();
        let inbox = read(&state).unwrap().inbox;
        assert_eq!(inbox[0].required, 0);
        assert!(inbox[0].local.values().any(|id| id == "pc"));
        complete(&service, &peer, &id).unwrap();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Proposal {
    id: String,
    title: String,
    playlist: Option<String>,
    playlist_key: Option<String>,
    queue_position: Option<u64>,
    items: Vec<Upload>,
}

fn opaque(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
}

fn validate(item: &mut Upload) -> HttpResult<()> {
    if !opaque(&item.id)
        || !matches!(item.kind.as_str(), "audio" | "video")
        || item.seconds > 1_000_000_000
        || item.size > MAX_BYTES
        || item.part.is_some_and(|n| n == 0 || n > 1_000_000)
        || item.video_id.as_deref().is_some_and(|v| {
            v.len() > 120
                || !v
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        })
    {
        return Err(400);
    }
    if !item.link.is_empty() {
        item.link = public_link(&item.link).ok_or(400u16)?;
    }
    if item.origin.is_some() || item.edition.is_some() {
        if !item.origin.as_deref().is_some_and(opaque)
            || !item.edition.as_deref().is_some_and(digest_ok)
            || item.size != 0
            || !item.digest.is_empty()
            || !item.format.is_empty()
            || !item.link.is_empty()
        {
            return Err(400);
        }
    } else if item.size > 0 {
        if !digest_ok(&item.digest) || media_mime(&item.kind, &item.format).is_none() {
            return Err(415);
        }
    } else if item.link.is_empty() || !item.digest.is_empty() || !item.format.is_empty() {
        return Err(400);
    }
    item.title = public_text(&item.title, 256);
    if item.title.is_empty() {
        item.title = "Sans titre".into();
    }
    item.creator = public_text(&item.creator, 160);
    Ok(())
}

pub(super) fn propose(state: &AppState, peer: &str, mut proposal: Proposal) -> HttpResult<Value> {
    if !opaque(&proposal.id)
        || proposal.items.is_empty()
        || proposal.items.len() > MAX_ITEMS
        || proposal.playlist.is_some() && proposal.queue_position.is_some()
        || proposal
            .playlist_key
            .as_deref()
            .is_some_and(|key| !opaque(key) || proposal.playlist.is_none())
    {
        return Err(400);
    }
    let mut ids = HashSet::new();
    for item in &mut proposal.items {
        validate(item)?;
        if !ids.insert(item.id.clone()) {
            return Err(400);
        }
    }
    if proposal.items.iter().any(|item| item.origin.is_some()) {
        if proposal
            .queue_position
            .is_none_or(|v| v >= 1_000_000_000_000)
        {
            return Err(400);
        }
        references(state, peer, &proposal.items)?;
    }
    let id = proposal.id;
    let incoming = Incoming {
        id: id.clone(),
        peer: peer.into(),
        created: now(),
        title: public_text(&proposal.title, 100),
        status: "waiting".into(),
        playlist: proposal
            .playlist
            .map(|s| public_text(&s, 100))
            .filter(|s| !s.is_empty()),
        playlist_key: proposal.playlist_key,
        queue_position: proposal.queue_position.filter(|&v| v < 1_000_000_000_000),
        items: proposal.items,
        ..Default::default()
    };
    let status = change(state, false, |data| {
        let name = data.peer(peer)?.name.clone();
        if let Some(existing) = data.inbox.iter().find(|b| b.id == id) {
            if existing.peer != peer
                || existing.playlist_key != incoming.playlist_key
                || existing.playlist != incoming.playlist
                || existing.queue_position != incoming.queue_position
                || serde_json::to_value(&existing.items).ok()
                    != serde_json::to_value(&incoming.items).ok()
            {
                return Err("Lot à recréer.".into());
            }
            return Ok(existing.status.clone());
        }
        if data.inbox.iter().filter(|b| b.active()).count() >= 16
            || data
                .inbox
                .iter()
                .filter(|b| b.peer == peer && b.active())
                .map(|b| b.items.len())
                .sum::<usize>()
                + incoming.items.len()
                > MAX_ITEMS * 2
        {
            return Err("Trop de lots en attente.".into());
        }
        data.record(
            "link.offerReceived",
            Some(&name),
            Some(incoming.items.len()),
        );
        data.inbox.insert(0, incoming);
        let mut previous = 0;
        data.inbox.retain(|b| {
            b.active() || {
                previous += 1;
                previous <= 40
            }
        });
        Ok("waiting".into())
    })
    .map_err(|_| 409u16)?;
    Ok(json!({"id":id,"status":status}))
}

fn duplicates(state: &AppState, items: &[Upload]) -> Result<HashMap<String, String>, String> {
    let sizes: HashSet<_> = items
        .iter()
        .filter(|i| i.size > 0)
        .map(|i| (i.kind.as_str(), i.size))
        .collect();
    if sizes.is_empty() {
        return Ok(HashMap::new());
    }
    let mut matches = HashMap::new();
    let mut seen = HashSet::new();
    for local in library(state)?.into_values() {
        let Some(path) = local.path else {
            continue;
        };
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if !meta.is_file()
            || !sizes.contains(&(local.kind.as_str(), meta.len()))
            || !local.snapshot.matches(&meta)
            || !seen.insert(path.clone())
            || crate::commands::checked_media_path(state, &path).is_err()
        {
            continue;
        }
        let Ok(mut file) = File::open(&path) else {
            continue;
        };
        let Ok(sum) = file_digest(&mut file) else {
            continue;
        };
        matches.insert((local.kind, sum), local.file_id);
    }
    Ok(items
        .iter()
        .filter_map(|i| {
            matches
                .get(&(i.kind.clone(), i.digest.clone()))
                .map(|id| (i.id.clone(), id.clone()))
        })
        .collect())
}

fn references(
    state: &AppState,
    peer: &str,
    items: &[Upload],
) -> HttpResult<HashMap<String, String>> {
    let mut local = HashMap::new();
    if !items.iter().any(|item| item.origin.is_some()) {
        return Ok(local);
    }
    let (catalog, _) = super::catalog::build(state, peer)?;
    for item in items {
        let Some(id) = &item.origin else { continue };
        let source = catalog.playback(state, id)?;
        if source.size == 0
            || source.local.kind != item.kind
            || item.edition.as_ref() != Some(&source.version)
        {
            return Err(412);
        }
        local.insert(item.id.clone(), source.local.file_id.clone());
    }
    Ok(local)
}

fn staging(root: &Path, batch: &Incoming, item: &Upload) -> HttpResult<PathBuf> {
    if !opaque(&batch.id) || !opaque(&batch.peer) || !digest_ok(&item.digest) {
        return Err(400);
    }
    let mut dir = root.to_owned();
    for part in ["nearby", "incoming", &batch.peer] {
        dir.push(part);
        if dir.is_symlink() {
            return Err(409);
        }
        fs::create_dir_all(&dir).map_err(|_| 507u16)?;
    }
    let path = dir.join(format!("{}-{}.part", batch.id, item.digest));
    if path.is_symlink() {
        return Err(409);
    }
    Ok(path)
}

fn offset(path: &Path) -> u64 {
    path.symlink_metadata()
        .ok()
        .filter(|m| m.is_file())
        .map_or(0, |m| m.len())
}

fn append(path: &Path, item: &Upload, start: u64, data: &[u8]) -> HttpResult<u64> {
    if data.is_empty()
        || data.len() > CHUNK
        || start > item.size
        || data.len() as u64 > item.size - start
    {
        return Err(416);
    }
    if path.is_symlink() || offset(path) != start {
        return Err(409);
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|_| 507u16)?;
    if file.metadata().map_err(|_| 507u16)?.len() != start {
        return Err(409);
    }
    file.write_all(data).map_err(|_| 507u16)?;
    let next = start + data.len() as u64;
    if next == item.size {
        file.sync_all().map_err(|_| 507u16)?;
    }
    Ok(next)
}

fn verify(path: &Path, item: &Upload) -> HttpResult<()> {
    if offset(path) != item.size {
        return Err(409);
    }
    let mut file = File::open(path).map_err(|_| 409u16)?;
    if file_digest(&mut file)? != item.digest {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(422);
    }
    Ok(())
}

fn approved(state: &AppState, id: &str, peer: &str) -> HttpResult<Incoming> {
    read(state)
        .map_err(|_| 503u16)?
        .inbox
        .into_iter()
        .find(|b| b.id == id && b.peer == peer && b.status == "accepted")
        .ok_or(410)
}

pub(super) fn review(state: &AppState, root: &Path, id: &str, accept: bool) -> Result<(), String> {
    let batch = read(state)?
        .inbox
        .into_iter()
        .find(|b| b.id == id && b.status == "waiting")
        .ok_or("link.alreadyReceived")?;
    let mut local = duplicates(state, &batch.items)?;
    local.extend(references(state, &batch.peer, &batch.items).map_err(|_| "link.changedQueue")?);
    let mut seen = HashSet::new();
    let mut required = 0;
    let mut extra = 0;
    let mut duplicates = local.len();
    let mut folders = std::collections::BTreeMap::new();
    let mut free = crate::intake::free_space(root);
    for item in &batch.items {
        if item.size == 0 || local.contains_key(&item.id) {
            continue;
        }
        if !seen.insert((&item.kind, &item.digest)) {
            duplicates += 1;
            continue;
        }
        if !folders.contains_key(&item.kind) {
            let target = crate::intake::destination(state, &item.kind, None)?;
            crate::portable::check_path(&target)?;
            if let Some(available) = crate::intake::free_space(&target) {
                free = Some(free.map_or(available, |f| f.min(available)));
            }
            folders.insert(item.kind.clone(), target);
        }
        let path = staging(root, &batch, item).map_err(|_| "link.receiptUnavailable")?;
        required += item.size.saturating_sub(offset(&path));
        extra = extra.max(item.size);
    }
    let peak = required + extra;
    let enough = peak == 0 || free.is_none_or(|v| v >= peak + 32 * 1024 * 1024);
    // A comparison is consent for this set of copies and destinations, not
    // for any extra transfer which may be needed after a local file changes.
    let mut matched = local.iter().collect::<Vec<_>>();
    matched.sort_unstable();
    let comparison = hash(
        serde_json::to_vec(&(matched, folders, required, peak))
            .map_err(|_| "link.receiptUnavailable")?,
    );
    let changed = change(state, false, |data| {
        let row = data
            .inbox
            .iter_mut()
            .find(|b| b.id == id && b.status == "waiting")
            .ok_or("link.alreadyReceived")?;
        let changed = row.reviewed && row.comparison != comparison;
        row.required = required;
        row.duplicates = duplicates;
        row.peak = peak;
        row.free = free;
        row.comparison = comparison;
        row.reviewed = true;
        if accept && enough && !changed {
            row.status = "accepted".into();
            row.local = local;
            data.log("link.phoneAccepted");
        }
        Ok(changed)
    })?;
    if accept && !enough {
        return Err("link.receiptSpace".into());
    }
    if accept && changed {
        return Err("link.receiptChanged".into());
    }
    Ok(())
}

pub(super) fn clear_parts(root: &Path, batch: &Incoming) {
    for item in batch.items.iter().filter(|i| i.size > 0) {
        if let Ok(path) = staging(root, batch, item) {
            let _ = fs::remove_file(path);
        }
    }
}

pub(super) fn decline(
    state: &AppState,
    root: &Path,
    id: &str,
    peer: Option<&str>,
) -> HttpResult<Value> {
    let batch = change(state, false, |data| {
        let row = data
            .inbox
            .iter_mut()
            .find(|b| b.id == id && b.active() && peer.is_none_or(|p| p == b.peer))
            .ok_or("Lot indisponible.")?;
        row.status = if peer.is_some() {
            "revoked"
        } else {
            "declined"
        }
        .into();
        let snapshot = row.clone();
        data.log("link.phoneCancelled");
        Ok(snapshot)
    })
    .map_err(|_| 409u16)?;
    clear_parts(root, &batch);
    Ok(json!({"status":batch.status}))
}

pub(super) fn status(state: &AppState, root: &Path, peer: &str, id: &str) -> HttpResult<Value> {
    let batch = read(state)
        .map_err(|_| 503u16)?
        .inbox
        .into_iter()
        .find(|b| b.id == id && b.peer == peer)
        .ok_or(404u16)?;
    let mut files = Vec::new();
    if batch.status == "accepted" {
        for item in &batch.items {
            let present = batch.local.contains_key(&item.id);
            let bytes = if present || item.size == 0 {
                item.size
            } else {
                offset(&staging(root, &batch, item)?)
            };
            files.push(json!({"id":item.id,"present":present,"bytes":bytes}));
        }
    }
    Ok(json!({"id":batch.id,"status":batch.status,"items":files}))
}

pub(super) fn upload(
    state: &AppState,
    root: &Path,
    peer: &str,
    path: &str,
    range: &str,
    validator: &str,
    body: &[u8],
) -> HttpResult<Value> {
    let (id, item_id) = path.split_once('/').ok_or(400u16)?;
    let batch = approved(state, id, peer)?;
    let item = batch
        .items
        .iter()
        .find(|i| i.id == item_id && i.size > 0)
        .ok_or(404u16)?;
    if batch.local.contains_key(item_id) {
        return Err(409);
    }
    let (span, total) = range
        .strip_prefix("bytes ")
        .and_then(|r| r.split_once('/'))
        .ok_or(400u16)?;
    if total != item.size.to_string() {
        return Err(412);
    }
    let (start, length) = byte_range(&format!("bytes={span}"), validator, &item.digest, item.size)?;
    if body.len() != length {
        return Err(416);
    }
    let path = staging(root, &batch, item)?;
    let next = append(&path, item, start, body)?;
    Ok(json!({"bytes":next}))
}
fn as_link(item: &Upload) -> SavedLink {
    SavedLink {
        title: item.title.clone(),
        uploader: item.creator.clone(),
        url: item.link.clone(),
        duration_sec: (item.seconds > 0).then_some(item.seconds),
        kind: item.kind.clone(),
        part: item.part,
        video_id: item.video_id.clone(),
        ..Default::default()
    }
}

fn looks_like_media(path: &Path) -> bool {
    let mut buf = [0u8; 32];
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let Ok(n) = file.read(&mut buf) else {
        return false;
    };
    let bytes = &buf[..n];
    bytes.starts_with(b"ID3")
        || bytes.starts_with(b"fLaC")
        || bytes.starts_with(b"OggS")
        || bytes.starts_with(b"RIFF")
        || bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        || bytes.starts_with(&[0x47])
        || (n > 1 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
        || matches!(bytes.get(4..8), Some(b"ftyp" | b"moov" | b"mdat" | b"wide"))
}

pub(super) async fn finish(service: &Service, peer: &str, path: &str) -> HttpResult<Value> {
    let (id, item_id) = path.split_once('/').ok_or(400u16)?;
    let state = &service.state;
    let batch = approved(state, id, peer)?;
    let item = batch.items.iter().find(|i| i.id == item_id).ok_or(404u16)?;
    if batch.local.contains_key(item_id) {
        return Ok(json!({"received":true}));
    }
    if item.size == 0 {
        let page = crate::online::save_link(state, as_link(item)).map_err(|_| 428u16)?;
        if !publication::same_page(item, &page) {
            return Err(428);
        }
        change(state, false, |data| {
            publication::mark(data, &batch, item, &page.id)
        })
        .map_err(|_| 409u16)?;
    } else {
        let source = staging(&service.root, &batch, item)?;
        let check_file = source.clone();
        let expected = item.clone();
        tokio::task::spawn_blocking(move || verify(&check_file, &expected))
            .await
            .map_err(|_| 500u16)??;
        if !looks_like_media(&source) {
            return Err(415);
        }
        let probe = service
            .app
            .as_ref()
            .and_then(|app| crate::media::binary_path(app, crate::media::BinaryKind::Ffprobe));
        #[cfg(test)]
        let probe =
            probe.or_else(|| std::env::var_os("KAVA_NEARBY_TEST_FFPROBE").map(PathBuf::from));
        let info = crate::media::probe_file(&probe.ok_or(503u16)?, &source)
            .await
            .map_err(|_| 415u16)?;
        if !info
            .meta
            .streams
            .iter()
            .any(|s| s.kind == item.kind && Some(s.index) != info.meta.cover_stream)
        {
            return Err(415);
        }
        let state = state.clone();
        let session = batch.clone();
        let upload = item.clone();
        tokio::task::spawn_blocking(move || {
            publish_file(&state, &session, &upload, &source, info.meta.duration_sec)
        })
        .await
        .map_err(|_| 500u16)??;
        let _ = fs::remove_file(staging(&service.root, &batch, item)?);
    }
    service.library_changed();
    Ok(json!({"received":true}))
}

pub(super) fn complete(service: &Service, peer: &str, id: &str) -> HttpResult<Value> {
    let state = &service.state;
    let batch = approved(state, id, peer)?;
    let ids = batch
        .items
        .iter()
        .map(|item| batch.local.get(&item.id).cloned().ok_or(409u16))
        .collect::<Result<Vec<String>, u16>>()?;
    let current = library(state).map_err(|_| 503u16)?;
    let existing = references(state, peer, &batch.items)?;
    let mut checked = HashSet::new();
    for item in &batch.items {
        let target = &batch.local[&item.id];
        let local = current.get(target);
        let valid = if item.origin.is_some() {
            existing.get(&item.id) == Some(target)
        } else if item.size == 0 {
            // Do not use the outbound projection here. A locally hidden
            // source is still a valid receipt for a privately accepted link.
            crate::online::by_id(state, target)
                .is_ok_and(|page| publication::same_page(item, &page))
        } else if checked.insert((target, &item.digest)) {
            // A matching duplicate can be moved or replaced between the
            // comparison and the receipt. Never use verify() here: only a
            // temporary upload may be deleted on digest mismatch.
            local
                .filter(|row| row.kind == item.kind)
                .and_then(|row| row.path.as_deref())
                .filter(|p| {
                    offset(p) == item.size && crate::commands::checked_media_path(state, p).is_ok()
                })
                .and_then(|p| File::open(p).ok())
                .and_then(|mut file| file_digest(&mut file).ok())
                .is_some_and(|sum| sum == item.digest)
        } else {
            true
        };
        if !valid {
            change(state, false, |data| {
                let row = data
                    .inbox
                    .iter_mut()
                    .find(|b| b.id == id && b.peer == peer && b.status == "accepted")
                    .ok_or("Lot non disponible.")?;
                row.status = "waiting".into();
                row.reviewed = false;
                row.local.clear();
                data.log("link.receiptChanged");
                Ok(())
            })
            .map_err(|_| 409u16)?;
            service.notify();
            return Err(412);
        }
    }
    approved(state, id, peer)?;
    // A "file and link" offer can reuse a verified, renamed local copy. Such
    // a file never goes through publish_file. Attach sources only after all
    // hashes have been rechecked, and keep a conflicting page separately.
    for item in batch
        .items
        .iter()
        .filter(|item| item.size > 0 && !item.link.is_empty())
    {
        let target = &batch.local[&item.id];
        let different = current
            .get(target)
            .and_then(|row| row.link.as_deref())
            .is_some_and(|page| page != item.link);
        let attached = (!different)
            .then(|| crate::online::save_record(state, as_link(item), Some(target)).ok())
            .flatten();
        let page = match attached {
            Some(page) => page,
            None => crate::online::save_link(state, as_link(item)).map_err(|_| 428u16)?,
        };
        if !publication::same_page(item, &page) {
            return Err(428);
        }
    }
    if let Some(name) = &batch.playlist {
        let _guard = state.lock_playlists();
        let mut lists = state.playlists().map_err(|_| 503u16)?;
        let stamp = utc_now_string();
        let key = match batch.playlist_key.as_deref() {
            Some(group) => format!("phone-{}", super::catalog::remote(peer, group)),
            None => format!("phone-{}", batch.id),
        };
        let mut seen = HashSet::new();
        let order = ids
            .into_iter()
            .filter(|id| seen.insert(id.clone()))
            .collect::<Vec<_>>();
        if let Some(list) = lists.iter_mut().find(|l| l.id == key) {
            let mut present = list.item_ids.iter().cloned().collect::<HashSet<_>>();
            let before = list.item_ids.len();
            list.item_ids
                .extend(order.into_iter().filter(|id| present.insert(id.clone())));
            if before != list.item_ids.len() {
                list.updated_at = stamp;
                state.save_playlists(&lists).map_err(|_| 503u16)?;
            }
        } else {
            lists.push(PlaylistRecord {
                id: key,
                name: name.clone(),
                item_ids: order,
                created_at: stamp.clone(),
                updated_at: stamp,
            });
            state.save_playlists(&lists).map_err(|_| 503u16)?;
        }
    }
    change(state, false, |data| {
        let row = data
            .inbox
            .iter_mut()
            .find(|b| b.id == id && b.peer == peer && b.status == "accepted")
            .ok_or("Lot non disponible.")?;
        row.status = "received".into();
        data.record("link.receiptComplete", None, Some(batch.items.len()));
        Ok(())
    })
    .map_err(|_| 409u16)?;
    clear_parts(&service.root, &batch);
    service.library_changed();
    service.notify();
    Ok(json!({"status":"received"}))
}
