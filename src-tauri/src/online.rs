//! A saved page is an independent library record. Its ID survives the transition
//! to a local download. Resolved media URLs are short-lived and never stored here.
pub(crate) mod streams;
use crate::{commands::download_url, db::utc_now_string, state::AppState};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{net::IpAddr, time::Duration};
use tauri::Emitter;
use url::Url;

#[derive(Default, Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SavedLink {
    pub id: String,
    pub url: String,
    pub title: String,
    pub uploader: String,
    pub kind: String,
    pub duration_sec: Option<u64>,
    pub part: Option<u32>,
    pub artwork_path: Option<String>,
    pub created_at: String,
    pub video_id: Option<String>,
}

pub(crate) fn public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
                && !(a == 192 && b == 0 && c == 0)
        }
        IpAddr::V6(ip) => {
            (ip.segments()[0] & 0xe000) == 0x2000
                && ip.segments()[..2] != [0x2001, 0xdb8]
                && ip.segments()[0] != 0x2002
        }
    }
}

fn local_fixture(url: &Url) -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("KAVA_TEST_DATA_DIR").is_some()
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
}

fn web_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "Adresse invalide.")?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || raw.len() > 8192
        || raw.chars().any(char::is_control)
    {
        return Err("Choisissez une page Web sans identifiants.".into());
    }
    if local_fixture(&url) {
        return Ok(url);
    }
    let valid = match url.host() {
        Some(url::Host::Ipv4(ip)) => public_ip(ip.into()),
        Some(url::Host::Ipv6(ip)) => public_ip(ip.into()),
        Some(url::Host::Domain(host)) => {
            let host = host.trim_end_matches('.');
            host.contains('.')
                && ![".internal", ".local", ".localhost", ".lan", ".home.arpa"]
                    .iter()
                    .any(|s| host.ends_with(s))
        }
        None => false,
    };
    if !valid || url.port().is_some() {
        return Err("Une adresse Web publique est nécessaire.".into());
    }
    Ok(url)
}

/// Filter the original input before a service-specific canonicalization can
/// discard credentials. Signed URLs may be resolved for a playback request,
/// but are never persisted as a card or handed to Chrome as public artwork.
pub(crate) fn sensitive_url(url: &Url) -> bool {
    fn sensitive_key(key: &str, value: &str) -> bool {
        let key = key.to_ascii_lowercase();
        value.len() > 160
            || (value.starts_with("eyJ") && value.contains('.'))
            || [
                "token",
                "signature",
                "expire",
                "expiry",
                "credential",
                "x-amz",
                "x-goog",
                "accesskey",
                "apikey",
                "sessionid",
                "hashkey",
            ]
            .iter()
            .any(|word| key.contains(word))
            || key.split(['-', '_']).any(|piece| {
                matches!(
                    piece,
                    "key"
                        | "sig"
                        | "auth"
                        | "jwt"
                        | "hash"
                        | "session"
                        | "secret"
                        | "policy"
                        | "pass"
                        | "password"
                        | "ticket"
                        | "csrf"
                        | "hdnts"
                        | "hdntl"
                        | "hmac"
                        | "access"
                        | "e"
                        | "exp"
                )
            })
    }
    let path = url
        .path()
        .to_ascii_lowercase()
        .replace("%2f", "/")
        .replace("%3d", "=");
    let private_path = path.split('/').any(|part| {
        let Some((key, _)) = url::form_urlencoded::parse(part.as_bytes()).next() else {
            return false;
        };
        matches!(
            key.to_ascii_lowercase().as_str(),
            "token"
                | "auth"
                | "session"
                | "signature"
                | "expire"
                | "expires"
                | "private"
                | "access_token"
        )
    });
    let private_fragment = url.fragment().is_some_and(|fragment| {
        let fields = fragment.rsplit('?').next().unwrap_or(fragment);
        fields.contains('=')
            && url::form_urlencoded::parse(fields.as_bytes())
                .any(|(key, value)| sensitive_key(&key, &value))
    });
    private_path
        || private_fragment
        || url
            .query_pairs()
            .any(|(key, value)| sensitive_key(&key, &value))
}

