//! Exercise both directions through an isolated TLS listener.
use super::*;
use crate::{db::Database, nearby::Control};
use reqwest::{Client, RequestBuilder};

struct Lab {
    home: tempfile::TempDir,
    server: Listening,
    state: AppState,
    peer: String,
    secret: String,
    client: Client,
}

impl Lab {
    async fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::open_in(home.path()).unwrap());
        let service = Service::new(state.clone(), None, home.path().to_owned());
        let identity = identity::temporary();
        let der = identity.der.clone();
        let server = listen(service, Ipv4Addr::LOCALHOST, identity)
            .await
            .unwrap();
        let client = tests::client(&der, server.port);
        let secret = hash(fresh_id());
        let peer = Self::pair(&state, &secret);
        Self {
            home,
            server,
            state,
            peer,
            secret,
            client,
        }
    }

    fn pair(state: &AppState, secret: &str) -> String {
        let id = fresh_id();
        pair(
            state,
            Pending {
                id: id.clone(),
                name: "Appareil".into(),
                proof: proof(secret),
                remember: true,
                approved: true,
                comparison: String::new(),
            },
        )
        .unwrap();
        id
    }

    fn url(&self, path: &str) -> String {
        format!("https://kava.local:{}/v1/{path}", self.server.port)
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.client.get(self.url(path)).bearer_auth(&self.secret)
    }

    fn post(&self, path: &str, body: Value) -> RequestBuilder {
        self.client
            .post(self.url(path))
            .bearer_auth(&self.secret)
            .json(&body)
    }

    fn streaming(&self, selection: Value) {
        let command = json!({"type":"streaming", "peer":self.peer, "selection":selection});
        let Control::Streaming { peer, selection } =
            serde_json::from_value::<Control>(command).unwrap()
        else {
            panic!("Streaming control")
        };
        crate::nearby::set_streaming(&self.state, &peer, selection).unwrap();
    }
}

async fn json_response(request: RequestBuilder) -> Value {
    let response = request.send().await.unwrap().error_for_status().unwrap();
    response.json().await.unwrap()
}

async fn status(request: RequestBuilder) -> u16 {
    request.send().await.unwrap().status().as_u16()
}

