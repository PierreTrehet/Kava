//! VOD fallback for a master with separate audio renditions. Expose exactly
//! the chosen video and its associated audio, not every language and quality.
use super::super::{bounded, Source, MAX_MANIFEST, MAX_SEGMENT};
use super::{
    source, web_url, Companion, Playback, Resolved, SavedLink, Value, AUDIO, EXPIRED, PROTECTED,
    UNUSABLE, VIDEO,
};
use crate::online::{
    classify_manifest, hls_attribute as attr, hls_variants, ManifestInfo, MAX_MANIFESTS, TOO_MANY,
};
use url::Url;

const MIME: &str = "application/vnd.apple.mpegurl";
// Cap the expanded size separately. A long common directory may be repeated
// thousands of times even in a small playlist of relative paths.
const ADDRESS_BUDGET: usize = 8 * 1024 * 1024;
const MAX_PARTS: usize = 24_000;

pub(super) struct Choice {
    pub video: Url,
    pub audio: Url,
    pub master: String,
}

fn check(bytes: &[u8]) -> Result<&str, String> {
    let info = classify_manifest(MIME, bytes)?;
    if info.protected {
        return Err(PROTECTED.into());
    }
    if info.live || info.kind != "hls" {
        return Err(UNUSABLE.into());
    }
    Ok(std::str::from_utf8(bytes)
        .map_err(|_| UNUSABLE)?
        .trim_start_matches('\u{feff}'))
}

fn location(root: &Url, part: &str) -> Result<Url, String> {
    if part.is_empty() || part.len() > 8192 || part.contains("{$") {
        return Err(UNUSABLE.into());
    }
    let url = root.join(part).map_err(|_| UNUSABLE)?;
    if url == *root {
        return Err(UNUSABLE.into());
    }
    web_url(url.as_str())
}

pub(super) fn choose(root: &Url, bytes: &[u8]) -> Result<Choice, String> {
    let text = check(bytes)?;
    hls_variants(root, bytes)?;
    let lines = text.lines().map(str::trim).filter(|s| !s.is_empty());
    if lines
        .clone()
        .filter(|s| s.starts_with("#EXT-X-MEDIA:") || s.starts_with("#EXT-X-STREAM-INF:"))
        .count()
        > MAX_MANIFESTS * 4
    {
        return Err(TOO_MANY.into());
    }
    let sounds: Vec<_> = lines
        .clone()
        .filter_map(|s| s.strip_prefix("#EXT-X-MEDIA:"))
        .filter(|s| attr(s, "TYPE") == Some("AUDIO") && attr(s, "URI").is_some())
        .collect();
    let mut pending = None;
    let mut best = None;
    for line in lines {
        if let Some(attrs) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            pending = Some(attrs);
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        let Some(attrs) = pending.take() else {
            continue;
        };
        let (Some(group), Some(codecs), Some(rate)) = (
            attr(attrs, "AUDIO"),
            attr(attrs, "CODECS"),
            attr(attrs, "BANDWIDTH").and_then(|n| n.parse::<u32>().ok()),
        ) else {
            continue;
        };
        if codecs.len() > 96
            || !codecs
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"., ".contains(&b))
        {
            continue;
        }
        let Some(audio) = sounds
            .iter()
            .filter(|s| attr(s, "GROUP-ID") == Some(group))
            .max_by_key(|s| {
                (
                    attr(s, "DEFAULT") == Some("YES"),
                    attr(s, "AUTOSELECT") == Some("YES"),
                )
            })
        else {
            continue;
        };
        let height = attr(attrs, "RESOLUTION")
            .and_then(|v| v.split_once('x'))
            .and_then(|(_, h)| h.parse::<u32>().ok())
            .unwrap_or_default();
        let priority = (codecs.contains("avc1."), height <= 1080, height, rate);
        if best.as_ref().is_some_and(|(p, _)| *p >= priority) {
            continue;
        }
        let audio = location(root, attr(audio, "URI").ok_or(UNUSABLE)?)?;
        let video = location(root, line)?;
        if video == audio {
            continue;
        }
        let master = format!(
            r#"#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Original",DEFAULT=YES,AUTOSELECT=YES,URI="{AUDIO}.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH={rate},CODECS="{codecs}",AUDIO="sound"
{VIDEO}.m3u8
"#
        );
        best = Some((
            priority,
            Choice {
                video,
                audio,
                master,
            },
        ));
    }
    best.map(|(_, v)| v).ok_or_else(|| UNUSABLE.into())
}

