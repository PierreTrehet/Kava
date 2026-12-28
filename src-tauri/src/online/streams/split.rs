//! Two representations of the same saved video. Shaka gets an in-memory
//! presentation with opaque routes. Each request stays on the native side of
//! the existing broker, with its own headers, size, validators and byte cache.
use super::{
    source, web_url, Playback, Resolved, SavedLink, Value, EXPIRED, MAX_SEGMENT, PROTECTED,
};
use crate::online::ManifestInfo;

mod hls;
#[cfg(test)]
mod tests;

pub(super) const MASTER: &str = "https://kava.invalid/paired";
const VIDEO: &str = "https://kava.invalid/picture";
const AUDIO: &str = "https://kava.invalid/sound";
const UNUSABLE: &str =
    "La source ne fournit pas deux pistes synchronisables. Réessayez la lecture en ligne.";

#[derive(PartialEq, Eq, Clone, Copy)]
enum Mode {
    Mp4,
    Hls,
    Dash,
}

fn codec(value: &Value) -> Option<&str> {
    let s = value.as_str()?;
    (s.len() <= 48
        && s.split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric())))
    .then_some(s)
}

fn pair(data: &Value, mode: Mode) -> Option<(&Value, &Value)> {
    if data["has_drm"] == true || data["is_live"] == true {
        return None;
    }
    let eligible = |v: &&Value| {
        if v["has_drm"] == true
            || v["is_live"] == true
            || !v["url"].as_str().is_some_and(|u| web_url(u).is_ok())
        {
            return false;
        }
        let protocol = v["protocol"].as_str().unwrap_or("https");
        match mode {
            Mode::Mp4 => {
                matches!(protocol, "https" | "http")
                    && v["fragments"].is_null()
                    && matches!(v["ext"].as_str(), Some("mp4" | "m4a" | "m4v"))
            }
            Mode::Hls | Mode::Dash => {
                v["manifest_url"]
                    .as_str()
                    .is_some_and(|u| web_url(u).is_ok())
                    && if mode == Mode::Hls {
                        matches!(protocol, "m3u8" | "m3u8_native")
                    } else {
                        matches!(protocol, "http_dash_segments" | "dash")
                    }
            }
        }
    };
    let formats = data["formats"].as_array()?;
    let audio = formats
        .iter()
        .filter(eligible)
        .filter(|f| {
            f["vcodec"] == "none"
                && f["acodec"] != "none"
                && (mode != Mode::Mp4
                    || codec(&f["acodec"]).is_some_and(|n| n.starts_with("mp4a.")))
        })
        .max_by_key(|f| {
            (
                f["language_preference"].as_i64().unwrap_or(0),
                f["acodec"] == "mp4a.40.2",
                f["abr"].as_f64().unwrap_or_default() as u32,
                f["tbr"].as_f64().unwrap_or_default() as u32,
            )
        })?;
    let video = formats
        .iter()
        .filter(eligible)
        .filter(|f| {
            f["acodec"] == "none"
                && f["url"] != audio["url"]
                && (mode == Mode::Mp4 || f["manifest_url"] == audio["manifest_url"])
                && codec(&f["vcodec"]).is_some_and(|n| {
                    n != "none"
                        && (mode != Mode::Mp4
                            || n.starts_with("avc1.")
                            || n.starts_with("av01.")
                            || n.starts_with("vp09."))
                })
        })
        .max_by_key(|f| {
            let h = f["height"].as_u64().unwrap_or_default();
            (
                codec(&f["vcodec"]).is_some_and(|n| n.starts_with("avc1.")),
                h <= 1080,
                h,
                f["tbr"].as_f64().unwrap_or_default() as u32,
            )
        })?;
    Some((video, audio))
}

// Fragmented MP4 places its segment index after the initialization boxes.
// Decline unindexed files instead of downloading the entire media to find one.
fn index(head: &[u8]) -> Result<(usize, usize), String> {
    let mut offset = 0;
    let mut movie = false;
    while let Some(prefix) = head.get(offset..).and_then(|rest| rest.get(..8)) {
        let length = u32::from_be_bytes(prefix[..4].try_into().unwrap()) as usize;
        if length < 8 {
            break;
        }
        let end = offset
            .checked_add(length)
            .filter(|n| *n <= head.len())
            .ok_or(UNUSABLE)?;
        let tag = &prefix[4..];
        if offset == 0 && tag != b"ftyp" {
            break;
        }
        match tag {
            b"pssh" => return Err(PROTECTED.into()),
            b"moov" => {
                if head[offset + 8..end]
                    .windows(4)
                    .any(|t| matches!(t, b"pssh" | b"encv" | b"enca"))
                {
                    return Err(PROTECTED.into());
                }
                movie = true;
            }
            b"sidx" if movie => return Ok((offset, end - 1)),
            b"moof" | b"mdat" => break,
            _ => (),
        }
        offset = end;
    }
    Err(UNUSABLE.into())
}

fn rate(format: &Value, fallback: u32) -> u32 {
    format["tbr"]
        .as_f64()
        .filter(|r| *r > 0.0)
        .map(|r| (r * 1000.0) as u32)
        .unwrap_or(fallback)
        .max(1)
}

