//! No discovery, browser launch or physical endpoint. Both sockets use loopback.
use super::super::catalog;
use super::*;
use crate::db::Database;
use reqwest::Client;
use serde_json::{json, Value};

struct Lab {
    _dir: tempfile::TempDir,
    state: AppState,
    client: Client,
    session: Arc<Session>,
    origin: String,
    key: String,
}

impl Lab {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(dir.path()).unwrap());
        let video = dir.path().join("source.mp4");
        std::fs::write(&video, b"\0\0\0\x10ftypisom0123").unwrap();
        let mut item = catalog::fixture("clip", &video, "Tournage");
        item.kind = "video".into();
        let audio = dir.path().join("sample.mp3");
        std::fs::write(&audio, b"ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x92\x00").unwrap();
        state
            .sync_library_cache(&[item, catalog::fixture("song", &audio, "Fichier")], &[])
            .unwrap();
        let (session, bootstrap) = Session::bind(
            state.clone(),
            "clip".into(),
            Ipv4Addr::LOCALHOST,
            "fr".into(),
            false,
        )
        .await
        .unwrap();
        let (origin, key) = bootstrap.split_once("/#").unwrap();
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap();
        Self {
            _dir: dir,
            state,
            client,
            session,
            origin: origin.into(),
            key: key.into(),
        }
    }
    fn post(&self, body: Value) -> reqwest::RequestBuilder {
        self.client
            .post(format!("{}/control", self.origin))
            .header("Origin", &self.origin)
            .header("Sec-Fetch-Site", "same-origin")
            .header("X-Kava-Cast", &self.key)
            .json(&body)
    }
    async fn command(&self, body: Value) -> Value {
        self.post(body)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap()
    }
    async fn load(&self) -> Value {
        let reply = self.command(json!({"action":"init"})).await;
        assert_eq!(
            reply,
            json!({"title":"Tournage","kind":"video","language":"fr"})
        );
        let (clip, ()) = tokio::join!(self.command(json!({"action":"load"})), async {
            tokio::time::timeout(Duration::from_secs(3), async {
                while self.session.snapshot().phase != Phase::Preparing {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                }
            })
            .await
            .unwrap();
            assert!(self.session.ready(67.25).is_ok());
            assert!(self.session.ready(67.25).is_err());
        });
        assert_eq!(clip["position"], 67.25);
        assert_eq!(clip["mime"], "video/mp4");
        assert!(!clip["url"].as_str().unwrap().contains(&self.key));
        clip
    }
}

#[tokio::test]
async fn controller_requires_its_origin_one_bootstrap_and_a_confirmed_pause() {
    let lab = Lab::new().await;
    let home = lab.client.get(&lab.origin).send().await.unwrap();
    assert_eq!(home.status(), 200);
    assert!(home.headers()["Content-Security-Policy"]
        .to_str()
        .unwrap()
        .contains("frame-ancestors 'none'"));
    let body = home.text().await.unwrap();
    assert!(!body.contains(&lab.key) && !body.contains("Tournage"));
    let init = json!({"action":"init"});
    let endpoint = format!("{}/control", lab.origin);
    for (index, req) in [
        lab.client.post(&endpoint).json(&init),
        lab.client
            .post(&endpoint)
            .header("Origin", "https://example.org")
            .header("Sec-Fetch-Site", "cross-site")
            .header("X-Kava-Cast", &lab.key)
            .json(&init),
        lab.client
            .post(&endpoint)
            .header("Origin", &lab.origin)
            .header("Sec-Fetch-Site", "same-origin")
            .header("X-Kava-Cast", "0".repeat(64))
            .json(&init),
        lab.post(init.clone()).header("Host", "example.org"),
        lab.post(json!({"action":"init","path":"other"})),
        lab.post(json!({"action":"load"})),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(
            req.send().await.unwrap().status().is_client_error(),
            "request {index}"
        );
    }
    assert!(lab.session.ready(0.).is_err());
    assert_eq!(lab.session.snapshot().phase, Phase::Waiting);
    lab.command(init.clone()).await;
    assert!(lab
        .post(init)
        .send()
        .await
        .unwrap()
        .status()
        .is_client_error());
    let (_, ()) = tokio::join!(
        async {
            let response = lab.post(json!({"action":"load"})).send().await.unwrap();
            assert!(response.status().is_client_error());
        },
        async {
            tokio::time::sleep(Duration::from_millis(120)).await;
            lab.session.finish(Reason::Cancelled, None);
        }
    );
    assert!(lab.session.ready(0.).is_err());
    assert_eq!(lab.session.snapshot().reason, Some(Reason::Cancelled));
}