pub(crate) fn stable_url(raw: &str) -> Result<String, String> {
    let mut url = web_url(&download_url(raw, true)?)?;
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    let signed = Url::parse(raw.trim()).is_ok_and(|source| sensitive_url(&source));
    if signed
        || [
            "googlevideo.com",
            "fbcdn.net",
            "cdninstagram.com",
            "video.twimg.com",
        ]
        .iter()
        .any(|s| host == *s || host.ends_with(&format!(".{s}")))
    {
        return Err("Ce flux est temporaire. Enregistrez la page qui contient le média.".into());
    }
    // Normalize single YouTube links so a share link and a watch page locate the same copy.
    let id = if host == "youtu.be" {
        url.path_segments()
            .and_then(|mut parts| parts.next())
            .map(str::to_owned)
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        if url.path() == "/watch" {
            url.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
        } else if ["/shorts/", "/embed/", "/live/"]
            .iter()
            .any(|prefix| url.path().starts_with(prefix))
        {
            url.path_segments()
                .and_then(|mut parts| parts.nth(1))
                .map(str::to_owned)
        } else {
            None
        }
    } else {
        None
    };
    if let Some(id) = id.filter(|s| {
        s.len() == 11
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    }) {
        return Ok(format!("https://www.youtube.com/watch?v={id}"));
    }
    let kept: Vec<_> = url
        .query_pairs()
        .filter(|(key, _)| {
            !key.starts_with("utm_")
                && !matches!(
                    key.as_ref(),
                    "fbclid" | "gclid" | "igsh" | "igshid" | "mc_cid" | "mc_eid"
                )
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if kept.len() != url.query_pairs().count() {
        url.set_query(None);
        if !kept.is_empty() {
            url.query_pairs_mut().extend_pairs(kept);
        }
    }
    if url
        .fragment()
        .is_some_and(|f| f.starts_with("t=") || f.is_empty())
    {
        url.set_fragment(None)
    }
    Ok(url.into())
}

pub(crate) fn identity(url: &str, part: Option<u32>, video: Option<&str>) -> String {
    // In story collections, a recording can move when an older one expires.
    // Other posts use their index, even if their extractor returns the same post ID.
    let selector = if let Some(id) = video.filter(|v| crate::media::html5::is_key(v)) {
        format!("html5:{id}")
    } else if part.is_some()
        && matches!(
            crate::instagram::media(url),
            Some(crate::instagram::Media::Collection)
        )
        && video.is_some()
    {
        format!("story:{}", video.unwrap_or_default())
    } else {
        format!("part:{}", part.unwrap_or_default())
    };
    format!("{url}\n{selector}")
}

fn clean_text(raw: &str, max: usize) -> String {
    raw.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

fn normalize(mut input: SavedLink) -> Result<SavedLink, String> {
    input.url = stable_url(&input.url)?;
    if !matches!(input.kind.as_str(), "video" | "audio")
        || input.part == Some(0)
        || input.part.is_some_and(|n| n > 1_000_000)
    {
        return Err("Choisissez une piste audio ou vidéo valide.".into());
    }
    input.title = clean_text(&input.title, 512);
    if input.title.is_empty() {
        input.title = Url::parse(&input.url)
            .ok()
            .and_then(|u| u.host_str().map(String::from))
            .unwrap_or_else(|| "Sans titre".into())
    }
    input.uploader = clean_text(&input.uploader, 256);
    input.video_id = input
        .video_id
        .as_deref()
        .map(|s| clean_text(s, 256))
        .filter(|s| !s.is_empty());
    input.duration_sec = input.duration_sec.filter(|&d| d > 0 && d < 1_000_000_000);
    input.artwork_path = input
        .artwork_path
        .as_deref()
        .filter(|s| s.starts_with("https://"))
        .and_then(|s| stable_url(s).ok());
    Ok(input)
}

fn db_err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn decode(data: &str) -> Result<SavedLink, String> {
    serde_json::from_str(data).map_err(db_err)
}

pub fn list_links(state: &AppState) -> Result<Vec<SavedLink>, String> {
    let conn = state.db().connection();
    let mut stmt = conn
        .prepare("SELECT data FROM saved_links ORDER BY rowid DESC")
        .map_err(db_err)?;
    let records = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?;
    records.map(|r| decode(&r.map_err(db_err)?)).collect()
}

pub(crate) fn by_id(state: &AppState, id: &str) -> Result<SavedLink, String> {
    read_link(&state.db().connection(), id)?
        .ok_or_else(|| "Ce lien ne figure plus dans la bibliothèque.".into())
}

pub(crate) fn read_link(
    conn: &rusqlite::Connection,
    id: &str,
) -> Result<Option<SavedLink>, String> {
    let data = conn
        .query_row("SELECT data FROM saved_links WHERE id=?1", [id], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map_err(db_err)?;
    data.as_deref().map(decode).transpose()
}

pub(crate) fn save_record(
    state: &AppState,
    link: SavedLink,
    attach: Option<&str>,
) -> Result<SavedLink, String> {
    let mut link = normalize(link)?;
    let key = identity(&link.url, link.part, link.video_id.as_deref());
    let conn = state.db().connection();
    if let Some(data) = conn
        .query_row(
            "SELECT data FROM saved_links WHERE identity=?1 AND kind=?2",
            params![key, link.kind],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
    {
        let previous = decode(&data)?;
        if previous
            .video_id
            .as_deref()
            .zip(link.video_id.as_deref())
            .is_some_and(|(a, b)| a != b)
        {
            return Err("Le contenu de cette publication a changé. Vérifiez ou remplacez la source depuis la fiche existante.".into());
        }
        if attach.is_some_and(|id| id != previous.id) {
            return Err("Cette page est déjà associée à un autre titre.".into());
        }
        return Ok(previous);
    }
    link.id = attach
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    link.created_at = utc_now_string();
    let json = serde_json::to_string(&link).map_err(db_err)?;
    conn.execute(
        "INSERT INTO saved_links(id,url,kind,part,identity,data) VALUES(?1,?2,?3,?4,?5,?6)",
        params![
            link.id,
            link.url,
            link.kind,
            link.part.unwrap_or_default(),
            key,
            json
        ],
    )
    .map_err(db_err)?;
    Ok(link)
}

pub fn save_link(state: &AppState, link: SavedLink) -> Result<SavedLink, String> {
    save_record(state, link, None)
}

pub fn available_link_id(
    state: &AppState,
    raw: &str,
    kind: &str,
    part: Option<u32>,
    video: Option<&str>,
) -> Result<Option<String>, String> {
    let Ok(url) = stable_url(raw) else {
        return Ok(None);
    };
    let result:Option<(String,Option<String>)>=state.db().connection().query_row(
        "SELECT l.id, json_extract(l.data, '$.videoId') FROM saved_links l
        WHERE l.identity=?1 AND l.kind=?2 AND NOT EXISTS(SELECT 1 FROM downloads d WHERE d.id=l.id AND d.status!='error')
        AND NOT EXISTS(SELECT 1 FROM library_cache c WHERE c.id=l.id)",
        params![identity(&url,part,video),kind],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db_err)?;
    Ok(result.and_then(|(id, old)| {
        if old.as_deref().zip(video).is_some_and(|(a, b)| a != b) {
            None
        } else {
            Some(id)
        }
    }))
}

// A transfer can outlive a repair made after a failed attempt. Compare the
// playlist selection as well as its page, before allowing that job to retry.
pub(crate) fn current_source(
    state: &AppState,
    job: &crate::state::DownloadJob,
) -> Result<bool, String> {
    let Some(link) = read_link(&state.db().connection(), &job.id)? else {
        return Ok(false);
    };
    let part = crate::commands::post_selection(
        crate::instagram::media(&link.url),
        link.part,
        link.video_id.as_deref(),
    )?;
    let page = job.webpage_url.as_deref().unwrap_or(&job.url);
    let html5 = link
        .video_id
        .as_deref()
        .is_some_and(crate::media::html5::is_key);
    if link.kind != job.target.as_str()
        || stable_url(page)? != link.url
        || (!html5 && part != job.playlist_items)
        || link
            .video_id
            .as_deref()
            .is_some_and(|expected| job.video_id.as_deref() != Some(expected))
    {
        return Err("La source a changé. Relancez la copie depuis la fiche corrigée.".into());
    }
    Ok(true)
}

pub(crate) fn replace_source(
    state: &AppState,
    id: &str,
    raw: &str,
    part: Option<u32>,
    video_id: Option<String>,
) -> Result<SavedLink, String> {
    let mut link = by_id(state, id)?;
    link.url = raw.into();
    link.part = part;
    link.video_id = video_id;
    link = normalize(link)?;
    let key = identity(&link.url, link.part, link.video_id.as_deref());
    let mut conn = state.db().connection();
    let transaction = conn.transaction().map_err(db_err)?;
    let result=transaction.execute("UPDATE saved_links SET url=?1,part=?2,identity=?3,data=?4 WHERE id=?5
            AND NOT EXISTS (SELECT 1 FROM downloads WHERE id=?5 AND status NOT IN ('done','error'))",
        params![link.url,link.part.unwrap_or_default(),key,serde_json::to_string(&link).map_err(db_err)?,id])
        .map_err(|_|"Une autre fiche possède déjà ce lien.".to_owned())?;
    if result != 1 {
        return Err("Terminez ou annulez le transfert avant de modifier le lien.".into());
    }
    // Preserve manual ordering while releasing the previous source in every
    // collection referencing the repaired card.
    transaction
        .execute(
            "UPDATE collection_entries SET page=?2,source_video=?3,part=?4 WHERE media_id=?1",
            params![id, link.url, link.video_id, link.part],
        )
        .map_err(db_err)?;
    transaction.commit().map_err(db_err)?;
    Ok(link)
}

fn forget_source(state: &AppState, id: &str) -> Result<(), String> {
    state.forget_page(id).map_err(db_err)
}

#[tauri::command]
pub fn online_list(state: tauri::State<'_, AppState>) -> Result<Vec<SavedLink>, String> {
    list_links(&state)
}

#[tauri::command]
pub fn online_save(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    link: SavedLink,
    playlist_id: Option<String>,
    attach_id: Option<String>,
) -> Result<SavedLink, String> {
    if let Some(id) = attach_id.as_deref() {
        let found: bool = state
            .db()
            .connection()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM downloads WHERE id=?1 AND status='done' AND kind=?2)
              OR EXISTS(SELECT 1 FROM library_cache WHERE id=?1 AND kind=?2)",
                params![id, link.kind],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if !found {
            return Err("Copie locale introuvable.".into());
        }
    }
    if let Some(id) = playlist_id.as_deref() {
        if !state
            .playlists()
            .map_err(db_err)?
            .iter()
            .any(|l| l.id == id)
        {
            return Err("Playlist introuvable.".into());
        }
    }
    let link = if attach_id.is_none() {
        save_link(&state, link)?
    } else {
        save_record(&state, link, attach_id.as_deref())?
    };
    if let Some(id) = playlist_id {
        state
            .add_to_playlist(vec![link.id.clone()], &id)
            .map_err(db_err)?;
    }
    let _ = app.emit("kava-library-changed", ());
    Ok(link)
}

#[tauri::command]
pub fn online_replace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    url: String,
    part: Option<u32>,
    video_id: Option<String>,
) -> Result<SavedLink, String> {
    let link = replace_source(&state, &id, &url, part, video_id)?;
    let _ = app.emit("kava-library-changed", ());
    Ok(link)
}

#[tauri::command]
pub fn online_forget(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    forget_source(&state, &id)?;
    let _ = app.emit("kava-library-changed", ());
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestInfo {
    pub kind: String,
    pub protected: bool,
    pub live: bool,
}

// HLS attribute lists can contain commas and '=' inside a quoted NAME or URI.
// Never infer METHOD or the location of a rendition by substring matching.
fn hls_attribute<'a>(attributes: &'a str, name: &str) -> Option<&'a str> {
    let mut quoted = false;
    let mut result = None;
    for item in attributes.split(|ch| {
        if ch == '"' {
            quoted = !quoted;
        }
        ch == ',' && !quoted
    }) {
        let Some((key, value)) = item.split_once('=') else {
            continue;
        };
        if key.trim() != name {
            continue;
        }
        if result.is_some() {
            return None;
        }
        let value = value.trim();
        result = Some(
            value
                .strip_prefix('"')
                .and_then(|value| value.strip_suffix('"'))
                .unwrap_or(value),
        );
    }
    if quoted {
        None
    } else {
        result
    }
}

fn classify_manifest(mime: &str, bytes: &[u8]) -> Result<ManifestInfo, String> {
    let mime = mime.to_ascii_lowercase();
    let input = String::from_utf8_lossy(bytes);
    let body = input.trim_start_matches('\u{feff}').trim_start();
    if body.starts_with("#EXTM3U") {
        let mut protected = false;
        let mut media = false;
        let mut ended = false;
        for line in body.lines().map(str::trim) {
            if let Some(attributes) = line
                .strip_prefix("#EXT-X-KEY:")
                .or_else(|| line.strip_prefix("#EXT-X-SESSION-KEY:"))
            {
                protected |= hls_attribute(attributes, "METHOD") != Some("NONE");
            }
            media |= line.starts_with("#EXTINF:")
                || line.starts_with("#EXT-X-TARGETDURATION:")
                || line.starts_with("#EXT-X-PART:")
                || line.starts_with("#EXT-X-PRELOAD-HINT:");
            ended |= line == "#EXT-X-ENDLIST";
        }
        return Ok(ManifestInfo {
            kind: "hls".into(),
            protected,
            live: media && !ended,
        });
    }
    if body.starts_with('<') && body.contains("<MPD") {
        let lower = body.to_ascii_lowercase();
        let root = lower
            .split_once("<mpd")
            .and_then(|(_, after)| after.split_once('>'))
            .map(|(tag, _)| tag.split_whitespace().collect::<String>())
            .unwrap_or_default();
        return Ok(ManifestInfo {
            kind: "dash".into(),
            protected: lower.contains("contentprotection") || lower.contains("cenc:pssh"),
            live: root.contains("type=\"dynamic\"") || root.contains("type='dynamic'"),
        });
    }
    if mime.contains("mpegurl") || mime.contains("dash+xml") || mime.contains("text/html") {
        return Err("Le serveur n’a pas fourni de manifeste lisible.".into());
    }
    Ok(ManifestInfo {
        kind: "direct".into(),
        protected: false,
        live: false,
    })
}

const MAX_MANIFESTS: usize = 48;
const TOO_MANY: &str = "Ce flux contient trop de variantes pour une vérification complète.";
const UNREADABLE: &str = "La liste des variantes de ce flux est incomplète.";

// Only follow actual child playlists. Never request segments, encryption keys,
// artwork or arbitrary URLs embedded in the comments or media metadata.
fn hls_variants(base: &Url, data: &[u8]) -> Result<Vec<Url>, String> {
    let mut variants = Vec::new();
    let mut next = false;
    for line in std::str::from_utf8(data)
        .map_err(|_| UNREADABLE)?
        .lines()
        .map(str::trim)
    {
        if line.is_empty() {
            continue;
        }
        let uri = if line.starts_with("#EXT-X-STREAM-INF:") {
            if next {
                return Err(UNREADABLE.into());
            }
            next = true;
            continue;
        } else if let Some(attributes) = line.strip_prefix("#EXT-X-MEDIA:") {
            if !matches!(hls_attribute(attributes, "TYPE"), Some("AUDIO" | "VIDEO")) {
                continue;
            }
            // A muxed rendition without its own URI uses the selected stream.
            let Some(uri) = hls_attribute(attributes, "URI") else {
                continue;
            };
            uri
        } else if let Some(attributes) = line.strip_prefix("#EXT-X-I-FRAME-STREAM-INF:") {
            hls_attribute(attributes, "URI").ok_or(UNREADABLE)?
        } else if next && !line.starts_with('#') {
            next = false;
            line
        } else {
            continue;
        };
        if uri.is_empty() || uri.len() > 8192 || uri.contains("{$") {
            return Err(UNREADABLE.into());
        }
        let mut resolved = base.join(uri).map_err(|_| UNREADABLE)?;
        resolved.set_fragment(None);
        if &resolved == base {
            return Err(UNREADABLE.into());
        }
        if !variants.contains(&resolved) {
            if variants.len() >= MAX_MANIFESTS {
                return Err(TOO_MANY.into());
            }
            variants.push(web_url(resolved.as_str())?);
        }
    }
    if next {
        return Err(UNREADABLE.into());
    }
    Ok(variants)
}

/// Re-resolve every redirect and pin the validated destination for the request.
pub(crate) async fn public_client(url: &Url) -> Result<reqwest::Client, String> {
    let url = web_url(url.as_str())?;
    let host = url.host_str().ok_or("Adresse incomplète.")?;
    let port = url.port_or_known_default().ok_or("Port inconnu.")?;
    let addresses = tokio::time::timeout(
        Duration::from_secs(7),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "Le serveur ne répond pas.")?
    .map_err(|_| "Serveur introuvable.")?
    .collect::<Vec<_>>();
    if addresses.is_empty()
        || (!local_fixture(&url) && !addresses.iter().all(|a| public_ip(a.ip())))
    {
        return Err("Le média doit être accessible depuis une adresse Web publique.".into());
    }
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(20))
        .resolve_to_addrs(host, &addresses)
        .build()
        .map_err(|_| "Connexion au média impossible.".into())
}

async fn inspect_one(
    mut url: Url,
    remaining: &mut usize,
) -> Result<(ManifestInfo, Vec<Url>), String> {
    const MAX_BYTES: usize = 2 * 1024 * 1024;
    for _ in 0..5 {
        let mut response = public_client(&url)
            .await?
            .get(url.clone())
            .header("Range", "bytes=0-2097151")
            .send()
            .await
            .map_err(|_| "Lecture du manifeste impossible.")?;
        if response.status().is_redirection() {
            url = web_url(
                url.join(
                    response
                        .headers()
                        .get("location")
                        .and_then(|l| l.to_str().ok())
                        .ok_or("Redirection invalide.")?,
                )
                .map_err(|_| "Redirection invalide.")?
                .as_str(),
            )?;
            continue;
        }
        if !response.status().is_success() {
            return Err("Le serveur a refusé la lecture. Réanalysez la page.".into());
        }
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut data = Vec::new();
        while let Some(bytes) = response.chunk().await.map_err(|_| "Manifeste incomplet.")? {
            if data.len() + bytes.len() > MAX_BYTES {
                return Err("Manifeste trop volumineux.".into());
            }
            *remaining = remaining.checked_sub(bytes.len()).ok_or(TOO_MANY)?;
            data.extend_from_slice(&bytes);
            if data.len() >= 64
                && !data.starts_with(b"#EXTM3U")
                && !data.starts_with(b"\xef\xbb\xbf")
                && !data.starts_with(b"<")
                && !mime.contains("mpegurl")
                && !mime.contains("dash+xml")
            {
                break;
            }
        }
        let info = classify_manifest(&mime, &data)?;
        if info.kind != "direct" && response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            let size = response
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(|range| range.rsplit_once('/'))
                .and_then(|(_, size)| size.parse::<usize>().ok());
            if size != Some(data.len()) {
                return Err("Le manifeste n’a été reçu qu’en partie.".into());
            }
        }
        let children = if info.kind == "hls" && !info.protected && !info.live {
            hls_variants(&url, &data)?
        } else {
            vec![]
        };
        return Ok((info, children));
    }
    Err("Trop de redirections du média.".into())
}

