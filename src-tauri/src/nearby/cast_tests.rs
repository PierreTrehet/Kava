//! Local, synthetic receiver and TLS controller. No discovery or LAN socket.
use super::{catalog, identity, protocol::*, registry::*, server::*};
use crate::{db::Database, state::AppState};
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};

struct Lab {
    _dir: tempfile::TempDir,
    server: Listening,
    pc: Client,
    base: String,
    secret: String,
    phone: String,
    track: Value,
}

impl Lab {
    fn index_video(state: &AppState, video: &std::path::Path) {
        let mut item = catalog::fixture("local-a", video, "Selected");
        item.kind = "video".into();
        state.sync_library_cache(&[item], &[]).unwrap();
    }

    async fn open() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(dir.path()).unwrap());
        let video = dir.path().join("local-video.mp4");
        std::fs::write(&video, b"\x00\x00\x00\x10ftypisom0123").unwrap();
        Self::index_video(&state, &video);
        let service = Service::new(state.clone(), None, dir.path().to_owned());
        let identity = identity::temporary();
        let server = listen(service, Ipv4Addr::LOCALHOST, identity.clone())
            .await
            .unwrap();
        let pc = Client::builder()
            .no_proxy()
            .http1_only()
            .timeout(Duration::from_secs(4))
            .tls_certs_only([reqwest::Certificate::from_der(&identity.der).unwrap()])
            .resolve(
                "kava.local",
                SocketAddr::from((Ipv4Addr::LOCALHOST, server.port)),
            )
            .build()
            .unwrap();
        let base = format!("https://kava.local:{}/v1", server.port);
        let phone = fresh_id();
        let secret = "d".repeat(64);
        pair(
            &state,
            Pending {
                id: phone.clone(),
                name: "Test".into(),
                proof: proof(&secret),
                remember: true,
                approved: true,
                comparison: String::new(),
            },
        )
        .unwrap();
        change(&state, true, |data| {
            let d = &mut data.peers[0];
            d.selection.ids.push("local-a".into());
            d.policy.stream = true;
            Ok(())
        })
        .unwrap();
        let mut lab = Self {
            _dir: dir,
            pc,
            server,
            base,
            secret,
            phone,
            track: Value::Null,
        };
        lab.refresh().await;
        lab
    }

    async fn refresh(&mut self) {
        let data = self
            .pc
            .get(format!("{}/catalog", self.base))
            .bearer_auth(&self.secret)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        self.track = data["items"][0].clone();
        assert_eq!(self.track["size"], 16);
    }

    fn body(&self) -> Value {
        json!({"id":self.track["id"],"version":self.track["version"],"receiver":"127.0.0.1"})
    }

    fn command(&self, action: &str, body: Value) -> RequestBuilder {
        self.pc
            .post(format!("{}/{action}", self.base))
            .bearer_auth(&self.secret)
            .json(&body)
    }
}

