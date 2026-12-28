//! Compare-and-set per field. Android keeps the last common value and proposes
//! independent updates. A stale proposal or a changed edition must be re-compared.
use super::{
    catalog::{self, Projection},
    protocol::*,
    registry::{change, read, Position},
    server::Service,
};
use crate::{
    db::{utc_now_string, PlaylistRecord},
    organizer,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use tauri::Emitter;

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Patch {
    id: String,
    version: String,
    field: String,
    before: String,
    value: String,
    preserve: bool,
}

fn label(raw: &str, max: usize, empty: bool) -> HttpResult<String> {
    let value = public_text(raw, max);
    if value != raw || (!empty && value.is_empty()) {
        return Err(400);
    }
    Ok(value)
}

fn string_list(raw: &str) -> HttpResult<Vec<String>> {
    serde_json::from_str(raw).map_err(|_| 400)
}

fn current(value: &str, patch: &Patch) -> HttpResult<bool> {
    if value == patch.value {
        return Ok(false);
    }
    if value != patch.before {
        return Err(409);
    }
    Ok(true)
}

fn check_revision(db: &Connection, view: &Projection) -> HttpResult<()> {
    let revision: i64 = db
        .query_row(
            "SELECT revision FROM nearby_registry WHERE slot=1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| 503u16)?;
    if revision != view.revision {
        return Err(409);
    }
    Ok(())
}

fn check_item(db: &Connection, view: &Projection, id: &str) -> HttpResult<()> {
    check_revision(db, view)?;
    let live: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done')
             OR EXISTS(SELECT 1 FROM library_cache WHERE id=?1)
             OR EXISTS(SELECT 1 FROM saved_links WHERE id=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(|_| 503u16)?;
    if !live {
        return Err(410);
    }
    Ok(())
}

fn copy_name(original: &str, label: &str, existing: &HashSet<String>) -> String {
    let mut count = 1;
    loop {
        let suffix = if count == 1 {
            format!(" · {label}")
        } else {
            format!(" · {label} ({count})")
        };
        let mut used = suffix.encode_utf16().count();
        let head = original
            .chars()
            .take_while(|c| {
                used += c.len_utf16();
                used <= 80
            })
            .collect::<String>();
        let name = format!("{}{suffix}", head.trim_end());
        if !existing.contains(&name.to_lowercase()) {
            return name;
        }
        count += 1;
    }
}

fn playlist(service: &Service, view: &Projection, patch: &Patch) -> HttpResult<()> {
    let previous = view.lists.get(&patch.id).ok_or(403u16)?;
    let state = &service.state;
    let _guard = state.lock_playlists();
    check_revision(&state.db().connection(), view)?;
    let mut all = state.playlists().map_err(|_| 503u16)?;
    // Read the current membership once while holding the playlist lock.
    // A reorder of thousands of songs must not reload all lists per song.
    let mut allowed: HashSet<_> = view.peer.selection.ids.iter().cloned().collect();
    for list in &all {
        if view.peer.selection.playlist_ids.contains(&list.id) {
            allowed.extend(list.item_ids.iter().cloned());
        }
    }
    let names = if patch.preserve {
        all.iter().map(|l| l.name.to_lowercase()).collect()
    } else {
        HashSet::new()
    };
    let list = all.iter_mut().find(|l| l.id == previous.id).ok_or(409u16)?;
    let stamp = utc_now_string();
    let mut alternate = None;
    if patch.field == "name" {
        if !current(&list.name, patch)? {
            return Ok(());
        }
        list.name = label(&patch.value, 100, false)?;
    } else {
        let ids: Vec<_> = list
            .item_ids
            .iter()
            .map(|id| catalog::remote(&view.peer.id, id))
            .collect();
        let proposed = string_list(&patch.value)?;
        if proposed.len() > MAX_ITEMS {
            return Err(413);
        }
        if ids == proposed {
            return Ok(());
        }
        if ids != string_list(&patch.before)? {
            return Err(409);
        }
        let mut seen = HashSet::new();
        let mut order = Vec::with_capacity(proposed.len());
        for key in &proposed {
            let item = view.resources.get(key).ok_or(404u16)?;
            if !item.shared || !seen.insert(&item.local.id) {
                return Err(403);
            }
            if !allowed.contains(&item.local.id) {
                return Err(410);
            }
            order.push(item.local.id.clone());
        }
        if patch.preserve {
            alternate = Some(PlaylistRecord {
                id: uuid::Uuid::new_v4().to_string(),
                name: copy_name(&list.name, &service.order_label.lock(), &names),
                item_ids: list.item_ids.clone(),
                created_at: stamp.clone(),
                updated_at: stamp.clone(),
            });
        }
        list.item_ids = order;
    }
    list.updated_at = stamp;
    if let Some(copy) = alternate {
        all.push(copy);
    }
    check_revision(&state.db().connection(), view)?;
    state.save_playlists(&all).map_err(|_| 503u16)?;
    Ok(())
}

fn apply(
    service: &Service,
    view: &Projection,
    patch: &Patch,
    library: &mut std::collections::HashMap<String, catalog::LocalMedia>,
) -> HttpResult<()> {
    let state = &service.state;
    let policy = &view.peer.policy;
    if !policy.writable {
        return Err(403);
    }
    if matches!(patch.field.as_str(), "order" | "name") {
        return playlist(service, view, patch);
    }
    // A playlist-only grant must remain valid through the field write.
    let _membership = state.lock_playlists();
    let resource = view.shared_resource(state, &patch.id)?;
    if patch.version != resource.version {
        return Err(412);
    }
    let id = &resource.local.id;
    let media = library.get_mut(id).ok_or(410u16)?;
    resource.check_version(media.clone())?;
    match patch.field.as_str() {
        "favorite" if policy.favorites => {
            let value = patch.value.parse::<bool>().map_err(|_| 400u16)?;
            let mut db = state.db().connection();
            let tx = db.transaction().map_err(|_| 503u16)?;
            check_item(&tx, view, id)?;
            let old: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM library_favorites WHERE id=?1)",
                    [id],
                    |r| r.get(0),
                )
                .map_err(|_| 503u16)?;
            if current(&old.to_string(), patch)? {
                let query = if value {
                    "INSERT OR IGNORE INTO library_favorites(id) VALUES(?1)"
                } else {
                    "DELETE FROM library_favorites WHERE id=?1"
                };
                tx.execute(query, [id]).map_err(|_| 503u16)?;
                tx.commit().map_err(|_| 503u16)?;
            }
        }
        "position" if policy.positions => {
            let active = service.active_item.lock();
            if active.as_ref() == Some(id) {
                return Err(423);
            }
            let millis = patch.value.parse::<u64>().map_err(|_| 400u16)?;
            let previous = read(state)
                .map_err(|_| 503u16)?
                .positions
                .get(id)
                .cloned()
                .unwrap_or_default();
            let duration = if media.seconds > 0 {
                media.seconds.saturating_mul(1000)
            } else {
                previous.duration
            };
            if millis >= duration || millis > 1_000_000_000_000 {
                return Err(400);
            }
            if current(&previous.millis.to_string(), patch)? {
                let next = Position {
                    millis,
                    duration,
                    updated_at: now(),
                };
                super::registry::transaction(state, false, |d, tx| {
                    check_item(tx, view, id).map_err(|_| "link.staleSelection")?;
                    if d.positions.get(id).map_or(0, |p| p.millis) != previous.millis {
                        return Err("La position a changé.".into());
                    }
                    d.positions.insert(id.clone(), next.clone());
                    Ok(())
                })
                .map_err(|_| 409u16)?;
                if let Some(app) = &service.app {
                    let _ = app.emit(
                        "kava-nearby-bookmark",
                        json!({
                            "id":id,"millis":millis,"expected":previous.millis,"duration":duration,
                            "updatedAt":next.updated_at
                        }),
                    );
                }
            }
        }
        "title" | "artist" | "tags" if policy.metadata => {
            // Verify and modify just this row in one transaction. A desktop
            // edit may have arrived after the batch snapshot was assembled.
            let mut db = state.db().connection();
            let tx = db.transaction().map_err(|_| 503u16)?;
            check_item(&tx, view, id)?;
            let data: Option<String> = tx
                .query_row("SELECT data FROM library_details WHERE id=?1", [id], |r| {
                    r.get(0)
                })
                .optional()
                .map_err(|_| 503u16)?;
            let mut details: organizer::Details = data
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(|_| 503u16)?
                .unwrap_or_default();
            media.overlay(&details);
            match patch.field.as_str() {
                "title" => {
                    if !current(media.custom_title().ok_or(403u16)?, patch)? {
                        return Ok(());
                    }
                    details.title = Some(label(&patch.value, 512, true)?);
                }
                "artist" => {
                    if !current(media.custom_artist().ok_or(403u16)?, patch)? {
                        return Ok(());
                    }
                    details.artist = Some(label(&patch.value, 256, true)?);
                }
                "tags" => {
                    let shared = media.shared_tags().ok_or(403u16)?;
                    let proposed = string_list(&patch.value)?;
                    if proposed.len() > 64 {
                        return Err(413);
                    }
                    // Labels form a set. Reordering them is not a new edit.
                    // Never claim the PC saved two labels it would deduplicate.
                    if proposed
                        .iter()
                        .map(|v| v.to_lowercase())
                        .collect::<HashSet<_>>()
                        .len()
                        != proposed.len()
                    {
                        return Err(400);
                    }
                    let matches = |values: &[String]| {
                        values.len() == shared.len() && shared.iter().all(|v| values.contains(v))
                    };
                    if matches(&proposed) {
                        return Ok(());
                    }
                    if !matches(&string_list(&patch.before)?) {
                        return Err(409);
                    }
                    details.tags = proposed
                        .iter()
                        .map(|s| label(s, 80, false))
                        .collect::<HttpResult<Vec<_>>>()?;
                }
                _ => unreachable!(),
            }
            let next = organizer::validated(details).map_err(|_| 400u16)?;
            let json = serde_json::to_string(&next).map_err(|_| 503u16)?;
            tx.execute(
                "INSERT OR REPLACE INTO library_details(id,data) VALUES(?1, ?2)",
                params![id, json],
            )
            .map_err(|_| 503u16)?;
            tx.commit().map_err(|_| 503u16)?;
            media.overlay(&next);
        }
        _ => return Err(403),
    }
    Ok(())
}

pub(super) fn merge(
    service: &Service,
    view: &Projection,
    changes: Vec<Patch>,
) -> HttpResult<Value> {
    if changes.is_empty() || changes.len() > 128 {
        return Err(400);
    }
    let mut library = catalog::library(&service.state).map_err(|_| 503u16)?;
    let mut result = Vec::<u16>::with_capacity(changes.len());
    let mut any = false;
    for patch in changes {
        let code = match apply(service, view, &patch, &mut library) {
            Ok(()) => 200,
            Err(code) => code,
        };
        any |= code == 200;
        result.push(code);
    }
    if any {
        let _ = change(&service.state, false, |data| {
            data.record(
                "link.synchronized",
                Some(&view.peer.name),
                Some(result.iter().filter(|&&s| s == 200).count()),
            );
            Ok(())
        });
        service.library_changed();
    }
    Ok(json!({"results":result}))
}

#[cfg(test)]
mod tests {
    use super::super::registry::{Peer, Policy, Selection};
    use super::*;
    use crate::{db::Database, state::AppState};

    fn prepared(root: &std::path::Path) -> (std::sync::Arc<Service>, Projection, Patch) {
        let state = AppState::from_database(Database::memory().unwrap());
        let file = root.join("a.mp3");
        std::fs::write(&file, b"0123").unwrap();
        state
            .sync_library_cache(&[catalog::fixture("a", &file, "Exemple")], &[])
            .unwrap();
        let list = PlaylistRecord {
            id: "l".into(),
            name: "Une émission 🎧".repeat(7),
            item_ids: vec!["a".into()],
            created_at: "".into(),
            updated_at: "".into(),
        };
        state.save_playlists(&[list]).unwrap();
        change(&state, true, |d| {
            d.peers.push(Peer {
                id: "x".into(),
                selection: Selection {
                    ids: vec!["a".into()],
                    playlist_ids: vec!["l".into()],
                },
                policy: Policy {
                    metadata: true,
                    writable: true,
                    favorites: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let (view, _) = catalog::build(&state, "x").unwrap();
        let id = catalog::remote("x", "a");
        let patch = Patch {
            version: view.resources[&id].version.clone(),
            id,
            field: "title".into(),
            before: "".into(),
            value: "Mobile".into(),
            ..Default::default()
        };
        (Service::new(state, None, root.to_owned()), view, patch)
    }

    #[test]
    fn only_personal_title_artist_and_labels_can_sync_without_rewriting_album() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, mut patch) = prepared(root.path());
        organizer::save_details(
            &service.state,
            "a",
            organizer::Details {
                album: Some("Album privé".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let mut snapshot = catalog::library(&service.state).unwrap();
        let (_, wire) = catalog::build(&service.state, "x").unwrap();
        assert_eq!(wire["items"][0]["customTitle"], "");
        assert_eq!(wire["items"][0]["title"], "Exemple");
        assert!(wire["items"][0].get("album").is_none());
        patch.field = "album".into();
        patch.before = "Album privé".into();
        patch.value = "Album proposé".into();
        assert_eq!(apply(&service, &view, &patch, &mut snapshot), Err(403));
        for (name, value) in [("title", "Concert"), ("artist", "Studio")] {
            patch.field = name.into();
            patch.before.clear();
            patch.value = value.into();
            apply(&service, &view, &patch, &mut snapshot).unwrap();
            let (_, wire) = catalog::build(&service.state, "x").unwrap();
            let key = if name == "title" {
                "customTitle"
            } else {
                "artist"
            };
            assert_eq!(wire["items"][0][key], value);
            patch.before = value.into();
            patch.value.clear();
            apply(&service, &view, &patch, &mut snapshot).unwrap();
        }
        let details = organizer::all_details(&service.state)
            .unwrap()
            .remove("a")
            .unwrap();
        assert!(details.title.is_none() && details.artist.is_none());
        assert_eq!(details.album.as_deref(), Some("Album privé"));
        assert_eq!(
            catalog::library(&service.state).unwrap()["a"].title,
            "Exemple"
        );
    }

    #[test]
    fn filtered_corrections_cannot_be_mistaken_for_a_request_to_erase_them() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, mut patch) = prepared(root.path());
        let mut snapshot = catalog::library(&service.state).unwrap();
        let saved = organizer::save_details(
            &service.state,
            "a",
            organizer::Details {
                title: Some("https://example.org/track".into()),
                artist: Some(r"C:\Artist".into()),
                tags: vec!["Concert".into(), "Cookie: sid".into()],
                ..Default::default()
            },
        )
        .unwrap();
        let (_, wire) = catalog::build(&service.state, "x").unwrap();
        assert_eq!(wire["items"][0]["title"], "Sans titre");
        for (key, name, before, value) in [
            ("customTitle", "title", "Sans titre", "Concert"),
            ("artist", "artist", "", "Studio"),
            ("tags", "tags", r#"["Concert"]"#, "[]"),
        ] {
            assert!(wire["items"][0].get(key).is_none(), "{key}");
            patch.field = name.into();
            patch.before = before.into();
            patch.value = value.into();
            assert_eq!(apply(&service, &view, &patch, &mut snapshot), Err(403));
        }
        let details = &organizer::all_details(&service.state).unwrap()["a"];
        assert_eq!(details.title, saved.title);
        assert_eq!(details.artist, saved.artist);
        assert_eq!(details.tags, saved.tags);
    }

    #[test]
    fn label_order_is_irrelevant_and_duplicates_do_not_create_false_agreement() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, mut patch) = prepared(root.path());
        let mut snapshot = catalog::library(&service.state).unwrap();
        organizer::save_details(
            &service.state,
            "a",
            organizer::Details {
                tags: vec!["Solo".into(), "Concert".into()],
                ..Default::default()
            },
        )
        .unwrap();
        patch.field = "tags".into();
        patch.before = r#"["Concert","Solo"]"#.into();
        patch.value = r#"["Été","été"]"#.into();
        assert_eq!(apply(&service, &view, &patch, &mut snapshot), Err(400));
        patch.value = r#"["Collectif"]"#.into();
        apply(&service, &view, &patch, &mut snapshot).unwrap();
        assert_eq!(
            organizer::all_details(&service.state).unwrap()["a"].tags,
            ["Collectif"]
        );
        patch.value = "[]".into();
        assert_eq!(apply(&service, &view, &patch, &mut snapshot), Err(409));
    }

    #[test]
    fn a_local_edit_during_merge_is_preserved_alongside_independent_phone_edits() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, mut patch) = prepared(root.path());
        let mut snapshot = catalog::library(&service.state).unwrap();
        organizer::save_details(
            &service.state,
            "a",
            organizer::Details {
                title: Some("Titre local".into()),
                notes: Some("Note privée".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(apply(&service, &view, &patch, &mut snapshot), Err(409));
        patch.field = "artist".into();
        patch.before.clear();
        patch.value = "Atelier".into();
        apply(&service, &view, &patch, &mut snapshot).unwrap();
        let details = organizer::all_details(&service.state)
            .unwrap()
            .remove("a")
            .unwrap();
        assert_eq!(details.title.as_deref(), Some("Titre local"));
        assert_eq!(details.artist.as_deref(), Some("Atelier"));
        assert_eq!(details.notes.as_deref(), Some("Note privée"));
    }

    #[test]
    fn no_orphan_favorite_after_a_concurrent_removal() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, mut patch) = prepared(root.path());
        let mut snapshot = catalog::library(&service.state).unwrap();
        service
            .state
            .sync_library_cache(&[], &["a".into()])
            .unwrap();
        patch.field = "favorite".into();
        patch.before = "false".into();
        patch.value = "true".into();
        assert!(apply(&service, &view, &patch, &mut snapshot).is_err());
        assert!(service.state.favorites().unwrap().is_empty());
    }

    #[test]
    fn stale_permissions_are_rechecked_for_each_sync_operation() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, patch) = prepared(root.path());
        let mut snapshot = catalog::library(&service.state).unwrap();
        change(&service.state, true, |d| {
            d.peers[0].policy.writable = false;
            Ok(())
        })
        .unwrap();
        assert!(apply(&service, &view, &patch, &mut snapshot).is_err());
        assert!(organizer::all_details(&service.state).unwrap().is_empty());
    }

    #[test]
    fn preserved_orders_keep_a_visible_suffix_and_a_unique_name() {
        let root = tempfile::tempdir().unwrap();
        let (service, view, patch) = prepared(root.path());
        let mut order = Patch {
            id: catalog::remote("x", "list:l"),
            field: "order".into(),
            before: json!([patch.id]).to_string(),
            value: "[]".into(),
            preserve: true,
            ..Default::default()
        };
        for _ in 0..3 {
            playlist(&service, &view, &order).unwrap();
            std::mem::swap(&mut order.before, &mut order.value);
        }
        let copies = service
            .state
            .playlists()
            .unwrap()
            .into_iter()
            .filter(|p| p.id != "l")
            .collect::<Vec<_>>();
        assert_eq!(copies.len(), 3);
        assert!(copies
            .iter()
            .all(|p| p.name.contains("Ordre PC conservé") && p.name.encode_utf16().count() <= 80));
        assert_eq!(
            copies.iter().map(|p| &p.name).collect::<HashSet<_>>().len(),
            3
        );
    }

    #[test]
    fn cannot_change_a_private_title_or_overwrite_concurrent_edits() {
        let state = AppState::from_database(Database::memory().unwrap());
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("a.mp3");
        std::fs::write(&file, b"0123").unwrap();
        state
            .sync_library_cache(&[catalog::fixture("a", &file, "Exemple")], &[])
            .unwrap();
        let service = Service::new(state.clone(), None, root.path().to_owned());
        let details = organizer::Details {
            notes: Some("Note privée".into()),
            ..Default::default()
        };
        organizer::save_details(&state, "a", details).unwrap();
        let initial = PlaylistRecord {
            id: "l".into(),
            name: "P".into(),
            item_ids: vec!["a".into()],
            created_at: "".into(),
            updated_at: "".into(),
        };
        state.save_playlists(&[initial]).unwrap();
        change(&state, true, |d| {
            d.peers.push(Peer {
                id: "x".into(),
                selection: Selection {
                    ids: vec!["a".into()],
                    playlist_ids: vec!["l".into()],
                },
                policy: Policy {
                    positions: true,
                    metadata: true,
                    writable: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            d.positions.insert(
                "a".into(),
                Position {
                    millis: 10000,
                    ..Default::default()
                },
            );
            Ok(())
        })
        .unwrap();
        let (view, wire) = catalog::build(&state, "x").unwrap();
        assert!(!wire.to_string().contains("privée"));
        let id = catalog::remote("x", "a");
        let version = view.resources[&id].version.clone();
        let make = |field: &str, before: &str, value: &str| Patch {
            id: id.clone(),
            version: version.clone(),
            field: field.into(),
            before: before.into(),
            value: value.into(),
            ..Default::default()
        };
        let actions = vec![
            make("title", "", "Nouveau"),
            make("title", "", "Obsolète"),
            make("favorite", "false", "true"),
            make("position", "10000", "3000"),
            make("position", "10000", "12000"),
            Patch {
                field: "order".into(),
                preserve: true,
                id: catalog::remote("x", "list:l"),
                before: json!([id]).to_string(),
                value: "[]".into(),
                ..Default::default()
            },
        ];
        assert_eq!(
            merge(&service, &view, actions).unwrap()["results"],
            json!([200, 409, 403, 200, 409, 200])
        );
        let corrected = organizer::all_details(&state).unwrap().remove("a").unwrap();
        assert_eq!(corrected.title.as_deref(), Some("Nouveau"));
        assert_eq!(corrected.notes.as_deref(), Some("Note privée"));
        assert!(state
            .playlists()
            .unwrap()
            .iter()
            .any(|p| p.id != "l" && p.item_ids == ["a"]));
        *service.active_item.lock() = Some("a".into());
        let denied = merge(&service, &view, vec![make("position", "3000", "12000")]).unwrap();
        assert_eq!(denied["results"], json!([423]));
        assert_eq!(read(&state).unwrap().positions["a"].millis, 3000);
        *service.active_item.lock() = None;
        let exact = merge(&service, &view, vec![make("position", "3000", "2001")]).unwrap();
        assert_eq!(exact["results"], json!([200]));
        assert_eq!(read(&state).unwrap().positions["a"].millis, 2001);
        let reset = merge(&service, &view, vec![make("position", "2001", "0")]).unwrap();
        assert_eq!(reset["results"], json!([200]));
        // There is no positive local bookmark left to mirror after a replay.
        super::super::registry::mirror(&state, Default::default()).unwrap();
        let position = read(&state).unwrap().positions.remove("a").unwrap();
        assert_eq!(position.millis, 0);
        assert!(position.updated_at > 0);
    }
}