async fn inspect_variants(
    mut root: Url,
    mut initial: Option<(ManifestInfo, Vec<Url>)>,
) -> Result<ManifestInfo, String> {
    use std::collections::{HashSet, VecDeque};
    root.set_fragment(None);
    let mut seen = HashSet::from([root.clone()]);
    let mut pending = VecDeque::from([(root, 0)]);
    let mut leaf = false;
    let mut live = false;
    let mut remaining = 6 * 1024 * 1024;
    while let Some((url, depth)) = pending.pop_front() {
        let (info, variants) = match initial.take() {
            Some(value) => value,
            None => inspect_one(url, &mut remaining).await?,
        };
        if info.kind != "hls" {
            return if depth == 0 {
                Ok(info)
            } else {
                Err(UNREADABLE.into())
            };
        }
        // A live first rendition must not conceal a protected second one.
        if info.protected {
            return Ok(info);
        }
        live |= info.live;
        if variants.is_empty() {
            leaf = true;
        }
        for child in variants {
            if seen.insert(child.clone()) {
                if seen.len() > MAX_MANIFESTS || depth >= 4 {
                    return Err(TOO_MANY.into());
                }
                pending.push_back((child, depth + 1));
            }
        }
    }
    if !leaf {
        return Err(UNREADABLE.into());
    }
    Ok(ManifestInfo {
        kind: "hls".into(),
        protected: false,
        live,
    })
}