#[tokio::test]
async fn cast_requires_separate_local_consent_even_for_an_authorized_stream() {
    let lab = Lab::open().await;
    assert_eq!(lab.track["stream"], true);
    assert_eq!(
        lab.pc
            .post(format!("{}/cast", lab.base))
            .json(&lab.body())
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        lab.command("cast", lab.body())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert!(lab.server.cast.devices().is_empty());
    lab.consent(true);
    let mut wrong = lab.body();
    wrong["version"] = json!("0".repeat(64));
    assert_eq!(
        lab.command("cast", wrong).send().await.unwrap().status(),
        412
    );
    for receiver in ["10.10.2.2", "127.0.0.2", "0.0.0.0", "203.0.113.10"] {
        let mut body = lab.body();
        body["receiver"] = json!(receiver);
        assert_eq!(
            lab.command("cast", body).send().await.unwrap().status(),
            403
        );
    }
    let mut extra = lab.body();
    extra["url"] = json!("https://example.org/private");
    assert_eq!(
        lab.command("cast", extra).send().await.unwrap().status(),
        400
    );
    assert_eq!(lab.server.cast.devices().get(&lab.phone), Some(&None));
}
impl Lab {
    fn consent(&self, allow: bool) {
        self.server
            .cast
            .permit(&self.server.service.state, &self.phone, allow)
            .unwrap();
    }

    async fn start(&self) -> Ticket {
        let response = self.command("cast", self.body()).send().await.unwrap();
        assert_eq!(response.status(), 200);
        let data = response.json::<Value>().await.unwrap();
        assert_eq!(data.as_object().unwrap().len(), 4);
        assert_eq!(data["mime"], "video/mp4");
        let port = data["port"].as_u64().unwrap();
        assert!((1024..=65535).contains(&port));
        assert_ne!(port, self.server.port as u64);
        let session = data["session"].as_str().unwrap();
        let token = data["token"].as_str().unwrap();
        assert!(!data.to_string().contains(&self.secret));
        assert!(digest_ok(token));
        assert!(!token.contains(session));
        Ticket {
            port: port as u16,
            path: format!("/{token}"),
            control: json!({"session":session}),
        }
    }
}

struct Ticket {
    port: u16,
    path: String,
    control: Value,
}
impl Ticket {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
    fn url(&self) -> String {
        format!("{}{}", self.origin(), self.path)
    }
    async fn closed(&self) {
        let gone = async {
            while tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, self.port))
                .await
                .is_ok()
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(3), gone)
            .await
            .expect("temporary listener left open");
    }
}

