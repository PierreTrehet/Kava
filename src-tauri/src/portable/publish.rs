//! Restore in two phases. Nothing is indexed until all streams, digests,
//! memberships and destination volumes have been checked. Each staged file
//! stays on its final volume so publication does not need a second full copy.
use super::{
    files::{check_path, checked_copy, open_regular, Published},
    reading::{self, Import},
    schema::{digest, label, unique_title, Track},
    Result, Status, Work,
};
use crate::{
    db::{utc_now_string, LibraryCacheRecord, PlaylistRecord},
    intake,
    path_utils::normalize_path,
    state::{AppState, DownloadJob},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{self, Seek},
    path::{Path, PathBuf},
};
use tempfile::TempPath;

const DESTINATION: &str = "link.folderUnavailable";
const SPACE: &str = "link.spaceError";
const CHANGED: &str = "link.libraryChanged";
const FAILED: &str = "link.rollback";
const RESERVE: u64 = 8 * 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
pub(super) struct Volume {
    pub name: String,
    pub required: u64,
    pub available: Option<u64>,
}

#[derive(Clone)]
pub(super) struct Locations {
    dirs: BTreeMap<String, PathBuf>,
    pub volumes: Vec<Volume>,
}

impl Locations {
    pub fn fits(&self) -> bool {
        self.volumes
            .iter()
            .all(|v| v.available.is_some_and(|bytes| bytes >= v.required))
    }
}

pub(super) fn placement_with(
    state: &AppState,
    review: &Import,
    free: impl Fn(&Path) -> Option<u64>,
) -> Result<Locations> {
    let mut needs = BTreeMap::<String, u64>::new();
    for item in review.additions() {
        *needs.entry(item.kind.clone()).or_default() += item.bytes;
    }
    let mut dirs = BTreeMap::new();
    let mut volumes = BTreeMap::new();
    for (kind, bytes) in needs {
        let path = intake::destination(state, &kind, None).map_err(|_| DESTINATION)?;
        check_path(&path)?;
        if path.exists() && !path.is_dir() {
            return Err(DESTINATION.into());
        }
        let name = path
            .components()
            .next()
            .ok_or(DESTINATION)?
            .as_os_str()
            .to_string_lossy()
            .to_uppercase();
        let info = volumes.entry(name.clone()).or_insert_with(|| Volume {
            name,
            required: RESERVE,
            available: free(&path),
        });
        info.required += bytes;
        dirs.insert(kind, path);
    }
    Ok(Locations {
        dirs,
        volumes: volumes.into_values().collect(),
    })
}

pub(super) fn locations(state: &AppState, review: &Import) -> Result<Locations> {
    placement_with(state, review, intake::free_space)
}

struct Slot {
    row: Track,
    temporary: TempPath,
}

pub(super) struct Staged {
    dirs: BTreeMap<String, PathBuf>,
    files: Vec<Slot>,
}

pub(super) fn stage(
    state: &AppState,
    review: &Import,
    selected: &Locations,
    work: &Work,
) -> Result<Staged> {
    work.check()?;
    if !selected.fits() {
        return Err(SPACE.into());
    }
    let current = locations(state, review)?;
    if current.dirs != selected.dirs {
        return Err(CHANGED.into());
    }
    if !current.fits() {
        return Err(SPACE.into());
    }
    if reading::existing(state, review.manifest(), work)? != review.known {
        return Err(CHANGED.into());
    }
    let mut files = vec![];
    reading::inspect(&review.path, Some(&review.contents), work, |row, input| {
        if review.status(row) != Status::Ready {
            return checked_copy(input, io::sink(), row, work);
        }
        let dir = current.dirs.get(&row.kind).ok_or(DESTINATION)?;
        check_path(dir)?;
        fs::create_dir_all(dir).map_err(|_| DESTINATION)?;
        check_path(dir)?;
        if intake::free_space(dir).is_none_or(|v| v < row.bytes + RESERVE) {
            return Err(SPACE.into());
        }
        let mut temp = tempfile::Builder::new()
            .prefix(".kava-portable-")
            .suffix(".tmp")
            .tempfile_in(dir)
            .map_err(|_| DESTINATION)?;
        let file = temp.as_file_mut();
        checked_copy(input, &mut *file, row, work)?;
        file.sync_all()
            .and_then(|_| file.rewind())
            .map_err(|_| DESTINATION)?;
        checked_copy(file, io::sink(), row, work)?;
        files.push(Slot {
            row: row.clone(),
            temporary: temp.into_temp_path(),
        });
        Ok(())
    })?;
    work.check()?;
    Ok(Staged {
        dirs: current.dirs,
        files,
    })
}