fn dash(
    video: &Value,
    audio: &Value,
    seconds: f64,
    vi: (usize, usize),
    ai: (usize, usize),
) -> String {
    let mut mpd = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" mediaPresentationDuration="PT{seconds}S" minBufferTime="PT1.5S"><Period start="PT0S">"#
    );
    for (kind, alias, (first, last), format, field, fallback) in [
        ("video", VIDEO, vi, video, "vcodec", 2000000),
        ("audio", AUDIO, ai, audio, "acodec", 128000),
    ] {
        let bandwidth = rate(format, fallback);
        let codecs = codec(&format[field]).expect("verified MP4 codec");
        let mut size = String::new();
        if kind == "video" {
            for field in ["width", "height"] {
                if let Some(n) = format[field].as_u64().filter(|n| *n > 0 && *n <= 32768) {
                    size.push_str(&format!(r#" {field}="{n}""#))
                }
            }
        }
        mpd.push_str(&format!(r#"<AdaptationSet contentType="{kind}" mimeType="{kind}/mp4"><Representation id="{kind}" codecs="{codecs}" bandwidth="{bandwidth}"{size}><BaseURL>{alias}</BaseURL><SegmentBase indexRange="{first}-{last}"><Initialization range="0-{}"/></SegmentBase></Representation></AdaptationSet>"#,first-1));
    }
    mpd.push_str("</Period></MPD>");
    mpd
}

async fn mp4_track(
    data: &Value,
    link: &SavedLink,
    track: &Value,
) -> Result<(Playback, (usize, usize)), String> {
    let (mut session, info) = Playback::open(link.clone(), source(data, track, false)?).await?;
    if info.kind != "direct" || session.size == 0 {
        return Err(UNUSABLE.into());
    }
    let bytes = &session.blocks.get_mut().front().ok_or(UNUSABLE)?.1;
    let layout = index(bytes)?;
    Ok((session, layout))
}

pub(super) struct Companion {
    pub(super) audio: Playback,
    master: Vec<u8>,
    hls: Option<[hls::Rendition; 2]>,
}

async fn mp4(
    data: &Value,
    card: &SavedLink,
    video: &Value,
    audio: &Value,
) -> Result<Resolved, String> {
    let duration = data["duration"]
        .as_f64()
        .or_else(|| card.duration_sec.map(|n| n as f64))
        .filter(|t| *t > 0.0 && t.is_finite())
        .ok_or(UNUSABLE)?;
    let (v, a) = tokio::join!(mp4_track(data, card, video), mp4_track(data, card, audio));
    if [v.as_ref().err(), a.as_ref().err()]
        .into_iter()
        .flatten()
        .any(|e| e == PROTECTED)
    {
        return Err(PROTECTED.into());
    }
    let (mut picture, vi) = v?;
    let (sound, ai) = a?;
    picture.mime = "application/dash+xml".into();
    picture.companion = Some(Box::new(Companion {
        audio: sound,
        hls: None,
        master: dash(video, audio, duration, vi, ai).into_bytes(),
    }));
    Ok((
        picture,
        ManifestInfo {
            kind: "dash".into(),
            protected: false,
            live: false,
        },
    ))
}

pub(super) async fn open(
    data: &Value,
    card: &SavedLink,
    mut reason: String,
) -> Result<Resolved, String> {
    // Prefer a native VOD presentation when advertised. A pair of HTTP
    // files may accept the initial ranges but not arbitrary seeks.
    if let Some((video, audio)) = pair(data, Mode::Hls) {
        match hls::open(data, card, video, audio).await {
            Ok(resolved) => return Ok(resolved),
            Err(err) if err == PROTECTED => return Err(err),
            Err(err) => reason = err,
        }
    }
    if let Some((video, audio)) = pair(data, Mode::Mp4) {
        match mp4(data, card, video, audio).await {
            Ok(resolved) => return Ok(resolved),
            Err(err) if err == PROTECTED => return Err(err),
            Err(err) => reason = err,
        }
    }
    // A DASH master already describes both representations.
    if let Some((video, _)) = pair(data, Mode::Dash) {
        let (session, info) = Playback::open(card.clone(), source(data, video, true)?).await?;
        if info.kind == "dash" {
            return Ok((session, info));
        }
    }
    Err(reason)
}

// Index/initialization/media requests must all reference one of the two
// aliases, and must be bounded by both the selected file and the IPC cap.
fn span(range: Option<&str>, size: u64) -> Result<(u64, u64), String> {
    let (first, last) = range
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'))
        .ok_or(EXPIRED)?;
    let start = first.parse::<u64>().map_err(|_| EXPIRED)?;
    let end = last.parse::<u64>().map_err(|_| EXPIRED)?;
    if end >= size || start > end || end - start >= MAX_SEGMENT as u64 {
        return Err(EXPIRED.into());
    }
    Ok((start, end))
}

impl Companion {
    pub(super) async fn serve(
        &self,
        picture: &Playback,
        route: &str,
        range: Option<&str>,
        manifest: bool,
    ) -> Result<Vec<u8>, String> {
        if manifest && route == MASTER && range.is_none() {
            return Ok(self.master.clone());
        }
        if let Some(tracks) = &self.hls {
            for (alias, track, source) in [
                (VIDEO, &tracks[0], &picture.source),
                (AUDIO, &tracks[1], &self.audio.source),
            ] {
                if let Some(suffix) = route.strip_prefix(alias) {
                    return track.serve(source, suffix, range, manifest).await;
                }
            }
            return Err(EXPIRED.into());
        }
        let selected = match (route, manifest) {
            (VIDEO, false) => picture,
            (AUDIO, false) => &self.audio,
            _ => return Err(EXPIRED.into()),
        };
        let (first, last) = span(range, selected.size)?;
        selected.read(first, last).await
    }
}
