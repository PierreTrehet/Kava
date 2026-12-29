//! Versioned local HTTPS API. Only invitations and their confirmations are
//! unauthenticated. Credentials are accepted in a header, never in a URL.
use super::{
    cast,
    catalog::{self, Projection},
    identity, incoming, phone,
    protocol::*,
    registry::*,
};
use crate::state::AppState;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming as Body},
    header::{AUTHORIZATION, CONTENT_TYPE, COOKIE, IF_NONE_MATCH, IF_RANGE, ORIGIN, RANGE},
    server::conn::http1,
    service::service_fn,
    HeaderMap, Method, Request, Response,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use parking_lot::Mutex;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    convert::Infallible,
    net::{IpAddr, Ipv4Addr},
    sync::Arc,
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    net::TcpListener,
    sync::{watch, Semaphore},
    time::timeout,
};

pub(super) struct Service {
    pub state: AppState,
    pub root: std::path::PathBuf,
    pub app: Option<tauri::AppHandle>,
    pub invitation: Mutex<Option<Invitation>>,
    pub last_seen: Mutex<HashMap<String, u64>>,
    pub projections: Mutex<HashMap<String, Arc<Projection>>>,
    pub uploads: tokio::sync::Mutex<()>,
    pub active_item: Mutex<Option<String>>,
    pub order_label: Mutex<String>,
    jobs: Semaphore,
    pictures: Semaphore,
}

impl Service {
    pub fn new(
        state: AppState,
        app: Option<tauri::AppHandle>,
        root: std::path::PathBuf,
    ) -> Arc<Self> {
        Arc::new(Self {
            state,
            root,
            app,
            invitation: Mutex::new(None),
            last_seen: Mutex::new(HashMap::new()),
            projections: Mutex::new(HashMap::new()),
            uploads: tokio::sync::Mutex::new(()),
            active_item: Mutex::new(None),
            order_label: Mutex::new("Ordre PC conservé".into()),
            jobs: Semaphore::new(3),
            pictures: Semaphore::new(2),
        })
    }

    pub fn notify(&self) {
        if let Some(app) = &self.app {
            let _ = app.emit("kava-nearby-changed", ());
        }
    }

    pub fn library_changed(&self) {
        if let Some(app) = &self.app {
            let _ = app.emit("kava-library-changed", ());
        }
    }

    fn projection(&self, peer: &str, revision: i64) -> HttpResult<Arc<Projection>> {
        self.projections
            .lock()
            .get(peer)
            .filter(|p| p.revision == revision)
            .cloned()
            .ok_or(409)
    }
}

pub(super) struct Listening {
    pub service: Arc<Service>,
    pub cast: Arc<cast::Hub>,
    pub phones: Arc<phone::Hub>,
    pub address: Ipv4Addr,
    pub port: u16,
    pub pin: String,
    pub advertisement: Option<identity::Advertisement>,
    stop: watch::Sender<()>,
}

impl Listening {
    pub fn endpoint(&self) -> String {
        let host = if self.address.is_loopback() {
            Ipv4Addr::new(10, 0, 2, 2)
        } else {
            self.address
        };
        format!("{host}:{}", self.port)
    }
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.cast.shutdown();
        self.phones.shutdown();
        let _ = self.stop.send(());
    }
}

pub(super) async fn listen(
    service: Arc<Service>,
    ip: Ipv4Addr,
    identity: identity::Identity,
) -> Result<Listening, String> {
    listen_at(service, ip, identity, None).await
}

// A phone can reconnect without mDNS if we reuse the last actual port,
// including when the default port was occupied on the original pairing.
async fn bind(ip: Ipv4Addr, previous: Option<u16>) -> Result<TcpListener, String> {
    let default = if ip.is_loopback() { 0 } else { 48751 };
    if let Some(port) = previous.filter(|p| *p >= 1024 && *p != default) {
        if let Ok(tcp) = TcpListener::bind((ip, port)).await {
            return Ok(tcp);
        }
    }
    match TcpListener::bind((ip, default)).await {
        Ok(listener) => Ok(listener),
        Err(_) => TcpListener::bind((ip, 0))
            .await
            .map_err(|_| "link.connectionFailed".to_string()),
    }
}