pub(super) struct Verified(Staged);

impl Staged {
    pub async fn verify(mut self, probe: &Path, work: &Work) -> Result<Verified> {
        let count = self.files.len();
        for (index, slot) in self.files.iter_mut().enumerate() {
            work.step("link.stepTracks", index + 1, count)?;
            let info = crate::media::probe_file(probe, &slot.temporary)
                .await
                .map_err(|_| "link.mediaError")?;
            if !info.meta.streams.iter().any(|stream| {
                stream.kind == slot.row.kind && Some(stream.index) != info.meta.cover_stream
            }) {
                return Err("link.trackInvalid".into());
            }
            if let Some(seconds) = info.meta.duration_sec {
                slot.row.seconds = seconds;
            }
        }
        Ok(Verified(self))
    }
}

fn new_file(dir: &Path, track: &Track) -> Result<PathBuf> {
    let stem = sanitize_filename::sanitize(label(&track.title, 90));
    let stem = if stem.trim().is_empty() {
        "Kava"
    } else {
        stem.trim()
    };
    for n in 1..=10_000 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!(" ({n})")
        };
        let path = dir.join(format!("{stem}{suffix}.{}", track.ext()));
        if path.parent() != Some(dir) {
            return Err(DESTINATION.into());
        }
        match path.symlink_metadata() {
            Ok(_) => continue,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(path),
            _ => return Err(DESTINATION.into()),
        }
    }
    Err(DESTINATION.into())
}

fn cache(track: &Track, path: &Path, when: &str) -> LibraryCacheRecord {
    LibraryCacheRecord {
        id: format!("fs-{}", uuid::Uuid::new_v4()),
        video_id: None,
        source: "unknown".into(),
        source_label: Some("Playlist transportable".into()),
        kind: track.kind.clone(),
        title: track.title.clone(),
        uploader: track.creator.clone(),
        license_label: None,
        path: normalize_path(path),
        artwork_path: None,
        webpage_url: None,
        duration_sec: (track.seconds > 0).then_some(track.seconds),
        size_bytes: Some(track.bytes),
        created_at: when.into(),
        updated_at: when.into(),
        playlist_id: None,
        playlist_name: None,
        folder_id: None,
        folder_name: None,
        folder_path: None,
        folder_kind: None,
    }
}

pub(super) struct Imported {
    pub files: usize,
    pub created: usize,
    pub linked: usize,
    pub jobs: Vec<DownloadJob>,
}