async fn inspect_loaded(root: Url, kind: &str, data: &[u8]) -> Result<ManifestInfo, String> {
    let info = classify_manifest(kind, data)?;
    if info.kind != "hls" || info.protected {
        return Ok(info);
    }
    let children = hls_variants(&root, data)?;
    if children.is_empty() {
        return Ok(info);
    }
    tokio::time::timeout(
        Duration::from_secs(30),
        inspect_variants(root, Some((info, children))),
    )
    .await
    .map_err(|_| "La vérification du flux a pris trop de temps.")?
}

pub async fn inspect_manifest(raw: &str) -> Result<ManifestInfo, String> {
    tokio::time::timeout(
        Duration::from_secs(30),
        inspect_variants(web_url(raw)?, None),
    )
    .await
    .map_err(|_| "La vérification du flux a pris trop de temps.")?
}

pub(crate) async fn check_offline_manifest(raw: &str) -> Result<(), String> {
    let direct_manifest = Url::parse(raw).ok().is_some_and(|url| {
        let path = url.path().to_ascii_lowercase();
        path.ends_with(".m3u8") || path.ends_with(".mpd")
    });
    if !direct_manifest {
        return Ok(());
    }
    let info = inspect_manifest(raw).await?;
    if info.protected {
        return Err("Ce flux est protégé. Ouvrez la plateforme d’origine.".into());
    }
    if info.live {
        return Err(
            "Ce direct peut être lu en ligne. Attendez une version à la demande pour la conserver."
                .into(),
        );
    }
    if info.kind == "direct" {
        return Err(UNREADABLE.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn online_inspect(url: String) -> Result<ManifestInfo, String> {
    inspect_manifest(&url).await
}

pub(crate) fn overlay(
    state: &AppState,
    items: &mut Vec<crate::commands::LibraryItem>,
) -> Result<(), String> {
    use std::collections::HashMap;
    let mut links: HashMap<_, _> = list_links(state)?
        .into_iter()
        .map(|l| (l.id.clone(), l))
        .collect();
    let mut memberships = HashMap::new();
    let (mut absent, mut parts) = (std::collections::HashSet::new(), HashMap::new());
    {
        let conn = state.db().connection();
        let mut refs=conn.prepare("SELECT media_id,page,source_video,part FROM collection_entries WHERE media_id IS NOT NULL").map_err(db_err)?;
        for row in refs
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<u32>>(3)?,
                    ),
                ))
            })
            .map_err(db_err)?
        {
            let (id, values) = row.map_err(db_err)?;
            memberships.insert(id, values);
        }
        let mut stmt = conn
            .prepare("SELECT id FROM missing_media")
            .map_err(db_err)?;
        for id in stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_err)?
        {
            absent.insert(id.map_err(db_err)?);
        }
        let mut stmt=conn.prepare("SELECT id,playlist_items FROM downloads WHERE status='done' AND playlist_total IS NULL AND playlist_items IS NOT NULL").map_err(db_err)?;
        for pair in stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(db_err)?
        {
            let (id, part) = pair.map_err(db_err)?;
            if let Ok(n) = part.parse::<u32>() {
                parts.insert(id, n);
            }
        }
    }
    for item in items.iter_mut() {
        item.missing = absent.contains(&item.id);
        item.part = parts.remove(&item.id);
        if let Some((url, source, part)) = memberships.remove(&item.id) {
            if url.is_some() {
                item.webpage_url = url;
            }
            if source.is_some() {
                item.video_id = source;
            }
            item.part = part;
        }
        if let Some(link) = links.remove(&item.id) {
            item.saved_link = true;
            item.webpage_url = Some(link.url);
            item.part = link.part;
            item.video_id = link.video_id.or(item.video_id.take());
            item.title = link.title;
            if !link.uploader.is_empty() {
                item.uploader = link.uploader;
            }
            if item.artwork_path.is_none() {
                item.artwork_path = link.artwork_path;
            }
            item.created_at = link.created_at;
        }
    }
    if !links.is_empty() {
        let mut memberships = HashMap::new();
        for list in state.playlists().map_err(db_err)? {
            for id in list.item_ids {
                if links.contains_key(&id) {
                    memberships
                        .entry(id)
                        .or_insert_with(|| (list.id.clone(), list.name.clone()));
                }
            }
        }
        for link in links.into_values() {
            let (playlist_id, playlist_name) = memberships.remove(&link.id).unzip();
            let stream_page = !absent.contains(&link.id)
                && crate::nearby::stream_page(&link.url, link.part, link.video_id.as_deref())
                    .is_some();
            items.push(crate::commands::LibraryItem {
                stream_page,
                id: link.id,
                video_id: link.video_id,
                saved_link: true,
                part: link.part,
                missing: false,
                source: crate::media::normalize_source(&link.url).to_owned(),
                source_label: None,
                kind: link.kind,
                title: link.title,
                uploader: link.uploader,
                license_label: None,
                path: String::new(),
                artwork_path: link.artwork_path,
                webpage_url: Some(link.url),
                duration_sec: link.duration_sec,
                size_bytes: None,
                created_at: link.created_at,
                playlist_id,
                playlist_name,
                folder_id: None,
                folder_name: None,
                folder_path: None,
                folder_kind: None,
            })
        }
    }
    crate::organizer::overlay(state, items)
}