pub(super) struct Rendition {
    pub list: Vec<u8>,
    pub parts: Vec<(Url, &'static str)>,
}

pub(super) fn leaf(root: &Url, bytes: &[u8], alias: &str) -> Result<Rendition, String> {
    let text = check(bytes)?;
    if !hls_variants(root, bytes)?.is_empty() {
        return Err(UNUSABLE.into());
    }
    let mut parts = vec![];
    let mut list = String::new();
    let mut has_media = false;
    let mut pending = false;
    let mut remaining = ADDRESS_BUDGET;
    let fragmented = text.contains("#EXT-X-MAP:");
    let mut segment = |uri: &str, init: bool| -> Result<String, String> {
        let path = location(root, uri)?;
        remaining = remaining.checked_sub(path.as_str().len()).ok_or(UNUSABLE)?;
        if parts.len() >= MAX_PARTS {
            return Err(UNUSABLE.into());
        }
        let ext = match path.path().rsplit('.').next() {
            Some("m4s") => "m4s",
            Some("mp4") => "mp4",
            Some("m4a") => "m4a",
            Some("aac") => "aac",
            Some("mp3") => "mp3",
            Some("ts") => "ts",
            _ if init => "mp4",
            _ if fragmented => "m4s",
            _ => "ts",
        };
        let hidden = format!("{}/{}.{}", alias, parts.len(), ext);
        parts.push((path, ext));
        Ok(hidden)
    };
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(v) = line.strip_prefix("#EXTINF:") {
            if pending {
                return Err(UNUSABLE.into());
            }
            pending = true;
            let seconds = v.split(',').next().ok_or(UNUSABLE)?;
            if !seconds
                .parse::<f64>()
                .is_ok_and(|s| s.is_finite() && s > 0.0)
            {
                return Err(UNUSABLE.into());
            }
            list.push_str(&format!("#EXTINF:{seconds},"));
        } else if let Some(attrs) = line.strip_prefix("#EXT-X-MAP:") {
            let uri = segment(attr(attrs, "URI").ok_or(UNUSABLE)?, true)?;
            list.push_str(&format!(r#"#EXT-X-MAP:URI="{uri}""#));
            if let Some(range) = attr(attrs, "BYTERANGE") {
                if !range.bytes().all(|b| b.is_ascii_digit() || b == b'@') {
                    return Err(UNUSABLE.into());
                }
                list.push_str(&format!(r#",BYTERANGE="{range}""#));
            }
        } else if !line.starts_with('#') {
            if !pending {
                return Err(UNUSABLE.into());
            }
            pending = false;
            list.push_str(&segment(line, false)?);
            has_media = true;
        } else if matches!(
            line,
            "#EXTM3U"
                | "#EXT-X-ENDLIST"
                | "#EXT-X-DISCONTINUITY"
                | "#EXT-X-INDEPENDENT-SEGMENTS"
                | "#EXT-X-PLAYLIST-TYPE:VOD"
        ) || line.split_once(':').is_some_and(|(tag, n)| {
            matches!(
                tag,
                "#EXT-X-TARGETDURATION"
                    | "#EXT-X-MEDIA-SEQUENCE"
                    | "#EXT-X-VERSION"
                    | "#EXT-X-BYTERANGE"
                    | "#EXT-X-DISCONTINUITY-SEQUENCE"
            ) && n.bytes().all(|b| b.is_ascii_digit() || b == b'@')
        }) {
            list.push_str(line);
        } else {
            continue;
        }
        list.push('\n');
        if list.len() > MAX_MANIFEST {
            return Err(UNUSABLE.into());
        }
    }
    if pending || !has_media {
        return Err(UNUSABLE.into());
    }
    Ok(Rendition {
        list: list.into_bytes(),
        parts,
    })
}

async fn playlist(source: &Source, url: Url) -> Result<(Url, Vec<u8>), String> {
    let response = source.fetch(url, None, None).await?;
    let url = response.url().clone();
    Ok((url, bounded(response, MAX_MANIFEST).await?))
}

pub(super) async fn open(
    data: &Value,
    card: &SavedLink,
    video: &Value,
    audio: &Value,
) -> Result<Resolved, String> {
    let mut picture = source(data, video, true)?;
    let mut sound = source(data, audio, true)?;
    let (root, bytes) = playlist(&picture, picture.url.clone()).await?;
    let choice = choose(&root, &bytes)?;
    let ((v_url, v_list), (a_url, a_list)) = tokio::try_join!(
        playlist(&picture, choice.video),
        playlist(&sound, choice.audio)
    )?;
    let lists = [leaf(&v_url, &v_list, VIDEO)?, leaf(&a_url, &a_list, AUDIO)?];
    picture.url = v_url;
    sound.url = a_url;
    let mut main = Playback::new(card.clone(), picture, MIME.to_owned());
    main.companion = Some(Box::new(Companion {
        master: choice.master.into_bytes(),
        audio: Playback::new(card.clone(), sound, MIME.to_owned()),
        hls: Some(lists),
    }));
    Ok((
        main,
        ManifestInfo {
            kind: "hls".into(),
            live: false,
            protected: false,
        },
    ))
}

impl Rendition {
    pub(super) fn part(&self, suffix: &str) -> Option<&Url> {
        let (n, ext) = suffix.strip_prefix('/')?.split_once('.')?;
        let index = n.parse::<usize>().ok()?;
        let (url, expected) = self.parts.get(index)?;
        (ext == *expected && n == index.to_string()).then_some(url)
    }

    pub(super) async fn serve(
        &self,
        source: &Source,
        suffix: &str,
        range: Option<&str>,
        manifest: bool,
    ) -> Result<Vec<u8>, String> {
        if manifest && suffix == ".m3u8" && range.is_none() {
            return Ok(self.list.clone());
        }
        if manifest {
            return Err(EXPIRED.into());
        }
        let url = self.part(suffix).ok_or(EXPIRED)?;
        let stream = source.fetch(url.clone(), range, None).await?;
        bounded(stream, MAX_SEGMENT).await
    }
}