fn merge_groups(
    review: &Import,
    index: &HashMap<String, String>,
    lists: &mut Vec<PlaylistRecord>,
    now: &str,
) -> Result<(usize, usize)> {
    let by_id: HashMap<_, _> = review
        .manifest()
        .media
        .iter()
        .map(|t| (&t.id, &t.sha256))
        .collect();
    let mut names: HashSet<_> = lists.iter().map(|l| l.name.to_lowercase()).collect();
    let mut positions = lists
        .iter()
        .enumerate()
        .map(|(i, p)| (p.id.clone(), i))
        .collect::<HashMap<_, _>>();
    let mut created = 0;
    let mut linked = 0;
    for group in &review.manifest().groups {
        let checksums = group
            .media_ids
            .iter()
            .map(|key| by_id[key])
            .collect::<Vec<_>>();
        // Portable IDs depend only on a list's name and ordered fingerprints.
        // Local paths, device identifiers and archive order have no influence.
        let stamp = serde_json::to_vec(&(&group.name, &checksums)).map_err(|_| FAILED)?;
        let id = format!("portable-{}", digest(stamp));
        let ids = checksums
            .iter()
            .filter_map(|key| index.get(*key).cloned())
            .collect::<Vec<_>>();
        if ids.is_empty() && !checksums.is_empty() {
            continue;
        }
        if let Some(&at) = positions.get(&id) {
            let list = &mut lists[at];
            let known: HashSet<_> = list.item_ids.iter().cloned().collect();
            let additions = ids.iter().filter(|item| !known.contains(*item)).count();
            if additions > 0 {
                let original: Vec<_> = ids
                    .iter()
                    .filter(|item| known.contains(*item))
                    .cloned()
                    .collect();
                if list.item_ids == original {
                    list.item_ids = ids;
                } else {
                    list.item_ids
                        .extend(ids.into_iter().filter(|item| !known.contains(item)));
                }
                list.updated_at = now.into();
                linked += additions;
            }
        } else if !lists
            .iter()
            .any(|p| p.name == group.name && p.item_ids == ids)
        {
            positions.insert(id.clone(), lists.len());
            linked += ids.len();
            created += 1;
            lists.push(PlaylistRecord {
                id,
                name: unique_title(&group.name, &mut names),
                item_ids: ids,
                created_at: now.into(),
                updated_at: now.into(),
            });
        }
    }
    Ok((created, linked))
}

impl Verified {
    pub fn publish(self, state: &AppState, review: &Import, work: &Work) -> Result<Imported> {
        work.check()?;
        let Staged { files, dirs } = self.0;
        // Check copies once more after all probes. A USB disk or library can
        // change while a long verification is in progress.
        if locations(state, review)?.dirs != dirs
            || reading::existing(state, review.manifest(), work)? != review.known
        {
            return Err(CHANGED.into());
        }
        let mut index: HashMap<_, _> = review
            .known
            .iter()
            .map(|(key, local)| (key.clone(), local.id.clone()))
            .collect();
        let now = utc_now_string();
        let mut cache_rows = Vec::with_capacity(files.len());
        let mut placed = Published::default();
        let total = files.len();
        for (i, slot) in files.into_iter().enumerate() {
            work.step("link.stepSave", i + 1, total)?;
            let dir = dirs.get(&slot.row.kind).ok_or(DESTINATION)?;
            check_path(dir)?;
            let path = new_file(dir, &slot.row)?;
            let mut file = open_regular(&slot.temporary)?;
            checked_copy(&mut file, io::sink(), &slot.row, work)?;
            drop(file);
            placed
                .place(slot.temporary, &path)
                .map_err(|_| DESTINATION)?;
            let record = cache(&slot.row, &path, &now);
            index.insert(slot.row.sha256, record.id.clone());
            cache_rows.push(record);
        }
        work.check()?;
        let _guard = state.lock_playlists();
        let mut lists = state.playlists().map_err(|_| FAILED)?;
        let (created, linked) = merge_groups(review, &index, &mut lists, &now)?;
        work.check()?;
        let jobs = if created == 0 && linked == 0 && cache_rows.is_empty() {
            vec![]
        } else {
            let labels = cache_rows
                .iter()
                .map(super::imported_labels)
                .collect::<Result<Vec<_>>>()?;
            state
                .save_catalog_with_files(&lists, &[], &labels, &cache_rows)
                .map_err(|_| FAILED)?
        };
        placed.commit();
        Ok(Imported {
            files: cache_rows.len(),
            created,
            linked,
            jobs,
        })
    }
}