pub(super) async fn listen_at(
    service: Arc<Service>,
    ip: Ipv4Addr,
    identity: identity::Identity,
    previous: Option<u16>,
) -> Result<Listening, String> {
    let tcp = bind(ip, previous).await?;
    let port = tcp
        .local_addr()
        .map_err(|_| "link.connectionFailed")?
        .port();
    let advertisement = identity::Advertisement::start(ip, port);
    let (stop, mut canceled) = watch::channel(());
    let cast = cast::Hub::new(ip);
    let phones = Arc::new(phone::Hub::new(&service.root));
    let live = Listening {
        service: service.clone(),
        cast: cast.clone(),
        phones: phones.clone(),
        address: ip,
        port,
        pin: identity.fingerprint,
        advertisement,
        stop,
    };
    // Do this only after successful binding, before the first request.
    // Existing phones keep their credentials. QR codes and in-flight
    // projections are specific to the endpoint on which they were granted.
    service.invitation.lock().take();
    service.last_seen.lock().clear();
    service.projections.lock().clear();
    tokio::spawn(async move {
        let slots = Arc::new(Semaphore::new(32));
        let mut sweep = tokio::time::interval(Duration::from_secs(5));
        loop {
            let connection = tokio::select! {
                biased;
                _ = canceled.changed() => break,
                _ = sweep.tick() => { phones.cleanup(); continue; },
                result = tcp.accept() => result,
            };
            let Ok((socket, remote)) = connection else {
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            };
            let IpAddr::V4(client) = remote.ip() else {
                continue;
            };
            if !(is_private(client) || (ip.is_loopback() && client.is_loopback())) {
                continue;
            }
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let acceptor = identity.tls.clone();
            let service = service.clone();
            let cast = cast.clone();
            let phones = phones.clone();
            let mut cancel = canceled.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let session = async move {
                    let _ = socket.set_nodelay(true);
                    let Ok(Ok(stream)) =
                        timeout(Duration::from_secs(5), acceptor.accept(socket)).await
                    else {
                        return;
                    };
                    let reply = service_fn(move |request| {
                        let service = service.clone();
                        let cast = cast.clone();
                        let phones = phones.clone();
                        async move {
                            let result = route(service, cast, phones, client, request)
                                .await
                                .unwrap_or_else(failure);
                            Ok::<_, Infallible>(result)
                        }
                    });
                    let _ = http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(15))
                        .max_buf_size(32 * 1024)
                        .serve_connection(TokioIo::new(stream), reply)
                        .await;
                };
                tokio::select! { _ = cancel.changed() => (), _ = session => () }
            });
        }
    });
    Ok(live)
}

type Reply = Response<Full<Bytes>>;

fn response(code: u16, mime: &'static str, data: impl Into<Bytes>) -> Reply {
    Response::builder()
        .status(code)
        .header(CONTENT_TYPE, mime)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Full::new(data.into()))
        .expect("static response headers")
}

fn failure(status: u16) -> Reply {
    // Do not echo the request, errors from FFmpeg, a path, or authentication details.
    response(status, "application/json", "{}")
}

fn ok(value: Value) -> HttpResult<Reply> {
    Ok(response(
        200,
        "application/json",
        serde_json::to_vec(&value).map_err(|_| 500u16)?,
    ))
}

fn header<'a>(
    headers: &'a HeaderMap,
    key: impl hyper::header::AsHeaderName,
) -> HttpResult<&'a str> {
    headers.get(key).and_then(|h| h.to_str().ok()).ok_or(400)
}

pub(super) async fn bytes(body: Body, limit: usize) -> HttpResult<Bytes> {
    timeout(Duration::from_secs(25), Limited::new(body, limit).collect())
        .await
        .map_err(|_| 408u16)?
        .map_err(|_| 413u16)
        .map(|b| b.to_bytes())
}

async fn payload<T: DeserializeOwned>(body: Body, limit: usize) -> HttpResult<T> {
    serde_json::from_slice(&bytes(body, limit).await?).map_err(|_| 400)
}

pub(super) async fn disk<T: Send + 'static>(
    task: impl FnOnce() -> HttpResult<T> + Send + 'static,
) -> HttpResult<T> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| 500u16)?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    status: String,
    count: usize,
}

fn receipt(state: &AppState, peer: &str, note: Receipt) -> HttpResult<()> {
    if !matches!(note.status.as_str(), "accepted" | "received" | "declined") {
        return Err(400);
    }
    change(state, note.status != "accepted", |data| {
        let item = data
            .outbox
            .iter_mut()
            .find(|b| b.id == note.id && b.peer == peer)
            .ok_or("Lot inconnu.")?;
        if note.count > item.ids.len() || (note.count == 0) != (note.status == "declined") {
            return Err("Nombre de titres incorrect.".into());
        }
        let confirmed = (note.count > 0).then_some(note.count);
        if item.status == note.status && item.confirmed == confirmed {
            return Ok(());
        }
        if !item.active()
            || note.status == "received"
                && (item.status != "accepted"
                    || item.confirmed.is_some_and(|selected| note.count > selected))
        {
            return Err("Lot non disponible.".into());
        }
        let message = match note.status.as_str() {
            "accepted" => "link.receiptAccepted",
            "received" => "link.receiptDone",
            _ => "link.receiptDeclined",
        };
        item.status = note.status;
        item.confirmed = confirmed;
        let count = confirmed.unwrap_or(item.ids.len());
        data.record(message, None, Some(count));
        Ok(())
    })
    .map_err(|_| 409)
}

