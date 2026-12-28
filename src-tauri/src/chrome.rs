//! Chrome can request analysis and queue the resulting tickets. It cannot set
//! output paths, pass yt-dlp options, read the library or import browser cookies.
// On other systems the test build exercises the protocol without a Windows pipe.
#![cfg_attr(not(windows), allow(dead_code))]
#[cfg(windows)]
mod actions;
mod batch;
#[cfg(windows)]
mod desktop;
mod formats;
mod inventory;
mod motion;
#[cfg(windows)]
mod pipe;
mod preview;
#[cfg(windows)]
mod setup;
#[cfg(windows)]
pub use pipe::{native_host, prepare};

use crate::{
    commands::{
        self, AnalyzeUrlPayload, EnqueueDownloadMeta, EnqueueDownloadPayload, MediaFormatKind,
    },
    state::{AppState, DownloadJob, JobState, TargetKind},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

#[cfg(windows)]
#[tauri::command]
pub fn chrome_ready(app: AppHandle) {
    desktop::ready(&app)
}

#[cfg(windows)]
#[tauri::command]
pub fn chrome_quality(state: tauri::State<'_, AppState>, job: String) -> Option<Value> {
    batch::quality(&state, &job)
}

#[cfg(windows)]
#[tauri::command]
pub async fn chrome_status() -> Result<Value, String> {
    setup::status()
}

#[cfg(windows)]
#[tauri::command]
pub async fn chrome_test(app: AppHandle) -> Result<Value, String> {
    setup::test(&app).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn chrome_connect(app: AppHandle, operation: String) -> Result<Value, String> {
    setup::configure(&app, &operation)?;
    setup::test(&app).await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Ping,
    Hello {
        version: String,
    },
    Wake {},
    Show {},
    Settings {},
    Instagram {},
    Analyze {
        url: String,
        player: Option<u32>,
        players: Option<u32>,
    },
    Preview {
        ticket: String,
    },
    Audition {
        ticket: String,
    },
    Play {
        ticket: String,
        target: TargetKind,
    },
    Classify {
        ticket: String,
        target: TargetKind,
        playlist: String,
    },
    Queue {
        items: Vec<Choice>,
        destination: Option<Destination>,
    },
    Save {
        items: Vec<Choice>,
        playlist: Option<String>,
    },
    SavePage {
        url: String,
        title: String,
        kind: TargetKind,
        playlist: Option<String>,
        #[serde(default)]
        mobile: bool,
    },
    Receipt {
        id: String,
    },
    Transfers {
        id: String,
    },
    Mobile {
        items: Vec<Choice>,
    },
    MobileStatus {
        id: String,
    },
    Revoke {
        id: String,
    },
    Versions {},
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Destination {
    playlist: Option<String>,
    audio: Option<String>,
    video: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    ticket: String,
    target: TargetKind,
    // Only a resolution listed on this ticket or a supported MP3 encoding rate.
    // The extension never supplies a yt-dlp selector.
    quality: Option<u16>,
    // For the transfer summary only. Never used as a selector.
    preference: Option<u16>,
    #[serde(default)]
    manual: bool,
    format: Option<String>,
    language: Option<String>,
    #[serde(default)]
    another: bool,
}

#[derive(Clone)]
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
    hints: formats::Hints,
}

// Return public artwork only. Never hand the extension a signed media URL
// or a query from the user's logged-in session. Keep 50-item replies bounded.
fn public_thumbnail(raw: &str) -> Option<String> {
    let mut url = url::Url::parse(raw).ok()?;
    if crate::online::sensitive_url(&url)
        || url.scheme() != "https"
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
    fn same_entry(&self, video_id: Option<&str>, selection: Option<&str>) -> bool {
        if crate::media::html5::is_key(&self.id)
            || video_id.is_some_and(crate::media::html5::is_key)
        {
            video_id == Some(self.id.as_str())
        } else {
            self.selection.as_deref() == selection
        }
    }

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

use crate::online::public_ip as public_address;

async fn check_url(raw: &str) -> Option<String> {
    let normalized = crate::online::stable_url(raw).ok()?;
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

fn report_issue(response: &commands::AnalyzeUrlResponse) -> &'static str {
    let text = response
        .reason
        .as_deref()
        .unwrap_or_default()
        .to_lowercase();
    if text == "source_changed" {
        return "ambiguous";
    }
    if text.contains("drm")
        || response
            .meta
            .as_ref()
            .is_some_and(|m| !m.formats.is_empty() && m.formats.iter().all(|f| f.is_drm))
    {
        "protected"
    } else if text.contains("http error 410") {
        "removed"
    } else if text.contains("timed out")
        || text.contains("network")
        || text.contains("connection refused")
    {
        "network"
    } else if text.contains("yt-dlp introuvable") || text.contains("ffmpeg not found") {
        "engine"
    } else if text.contains("unsupported url") || text.contains("metadata incomplete") {
        "unavailable"
    } else {
        "unknown"
    }
}

fn candidates(
    url: String,
    response: commands::AnalyzeUrlResponse,
    page_chosen: bool,
) -> Vec<Track> {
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
        ) && !(page_chosen && list.count <= 50 && list.entries.len() <= 50)
            && !(cfg!(debug_assertions)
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
                    hints: formats::Hints::read(&item.formats, item.duration_sec),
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
        hints: formats::Hints::read(&media.formats, media.duration_sec),
    }]
}

fn duplicate(
    job: &DownloadJob,
    track: &Track,
    target: &TargetKind,
    explicit_format: Option<&str>,
) -> bool {
    if matches!(job.state, JobState::Error)
        || (matches!(job.state, JobState::Done) && !inventory::playable(job.path.as_deref()))
        || job.target.as_str() != target.as_str()
        || job.playlist_total.is_some()
        || explicit_format.is_some_and(|fmt| job.fmt.as_deref() != Some(fmt))
    {
        return false;
    }
    let same_part = track.same_entry(job.video_id.as_deref(), job.playlist_items.as_deref());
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

    async fn track(&self, ticket: &str) -> Option<Track> {
        Self::lookup(&*self.0.lock().await, ticket).cloned()
    }

    async fn analyze(
        &self,
        app: AppHandle,
        raw: &str,
        player: Option<u32>,
        players: Option<u32>,
    ) -> Value {
        // JavaScript can reorder the players without changing their count.
        // An ordinal alone never identifies a member of a multi-player page.
        // An explicit whole-page request (players = 0) returns the choices.
        if !matches!(
            (player, players),
            (None, None) | (None, Some(0)) | (Some(1), Some(1))
        ) {
            return json!({"error":"ambiguous"});
        }
        let Some(url) = check_url(raw).await else {
            return json!({"error":"address"});
        };
        let mut stream = None;
        if url::Url::parse(&url).ok().is_some_and(|u| {
            let path = u.path().to_ascii_lowercase();
            path.ends_with(".mpd") || path.ends_with(".m3u8")
        }) {
            let Ok(info) = crate::online::inspect_manifest(&url).await else {
                return json!({"error":"unavailable"});
            };
            if info.protected {
                return json!({"error":"protected"});
            }
            if info.live {
                return json!({"error":"live"});
            }
            if info.kind == "direct" {
                return json!({"error":"unavailable"});
            }
            stream = Some(info.kind);
        }
        let result =
            commands::analyze_url(app.clone(), AnalyzeUrlPayload { url: url.clone() }).await;
        let issue = report_issue(&result);
        let instagram = crate::instagram::media(&url);
        let unavailable = !result.ok
            && !matches!(
                result.reason.as_deref(),
                Some("INSTAGRAM_EMPTY" | "AUDIO_UNAVAILABLE" | "INSTAGRAM_MUSIC")
            );
        let count = result.playlist.as_ref().map(|list| list.count);
        let tracks = candidates(url, result, players.is_some());
        if player.is_some()
            && (count.is_some_and(|count| count != 1)
                || tracks.len() > 1
                || tracks
                    .first()
                    .is_some_and(|t| t.part.is_some_and(|part| part != 1)))
        {
            return json!({"error":"ambiguous"});
        }
        if tracks.is_empty() && instagram.is_some() {
            // Never send raw extractor errors or private session details to Chrome.
            return json!({"error": if unavailable { "instagram" } else { "instagram-empty" }});
        }
        if tracks.is_empty() {
            return json!({"error":issue});
        }
        let state = app.state::<AppState>();
        let mut items = Vec::new();
        let mut issued = Vec::new();
        for mut track in tracks {
            track.title = inventory::metadata(&track.title, "Média");
            track.artist = track
                .artist
                .map(|raw| inventory::metadata(&raw, ""))
                .filter(|value| !value.is_empty());
            let ticket = uuid::Uuid::new_v4().to_string();
            let copy_audio =
                track.audio && inventory::local_copy(&state, &track, &TargetKind::Audio).is_some();
            let copy_video =
                track.video && inventory::local_copy(&state, &track, &TargetKind::Video).is_some();
            items.push(json!({
                "ticket":ticket,
                "identity":inventory::identity(&track),
                "title":track.title.chars().take(180).collect::<String>(),
                "artist":track.artist.as_deref().unwrap_or_default().chars().take(80).collect::<String>(),
                "duration":track.duration,
                "part":track.part,
                "audio":track.audio,
                "video":track.video,
                "heights":track.heights,
                "thumbnail":track.thumbnail,
                "preview":track.preview.is_some(),
                "copies":{"audio":copy_audio,"video":copy_video},
                "stream":stream.as_deref().or(track.hints.stream).unwrap_or("direct"),
                "sourceBytes":track.hints.source_bytes,
                "sizes":track.hints.sizes,
                "languages":track.hints.languages,
                "unknownAudio":track.hints.unknown_audio,
                "originalAudio":track.hints.original_audio
            }));
            issued.push((ticket, Instant::now(), track));
        }
        let mut cache = self.0.lock().await;
        for entry in issued {
            if cache.len() >= 1000 {
                cache.pop_front();
            }
            cache.push_back(entry);
        }
        json!({"items":items,"count":count})
    }

    async fn submit(
        &self,
        app: AppHandle,
        items: Vec<Choice>,
        destination: Option<Destination>,
    ) -> Value {
        if items.is_empty() || items.len() > 50 {
            return json!({"error":"limit"});
        }
        let cache = self.0.lock().await;
        let state = app.state::<AppState>();
        let Ok(dest) = destination.unwrap_or_default().resolve(&state) else {
            return json!({"error":"destination"});
        };
        let sizes = items.iter().filter_map(|choice| {
            let track = Self::lookup(&cache, &choice.ticket)?;
            track.output(choice)?;
            Some((track, choice))
        });
        if let Err(error) = dest.check_space(&state, sizes) {
            return json!({"error":error});
        }
        let mut results = Vec::new();
        let jobs = state.queue_snapshot();
        let mut ids = Vec::new();
        let mut added: Vec<(&Track, &Choice)> = vec![];
        for choice in &items {
            let Some(track) = Self::lookup(&cache, &choice.ticket) else {
                results.push("expired");
                continue;
            };
            let Some(output) = track.output(choice) else {
                results.push("format");
                continue;
            };
            let explicit = choice.quality.map(|_| output.selector.as_str());
            if (!choice.another && inventory::local_copy(&state, track, &choice.target).is_some())
                || jobs.iter().any(|job| {
                    !matches!(job.state, JobState::Done)
                        && duplicate(job, track, &choice.target, explicit)
                })
                || added.iter().any(|(item, previous)| {
                    item.url == track.url
                        && track.same_entry(Some(&item.id), item.selection.as_deref())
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
                audio_fmt: output.audio,
                video_fmt: output.video,
                format_id: Some(output.selector),
                meta: Some(EnqueueDownloadMeta {
                    video_id: Some(track.id.clone()),
                    title: Some(track.title.clone()),
                    duration_sec: track.duration,
                    uploader: track.artist.clone(),
                    thumb_url: track.thumbnail.clone(),
                    license_label: None,
                }),
                playlist: None,
                playlist_id: dest.playlist.clone(),
                folder_id: dest.folder(&choice.target).map(str::to_owned),
            };
            if let Ok(receipt) =
                commands::enqueue_part(app.clone(), state.clone(), payload, track.part).await
            {
                ids.push(receipt.id);
                added.push((track, choice));
                results.push("queued");
            } else {
                results.push("failed");
            }
        }
        let duplicates = results.iter().filter(|r| **r == "duplicate").count();
        let failed = results.len() - ids.len() - duplicates;
        let choices = added
            .into_iter()
            .map(|(track, choice)| batch::Quality::new(track, choice))
            .collect();
        let receipt = batch::Batch::store(&state, ids, duplicates, failed, choices);
        json!({"results":results,"receipt":receipt})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn sample_track() -> Track {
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
            hints: Default::default(),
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
            "https://pbs.twimg.com/%74oken/session-secret/clip.jpg",
            "https://pbs.twimg.com/photo?AWSAccessKeyId=secret",
            "https://pbs.twimg.com/photo?apiKey=secret",
            "https://pbs.twimg.com/photo?hdntl=secret",
            "https://pbs.twimg.com/photo?access-token=secret",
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
        // The desktop needs per-entry quality metadata. The native panel
        // response is separately checked by scripts/chrome-native.mjs.
        let desktop = serde_json::to_value(&list).unwrap();
        assert_eq!(desktop["entries"][0]["formats"][0]["height"], 360);
        assert_eq!(desktop["entries"][1]["formats"][0]["height"], 720);
        assert!(desktop["entries"][3].get("formats").is_none());
        let tracks = candidates(
            "https://x.com/a/status/12".into(),
            commands::AnalyzeUrlResponse {
                ok: true,
                playlist: Some(list),
                meta: None,
                reason: None,
            },
            false,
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
            false,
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
    fn accept_only_scoped_panel_actions_and_ticket_options() {
        for request in [
            json!({"action":"hello","version":"1.2.1"}),
            json!({"action":"settings"}),
            json!({"action":"analyze","url":"https://example.org/post","player":2,"players":2}),
            json!({"action":"receipt","id":"batch"}),
            json!({"action":"transfers","id":"batch"}),
            json!({"action":"instagram"}),
            json!({"action":"audition","ticket":"ticket"}),
            json!({"action":"play","ticket":"ticket","target":"video"}),
            json!({"action":"classify","ticket":"ticket","target":"audio","playlist":"abc"}),
            json!({"action":"save","items":[{"ticket":"ticket","target":"audio"}],"playlist":"abc"}),
            json!({"action":"savepage","url":"https://example.org/post","title":"Titre","kind":"audio"}),
            json!({"action":"savepage","url":"https://example.org/post","title":"Titre","kind":"video","mobile":true}),
            json!({"action":"mobile","items":[{"ticket":"ticket","target":"audio"}]}),
            json!({"action":"mobilestatus","id":"batch"}),
            json!({"action":"revoke","id":"batch"}),
            json!({"action":"queue","items":[{"ticket":"ticket","target":"video","quality":360,
                "format":"mp4","language":"fr","another":true}],"destination":{"playlist":"abc","video":"video-id"}}),
        ] {
            assert!(
                serde_json::from_value::<Request>(request.clone()).is_ok(),
                "{request}"
            );
        }
        for request in [
            json!({"action":"play","id":"secret"}),
            json!({"action":"settings","files":true}),
            json!({"action":"audition","ticket":"ok","url":"https://other.example/"}),
            json!({"action":"save","items":[{"ticket":"a","target":"audio","title":"wrong"}]}),
            json!({"action":"savepage","url":"https://example.org","kind":"video","title":"Titre","cookies":"no"}),
            json!({"action":"queue","items":[],"destination":{"path":"C:/private"}}),
            json!({"action":"queue","items":[{"ticket":"ok","target":"video","selector":"best"}]}),
            json!({"action":"mobile","items":[],"device":"arbitrary"}),
            json!({"action":"savepage","url":"https://example.org/post","title":"Titre","kind":"video","mobile":"phoneID"}),
            json!({"action":"savepage","url":"https://example.org/post","title":"Titre","kind":"video","mobile":true,"device":"phoneID"}),
        ] {
            assert!(
                serde_json::from_value::<Request>(request.clone()).is_err(),
                "{request}"
            );
        }
    }

    #[test]
    fn downloaded_copies_require_both_a_live_file_and_the_right_post_part() {
        let track = sample_track();
        let mut job = DownloadJob::new(
            "x".into(),
            track.url.clone(),
            crate::state::Source::Twitter,
            TargetKind::Video,
        );
        job.state = JobState::Done;
        job.playlist_items = Some("1".to_owned());
        assert!(
            !duplicate(&job, &track, &TargetKind::Video, None),
            "A deleted file cannot block a replacement"
        );
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("export.mp4");
        job.path = Some(path.to_string_lossy().into_owned());
        std::fs::write(path, b"content").unwrap();
        assert!(duplicate(&job, &track, &TargetKind::Video, None));
        assert!(!duplicate(&job, &track, &TargetKind::Audio, None));
        job.playlist_items = Some("2".to_owned());
        assert!(!duplicate(&job, &track, &TargetKind::Video, None));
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