#[tokio::test]
async fn cast_exposes_just_the_selected_file_with_cors_and_byte_ranges() {
    use reqwest::Method;
    let lab = Lab::open().await;
    lab.consent(true);
    let ticket = lab.start().await;
    let tv = &lab.pc;
    let options = tv
        .request(Method::OPTIONS, ticket.url())
        .header("Origin", "https://example.org")
        .header("Access-Control-Request-Headers", "Range")
        .send()
        .await
        .unwrap();
    assert_eq!(options.status(), 204);
    assert_eq!(options.headers()["Access-Control-Allow-Origin"], "*");
    assert!(options.headers()["Access-Control-Allow-Headers"]
        .to_str()
        .unwrap()
        .contains("Range"));
    let head = tv.head(ticket.url()).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["Accept-Ranges"], "bytes");
    assert_eq!(head.headers()["Content-Length"], "16");
    assert_eq!(head.headers()["Content-Type"], "video/mp4");
    assert!(head.bytes().await.unwrap().is_empty());
    for (range, content, bytes) in [
        ("bytes=4-7", "bytes 4-7/16", "ftyp"),
        ("bytes=-4", "bytes 12-15/16", "0123"),
        ("bytes=8-", "bytes 8-15/16", "isom0123"),
        ("bytes=12-99", "bytes 12-15/16", "0123"),
    ] {
        let reply = tv
            .get(ticket.url())
            .header("Range", range)
            .send()
            .await
            .unwrap();
        assert_eq!(reply.status(), 206);
        assert_eq!(reply.headers()["Content-Range"], content);
        assert_eq!(reply.text().await.unwrap(), bytes);
    }
    for bad in [
        "bytes=16-",
        "bytes=-0",
        "bytes=3-2",
        "items=2-3",
        "bytes=1-2,5-6",
        "bytes=+1-",
        "bytes=18446744073709551616-",
    ] {
        let reply = tv
            .get(ticket.url())
            .header("Range", bad)
            .send()
            .await
            .unwrap();
        assert_eq!(reply.status(), 416);
        assert_eq!(reply.headers()["Content-Range"], "bytes */16");
    }
    for path in [
        "/",
        "/v1/catalog",
        "/v1/hello",
        "/another.mp4",
        "/art",
        &format!("{}/other", ticket.path),
        &format!("{}?x=1", ticket.path),
    ] {
        let reply = tv
            .get(format!("{}{}", ticket.origin(), path))
            .send()
            .await
            .unwrap();
        assert_eq!(reply.status(), 404);
        assert!(reply.bytes().await.unwrap().is_empty());
    }
    assert_eq!(tv.post(ticket.url()).send().await.unwrap().status(), 405);
    assert_eq!(
        tv.get(ticket.url())
            .header("Host", "example.org")
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let reply = tv.get(ticket.url()).send().await.unwrap();
    assert_eq!(reply.status(), 200);
    assert_eq!(
        reply.bytes().await.unwrap().as_ref(),
        b"\x00\x00\x00\x10ftypisom0123"
    );
    assert_eq!(
        lab.command("cast/renew", ticket.control.clone())
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        lab.command("cast/stop", ticket.control.clone())
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    ticket.closed().await;
    assert_eq!(
        lab.command("cast/renew", ticket.control.clone())
            .send()
            .await
            .unwrap()
            .status(),
        410
    );
}

#[tokio::test]
async fn replacing_stopping_or_revoking_a_cast_closes_readers_and_never_retargets_the_old_ticket() {
    let lab = Lab::open().await;
    lab.consent(true);
    let first = lab.start().await;
    let first_reader = lab.server.cast.active_reader(&lab.phone);
    assert!(first_reader());
    let next = lab.start().await;
    assert!(
        !first_reader(),
        "a completed read on an old request can still send media"
    );
    assert!(first.path != next.path);
    first.closed().await;
    assert_eq!(
        lab.command("cast/stop", first.control)
            .send()
            .await
            .unwrap()
            .status(),
        410
    );
    assert_eq!(lab.pc.get(next.url()).send().await.unwrap().status(), 200);
    lab.consent(false);
    next.closed().await;
    assert_eq!(
        lab.command("cast", lab.body())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    lab.consent(true);
    let last = lab.start().await;
    drop(lab.server);
    last.closed().await;
}

#[tokio::test]
async fn a_cast_does_not_survive_a_forgotten_peer_or_changed_file() {
    let lab = Lab::open().await;
    lab.consent(true);
    let first = lab.start().await;
    std::fs::write(lab._dir.path().join("local-video.mp4"), b"changed").unwrap();
    first.closed().await;
    let lab = Lab::open().await;
    lab.consent(true);
    let other = lab.start().await;
    forget(&lab.server.service.state, &lab.phone).unwrap();
    other.closed().await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Requires NearbyCastInteropTest and an isolated emulator via scripts/nearby-interop.ps1 -Cast"]
async fn android_cast_interop() {
    use std::{env, fs, path::PathBuf};
    use tokio::time::{sleep, timeout};

    async fn until<T>(mut f: impl FnMut() -> Option<T>) -> T {
        timeout(Duration::from_secs(60), async {
            loop {
                if let Some(value) = f() {
                    return value;
                }
                sleep(Duration::from_millis(60)).await;
            }
        })
        .await
        .expect("Next cast step not received")
    }

    let folder = PathBuf::from(env::var_os("KAVA_NEARBY_LAB").unwrap());
    assert!(folder.is_absolute() && folder.is_dir() && !folder.is_symlink());
    assert!(folder
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("nearby-lab-"));
    let name = fs::read_to_string(folder.join("isolated.emulator")).unwrap();
    assert!(matches!(
        name.trim(),
        "KavaNearbyQA50" | "KavaNearbyQA51" | "KavaNearbyQA52"
    ));
    let dir = tempfile::tempdir_in(&folder).unwrap();
    let state = AppState::from_database(Database::open_in(dir.path()).unwrap());
    let clip = folder.join("clip.mp4");
    let size = clip.metadata().unwrap().len();
    assert!(size > CHUNK as u64);
    let mut card = catalog::fixture("tv-only", &clip, "Essai vidéo");
    card.kind = "video".into();
    card.size_bytes = Some(size);
    card.duration_sec = Some(16);
    state.sync_library_cache(&[card], &[]).unwrap();
    let service = Service::new(state.clone(), None, dir.path().to_owned());
    let live = listen(service.clone(), Ipv4Addr::LOCALHOST, identity::temporary())
        .await
        .unwrap();
    *service.invitation.lock() = Some(Invitation::new(now()));
    let mut ticket = super::invitation(&live).unwrap();
    ticket["endpoint"] = json!(live.endpoint());
    let handoff = folder.join("qr.json");
    let pending = folder.join("pending.json");
    assert!(!handoff.exists() && !pending.exists());
    fs::write(&pending, serde_json::to_vec(&ticket).unwrap()).unwrap();
    fs::rename(pending, &handoff).unwrap();
    eprintln!("LAB Android Cast controller ready");
    let id = until(|| {
        service
            .invitation
            .lock()
            .as_ref()?
            .pending
            .as_ref()
            .filter(|p| p.name == name.trim() && p.remember)
            .map(|p| p.id.clone())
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
            .filter(|p| p.resources.is_empty())
            .map(|_| ())
    })
    .await;
    change(&state, true, |data| {
        data.peers[0].policy.stream = true;
        data.peers[0].selection.ids.push("tv-only".into());
        Ok(())
    })
    .unwrap();
    live.cast.permit(&state, &id, true).unwrap();
    let first = until(|| live.cast.active_test_session(&id)).await;
    eprintln!("LAB direct receiver request accepted");
    until(|| {
        live.cast
            .active_test_session(&id)
            .filter(|current| *current != first)
    })
    .await;
    eprintln!("LAB renewed playback finished, next request accepted");
    live.cast.revoke(&id);
    until(|| folder.join("complete.emulator").exists().then_some(())).await;
    assert!(live.cast.devices().is_empty());
    eprintln!("LAB PC revocation completed");
}
#[tokio::test]
async fn a_tv_cannot_renew_its_own_access_or_reuse_an_expired_lease() {
    let lab = Lab::open().await;
    lab.consent(true);
    let first = lab.start().await;
    assert_eq!(
        lab.pc
            .post(format!("{}/v1/cast/renew", first.origin()))
            .json(&first.control)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    lab.server.cast.expire_for_test(&lab.phone);
    assert_eq!(
        lab.command("cast/renew", first.control.clone())
            .send()
            .await
            .unwrap()
            .status(),
        410
    );
    first.closed().await;
    let second = lab.start().await;
    lab.server.cast.expire_for_test(&lab.phone);
    second.closed().await;
}

#[tokio::test]
async fn a_paused_reader_and_a_stalled_request_are_also_closed_on_revocation() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut lab = Lab::open().await;
    let path = lab._dir.path().join("local-video.mp4");
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(16 * 1024 * 1024)
        .unwrap();
    Lab::index_video(&lab.server.service.state, &path);
    let data = lab
        .pc
        .get(format!("{}/catalog", lab.base))
        .bearer_auth(&lab.secret)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    lab.track = data["items"][0].clone();
    let size = lab.track["size"].as_u64().unwrap();
    assert_eq!(size, 16 * 1024 * 1024);
    lab.consent(true);
    let ticket = lab.start().await;
    let endpoint = (Ipv4Addr::LOCALHOST, ticket.port);
    let mut stalled = tokio::net::TcpStream::connect(endpoint).await.unwrap();
    let mut stream = tokio::net::TcpStream::connect(endpoint).await.unwrap();
    let message = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        ticket.path, ticket.port
    );
    stream.write_all(message.as_bytes()).await.unwrap();
    let mut first = [0u8; 2048];
    stream.read_exact(&mut first).await.unwrap();
    assert!(first.starts_with(b"HTTP/1.1 200"));
    let active_reader = lab.server.cast.active_reader(&lab.phone);
    lab.consent(false);
    assert!(
        !active_reader(),
        "a revoked receiver may receive one more block"
    );
    ticket.closed().await;
    tokio::time::timeout(Duration::from_secs(2), async {
        let mut rest = vec![];
        let _ = stream.read_to_end(&mut rest).await;
        assert!(rest.len() < size as usize - first.len());
        let result = stalled.read(&mut first).await;
        assert!(!matches!(result,Ok(n) if n > 0));
    })
    .await
    .expect("an accepted socket remained open");
}

#[tokio::test]
async fn cast_rejects_a_disguised_page_and_a_one_time_handoff() {
    let mut lab = Lab::open().await;
    let path = lab._dir.path().join("local-video.mp4");
    std::fs::write(&path, b"<html>not video!").unwrap();
    Lab::index_video(&lab.server.service.state, &path);
    lab.refresh().await;
    lab.consent(true);
    assert_eq!(
        lab.command("cast", lab.body())
            .send()
            .await
            .unwrap()
            .status(),
        415
    );
    let mut lab = Lab::open().await;
    lab.consent(true);
    change(&lab.server.service.state, true, |data| {
        let d = &mut data.peers[0];
        d.selection.ids.clear();
        data.offer(Batch {
            peer: lab.phone.clone(),
            ids: vec!["local-a".into()],
            origin: "pc".into(),
            queue_position: Some(1200),
            ..Default::default()
        })
        .map(|_| ())
    })
    .unwrap();
    lab.refresh().await;
    assert_eq!(lab.track["stream"], true);
    assert_eq!(lab.track["shared"], false);
    assert_eq!(
        lab.command("cast", lab.body())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert!(lab
        .server
        .cast
        .permit(&lab.server.service.state, &lab.phone, true)
        .is_err());
}
#[tokio::test]
async fn possessing_the_full_url_is_not_enough_for_a_different_receiver_address() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let lab = Lab::open().await;
    lab.consent(true);
    let ticket = lab.start().await;
    let different = tokio::net::TcpSocket::new_v4().unwrap();
    different
        .bind((Ipv4Addr::new(127, 0, 0, 2), 0).into())
        .unwrap();
    let mut connection = different
        .connect((Ipv4Addr::LOCALHOST, ticket.port).into())
        .await
        .unwrap();
    let message = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        ticket.path, ticket.port
    );
    let _ = connection.write_all(message.as_bytes()).await;
    let mut data = [0u8; 512];
    let result = tokio::time::timeout(Duration::from_secs(2), connection.read(&mut data))
        .await
        .unwrap();
    assert!(!matches!(result,Ok(n) if n>0));
    assert_eq!(lab.pc.get(ticket.url()).send().await.unwrap().status(), 200);
}

#[tokio::test]
async fn only_the_controller_that_opened_the_cast_can_keep_it_alive_or_stop_it() {
    let lab = Lab::open().await;
    lab.consent(true);
    let ticket = lab.start().await;
    let other = "e".repeat(64);
    pair(
        &lab.server.service.state,
        Pending {
            id: fresh_id(),
            name: "Second controller".into(),
            proof: proof(&other),
            remember: true,
            comparison: String::new(),
            approved: true,
        },
    )
    .unwrap();
    for action in ["renew", "stop"] {
        let reply = lab
            .pc
            .post(format!("{}/cast/{action}", lab.base))
            .bearer_auth(&other)
            .json(&ticket.control)
            .send()
            .await
            .unwrap();
        assert_eq!(reply.status(), 410);
    }
    // Pairing a different phone increments the registry revision and must
    // neither terminate this grant nor grant the other phone access.
    assert_eq!(
        lab.command("cast/renew", ticket.control.clone())
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(lab.pc.get(ticket.url()).send().await.unwrap().status(), 200);
    change(&lab.server.service.state, true, |registry| {
        registry.peers[0].policy.stream = false;
        Ok(())
    })
    .unwrap();
    ticket.closed().await;
}