async fn route(
    service: Arc<Service>,
    cast: Arc<cast::Hub>,
    phones: Arc<phone::Hub>,
    client: Ipv4Addr,
    req: Request<Body>,
) -> HttpResult<Reply> {
    let (parts, body) = req.into_parts();
    let headers = &parts.headers;
    if headers.contains_key(ORIGIN)
        || headers.contains_key(COOKIE)
        || parts.uri.query().is_some()
        || parts.uri.authority().is_some()
    {
        return Err(403);
    }
    let path = parts.uri.path().strip_prefix("/v1/").ok_or(404u16)?;
    let method = parts.method;
    if method == Method::POST
        && header(headers, CONTENT_TYPE)?.split(';').next() != Some("application/json")
    {
        return Err(415);
    }
    if method == Method::POST && path == "pair" {
        let request = payload(body, 2048).await?;
        let pending = service
            .invitation
            .lock()
            .as_mut()
            .ok_or(410u16)?
            .request(request, now())?;
        service.notify();
        return ok(json!({"id":pending.id,"name":"Kava PC","comparison":pending.comparison}));
    }
    let secret = header(headers, AUTHORIZATION)
        .map_err(|_| 401u16)?
        .strip_prefix("Bearer ")
        .filter(|s| digest_ok(s))
        .ok_or(401u16)?;
    if method == Method::POST && path == "confirm" {
        let pending = service
            .invitation
            .lock()
            .as_mut()
            .ok_or(410u16)?
            .confirm(secret, now())?;
        let result = json!({"id":pending.id,"name":"Kava PC","remember":pending.remember});
        pair(&service.state, pending).map_err(|_| 409u16)?;
        service.notify();
        return ok(result);
    }
    let (peer, revision) = authorize(&service.state, secret)?;
    service.last_seen.lock().insert(peer.clone(), now());
    let state = service.state.clone();
    let projection = || service.projection(&peer, revision);
    let check_grant = || match authorize(&service.state, secret)? {
        (_, current) if current == revision => Ok(()),
        _ => Err(409u16),
    };
    match (method, path) {
        (Method::GET, "hello") => ok(
            json!({"id":peer,"version":1,"phoneStreaming":1,"artworkCache":1,"webStreaming":1,"time":now()}),
        ),
        (Method::POST, "phone/publish") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let offer: phone::Publication = payload(body, 24 * 1024 * 1024).await?;
            let view = projection().ok();
            let owner = peer.clone();
            disk(move || {
                let feed = offer.prepare(&state, &owner, view.as_deref())?;
                phones.publish(&state, &owner, feed)
            })
            .await?;
            service.notify();
            ok(json!({}))
        }
        (Method::POST, "phone/wait") => {
            let request: phone::Session = payload(body, 256).await?;
            ok(phones.wait(&peer, &request.session).await?)
        }
        (Method::POST, "phone/stop") => {
            let request: phone::Session = payload(body, 256).await?;
            phones.stop(&peer, &request.session)?;
            service.notify();
            ok(json!({}))
        }
        (Method::POST, "phone/fail") => {
            let failure: phone::Failure = payload(body, 256).await?;
            phones.answer(&peer, &failure.session, &failure.request, None)?;
            ok(json!({}))
        }
        (Method::PUT, segment) if segment.starts_with("phone/") => {
            let (span, max) = match header(headers, CONTENT_TYPE)? {
                "application/octet-stream" => (Some(header(headers, "Content-Range")?), CHUNK),
                "image/jpeg" if !headers.contains_key("Content-Range") => {
                    (None, phone::COVER_BYTES)
                }
                _ => return Err(415),
            };
            let (session, request) = segment[6..].split_once('/').ok_or(400u16)?;
            let version = header(headers, IF_RANGE)?;
            let data = bytes(body, max).await?;
            peer_revision(&state, &peer)?;
            phones.answer(&peer, session, request, Some((span, version, data)))?;
            ok(json!({}))
        }
        (Method::POST, "forget") => {
            let _guard = service.uploads.lock().await;
            let pending = read(&state).map_err(|_| 503u16)?.inbox;
            forget(&state, &peer).map_err(|_| 409u16)?;
            cast.revoke(&peer);
            let previous = peer.clone();
            disk(move || {
                phones.forget(&previous);
                Ok(())
            })
            .await?;
            service.last_seen.lock().remove(&peer);
            for batch in pending
                .iter()
                .filter(|batch| batch.peer == peer && batch.active())
            {
                incoming::clear_parts(&service.root, batch);
            }
            service.projections.lock().remove(&peer);
            service.notify();
            ok(json!({}))
        }
        (Method::GET, "catalog") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let id = peer.clone();
            let web = header(headers, "X-Kava-Web-Streaming").ok() == Some("1");
            let since = header(headers, IF_NONE_MATCH).ok().map(str::to_owned);
            let (cache, reply) = disk(move || {
                let (cache, mut catalog) = catalog::build_for(&state, &id, web)?;
                // The "updated" timestamp changes on every poll. Everything
                // else (including grants and pending offers) must invalidate
                // the validator. Still check access and rebuild the projection
                // when the phone needs no data over the wire.
                let stamp = catalog["updated"].take();
                let token = hash(serde_json::to_vec(&catalog).map_err(|_| 500u16)?);
                let etag = format!("\"{token}\"");
                let mut reply = if since.as_deref() == Some(etag.as_str()) {
                    response(304, "application/json", Bytes::new())
                } else {
                    catalog["updated"] = stamp;
                    ok(catalog)?
                };
                reply
                    .headers_mut()
                    .insert("ETag", etag.parse().map_err(|_| 500u16)?);
                Ok((cache, reply))
            })
            .await?;
            // Building the catalogue may have withdrawn a changed Chrome
            // selection. Confirm the new projection itself is still valid.
            let (verified_peer, current) = authorize(&service.state, secret)?;
            if verified_peer != peer || current != cache.revision {
                return Err(409);
            }
            if current != revision {
                service.notify();
            }
            service.projections.lock().insert(peer, Arc::new(cache));
            Ok(reply)
        }
        (Method::POST, "check") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let selected = payload(body, 64 * 1024).await?;
            let view = projection()?;
            let value = disk(move || catalog::check(&state, &view, selected)).await?;
            check_grant()?;
            ok(value)
        }
        (Method::POST, "cast") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let start = payload(body, 1024).await?;
            check_grant()?;
            ok(cast
                .begin(service.clone(), client, projection()?, start)
                .await?)
        }
        (Method::POST, "cast/renew" | "cast/stop") => {
            let control = payload(body, 256).await?;
            cast.control(&service, &peer, client, control, path == "cast/renew")
                .await?;
            ok(json!({}))
        }
        (Method::POST, "sync") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let changes = payload(body, 4 * 1024 * 1024).await?;
            let view = projection()?;
            let _guard = service.uploads.lock().await;
            check_grant()?;
            let owner = service.clone();
            ok(disk(move || super::sync::merge(&owner, &view, changes)).await?)
        }
        (Method::GET, segment) if segment.starts_with("file/") => {
            let id = segment[5..].to_string();
            let view = projection()?;
            let playing = match header(headers, "X-Kava-Mode")? {
                "stream" => true,
                "copy" => false,
                _ => return Err(403),
            };
            let resource = if playing {
                view.playback(&state, &id)?
            } else {
                view.resource(&state, &id)?
            };
            let size = resource.size;
            let version = resource.version.clone();
            let (offset, length) = byte_range(
                header(headers, RANGE)?,
                header(headers, IF_RANGE)?,
                &version,
                size,
            )?;
            let mime = media_mime(&resource.local.kind, &resource.format).ok_or(415u16)?;
            let data = disk(move || {
                let current = if playing {
                    view.playback(&state, &id)?
                } else {
                    view.resource(&state, &id)?
                };
                current.chunk(&state, offset, length)
            })
            .await?;
            check_grant()?;
            let mut reply = response(206, mime, data);
            let headers = reply.headers_mut();
            headers.insert(
                "ETag",
                format!("\"{version}\"").parse().map_err(|_| 500u16)?,
            );
            headers.insert(
                "Accept-Ranges",
                hyper::header::HeaderValue::from_static("bytes"),
            );
            let range = format!("bytes {offset}-{}/{size}", offset + length as u64 - 1);
            headers.insert("Content-Range", range.parse().map_err(|_| 500u16)?);
            Ok(reply)
        }
        (Method::GET, segment) if segment.starts_with("playing/") => {
            let view = projection()?;
            let item = view.playback(&state, &segment[8..])?;
            ok(json!({"version":item.version}))
        }
        (Method::GET, segment) if segment.starts_with("art/") => {
            // Thumbnails have their own bounded queue. Loading the library
            // must not consume the slots needed to refresh the catalogue.
            let _permit = tokio::time::timeout(Duration::from_secs(5), service.pictures.acquire())
                .await
                .map_err(|_| 429u16)?
                .map_err(|_| 503u16)?;
            check_grant()?;
            let view = projection()?;
            let id = &segment[4..];
            let authorized = || {
                view.resource(&state, id)
                    .or_else(|_| view.playback(&state, id))
            };
            let item = authorized()?;
            let picture = item.poster(&state, service.app.as_ref()).await?;
            check_grant()?;
            // A playlist edit need not change the registry revision. A cached
            // picture must still refer to the same currently available file.
            authorized()?;
            if item.size > 0 {
                item.current_file(&state)?;
            }
            let mime = match picture.first() {
                Some(0xff) => "image/jpeg",
                Some(0x89) => "image/png",
                _ => "image/webp",
            };
            Ok(response(200, mime, picture))
        }
        (Method::POST, "receipt") => {
            let note = payload(body, 1024).await?;
            receipt(&state, &peer, note)?;
            service.notify();
            ok(json!({}))
        }
        (Method::POST, "offer") => {
            let _permit = service.jobs.try_acquire().map_err(|_| 429u16)?;
            let proposal = payload(body, 8 * 1024 * 1024).await?;
            check_grant()?;
            let value = disk(move || incoming::propose(&state, &peer, proposal)).await?;
            service.notify();
            ok(value)
        }
        (Method::GET, segment) if segment.starts_with("offer/") => ok(incoming::status(
            &state,
            &service.root,
            &peer,
            &segment[6..],
        )?),
        (Method::POST, segment) if segment.starts_with("cancel/") => {
            let _guard = service.uploads.lock().await;
            let value = incoming::decline(&state, &service.root, &segment[7..], Some(&peer))?;
            service.notify();
            ok(value)
        }
        (Method::PUT, segment) if segment.starts_with("upload/") => {
            let range = header(headers, "Content-Range")?;
            let validator = header(headers, "If-Match")?;
            let data = bytes(body, CHUNK).await?;
            let _guard = service.uploads.lock().await;
            check_grant()?;
            ok(incoming::upload(
                &state,
                &service.root,
                &peer,
                &segment[7..],
                range,
                validator,
                &data,
            )?)
        }
        (Method::POST, segment) if segment.starts_with("finish/") => {
            let _guard = service.uploads.lock().await;
            check_grant()?;
            ok(incoming::finish(&service, &peer, &segment[7..]).await?)
        }
        (Method::POST, segment) if segment.starts_with("complete/") => {
            let _guard = service.uploads.lock().await;
            check_grant()?;
            let worker = service.clone();
            let id = segment[9..].to_owned();
            ok(disk(move || incoming::complete(&worker, &peer, &id)).await?)
        }
        _ => Err(404),
    }
}
#[cfg(test)]
#[path = "stream_tests.rs"]
mod stream_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use reqwest::Client;
    use std::net::{Ipv4Addr, SocketAddr};

    pub(super) fn client(der: &[u8], port: u16) -> Client {
        Client::builder()
            .no_proxy()
            .http1_only()
            .timeout(Duration::from_secs(8))
            .tls_certs_only([reqwest::Certificate::from_der(der).unwrap()])
            .resolve("kava.local", SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
            .build()
            .unwrap()
    }

    #[tokio::test]
    async fn autostart_tries_the_previous_port_and_falls_back_if_busy() {
        let ip = Ipv4Addr::LOCALHOST;
        let first = bind(ip, None).await.unwrap();
        let port = first.local_addr().unwrap().port();
        let other = bind(ip, Some(port)).await.unwrap();
        assert_ne!(other.local_addr().unwrap().port(), port);
        drop(first);
        let recovered = bind(ip, Some(port)).await.unwrap();
        assert_eq!(recovered.local_addr().unwrap().port(), port);
        assert!(
            bind(ip, Some(80))
                .await
                .unwrap()
                .local_addr()
                .unwrap()
                .port()
                >= 1024
        );
    }

    #[test]
    fn a_mobile_queue_and_partial_acknowledgment_survive_reopening_the_database() {
        let root = tempfile::tempdir().unwrap();
        let open = || AppState::from_database(Database::open_in(root.path()).unwrap());
        let secret = "4".repeat(64);
        let peer = fresh_id();
        let edition = |n: u8| crate::online::SavedLink {
            url: format!("https://example.org/lesson/{n}"),
            title: format!("Séance {n}"),
            kind: "video".into(),
            ..Default::default()
        };
        let id = {
            let state = open();
            pair(
                &state,
                Pending {
                    id: peer.clone(),
                    name: "Mobile".into(),
                    remember: true,
                    comparison: String::new(),
                    proof: proof(&secret),
                    approved: true,
                },
            )
            .unwrap();
            let pages = (1..=2)
                .map(|n| crate::online::save_link(&state, edition(n)).unwrap())
                .collect();
            queue_mobile(&state, pages).unwrap()
        };
        let note = |status: &str| Receipt {
            id: id.clone(),
            status: status.into(),
            count: 1,
        };
        {
            let state = open();
            assert_eq!(authorize(&state, &secret).unwrap().0, peer);
            assert_eq!(
                mobile_receipt(&state, &id).unwrap(),
                ("waiting".into(), None, 2)
            );
            let (_, wire) = catalog::build(&state, &peer).unwrap();
            assert_eq!(wire["batches"][0]["id"], id);
            assert_eq!(wire["items"].as_array().unwrap().len(), 2);
            assert!(receipt(&state, "other-phone", note("accepted")).is_err());
            assert!(receipt(&state, &peer, note("received")).is_err());
            receipt(&state, &peer, note("accepted")).unwrap();
        }
        {
            let state = open();
            assert_eq!(
                mobile_receipt(&state, &id).unwrap(),
                ("accepted".into(), Some(1), 2)
            );
            receipt(&state, &peer, note("received")).unwrap();
        }
        let state = open();
        assert_eq!(
            mobile_receipt(&state, &id).unwrap(),
            ("received".into(), Some(1), 2)
        );
        assert!(revoke_mobile(&state, &id).is_err());
        let (_, wire) = catalog::build(&state, &peer).unwrap();
        assert_eq!(wire["batches"], json!([]));
        assert_eq!(wire["items"], json!([]));
    }

    #[test]
    fn a_partial_receipt_counts_only_the_tracks_acknowledged_by_the_phone() {
        let state = AppState::from_database(Database::memory().unwrap());
        let phone = fresh_id();
        let id = change(&state, true, |data| {
            data.peers.push(Peer {
                id: phone.clone(),
                ..Default::default()
            });
            data.offer(Batch {
                peer: phone.clone(),
                ids: vec!["a".into(), "b".into(), "c".into()],
                origin: "chrome".into(),
                ..Default::default()
            })
        })
        .unwrap();
        let send = |status: &str, count| {
            receipt(
                &state,
                &phone,
                Receipt {
                    id: id.clone(),
                    status: status.into(),
                    count,
                },
            )
        };
        assert_eq!(send("accepted", 0), Err(409));
        assert_eq!(send("accepted", 4), Err(409));
        send("accepted", 2).unwrap();
        assert_eq!(
            mobile_receipt(&state, &id).unwrap(),
            ("accepted".into(), Some(2), 3)
        );
        assert_eq!(send("received", 3), Err(409));
        send("received", 1).unwrap();
        send("received", 1).unwrap(); // Loss of the final reply is recoverable.
        assert_eq!(send("received", 2), Err(409));
        let status =
            crate::nearby::status(&state, &crate::nearby::Nearby::default(), false).unwrap();
        let entry = &status["outgoing"][0];
        assert_eq!(entry["confirmed"], 1);
        assert_eq!(entry["count"], 3);
        assert_eq!(entry["status"], "received");
        assert_eq!(
            mobile_receipt(&state, &id).unwrap(),
            ("received".into(), Some(1), 3)
        );
        assert_eq!(status["journal"][0]["count"], 1);
        assert_eq!(status["journal"][1]["count"], 2);
    }

    #[test]
    fn old_pending_batches_stay_visible_and_revocable_after_many_recent_receipts() {
        let state = AppState::from_database(Database::memory().unwrap());
        let id = change(&state, true, |data| {
            let batch = Batch {
                ids: vec!["a".into()],
                origin: "chrome".into(),
                ..Default::default()
            };
            let id = data.offer(batch.clone())?;
            for _ in 0..105 {
                data.offer(batch.clone())?;
                data.outbox[0].status = "received".into();
            }
            Ok(id)
        })
        .unwrap();
        let status =
            crate::nearby::status(&state, &crate::nearby::Nearby::default(), false).unwrap();
        assert!(status["outgoing"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == id));
        revoke_mobile(&state, &id).unwrap();
        assert_eq!(mobile_status(&state, &id).unwrap(), "revoked");
    }

    #[tokio::test]
    async fn a_copy_offer_does_not_extend_stream_or_sync_access_after_playlist_removal() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(tmp.path()).unwrap());
        let file = tmp.path().join("local-copy.mp3");
        std::fs::write(&file, b"0123456789").unwrap();
        state
            .sync_library_cache(&[catalog::fixture("a", &file, "Exemple")], &[])
            .unwrap();
        let mut list = crate::db::PlaylistRecord {
            id: "group".into(),
            name: "Audio".into(),
            item_ids: vec!["a".into()],
            created_at: "2026".into(),
            updated_at: "2026".into(),
        };
        state.save_playlists(&[list.clone()]).unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let identity = identity::temporary();
        let server = listen(service.clone(), Ipv4Addr::LOCALHOST, identity.clone())
            .await
            .unwrap();
        let phone = fresh_id();
        let secret = "f".repeat(64);
        pair(
            &state,
            Pending {
                id: phone.clone(),
                name: "Appareil de test".into(),
                proof: proof(&secret),
                remember: true,
                approved: true,
                comparison: String::new(),
            },
        )
        .unwrap();
        change(&state, true, |registry| {
            let device = &mut registry.peers[0];
            device.policy = Policy {
                favorites: true,
                stream: true,
                writable: true,
                ..Default::default()
            };
            device.selection.playlist_ids.push(list.id.clone());
            registry.offer(Batch {
                peer: phone.clone(),
                ids: vec!["a".into()],
                origin: "pc".into(),
                ..Default::default()
            })
        })
        .unwrap();
        let client = client(&identity.der, server.port);
        let base = format!("https://kava.local:{}/v1", server.port);
        let get = |path: &str| client.get(format!("{base}/{path}")).bearer_auth(&secret);
        let view = get("catalog")
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let item = &view["items"][0];
        let id = item["id"].as_str().unwrap();
        let playing = format!("playing/{id}");
        let file = format!("file/{id}");
        let range = |mode: &str| {
            get(&file)
                .header("X-Kava-Mode", mode)
                .header("Range", "bytes=0-3")
                .header("If-Range", item["version"].to_string())
        };
        assert_eq!(get(&playing).send().await.unwrap().status(), 200);
        list.item_ids.clear();
        state.save_playlists(&[list]).unwrap();
        assert_eq!(range("copy").send().await.unwrap().status(), 206);
        assert_eq!(get(&playing).send().await.unwrap().status(), 410);
        assert_eq!(range("stream").send().await.unwrap().status(), 410);
        let patch = json!([
            {"id":id,"field":"favorite","version":item["version"],"before":"false","value":"true"},
            {"id":view["lists"][0]["id"],"field":"order","before":"[]","value":json!([id]).to_string()}
        ]);
        let synced = client
            .post(format!("{base}/sync"))
            .bearer_auth(&secret)
            .json(&patch)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(synced["results"], json!([410, 410]));
        assert!(state.favorites().unwrap().is_empty());
        assert!(state.playlists().unwrap()[0].item_ids.is_empty());
    }

    #[tokio::test]
    async fn moving_the_endpoint_keeps_grants_and_pin_and_retires_the_previous_qr() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(tmp.path()).unwrap());
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let identity = identity::temporary();
        let secret = "b".repeat(64);
        let id = fresh_id();
        pair(
            &state,
            Pending {
                id: id.clone(),
                name: "Android".into(),
                proof: proof(&secret),
                remember: true,
                approved: true,
                comparison: String::new(),
            },
        )
        .unwrap();
        let offer = change(&state, true, |d| {
            d.offer(Batch {
                peer: id.clone(),
                ids: vec!["track".into()],
                origin: "chrome".into(),
                ..Default::default()
            })
        })
        .unwrap();
        let live = listen(service.clone(), Ipv4Addr::LOCALHOST, identity.clone())
            .await
            .unwrap();
        let old = live.port;
        let nearby = crate::nearby::Nearby::default();
        *nearby.active.lock() = Some(live);
        *service.invitation.lock() = Some(Invitation::new(now()));
        let hello = |port| {
            client(&identity.der, port)
                .get(format!("https://kava.local:{port}/v1/hello"))
                .bearer_auth(&secret)
                .send()
        };
        assert_eq!(hello(old).await.unwrap().status(), 200);
        assert!(nearby
            .rebind(Ipv4Addr::LOCALHOST, identity::temporary())
            .await
            .is_err());
        assert_eq!(hello(old).await.unwrap().status(), 200);
        assert!(service.invitation.lock().is_some());
        nearby
            .rebind(Ipv4Addr::LOCALHOST, identity.clone())
            .await
            .unwrap();
        let port = nearby.active.lock().as_ref().unwrap().port;
        assert_ne!(old, port);
        assert!(service.invitation.lock().is_none());
        assert!(service.last_seen.lock().is_empty());
        let reply = hello(port).await.unwrap().json::<Value>().await.unwrap();
        assert_eq!(reply["id"], id);
        assert_eq!(mobile_status(&state, &offer).unwrap(), "waiting");
        assert!(hello(old).await.is_err());
    }

    #[tokio::test]
    async fn tls_server_requires_both_confirmations_and_revokes_active_ranges() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(tmp.path()).unwrap());
        let file = tmp.path().join("only-in-test.mp3");
        std::fs::write(&file, b"0123456789").unwrap();
        state
            .sync_library_cache(&[catalog::fixture("local", &file, "Exemple")], &[])
            .unwrap();
        let service = Service::new(state.clone(), None, tmp.path().to_owned());
        let identity = identity::temporary();
        let der = identity.der.clone();
        let server = listen(service.clone(), Ipv4Addr::LOCALHOST, identity)
            .await
            .unwrap();
        let base = format!("https://kava.local:{}/v1", server.port);
        let client = client(&der, server.port);
        let get = |segment: &str| client.get(format!("{base}/{segment}"));
        let post = |segment: &str| client.post(format!("{base}/{segment}"));
        assert!(self::client(&identity::temporary().der, server.port)
            .get(format!("{base}/catalog"))
            .send()
            .await
            .is_err());
        assert_eq!(get("catalog").send().await.unwrap().status(), 401);
        let invite = Invitation::new(now());
        let token = invite.token.clone();
        *service.invitation.lock() = Some(invite);
        let secret = "d".repeat(64);
        let body = json!({"token":token,"name":"Android","proof":proof(&secret),"remember":true});
        let pending = post("pair")
            .json(&body)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(post("pair").json(&body).send().await.unwrap().status(), 410);
        let confirm = || post("confirm").json(&json!({})).bearer_auth(&secret);
        assert_eq!(confirm().send().await.unwrap().status(), 425);
        let id = pending["id"].as_str().unwrap();
        service
            .invitation
            .lock()
            .as_mut()
            .unwrap()
            .decide(id, true, now())
            .unwrap();
        confirm().send().await.unwrap().error_for_status().unwrap();
        let catalogue = || get("catalog").bearer_auth(&secret);
        assert_eq!(
            catalogue()
                .header("Origin", "https://example.org")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            catalogue()
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()["items"],
            json!([])
        );
        let first = catalogue().send().await.unwrap();
        let fingerprint = first
            .headers()
            .get("ETag")
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        tokio::time::sleep(Duration::from_millis(15)).await;
        let since = || catalogue().header("If-None-Match", &fingerprint);
        let same = since().send().await.unwrap();
        assert_eq!(same.status(), 304);
        assert!(same.bytes().await.unwrap().is_empty());
        assert_eq!(
            get("catalog")
                .header("If-None-Match", &fingerprint)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        change(&state, true, |registry| {
            registry.peers[0].selection.ids.push("local".into());
            registry.peers[0].policy.stream = true;
            Ok(())
        })
        .unwrap();
        let changed = since().send().await.unwrap();
        assert_eq!(changed.status(), 200);
        assert_ne!(changed.headers()["ETag"], fingerprint);
        let selection = changed.json::<Value>().await.unwrap();
        let media = &selection["items"][0];
        let check = post("check")
            .bearer_auth(&secret)
            .json(&json!([{"id":media["id"],"version":media["version"]}]))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(check["files"][0]["digest"], hash(b"0123456789"));
        let path = format!("file/{}", media["id"].as_str().unwrap());
        let read = |range: &str| {
            get(&path)
                .bearer_auth(&secret)
                .header("X-Kava-Mode", "stream")
                .header("Range", range)
                .header("If-Range", media["version"].to_string())
        };
        let beginning = read("bytes=0-3").send().await.unwrap();
        assert_eq!(beginning.status(), 206);
        assert_eq!(beginning.headers()["Content-Range"], "bytes 0-3/10");
        assert_eq!(beginning.bytes().await.unwrap(), &b"0123"[..]);
        let rest = read("bytes=4-9").send().await.unwrap();
        assert_eq!(rest.bytes().await.unwrap(), &b"456789"[..]);
        assert_eq!(read("bytes=10-11").send().await.unwrap().status(), 416);
        let link = crate::online::save_link(
            &state,
            crate::online::SavedLink {
                title: "Page de test".into(),
                kind: "audio".into(),
                url: "https://example.org/voix".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let mut original = catalog::fixture("local", &file, "Copie terminée");
        original.webpage_url = Some(link.url.clone());
        state.sync_library_cache(&[original], &[]).unwrap();
        let offer = queue_mobile(&state, vec![link.clone()]).unwrap();
        let sent = catalogue()
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(sent["batches"][0]["id"], offer);
        let old_copy = sent["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|card| card["link"] == link.url)
            .unwrap();
        assert_eq!(old_copy["size"], 10);
        let receipt = |status: &str| {
            post("receipt").bearer_auth(&secret).json(&json!({
                "id":offer,"status":status,"count":1
            }))
        };
        assert_eq!(receipt("received").send().await.unwrap().status(), 409);
        for status in ["accepted", "received", "received"] {
            receipt(status)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            assert_eq!(mobile_status(&state, &offer).unwrap(), status);
        }
        let second = queue_mobile(&state, vec![link]).unwrap();
        revoke_mobile(&state, &second).unwrap();
        assert_eq!(mobile_status(&state, &second).unwrap(), "revoked");
        assert_eq!(
            catalogue()
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()["batches"],
            json!([])
        );
        forget(&state, id).unwrap();
        assert_eq!(read("bytes=4-9").send().await.unwrap().status(), 401);
        assert_eq!(catalogue().send().await.unwrap().status(), 401);
    }
}
