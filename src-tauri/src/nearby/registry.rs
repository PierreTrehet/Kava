//! The phone receives only the opaque projection from catalog.rs. These records
//! refer to local library IDs. They are never serialized straight onto the wire.
use super::protocol::*;
use crate::{online::SavedLink, state::AppState};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn autostart_accepts_existing_pairings_but_never_new_or_temporary_ones() {
        let mut data: Registry = serde_json::from_str(r#"{"peers":[{"id":"paired"}]}"#).unwrap();
        assert!(data.may_resume());
        assert!(data.network.is_none());
        assert!(data.peers[0].selection.ids.is_empty());
        assert!(!data.peers[0].policy.stream && !data.peers[0].streaming.all);
        data.peers[0].temporary = true;
        assert!(!data.may_resume());
        assert!(!Registry::default().may_resume());
    }

    #[test]
    fn autostart_stop_survives_reopening_and_keeps_the_existing_grant() {
        let state = AppState::from_database(Database::memory().unwrap());
        let id = fresh_id();
        pair(
            &state,
            Pending {
                id: id.clone(),
                proof: proof(&"a".repeat(64)),
                name: "Android".into(),
                comparison: String::new(),
                remember: true,
                approved: true,
            },
        )
        .unwrap();
        change(&state, true, |data| {
            data.peers[0].streaming.all = true;
            data.peers[0].streaming.excluded_ids = vec!["private".into()];
            data.network = Some(crate::nearby::adapters::Endpoint {
                address: "192.168.2.7".parse().unwrap(),
                network: Some("known".to_string()),
            });
            data.stop_sharing();
            Ok(())
        })
        .unwrap();
        let previous = read(&state).unwrap();
        assert!(!previous.may_resume());
        assert_eq!(previous.peers[0].streaming.excluded_ids, ["private"]);
        change(&state, false, |data| {
            data.auto_start_disabled = false;
            Ok(())
        })
        .unwrap();
        let enabled = read(&state).unwrap();
        assert!(enabled.may_resume());
        assert!(enabled.peers[0].streaming.all);
        assert_eq!(enabled.network.unwrap().network.as_deref(), Some("known"));
        forget(&state, &id).unwrap();
        let cleared = read(&state).unwrap();
        assert!(!cleared.may_resume());
        assert!(cleared.network.is_none());
    }

    #[test]
    fn grant_is_private_by_default_and_revocation_cuts_off_existing_receipts() {
        let state = AppState::from_database(Database::memory().unwrap());
        let secret = "b".repeat(64);
        let id = fresh_id();
        let phone = Pending {
            id: id.clone(),
            proof: proof(&secret),
            name: "Android".into(),
            comparison: String::new(),
            remember: true,
            approved: true,
        };
        pair(&state, phone).unwrap();
        let peer = read(&state).unwrap().peers[0].clone();
        assert!(peer.selection.ids.is_empty());
        assert!(!peer.policy.links && !peer.policy.stream && !peer.policy.writable);
        assert_eq!(authorize(&state, &secret).unwrap().0, id);
        assert!(authorize(&state, &"a".repeat(64)).is_err());
        let batch = change(&state, true, |data| {
            data.offer(Batch {
                peer: id.clone(),
                ids: vec!["a".into()],
                origin: "chrome".into(),
                ..Default::default()
            })
        })
        .unwrap();
        assert_eq!(mobile_status(&state, &batch).unwrap(), "waiting");
        forget(&state, &id).unwrap();
        assert!(authorize(&state, &secret).is_err());
        assert_eq!(mobile_status(&state, &batch).unwrap(), "revoked");
    }

    #[test]
    fn chrome_guides_pairing_and_requires_a_choice_even_after_the_first_pairing() {
        let state = AppState::from_database(Database::memory().unwrap());
        let link = crate::online::save_link(
            &state,
            SavedLink {
                url: "https://example.org/video/2".into(),
                kind: "video".into(),
                title: "Sélection".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let id = queue_mobile(&state, vec![link]).unwrap();
        assert_eq!(mobile_status(&state, &id).unwrap(), "pairPhone");
        let phone = fresh_id();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: phone,
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        assert_eq!(mobile_status(&state, &id).unwrap(), "selectPhone");
        revoke_mobile(&state, &id).unwrap();
        assert_eq!(mobile_status(&state, &id).unwrap(), "revoked");
    }

    #[test]
    fn multiple_phones_never_receive_a_chrome_batch_implicitly() {
        let state = AppState::from_database(Database::memory().unwrap());
        for value in ["a", "b"] {
            pair(
                &state,
                Pending {
                    id: fresh_id(),
                    proof: proof(&value.repeat(64)),
                    name: "Android".into(),
                    comparison: String::new(),
                    remember: true,
                    approved: true,
                },
            )
            .unwrap();
        }
        let link = crate::online::save_link(
            &state,
            SavedLink {
                url: "https://example.org/video/1".into(),
                kind: "video".into(),
                title: "Un lien".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let id = queue_mobile(&state, vec![link.clone(), link]).unwrap();
        let batch = read(&state).unwrap().outbox.pop().unwrap();
        assert_eq!(batch.id, id);
        assert_eq!(batch.ids.len(), 1);
        assert_eq!(batch.peer, "");
        assert_eq!(mobile_status(&state, &id).unwrap(), "selectPhone");
        revoke_mobile(&state, &id).unwrap();
        assert_eq!(mobile_status(&state, &id).unwrap(), "revoked");
    }

    #[test]
    fn a_chrome_selection_cannot_silently_follow_a_replacement_page() {
        let state = AppState::from_database(Database::memory().unwrap());
        let phone = fresh_id();
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: phone.clone(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let first = crate::online::save_link(
            &state,
            SavedLink {
                url: "https://example.org/first".into(),
                kind: "video".into(),
                video_id: Some("A".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let batch = queue_mobile(&state, vec![first.clone()]).unwrap();
        let (old, wire) = super::super::catalog::build(&state, &phone).unwrap();
        assert_eq!(wire["items"][0]["link"], first.url);
        let changed = crate::online::replace_source(
            &state,
            &first.id,
            "https://example.org/other",
            None,
            Some("C".into()),
        )
        .unwrap();
        let (fresh, wire) = super::super::catalog::build(&state, &phone).unwrap();
        assert_eq!(wire["items"], serde_json::json!([]));
        assert_eq!(wire["batches"], serde_json::json!([]));
        assert!(fresh.revision > old.revision);
        assert_eq!(mobile_status(&state, &batch).unwrap(), "revoked");
        let new_batch = queue_mobile(&state, vec![changed.clone()]).unwrap();
        assert_ne!(batch, new_batch);
        let (_, fresh) = super::super::catalog::build(&state, &phone).unwrap();
        assert_eq!(fresh["items"][0]["link"], changed.url);
        assert!(!serde_json::to_string(&read(&state).unwrap())
            .unwrap()
            .contains("example.org"));
    }

    #[test]
    fn a_chrome_offer_rejects_another_edition_or_a_locally_hidden_source() {
        let state = AppState::from_database(Database::memory().unwrap());
        let page = crate::online::save_link(
            &state,
            SavedLink {
                url: "https://example.org/entry".into(),
                kind: "video".into(),
                video_id: Some("A".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let mut other = page.clone();
        other.video_id = Some("B".into());
        assert!(queue_mobile(&state, vec![other]).is_err());
        let first = queue_mobile(&state, vec![page.clone()]).unwrap();
        crate::organizer::save_details(
            &state,
            &page.id,
            crate::organizer::Details {
                hide_source: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(mobile_status(&state, &first).unwrap(), "revoked");
        assert!(queue_mobile(&state, vec![page]).is_err());
    }

    #[test]
    fn only_explicitly_shared_positions_are_mirrored() {
        let state = AppState::from_database(Database::memory().unwrap());
        let phone = fresh_id();
        let selection = Selection {
            ids: vec!["one".into()],
            playlist_ids: vec!["list".into()],
        };
        change(&state, true, |d| {
            d.peers.push(Peer {
                id: phone.clone(),
                selection,
                policy: Policy {
                    positions: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            d.peers.push(Peer {
                id: fresh_id(),
                selection: Selection {
                    ids: vec!["no".into()],
                    ..Default::default()
                },
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        state
            .save_playlists(&[crate::db::PlaylistRecord {
                id: "list".into(),
                name: "Cours".into(),
                item_ids: vec!["two".into()],
                created_at: "".into(),
                updated_at: "".into(),
            }])
            .unwrap();
        let records = || {
            ["one", "two", "no", "private"]
                .map(|id| {
                    (
                        id.into(),
                        Position {
                            millis: 4000,
                            duration: 12000,
                            updated_at: now(),
                        },
                    )
                })
                .into_iter()
                .collect()
        };
        mirror(&state, records()).unwrap();
        let initial = read(&state).unwrap().positions;
        assert_eq!(initial.len(), 2);
        assert!(initial.contains_key("two") && initial.contains_key("one"));
        state.save_playlists(&[]).unwrap();
        mirror(&state, records()).unwrap();
        assert_eq!(read(&state).unwrap().positions.len(), 1);
        forget(&state, &phone).unwrap();
        assert!(read(&state).unwrap().positions.is_empty());
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Selection {
    pub ids: Vec<String>,
    pub playlist_ids: Vec<String>,
}

// A streaming library or playlist can have individual exceptions. Keep this separate
// from copy/access selections, which always apply to the entire playlist.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StreamingSelection {
    // Absence (including all pre-0.5.3 grants) means manual selection.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub all: bool,
    pub ids: Vec<String>,
    pub playlist_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub excluded_ids: Vec<String>,
}

impl StreamingSelection {
    pub fn keys<'a>(&'a self, members: impl Iterator<Item = &'a String>) -> HashSet<String> {
        let excluded: HashSet<_> = self.excluded_ids.iter().collect();
        self.ids
            .iter()
            .chain(members.filter(|id| !excluded.contains(id)))
            .cloned()
            .collect()
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Policy {
    pub stream: bool,
    pub links: bool,
    pub positions: bool,
    pub favorites: bool,
    pub metadata: bool,
    pub writable: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Peer {
    pub id: String,
    pub name: String,
    pub created: u64,
    pub selection: Selection,
    pub streaming: StreamingSelection,
    pub policy: Policy,
    pub temporary: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct LocalList {
    pub id: String,
    pub name: String,
    pub ids: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Batch {
    pub id: String,
    pub peer: String,
    pub created: u64,
    pub title: String,
    pub origin: String,
    pub status: String,
    // Number selected at acceptance, then the number actually received.
    // Existing profiles without a confirmation keep this unknown.
    pub confirmed: Option<usize>,
    pub ids: Vec<String>,
    // A Chrome proposal is permission for these exact pages. Keep only
    // their fingerprints here, not a second copy of the browsing history.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub page_keys: HashMap<String, String>,
    pub lists: Vec<LocalList>,
    pub links: bool,
    pub queue_position: Option<u64>,
}

impl Batch {
    pub fn active(&self) -> bool {
        matches!(self.status.as_str(), "waiting" | "accepted")
    }

    fn current_pages(&self, conn: &rusqlite::Connection) -> Result<bool, String> {
        if self.page_keys.is_empty() {
            return Ok(true);
        }
        let mut find = conn
            .prepare_cached(
                "SELECT l.data FROM saved_links l
             LEFT JOIN library_details d ON d.id=l.id
             WHERE l.id=?1 AND COALESCE(json_extract(d.data,'$.hideSource'),0)=0",
            )
            .map_err(db_error)?;
        for (id, expected) in &self.page_keys {
            let encoded = find
                .query_row([id], |row| row.get::<_, String>(0))
                .optional()
                .map_err(db_error)?;
            let Some(encoded) = encoded else {
                return Ok(false);
            };
            let saved: SavedLink = serde_json::from_str(&encoded).map_err(db_error)?;
            if page_key(&saved)? != *expected {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn page_key(link: &SavedLink) -> Result<String, String> {
    Ok(hash(
        serde_json::to_vec(&(&link.url, &link.kind, link.part, &link.video_id))
            .map_err(db_error)?,
    ))
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Upload {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub kind: String,
    pub format: String,
    pub size: u64,
    pub seconds: u64,
    pub digest: String,
    pub link: String,
    pub part: Option<u32>,
    pub video_id: Option<String>,
    // Return an already-authorized PC stream in a mixed handoff. No local
    // identifier, path, URL or digest travels back for this item.
    pub origin: Option<String>,
    pub edition: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Incoming {
    pub id: String,
    pub peer: String,
    pub created: u64,
    pub title: String,
    pub status: String,
    pub items: Vec<Upload>,
    pub local: HashMap<String, String>,
    pub playlist: Option<String>,
    pub playlist_key: Option<String>,
    pub queue_position: Option<u64>,
    pub required: u64,
    pub duplicates: usize,
    pub reviewed: bool,
    pub comparison: String,
    pub free: Option<u64>,
    pub peak: u64,
}

impl Incoming {
    pub fn active(&self) -> bool {
        matches!(self.status.as_str(), "waiting" | "accepted")
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Entry {
    pub time: u64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Registry {
    // Old registries do not have startup settings. Only a remembered pairing can resume.
    pub auto_start_disabled: bool,
    pub network: Option<super::adapters::Endpoint>,
    pub last_port: Option<u16>,
    pub peers: Vec<Peer>,
    pub outbox: Vec<Batch>,
    pub inbox: Vec<Incoming>,
    pub journal: Vec<Entry>,
    pub positions: HashMap<String, Position>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Position {
    pub millis: u64,
    pub updated_at: u64,
    pub duration: u64,
}

impl Registry {
    pub fn may_resume(&self) -> bool {
        !self.auto_start_disabled && self.peers.iter().any(|p| !p.temporary)
    }

    pub fn stop_sharing(&mut self) {
        // Explicit Stop (also in the tray) is different from closing Kava.
        if self.peers.iter().any(|p| !p.temporary) {
            self.auto_start_disabled = true;
        }
        self.positions.clear();
        self.log("link.stopped");
    }

    pub fn log(&mut self, message: &'static str) {
        self.record(message, None, None);
    }

    // Keep data and the display language independent. A device name can
    // contain punctuation and must never be parsed as a message template.
    pub fn record(&mut self, message: &'static str, name: Option<&str>, count: Option<usize>) {
        self.journal.insert(
            0,
            Entry {
                time: now(),
                message: message.into(),
                name: name.map(str::to_owned),
                count,
            },
        );
        self.journal.truncate(80);
    }

    pub fn peer(&self, id: &str) -> Result<&Peer, String> {
        self.peers
            .iter()
            .find(|d| d.id == id)
            .ok_or_else(|| "Ce téléphone n’est plus associé.".into())
    }

    // A phone gets one catalogue. An overlapping copy, access or stream
    // grant occupies a single slot. Check the union in the same transaction
    // as each new grant so the previous catalogue survives an oversized edit.
    pub fn check_capacity(
        &self,
        id: &str,
        lists: &[crate::db::PlaylistRecord],
    ) -> Result<(), String> {
        self.check_capacity_with_stream(id, lists, HashSet::new())
    }

    pub fn check_capacity_with_stream(
        &self,
        id: &str,
        lists: &[crate::db::PlaylistRecord],
        mut ids: HashSet<String>,
    ) -> Result<(), String> {
        if id.is_empty() {
            return Ok(());
        }
        let peer = self.peer(id)?;
        let stream = &peer.streaming;
        if !stream.all {
            ids.extend(
                stream.keys(
                    lists
                        .iter()
                        .filter(|list| stream.playlist_ids.contains(&list.id))
                        .flat_map(|list| list.item_ids.iter()),
                ),
            );
        }
        ids.extend(peer.selection.ids.iter().cloned());
        ids.extend(
            lists
                .iter()
                .filter(|list| peer.selection.playlist_ids.contains(&list.id))
                .flat_map(|list| list.item_ids.iter().cloned()),
        );
        for batch in self.outbox.iter().filter(|b| b.peer == id && b.active()) {
            ids.extend(batch.ids.iter().cloned());
            if ids.len() > MAX_ITEMS {
                break;
            }
        }
        if ids.len() > MAX_ITEMS {
            Err("link.limitSelection".into())
        } else {
            Ok(())
        }
    }

    pub fn offer(&mut self, mut batch: Batch) -> Result<String, String> {
        if !batch.peer.is_empty() {
            self.peer(&batch.peer)?;
        }
        if batch.ids.is_empty() || batch.ids.len() > MAX_ITEMS {
            return Err("Sélection vide ou trop grande. Choisissez jusqu’à 12 000 titres.".into());
        }
        if self.outbox.iter().filter(|b| b.active()).count() >= 64 {
            return Err("Trop de lots en attente. Annulez les envois inutiles.".into());
        }
        let id = fresh_id();
        batch.id = id.clone();
        batch.status = "waiting".into();
        batch.confirmed = None;
        batch.created = now();
        self.record("link.pendingPhone", None, Some(batch.ids.len()));
        self.outbox.insert(0, batch);
        let mut past = 0;
        self.outbox.retain(|b| {
            b.active() || {
                past += 1;
                past <= 100
            }
        });
        Ok(id)
    }

    fn remove_peer(&mut self, id: &str) {
        self.peers.retain(|p| p.id != id);
        if self.peers.is_empty() {
            self.network = None;
            self.last_port = None;
        }
        if !self.peers.iter().any(|p| p.policy.positions) {
            self.positions.clear();
        }
        for batch in self
            .outbox
            .iter_mut()
            .filter(|b| b.peer == id && b.active())
        {
            batch.status = "revoked".into();
        }
        for offer in self.inbox.iter_mut().filter(|b| b.peer == id && b.active()) {
            offer.status = "revoked".into();
        }
    }
}

const DB_ERROR: &str = "Impossible d’enregistrer la liaison sur ce PC.";

fn db_error<T>(_: T) -> String {
    DB_ERROR.into()
}

fn run_id() -> &'static str {
    static RUN: OnceLock<String> = OnceLock::new();
    RUN.get_or_init(fresh_id)
}

// One registry for the active profile. A compact lookup table allows revocation
// checks on every byte range without reloading the catalogue or the transfer log.
fn init(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS nearby_registry(
            slot INTEGER PRIMARY KEY CHECK(slot=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
        INSERT OR IGNORE INTO nearby_registry(slot, revision, data) VALUES(1,0,'{}');
        CREATE TABLE IF NOT EXISTS nearby_peers(
            id TEXT PRIMARY KEY, proof TEXT NOT NULL UNIQUE, session TEXT NOT NULL);",
    )
    .map_err(db_error)
}

fn load(conn: &rusqlite::Connection) -> Result<(i64, Registry), String> {
    let (mut revision, text) = conn
        .query_row(
            "SELECT revision,data FROM nearby_registry WHERE slot=1",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .map_err(db_error)?;
    let mut data: Registry = serde_json::from_str(&text).map_err(db_error)?;
    // A page can be repaired or removed while both Chrome and Android are
    // closed. Withdraw the original selection on the next read. Increasing
    // the revision also invalidates projected resources on open connections.
    let mut withdrawn = false;
    for batch in data.outbox.iter_mut().filter(|b| b.active()) {
        if !batch.current_pages(conn)? {
            batch.status = "revoked".into();
            withdrawn = true;
        }
    }
    if withdrawn {
        data.log("link.chromeChanged");
        revision += 1;
        let json = serde_json::to_string(&data).map_err(db_error)?;
        conn.execute(
            "UPDATE nearby_registry SET revision=?1, data=?2 WHERE slot=1",
            params![revision, json],
        )
        .map_err(db_error)?;
    }
    for peer in data.peers.clone().into_iter().filter(|p| p.temporary) {
        let active = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM nearby_peers WHERE id=? AND session=?)",
                params![peer.id, run_id()],
                |r| r.get::<_, bool>(0),
            )
            .map_err(db_error)?;
        if !active {
            data.remove_peer(&peer.id);
        }
    }
    Ok((revision, data))
}

pub(super) fn snapshot(state: &AppState) -> Result<(i64, Registry), String> {
    let conn = state.db().connection();
    init(&conn)?;
    load(&conn)
}

pub(super) fn read(state: &AppState) -> Result<Registry, String> {
    snapshot(state).map(|(_, data)| data)
}

pub(super) fn mirror(
    state: &AppState,
    mut records: HashMap<String, Position>,
) -> Result<(), String> {
    if records.len() > 500 {
        return Err("Liste de reprises trop longue.".into());
    }
    // Resolve playlist membership outside the SQLite transaction. The HTTP
    // projection also rechecks the recipient's individual permissions.
    let playlists = state.playlists().map_err(|_| "Playlists indisponibles.")?;
    change(state, false, |data| {
        let mut allowed = HashSet::new();
        let mut groups = HashSet::new();
        for peer in data.peers.iter().filter(|p| p.policy.positions) {
            allowed.extend(peer.selection.ids.iter());
            groups.extend(peer.selection.playlist_ids.iter());
        }
        for list in playlists.iter().filter(|p| groups.contains(&p.id)) {
            allowed.extend(list.item_ids.iter());
        }
        // The desktop only stores positive bookmarks. A deliberate replay
        // acknowledged here still has a timestamp until a new play supersedes
        // it or the owner removes the position grant.
        for (id, previous) in &data.positions {
            if previous.millis == 0 && previous.updated_at > 0 && allowed.contains(id) {
                records
                    .entry(id.clone())
                    .or_insert_with(|| previous.clone());
            }
        }
        records.retain(|id, value| allowed.contains(id) && value.millis < value.duration);
        data.positions = records;
        Ok(())
    })
}

pub(super) fn transaction<T>(
    state: &AppState,
    permissions_changed: bool,
    op: impl FnOnce(&mut Registry, &rusqlite::Transaction<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let mut conn = state.db().connection();
    init(&conn)?;
    let tx = conn.transaction().map_err(db_error)?;
    let (rev, mut data) = load(&tx)?;
    tx.execute(
        "DELETE FROM nearby_peers WHERE session<>'' AND session<>?",
        [run_id()],
    )
    .map_err(db_error)?;
    let result = op(&mut data, &tx)?;
    let text = serde_json::to_string(&data).map_err(db_error)?;
    tx.execute(
        "UPDATE nearby_registry SET revision=?1, data=?2 WHERE slot=1",
        params![rev + i64::from(permissions_changed), text],
    )
    .map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    Ok(result)
}

pub(super) fn change<T>(
    state: &AppState,
    permissions_changed: bool,
    op: impl FnOnce(&mut Registry) -> Result<T, String>,
) -> Result<T, String> {
    transaction(state, permissions_changed, |data, _| op(data))
}

pub(super) fn pair(state: &AppState, phone: Pending) -> Result<(), String> {
    transaction(state, true, |data, conn| {
        if !phone.approved || data.peers.len() >= 16 {
            return Err("Association refusée ou trop d’appareils mémorisés.".into());
        }
        conn.execute(
            "INSERT INTO nearby_peers(id,proof,session) VALUES(?,?,?)",
            params![
                phone.id,
                phone.proof,
                if phone.remember { "" } else { run_id() }
            ],
        )
        .map_err(db_error)?;
        data.record("link.paired", Some(&phone.name), None);
        data.peers.push(Peer {
            id: phone.id,
            name: phone.name,
            created: now(),
            temporary: !phone.remember,
            ..Peer::default()
        });
        Ok(())
    })
}

pub(super) fn authorize(state: &AppState, secret: &str) -> HttpResult<(String, i64)> {
    if !digest_ok(secret) {
        return Err(401);
    }
    state
        .db()
        .connection()
        .query_row(
            "SELECT id,revision FROM nearby_peers,nearby_registry
         WHERE proof=?1 AND session IN ('',?2) AND slot=1",
            params![proof(secret), run_id()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| 503u16)?
        .ok_or(401)
}

// After TLS authorization, a Cast session checks revocation on every block
// without retaining the controller credential or rebuilding its catalogue.
pub(super) fn peer_revision(state: &AppState, id: &str) -> HttpResult<i64> {
    state
        .db()
        .connection()
        .query_row(
            "SELECT revision FROM nearby_peers,nearby_registry
             WHERE id=?1 AND session IN ('',?2) AND slot=1",
            params![id, run_id()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| 503u16)?
        .ok_or(401)
}

pub(super) fn forget(state: &AppState, id: &str) -> Result<(), String> {
    transaction(state, true, |data, conn| {
        let name = data.peer(id)?.name.clone();
        data.remove_peer(id);
        conn.execute("DELETE FROM nearby_peers WHERE id=?", [id])
            .map_err(db_error)?;
        data.record("link.unpaired", Some(&name), None);
        Ok(())
    })
}

pub(crate) fn queue_mobile(state: &AppState, links: Vec<SavedLink>) -> Result<String, String> {
    if links.is_empty() || links.len() > 50 {
        return Err("Sélectionnez entre 1 et 50 titres.".into());
    }
    let mut ids = Vec::new();
    let mut page_keys = HashMap::new();
    let invalid = "Ce lien ne peut pas être partagé. Sélectionnez sa page d’origine.";
    for link in links {
        if super::protocol::public_link(&link.url).is_none() {
            return Err(invalid.into());
        }
        let key = page_key(&link)?;
        match page_keys.insert(link.id.clone(), key.clone()) {
            Some(first) if first != key => return Err(invalid.into()),
            Some(_) => {}
            None => ids.push(link.id),
        }
    }
    let lists = state.playlists().map_err(db_error)?;
    transaction(state, true, |data, tx| {
        let peer = match data.peers.as_slice() {
            [phone] => phone.id.clone(),
            _ => String::new(),
        };
        let batch = Batch {
            peer: peer.clone(),
            ids,
            page_keys,
            title: "Sélection Chrome".into(),
            origin: "chrome".into(),
            links: true,
            ..Batch::default()
        };
        if !batch.current_pages(tx)? {
            return Err(invalid.into());
        }
        let id = data.offer(batch)?;
        data.check_capacity(&peer, &lists)
            .map_err(|_| "Le catalogue du téléphone est limité à 12 000 titres.")?;
        Ok(id)
    })
}

pub(crate) fn mobile_receipt(
    state: &AppState,
    id: &str,
) -> Result<(String, Option<usize>, usize), String> {
    let data = read(state)?;
    let paired = !data.peers.is_empty();
    data.outbox
        .into_iter()
        .find(|b| b.id == id && b.origin == "chrome")
        .map(|b| {
            let count = match b.status.as_str() {
                "accepted" | "received" => b.confirmed,
                _ => None,
            };
            // Without a recipient the phone cannot see this offer. Tell the
            // panel where to continue, without sharing any device identifiers.
            let state = if b.status == "waiting" && b.peer.is_empty() {
                if paired { "selectPhone" } else { "pairPhone" }.into()
            } else {
                b.status
            };
            (state, count, b.ids.len())
        })
        .ok_or_else(|| "Sélection mobile introuvable.".into())
}

#[cfg(test)]
pub(super) fn mobile_status(state: &AppState, id: &str) -> Result<String, String> {
    mobile_receipt(state, id).map(|(status, _, _)| status)
}

pub(crate) fn revoke_mobile(state: &AppState, id: &str) -> Result<(), String> {
    change(state, true, |data| {
        let batch = data
            .outbox
            .iter_mut()
            .find(|b| b.id == id && b.origin == "chrome" && b.active())
            .ok_or("Ce lot ne peut plus être annulé.")?;
        batch.status = "revoked".into();
        data.log("link.cancelledChrome");
        Ok(())
    })
}
