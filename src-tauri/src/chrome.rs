//! Chrome can request analysis and queue the resulting tickets. It cannot set
//! output paths, pass yt-dlp options, read the library or import browser cookies.
// On other systems the test build exercises the protocol without a Windows pipe.
#![cfg_attr(not(windows), allow(dead_code))]
#[cfg(windows)]
mod desktop;
#[cfg(windows)]
mod pipe;
mod preview;
#[cfg(windows)]
pub use pipe::{native_host, prepare};

use crate::{
    commands::{
        self, AnalyzeUrlPayload, EnqueueDownloadMeta, EnqueueDownloadPayload, MediaFormatKind,
    },
    state::{AppState, AudioFormat, DownloadJob, JobState, TargetKind, VideoFormat},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Ping,
    Wake {},
    Show {},
    Analyze { url: String },
    Preview { ticket: String },
    Queue { items: Vec<Choice> },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    ticket: String,
    target: TargetKind,
    // Only a resolution listed on this ticket or a supported MP3 encoding rate.
    // The extension never supplies a yt-dlp selector.
    quality: Option<u16>,
}

struct Track {
    url: String,
    part: Option<u32>,
    // Position for a carousel, stable story ID for an Instagram tray.
    selection: Option<String>,
    id: String,
    title: String,
    artist: Option<String>,
    duration: Option<u64>,
    audio: bool,
    video: bool,
    heights: Vec<u16>,
    thumbnail: Option<String>,
    preview: Option<url::Url>,
}

