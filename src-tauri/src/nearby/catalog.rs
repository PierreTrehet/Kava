//! Grant projection. The HTTP protocol has no filename, directory or URL lookup.
//! Wire IDs are scoped to a pairing. A locally cached path is never a wire ID.
use super::{protocol::*, registry::*};
use crate::{artwork, db::PlaylistRecord, state::AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Default)]
pub(super) struct LocalMedia {
    pub id: String,
    pub file_id: String,
    page_only: bool,
    missing: bool,
    indexed: bool,
    pub snapshot: crate::db::FileSnapshot,
    pub title: String,
    original_title: Option<String>,
    private_title: bool,
    private_artist: bool,
    private_tags: bool,
    pub creator: String,
    pub kind: String,
    pub seconds: u64,
    pub link: Option<String>,
    pub part: Option<u32>,
    pub video_id: Option<String>,
    pub path: Option<PathBuf>,
    pub artwork: Option<String>,
    pub artist: String,
    pub tags: Vec<String>,
}

impl LocalMedia {
    // Only an actual bookmark can publish a page. Never fall back to the
    // source URL of an excluded, inaccessible or unsupported physical file.
    fn web_stream(&self) -> Option<WebStream<'_>> {
        if !self.page_only || self.missing || self.path.is_some() || !self.file_id.is_empty() {
            return None;
        }
        Some(WebStream {
            url: self.link.as_deref()?,
            part: self.part,
            video_id: self.video_id.as_deref(),
        })
    }

    pub(super) fn streamable(&self) -> bool {
        self.web_stream().is_some() || self.stream_file().is_some()
    }

    pub(super) fn stream_file(&self) -> Option<(String, String, u64)> {
        let path = self.path.as_deref()?;
        let format = path.extension()?.to_str()?.to_ascii_lowercase();
        media_mime(&self.kind, &format)?;
        let meta = path.symlink_metadata().ok()?;
        if !self.snapshot.matches(&meta) {
            return None;
        }
        let (version, size) = version(&meta, path, &self.kind)?;
        Some((format, version, size))
    }

    pub(super) fn overlay(&mut self, details: &crate::organizer::Details) {
        if let Some(original) = self.original_title.take() {
            self.title = original;
        }
        if let Some(title) = &details.title {
            self.original_title = Some(std::mem::replace(&mut self.title, usable_title(title)));
        }
        self.private_title = details
            .title
            .as_ref()
            .is_some_and(|title| title != &self.title);
        self.artist = public_text(details.artist.as_deref().unwrap_or_default(), 256);
        self.private_artist = details
            .artist
            .as_ref()
            .is_some_and(|name| name != &self.artist);
        self.tags = details
            .tags
            .iter()
            .map(|s| public_text(s, 80))
            .filter(|s| !s.is_empty())
            .take(64)
            .collect();
        self.private_tags = self.tags != details.tags;
    }

    // A display title always exists. Only an explicit override is writable
    // remotely. Clearing it restores the title of this particular copy.
    // Omit a filtered field entirely. An empty value would let the phone
    // interpret a private correction as an intentional reset.
    pub(super) fn custom_title(&self) -> Option<&str> {
        (!self.private_title).then_some(if self.original_title.is_some() {
            &self.title
        } else {
            ""
        })
    }

    pub(super) fn custom_artist(&self) -> Option<&str> {
        (!self.private_artist).then_some(&self.artist)
    }

    pub(super) fn shared_tags(&self) -> Option<&[String]> {
        (!self.private_tags).then_some(&self.tags)
    }
}

fn usable_title(title: &str) -> String {
    let value = public_text(title, 512);
    if value.is_empty() {
        "Sans titre".into()
    } else {
        value
    }
}

fn video_id(raw: Option<String>) -> Option<String> {
    raw.filter(|v| {
        !v.is_empty()
            && v.len() <= 120
            && v.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    })
}

fn path_for_file(path: String) -> Option<PathBuf> {
    let path = PathBuf::from(path);
    if !path.is_absolute()
        || path
            .components()
            .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return None;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || path.components().any(
            |p| matches!(p, std::path::Component::Normal(n) if n.to_string_lossy().contains(':')),
        )
    {
        return None;
    }
    Some(path)
}