#[tauri::command]
pub async fn online_offline(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    playlist_id: Option<String>,
    folder_id: Option<String>,
) -> Result<crate::commands::EnqueueDownloadResponse, String> {
    let link = offline_source(&state, &id)?;
    check_offline_manifest(&link.url).await?;
    let job = queue_offline(&state, &link, playlist_id, folder_id)?;
    Ok(crate::commands::announce_download(&app, job))
}

fn offline_source(state: &AppState, id: &str) -> Result<SavedLink, String> {
    let link = by_id(state, id)?;
    if available_link_id(
        state,
        &link.url,
        &link.kind,
        link.part,
        link.video_id.as_deref(),
    )?
    .as_deref()
        != Some(id)
    {
        return Err("Une copie ou un transfert existe déjà. Consultez la file.".into());
    }
    Ok(link)
}

fn queue_offline(
    state: &AppState,
    link: &SavedLink,
    playlist_id: Option<String>,
    folder_id: Option<String>,
) -> Result<crate::state::DownloadJob, String> {
    use crate::{
        commands::{EnqueueDownloadMeta, EnqueueDownloadPayload},
        state::{AudioFormat, TargetKind, VideoFormat},
    };
    let audio = link.kind == "audio";
    let payload = EnqueueDownloadPayload {
        source: Some(crate::media::normalize_source(&link.url).to_owned()),
        url: link.url.clone(),
        target: TargetKind::from_str(&link.kind),
        audio_fmt: audio.then_some(AudioFormat::Mp3),
        video_fmt: (!audio).then_some(VideoFormat::Mp4),
        format_id: None,
        playlist: None,
        playlist_id,
        folder_id,
        meta: Some(EnqueueDownloadMeta {
            video_id: link.video_id.clone(),
            title: Some(link.title.clone()),
            uploader: Some(link.uploader.clone()),
            duration_sec: link.duration_sec,
            thumb_url: link.artwork_path.clone(),
            license_label: None,
        }),
    };
    crate::commands::queue_download(state, payload, link.part, Some(link))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::Database,
        state::{AppState, DownloadJob, JobState, PlaylistEdit, Source, TargetKind},
    };

    fn sample(part: u32) -> SavedLink {
        SavedLink {
            url: "https://example.org/post/5?utm_source=feed#t=2".into(),
            kind: "video".into(),
            title: "Atelier".into(),
            part: Some(part),
            ..Default::default()
        }
    }

    #[test]
    fn references_survive_restart_keep_parts_and_dont_store_temporary_urls() {
        let dir = tempfile::tempdir().unwrap();
        let open = || AppState::from_database(Database::open_in(dir.path()).unwrap());
        let state = open();
        for bad in [
            "blob:https://example.org/id",
            "file:///C:/test",
            "https://user@example.org/",
            "https://localhost/test",
            "http://127.1/1",
            "http://[::1]/test",
            "https://media.example.org/a?X-Amz-Signature=secret",
            "https://media.example.org/a?access_token=temp",
            "https://a.googlevideo.com/videoplayback?id=1",
        ] {
            assert!(
                save_link(
                    &state,
                    SavedLink {
                        url: bad.into(),
                        ..sample(1)
                    }
                )
                .is_err(),
                "{bad}"
            );
        }
        let a = save_link(&state, sample(1)).unwrap();
        assert_eq!(a.url, "https://example.org/post/5");
        let other = save_link(
            &state,
            SavedLink {
                title: "Nouveau titre".into(),
                url: a.url.clone(),
                ..sample(1)
            },
        )
        .unwrap();
        assert_eq!(a.id, other.id);
        assert_eq!(a.title, other.title);
        let b = save_link(&state, sample(2)).unwrap();
        let audio = save_link(
            &state,
            SavedLink {
                kind: "audio".into(),
                ..sample(1)
            },
        )
        .unwrap();
        assert_ne!(a.id, b.id);
        assert_ne!(audio.id, a.id);
        state.set_favorite(&a.id, true).unwrap();
        let list = |name: &str| {
            state
                .edit_playlist(PlaylistEdit::Create {
                    name: name.into(),
                    ids: vec![],
                })
                .unwrap()
                .0
                .id
        };
        let first = list("Voyage");
        let second = list("Dimanche");
        for id in [&first, &second] {
            state
                .add_to_playlist(vec![a.id.clone(), b.id.clone(), a.id.clone()], id)
                .unwrap();
        }
        state.sync_library_cache(&[], &[a.id.clone()]).unwrap();
        drop(state);
        let state = open();
        assert_eq!(list_links(&state).unwrap().len(), 3);
        assert_eq!(state.favorites().unwrap(), [a.id.clone()]);
        for p in state.playlists().unwrap() {
            assert_eq!(p.item_ids, [a.id.clone(), b.id.clone()]);
        }
        let repaired = replace_source(
            &state,
            &a.id,
            "https://example.org/new",
            None,
            Some("b".to_owned()),
        )
        .unwrap();
        assert_eq!(repaired.id, a.id);
        assert_eq!(repaired.title, a.title);
        assert_eq!(repaired.url, "https://example.org/new");
        assert!(replace_source(&state, &a.id, &b.url, b.part, None).is_err());
        assert!(forget_source(&state, &a.id).is_err());
    }

    // Hold the second request after the same snapshot read as a remote
    // manifest check. No HTTP or scheduling assumptions are involved.
    fn during_manifest_check(
        state: &AppState,
        id: &str,
        change: impl FnOnce(),
    ) -> Result<DownloadJob, String> {
        std::thread::scope(|scope| {
            let (ready, prepared) = std::sync::mpsc::sync_channel(0);
            let (resume, wait) = std::sync::mpsc::sync_channel(0);
            let pending = scope.spawn(move || {
                let link = offline_source(state, id)?;
                ready.send(()).unwrap();
                wait.recv().unwrap();
                queue_offline(state, &link, None, None)
            });
            prepared.recv().unwrap();
            change();
            resume.send(()).unwrap();
            pending.join().unwrap()
        })
    }

    fn manifest_card(state: &AppState) -> SavedLink {
        save_link(
            state,
            SavedLink {
                url: "https://example.org/concert/master.m3u8".into(),
                video_id: Some("concert".into()),
                part: None,
                ..sample(1)
            },
        )
        .unwrap()
    }

    #[test]
    fn offline_race_second_request_cannot_escape_to_a_new_id() {
        let state = AppState::from_database(Database::memory().unwrap());
        let card = manifest_card(&state);
        let result = during_manifest_check(&state, &card.id, || {
            let job = queue_offline(&state, &card, None, None).unwrap();
            assert_eq!(job.id, card.id);
        });
        assert!(result.is_err(), "unexpected second transfer: {result:?}");
        assert_eq!(state.queue_snapshot().len(), 1);
        assert_eq!(state.db().list_downloads().unwrap().len(), 1);

        // A separate, explicitly chosen format still creates its own version.
        let other = crate::commands::queue_download(
            &state,
            crate::commands::EnqueueDownloadPayload {
                url: card.url.clone(),
                source: None,
                target: TargetKind::Video,
                audio_fmt: None,
                video_fmt: Some(crate::state::VideoFormat::Mp4),
                format_id: Some("other".into()),
                meta: None,
                playlist: None,
                playlist_id: None,
                folder_id: None,
            },
            None,
            None,
        )
        .unwrap();
        assert_ne!(other.id, card.id);
        assert_eq!(other.fmt.as_deref(), Some("other"));
        assert_eq!(state.queue_snapshot().len(), 2);
    }

    #[test]
    fn offline_race_local_copy_cannot_be_duplicated_while_checking_a_manifest() {
        let state = AppState::from_database(Database::memory().unwrap());
        let card = manifest_card(&state);
        let result = during_manifest_check(&state, &card.id, || {
            state.db().connection().execute(
                "INSERT INTO library_cache(id,source,kind,title,uploader,path,created_at,updated_at)
                 VALUES(?1,'unknown','video','concert','','C:/test/arrival.mp4','2026','2026')",
                [&card.id],
            ).unwrap();
        });
        assert!(result.is_err(), "unexpected second copy: {result:?}");
        assert!(state.queue_snapshot().is_empty());
        assert!(state.db().list_downloads().unwrap().is_empty());
        assert_eq!(state.cached_library_items().unwrap()[0].id, card.id);
    }

    #[test]
    fn offline_race_stale_retry_keeps_the_previous_failure_and_destination() {
        let state = AppState::from_database(Database::memory().unwrap());
        let old = manifest_card(&state);
        let mut failed = DownloadJob::new(
            old.id.clone(),
            old.url.clone(),
            Source::Unknown,
            TargetKind::Video,
        );
        failed.state = JobState::Error;
        failed.playlist_id = Some("original".into());
        failed.video_id = old.video_id.clone();
        state.enqueue_job(failed).unwrap();
        let result = during_manifest_check(&state, &old.id, || {
            replace_source(&state, &old.id, &old.url, None, Some("replacement".into())).unwrap();
        });
        assert_eq!(result.unwrap_err(), "SOURCE_CHANGED");
        assert_eq!(state.queue_snapshot().len(), 1);
        assert!(matches!(state.job_state(&old.id), Some(JobState::Error)));
        let preserved: (String, String) = state
            .db()
            .connection()
            .query_row(
                "SELECT d.video_id, t.playlist_id FROM downloads d
             JOIN transfer_destinations t ON t.id=d.id WHERE d.id=?1 AND d.status='error'",
                [&old.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(preserved, ("concert".into(), "original".into()));
        let new = offline_source(&state, &old.id).unwrap();
        let job = queue_offline(&state, &new, None, None).unwrap();
        assert_eq!(job.id, old.id);
        assert_eq!(job.video_id.as_deref(), Some("replacement"));
        assert_eq!(state.queue_snapshot().len(), 1);
    }

    #[test]
    fn offline_race_repaired_or_removed_source_is_never_queued() {
        for change in ["url", "part", "video", "removed", "replaced"] {
            let state = AppState::from_database(Database::memory().unwrap());
            let old = manifest_card(&state);
            let result = during_manifest_check(&state, &old.id, || {
                let (url, part, video) = match change {
                    "url" => ("https://example.org/new.mpd", None, old.video_id.clone()),
                    "part" => (old.url.as_str(), Some(2), old.video_id.clone()),
                    "video" => (old.url.as_str(), None, Some("new".into())),
                    _ => {
                        state
                            .remove_library_media(&[old.id.clone()].into(), &[], &[])
                            .unwrap();
                        if change == "replaced" {
                            assert_ne!(manifest_card(&state).id, old.id);
                        }
                        return;
                    }
                };
                replace_source(&state, &old.id, url, part, video).unwrap();
            });
            assert_eq!(result.unwrap_err(), "SOURCE_CHANGED", "{change}");
            assert!(state.queue_snapshot().is_empty());
            assert!(state.db().list_downloads().unwrap().is_empty());
            if change != "removed" {
                let now = list_links(&state).unwrap().pop().unwrap();
                let job = queue_offline(&state, &now, None, None).unwrap();
                assert_eq!(job.id, now.id);
                assert_eq!(job.url, now.url);
                assert_eq!(job.video_id, now.video_id);
            }
        }
    }

    #[test]
    fn offline_upgrade_reuses_its_card_once_and_cannot_overwrite_a_file() {
        let state = AppState::from_database(Database::memory().unwrap());
        let a = save_link(&state, sample(2)).unwrap();
        let matching = || available_link_id(&state, &a.url, "video", Some(2), None).unwrap();
        assert_eq!(matching(), Some(a.id.clone()));
        assert_eq!(
            available_link_id(&state, &a.url, "audio", Some(2), None).unwrap(),
            None
        );
        assert_eq!(
            available_link_id(&state, &a.url, "video", Some(1), None).unwrap(),
            None
        );
        let mut job = DownloadJob::new(
            a.id.clone(),
            a.url.clone(),
            Source::Unknown,
            TargetKind::Video,
        );
        job.playlist_items = Some("2".into());
        state.enqueue_job(job.clone()).unwrap();
        assert!(state.enqueue_job(job.clone()).is_err());
        assert_eq!(matching(), None);
        job.state = JobState::Done;
        job.path = Some("D:/medias/test.mp4".into());
        state.db().upsert_download(&job).unwrap();
        assert_eq!(matching(), None);
        forget_source(&state, &a.id).unwrap();
        assert!(list_links(&state).unwrap().is_empty());
        assert!(crate::organizer::all_details(&state)
            .unwrap()
            .get(&a.id)
            .is_some_and(|d| d.hide_source));
        assert_eq!(state.library_items().unwrap().len(), 1);
        assert_eq!(state.get_job(&a.id).unwrap().url, "");
    }

    #[test]
    fn private_addresses_do_not_become_library_records() {
        for value in [
            "/%74oken/session-secret/clip.mp4",
            "/user?AWSAccessKeyId=secret",
            "/track.mp3?apiKey=secret",
            "/clip.mp4?hdntl=secret",
            "/clip.mp4?access-token=secret",
            "/clip.mp4?x=eyJmYWtl.payload.text",
            "/session/secret/clip.mp4",
            "/clip.mp4?download_key=secret",
            "/clip.mp4?X-GOOG-Credential=secret",
        ] {
            assert!(stable_url(&format!("https://studio.example{value}")).is_err());
        }
        assert_eq!(
            stable_url("https://studio.example/concert?part=2&utm_source=test").unwrap(),
            "https://studio.example/concert?part=2"
        );
    }

    #[test]
    fn hls_only_inspects_public_playlists_and_bounds_variant_discovery() {
        let base = Url::parse("https://studio.example/cours/master.m3u8").unwrap();
        let manifest = br#"#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="one",NAME="Voix, en studio",URI="../fr,CA/list.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="two",NAME="Audio"
#EXT-X-MEDIA:TYPE=SUBTITLES,URI="subtitles"
#EXT-X-MAP:URI="init.mp4"
#EXT-X-STREAM-INF:BANDWIDTH=300000,AUDIO="one"
video.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=300000,AUDIO="two"
video.m3u8
#EXTINF:2,
chunk.ts
"#;
        let variants = hls_variants(&base, manifest).unwrap();
        assert_eq!(variants.len(), 2);
        assert_eq!(
            variants[0].as_str(),
            "https://studio.example/fr,CA/list.m3u8"
        );
        assert_eq!(
            variants[1].as_str(),
            "https://studio.example/cours/video.m3u8"
        );
        for forbidden in [
            b"#EXT-X-STREAM-INF:BANDWIDTH=2\nfile:///secret".as_slice(),
            b"#EXT-X-STREAM-INF:BANDWIDTH=2\nhttp://192.168.1.9/video",
            b"#EXT-X-STREAM-INF:BANDWIDTH=2\nmaster.m3u8",
            b"#EXT-X-STREAM-INF:BANDWIDTH=2\n",
            b"#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://u:pw@studio.example/stream",
        ] {
            assert!(hls_variants(&base, forbidden).is_err());
        }
        let many = (0..=MAX_MANIFESTS)
            .map(|n| format!("#EXT-X-STREAM-INF:BANDWIDTH=2\n{n}.m3u8\n"))
            .collect::<String>();
        assert_eq!(hls_variants(&base, many.as_bytes()).unwrap_err(), TOO_MANY);
    }

    #[test]
    fn manifests_distinguish_vod_live_and_protected_content() {
        let direct = classify_manifest("video/mp4", b"").unwrap();
        assert_eq!(direct.kind, "direct");
        let vod = classify_manifest(
            "application/vnd.apple.mpegurl",
            b"#EXTM3U\n#EXTINF:5,\npart.ts\n#EXT-X-ENDLIST\n",
        )
        .unwrap();
        assert!(!vod.live && !vod.protected);
        assert!(
            classify_manifest("", b"#EXTM3U\n#EXTINF:5,\nlive.ts")
                .unwrap()
                .live
        );
        assert!(
            classify_manifest(
                "",
                b"#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"...\"\n#EXTINF:2,\na.ts"
            )
            .unwrap()
            .protected
        );
        assert!(
            classify_manifest(
                "",
                b"#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"key?METHOD=NONE\"\n#EXTINF:2,\na.ts"
            )
            .unwrap()
            .protected
        );
        assert!(
            classify_manifest("", b"#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI=\"part.m4s\"")
                .unwrap()
                .live
        );
        assert!(
            !classify_manifest(
                "",
                b"#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:2,\na.ts\n#EXT-X-ENDLIST"
            )
            .unwrap()
            .protected
        );
        let dash = classify_manifest("application/dash+xml", br#"<MPD type="dynamic"><Period><AdaptationSet><ContentProtection schemeIdUri="urn:uuid:"/></AdaptationSet></Period></MPD>"#).unwrap();
        assert_eq!(dash.kind, "dash");
        assert!(dash.live && dash.protected);
        assert!(classify_manifest("application/dash+xml", b"<html>Forbidden</html>").is_err());
    }
}