// Return public artwork only. Never hand the extension a signed media URL
// or a query from the user's logged-in session. Keep 50-item replies bounded.
fn public_thumbnail(raw: &str) -> Option<String> {
    let mut url = url::Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(
            url.host_str()?,
            "i.ytimg.com" | "pbs.twimg.com" | "i1.sndcdn.com" | "i2.sndcdn.com" | "i.vimeocdn.com"
        )
    {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    (url.as_str().len() <= 512).then(|| url.into())
}

fn video_heights(
    formats: impl IntoIterator<Item = (MediaFormatKind, Option<u32>, bool)>,
    has_audio: bool,
    separate_audio: bool,
) -> Vec<u16> {
    let mut heights = formats
        .into_iter()
        .filter_map(|(kind, height, drm)| {
            let playable = kind == MediaFormatKind::Progressive
                || (kind == MediaFormatKind::Video && (!has_audio || separate_audio));
            if drm || !playable {
                return None;
            }
            u16::try_from(height?).ok().filter(|&h| h > 0)
        })
        .collect::<Vec<_>>();
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();
    heights.truncate(32);
    heights
}

impl Track {
    fn selector(&self, target: &TargetKind, quality: Option<u16>) -> Option<String> {
        match target {
            TargetKind::Audio if self.audio => match quality {
                Some(rate) => crate::media::mp3_preset(rate),
                None => Some("bestaudio/best".into()),
            },
            TargetKind::Video if self.video => {
                let Some(height) = quality else {
                    return Some(
                        if self.audio {
                            "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b/bv"
                        } else {
                            "bv"
                        }
                        .into(),
                    );
                };
                if !self.heights.contains(&height) {
                    return None;
                }
                // Keep the requested resolution on every fallback, even if a
                // particular codec disappears between analysis and download.
                let h = format!("[height={height}]");
                Some(if self.audio {
                    format!("bv{h}[ext=mp4]+ba[ext=m4a]/b{h}[ext=mp4]/bv{h}+ba/b{h}")
                } else {
                    format!("bv{h}")
                })
            }
            _ => None,
        }
    }
}

fn public_address(address: std::net::IpAddr) -> bool {
    match address {
        std::net::IpAddr::V4(ip) => {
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
        std::net::IpAddr::V6(ip) => {
            (ip.segments()[0] & 0xe000) == 0x2000
                && ip.segments()[..2] != [0x2001, 0xdb8]
                && ip.segments()[0] != 0x2002
        }
    }
}

async fn check_url(raw: &str) -> Option<String> {
    let normalized = commands::download_url(raw, true).ok()?;
    let url = url::Url::parse(&normalized).ok()?;
    let host = url.host_str()?.trim_end_matches('.');
    #[cfg(debug_assertions)]
    if host == "127.0.0.1" && std::env::var_os("KAVA_TEST_DATA_DIR").is_some() {
        return Some(normalized);
    }
    if url.port().is_some()
        || !host.contains('.')
        || host.ends_with(".local")
        || host.ends_with(".localhost")
        || host.ends_with(".internal")
        || (matches!(host, "www.instagram.com" | "instagram.com")
            && url.path().starts_with("/stories/")
            && crate::instagram::media(&normalized).is_none())
    {
        return None;
    }
    let mut ips = tokio::net::lookup_host((host, url.port_or_known_default()?))
        .await
        .ok()?
        .peekable();
    ips.peek()?;
    ips.all(|address| public_address(address.ip()))
        .then_some(normalized)
}

fn stream_choices(formats: &[commands::MediaFormat]) -> Option<(bool, bool, Vec<u16>)> {
    let mut audio = false;
    let mut video = false;
    let mut separate_audio = false;
    for format in formats.iter().filter(|f| !f.is_drm) {
        use MediaFormatKind::*;
        audio |= matches!(format.kind, Audio | Progressive);
        separate_audio |= format.kind == Audio;
        video |= matches!(format.kind, Video | Progressive);
    }
    if !video && !audio {
        return None;
    }
    let heights = video_heights(
        formats.iter().map(|f| (f.kind, f.height, f.is_drm)),
        audio,
        separate_audio,
    );
    Some((audio, video, heights))
}

fn candidates(url: String, response: commands::AnalyzeUrlResponse) -> Vec<Track> {
    if !response.ok {
        return vec![];
    }
    let instagram = crate::instagram::media(&url);
    let stories = instagram == Some(crate::instagram::Media::Collection);
    let preview = |raw: &str| {
        instagram?;
        preview::instagram_url(raw)
    };
    if let Some(list) = response.playlist {
        // Never expand an arbitrary channel or playlist as a side effect of scanning a page.
        if !matches!(
            crate::media::infer_source_from_url(&url),
            Some("twitter" | "instagram")
        ) && !(cfg!(debug_assertions)
            && url.starts_with("http://127.0.0.1:")
            && std::env::var_os("KAVA_TEST_DATA_DIR").is_some())
        {
            return vec![];
        }
        let mut seen = HashSet::new();
        return list
            .entries
            .into_iter()
            .filter(|item| item.audio_issue.is_none())
            .filter_map(|item| {
                // Flat entries have no stream details until transfer. Keep automatic
                // selection for these, but never infer a resolution from a neighbour.
                let (audio, video, heights) = if !stories && item.formats.is_empty() {
                    (true, true, Vec::new())
                } else {
                    stream_choices(&item.formats)?
                };
                let part = item.index.filter(|n| *n > 0)?;
                let selection =
                    commands::post_selection(instagram, Some(part), Some(&item.id)).ok()?;
                // A photo, a disabled preview or an explicitly silent video
                // is never a downloadable story. Do not issue duplicate tickets.
                if stories && (!audio || !video || !seen.insert(item.id.clone())) {
                    return None;
                }
                Some(Track {
                    url: url.clone(),
                    part: Some(part),
                    selection,
                    id: item.id,
                    title: if stories {
                        format!("{} · Story {part}", list.title)
                    } else {
                        item.title
                    },
                    artist: item.uploader.or_else(|| list.uploader.clone()),
                    duration: item.duration_sec,
                    audio,
                    video,
                    heights,
                    thumbnail: item.thumb_url.as_deref().and_then(public_thumbnail),
                    preview: item.thumb_url.as_deref().and_then(preview),
                })
            })
            .take(if stories {
                crate::media::STORY_PREVIEW_LIMIT
            } else {
                50
            })
            .collect();
    }
    if stories {
        return vec![];
    }
    let Some(media) = response.meta else {
        return vec![];
    };
    let Some((audio, video, heights)) = stream_choices(&media.formats) else {
        return vec![];
    };
    vec![Track {
        url,
        part: None,
        selection: None,
        id: media.id,
        title: media.title,
        artist: Some(media.uploader),
        duration: media.duration_sec,
        audio,
        video,
        heights,
        thumbnail: media.thumb_url.as_deref().and_then(public_thumbnail),
        preview: media.thumb_url.as_deref().and_then(preview),
    }]
}

fn duplicate(
    job: &DownloadJob,
    track: &Track,
    target: &TargetKind,
    explicit_format: Option<&str>,
) -> bool {
    if matches!(job.state, JobState::Error)
        || job.target.as_str() != target.as_str()
        || job.playlist_total.is_some()
        || explicit_format.is_some_and(|fmt| job.fmt.as_deref() != Some(fmt))
    {
        return false;
    }
    let same_part = job.playlist_items == track.selection;
    (job.url == track.url && same_part)
        || (!track.id.is_empty()
            && same_part
            && job.video_id.as_ref() == Some(&track.id)
            && crate::media::infer_source_from_url(&track.url).is_some_and(|service| {
                crate::media::infer_source_from_url(&job.url) == Some(service)
            }))
}

#[derive(Default)]
struct Catalog(Mutex<VecDeque<(String, Instant, Track)>>);

impl Catalog {
    fn lookup<'a>(
        cache: &'a VecDeque<(String, Instant, Track)>,
        ticket: &str,
    ) -> Option<&'a Track> {
        cache
            .iter()
            .find(|(id, time, _)| id == ticket && time.elapsed() < Duration::from_secs(3600))
            .map(|(_, _, track)| track)
    }

    async fn preview(&self, ticket: &str) -> Option<String> {
        // Release the catalog while fetching the image so selection stays responsive.
        let url = {
            let cache = self.0.lock().await;
            Self::lookup(&cache, ticket)?.preview.clone()?
        };
        preview::fetch(url).await
    }

    async fn analyze(&self, app: AppHandle, raw: &str) -> Value {
        let Some(url) = check_url(raw).await else {
            return json!({"error":"address"});
        };
        let result = commands::analyze_url(app, AnalyzeUrlPayload { url: url.clone() }).await;
        let instagram = crate::instagram::media(&url);
        let unavailable = !result.ok
            && !matches!(
                result.reason.as_deref(),
                Some("INSTAGRAM_EMPTY" | "AUDIO_UNAVAILABLE" | "INSTAGRAM_MUSIC")
            );
        let tracks = candidates(url, result);
        if tracks.is_empty() && instagram.is_some() {
            // Never send raw extractor errors or private session details to Chrome.
            return json!({"error": if unavailable { "instagram" } else { "instagram-empty" }});
        }
        let mut cache = self.0.lock().await;
        let mut items = Vec::new();
        for track in tracks {
            let ticket = uuid::Uuid::new_v4().to_string();
            items.push(json!({
                "ticket":ticket,
                "title":track.title.chars().take(180).collect::<String>(),
                "artist":track.artist.as_deref().unwrap_or_default().chars().take(80).collect::<String>(),
                "duration":track.duration,
                "part":track.part,
                "audio":track.audio,
                "video":track.video,
                "heights":track.heights,
                "thumbnail":track.thumbnail,
                "preview":track.preview.is_some()
            }));
            if cache.len() >= 1000 {
                cache.pop_front();
            }
            cache.push_back((ticket, Instant::now(), track));
        }
        json!({"items":items})
    }

    async fn submit(&self, app: AppHandle, items: Vec<Choice>) -> Value {
        if items.is_empty() || items.len() > 50 {
            return json!({"error":"limit"});
        }
        let cache = self.0.lock().await;
        let state = app.state::<AppState>();
        let mut results = Vec::new();
        let jobs = state.queue_snapshot();
        let mut added: Vec<(&Track, &Choice)> = vec![];
        for choice in &items {
            let Some(track) = Self::lookup(&cache, &choice.ticket) else {
                results.push("expired");
                continue;
            };
            let mp3 = matches!(choice.target, TargetKind::Audio);
            let Some(selector) = track.selector(&choice.target, choice.quality) else {
                results.push("format");
                continue;
            };
            let explicit = choice.quality.map(|_| selector.as_str());
            if jobs
                .iter()
                .any(|job| duplicate(job, track, &choice.target, explicit))
                || added.iter().any(|(item, previous)| {
                    item.url == track.url
                        && item.selection == track.selection
                        && previous.target.as_str() == choice.target.as_str()
                        && (choice.quality.is_none() || previous.quality == choice.quality)
                })
            {
                results.push("duplicate");
                continue;
            }
            let payload = EnqueueDownloadPayload {
                url: track.url.clone(),
                source: crate::media::infer_source_from_url(&track.url).map(str::to_owned),
                target: choice.target.clone(),
                audio_fmt: mp3.then_some(AudioFormat::Mp3),
                video_fmt: (!mp3).then_some(VideoFormat::Mp4),
                format_id: Some(selector),
                meta: Some(EnqueueDownloadMeta {
                    video_id: Some(track.id.clone()),
                    title: Some(track.title.clone()),
                    duration_sec: track.duration,
                    uploader: track.artist.clone(),
                    thumb_url: None,
                    license_label: None,
                }),
                playlist: None,
            };
            if commands::enqueue_part(app.clone(), state.clone(), payload, track.part)
                .await
                .is_ok()
            {
                added.push((track, choice));
                results.push("queued");
            } else {
                results.push("failed");
            }
        }
        json!({"results":results})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track() -> Track {
        Track {
            url: "https://x.com/a/status/12".into(),
            part: Some(1),
            selection: Some("1".into()),
            id: "123".into(),
            title: String::new(),
            artist: None,
            duration: None,
            audio: true,
            video: true,
            heights: vec![1080, 720],
            thumbnail: None,
            preview: None,
        }
    }

    #[test]
    fn previews_and_downloads_require_a_live_ticket() {
        let cache = VecDeque::from([
            (
                "expired".into(),
                Instant::now() - Duration::from_secs(3601),
                sample_track(),
            ),
            ("ok".into(), Instant::now(), sample_track()),
        ]);
        assert!(Catalog::lookup(&cache, "expired").is_none());
        assert!(Catalog::lookup(&cache, "other").is_none());
        assert!(Catalog::lookup(&cache, "ok").is_some());
    }

    #[test]
    fn thumbnails_do_not_expose_credentials_or_private_urls() {
        assert_eq!(
            public_thumbnail("https://pbs.twimg.com/media/cover.jpg?name=large").as_deref(),
            Some("https://pbs.twimg.com/media/cover.jpg")
        );
        for raw in [
            "http://i.ytimg.com/vi/abc/0.jpg",
            "https://i.ytimg.com.example.org/img.jpg",
            "https://user:pass@pbs.twimg.com/media/id",
            "https://127.0.0.1/cover.jpg",
            "file:///local/path",
            "https://private.example.com/?token=token",
        ] {
            assert!(public_thumbnail(raw).is_none());
        }
    }

    #[test]
    fn quality_is_bound_to_the_ticket_and_target() {
        let mut track = sample_track();
        for height in [0, 360, 192, 2160] {
            assert!(track.selector(&TargetKind::Video, Some(height)).is_none());
        }
        let full = track.selector(&TargetKind::Video, Some(1080)).unwrap();
        assert!(full.contains("+ba"));
        for alternative in full.split('/') {
            assert!(alternative.contains("[height=1080]"));
            assert!(alternative.starts_with("b[") || alternative.contains("+ba"));
        }
        assert!(track.selector(&TargetKind::Audio, Some(720)).is_none());
        assert!(track.selector(&TargetKind::Audio, Some(192)).is_some());
        track.audio = false;
        assert!(track.selector(&TargetKind::Audio, None).is_none());
        let silent = track.selector(&TargetKind::Video, Some(720)).unwrap();
        assert_eq!(silent, "bv[height=720]");
        track.video = false;
        assert!(track.selector(&TargetKind::Video, Some(720)).is_none());
    }

    #[test]
    fn offer_only_distinct_playable_resolutions() {
        use MediaFormatKind::*;
        let formats = [
            (Video, Some(1080), false),
            (Video, Some(1080), false),
            (Progressive, Some(480), false),
            (Video, Some(720), false),
            (Other, Some(360), false),
            (Video, Some(2160), true),
            (Video, None, false),
            (Video, Some(0), false),
        ];
        // A silent adaptive stream needs a separate audio track when the source has sound.
        assert_eq!(video_heights(formats, true, false), vec![480]);
        assert_eq!(video_heights(formats, true, true), vec![1080, 720, 480]);
        assert_eq!(
            video_heights([(Video, Some(360), false)], false, false),
            vec![360]
        );
    }

    #[test]
    fn each_social_video_gets_its_own_formats() {
        let item = |index: u32, formats: Value| commands::PlaylistEntryInfo {
            id: index.to_string(),
            formats: commands::parse_formats(&json!({"formats": formats})),
            audio_issue: None,
            title: "Extrait".into(),
            url: String::new(),
            duration_sec: None,
            uploader: None,
            thumb_url: Some(format!("https://pbs.twimg.com/media/{index}.jpg")),
            index: Some(index),
        };
        let list = commands::PlaylistInfo {
            id: "post".into(),
            title: "Post".into(),
            source: "twitter".into(),
            count: 4,
            uploader: None,
            thumb_url: None,
            entries: vec![
                item(
                    1,
                    json!([{"format_id":"a","ext":"mp4","height":360,"acodec":"none"}]),
                ),
                item(
                    2,
                    json!([{"format_id":"b","ext":"mp4","height":720,"acodec":"aac"}]),
                ),
                item(
                    3,
                    json!([{"format_id":"c","ext":"mp4","height":480,"has_drm":true}]),
                ),
                item(4, json!([])),
            ],
        };
        assert!(serde_json::to_value(&list).unwrap()["entries"][0]
            .get("formats")
            .is_none());
        let tracks = candidates(
            "https://x.com/a/status/12".into(),
            commands::AnalyzeUrlResponse {
                ok: true,
                playlist: Some(list),
                meta: None,
                reason: None,
            },
        );
        assert_eq!(tracks.len(), 3);
        assert_eq!(tracks[0].heights, vec![360]);
        assert!(!tracks[0].audio);
        assert_eq!(tracks[1].heights, vec![720]);
        assert!(tracks[1].audio);
        assert_eq!(
            tracks[1].thumbnail.as_deref(),
            Some("https://pbs.twimg.com/media/2.jpg")
        );
        assert_eq!(tracks[2].part, Some(4));
        assert!(tracks[2].heights.is_empty());
    }

    #[test]
    fn story_selection_requires_an_analysed_part_and_a_valid_id() {
        use crate::instagram::Media::{Collection, Post, Story};
        use commands::post_selection;
        for index in [1, 23] {
            assert_eq!(
                post_selection(Some(Collection), Some(index), Some("Clip_7"))
                    .unwrap()
                    .as_deref(),
                Some("stories:Clip_7")
            );
        }
        for id in [None, Some(""), Some("a|b"), Some(".*")] {
            assert!(post_selection(Some(Collection), Some(2), id).is_err());
        }
        assert!(post_selection(Some(Collection), None, Some("Clip_7")).is_err());
        assert!(post_selection(Some(Collection), Some(0), Some("Clip_7")).is_err());
        assert!(post_selection(Some(Story), Some(1), Some("Clip_7")).is_err());
        assert_eq!(post_selection(Some(Story), None, None).unwrap(), None);
        assert_eq!(
            post_selection(Some(Post), Some(2), None)
                .unwrap()
                .as_deref(),
            Some("2")
        );
    }

    #[test]
    fn instagram_highlights_keep_the_selected_video_across_reordering() {
        let url = commands::download_url(
            "https://instagram.com/stories/highlights/17912345678901237?igsh=private#slide",
            true,
        )
        .unwrap();
        assert_eq!(
            url,
            "https://www.instagram.com/stories/highlights/17912345678901237/"
        );
        let entry = |index, id: &str, formats: Value, issue: Option<&'static str>| {
            commands::PlaylistEntryInfo {
                index: Some(index),
                id: id.into(),
                title: "Story".into(),
                url: url.clone(),
                audio_issue: issue,
                formats: commands::parse_formats(&json!({"formats": formats})),
                duration_sec: Some(8),
                uploader: None,
                thumb_url: Some("https://scontent.cdninstagram.com/cover.jpg?private=1".into()),
            }
        };
        let mp4 = json!([{"format_id":"direct","ext":"mp4","height":1280,"acodec":"aac"}]);
        let list = commands::PlaylistInfo {
            id: "17912345678901237".into(),
            title: "Voyage".into(),
            source: "instagram".into(),
            count: 8,
            uploader: None,
            thumb_url: None,
            entries: vec![
                entry(1, "pic", json!([]), None),
                entry(2, "music", mp4.clone(), Some("music")),
                entry(3, "Clip_A-7", mp4.clone(), None),
                entry(4, "a|b", mp4.clone(), None),
                entry(
                    5,
                    "muted",
                    json!([{"format_id":"v","height":720,"acodec":"none"}]),
                    None,
                ),
                entry(6, "Clip_A-7", mp4.clone(), None),
                entry(
                    7,
                    "sound",
                    json!([{"format_id":"a","ext":"m4a","vcodec":"none"}]),
                    None,
                ),
                entry(8, "ClipB", mp4, None),
            ],
        };
        let tracks = candidates(
            url.clone(),
            commands::AnalyzeUrlResponse {
                ok: true,
                playlist: Some(list),
                meta: None,
                reason: None,
            },
        );
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].part, Some(3));
        assert_eq!(tracks[1].part, Some(8));
        assert_eq!(tracks[0].heights, vec![1280]);
        assert!(tracks[0].thumbnail.is_none());
        assert!(tracks[0].preview.is_some());
        let mut job = DownloadJob::new(
            "id".into(),
            url,
            crate::state::Source::Instagram,
            TargetKind::Video,
        );
        job.playlist_items = Some("stories:Clip_A-7".into());
        assert!(duplicate(&job, &tracks[0], &TargetKind::Video, None));
        assert!(!duplicate(&job, &tracks[1], &TargetKind::Video, None));
        job.playlist_items = Some("3".into());
        assert!(!duplicate(&job, &tracks[0], &TargetKind::Video, None));
    }

    #[test]
    fn accept_numeric_quality_and_keep_legacy_choices() {
        for extra in ["", r#","quality":720"#] {
            let input = format!(
                r#"{{"action":"queue","items":[{{"ticket":"t","target":"video"{extra}}}]}}"#
            );
            assert!(matches!(
                serde_json::from_str::<Request>(&input),
                Ok(Request::Queue { .. })
            ));
        }
        for value in [r#""bv+ba""#, "-1", "720.5", "65536", r#"{"height":1080}"#] {
            let input = format!(
                r#"{{"action":"queue","items":[{{"ticket":"t","target":"video","quality":{value}}}]}}"#
            );
            assert!(serde_json::from_str::<Request>(&input).is_err());
        }
    }

    #[test]
    fn restrict_destinations_and_commands() {
        assert!(matches!(
            serde_json::from_str::<Request>(r#"{"action":"wake"}"#),
            Ok(Request::Wake {})
        ));
        for input in [
            r#"{"action":"wake","exe":"other.exe"}"#,
            r#"{"action":"show","args":["--other"]}"#,
            r#"{"action":"preview","ticket":"test","url":"https://example.com/other.jpg"}"#,
            r#"{"action":"exit"}"#,
        ] {
            assert!(serde_json::from_str::<Request>(input).is_err());
        }
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.4",
            "::1",
            "::ffff:127.0.0.1",
            "192.168.0.1",
            "100.64.0.1",
            "224.0.0.1",
        ] {
            assert!(!public_address(ip.parse().unwrap()));
        }
        assert!(public_address("8.8.8.8".parse().unwrap()));
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"analyze","url":"https://example.org","cookies":"x"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<Request>(
            r#"{"action":"queue","items":[{"url":"anything","target":"video"}]}"#
        )
        .is_err());
    }
    #[test]
    fn separate_parts_and_ignore_failed_transfers() {
        let mut track = sample_track();
        let mut job = DownloadJob::new(
            "id".into(),
            track.url.clone(),
            crate::state::Source::Twitter,
            TargetKind::Video,
        );
        job.playlist_items = Some("1".into());
        assert!(duplicate(&job, &track, &TargetKind::Video, None));
        assert!(!duplicate(&job, &track, &TargetKind::Audio, None));
        job.fmt = track.selector(&TargetKind::Video, Some(720));
        let other = track.selector(&TargetKind::Video, Some(1080)).unwrap();
        assert!(duplicate(
            &job,
            &track,
            &TargetKind::Video,
            job.fmt.as_deref()
        ));
        assert!(!duplicate(&job, &track, &TargetKind::Video, Some(&other)));
        track.part = Some(2);
        track.selection = Some("2".into());
        assert!(!duplicate(&job, &track, &TargetKind::Video, None));
        track.part = Some(1);
        track.selection = Some("1".into());
        job.state = JobState::Error;
        assert!(!duplicate(&job, &track, &TargetKind::Video, None));
    }
}
