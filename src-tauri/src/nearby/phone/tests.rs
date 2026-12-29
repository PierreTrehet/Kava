use super::*;
use crate::db::Database;

struct Lab {
    peer: String,
    hub: Arc<Hub>,
    service: Arc<Service>,
    _root: tempfile::TempDir,
}

impl Lab {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::memory().unwrap());
        let peer = fresh_id();
        registry::pair(
            &state,
            Pending {
                id: peer.clone(),
                proof: proof(&hash(fresh_id())),
                name: "Android".into(),
                comparison: String::new(),
                approved: true,
                remember: true,
            },
        )
        .unwrap();
        Self {
            peer,
            hub: Arc::new(Hub::new(root.path())),
            service: Service::new(state, None, root.path().into()),
            _root: root,
        }
    }

    fn publish(&self, session: &str, items: Value) -> HttpResult<()> {
        let publication: Publication =
            serde_json::from_value(json!({"session":session, "items":items}))
                .map_err(|_| 400u16)?;
        let state = &self.service.state;
        let feed = publication.prepare(state, &self.peer, None)?;
        self.hub.publish(state, &self.peer, feed)
    }

    fn items(&self) -> Value {
        self.hub.catalog(&self.service, None).unwrap()["phones"][0]["items"].clone()
    }
}

fn page() -> Value {
    json!({
        "id": fresh_id(), "version": hash("edition"), "title":"Concert", "creator":"Artiste",
        "kind":"video", "format":"link", "size":0, "seconds":37, "artworkKey":hash("cover"),
        "webStream":{"url":"https://example.org/concert","part":2,"videoId":"clip_2"}
    })
}

#[test]
fn web_stream_single_bookmark_is_an_ephemeral_preview_until_disconnect() {
    let lab = Lab::new();
    let mut link = page();
    link["webStream"] = json!({"url":"https://youtu.be/KavaVideo01?si=discard"});
    link["seconds"] = json!(0);
    link.as_object_mut().unwrap().remove("artworkKey");
    lab.publish(&fresh_id(), json!([link])).unwrap();
    let item = lab.items()[0].clone();
    let id = item["id"].as_str().unwrap();
    let url = "https://www.youtube.com/watch?v=KavaVideo01";
    assert_eq!(item["webStream"], json!({"url":url}));
    let card = lab.hub.web_link(id).unwrap();
    assert_eq!(card.url, url);
    assert!(card.duration_sec.is_none() && card.part.is_none() && card.video_id.is_none());
    lab.hub.shutdown();
    assert!(!lab.hub.has_web_link(id));
    assert_eq!(lab.hub.web_link(id), Err(410));
    assert_eq!(lab.publish(&fresh_id(), json!([link])), Err(410));
    assert_eq!(
        lab.hub.catalog(&lab.service, None).unwrap()["phones"],
        json!([])
    );
}

#[test]
fn web_stream_rejects_private_ambiguous_or_mixed_sources_atomically() {
    let lab = Lab::new();
    let current = page();
    lab.publish(&fresh_id(), json!([current])).unwrap();
    let before = lab.items();
    for (key, value) in [
        ("kind", json!("image")),
        ("size", json!(1)),
        ("format", json!("mp4")),
        ("pcId", json!(fresh_id())),
        ("pcVersion", json!(hash("original"))),
        ("webStream", Value::Null),
        ("webStream", json!({"url":"https://192.168.1.4/media"})),
        (
            "webStream",
            json!({"url":"https://example.org/media?token=secret"}),
        ),
        (
            "webStream",
            json!({"url":"https://example.org/media","headers":{}}),
        ),
        (
            "webStream",
            json!({"url":"https://example.org/media","part":0}),
        ),
        (
            "webStream",
            json!({"url":"https://example.org/media","part":2}),
        ),
        (
            "webStream",
            json!({"url":"https://example.org/media","videoId":"file:///private"}),
        ),
    ] {
        let mut rejected = page();
        rejected[key] = value;
        assert_eq!(
            lab.publish(&fresh_id(), json!([current, rejected])),
            Err(400),
            "{rejected}"
        );
    }
    assert_eq!(lab.items(), before);
}