#[tokio::test]
async fn web_stream_mirrors_an_added_page_only_for_a_capable_authorized_phone() {
    let lab = Lab::new().await;
    let online = || lab.get("catalog").header("X-Kava-Web-Streaming", "1");
    lab.streaming(json!({"all":true}));
    let before = online().send().await.unwrap();
    let tag = before.headers()["etag"].clone();
    assert_eq!(before.json::<Value>().await.unwrap()["items"], json!([]));
    let page = crate::online::save_link(
        &lab.state,
        crate::online::SavedLink {
            title: "Mon lien".into(),
            uploader: "Exemple".into(),
            kind: "video".into(),
            url: "https://www.youtube.com/watch?v=KavaVideo01".into(),
            video_id: Some("KavaVideo01".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(json_response(lab.get("catalog")).await["items"]
        .as_array()
        .unwrap()
        .is_empty());
    let change = online().header(IF_NONE_MATCH, tag).send().await.unwrap();
    assert_eq!(change.status(), 200);
    let new_tag = change.headers()["etag"].clone();
    let fresh = change.json::<Value>().await.unwrap();
    assert_eq!(fresh["items"].as_array().unwrap().len(), 1);
    let item = &fresh["items"][0];
    assert_eq!(item["webStream"]["url"], page.url);
    assert_eq!(item["webStream"]["videoId"], "KavaVideo01");
    assert_eq!(item["artwork"], true);
    assert!(!fresh.to_string().contains("ytimg.com"));
    assert_eq!(item["size"], 0);
    assert_eq!(item["streaming"], true);
    assert_eq!(item["shared"], false);
    assert_eq!(item["stream"], false);
    assert!(item.get("link").is_none());
    assert!(fresh["batches"].as_array().unwrap().is_empty());
    assert_eq!(status(online().header(IF_NONE_MATCH, new_tag)).await, 304);
    let id = item["id"].as_str().unwrap();
    let playing = format!("playing/{id}");
    assert_eq!(status(lab.get(&playing)).await, 200);
    for mode in ["copy", "stream"] {
        assert!(
            status(
                lab.get(&format!("file/{id}"))
                    .header("X-Kava-Mode", mode)
                    .header("Range", "bytes=0-1")
                    .header("If-Range", item["version"].to_string())
            )
            .await
                >= 400
        );
    }
    lab.streaming(json!({"all":true,"excludedIds":[page.id]}));
    assert_eq!(json_response(online()).await["items"], json!([]));
    assert!(status(lab.get(&playing)).await >= 400);
    lab.streaming(json!({"ids":[page.id]}));
    assert_eq!(
        json_response(online()).await["items"][0]["title"],
        "Mon lien"
    );
    lab.state
        .db()
        .connection()
        .execute("DELETE FROM saved_links WHERE id=?1", [&page.id])
        .unwrap();
    assert_eq!(status(lab.get(&playing)).await, 410);
    assert_eq!(json_response(online()).await["items"], json!([]));
}

#[tokio::test]
async fn web_stream_preserves_privacy_versions_and_artwork_when_a_link_is_edited() {
    let lab = Lab::new().await;
    let online = || lab.get("catalog").header("X-Kava-Web-Streaming", "1");
    let save = |url: &str| {
        crate::online::save_link(
            &lab.state,
            crate::online::SavedLink {
                url: url.into(),
                title: "Page partagée".into(),
                kind: "audio".into(),
                ..Default::default()
            },
        )
        .unwrap()
    };
    let link = save("https://example.org/track");
    let second = save("https://example.org/song?unknown=keep-local");
    let desktop = || {
        let mut items = Vec::new();
        crate::online::overlay(&lab.state, &mut items).unwrap();
        crate::organizer::overlay(&lab.state, &mut items).unwrap();
        items
            .into_iter()
            .filter(|item| item.stream_page)
            .map(|item| item.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(desktop(), vec![link.id.clone()]);
    assert_eq!(json_response(online()).await["items"], json!([]));
    let first = crate::organizer::Details {
        artwork: crate::artwork::store(&cover()),
        ..Default::default()
    };
    crate::organizer::save_details(&lab.state, &link.id, first.clone()).unwrap();
    lab.streaming(json!({"all":true}));
    let data = json_response(online()).await;
    let row = &data["items"][0];
    let id = row["id"].as_str().unwrap();
    assert_eq!(data["items"].as_array().unwrap().len(), 1);
    assert!(!data.to_string().contains(&second.url));
    assert_eq!(row["artwork"], true);
    assert_eq!(
        lab.get(&format!("art/{id}"))
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap()
            .as_ref(),
        cover()
    );
    let play = format!("playing/{id}");
    crate::organizer::save_details(
        &lab.state,
        &link.id,
        crate::organizer::Details {
            hide_source: true,
            ..first.clone()
        },
    )
    .unwrap();
    assert!(desktop().is_empty());
    assert!(status(lab.get(&play)).await >= 400);
    assert!(status(lab.get(&format!("art/{id}"))).await >= 400);
    assert_eq!(json_response(online()).await["items"], json!([]));
    crate::organizer::save_details(&lab.state, &link.id, first).unwrap();
    assert_eq!(
        json_response(online()).await["items"][0]["version"],
        row["version"]
    );
    crate::online::replace_source(
        &lab.state,
        &link.id,
        "https://example.org/alternate",
        None,
        None,
    )
    .unwrap();
    assert_eq!(status(lab.get(&play)).await, 410);
    let after = json_response(online()).await;
    assert_ne!(after["items"][0]["version"], row["version"]);
    assert_eq!(
        after["items"][0]["webStream"]["url"],
        "https://example.org/alternate"
    );
}

#[tokio::test]
async fn web_stream_does_not_duplicate_a_file_or_circumvent_an_exclusion() {
    let lab = Lab::new().await;
    let online = || lab.get("catalog").header("X-Kava-Web-Streaming", "1");
    let link = crate::online::save_link(
        &lab.state,
        crate::online::SavedLink {
            title: "Voix".into(),
            kind: "audio".into(),
            url: "https://example.org/song".into(),
            duration_sec: Some(1800),
            ..Default::default()
        },
    )
    .unwrap();
    lab.streaming(json!({"all":true}));
    let page = json_response(online()).await;
    assert_eq!(page["items"][0]["webStream"]["url"], link.url);
    let source = lab.home.path().join("fresh.mp3");
    std::fs::write(&source, b"0123456789").unwrap();
    let mut file = catalog::fixture("local-file", &source, "Téléchargé");
    file.webpage_url = Some(link.url.clone());
    lab.state.sync_library_cache(&[file], &[]).unwrap();
    let updated = json_response(online()).await;
    assert_eq!(updated["items"].as_array().unwrap().len(), 1);
    assert_eq!(updated["items"][0]["stream"], true);
    assert!(updated["items"][0].get("webStream").is_none());
    assert!(updated["items"][0].get("link").is_none());
    lab.streaming(json!({"all":true,"excludedIds":["local-file"]}));
    assert!(json_response(online()).await["items"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn streaming_selection_grants_only_playback_and_follows_live_playlists() {
    let lab = Lab::new().await;
    let file = lab.home.path().join("sample.mp3");
    std::fs::write(&file, b"0123456789").unwrap();
    let mut title = catalog::fixture("a", &file, "Exemple");
    title.artwork_path = Some(crate::artwork::store(&cover()).unwrap());
    let other = lab.home.path().join("other.mp3");
    std::fs::write(&other, b"abcdefghij").unwrap();
    let hidden = catalog::fixture("b", &other, "Non sélectionné");
    lab.state.sync_library_cache(&[title, hidden], &[]).unwrap();
    let mut list = crate::db::PlaylistRecord {
        id: "group".into(),
        name: "Privé".into(),
        item_ids: vec!["a".into()],
        created_at: "2026".into(),
        updated_at: "2026".into(),
    };
    lab.state.save_playlists(&[list.clone()]).unwrap();
    change(&lab.state, true, |data| {
        data.peers[0].policy = Policy {
            links: true,
            favorites: true,
            writable: true,
            ..Default::default()
        };
        Ok(())
    })
    .unwrap();
    lab.streaming(json!({"playlistIds":["group"]}));
    let view = json_response(lab.get("catalog")).await;
    let item = &view["items"][0];
    assert_eq!(view["items"].as_array().unwrap().len(), 1);
    assert_eq!(view["lists"], json!([]));
    assert_eq!(item["title"], "Exemple");
    assert_eq!(item["stream"], true);
    assert_eq!(item["streaming"], true);
    assert_eq!(item["shared"], false);
    assert!(item.get("link").is_none() && item.get("favorite").is_none());
    let id = item["id"].as_str().unwrap();
    let read = |mode: &str| {
        lab.get(&format!("file/{id}"))
            .header("X-Kava-Mode", mode)
            .header("Range", "bytes=2-5")
            .header("If-Range", item["version"].to_string())
    };
    assert_eq!(status(lab.get(&format!("playing/{id}"))).await, 200);
    let art = lab.get(&format!("art/{id}")).send().await.unwrap();
    assert_eq!(art.headers()[CONTENT_TYPE], "image/jpeg");
    assert_eq!(art.bytes().await.unwrap(), cover());
    assert_eq!(
        read("stream").send().await.unwrap().bytes().await.unwrap(),
        "2345"
    );
    assert_eq!(status(read("copy")).await, 403);
    assert_eq!(
        status(lab.post("check", json!([{"id":id,"version":item["version"]}]))).await,
        403
    );
    let changes = json!([{"id":id, "field":"favorite","version":item["version"],"before":"false","value":"true"}]);
    assert_eq!(
        json_response(lab.post("sync", changes)).await["results"],
        json!([403])
    );
    list.item_ids.clear();
    lab.state.save_playlists(&[list]).unwrap();
    assert_eq!(status(read("stream")).await, 410);
    assert_eq!(status(lab.get(&format!("art/{id}"))).await, 410);
    lab.streaming(json!({"ids":["a"]}));
    json_response(lab.get("catalog")).await;
    assert_eq!(status(read("stream")).await, 206);
    change(&lab.state, true, |d| {
        d.peers[0].selection.ids.push("a".into());
        Ok(())
    })
    .unwrap();
    lab.streaming(json!({}));
    assert_eq!(status(read("stream")).await, 409);
    let revised = json_response(lab.get("catalog")).await;
    assert_eq!(revised["items"][0]["streaming"], false);
    assert_eq!(status(read("stream")).await, 403);
    assert_eq!(status(read("copy")).await, 206);
}

#[tokio::test]
async fn automatic_stream_follows_additions_skips_unavailable_and_stops_without_copy_rights() {
    let lab = Lab::new().await;
    let other = Lab::pair(&lab.state, &hash(fresh_id()));
    let automatic = json!({"all":true,"excludedIds":["b"]});
    lab.streaming(automatic.clone());
    let first = lab.get("catalog").send().await.unwrap();
    let empty_tag = first.headers()["etag"].to_owned();
    assert_eq!(first.json::<Value>().await.unwrap()["items"], json!([]));
    let make = |id: &str, suffix: &str| {
        let path = lab.home.path().join(format!("{id}.{suffix}"));
        std::fs::write(&path, b"0123456789").unwrap();
        catalog::fixture(id, &path, id)
    };
    let mut a = make("a", "mp3");
    a.artwork_path = Some(crate::artwork::store(&cover()).unwrap());
    a.webpage_url = Some("https://example.org/public".into());
    let mut wrong = make("stale", "mp3");
    wrong.size_bytes = Some(33333);
    let missing = make("missing", "wav");
    let mut movie = make("video", "mp4");
    movie.kind = "video".into();
    let files = [a, make("b", "mp3"), make("bad", "wma"), wrong, missing];
    lab.state
        .db()
        .sync_library_index(&files, &[], Some(&["missing".to_owned()]))
        .unwrap();
    let alias = crate::online::save_link(
        &lab.state,
        crate::online::SavedLink {
            url: "https://example.org/public".into(),
            kind: "audio".into(),
            duration_sec: Some(1800),
            ..Default::default()
        },
    )
    .unwrap();
    let first = json_response(lab.get("catalog").header(IF_NONE_MATCH, empty_tag)).await;
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    let item = &first["items"][0];
    assert_eq!(item["title"], "a");
    assert_eq!(item["streaming"], true);
    assert_eq!(item["shared"], false);
    assert!(item.get("link").is_none());
    let id = item["id"].as_str().unwrap();
    assert_eq!(id, catalog::remote(&lab.peer, "a"));
    assert_ne!(id, catalog::remote(&lab.peer, &alias.id));
    assert_eq!(
        catalog::build(&lab.state, &other).unwrap().1["items"],
        json!([])
    );
    let read = |mode: &str| {
        lab.get(&format!("file/{id}"))
            .header("X-Kava-Mode", mode)
            .header("Range", "bytes=1-3")
            .header("If-Range", item["version"].to_string())
    };
    assert_eq!(status(read("copy")).await, 403);
    assert_eq!(status(read("stream")).await, 206);
    lab.state.sync_library_cache(&[movie], &[]).unwrap();
    let updated = json_response(lab.get("catalog")).await;
    assert_eq!(updated["items"].as_array().unwrap().len(), 2);
    assert!(updated["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["kind"] == "video"));
    assert_eq!(status(read("stream")).await, 206);
    lab.state.sync_library_cache(&[], &["a".into()]).unwrap();
    assert_eq!(status(read("stream")).await, 410);
    assert_eq!(status(lab.get(&format!("art/{id}"))).await, 410);
    assert_eq!(
        json_response(lab.get("catalog")).await["items"][0]["title"],
        "video"
    );
    lab.streaming(json!({}));
    lab.state
        .sync_library_cache(&[make("later", "mp3")], &[])
        .unwrap();
    assert_eq!(json_response(lab.get("catalog")).await["items"], json!([]));
}

#[tokio::test]
async fn automatic_stream_preserves_manual_grants_and_checks_the_union_before_saving() {
    let lab = Lab::new().await;
    let files = ["a", "b"].map(|key| {
        let path = lab.home.path().join(format!("{key}.mp3"));
        std::fs::write(&path, b"0123456789").unwrap();
        catalog::fixture(key, &path, key)
    });
    lab.state.sync_library_cache(&files, &[]).unwrap();
    lab.streaming(json!({"ids":["a"]}));
    assert_eq!(
        catalog::build(&lab.state, &lab.peer)
            .unwrap()
            .0
            .resources
            .len(),
        1
    );
    change(&lab.state, true, |data| {
        data.peers[0].selection.ids = (0..MAX_ITEMS - 1).map(|n| format!("other{n}")).collect();
        Ok(())
    })
    .unwrap();
    let apply = |selection| {
        crate::nearby::set_streaming(
            &lab.state,
            &lab.peer,
            serde_json::from_value(selection).unwrap(),
        )
    };
    assert_eq!(
        apply(json!({"all":true})).unwrap_err(),
        "link.limitSelection"
    );
    assert_eq!(read(&lab.state).unwrap().peers[0].streaming.ids, ["a"]);
    apply(json!({"all":true,"excludedIds":["a"]})).unwrap();
    assert!(apply(json!({"all":true,"ids":["a"],"excludedIds":["a"]})).is_err());
    change(&lab.state, true, |data| {
        data.peers[0].selection.ids = vec!["a".into()];
        Ok(())
    })
    .unwrap();
    let (view, _) = catalog::build(&lab.state, &lab.peer).unwrap();
    let remote = |id| catalog::remote(&lab.peer, id);
    assert!(view.resource(&lab.state, &remote("a")).is_ok());
    assert!(view.playback(&lab.state, &remote("a")).is_err());
    assert!(view.playback(&lab.state, &remote("b")).is_ok());
    assert!(view.resource(&lab.state, &remote("b")).is_err());
}

#[tokio::test]
async fn automatic_stream_artwork_key_tracks_new_pictures_but_keeps_the_player_version() {
    let lab = Lab::new().await;
    let path = lab.home.path().join("audio.mp3");
    std::fs::write(&path, b"0123456789").unwrap();
    let mut song = catalog::fixture("a", &path, "Chanson");
    lab.state.sync_library_cache(&[song.clone()], &[]).unwrap();
    lab.streaming(json!({"ids":["a"]}));
    let before = json_response(lab.get("catalog")).await;
    let key = &before["items"][0]["artworkKey"];
    assert!(key.as_str().is_some_and(digest_ok));
    song.artwork_path = Some(crate::artwork::store(&cover()).unwrap());
    lab.state.sync_library_cache(&[song], &[]).unwrap();
    let now = json_response(lab.get("catalog")).await;
    let next = json_response(lab.get("catalog")).await;
    assert_ne!(now["items"][0]["artworkKey"], *key);
    assert_eq!(now["items"], next["items"]);
    assert_eq!(now["items"][0]["version"], before["items"][0]["version"]);
    assert!(!now["items"].to_string().contains("jpg"));
}

#[tokio::test]
async fn phone_stream_cache_reuses_a_cover_only_after_a_fresh_grant_on_the_same_pairing() {
    let mut lab = Lab::new().await;
    let session = fresh_id();
    let mut offer = publication(&session);
    let identity = hash("stable-art");
    let hello = json_response(lab.get("hello")).await;
    assert_eq!(hello["artworkCache"], 1);
    offer["items"][0]["artworkKey"] = json!("not-an-identity");
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 400);
    offer["items"][0]["artworkKey"] = json!(identity);
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
    let hub = lab.server.phones.clone();
    let catalog = hub.catalog(&lab.server.service, None).unwrap();
    assert!(!catalog.to_string().contains(&identity));
    let token = catalog["phones"][0]["items"][0]["artwork"]
        .as_str()
        .unwrap();
    let supply = async {
        let order = json_response(lab.post("phone/wait", json!({"session":session}))).await;
        let request = order["request"].as_str().unwrap();
        assert_eq!(order["artwork"], true);
        let put = lab
            .client
            .put(lab.url(&format!("phone/{session}/{request}")))
            .bearer_auth(&lab.secret)
            .header(CONTENT_TYPE, "image/jpeg")
            .header(IF_RANGE, offer["items"][0]["version"].to_string())
            .body(cover());
        assert_eq!(status(put).await, 200);
    };
    let (picture, ()) = tokio::join!(hub.artwork(token), supply);
    assert_eq!(picture.unwrap(), cover());
    assert_eq!(
        status(lab.post("phone/stop", json!({"session":session}))).await,
        200
    );
    assert!(hub.artwork(token).await.is_err());

    // Drop all RAM state, rotate media IDs, keep the same authorised pairing.
    let server = Service::new(lab.state.clone(), None, lab.home.path().to_owned());
    let tls = identity::temporary();
    let der = tls.der.clone();
    lab.server = listen(server, Ipv4Addr::LOCALHOST, tls).await.unwrap();
    lab.client = tests::client(&der, lab.server.port);
    let hub = &lab.server.phones;
    assert!(hub.artwork(token).await.is_err());
    let mut again = publication(&fresh_id());
    again["items"][0]["artworkKey"] = json!(identity);
    again["items"][0]["version"] = json!(hash("rotated-read-token"));
    assert_eq!(status(lab.post("phone/publish", again.clone())).await, 200);
    let current = hub.catalog(&lab.server.service, None).unwrap();
    let item = &current["phones"][0]["items"][0];
    let new_token = item["artwork"].as_str().unwrap();
    assert_ne!(token, new_token);
    // No phone poller exists. Only the authorised disk hit can succeed.
    assert_eq!(
        timeout(Duration::from_secs(2), hub.artwork(new_token))
            .await
            .unwrap()
            .unwrap(),
        cover()
    );
    assert!(hub.artwork(token).await.is_err());
    let second_secret = hash(fresh_id());
    Lab::pair(&lab.state, &second_secret);
    let publish = lab
        .client
        .post(lab.url("phone/publish"))
        .bearer_auth(&second_secret)
        .json(&again);
    assert_eq!(status(publish).await, 200);
    let both = hub.catalog(&lab.server.service, None).unwrap();
    let other = both["phones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["items"][0])
        .find(|v| v["artwork"] != new_token)
        .unwrap();
    assert!(timeout(
        Duration::from_millis(150),
        hub.artwork(other["artwork"].as_str().unwrap())
    )
    .await
    .is_err());

    // A picture-only change invalidates the old image without restarting audio.
    again["session"] = json!(fresh_id());
    again["items"][0]["artworkKey"] = json!(hash("updated-art"));
    assert_eq!(status(lab.post("phone/publish", again)).await, 200);
    let fresh = hub.catalog(&lab.server.service, None).unwrap();
    let changed = fresh["phones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["items"][0])
        .find(|v| v["id"] == item["id"])
        .unwrap();
    assert_ne!(changed["artwork"], new_token);
    assert!(hub.artwork(new_token).await.is_err());
    assert!(timeout(
        Duration::from_millis(150),
        hub.artwork(changed["artwork"].as_str().unwrap())
    )
    .await
    .is_err());
}

fn publication(session: &str) -> Value {
    json!({"session":session, "items":[{"id":fresh_id(),"version":hash("v1"),"title":"Lecture",
        "creator":"Exemple","kind":"audio","format":"wav","seconds":10,"size":15000}]})
}

#[tokio::test]
async fn phone_stream_finds_a_verified_pc_original_after_removing_the_grant() {
    let lab = Lab::new().await;
    let source = lab.home.path().join("original.wav");
    std::fs::write(&source, vec![0; 15000]).unwrap();
    lab.state
        .sync_library_cache(&[catalog::fixture("origin", &source, "Lecture")], &[])
        .unwrap();
    lab.streaming(json!({"ids":["origin"]}));
    let published = json_response(lab.get("catalog")).await;
    let original = &published["items"][0];
    let id = original["id"].as_str().unwrap();
    lab.streaming(json!({}));
    assert_eq!(json_response(lab.get("catalog")).await["items"], json!([]));
    let offer = |key: &str, version: &Value| {
        let mut request = publication(&fresh_id());
        request["items"][0]["pcId"] = json!(key);
        request["items"][0]["pcVersion"] = version.clone();
        lab.post("phone/publish", request)
    };
    let local_id = || {
        let current = lab
            .server
            .phones
            .catalog(&lab.server.service, None)
            .unwrap();
        current["phones"][0]["items"][0]["localId"].clone()
    };
    let version = &original["version"];
    assert_eq!(json_response(offer(id, version)).await, json!({}));
    assert_eq!(local_id(), "origin");
    // Matching only affects this PC's display. No read or copy grant may be revived.
    assert_eq!(json_response(lab.get("catalog")).await["items"], json!([]));
    assert_ne!(status(lab.get(&format!("art/{id}"))).await, 200);
    let foreign = catalog::remote(&fresh_id(), "origin");
    json_response(offer(&foreign, version)).await;
    assert!(local_id().is_null());
    json_response(offer(id, &json!(hash("another edition")))).await;
    assert!(local_id().is_null());
    std::fs::remove_file(&source).unwrap();
    json_response(offer(id, version)).await;
    assert!(local_id().is_null());
}

#[tokio::test]
async fn phone_stream_requires_a_valid_session_and_expires_after_stop() {
    let lab = Lab::new().await;
    let hello = json_response(lab.get("hello")).await;
    assert_eq!(hello["phoneStreaming"], 1);
    let session = fresh_id();
    let offer = publication(&session);
    assert_eq!(
        status(lab.client.post(lab.url("phone/publish")).json(&offer)).await,
        401
    );
    let mut bad = offer.clone();
    bad["items"][0]["format"] = json!("html");
    assert_eq!(status(lab.post("phone/publish", bad)).await, 400);
    let mut duplicates = offer.clone();
    duplicates["items"]
        .as_array_mut()
        .unwrap()
        .push(offer["items"][0].clone());
    assert_eq!(status(lab.post("phone/publish", duplicates)).await, 400);
    assert_eq!(status(lab.post("phone/publish", offer)).await, 200);
    assert_eq!(
        status(lab.post("phone/stop", json!({"session":fresh_id()}))).await,
        410
    );
    assert_eq!(
        status(lab.post("phone/stop", json!({"session":session}))).await,
        200
    );
    assert_eq!(
        status(lab.post("phone/wait", json!({"session":session}))).await,
        410
    );
    assert_eq!(lab.state.playlists().unwrap().len(), 0);
}

#[tokio::test]
async fn phone_stream_ranges_are_scoped_replay_safe_and_cancelled_on_withdrawal() {
    let lab = Lab::new().await;
    let session = fresh_id();
    let offer = publication(&session);
    let message = json!({"session":session});
    let other = hash(fresh_id());
    Lab::pair(&lab.state, &other);
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
    let hub = &lab.server.phones;
    let catalog = hub.catalog(&lab.server.service, None).unwrap();
    let unchanged = hub
        .catalog(&lab.server.service, catalog["revision"].as_str())
        .unwrap();
    assert!(unchanged["phones"].is_null());
    let track = &catalog["phones"][0]["items"][0];
    let id = track["id"].as_str().unwrap();
    assert!(id.starts_with("preview-phone-"));
    assert!(!catalog.to_string().contains(&session));
    assert_ne!(track["id"], offer["items"][0]["id"]);
    assert!(hub.open(offer["items"][0]["id"].as_str().unwrap()).is_err());
    let opened = hub.open(id).unwrap();
    assert_eq!(opened["kind"], "direct");
    assert_eq!(opened["mime"], "audio/wav");
    let token = opened["id"].as_str().unwrap();
    let reader = hub.reader(token).unwrap();
    assert!(reader.read(0, 15000).await.is_err());
    let request = |request: &str, key: &str, data: &'static str| {
        lab.client
            .put(lab.url(&format!("phone/{session}/{request}")))
            .bearer_auth(key)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header("Content-Range", "bytes 10-13/15000")
            .header(IF_RANGE, offer["items"][0]["version"].to_string())
            .body(data)
    };
    let supply = async {
        let order = json_response(lab.post("phone/wait", message.clone())).await;
        assert_eq!(order["start"], 10);
        assert_eq!(order["end"], 13);
        assert_eq!(order["id"], offer["items"][0]["id"]);
        let req = order["request"].as_str().unwrap();
        assert_eq!(status(request(req, &other, "hijk")).await, 410);
        assert_eq!(status(request(req, &lab.secret, "bad")).await, 412);
        assert_eq!(status(request(req, &lab.secret, "0123")).await, 200);
        assert_eq!(status(request(req, &lab.secret, "data")).await, 409);
    };
    let (data, ()) = tokio::join!(reader.read(10, 13), supply);
    assert_eq!(data.unwrap(), b"0123");
    let withdraw = async {
        let order = json_response(lab.post("phone/wait", message.clone())).await;
        let req = order["request"].as_str().unwrap();
        assert_eq!(status(lab.post("phone/stop", message.clone())).await, 200);
        assert_eq!(status(request(req, &lab.secret, "4567")).await, 410);
    };
    let (data, ()) = tokio::join!(reader.read(10, 13), withdraw);
    assert!(data.is_err());
    assert!(hub.reader(token).is_none());
    assert!(hub.open(id).is_err());
    assert!(hub.catalog(&lab.server.service, None).unwrap()["phones"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p["items"] == json!([])));
    assert!(lab.state.cached_library_items().unwrap().is_empty());
    assert!(read(&lab.state).unwrap().inbox.is_empty());
}

fn cover() -> Vec<u8> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    // Synthetic 8x8 green JPEG, generated by the lavfi color filter.
    STANDARD.decode("/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABgEBAAAAAAAAAAAAAAAAAAAABhABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAgACAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsAUCX/2Q==").unwrap()
}

#[tokio::test]
async fn temporary_session_rotates_changed_artwork_without_creating_a_disk_cache() {
    let lab = Lab::new().await;
    forget(&lab.state, &lab.peer).unwrap();
    pair(
        &lab.state,
        Pending {
            id: lab.peer.clone(),
            name: "Éphémère".into(),
            proof: proof(&lab.secret),
            remember: false,
            approved: true,
            comparison: String::new(),
        },
    )
    .unwrap();
    let session = fresh_id();
    let mut offer = publication(&session);
    offer["items"][0]["artworkKey"] = json!(hash("initial"));
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
    let hub = &lab.server.phones;
    let first = hub.catalog(&lab.server.service, None).unwrap();
    let item = &first["phones"][0]["items"][0];
    let token = item["artwork"].as_str().unwrap();
    let supply = async {
        let order = json_response(lab.post("phone/wait", json!({"session":session}))).await;
        let request = order["request"].as_str().unwrap();
        let put = lab
            .client
            .put(lab.url(&format!("phone/{session}/{request}")))
            .bearer_auth(&lab.secret)
            .header(CONTENT_TYPE, "image/jpeg")
            .header(IF_RANGE, offer["items"][0]["version"].to_string())
            .body(cover());
        assert_eq!(status(put).await, 200);
    };
    let (image, ()) = tokio::join!(hub.artwork(token), supply);
    assert_eq!(image.unwrap(), cover());
    offer["session"] = json!(fresh_id());
    offer["items"][0]["artworkKey"] = json!(hash("new"));
    assert_eq!(status(lab.post("phone/publish", offer)).await, 200);
    let next = hub.catalog(&lab.server.service, None).unwrap();
    assert_eq!(next["phones"][0]["items"][0]["id"], item["id"]);
    assert_ne!(next["phones"][0]["items"][0]["artwork"], token);
    assert!(hub.artwork(token).await.is_err());
    assert!(!lab.home.path().join("nearby-thumbnails.db").exists());
}

#[tokio::test]
async fn phone_stream_cover_is_requested_without_a_player_and_revoked_with_its_grant() {
    let lab = Lab::new().await;
    let session = fresh_id();
    let offer = publication(&session);
    let message = json!({"session":session});
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
    let hub = &lab.server.phones;
    let catalog = hub.catalog(&lab.server.service, None).unwrap();
    let token = catalog["phones"][0]["items"][0]["artwork"]
        .as_str()
        .unwrap();
    assert!(token.starts_with("phone-art-"));
    assert!(hub.open(token).is_err());
    let supply = async {
        let order = json_response(lab.post("phone/wait", message.clone())).await;
        assert_eq!(order["artwork"], true);
        assert!(order.get("start").is_none());
        let key = order["request"].as_str().unwrap();
        let put = |data| {
            lab.client
                .put(lab.url(&format!("phone/{session}/{key}")))
                .bearer_auth(&lab.secret)
                .header(CONTENT_TYPE, "image/jpeg")
                .header(IF_RANGE, offer["items"][0]["version"].to_string())
                .body(data)
        };
        assert_eq!(status(put(b"<svg/>".to_vec())).await, 412);
        assert_eq!(status(put(cover())).await, 200);
    };
    let (image, ()) = tokio::join!(hub.artwork(token), supply);
    assert_eq!(image.unwrap(), cover());
    assert_eq!(hub.artwork(token).await.unwrap(), cover());
    assert_eq!(status(lab.post("phone/stop", message)).await, 200);
    assert!(hub.artwork(token).await.is_err());
}

#[tokio::test]
async fn phone_stream_refresh_keeps_only_identical_files_and_reissues_pending_seeks() {
    let lab = Lab::new().await;
    let session = fresh_id();
    let mut offer = publication(&session);
    let other = publication(&session)["items"][0].clone();
    offer["items"].as_array_mut().unwrap().push(other);
    assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
    let hub = &lab.server.phones;
    let catalog = hub.catalog(&lab.server.service, None).unwrap();
    let items = catalog["phones"][0]["items"].as_array().unwrap();
    let open = |item: &Value| {
        hub.open(item["id"].as_str().unwrap()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let keep = open(&items[0]);
    let lost = open(&items[1]);
    let a = hub.reader(&keep).unwrap();
    let b = hub.reader(&lost).unwrap();
    let replacement = fresh_id();
    let refresh = async {
        let issued = json_response(lab.post("phone/wait", json!({"session":session}))).await;
        offer["items"].as_array_mut().unwrap().pop();
        offer["session"] = json!(replacement);
        assert_eq!(status(lab.post("phone/publish", offer.clone())).await, 200);
        let new = hub.catalog(&lab.server.service, None).unwrap();
        assert_eq!(new["phones"][0]["items"], json!([items[0]]));
        assert!(hub.reader(&lost).is_none());
        let fresh = json_response(lab.post("phone/wait", json!({"session":replacement}))).await;
        assert_ne!(issued["request"], fresh["request"]);
        assert_eq!(fresh["id"], offer["items"][0]["id"]);
        assert_eq!(fresh["start"], 34);
        hub.answer(
            &lab.peer,
            &replacement,
            fresh["request"].as_str().unwrap(),
            Some((
                Some("bytes 34-35/15000"),
                &format!("\"{}\"", hash("v1")),
                Bytes::from_static(b"AB"),
            )),
        )
        .unwrap();
    };
    let (received, revoked, ()) = tokio::join!(a.read(34, 35), b.read(20, 22), refresh);
    assert_eq!(received.unwrap(), b"AB");
    assert!(revoked.is_err());
    assert!(hub.reader(&keep).is_some());
    offer["session"] = json!(fresh_id());
    offer["items"][0]["version"] = json!(hash("v2"));
    assert_eq!(status(lab.post("phone/publish", offer)).await, 200);
    assert!(hub.reader(&keep).is_none());
    assert!(a.read(0, 5).await.is_err());
}

#[tokio::test]
async fn streaming_selection_excludes_titles_without_revoking_an_independent_grant() {
    let lab = Lab::new().await;
    let files = ["a", "b", "c"].map(|key| {
        let path = lab.home.path().join(format!("{key}.mp3"));
        std::fs::write(&path, b"0123456789").unwrap();
        catalog::fixture(key, &path, "Homonyme")
    });
    lab.state.sync_library_cache(&files, &[]).unwrap();
    let lists = ["left", "right"].map(|id| crate::db::PlaylistRecord {
        id: id.into(),
        name: id.into(),
        item_ids: vec!["a".into(), "b".into(), "c".into()],
        created_at: "2026".into(),
        updated_at: "2026".into(),
    });
    lab.state.save_playlists(&lists).unwrap();
    change(&lab.state, true, |d| {
        d.peers[0].selection.ids.push("b".into());
        Ok(())
    })
    .unwrap();
    lab.streaming(json!({"playlistIds":["left","right"], "excludedIds":["b","c"]}));
    let (view, wire) = catalog::build(&lab.state, &lab.peer).unwrap();
    assert_eq!(wire["items"].as_array().unwrap().len(), 2);
    let id = |key| catalog::remote(&lab.peer, key);
    assert!(view.playback(&lab.state, &id("a")).is_ok());
    assert!(view.playback(&lab.state, &id("b")).is_err());
    assert!(view.resource(&lab.state, &id("b")).is_ok());
    assert!(!view.resources.contains_key(&id("c")));
    lab.streaming(json!({"ids":["c"],"playlistIds":["left"], "excludedIds":["b","c"]}));
    let (view, _) = catalog::build(&lab.state, &lab.peer).unwrap();
    assert!(view.playback(&lab.state, &id("c")).is_ok());
    assert!(view.resource(&lab.state, &id("c")).is_err());
}

#[tokio::test]
async fn streaming_selection_rejects_incompatible_or_overlapping_overflow_and_keeps_old_access() {
    let lab = Lab::new().await;
    let files = ["valid.mp3", "other.mp3", "unsupported.wma"].map(|key| {
        let path = lab.home.path().join(key);
        std::fs::write(&path, b"0123456789").unwrap();
        catalog::fixture(key, &path, "Exemple")
    });
    lab.state.sync_library_cache(&files, &[]).unwrap();
    let grant = |id: &str| {
        crate::nearby::set_streaming(
            &lab.state,
            &lab.peer,
            StreamingSelection {
                ids: vec![id.into()],
                ..Default::default()
            },
        )
    };
    grant("valid.mp3").unwrap();
    assert_eq!(grant("unsupported.wma").unwrap_err(), "link.staleSelection");
    change(&lab.state, true, |data| {
        data.peers[0].selection.ids = (0..MAX_ITEMS - 2).map(|i| format!("shared{i}")).collect();
        data.offer(Batch {
            peer: lab.peer.clone(),
            ids: vec!["valid.mp3".into(), "queued".into()],
            ..Default::default()
        })?;
        Ok(())
    })
    .unwrap();
    // Already in an active send. A second right on this file needs no extra slot.
    grant("valid.mp3").unwrap();
    assert_eq!(grant("other.mp3").unwrap_err(), "link.limitSelection");
    assert_eq!(
        read(&lab.state).unwrap().peers[0].streaming.ids,
        ["valid.mp3"]
    );
    lab.streaming(json!({}));
    assert!(read(&lab.state).unwrap().peers[0].streaming.ids.is_empty());
}

#[tokio::test]
#[ignore = "requires KAVA_NEARBY_TEST_FFMPEG"]
async fn streaming_selection_poster_recovers_from_large_unusual_or_missing_cached_covers() {
    let lab = Lab::new().await;
    let ffmpeg = std::env::var_os("KAVA_NEARBY_TEST_FFMPEG").unwrap();
    let picture = lab.home.path().join("picture.jpg");
    let source = lab.home.path().join("track.mp3");
    std::fs::write(&picture, cover()).unwrap();
    assert!(std::process::Command::new(ffmpeg)
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=22050:cl=mono:d=1",
            "-i"
        ])
        .arg(&picture)
        .args([
            "-map",
            "0:a",
            "-map",
            "1:v",
            "-c:a",
            "libmp3lame",
            "-c:v",
            "copy",
            "-disposition:v:0",
            "attached_pic"
        ])
        .arg(&source)
        .status()
        .unwrap()
        .success());
    let mut large = cover();
    large.resize(2_097_153, 0);
    let mut missing = cover();
    missing.extend_from_slice(fresh_id().as_bytes());
    let missing = crate::artwork::store(&missing).unwrap();
    std::fs::remove_file(&missing).unwrap();
    for path in [
        crate::artwork::store(&large).unwrap(),
        crate::artwork::store(b"GIF89a-unreadable").unwrap(),
        missing,
    ] {
        let mut title = catalog::fixture("a", &source, "Exemple");
        title.artwork_path = Some(path);
        lab.state.sync_library_cache(&[title], &[]).unwrap();
        lab.streaming(json!({"ids":["a"]}));
        let view = json_response(lab.get("catalog")).await;
        let id = view["items"][0]["id"].as_str().unwrap();
        let art = lab
            .get(&format!("art/{id}"))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        assert_eq!(art.headers()[CONTENT_TYPE], "image/jpeg");
        let bytes = art.bytes().await.unwrap();
        assert!(
            bytes.starts_with(&[255, 216, 255])
                && bytes.ends_with(&[255, 217])
                && bytes.len() <= 2_097_152
        );
    }
}

#[tokio::test]
async fn streaming_selection_thumbnail_reads_do_not_compete_with_catalog_jobs_or_outlive_the_file()
{
    let lab = Lab::new().await;
    let path = lab.home.path().join("cover.mp3");
    std::fs::write(&path, b"abcdefghij").unwrap();
    let mut file = catalog::fixture("one", &path, "Une pochette");
    file.artwork_path = Some(crate::artwork::store(&cover()).unwrap());
    lab.state.sync_library_cache(&[file], &[]).unwrap();
    lab.streaming(json!({"ids":["one"]}));
    let view = json_response(lab.get("catalog")).await;
    let art = format!("art/{}", view["items"][0]["id"].as_str().unwrap());
    let jobs = &lab.server.service.jobs;
    let _busy = jobs
        .acquire_many(jobs.available_permits() as u32)
        .await
        .unwrap();
    assert_eq!(status(lab.get(&art)).await, 200);
    std::fs::remove_file(&path).unwrap();
    assert_eq!(status(lab.get(&art)).await, 410);
}

#[tokio::test]
async fn phone_stream_disconnect_and_shutdown_clear_the_library_and_cached_art_references() {
    let lab = Lab::new().await;
    let service = &lab.server.service;
    let hub = &lab.server.phones;
    json_response(lab.get("hello")).await;
    let connected = hub.catalog(service, None).unwrap();
    assert_eq!(connected["phones"][0]["items"], json!([]));
    service.last_seen.lock().clear();
    assert_eq!(
        hub.catalog(service, connected["revision"].as_str())
            .unwrap()["phones"],
        json!([])
    );
    let session = fresh_id();
    json_response(lab.post("phone/publish", publication(&session))).await;
    let last = hub.catalog(service, None).unwrap();
    let item = &last["phones"][0]["items"][0];
    let opened = hub.open(item["id"].as_str().unwrap()).unwrap();
    let reader = hub.reader(opened["id"].as_str().unwrap()).unwrap();
    let (cover, bytes, ()) = tokio::join!(
        hub.artwork(item["artwork"].as_str().unwrap()),
        reader.read(1, 4),
        async {
            json_response(lab.post("phone/wait", json!({"session":session}))).await;
            hub.shutdown();
        }
    );
    assert!(bytes.is_err() && cover.is_err());
    assert_eq!(
        hub.catalog(service, last["revision"].as_str()).unwrap()["phones"],
        json!([])
    );
    assert!(hub.open(item["id"].as_str().unwrap()).is_err());
}