pub(super) fn library(state: &AppState) -> Result<HashMap<String, LocalMedia>, String> {
    let mut all = HashMap::new();
    for row in state
        .cached_library_items()
        .map_err(|_| "Index local indisponible.")?
    {
        all.insert(
            row.id.clone(),
            LocalMedia {
                file_id: row.id.clone(),
                id: row.id,
                indexed: true,
                snapshot: crate::db::FileSnapshot::new(row.size_bytes, Some(row.updated_at)),
                title: usable_title(&row.title),
                creator: public_text(&row.uploader, 256),
                kind: row.kind,
                seconds: row.duration_sec.unwrap_or(0),
                path: path_for_file(row.path),
                link: row.webpage_url.as_deref().and_then(public_link),
                video_id: video_id(row.video_id),
                artwork: row.artwork_path,
                ..Default::default()
            },
        );
    }
    for row in state
        .library_items()
        .map_err(|_| "Médias enregistrés indisponibles.")?
    {
        let Some(path) = row.path.and_then(path_for_file) else {
            continue;
        };
        let meta = row.meta.as_ref();
        let page = meta
            .and_then(|m| m.webpage_url.as_deref())
            .or(row.webpage_url.as_deref());
        let title = row
            .title
            .as_deref()
            .or(meta.and_then(|m| m.title.as_deref()))
            .or_else(|| path.file_stem().and_then(|s| s.to_str()))
            .unwrap_or_default();
        let creator = row
            .uploader
            .as_deref()
            .or(meta.and_then(|m| m.uploader.as_deref()))
            .unwrap_or_default();
        all.insert(
            row.id.clone(),
            LocalMedia {
                file_id: row.id.clone(),
                id: row.id,
                snapshot: crate::db::FileSnapshot::new(row.size_bytes, row.updated_at),
                title: usable_title(title),
                creator: public_text(creator, 256),
                kind: row.target.as_str().to_owned(),
                seconds: row
                    .duration_sec
                    .or_else(|| meta.and_then(|m| m.duration_sec))
                    .unwrap_or(0),
                link: page.and_then(public_link),
                path: Some(path),
                video_id: video_id(
                    row.video_id
                        .or_else(|| meta.and_then(|m| m.video_id.clone())),
                ),
                artwork: row
                    .thumb_url
                    .or_else(|| meta.and_then(|m| m.thumb_url.clone())),
                ..Default::default()
            },
        );
    }
    let mut links = crate::online::list_links(state)?;
    let details = crate::organizer::all_details(state)?;
    // Repairing a source keeps the file but changes its identity. Apply all
    // repairs before resolving any other page, regardless of insertion order.
    links.retain_mut(|row| {
        let Some(item) = all.get_mut(&row.id) else {
            return true;
        };
        if item.kind == row.kind {
            item.link = public_link(&row.url);
            item.part = row.part;
            item.video_id = video_id(row.video_id.take());
        }
        false
    });
    // Match an older finished download only when source AND rendition are unambiguous.
    // Never infer the part number of a carousel from its title or position on disk.
    let mut by_source: HashMap<(String, String), Vec<String>> = HashMap::new();
    for item in all.values() {
        // A hidden source must not become an alias that automatically
        // exposes this file when a different page record is shared.
        if details.get(&item.id).is_some_and(|d| d.hide_source) {
            continue;
        }
        if let Some(url) = &item.link {
            by_source
                .entry((url.clone(), item.kind.clone()))
                .or_default()
                .push(item.id.clone());
        }
    }
    let missing = state
        .db()
        .missing_ids()
        .map_err(|_| "link.staleSelection")?;
    for row in links {
        let approved = stream_page(&row.url, row.part, row.video_id.as_deref());
        let page_only = approved.is_some();
        let page = approved.or_else(|| public_link(&row.url));
        let vid = video_id(row.video_id);
        let exact = page
            .as_ref()
            .and_then(|url| by_source.get(&(url.clone(), row.kind.clone())))
            .and_then(|ids| {
                let candidates = ids
                    .iter()
                    .filter_map(|id| all.get(id))
                    .filter(|m| compatible_duration(m.seconds, row.duration_sec.unwrap_or(0)))
                    .filter(|m| {
                        if vid.as_deref().is_some_and(crate::media::html5::is_key)
                            || m.video_id.as_deref().is_some_and(crate::media::html5::is_key)
                        {
                            // HTML5 keys survive reordering. A bare page does
                            // not identify even the only player saved locally.
                            m.video_id == vid
                        } else if row.part.is_some() {
                            vid.is_some() && m.video_id == vid && row.part == m.part
                        } else {
                            m.part.is_none()
                                && !matches!((&m.video_id, &vid), (Some(old), Some(new)) if old != new)
                        }
                    })
                    .collect::<Vec<_>>();
                match candidates.as_slice() {
                    [one] => Some((*one).clone()),
                    _ => None,
                }
            });
        let mut item = LocalMedia {
            page_only,
            id: row.id.clone(),
            title: usable_title(&row.title),
            creator: public_text(&row.uploader, 256),
            kind: row.kind,
            seconds: row.duration_sec.unwrap_or(0),
            artwork: row.artwork_path,
            link: page,
            part: row.part,
            video_id: vid,
            ..Default::default()
        };
        if let Some(matched) = exact {
            item.path = matched.path;
            item.file_id = matched.file_id;
            item.snapshot = matched.snapshot;
            item.artwork = item.artwork.or(matched.artwork);
        }
        all.insert(row.id, item);
    }
    for id in missing {
        if let Some(item) = all.get_mut(&id) {
            item.missing = true;
        }
    }
    for (id, details) in details {
        if let Some(item) = all.get_mut(&id) {
            item.overlay(&details);
            if let Some(picture) = details.artwork.as_ref().filter(|p| artwork::is_cached(p)) {
                item.artwork = Some(picture.clone());
            }
            if details.hide_source {
                item.link = None;
            }
        }
    }
    Ok(all)
}