#[tokio::test]
async fn desktop_grant_serves_one_range_then_stops_even_during_a_long_poll() {
    let lab = Lab::new().await;
    let clip = lab.load().await;
    let url = clip["url"].as_str().unwrap();
    let (root, _) = url.rsplit_once('/').unwrap();
    let wrong = lab
        .client
        .get(format!("{root}/{}", lab.key))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong.status(), 404);
    assert_eq!(
        lab.client
            .request(reqwest::Method::OPTIONS, url)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert_eq!(
        lab.client
            .get(url)
            .header("Range", "bytes=80-99")
            .send()
            .await
            .unwrap()
            .status(),
        416
    );
    let active_receiver = || {
        lab.session
            .state
            .lock()
            .active
            .as_ref()
            .unwrap()
            .receiver_for_test()
    };
    assert!(active_receiver().is_none());
    let result = lab
        .client
        .get(url)
        .header("Range", "bytes=4-7")
        .send()
        .await
        .unwrap();
    assert_eq!(result.status(), 206);
    assert_eq!(active_receiver(), Some(Ipv4Addr::LOCALHOST));
    assert_eq!(result.headers()["Content-Range"], "bytes 4-7/16");
    assert_eq!(result.text().await.unwrap(), "ftyp");
    assert_eq!(lab.client.head(url).send().await.unwrap().status(), 200);
    assert!(lab
        .post(json!({"action":"load"}))
        .send()
        .await
        .unwrap()
        .status()
        .is_client_error());
    let (progress, ()) = tokio::join!(
        lab.command(json!({"action":"progress","position":73.75,"paused":true})),
        async {
            tokio::time::sleep(Duration::from_millis(160)).await;
            assert_eq!(lab.session.snapshot().phase, Phase::Paused);
            lab.session.finish(Reason::Stopped, None);
        }
    );
    assert_eq!(progress["stop"], true);
    assert_eq!(lab.session.snapshot().position, Some(73.75));
    assert!(!lab
        .client
        .get(url)
        .send()
        .await
        .is_ok_and(|r| r.status().is_success()));
    lab.session.finish(Reason::Disconnected, Some(0.));
    assert_eq!(lab.session.snapshot().reason, Some(Reason::Stopped));
    assert_eq!(lab.session.snapshot().position, Some(73.75));
}

#[tokio::test]
async fn missing_file_wrong_type_and_discreet_title_are_handled_locally() {
    let lab = Lab::new().await;
    let bind = |id: &str| {
        Session::bind(
            lab.state.clone(),
            id.into(),
            Ipv4Addr::LOCALHOST,
            "en".into(),
            true,
        )
    };
    assert!(bind("unknown").await.is_err());
    let (song, bootstrap) = bind("song").await.unwrap();
    let (origin, key) = bootstrap.split_once("/#").unwrap();
    let result: Value = lab
        .client
        .post(format!("{origin}/control"))
        .header("X-Kava-Cast", key)
        .header("Origin", origin)
        .header("Sec-Fetch-Site", "same-origin")
        .json(&json!({"action":"init"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        result,
        json!({"kind":"audio","title":"Kava","language":"en"})
    );
    song.finish(Reason::Cancelled, None);
    let file = lab._dir.path().join("foreign.mp4");
    std::fs::write(&file, "plain text is not a film").unwrap();
    let mut row = catalog::fixture("foreign", &file, "secret");
    row.kind = "video".into();
    lab.state.sync_library_cache(&[row], &[]).unwrap();
    assert!(bind("foreign").await.is_err());
    lab.session.finish(Reason::Cancelled, None);
}

#[tokio::test]
async fn stopping_from_the_pc_cancels_the_picker_before_any_media_is_published() {
    let lab = Lab::new().await;
    let watch = json!({"action":"watch"});
    assert!(lab
        .post(watch.clone())
        .send()
        .await
        .unwrap()
        .status()
        .is_client_error());
    lab.command(json!({"action":"init"})).await;
    let (reply, ()) = tokio::join!(lab.command(watch), async {
        tokio::time::sleep(Duration::from_millis(80)).await;
        let controller = Controller::default();
        *controller.current.lock() = Some(lab.session.clone());
        controller.stop();
    });
    assert_eq!(reply, json!({"reason":"stopped"}));
    assert_eq!(lab.session.snapshot().reason, Some(Reason::Stopped));
    assert!(lab.session.state.lock().active.is_none());
    assert!(lab.session.load().await.is_err());
}

#[tokio::test]
async fn removing_a_cast_item_prevents_the_receiver_reading_any_new_bytes() {
    let lab = Lab::new().await;
    let clip = lab.load().await;
    let url = clip["url"].as_str().unwrap();
    assert_eq!(lab.client.head(url).send().await.unwrap().status(), 200);
    lab.state.sync_library_cache(&[], &["clip".into()]).unwrap();
    assert!(!lab
        .client
        .get(url)
        .send()
        .await
        .is_ok_and(|res| res.status().is_success()));
    tokio::time::timeout(Duration::from_secs(5), async {
        while !lab.session.ended() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(lab.session.snapshot().reason, Some(Reason::Disconnected));
}
