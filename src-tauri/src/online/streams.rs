//! Native playback broker. WebView2 receives a per-play nonce, never a session
//! cookie or an extractor URL. The only media route accepts bounded byte ranges.
mod split;
use super::{classify_manifest, normalize, public_client, web_url, SavedLink};
use crate::{media, state::AppState};
use parking_lot::Mutex;
use reqwest::{
    header::{CONTENT_RANGE, CONTENT_TYPE, ETAG, IF_MATCH, RANGE},
    Response, StatusCode,
};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};
use tauri::{http, ipc, AppHandle};
use url::Url;

const BLOCK: u64 = 1024 * 1024;
const CACHE_BLOCKS: usize = 32;
const MAX_SEGMENT: usize = 32 * 1024 * 1024;
const MAX_MANIFEST: usize = 2 * 1024 * 1024;
const PROTECTED: &str = "Cette source est protégée. Ouvrez-la sur sa plateforme.";
const EXPIRED: &str = "Ce flux n’est plus accessible. Réanalysez le lien d’origine.";
const CHANGED: &str = "Cette édition a changé depuis le début de la lecture. Rouvrez le titre.";

fn byte_range(raw: Option<&str>, total: u64) -> Option<(u64, u64)> {
    let last = total.checked_sub(1)?;
    let (left, right) = match raw {
        Some(s) => s.strip_prefix("bytes=")?.split_once('-')?,
        None => ("0", ""),
    };
    let start = if left.is_empty() {
        total.saturating_sub(right.parse::<u64>().ok()?)
    } else {
        left.parse::<u64>().ok()?
    };
    let end = if left.is_empty() || right.is_empty() {
        last
    } else {
        right.parse::<u64>().ok()?.min(last)
    };
    (start <= end).then_some((start, end.min(start.saturating_add(BLOCK - 1))))
}

fn content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (range, size) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let (start, end, size) = (start.parse().ok()?, end.parse().ok()?, size.parse().ok()?);
    (start <= end && end < size).then_some((start, end, size))
}

fn validate_selection(page: &Value, link: &SavedLink) -> Result<(), String> {
    if link.part.is_some()
        && link
            .video_id
            .as_deref()
            .is_some_and(|expected| page.get("id").and_then(Value::as_str) != Some(expected))
    {
        return Err(
            "Le contenu de cette publication a changé. Vérifiez la piste enregistrée.".into(),
        );
    }
    if page["has_drm"] == true {
        return Err(PROTECTED.into());
    }
    Ok(())
}

fn select_format<'a>(page: &'a Value, link: &SavedLink) -> Result<&'a Value, String> {
    validate_selection(page, link)?;
    let candidates = page["formats"]
        .as_array()
        .into_iter()
        .flatten()
        .chain([page]);
    let mut locked = false;
    let pick = candidates
        .filter(|f| {
            if f["has_drm"] == true {
                locked = true;
                return false;
            }
            let Some(url) = f["url"].as_str() else {
                return false;
            };
            let video = f["vcodec"].as_str() != Some("none");
            let audio = f["acodec"].as_str() != Some("none");
            web_url(url).is_ok() && audio && (link.kind == "audio" || video)
        })
        .max_by_key(|f| {
            let ext = f["ext"].as_str().unwrap_or_default();
            let native = matches!(
                ext,
                "mp4" | "webm" | "mp3" | "m4a" | "ogg" | "opus" | "flac" | "wav"
            );
            let h = f["height"].as_u64().unwrap_or(0);
            (
                link.kind == "audio" && f["vcodec"] == "none",
                if link.kind == "audio" {
                    f["language_preference"].as_i64().unwrap_or(0)
                } else {
                    0
                },
                native,
                h <= 2160,
                h,
                f["abr"].as_f64().unwrap_or(0.0) as i64,
            )
        });
    pick.ok_or_else(|| {
        if locked {
            PROTECTED.into()
        } else {
            "La source n’a fourni aucune piste compatible pour la lecture en ligne.".into()
        }
    })
}