#[test]
fn web_stream_exposes_only_the_selected_player_without_file_or_copy_access() {
    let lab = Lab::new();
    let file = json!({"id":fresh_id(),"version":hash("wav"),"title":"Audio",
        "creator":"Groupe","kind":"audio","format":"wav","seconds":10,"size":15000});
    lab.publish(&fresh_id(), json!([file])).unwrap();
    let original = lab.items()[0].clone();
    assert!(original.get("webStream").is_none());
    let file_id = original["id"].as_str().unwrap();
    let opened = lab.hub.open(file_id).unwrap();
    assert!(!lab.hub.has_web_link(file_id));
    assert_eq!(lab.hub.web_link(file_id), Err(403));
    let mut link = page();
    link["webStream"]["url"] = json!("https://example.org/concert?utm_source=discard");
    link["creator"] = json!("file:///private");
    lab.publish(&fresh_id(), json!([file, link])).unwrap();
    let items = lab.items();
    assert_eq!(items[0], original);
    let item = &items[1];
    let id = item["id"].as_str().unwrap();
    assert!(id.starts_with("preview-phone-"));
    assert_eq!(item["webStream"], page()["webStream"]);
    assert_eq!(item["creator"], "");
    assert!(item.get("localId").is_none() && item.get("artworkKey").is_none());
    assert_eq!(lab.hub.open(id), Err(403));
    assert_eq!(lab.hub.web_link(link["id"].as_str().unwrap()), Err(410));
    let card = lab.hub.web_link(id).unwrap();
    assert!(lab.hub.has_web_link(id));
    assert_eq!(card.id, id);
    assert_eq!(card.url, "https://example.org/concert");
    assert_eq!(card.part, Some(2));
    assert_eq!(card.video_id.as_deref(), Some("clip_2"));
    assert_eq!(card.duration_sec, Some(37));
    assert!(card.artwork_path.is_none());
    lab.publish(&fresh_id(), json!([file])).unwrap();
    assert_eq!(lab.hub.web_link(id), Err(410));
    assert!(!lab.hub.has_web_link(id));
    assert!(lab.hub.reader(opened["id"].as_str().unwrap()).is_some());
    assert!(crate::online::list_links(&lab.service.state)
        .unwrap()
        .is_empty());
    assert!(lab.service.state.cached_library_items().unwrap().is_empty());
    assert!(registry::read(&lab.service.state).unwrap().inbox.is_empty());
}

#[test]
fn web_stream_rechecks_the_exact_page_and_player_even_for_reused_wire_ids() {
    let lab = Lab::new();
    let mut link = page();
    lab.publish(&fresh_id(), json!([link])).unwrap();
    let mut first = lab.items()[0].clone();
    lab.publish(&fresh_id(), json!([link])).unwrap();
    assert_eq!(lab.items()[0], first);
    for (key, replacement) in [
        ("url", json!("https://example.org/other")),
        ("part", json!(3)),
        ("videoId", json!("clip_3")),
    ] {
        link["webStream"][key] = replacement;
        lab.publish(&fresh_id(), json!([link])).unwrap();
        let next = lab.items()[0].clone();
        assert_ne!(next["id"], first["id"]);
        assert_ne!(next["artwork"], first["artwork"]);
        assert_eq!(lab.hub.web_link(first["id"].as_str().unwrap()), Err(410));
        assert!(!lab.hub.has_web_link(first["id"].as_str().unwrap()));
        assert!(!lab.hub.current_cover(first["artwork"].as_str().unwrap()));
        first = next;
    }
    let id = first["id"].as_str().unwrap();
    assert_eq!(lab.hub.web_link(id).unwrap().part, Some(3));
    lab.hub.0.lock().feeds.get_mut(&lab.peer).unwrap().last = Instant::now() - LEASE;
    assert!(!lab.hub.has_web_link(id));
    assert_eq!(lab.hub.web_link(id), Err(410));
    assert!(!lab.hub.current_cover(first["artwork"].as_str().unwrap()));
}

