use super::*;
use serde_json::json;

fn tracks() -> Value {
    json!({"duration":2378.4, "formats":[
        {"url":"https://example.org/ld","ext":"mp4","vcodec":"avc1.4d401f","acodec":"none","height":360},
        {"url":"https://example.org/hd","ext":"mp4","vcodec":"avc1.640028","acodec":"none","height":1080},
        {"url":"https://example.org/dub","ext":"m4a","vcodec":"none","acodec":"mp4a.40.2","language_preference":-1,"abr":160},
        {"url":"https://example.org/original","ext":"m4a","vcodec":"none","acodec":"mp4a.40.2","language_preference":10,"abr":128},
        {"url":"https://example.org/locked","ext":"mp4","vcodec":"avc1.640033","acodec":"none","height":2160,"has_drm":true}
    ]})
}

#[test]
fn original_language_and_picture_appear_as_one_seekable_presentation() {
    let data = tracks();
    let (picture, sound) = pair(&data, Mode::Mp4).unwrap();
    assert_eq!(picture["height"], 1080);
    assert_eq!(sound["url"], "https://example.org/original");
    assert!(pair(&data, Mode::Hls).is_none());
    let manifest = dash(picture, sound, 2378.4, (28, 92), (30, 133));
    assert!(manifest.contains("PT2378.4S"));
    assert!(manifest.contains("indexRange=\"28-92\""));
    assert!(manifest.contains("range=\"0-29\""));
    assert!(manifest.contains("avc1.640028") && manifest.contains("mp4a.40.2"));
    assert_eq!(manifest.matches("https://kava.invalid/").count(), 2);
    assert!(!manifest.contains("example.org"));
}

#[test]
fn no_unplayable_or_protected_partner_is_invented() {
    let mut data = tracks();
    data["formats"][2]["has_drm"] = json!(true);
    data["formats"][3]["url"] = json!("http://127.0.0.1/audio");
    assert!(pair(&data, Mode::Mp4).is_none());
    for flag in ["has_drm", "is_live"] {
        let mut data = tracks();
        data[flag] = json!(true);
        assert!(pair(&data, Mode::Mp4).is_none());
    }
    let mut data = tracks();
    data["formats"][0]["vcodec"] = json!("avc1.42\"/><BaseURL>");
    data["formats"][1]["fragments"] = json!([{"url":"elsewhere"}]);
    assert!(pair(&data, Mode::Mp4).is_none());
}

#[test]
fn hls_audio_and_video_must_share_the_same_master() {
    let mut data = json!({"formats":[
        {"url":"https://example.org/a","protocol":"m3u8_native","manifest_url":"https://example.org/1.m3u8","vcodec":"none"},
        {"url":"https://example.org/v","protocol":"m3u8_native","manifest_url":"https://example.org/2.m3u8","vcodec":"avc1.640028","acodec":"none"}
    ]});
    assert!(pair(&data, Mode::Hls).is_none());
    data["formats"][1]["manifest_url"] = json!("https://example.org/1.m3u8");
    assert!(pair(&data, Mode::Hls).is_some());
}

#[test]
fn mp4_index_checks_lengths_before_returning_byte_ranges() {
    let blocks = b"\0\0\0\x0cftypisom\0\0\0\x0cmoov1234\0\0\0\x0csidx9876\0\0\0\x08moof";
    assert_eq!(index(blocks).unwrap(), (24, 35));
    assert!(index(&blocks[..32]).is_err());
    assert!(index(b"\0\0\0\0moov").is_err());
    assert!(index(b"\xff\xff\xff\xffsidx").is_err());
    assert!(index(b"\0\0\0\x0csidx1234").is_err());
    let mut locked = blocks.to_vec();
    locked[20..24].copy_from_slice(b"pssh");
    assert_eq!(index(&locked).unwrap_err(), PROTECTED);
}

#[test]
fn a_paired_decoder_must_request_a_bounded_range() {
    assert_eq!(span(Some("bytes=0-9"), 10).unwrap(), (0, 9));
    for invalid in [
        None,
        Some("bytes=0-"),
        Some("bytes=1-0"),
        Some("bytes=5-10"),
        Some("bytes=0-9,1-3"),
    ] {
        assert!(span(invalid, 10).is_err());
    }
    assert!(span(Some("bytes=0-33554432"), u64::MAX).is_err());
}