// Resolve the live file index on every catalogue request. A saved web page
// can point to a matching download for a manual grant, but that alias is
// never a second automatic grant (in particular after an exclusion).
pub(super) fn automatic_media(
    selection: &StreamingSelection,
    library: &HashMap<String, LocalMedia>,
    web: bool,
) -> HashSet<String> {
    let excluded: HashSet<_> = selection.excluded_ids.iter().collect();
    let key = |m: &LocalMedia| {
        m.path
            .as_deref()
            .map(|p| crate::path_utils::normalize_path(p).to_ascii_lowercase())
    };
    let mut downloads = HashSet::new();
    let mut hidden = HashSet::new();
    for item in library.values().filter(|m| m.id == m.file_id) {
        if !item.indexed {
            downloads.extend(key(item));
        }
        if excluded.contains(&item.id) {
            hidden.extend(key(item));
        }
    }
    library
        .values()
        .filter(|m| !m.missing)
        .filter(|m| {
            if web && m.web_stream().is_some() {
                return !excluded.contains(&m.id);
            }
            m.id == m.file_id
                && key(m).is_some_and(|k| {
                    !hidden.contains(&k) && (!m.indexed || !downloads.contains(&k))
                })
        })
        .map(|m| m.id.clone())
        .collect()
}

pub(super) fn remote(peer: &str, key: &str) -> String {
    hash(format!("KAVA1|{peer}|{key}"))[..32].into()
}

fn version(meta: &fs::Metadata, path: &Path, kind: &str) -> Option<(String, u64)> {
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
        return None;
    }
    let stamp = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let created = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some((
        hash(format!(
            "KAVA1|{kind}|{}|{}|{created}|{stamp}",
            path.to_string_lossy(),
            meta.len()
        )),
        meta.len(),
    ))
}

#[derive(Clone)]
pub(super) struct Resource {
    pub local: LocalMedia,
    pub version: String,
    pub size: u64,
    pub format: String,
    pub shared: bool,
    pub direct: bool,
    streaming: bool,
    handoff: bool,
}

impl Resource {
    pub(super) fn for_desktop_cast(local: LocalMedia) -> Self {
        Self::new(local, false, false, false)
    }

    fn new(local: LocalMedia, shared: bool, direct: bool, handoff: bool) -> Self {
        let (format, version, size) = local.stream_file().unwrap_or_else(|| {
            (
                String::new(),
                hash(format!(
                    "link|{}|{}|{:?}|{:?}",
                    local.link.as_deref().unwrap_or_default(),
                    local.kind,
                    local.part,
                    local.video_id
                )),
                0,
            )
        });
        Self {
            local,
            version,
            size,
            format,
            shared,
            direct,
            streaming: false,
            handoff,
        }
    }

