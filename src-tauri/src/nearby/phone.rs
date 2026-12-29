//! The phone makes every network connection. A signed-in phone advertises
//! an ephemeral selection, long-polls for file and artwork reads and returns
//! only those bytes. Public pages are resolved on the PC at playback time.
//! Each listener owns its grants. Only validated, scoped thumbnails may persist.
use super::{
    catalog::{self, Projection, Resource},
    posters,
    protocol::*,
    registry,
    server::Service,
};
use crate::{online::SavedLink, state::AppState};
use hyper::body::Bytes;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    sync::{oneshot, Notify, Semaphore},
    time::timeout,
};

#[cfg(test)]
mod tests;

const LEASE: Duration = Duration::from_secs(25);
const POLL: Duration = Duration::from_secs(6);
const READ_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_PENDING: usize = 8;
pub(super) const COVER_BYTES: usize = 512 * 1024;
const COVER_SLOTS: usize = 64;
const MAX_PLAYERS: usize = 4;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Publication {
    session: String,
    items: Vec<Media>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Media {
    id: String,
    version: String,
    title: String,
    creator: String,
    kind: String,
    format: String,
    seconds: u64,
    size: u64,
    pc_id: Option<String>,
    pc_version: Option<String>,
    artwork_key: Option<String>,
    web_stream: Option<WebStream>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WebStream {
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    part: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    video_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Session {
    pub session: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Failure {
    pub session: String,
    pub request: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Track {
    id: String,
    artwork: String,
    #[serde(skip)]
    cache_key: Option<posters::Key>,
    title: String,
    creator: String,
    kind: String,
    format: String,
    seconds: u64,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    web_stream: Option<WebStream>,
    #[serde(skip)]
    wire: String,
    #[serde(skip)]
    version: String,
    #[serde(skip)]
    mime: Option<&'static str>,
}

fn opaque(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

// Android emits baseline JPEGs. Bound both compressed and decoded sizes
// before returning an image to the WebView. Decoding stays in the browser.
fn small_jpeg(data: &[u8]) -> bool {
    if data.len() > COVER_BYTES
        || !data.starts_with(&[0xff, 0xd8])
        || !data.ends_with(&[0xff, 0xd9])
    {
        return false;
    }
    let mut tail = &data[2..];
    while let [0xff, marker, hi, lo, ..] = tail {
        let length = u16::from_be_bytes([*hi, *lo]) as usize;
        if length < 2 || length + 2 > tail.len() {
            return false;
        }
        if matches!(*marker, 0xc0 | 0xc2) {
            if length < 8 {
                return false;
            }
            let h = u16::from_be_bytes([tail[5], tail[6]]);
            let w = u16::from_be_bytes([tail[7], tail[8]]);
            return (1..=512).contains(&h) && (1..=512).contains(&w);
        }
        if *marker == 0xda {
            return false;
        }
        tail = &tail[length + 2..];
    }
    false
}

impl Media {
    // A public page authorizes resolution only. A file must have an actual
    // byte range and a supported MIME type, and can never carry a URL.
    fn validate_source(&mut self) -> HttpResult<Option<&'static str>> {
        let Some(page) = &mut self.web_stream else {
            if !(1..=MAX_BYTES).contains(&self.size) {
                return Err(400);
            }
            return media_mime(&self.kind, &self.format).map(Some).ok_or(400);
        };
        if self.format != "link"
            || self.size != 0
            || !matches!(self.kind.as_str(), "audio" | "video")
            || self.pc_id.is_some()
            || self.pc_version.is_some()
        {
            return Err(400);
        }
        page.url = stream_page(&page.url, page.part, page.video_id.as_deref()).ok_or(400u16)?;
        // Scope the poster to the exact player, independently of the phone's
        // rotating read token. Never persist the address in the artwork DB.
        if let Some(key) = &mut self.artwork_key {
            let identity = (&self.kind, page, key.as_str());
            *key = hash(serde_json::to_vec(&identity).map_err(|_| 500u16)?);
        }
        Ok(None)
    }

    fn local_copy(
        &self,
        state: &AppState,
        view: Option<&Projection>,
        previous: &HashMap<String, Resource>,
    ) -> HttpResult<Option<String>> {
        let (id, version) = match (&self.pc_id, &self.pc_version) {
            (None, None) => return Ok(None),
            (Some(id), Some(version)) if opaque(id) && digest_ok(version) => (id, version),
            _ => return Err(400),
        };
        // Android only sends references to copies it verified. Do not trust
        // a title, duration, path or a reference scoped to another phone.
        let Some(local) = view
            .and_then(|p| p.resources.get(id))
            .or_else(|| previous.get(id))
        else {
            return Ok(None);
        };
        Ok((local.version == *version
            && local.size == self.size
            && local.local.kind == self.kind
            && local.current_file(state).is_ok())
        .then(|| local.local.id.clone()))
    }
}

pub(super) struct Feed {
    session: String,
    persistent: bool,
    revision: String,
    tracks: Arc<Vec<Track>>,
    index: HashMap<String, usize>,
    covers: HashMap<String, usize>,
    cache: VecDeque<(String, Bytes)>,
    last: Instant,
    queue: VecDeque<PendingRead>,
    ready: Arc<Notify>,
    poll: Arc<Semaphore>,
}

impl Publication {
    pub fn prepare(
        self,
        state: &AppState,
        peer: &str,
        view: Option<&Projection>,
    ) -> HttpResult<Feed> {
        if !opaque(&self.session) || self.items.is_empty() || self.items.len() > MAX_ITEMS {
            return Err(400);
        }
        // Resolve all absent references in one pass, and skip the index entirely
        // for phone-native files and items from a current projection.
        let missing = self
            .items
            .iter()
            .filter(|item| item.web_stream.is_none() && item.format != "link")
            .filter_map(|item| item.pc_id.as_deref())
            .filter(|id| opaque(id) && !view.is_some_and(|v| v.resources.contains_key(*id)))
            .collect();
        let previous = catalog::previous_originals(state, peer, missing);
        let persistent = self.items.iter().any(|item| item.artwork_key.is_some())
            && !registry::read(state)
                .map_err(|_| 503u16)?
                .peer(peer)
                .map_err(|_| 401u16)?
                .temporary;
        let mut tracks = Vec::with_capacity(self.items.len());
        let mut index = HashMap::new();
        let mut covers = HashMap::new();
        let mut seen = HashSet::new();
        for mut item in self.items {
            if !opaque(&item.id)
                || !digest_ok(&item.version)
                || item.artwork_key.as_deref().is_some_and(|v| !digest_ok(v))
                || !seen.insert(item.id.clone())
                || item.seconds > 1_000_000_000
            {
                return Err(400);
            }
            let mime = item.validate_source()?;
            let local_id = item.local_copy(state, view, &previous)?;
            let id = format!("preview-phone-{}", fresh_id());
            let artwork = format!("phone-art-{}", fresh_id());
            covers.insert(artwork.clone(), tracks.len());
            index.insert(id.clone(), tracks.len());
            let title = public_text(&item.title, 256);
            tracks.push(Track {
                id,
                artwork,
                // Even a temporary pairing uses the revision to invalidate
                // its in-memory token. Only remembered feeds may use disk.
                cache_key: item.artwork_key.map(|key| posters::Key::new(peer, &key)),
                title: if title.is_empty() {
                    "Sans titre".into()
                } else {
                    title
                },
                creator: public_text(&item.creator, 160),
                kind: item.kind,
                format: item.format,
                seconds: item.seconds,
                size: item.size,
                local_id,
                web_stream: item.web_stream,
                wire: item.id,
                version: item.version,
                mime,
            });
        }
        Ok(Feed {
            session: self.session,
            persistent,
            revision: fresh_id(),
            tracks: Arc::new(tracks),
            index,
            covers,
            cache: VecDeque::new(),
            last: Instant::now(),
            queue: VecDeque::new(),
            ready: Arc::new(Notify::new()),
            poll: Arc::new(Semaphore::new(1)),
        })
    }
}

#[derive(Serialize)]
struct Order {
    request: String,
    id: String,
    version: String,
    #[serde(flatten)]
    content: Content,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Content {
    Part { start: u64, end: u64 },
    Cover { artwork: bool },
}

struct PendingRead {
    player: String,
    order: Order,
    size: u64,
    issued: bool,
    replies: Vec<oneshot::Sender<Bytes>>,
}

impl Feed {
    // Android rotates a session on every edit. Keep WebView resources stable
    // only for continuously selected files or the exact same page and player.
    fn inherit(&mut self, previous: &mut Feed) {
        let old: HashMap<_, _> = previous
            .tracks
            .iter()
            .map(|t| (t.wire.as_str(), t))
            .collect();
        let mut retained = HashSet::new();
        for (index, track) in Arc::make_mut(&mut self.tracks).iter_mut().enumerate() {
            let Some(before) = old.get(track.wire.as_str()) else {
                continue;
            };
            if before.version != track.version
                || before.size != track.size
                || before.kind != track.kind
                || before.format != track.format
                || before.web_stream != track.web_stream
            {
                continue;
            }
            retained.insert(before.wire.as_str());
            self.index.remove(&track.id);
            track.id.clone_from(&before.id);
            self.index.insert(track.id.clone(), index);
            if track.cache_key == before.cache_key {
                self.covers.remove(&track.artwork);
                track.artwork.clone_from(&before.artwork);
                self.covers.insert(track.artwork.clone(), index);
            }
        }
        self.cache = previous
            .cache
            .drain(..)
            .filter(|(key, _)| self.covers.contains_key(key))
            .collect();
        for mut read in previous.queue.drain(..) {
            if retained.contains(read.order.id.as_str())
                && (!matches!(read.order.content, Content::Cover { .. })
                    || self.covers.contains_key(&read.player))
            {
                read.order.request = fresh_id();
                read.issued = false;
                self.queue.push_back(read);
            }
        }
    }

    fn remember(&mut self, token: String, data: Bytes) {
        self.cache.retain(|(key, _)| key != &token);
        self.cache.push_front((token, data));
        let mut bytes = 0;
        let keep = self
            .cache
            .iter()
            .take(COVER_SLOTS)
            .take_while(|(_, image)| {
                bytes += image.len();
                bytes <= 8 * 1024 * 1024
            })
            .count();
        self.cache.truncate(keep);
    }

    fn next_order(&mut self) -> Option<Value> {
        self.queue
            .retain(|r| r.replies.iter().any(|tx| !tx.is_closed()));
        // Playback, including a seek, takes precedence over scrolling artwork.
        let read = self
            .queue
            .iter_mut()
            .filter(|r| !r.issued)
            .min_by_key(|r| matches!(r.order.content, Content::Cover { .. }))?;
        read.issued = true;
        Some(json!(read.order))
    }
}

impl Drop for Feed {
    fn drop(&mut self) {
        // Dropping the queued senders cancels all reads, including those
        // already delivered to the phone. Wake its outstanding long poll too.
        self.ready.notify_one();
    }
}

struct Player {
    peer: String,
    track: String,
    touched: Instant,
}

#[derive(Default)]
struct Inner {
    closed: bool,
    feeds: HashMap<String, Feed>,
    players: HashMap<String, Player>,
    retired: HashMap<String, VecDeque<String>>,
}

impl Inner {
    fn retire(&mut self, peer: &str, session: &str) {
        let history = self.retired.entry(peer.to_owned()).or_default();
        history.push_front(session.to_owned());
        history.truncate(16);
    }

    fn remove(&mut self, peer: &str) {
        if let Some(feed) = self.feeds.remove(peer) {
            self.retire(peer, &feed.session);
        }
        self.players.retain(|_, p| p.peer != peer);
    }

    fn cleanup(&mut self) {
        let expired: Vec<_> = self
            .feeds
            .iter()
            .filter(|(_, f)| f.last.elapsed() >= LEASE)
            .map(|(k, _)| k.clone())
            .collect();
        for peer in expired {
            self.remove(&peer);
        }
    }

    fn feed(&mut self, peer: &str, session: &str) -> HttpResult<&mut Feed> {
        self.cleanup();
        let feed = self
            .feeds
            .get_mut(peer)
            .filter(|f| f.session == session)
            .ok_or(410u16)?;
        feed.last = Instant::now();
        Ok(feed)
    }

    fn track(&mut self, id: &str) -> HttpResult<(&str, &Track)> {
        self.cleanup();
        self.feeds
            .iter()
            .find_map(|(peer, feed)| {
                feed.index
                    .get(id)
                    .map(|&i| (peer.as_str(), &feed.tracks[i]))
            })
            .ok_or(410)
    }

    fn close(&mut self, player: &str) {
        if let Some(p) = self.players.remove(player) {
            if let Some(feed) = self.feeds.get_mut(&p.peer) {
                feed.queue.retain(|r| r.player != player);
            }
        }
    }
}

pub(crate) struct Hub(Mutex<Inner>, posters::Cache);

impl Hub {
    pub(super) fn new(root: &std::path::Path) -> Self {
        Self(Mutex::new(Inner::default()), posters::Cache::new(root))
    }

    pub(super) fn publish(&self, state: &AppState, peer: &str, mut feed: Feed) -> HttpResult<()> {
        let mut hub = self.0.lock();
        hub.cleanup();
        // Stop/forget may have arrived while a publication was parsed.
        if hub.closed
            || hub
                .retired
                .get(peer)
                .is_some_and(|values| values.contains(&feed.session))
        {
            return Err(410);
        }
        registry::peer_revision(state, peer)?;
        if hub
            .feeds
            .get(peer)
            .is_some_and(|current| current.session == feed.session)
        {
            return Err(409);
        }
        let mut removed = Vec::new();
        if let Some(mut previous) = hub.feeds.remove(peer) {
            hub.retire(peer, &previous.session);
            feed.inherit(&mut previous);
            removed.extend(
                previous
                    .tracks
                    .iter()
                    .filter(|track| {
                        previous.persistent && !feed.covers.contains_key(&track.artwork)
                    })
                    .filter_map(|track| track.cache_key.clone()),
            );
            hub.players
                .retain(|_, p| p.peer != peer || feed.index.contains_key(&p.track));
        }
        hub.feeds.insert(peer.to_owned(), feed);
        drop(hub);
        self.1.remove(&removed);
        Ok(())
    }

    pub(super) fn stop(&self, peer: &str, session: &str) -> HttpResult<()> {
        if !opaque(session) {
            return Err(400);
        }
        let mut hub = self.0.lock();
        if !hub.feeds.get(peer).is_some_and(|f| f.session == session) {
            hub.retire(peer, session);
            return Err(410);
        }
        hub.remove(peer);
        Ok(())
    }

    pub(super) fn forget(&self, peer: &str) {
        let mut hub = self.0.lock();
        hub.remove(peer);
        hub.retired.remove(peer);
        // Cache writes take the DB lock first and check the live token.
        // Release the feed lock before waiting for a possible final write.
        drop(hub);
        self.1.forget(peer);
    }

    pub(super) fn shutdown(&self) {
        *self.0.lock() = Inner {
            closed: true,
            ..Default::default()
        };
    }

    pub(super) fn cleanup(&self) {
        self.0.lock().cleanup();
    }

    pub(super) async fn wait(&self, peer: &str, session: &str) -> HttpResult<Value> {
        let (ready, _permit) = {
            let mut hub = self.0.lock();
            let feed = hub.feed(peer, session)?;
            let permit = feed.poll.clone().try_acquire_owned().map_err(|_| 429u16)?;
            if let Some(order) = feed.next_order() {
                return Ok(order);
            }
            (feed.ready.clone(), permit)
        };
        let _ = timeout(POLL, ready.notified()).await;
        let mut hub = self.0.lock();
        Ok(hub
            .feed(peer, session)?
            .next_order()
            .unwrap_or_else(|| json!({})))
    }

    pub(super) fn answer(
        &self,
        peer: &str,
        session: &str,
        request: &str,
        reply: Option<(Option<&str>, &str, Bytes)>,
    ) -> HttpResult<()> {
        let mut hub = self.0.lock();
        let feed = hub.feed(peer, session)?;
        let pos = feed
            .queue
            .iter()
            .position(|r| r.issued && r.order.request == request)
            .ok_or(409u16)?;
        if let Some((range, validator, data)) = reply {
            let read = &feed.queue[pos];
            let order = &read.order;
            let valid = match order.content {
                Content::Part { start, end } => {
                    range == Some(format!("bytes {start}-{end}/{}", read.size).as_str())
                        && data.len() as u64 == end - start + 1
                }
                Content::Cover { .. } => range.is_none() && small_jpeg(&data),
            };
            if validator != format!("\"{}\"", order.version) || !valid {
                return Err(412);
            }
            let read = feed.queue.remove(pos).ok_or(409u16)?;
            if range.is_none() {
                feed.remember(read.player, data.clone());
            }
            let mut delivered = false;
            for reply in read.replies {
                delivered |= reply.send(data.clone()).is_ok();
            }
            if !delivered {
                return Err(409);
            }
        } else {
            feed.queue.remove(pos);
        }
        Ok(())
    }

    fn current_cover(&self, token: &str) -> bool {
        let mut hub = self.0.lock();
        hub.cleanup();
        hub.feeds
            .values()
            .any(|feed| feed.covers.contains_key(token))
    }

    pub(super) async fn artwork(self: &Arc<Self>, token: &str) -> HttpResult<Vec<u8>> {
        // Only a current, unpredictable webview token can reach either cache.
        // A stable digest sent by a phone is never a capability.
        let key = {
            let mut hub = self.0.lock();
            hub.cleanup();
            let feed = hub
                .feeds
                .values()
                .find(|f| f.covers.contains_key(token))
                .ok_or(410u16)?;
            if let Some((_, bytes)) = feed.cache.iter().find(|(id, _)| id == token) {
                return Ok(bytes.to_vec());
            }
            if feed.persistent {
                feed.tracks[feed.covers[token]].cache_key.clone()
            } else {
                None
            }
        };
        if let Some(lookup) = key.clone() {
            let owner = self.clone();
            if let Ok(Some(bytes)) = tokio::task::spawn_blocking(move || {
                owner.1.get(&lookup).filter(|data| small_jpeg(data))
            })
            .await
            {
                let mut hub = self.0.lock();
                hub.cleanup();
                let feed = hub
                    .feeds
                    .values_mut()
                    .find(|f| f.covers.contains_key(token))
                    .ok_or(410u16)?;
                feed.remember(token.to_owned(), Bytes::copy_from_slice(&bytes));
                return Ok(bytes);
            }
        }
        let bytes = self.request_cover(token).await?;
        if let Some(store) = key {
            let owner = self.clone();
            let current = token.to_owned();
            let picture = bytes.clone();
            let _ = tokio::task::spawn_blocking(move || {
                owner
                    .1
                    .save(&store, &picture, || owner.current_cover(&current))
            })
            .await;
        }
        if !self.current_cover(token) {
            return Err(410);
        }
        Ok(bytes.to_vec())
    }

    async fn request_cover(&self, token: &str) -> HttpResult<Bytes> {
        let (reply, receive) = oneshot::channel();
        {
            let mut hub = self.0.lock();
            hub.cleanup();
            let feed = hub
                .feeds
                .values_mut()
                .find(|f| f.covers.contains_key(token))
                .ok_or(410u16)?;
            if let Some((_, bytes)) = feed.cache.iter().find(|(key, _)| key == token) {
                return Ok(bytes.clone());
            }
            feed.queue
                .retain(|r| r.replies.iter().any(|tx| !tx.is_closed()));
            if let Some(same) = feed.queue.iter_mut().find(|r| r.player == token) {
                if same.replies.len() >= 8 {
                    return Err(429);
                }
                same.replies.push(reply);
            } else {
                if feed.queue.len() >= COVER_SLOTS + MAX_PENDING {
                    return Err(429);
                }
                let track = &feed.tracks[feed.covers[token]];
                let order = Order {
                    request: fresh_id(),
                    id: track.wire.clone(),
                    version: track.version.clone(),
                    content: Content::Cover { artwork: true },
                };
                feed.queue.push_back(PendingRead {
                    player: token.to_owned(),
                    order,
                    size: 0,
                    issued: false,
                    replies: vec![reply],
                });
                feed.ready.notify_one();
            }
        }
        timeout(Duration::from_secs(30), receive)
            .await
            .map_err(|_| 504u16)?
            .map_err(|_| 404u16)
    }

    pub(super) fn catalog(&self, service: &Service, since: Option<&str>) -> HttpResult<Value> {
        // Device IDs are issued only at pairing. The display name cannot
        // change without a fresh pairing. Only a join, disconnect or new
        // selection needs a DB lookup, not every player poll.
        let current = now();
        let mut active: BTreeMap<String, Option<String>> = service
            .last_seen
            .lock()
            .iter()
            .filter(|(_, last)| current.saturating_sub(**last) < LEASE.as_millis() as u64)
            .map(|(id, _)| (id.clone(), None))
            .collect();
        let (revision, snapshots) = {
            let mut hub = self.0.lock();
            hub.cleanup();
            if hub.closed {
                active.clear();
            }
            for (id, feed) in &hub.feeds {
                active.insert(id.clone(), Some(feed.revision.clone()));
            }
            let revision = hash(serde_json::to_vec(&active).map_err(|_| 500u16)?);
            if since == Some(revision.as_str()) {
                return Ok(json!({"revision":revision,"phones":null}));
            }
            let snapshots: HashMap<_, _> = hub
                .feeds
                .iter()
                .map(|(id, feed)| (id.clone(), feed.tracks.clone()))
                .collect();
            (revision, snapshots)
        };
        // Keep JSON conversion of large shelves off the read/seek lock.
        let mut phones = Vec::with_capacity(active.len());
        if !active.is_empty() {
            for peer in registry::read(&service.state).map_err(|_| 503u16)?.peers {
                if !active.contains_key(&peer.id) {
                    continue;
                }
                let items = snapshots
                    .get(&peer.id)
                    .map_or(&[][..], |tracks| tracks.as_slice());
                phones.push(json!({"peer":peer.id,"name":peer.name,"items":items}));
            }
        }
        let mut result = json!({"revision":revision});
        result["phones"] = Value::Array(phones);
        Ok(result)
    }

    // A player may check each segment without copying any page metadata.
    // Only the phone's own poll updates the lease, never playback on the PC.
    pub(crate) fn has_web_link(&self, id: &str) -> bool {
        self.0
            .lock()
            .track(id)
            .is_ok_and(|(_, track)| track.web_stream.is_some())
    }

    pub(crate) fn web_link(&self, id: &str) -> HttpResult<SavedLink> {
        let mut hub = self.0.lock();
        let (_, track) = hub.track(id)?;
        let page = track.web_stream.as_ref().ok_or(403u16)?;
        // Android pins a highlight in a local fragment. Translate the
        // validated fragment for the extractor. For a collection,
        // post_selection uses the story ID, never the ordinal.
        let (url, part, video_id) = match page.url.split_once("#kava-story=") {
            Some((base, story)) => (base, page.part.or(Some(1)), Some(story)),
            None => (page.url.as_str(), page.part, page.video_id.as_deref()),
        };
        Ok(SavedLink {
            id: track.id.clone(),
            url: url.to_owned(),
            kind: track.kind.clone(),
            title: track.title.clone(),
            uploader: track.creator.clone(),
            duration_sec: (track.seconds != 0).then_some(track.seconds),
            part,
            video_id: video_id.map(str::to_owned),
            ..Default::default()
        })
    }

    pub(super) fn open(&self, id: &str) -> HttpResult<Value> {
        let mut hub = self.0.lock();
        let (peer, track) = hub.track(id)?;
        let mime = track.mime.ok_or(403u16)?;
        let player = Player {
            peer: peer.to_owned(),
            track: id.to_owned(),
            touched: Instant::now(),
        };
        let token = format!("phone-{}", fresh_id());
        let opened = json!({"id":token, "kind":"direct", "live":false,
            "bytes":track.size, "mime":mime, "master":""});
        if hub.players.len() >= MAX_PLAYERS {
            if let Some(old) = hub
                .players
                .iter()
                .min_by_key(|(_, p)| p.touched)
                .map(|(k, _)| k.clone())
            {
                hub.close(&old);
            }
        }
        hub.players.insert(token, player);
        Ok(opened)
    }

    pub(super) fn close(&self, token: &str) {
        self.0.lock().close(token);
    }

    pub(super) fn reader(self: &Arc<Self>, token: &str) -> Option<Reader> {
        let mut hub = self.0.lock();
        hub.cleanup();
        let player = hub.players.get(token)?;
        let feed = hub.feeds.get(&player.peer)?;
        let track = &feed.tracks[feed.index[&player.track]];
        Some(Reader {
            hub: self.clone(),
            token: token.to_owned(),
            size: track.size,
            mime: track.mime?,
        })
    }
}

pub(crate) struct Reader {
    hub: Arc<Hub>,
    token: String,
    pub size: u64,
    pub mime: &'static str,
}

impl Reader {
    pub async fn read(&self, start: u64, end: u64) -> HttpResult<Vec<u8>> {
        if start > end || end >= self.size || end - start >= CHUNK as u64 {
            return Err(416);
        }
        let (reply, receive) = oneshot::channel();
        {
            let mut hub = self.hub.0.lock();
            hub.cleanup();
            let Inner { players, feeds, .. } = &mut *hub;
            let player = players.get_mut(&self.token).ok_or(410u16)?;
            player.touched = Instant::now();
            let feed = feeds.get_mut(&player.peer).ok_or(410u16)?;
            let track = &feed.tracks[feed.index[&player.track]];
            feed.queue
                .retain(|r| r.replies.iter().any(|tx| !tx.is_closed()));
            if feed
                .queue
                .iter()
                .filter(|r| matches!(r.order.content, Content::Part { .. }))
                .count()
                >= MAX_PENDING
            {
                return Err(429);
            }
            let order = Order {
                request: fresh_id(),
                id: track.wire.clone(),
                version: track.version.clone(),
                content: Content::Part { start, end },
            };
            feed.queue.push_back(PendingRead {
                player: self.token.clone(),
                order,
                size: self.size,
                issued: false,
                replies: vec![reply],
            });
            feed.ready.notify_one();
        }
        // An abandoned or timed-out request cannot satisfy a different seek.
        let data = timeout(READ_TIMEOUT, receive)
            .await
            .map_err(|_| 504u16)?
            .map_err(|_| 410u16)?;
        if self.hub.reader(&self.token).is_none() {
            return Err(410);
        }
        Ok(data.to_vec())
    }
}