type Resolved = (Playback, super::ManifestInfo);

async fn resolve(app: &AppHandle, card: &SavedLink) -> Result<Resolved, String> {
    let page = web_url(&card.url)?;
    let ext = page
        .path()
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let _ = public_client(&page).await?;
    let verified = card
        .video_id
        .as_deref()
        .filter(|id| media::html5::is_key(id));
    if verified.is_none()
        && card.part.is_none()
        && matches!(
            ext.as_str(),
            "mp4"
                | "m4v"
                | "webm"
                | "mp3"
                | "m4a"
                | "ogg"
                | "oggv"
                | "opus"
                | "flac"
                | "wav"
                | "m3u8"
                | "mpd"
        )
    {
        return Playback::open(
            card.clone(),
            Source {
                url: page,
                agent: String::new(),
                referer: String::new(),
                pool: Mutex::default(),
            },
        )
        .await;
    }
    let selection = crate::commands::post_selection(
        crate::instagram::media(&card.url),
        card.part,
        card.video_id.as_deref(),
    )?;
    let data = if let Some(expected) = verified {
        media::html5::playback(app, &card.url, expected).await?
    } else {
        let current=media::analyze_stream(app,&card.url,selection.as_deref()).await
            .map_err(|_|"Réessayez l’analyse sur la page d’origine. Si nécessaire, reconnectez-vous dans Kava.".to_owned())?;
        if card.part.is_some() && media::html5::html_player(&current) {
            return Err(media::html5::CHANGED.into());
        }
        current
    };
    match select_format(&data, card) {
        Ok(chosen) => Playback::open(card.clone(), source(&data, chosen, true)?).await,
        Err(reason) => {
            // Never reinterpret a changed edition or an explicitly protected page.
            validate_selection(&data, card)?;
            if card.kind != "video" {
                return Err(reason);
            }
            split::open(&data, card, reason).await
        }
    }
}

fn source(data: &Value, chosen: &Value, master: bool) -> Result<Source, String> {
    let adaptive = chosen["protocol"]
        .as_str()
        .is_some_and(|p| p.contains("dash") || p.contains("m3u8"));
    let source = chosen["manifest_url"]
        .as_str()
        .filter(|_| master && adaptive)
        .or_else(|| chosen["url"].as_str())
        .ok_or(EXPIRED)?;
    let url = web_url(source)?;
    let header = |name: &str| {
        chosen["http_headers"][name]
            .as_str()
            .or_else(|| data["http_headers"][name].as_str())
            .filter(|v| v.len() < 2048 && !v.chars().any(char::is_control))
            .unwrap_or_default()
            .to_owned()
    };
    let referer = header("Referer");
    let referer = web_url(&referer)
        .ok()
        .map(|u| format!("{}/", u.origin().ascii_serialization()))
        .unwrap_or_default();
    Ok(Source {
        url,
        agent: header("User-Agent"),
        referer,
        pool: Mutex::default(),
    })
}

// Preserve the level of each path component while withholding the original
// signed directory names from Shaka. Resolving /root, ../ and nested lists
// should work exactly as it would from the real manifest location.
fn master_alias(base: &Url) -> String {
    let depth = base.path().matches('/').count().saturating_sub(1);
    let prefix = (0..depth)
        .map(|i| format!("__kava_{i}__/"))
        .collect::<String>();
    format!("https://kava.invalid/{prefix}__master__")
}