    // A new catalog is not required to revoke an edited or deleted page.
    fn check_page(&self, state: &AppState) -> HttpResult<()> {
        let conn = state.db().connection();
        let page = crate::online::read_link(&conn, &self.local.id)
            .map_err(|_| 503u16)?
            .ok_or(410u16)?;
        let visible: bool = conn.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM missing_media WHERE id=?1)
             AND NOT EXISTS(SELECT 1 FROM library_details WHERE id=?1 AND json_extract(data,'$.hideSource')=1)",
            [&self.local.id], |row| row.get(0)
        ).map_err(|_|503u16)?;
        if !visible
            || page.kind != self.local.kind
            || page.part != self.local.part
            || page.video_id != self.local.video_id
            || stream_page(&page.url, page.part, page.video_id.as_deref()) != self.local.link
        {
            return Err(410);
        }
        Ok(())
    }

    pub(super) fn current_file(&self, state: &AppState) -> HttpResult<File> {
        let path = self.local.path.as_deref().ok_or(404u16)?;
        let id = &self.local.file_id;
        let known = state
            .download_path_and_kind(id)
            .map_err(|_| 503u16)?
            .and_then(|p| p.0)
            .or_else(|| state.cached_media_path(id).ok().flatten());
        if known.as_deref().map(Path::new) != Some(path) {
            return Err(410);
        }
        let canonical = crate::commands::checked_media_path(state, path).map_err(|_| 410u16)?;
        if crate::path_utils::normalize_path(&canonical.canonicalize().map_err(|_| 410u16)?)
            .to_lowercase()
            != crate::path_utils::normalize_path(path).to_lowercase()
        {
            return Err(410);
        }
        let file = File::open(&canonical).map_err(|_| 410u16)?;
        self.verify_file(&file)?;
        Ok(file)
    }

    pub(super) fn verify_file(&self, file: &File) -> HttpResult<()> {
        let path = self.local.path.as_deref().ok_or(410u16)?;
        let current = version(
            &file.metadata().map_err(|_| 410u16)?,
            path,
            &self.local.kind,
        );
        if current.as_ref().map(|v| &v.0) != Some(&self.version) || path.is_symlink() {
            return Err(412);
        }
        Ok(())
    }

    pub fn digest(&self, state: &AppState) -> HttpResult<String> {
        let mut file = self.current_file(state)?;
        let sum = file_digest(&mut file)?;
        self.verify_file(&file)?;
        Ok(sum)
    }

    pub fn check_version(&self, current: LocalMedia) -> HttpResult<()> {
        let resource = Self::new(current, false, false, false);
        if self.version != resource.version {
            return Err(412);
        }
        Ok(())
    }

    pub fn chunk(&self, state: &AppState, offset: u64, length: usize) -> HttpResult<Vec<u8>> {
        let mut file = self.current_file(state)?;
        file.seek(SeekFrom::Start(offset)).map_err(|_| 412u16)?;
        let mut buf = vec![0; length];
        file.read_exact(&mut buf).map_err(|_| 412u16)?;
        self.verify_file(&file)?;
        Ok(buf)
    }

    pub async fn poster(
        &self,
        state: &AppState,
        app: Option<&tauri::AppHandle>,
    ) -> HttpResult<Vec<u8>> {
        let cached = self
            .local
            .artwork
            .as_deref()
            .filter(|p| Self::safe_picture(p));
        if let Some(bytes) = cached.and_then(Self::read_poster) {
            return Ok(bytes);
        }
        if self.streaming && self.size == 0 && cached.is_none() {
            self.check_page(state)?;
            let page = self.local.web_stream().ok_or(410u16)?;
            let url = super::web_artwork::source(page.url, self.local.artwork.as_deref())
                .ok_or(404u16)?;
            let bytes = super::web_artwork::fetch(url).await.ok_or(404u16)?;
            self.check_page(state)?;
            return Ok(bytes);
        }
        let ffmpeg =
            app.and_then(|a| crate::media::binary_path(a, crate::media::BinaryKind::Ffmpeg));
        #[cfg(test)]
        let ffmpeg = ffmpeg.or_else(|| {
            std::env::var_os("KAVA_NEARBY_TEST_FFMPEG")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute() && path.is_file())
        });
        let ffmpeg = ffmpeg.ok_or(404u16)?;
        // The PC can store 8 MiB covers and formats outside the mobile
        // contract. Prefer a small JPEG of the cover when possible.
        if let Some(path) = cached {
            if let Some(bytes) = Self::jpeg_poster(&ffmpeg, path).await {
                return Ok(bytes);
            }
        }
        self.current_file(state)?;
        let path = self.local.path.as_deref().ok_or(404u16)?;
        let preview = artwork::preview(&ffmpeg, path, self.local.kind == "video")
            .await
            .ok_or(404u16)?;
        if let Some(bytes) = Self::read_poster(&preview) {
            return Ok(bytes);
        }
        // A file-specific cached sidecar can also be larger than a block.
        if Self::safe_picture(&preview) && cached != Some(preview.as_str()) {
            return Self::jpeg_poster(&ffmpeg, &preview).await.ok_or(404);
        }
        Err(404)
    }

    async fn jpeg_poster(ffmpeg: &Path, picture: &str) -> Option<Vec<u8>> {
        let jpg = artwork::preview(ffmpeg, Path::new(picture), false).await?;
        Self::read_poster(&jpg)
    }

    fn safe_picture(picture: &str) -> bool {
        let path = Path::new(picture);
        artwork::is_cached(picture)
            && path.parent().is_some_and(|p| !p.is_symlink())
            && path
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= artwork::MAX_BYTES as u64)
    }

    fn read_poster(picture: &str) -> Option<Vec<u8>> {
        if !Self::safe_picture(picture) {
            return None;
        }
        let mut bytes = Vec::new();
        File::open(picture)
            .ok()?
            .take(CHUNK as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        (bytes.len() <= CHUNK && super::web_artwork::raster(&bytes)).then_some(bytes)
    }
}