#[tokio::test]
async fn web_stream_scopes_artwork_and_revokes_page_and_pending_requests_together() {
    let lab = Lab::new();
    let session = fresh_id();
    let mut link = page();
    link["kind"] = json!("audio");
    let player = format!("kava-html5-v1-{}", "a".repeat(64));
    link["webStream"] = json!({"url":"https://example.org/music","videoId":player});
    lab.publish(&session, json!([link])).unwrap();
    let item = lab.items()[0].clone();
    let id = item["id"].as_str().unwrap();
    let art = item["artwork"].as_str().unwrap();
    let card = lab.hub.web_link(id).unwrap();
    assert_eq!(card.video_id.as_ref(), Some(&player));
    assert_eq!(card.kind, "audio");
    assert!(card.part.is_none());
    let withdraw = async {
        let order = lab.hub.wait(&lab.peer, &session).await.unwrap();
        assert_eq!(order["artwork"], true);
        assert_eq!(order["id"], link["id"]);
        assert!(order.get("start").is_none() && order.get("webStream").is_none());
        let request = order["request"].as_str().unwrap();
        let other = fresh_id();
        assert_eq!(lab.hub.answer(&other, &session, request, None), Err(410));
        assert_eq!(lab.hub.stop(&other, &session), Err(410));
        assert_eq!(lab.hub.web_link(id).unwrap(), card);
        lab.hub.stop(&lab.peer, &session).unwrap();
        assert_eq!(lab.hub.answer(&lab.peer, &session, request, None), Err(410));
    };
    let (image, ()) = tokio::join!(lab.hub.artwork(art), withdraw);
    assert!(image.is_err());
    assert_eq!(lab.hub.artwork(art).await, Err(410));
    assert_eq!(lab.hub.web_link(id), Err(410));
    assert_eq!(lab.publish(&session, json!([link])), Err(410));
    registry::forget(&lab.service.state, &lab.peer).unwrap();
    lab.hub.forget(&lab.peer);
    assert_eq!(lab.publish(&fresh_id(), json!([link])), Err(401));
}

#[test]
fn web_stream_highlight_resolves_only_its_pinned_story() {
    let lab = Lab::new();
    let mut link = page();
    let collection = "https://www.instagram.com/stories/highlights/22/";
    link["webStream"] = json!({"url":format!("{collection}#kava-story=R3f_2")});
    lab.publish(&fresh_id(), json!([link])).unwrap();
    let card = lab
        .hub
        .web_link(lab.items()[0]["id"].as_str().unwrap())
        .unwrap();
    assert_eq!(card.url, collection);
    let selection = crate::commands::post_selection(
        crate::instagram::media(&card.url),
        card.part,
        card.video_id.as_deref(),
    )
    .unwrap();
    assert_eq!(selection.as_deref(), Some("stories:R3f_2"));
    for url in [
        "https://www.instagram.com/stories/account/#kava-story=R3f_2",
        "https://example.org/stories/highlights/22/#kava-story=R3f_2",
        "https://www.instagram.com/stories/highlights/22/#kava-story=A.B",
    ] {
        link["webStream"] = json!({"url":url});
        assert_eq!(lab.publish(&fresh_id(), json!([link])), Err(400));
    }
    link["webStream"] = json!({"url":format!("{collection}#kava-story=R3f_2"),"videoId":"other"});
    assert_eq!(lab.publish(&fresh_id(), json!([link])), Err(400));
}

#[test]
fn web_stream_cover_key_survives_reconnect_but_never_a_player_change() {
    let lab = Lab::new();
    let mut link = page();
    let session = fresh_id();
    lab.publish(&session, json!([link])).unwrap();
    let key = || {
        lab.hub.0.lock().feeds[&lab.peer].tracks[0]
            .cache_key
            .clone()
            .unwrap()
    };
    let original = key();
    let item = lab.items()[0].clone();
    lab.hub.stop(&lab.peer, &session).unwrap();
    link["id"] = json!(fresh_id());
    link["version"] = json!(hash("fresh read token"));
    lab.publish(&fresh_id(), json!([link])).unwrap();
    let reconnected = lab.items()[0].clone();
    assert_ne!(reconnected["artwork"], item["artwork"]);
    assert!(key() == original);
    link["webStream"]["videoId"] = json!("other_player");
    lab.publish(&fresh_id(), json!([link])).unwrap();
    assert!(key() != original);
    let changed = lab.items()[0].clone();
    link["artworkKey"] = json!(hash("updated"));
    lab.publish(&fresh_id(), json!([link])).unwrap();
    let refreshed = lab.items()[0].clone();
    assert_eq!(refreshed["id"], changed["id"]);
    assert_ne!(refreshed["artwork"], changed["artwork"]);
}