fn segment_url(base: &Url, route: &str) -> Result<Url, String> {
    let request = Url::parse(route).map_err(|_| EXPIRED)?;
    if request.host_str() == Some("kava.invalid") {
        if request.scheme() != "https"
            || !request.username().is_empty()
            || request.password().is_some()
            || request.port().is_some()
        {
            return Err(EXPIRED.into());
        }
        if request.as_str() == master_alias(base) {
            return Ok(base.clone());
        }
        let original = base.path().split('/').skip(1);
        let mut actual: Vec<_> = request.path().split('/').skip(1).collect();
        for (i, (path, component)) in original.zip(actual.iter_mut()).enumerate() {
            if *component != format!("__kava_{i}__") {
                break;
            }
            *component = path;
        }
        let mut target = base.clone();
        target.set_path(&format!("/{}", actual.join("/")));
        target.set_query(request.query());
        target.set_fragment(None);
        return web_url(target.as_str());
    }
    web_url(route)
}

struct Source {
    url: Url,
    agent: String,
    referer: String,
    pool: Mutex<Option<(url::Origin, reqwest::Client)>>,
}

impl Source {
    // A client is confined to one track and to the exact origin for which
    // public_client pinned its addresses. A redirect or cross-origin segment
    // must go through the same validation before it gets a connection.
    async fn client(&self, url: &Url) -> Result<reqwest::Client, String> {
        let origin = url.origin();
        if let Some((cached, client)) = self.pool.lock().as_ref() {
            if *cached == origin {
                return Ok(client.clone());
            }
        }
        let client = public_client(url).await?;
        *self.pool.lock() = Some((origin, client.clone()));
        Ok(client)
    }

    async fn fetch(
        &self,
        mut url: Url,
        range: Option<&str>,
        etag: Option<&str>,
    ) -> Result<Response, String> {
        for _ in 0..5 {
            let mut get = self
                .client(&url)
                .await?
                .get(url.clone())
                .header("accept-encoding", "identity");
            if !self.agent.is_empty() {
                get = get.header("user-agent", &self.agent)
            }
            if !self.referer.is_empty() {
                get = get.header("referer", &self.referer)
            }
            if let Some(range) = range {
                get = get.header(RANGE, range)
            }
            if let Some(etag) = etag {
                get = get.header(IF_MATCH, etag)
            }
            let response = get.send().await.map_err(|_| EXPIRED)?;
            if response.status().is_redirection() {
                let to = response
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .ok_or(EXPIRED)?;
                url = web_url(url.join(to).map_err(|_| EXPIRED)?.as_str())?;
                continue;
            }
            if response.status() == StatusCode::PRECONDITION_FAILED {
                return Err(CHANGED.into());
            }
            if !response.status().is_success() {
                return Err(EXPIRED.into());
            }
            return Ok(response);
        }
        Err(EXPIRED.into())
    }
}

async fn bounded(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| EXPIRED)? {
        if part.len() > limit.saturating_sub(data.len()) {
            return Err("La réponse dépasse la limite de mémoire du lecteur.".into());
        }
        data.extend_from_slice(&part);
    }
    Ok(data)
}

struct Playback {
    created: Instant,
    link: SavedLink,
    source: Source,
    size: u64,
    mime: String,
    etag: Option<String>,
    blocks: tokio::sync::Mutex<VecDeque<(u64, Vec<u8>)>>,
    limit: tokio::sync::Semaphore,
    companion: Option<Box<split::Companion>>,
    phone: Option<std::sync::Weak<crate::nearby::phone::Hub>>,
}

fn header<'a>(r: &'a Response, name: &str) -> &'a str {
    r.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
}
fn returned_range(r: &Response) -> Option<(u64, u64, u64)> {
    content_range(r.headers().get(CONTENT_RANGE)?.to_str().ok()?)
}

impl Playback {
    // A remote bookmark is playable only for its original live publication.
    // A weak reference cannot keep the phone or its sharing service alive.
    fn allowed(&self) -> bool {
        self.phone.as_ref().is_none_or(|handle| {
            handle
                .upgrade()
                .is_some_and(|hub| hub.has_web_link(&self.link.id))
        })
    }

    fn check_access(&self) -> Result<(), String> {
        self.allowed()
            .then_some(())
            .ok_or_else(|| "Ce lien n’est plus partagé par le téléphone.".to_owned())
    }