pub(super) fn file_digest(input: &mut File) -> HttpResult<String> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    loop {
        let n = input.read(&mut buf).map_err(|_| 410u16)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

pub(super) struct Projection {
    pub revision: i64,
    pub peer: Peer,
    pub resources: HashMap<String, Resource>,
    pub lists: HashMap<String, PlaylistRecord>,
}

impl Projection {
    // Playlist membership can change without the sharing panel changing.
    // A separate one-time copy grant must not keep old stream or edit rights.
    fn require_shared(&self, state: &AppState, item: &Resource) -> HttpResult<()> {
        if !item.shared {
            return Err(403);
        }
        Self::require_selection(
            state,
            &self.peer.selection.ids,
            &self.peer.selection.playlist_ids,
            item,
        )
    }

    fn require_selection(
        state: &AppState,
        ids: &[String],
        playlist_ids: &[String],
        item: &Resource,
    ) -> HttpResult<()> {
        if !ids.contains(&item.local.id)
            && !state.playlists().map_err(|_| 503u16)?.iter().any(|list| {
                playlist_ids.contains(&list.id) && list.item_ids.contains(&item.local.id)
            })
        {
            return Err(410);
        }
        Ok(())
    }

    pub fn resource(&self, state: &AppState, id: &str) -> HttpResult<&Resource> {
        let item = self.resources.get(id).ok_or(404u16)?;
        if !item.direct {
            self.require_shared(state, item)?;
        }
        Ok(item)
    }

    pub fn shared_resource(&self, state: &AppState, id: &str) -> HttpResult<&Resource> {
        let item = self.resources.get(id).ok_or(404u16)?;
        self.require_shared(state, item)?;
        Ok(item)
    }

    pub fn playback(&self, state: &AppState, id: &str) -> HttpResult<&Resource> {
        let item = self.resources.get(id).ok_or(404u16)?;
        if item.streaming && item.size == 0 {
            item.check_page(state)?;
            if !self.peer.streaming.all {
                Self::require_selection(
                    state,
                    &self.peer.streaming.ids,
                    &self.peer.streaming.playlist_ids,
                    item,
                )?;
            }
            return Ok(item);
        }
        if !item.handoff && item.streaming {
            // An automatic resource was admitted from the real file index,
            // never from an alias. A removed entry cannot keep a live grant.
            if self.peer.streaming.all {
                if !state
                    .db()
                    .available_for_streaming(&item.local.id)
                    .map_err(|_| 503u16)?
                {
                    return Err(410);
                }
                return Ok(item);
            }
            // Either grant can survive a live edit to the other playlist.
            if let Err(reason) = Self::require_selection(
                state,
                &self.peer.streaming.ids,
                &self.peer.streaming.playlist_ids,
                item,
            ) {
                if !self.peer.policy.stream || !item.shared {
                    return Err(reason);
                }
                self.require_shared(state, item)?;
            }
        } else if !item.handoff {
            if !self.peer.policy.stream {
                return Err(403);
            }
            self.require_shared(state, item)?;
        }
        Ok(item)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebStream<'a> {
    url: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    part: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    video_id: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireItem<'a> {
    id: &'a str,
    title: &'a str,
    creator: &'a str,
    kind: &'a str,
    seconds: u64,
    format: &'a str,
    size: u64,
    version: &'a str,
    shared: bool,
    streaming: bool,
    stream: bool,
    artwork: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    artwork_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artist: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    web_stream: Option<WebStream<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    video_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    favorite: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<&'a Position>,
}

pub(super) fn wire_list(peer: &str, key: &str, name: &str, ids: &[String]) -> LocalList {
    LocalList {
        id: remote(peer, &format!("list:{key}")),
        name: usable_title(name),
        ids: ids.iter().map(|id| remote(peer, id)).collect(),
    }
}

fn list_record(list: &PlaylistRecord) -> LocalList {
    LocalList {
        id: list.id.clone(),
        name: list.name.clone(),
        ids: list.item_ids.clone(),
    }
}

pub(super) fn selected_lists(
    state: &AppState,
    selection: &Selection,
) -> Result<Vec<LocalList>, String> {
    let lists = state.playlists().map_err(|_| "Playlists indisponibles.")?;
    selection
        .playlist_ids
        .iter()
        .map(|id| {
            lists
                .iter()
                .find(|p| &p.id == id)
                .map(list_record)
                .ok_or_else(|| "Une playlist de la sélection a été retirée.".into())
        })
        .collect()
}

pub(super) fn selected_ids(selection: &Selection, lists: &[LocalList]) -> Vec<String> {
    let mut seen = HashSet::new();
    selection
        .ids
        .iter()
        .chain(lists.iter().flat_map(|p| p.ids.iter()))
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect()
}

// A completed one-off offer is no longer a grant. Match former copies
// privately, without ever inserting these files into the peer's projection.
pub(super) fn previous_originals(
    state: &AppState,
    peer: &str,
    wanted: HashSet<&str>,
) -> HashMap<String, Resource> {
    if wanted.is_empty() {
        return HashMap::new();
    }
    library(state)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(id, item)| {
            let key = remote(peer, &id);
            wanted
                .contains(key.as_str())
                .then(|| (key, Resource::new(item, false, false, false)))
        })
        .collect()
}

pub(super) fn build(state: &AppState, peer_id: &str) -> HttpResult<(Projection, Value)> {
    build_for(state, peer_id, false)
}

pub(super) fn build_for(
    state: &AppState,
    peer_id: &str,
    web: bool,
) -> HttpResult<(Projection, Value)> {
    // Resolve saved pages first. A repair between these reads will retire
    // the old Chrome proposal before it can grant access to the new page.
    let mut all = library(state).map_err(|_| 503u16)?;
    let (revision, data) = snapshot(state).map_err(|_| 503u16)?;
    let peer = data.peer(peer_id).map_err(|_| 401u16)?.clone();
    let policy = &peer.policy;
    let mut exposed = HashMap::new();
    let mut lists = Vec::new();
    let playlists = state.playlists().map_err(|_| 503u16)?;
    let streaming = if peer.streaming.all {
        automatic_media(&peer.streaming, &all, web)
    } else {
        peer.streaming.keys(
            playlists
                .iter()
                .filter(|list| peer.streaming.playlist_ids.contains(&list.id))
                .flat_map(|list| list.item_ids.iter()),
        )
    };
    for list in playlists {
        if !peer.selection.playlist_ids.contains(&list.id) {
            continue;
        }
        let wire = wire_list(peer_id, &list.id, &list.name, &list.item_ids);
        exposed.insert(wire.id.clone(), list);
        lists.push(wire);
    }
    let mut direct: HashSet<_> = peer.selection.ids.iter().cloned().collect();
    let mut shared = direct.clone();
    for list in exposed.values() {
        shared.extend(list.item_ids.iter().cloned());
    }
    let mut links = if policy.links {
        shared.clone()
    } else {
        HashSet::new()
    };
    let mut batches = Vec::new();
    let mut queue = HashSet::new();
    for batch in data
        .outbox
        .iter()
        .filter(|b| b.peer == peer_id && b.active())
    {
        let ids: Vec<_> = batch.ids.iter().map(|id| remote(peer_id, id)).collect();
        let parties: Vec<_> = batch
            .lists
            .iter()
            .map(|l| wire_list(peer_id, &l.id, &l.name, &l.ids))
            .collect();
        batches.push(json!({
            "id":batch.id, "title":batch.title, "created":batch.created, "origin":batch.origin,
            "ids":ids, "lists":parties, "queuePosition":batch.queue_position, "status":batch.status
        }));
        direct.extend(batch.ids.iter().cloned());
        if batch.links {
            links.extend(batch.ids.iter().cloned());
        }
        if batch.queue_position.is_some() {
            queue.extend(batch.ids.iter().cloned());
        }
    }
    let mut selected = shared.clone();
    selected.extend(direct.iter().cloned());
    if !peer.streaming.all {
        selected.extend(streaming.iter().cloned());
    }
    if selected.len() > MAX_ITEMS {
        return Err(413);
    }
    // An automatic list can grow after approval. Keep explicit offers and
    // access rights first, then fill the remaining slots deterministically.
    let mut automatic = Vec::new();
    if peer.streaming.all {
        automatic.extend(streaming.difference(&selected).cloned());
        automatic.sort_unstable();
    }
    let favorites: HashSet<_> = if policy.favorites {
        state.favorites().map_err(|_| 503u16)?.into_iter().collect()
    } else {
        HashSet::new()
    };
    let mut resources = HashMap::new();
    let mut items = Vec::with_capacity((selected.len() + automatic.len()).min(MAX_ITEMS));
    for key in selected.into_iter().chain(automatic) {
        if items.len() == MAX_ITEMS {
            break;
        }
        let Some(local) = all.remove(&key) else {
            continue;
        };
        let id = remote(peer_id, &key);
        let is_shared = shared.contains(&key);
        let stream = queue.contains(&key) || is_shared && policy.stream;
        let mut resource = Resource::new(
            local,
            is_shared,
            direct.contains(&key),
            queue.contains(&key),
        );
        // A page is visible only to a client with the online resolver. It
        // does not enable range reads, file transfers or link synchronization.
        let web_stream = if web && streaming.contains(&key) {
            resource.local.web_stream()
        } else {
            None
        };
        resource.streaming =
            streaming.contains(&key) && (resource.size > 0 || web_stream.is_some());
        if !resource.streaming && !resource.direct && !resource.shared {
            continue;
        }
        let row = &resource.local;
        let meta = policy.metadata && is_shared;
        let link = row.link.as_deref().filter(|_| links.contains(&key));
        // The artwork store uses immutable content-addressed names. A new
        // cover invalidates only the poster, not the active player version.
        let picture = row.artwork.as_deref().filter(|p| artwork::is_cached(p));
        let web_picture = web_stream
            .as_ref()
            .filter(|_| picture.is_none())
            .and_then(|page| super::web_artwork::source(page.url, row.artwork.as_deref()));
        let picture = picture.or_else(|| web_picture.as_ref().map(|url| url.as_str()));
        let artwork = resource.size > 0 || picture.is_some();
        items.push(
            serde_json::to_value(WireItem {
                id: &id,
                title: &row.title,
                creator: &row.creator,
                kind: &row.kind,
                seconds: row.seconds,
                format: &resource.format,
                size: resource.size,
                version: &resource.version,
                shared: is_shared,
                streaming: resource.streaming,
                stream: (resource.streaming || stream) && resource.size > 0,
                web_stream,
                artwork,
                artwork_key: artwork.then(|| {
                    hash(format!(
                        "art1|{id}|{}|{}",
                        resource.version,
                        picture.unwrap_or_default()
                    ))
                }),
                artist: row.custom_artist().filter(|_| meta),
                custom_title: row.custom_title().filter(|_| meta),
                tags: row.shared_tags().filter(|_| meta),
                link,
                part: row.part.filter(|_| link.is_some()),
                video_id: row.video_id.as_deref().filter(|_| link.is_some()),
                favorite: (is_shared && policy.favorites).then(|| favorites.contains(&key)),
                position: data
                    .positions
                    .get(&key)
                    .filter(|_| is_shared && policy.positions),
            })
            .map_err(|_| 500u16)?,
        );
        resources.insert(id, resource);
    }
    items.sort_unstable_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    let payload = json!({
        "version":1, "updated":now(), "policy":policy, "items":items, "lists":lists, "batches":batches
    });
    Ok((
        Projection {
            revision,
            peer,
            resources,
            lists: exposed,
        },
        payload,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Check {
    pub id: String,
    pub version: String,
}

pub(super) fn check(
    state: &AppState,
    projection: &Projection,
    items: Vec<Check>,
) -> HttpResult<Value> {
    if items.is_empty() || items.len() > 64 {
        return Err(400);
    }
    let mut files = Vec::with_capacity(items.len());
    for item in items {
        let resource = projection.resource(state, &item.id)?;
        if resource.version != item.version {
            return Err(412);
        }
        let digest = resource.digest(state)?;
        files.push(
            json!({"id":item.id,"digest":digest,"size":resource.size,"version":resource.version}),
        );
    }
    Ok(json!({"files":files}))
}
#[cfg(test)]
pub(super) fn fixture(id: &str, path: &Path, title: &str) -> crate::db::LibraryCacheRecord {
    crate::db::LibraryCacheRecord {
        id: id.into(),
        video_id: None,
        source: "unknown".into(),
        source_label: None,
        kind: "audio".into(),
        title: title.into(),
        uploader: "Artiste".into(),
        license_label: None,
        path: crate::path_utils::normalize_path(path),
        artwork_path: None,
        webpage_url: Some("https://example.org/song?access_token=secret".into()),
        duration_sec: Some(1800),
        size_bytes: path.metadata().ok().map(|m| m.len()),
        created_at: "2026-01-01".into(),
        playlist_id: None,
        playlist_name: None,
        folder_id: None,
        folder_name: None,
        folder_path: None,
        folder_kind: None,
        updated_at: crate::db::utc_now_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_public_link_never_borrows_a_private_or_conflicting_local_recording() {
        for (duration, hidden, allowed) in [
            (1800, false, true),
            (1800, true, false),
            (300, false, false),
        ] {
            let state = AppState::from_database(crate::db::Database::memory().unwrap());
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("local.mp3");
            std::fs::write(&path, b"0123456789").unwrap();
            let mut local = fixture("local", &path, "Extrait");
            let url = "https://example.org/song";
            local.webpage_url = Some(url.into());
            state.sync_library_cache(&[local], &[]).unwrap();
            if hidden {
                crate::organizer::save_details(
                    &state,
                    "local",
                    crate::organizer::Details {
                        hide_source: true,
                        ..Default::default()
                    },
                )
                .unwrap();
            }
            let page = crate::online::save_link(
                &state,
                crate::online::SavedLink {
                    url: url.into(),
                    kind: "audio".into(),
                    duration_sec: Some(duration),
                    ..Default::default()
                },
            )
            .unwrap();
            let all = library(&state).unwrap();
            assert_eq!(
                all[&page.id].path.is_some(),
                allowed,
                "duration={duration} hidden={hidden}"
            );
        }
    }

    #[test]
    fn html5_player_and_whole_page_never_borrow_each_others_copy() {
        let key = format!("kava-html5-v1-{}", "e".repeat(64));
        let other = format!("kava-html5-v1-{}", "f".repeat(64));
        for (local_key, wanted_key, part, expected) in [
            (Some(&key), None, None, false),
            (None, Some(&key), None, false),
            (Some(&key), Some(&other), None, false),
            (Some(&key), Some(&key), Some(3), true),
        ] {
            let state = AppState::from_database(crate::db::Database::memory().unwrap());
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("local.mp3");
            std::fs::write(&path, b"0123456789").unwrap();
            let mut local = fixture("local", &path, "Concert");
            let url = "https://example.org/concert";
            local.webpage_url = Some(url.into());
            local.video_id = local_key.cloned();
            state.sync_library_cache(&[local], &[]).unwrap();
            let page = crate::online::save_link(
                &state,
                crate::online::SavedLink {
                    url: url.into(),
                    kind: "audio".into(),
                    video_id: wanted_key.cloned(),
                    part,
                    ..Default::default()
                },
            )
            .unwrap();
            let all = library(&state).unwrap();
            assert_eq!(all[&page.id].path.is_some(), expected);
        }
    }

    #[test]
    fn repaired_html5_identity_wins_before_looking_for_a_copy_for_chrome() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("local.mp3");
        std::fs::write(&path, b"0123456789").unwrap();
        let url = "https://example.org/concert";
        let mut local = fixture("local", &path, "Concert");
        local.webpage_url = Some(url.into());
        local.video_id = Some(format!("kava-html5-v1-{}", "a".repeat(64)));
        let before = crate::online::SavedLink {
            url: url.into(),
            kind: "audio".into(),
            video_id: local.video_id.clone(),
            ..Default::default()
        };
        state.sync_library_cache(&[local], &[]).unwrap();
        crate::online::save_record(&state, before.clone(), Some("local")).unwrap();
        let current = format!("kava-html5-v1-{}", "b".repeat(64));
        crate::online::replace_source(&state, "local", url, None, Some(current.clone())).unwrap();
        let previous = crate::online::save_link(&state, before).unwrap();
        let all = library(&state).unwrap();
        assert_eq!(all["local"].video_id.as_ref(), Some(&current));
        assert!(all[&previous.id].path.is_none());
    }

    #[test]
    fn two_playlists_project_only_one_copy_and_hide_local_paths() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("secret-label.mp3");
        std::fs::write(&path, b"0123456789").unwrap();
        state
            .sync_library_cache(
                &[
                    fixture("private-id", &path, "Atelier"),
                    fixture("another-id", &tmp.path().join("no.mp3"), "Pas choisi"),
                ],
                &[],
            )
            .unwrap();
        let list = |id: &str| PlaylistRecord {
            id: id.into(),
            name: format!("Liste {id}"),
            item_ids: vec!["private-id".into()],
            created_at: "2026".into(),
            updated_at: "2026".into(),
        };
        state.save_playlists(&[list("a"), list("b")]).unwrap();
        change(&state, true, |d| {
            d.peers.push(Peer {
                id: "phone".into(),
                selection: Selection {
                    ids: vec![],
                    playlist_ids: vec!["a".into(), "b".into()],
                },
                policy: Policy {
                    links: true,
                    ..Default::default()
                },
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let (p, wire) = build(&state, "phone").unwrap();
        assert_eq!(wire["items"].as_array().unwrap().len(), 1);
        assert_eq!(wire["lists"].as_array().unwrap().len(), 2);
        assert_eq!(wire["lists"][0]["ids"][0], wire["lists"][1]["ids"][0]);
        for private in [
            "private-id",
            "secret-label",
            "token",
            "Pas choisi",
            "https:",
            "favorite",
            "position",
        ] {
            if private == "favorite" || private == "position" {
                assert!(wire["items"][0].get(private).is_none());
            } else {
                assert!(!wire.to_string().contains(private));
            }
        }
        let id = wire["items"][0]["id"].as_str().unwrap();
        let item = p.resource(&state, id).unwrap();
        assert_eq!(item.digest(&state).unwrap(), hash("0123456789"));
        assert_eq!(item.chunk(&state, 4, 6).unwrap(), b"456789");
        assert!(p.resource(&state, "private-id").is_err());
        std::fs::write(&path, b"replaced media").unwrap();
        assert_eq!(item.chunk(&state, 4, 6).unwrap_err(), 412);
        // Even refreshing the phone's view must not offer a different file
        // under the old permission between two Windows index updates.
        let (refreshed, _) = build(&state, "phone").unwrap();
        let different = refreshed.resource(&state, id).unwrap();
        assert_eq!(different.size, 0);
        assert!(different.chunk(&state, 0, 2).is_err());
        std::fs::rename(&path, tmp.path().join("renamed.mp3")).unwrap();
        assert!(item.chunk(&state, 0, 2).is_err());
        state.save_playlists(&[]).unwrap();
        assert!(p.resource(&state, id).is_err());
    }

    #[test]
    fn catalogue_of_five_thousand_shared_items_does_not_read_file_contents() {
        let state = AppState::from_database(crate::db::Database::memory().unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let rows: Vec<_> = (0..5000)
            .map(|n| {
                fixture(
                    &n.to_string(),
                    &tmp.path().join(format!("{n}.mp3")),
                    "Titre",
                )
            })
            .collect();
        state.sync_library_cache(&rows, &[]).unwrap();
        change(&state, true, |d| {
            d.peers.push(Peer {
                id: "phone".into(),
                selection: Selection {
                    ids: rows.iter().map(|r| r.id.clone()).collect(),
                    ..Default::default()
                },
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let (_, wire) = build(&state, "phone").unwrap();
        assert_eq!(wire["items"].as_array().unwrap().len(), 5000);
        assert_eq!(wire["items"][0]["size"], 0);
        assert!(wire.to_string().len() < 4 * 1024 * 1024);
    }
}