#[test]
fn a_hls_fallback_keeps_only_the_default_audio_group_and_its_picture() {
    use url::Url;
    let root = Url::parse("https://example.org/a/playlist.m3u8").unwrap();
    let source = r#"#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="A",LANGUAGE="es",URI="dub.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="B",DEFAULT=YES,URI="mismatch.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="A",DEFAULT=YES,URI="sound.m3u8?secret"
#EXT-X-STREAM-INF:BANDWIDTH=45678,CODECS="avc1.42E01E,mp4a.40.2",RESOLUTION=800x480,AUDIO="A"
picture.m3u8
"#;
    let choice = hls::choose(&root, source.as_bytes()).unwrap();
    assert_eq!(choice.audio.path(), "/a/sound.m3u8");
    assert_eq!(choice.video.path(), "/a/picture.m3u8");
    assert!(!choice.master.contains("secret"));
    assert!(hls::choose(
        &root,
        source.replace("AUDIO=\"A\"", "AUDIO=\"C\"").as_bytes()
    )
    .is_err());
    assert!(hls::choose(
        &root,
        source
            .replace("picture.m3u8", "http://192.168.1.1/video")
            .as_bytes()
    )
    .is_err());
    assert!(hls::choose(
        &root,
        format!("{source}\n#EXT-X-SESSION-KEY:METHOD=AES-128,URI=\"never\"").as_bytes()
    )
    .is_err());
}

#[test]
fn a_hls_leaf_never_exposes_signed_uris_or_accepts_keys_and_live_media() {
    let root = url::Url::parse("https://example.org/a/playlist.m3u8").unwrap();
    let sample="#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXT-X-MAP:URI=\"init.mp4?secret\"\n#EXTINF:4.5,hidden\nclip.m4s?token=secret\n#EXT-X-ENDLIST\n";
    let leaf = hls::leaf(&root, sample.as_bytes(), AUDIO).unwrap();
    assert_eq!(leaf.parts.len(), 2);
    assert!(leaf.part("/0.mp4").unwrap().as_str().contains("secret"));
    assert!(leaf.part("/1.m4s").is_some());
    for bad in ["/1.ts", "/0.mp4?other", "/0.mp4/../", "/01.m4s", "/2.mp4"] {
        assert!(leaf.part(bad).is_none());
    }
    let sanitized = std::str::from_utf8(&leaf.list).unwrap();
    assert!(!sanitized.contains("secret"));
    assert!(!sanitized.contains("hidden"));
    assert!(sanitized.contains(AUDIO));
    for change in [
        sample.replace("#EXT-X-ENDLIST", ""),
        sample.replace(
            "#EXTINF:",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"never\"\n#EXTINF:",
        ),
        sample.replace("clip.m4s", "http://10.0.0.2/clip.m4s"),
    ] {
        assert!(hls::leaf(&root, change.as_bytes(), AUDIO).is_err())
    }
}

#[test]
fn a_vod_leaf_requires_timed_segments_and_bounds_expanded_addresses() {
    let root = url::Url::parse("https://example.org/playlist.m3u8").unwrap();
    for segments in [
        "index.m3u8\n",
        "#EXTINF:4,\n",
        "#EXTINF:4,\na.ts\nb.ts\n",
        "#EXTINF:4,\n#EXTINF:2,\na.ts\n",
    ] {
        let text = format!("#EXTM3U\n#EXT-X-TARGETDURATION:5\n{segments}#EXT-X-ENDLIST\n");
        assert!(hls::leaf(&root, text.as_bytes(), VIDEO).is_err());
    }
    let root = url::Url::parse(&format!(
        "https://example.org/{}/playlist.m3u8",
        "x".repeat(6000)
    ))
    .unwrap();
    let text = format!(
        "#EXTM3U\n#EXT-X-TARGETDURATION:5\n{}#EXT-X-ENDLIST\n",
        "#EXTINF:2,\na.ts\n".repeat(1800)
    );
    assert!(hls::leaf(&root, text.as_bytes(), VIDEO).is_err());
}

#[tokio::test]
async fn indexed_mp4_routes_cannot_mix_audio_and_video_or_create_a_local_copy() {
    let data = tracks();
    let (video, audio) = pair(&data, Mode::Mp4).unwrap();
    let make = |format: &Value, sample: &[u8]| {
        let mut stream = Playback::new(
            SavedLink::default(),
            source(&data, format, false).unwrap(),
            String::new(),
        );
        stream.size = sample.len() as u64;
        stream.blocks.get_mut().push_back((0, sample.to_vec()));
        stream
    };
    let mut picture = make(video, b"video data");
    let sound = make(audio, b"audio data");
    let master = dash(video, audio, 30.0, (4, 6), (4, 6)).into_bytes();
    picture.companion = Some(Box::new(Companion {
        audio: sound,
        master: master.clone(),
        hls: None,
    }));
    let pair = picture.companion.as_deref().unwrap();
    assert!(!picture.direct());
    assert_eq!(
        pair.serve(&picture, MASTER, None, true).await.unwrap(),
        master
    );
    for (route, expected) in [(VIDEO, b"video"), (AUDIO, b"audio")] {
        assert_eq!(
            pair.serve(&picture, route, Some("bytes=0-4"), false)
                .await
                .unwrap(),
            expected
        );
        assert!(pair.serve(&picture, route, None, false).await.is_err());
        assert!(pair
            .serve(&picture, route, Some("bytes=0-4"), true)
            .await
            .is_err());
    }
    for route in [
        MASTER,
        "https://example.org/hd",
        "https://kava.invalid/other",
    ] {
        assert!(pair
            .serve(&picture, route, Some("bytes=0-4"), false)
            .await
            .is_err());
    }
}