    fn direct(&self) -> bool {
        self.size > 0 && self.companion.is_none()
    }
    fn new(link: SavedLink, source: Source, mime: String) -> Self {
        Self {
            created: Instant::now(),
            link,
            source,
            size: 0,
            mime,
            etag: None,
            blocks: Default::default(),
            limit: tokio::sync::Semaphore::new(4),
            companion: None,
            phone: None,
        }
    }
    async fn open(
        link: SavedLink,
        mut source: Source,
    ) -> Result<(Self, super::ManifestInfo), String> {
        let extension = source
            .url
            .path()
            .rsplit('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let manifest = matches!(extension.as_str(), "m3u8" | "mpd");
        let mut response = source
            .fetch(
                source.url.clone(),
                (!manifest).then_some("bytes=0-1048575"),
                None,
            )
            .await?;
        source.url = response.url().clone();
        let mime = header(&response, CONTENT_TYPE.as_str())
            .split(';')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mut this = Self::new(link, source, mime.clone());
        if manifest || mime.contains("mpegurl") || mime.contains("dash+xml") {
            if response.status() == StatusCode::PARTIAL_CONTENT
                && returned_range(&response).is_some_and(|(_, end, size)| end + 1 < size)
            {
                response = this
                    .source
                    .fetch(this.source.url.clone(), None, None)
                    .await?;
            }
            let data = bounded(response, MAX_MANIFEST).await?;
            let info = super::inspect_loaded(this.source.url.clone(), &mime, &data).await?;
            if info.protected {
                return Err(PROTECTED.into());
            }
            if info.kind == "direct" {
                return Err("Manifeste invalide.".into());
            }
            return Ok((this, info));
        }
        if !(mime.starts_with("audio/")
            || mime.starts_with("video/")
            || mime == "application/octet-stream"
            || mime.is_empty())
        {
            return Err("La page n’a pas fourni de média compatible.".into());
        }
        this.mime = match mime.as_str() {
            "" | "application/octet-stream" => match extension.as_str() {
                "mp3" => "audio/mpeg",
                "m4a" => "audio/mp4",
                "webm" => "video/webm",
                "wav" => "audio/wav",
                "ogg" | "opus" => "audio/ogg",
                "flac" => "audio/flac",
                _ => "video/mp4",
            }
            .to_owned(),
            _ => mime,
        };
        this.etag = response
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .filter(|v| v.starts_with('"') && v.ends_with('"') && v.len() < 512)
            .map(str::to_owned);
        let (full, length) = if let Some((0, end, total)) = returned_range(&response) {
            (total, end + 1)
        } else if let Some(length) = response.content_length().filter(|s| *s <= BLOCK) {
            (length, length)
        } else {
            return Err(
                "Ce serveur ne permet pas la lecture par plages. Utilisez Télécharger.".into(),
            );
        };
        if length != BLOCK.min(full) || length == 0 {
            return Err("Réponse partielle non compatible.".into());
        }
        this.size = full;
        let bytes = bounded(response, BLOCK as usize).await?;
        if bytes.len() as u64 != length {
            return Err(EXPIRED.into());
        }
        this.blocks.get_mut().push_back((0, bytes));
        Ok((
            this,
            super::ManifestInfo {
                kind: "direct".into(),
                protected: false,
                live: false,
            },
        ))
    }

    async fn read(&self, start: u64, end: u64) -> Result<Vec<u8>, String> {
        let mut data = Vec::with_capacity((end - start + 1) as usize);
        let mut blocks = self.blocks.lock().await;
        for n in start / BLOCK..=end / BLOCK {
            self.check_access()?;
            let offset = n * BLOCK;
            let to = offset.saturating_add(BLOCK - 1).min(self.size - 1);
            if !blocks.iter().any(|(key, _)| *key == n) {
                let r = self
                    .source
                    .fetch(
                        self.source.url.clone(),
                        Some(&format!("bytes={offset}-{to}")),
                        self.etag.as_deref(),
                    )
                    .await?;
                if returned_range(&r) != Some((offset, to, self.size))
                    || self
                        .etag
                        .as_deref()
                        .is_some_and(|tag| header(&r, "etag") != tag)
                {
                    return Err(CHANGED.into());
                }
                let bytes = bounded(r, BLOCK as usize).await?;
                if bytes.len() as u64 != to - offset + 1 {
                    return Err(EXPIRED.into());
                }
                if blocks.len() >= CACHE_BLOCKS {
                    blocks.pop_front();
                }
                blocks.push_back((n, bytes));
            }
            let (_, bytes) = blocks.iter().find(|(key, _)| *key == n).ok_or(EXPIRED)?;
            let left = start.saturating_sub(offset) as usize;
            let right = (end.min(to) - offset) as usize;
            data.extend_from_slice(bytes.get(left..=right).ok_or(CHANGED)?);
        }
        self.check_access()?;
        Ok(data)
    }
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Playback>>>> = LazyLock::new(Default::default);

/// Evict byte blocks only. An outstanding request or a download still owns its
/// Playback handle. No file, position, session or persisted job is removed.
pub(crate) async fn buffer_bytes(evict: bool) -> u64 {
    let sessions: Vec<_> = SESSIONS.lock().values().cloned().collect();
    let mut total = 0;
    for session in sessions {
        let extra = session.companion.as_ref().map(|c| &c.audio);
        for source in std::iter::once(session.as_ref()).chain(extra) {
            let mut blocks = source.blocks.lock().await;
            total += blocks.iter().map(|(_, b)| b.len() as u64).sum::<u64>();
            if evict {
                blocks.clear();
            }
        }
    }
    total
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    id: String,
    kind: String,
    live: bool,
    bytes: Option<u64>,
    mime: String,
    master: String,
}

#[tauri::command]
pub async fn online_open(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    nearby: tauri::State<'_, crate::nearby::Nearby>,
    id: Option<String>,
    preview: Option<SavedLink>,
) -> Result<Opened, String> {
    let (link, phone) = match id {
        Some(id) if id.starts_with("preview-phone-") => {
            let hub = nearby.phone_hub().ok_or(EXPIRED)?;
            let page = hub.web_link(&id).map_err(|_| EXPIRED)?;
            (page, Some(Arc::downgrade(&hub)))
        }
        Some(id) => (super::by_id(&state, &id)?, None),
        None => (normalize(preview.ok_or("Choisissez un titre.")?)?, None),
    };
    let (mut session, info) = resolve(&app, &link).await?;
    session.phone = phone;
    session.check_access()?;
    let id = uuid::Uuid::new_v4().to_string();
    let result = Opened {
        id: id.clone(),
        master: if session.companion.is_some() {
            split::MASTER.to_owned()
        } else {
            master_alias(&session.source.url)
        },
        kind: info.kind,
        live: info.live,
        bytes: session.direct().then_some(session.size),
        mime: session.mime.clone(),
    };
    let mut sessions = SESSIONS.lock();
    sessions.retain(|_, s| s.created.elapsed() < Duration::from_secs(12 * 3600));
    if sessions.len() >= 3 {
        if let Some(key) = sessions
            .iter()
            .min_by_key(|(_, s)| s.created)
            .map(|(k, _)| k.clone())
        {
            sessions.remove(&key);
        }
    }
    sessions.insert(id, Arc::new(session));
    Ok(result)
}

#[tauri::command]
pub fn online_close(nearby: tauri::State<'_, crate::nearby::Nearby>, id: String) {
    if id.starts_with("phone-") {
        nearby.close_phone(&id);
    } else {
        SESSIONS.lock().remove(&id);
    }
}

#[tauri::command]
pub async fn online_segment(
    id: String,
    route: String,
    range: Option<String>,
    manifest: bool,
) -> Result<ipc::Response, String> {
    let session = SESSIONS.lock().get(&id).cloned().ok_or(EXPIRED)?;
    if session.direct()
        || route.len() > 8192
        || range.as_deref().is_some_and(|r| {
            r.len() > 80
                || !r.starts_with("bytes=")
                || !r[6..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
        })
    {
        return Err("Segment non reconnu.".into());
    }
    let _slot = session.limit.acquire().await.map_err(|_| EXPIRED)?;
    session.check_access()?;
    if let Some(pair) = session.companion.as_deref() {
        let bytes = pair
            .serve(&session, &route, range.as_deref(), manifest)
            .await?;
        session.check_access()?;
        return Ok(ipc::Response::new(bytes));
    }
    let target = segment_url(&session.source.url, &route)?;
    let response = session.source.fetch(target, range.as_deref(), None).await?;
    let mime = header(&response, "content-type").to_owned();
    let bytes = bounded(response, if manifest { MAX_MANIFEST } else { MAX_SEGMENT }).await?;
    if manifest
        || bytes.starts_with(b"#EXTM3U")
        || mime.contains("mpegurl")
        || mime.contains("dash+xml")
    {
        let info = classify_manifest(&mime, &bytes)?;
        if info.protected {
            return Err(PROTECTED.into());
        }
        if manifest && info.kind == "direct" {
            return Err("Manifeste non reconnu.".into());
        }
    }
    session.check_access()?;
    Ok(ipc::Response::new(bytes))
}

// The player uses the same private, bounded, seekable transport for internet
// and phone sessions. Phone bytes never enter the online cache or downloads.
enum Direct {
    Online(Arc<Playback>),
    Phone(crate::nearby::phone::Reader),
}

impl Direct {
    fn info(&self) -> (u64, &str) {
        match self {
            Self::Online(p) => (p.size, &p.mime),
            Self::Phone(p) => (p.size, p.mime),
        }
    }

    async fn read(&self, start: u64, end: u64) -> Result<Vec<u8>, u16> {
        match self {
            Self::Online(p) => p.read(start, end).await.map_err(|_| 502u16),
            Self::Phone(p) => p.read(start, end).await,
        }
    }
}

pub fn serve(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    use tauri::Manager;
    let id = request.uri().path().trim_start_matches('/');
    if id.starts_with("phone-art-")
        && ctx.webview_label() == "main"
        && request.method() == http::Method::GET
    {
        let app = ctx.app_handle().clone();
        let token = id.to_owned();
        tauri::async_runtime::spawn(async move {
            let result = app
                .state::<crate::nearby::Nearby>()
                .phone_artwork(&token)
                .await;
            let (code, image) = match result {
                Ok(image) => (200, image),
                Err(code) => (code, Vec::new()),
            };
            responder.respond(
                http::Response::builder()
                    .status(code)
                    .header("Content-Type", "image/jpeg")
                    .header("Cache-Control", "private, no-store")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Length", image.len())
                    .body(image)
                    .unwrap_or_default(),
            );
        });
        return;
    }
    let session =
        if ctx.webview_label() != "main" || !matches!(request.method().as_str(), "GET" | "HEAD") {
            None
        } else if id.starts_with("phone-") {
            ctx.app_handle()
                .state::<crate::nearby::Nearby>()
                .phone_reader(id)
                .map(Direct::Phone)
        } else {
            SESSIONS
                .lock()
                .get(id)
                .cloned()
                .filter(|s| s.direct() && s.allowed())
                .map(Direct::Online)
        };
    let Some(session) = session else {
        responder.respond(
            http::Response::builder()
                .status(404)
                .body(Vec::<u8>::new())
                .unwrap(),
        );
        return;
    };
    tauri::async_runtime::spawn(async move {
        let (size, mime) = session.info();
        let raw = request.headers().get("range").and_then(|v| v.to_str().ok());
        let mut result = http::Response::builder()
            .header("Accept-Ranges", "bytes")
            .header("Cache-Control", "private, no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Type", mime);
        if request.method() == http::Method::HEAD {
            responder.respond(
                result
                    .status(200)
                    .header("Content-Length", size)
                    .body(Vec::<u8>::new())
                    .unwrap(),
            );
            return;
        }
        let Some((start, end)) = byte_range(raw, size) else {
            responder.respond(
                result
                    .status(416)
                    .header("Content-Range", format!("bytes */{}", size))
                    .body(Vec::<u8>::new())
                    .unwrap(),
            );
            return;
        };
        let response = match session.read(start, end).await {
            Ok(data) => {
                if raw.is_some() || end + 1 < size {
                    result = result
                        .status(206)
                        .header("Content-Range", format!("bytes {start}-{end}/{}", size));
                }
                result.header("Content-Length", data.len()).body(data)
            }
            Err(code) => result.status(code).body(vec![]),
        };
        responder.respond(response.unwrap_or_default());
    });
}

fn reusable(
    job: &crate::state::DownloadJob,
    link: &SavedLink,
    mime: &str,
    etag: Option<&str>,
) -> Option<&'static str> {
    if job.url != link.url
        || job.target.as_str() != link.kind
        || job.fmt.is_some()
        || job.playlist_total.is_some()
        || link.part.is_some()
        || !etag.is_some_and(|v| v.starts_with('"') && v.ends_with('"'))
    {
        return None;
    }
    let url = Url::parse(&job.url).ok()?;
    let path = url.path().to_ascii_lowercase();
    match (job.target.as_str(), mime) {
        ("video", "video/mp4")
            if path.ends_with(".mp4")
                && job.video_fmt.as_ref().is_some_and(|v| v.as_str() == "mp4") =>
        {
            Some("mp4")
        }
        ("audio", "audio/mpeg")
            if path.ends_with(".mp3")
                && job.audio_fmt.as_ref().is_some_and(|v| v.as_str() == "mp3") =>
        {
            Some("mp3")
        }
        _ => None,
    }
}

pub(crate) struct CachedCopy {
    session: Arc<Playback>,
    pub length: u64,
    pub extension: &'static str,
}

pub(crate) fn retained(job: &crate::state::DownloadJob) -> Option<CachedCopy> {
    SESSIONS
        .lock()
        .values()
        .filter(|s| s.phone.is_none() && s.direct() && s.link.url == s.source.url.as_str())
        .filter_map(|s| {
            Some(CachedCopy {
                session: s.clone(),
                length: s.size,
                extension: reusable(job, &s.link, &s.mime, s.etag.as_deref())?,
            })
        })
        .max_by_key(|c| c.session.created)
}

impl CachedCopy {
    pub async fn verify(&self) -> bool {
        let s = &self.session;
        let result = s
            .source
            .fetch(s.source.url.clone(), Some("bytes=0-0"), s.etag.as_deref())
            .await;
        result.is_ok_and(|r| {
            returned_range(&r) == Some((0, 0, s.size))
                && Some(header(&r, "etag")) == s.etag.as_deref()
        })
    }
    pub async fn next(&self, start: u64) -> Result<Vec<u8>, String> {
        if start >= self.length {
            return Ok(vec![]);
        }
        self.session
            .read(start, start.saturating_add(BLOCK - 1).min(self.length - 1))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn cache_reuse_requires_the_same_direct_version_and_unmodified_output() {
        let link = SavedLink {
            url: "https://example.org/demo.mp4".into(),
            kind: "video".into(),
            ..Default::default()
        };
        let mut job = crate::state::DownloadJob::new(
            "v".into(),
            link.url.clone(),
            crate::state::Source::Unknown,
            crate::state::TargetKind::Video,
        );
        job.video_fmt = Some(crate::state::VideoFormat::Mp4);
        assert_eq!(reusable(&job, &link, "video/mp4", None), None);
        assert_eq!(
            reusable(&job, &link, "video/mp4", Some("\"a\"")),
            Some("mp4")
        );
        assert_eq!(reusable(&job, &link, "video/mp4", Some("W/\"a\"")), None);
        job.fmt = Some("reencode".into());
        assert_eq!(reusable(&job, &link, "video/mp4", Some("\"a\"")), None);
    }
    #[test]
    fn media_ranges_are_bounded_and_never_wrap() {
        assert_eq!(byte_range(Some("bytes=0-"), 9).unwrap(), (0, 8));
        assert_eq!(byte_range(Some("bytes=2-3"), 9).unwrap(), (2, 3));
        assert_eq!(byte_range(Some("bytes=-3"), 9).unwrap(), (6, 8));
        assert_eq!(byte_range(None, u64::MAX).unwrap(), (0, BLOCK - 1));
        assert!(byte_range(Some("bytes=10-3"), 9).is_none());
        assert!(byte_range(Some("bytes=0-1,4-5"), 9).is_none());
        assert!(byte_range(Some("bytes=9-"), 9).is_none());
        assert!(byte_range(None, 0).is_none());
        assert_eq!(content_range("bytes 0-63/200"), Some((0, 63, 200)));
        assert_eq!(content_range("bytes 63-0/200"), None);
    }
    #[test]
    fn chooses_muxed_tracks_and_rejects_wrong_editions() {
        let page = json!({"id":"item2", "formats":[
            {"url":"https://example.org/hd.mp4", "vcodec":"avc1","height":720,"acodec":"none"},
            {"url":"https://example.org/ld.mp4", "vcodec":"avc1","height":360,"acodec":"aac","ext":"mp4"},
            {"url":"https://example.org/audio.m4a", "vcodec":"none","acodec":"mp4a","ext":"m4a"},
            {"url":"https://example.org/locked.mp4","vcodec":"avc1","height":1080,"acodec":"aac","has_drm":true}
        ]});
        let mut card = SavedLink {
            video_id: Some("item2".into()),
            kind: "video".into(),
            part: Some(2),
            ..Default::default()
        };
        assert_eq!(select_format(&page, &card).unwrap()["height"], 360);
        card.kind = "audio".into();
        assert_eq!(select_format(&page, &card).unwrap()["ext"], "m4a");
        card.video_id = Some("item1".into());
        assert!(select_format(&page, &card).is_err());
        assert!(select_format(
            &json!({"id":"item1","url":"https://example.org/file.mp3","has_drm":true}),
            &card
        )
        .is_err());
    }
    #[test]
    fn only_the_resolved_session_can_use_a_segment() {
        let base = Url::parse("https://example.org/path/master.m3u8?sig=secret").unwrap();
        let virtual_url = Url::parse(&master_alias(&base)).unwrap();
        assert_eq!(segment_url(&base, virtual_url.as_str()).unwrap(), base);
        assert_eq!(
            segment_url(&base, virtual_url.join("part-1.ts").unwrap().as_str())
                .unwrap()
                .as_str(),
            "https://example.org/path/part-1.ts"
        );
        let nested =
            Url::parse("https://example.org/channels/private-token/list.m3u8?sig=private").unwrap();
        let master = Url::parse(&master_alias(&nested)).unwrap();
        assert!(!master.as_str().contains("private"));
        for part in [
            "/content/hls.ts",
            "../one.ts",
            "two/clip.ts?media=1",
            "../renditions/low/part.ts",
            "../../other.mp4",
        ] {
            let alias = master.join(part).unwrap();
            assert_eq!(
                segment_url(&nested, alias.as_str()).unwrap(),
                nested.join(part).unwrap()
            );
        }
        for route in [
            "file:///C:/pass",
            "http://169.254.169.254/x",
            "https://user@example.org/seg",
            "http://127.0.0.1/q",
        ] {
            assert!(segment_url(&base, route).is_err());
        }
    }
}
