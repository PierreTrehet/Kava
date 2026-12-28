//! Browser requests contain a choice, never an extractor expression.
use super::{Choice, Track};
use crate::{
    commands::{MediaFormat, MediaFormatKind},
    state::{AudioFormat, TargetKind, VideoFormat},
};
use std::collections::BTreeMap;

#[derive(Clone, Default)]
pub(super) struct Hints {
    pub sizes: BTreeMap<u16, u64>,
    pub source_bytes: Option<u64>,
    pub languages: Vec<String>,
    pub stream: Option<&'static str>,
    pub unknown_audio: bool,
    pub original_audio: bool,
    pub audio_rate: Option<u16>,
}

fn bytes(format: &MediaFormat, duration: Option<u64>) -> Option<u64> {
    format
        .filesize
        .or(format.filesize_approx)
        .or_else(|| {
            let rate = format.tbr.or(format.abr).or(format.vbr)?;
            (rate.is_finite() && rate > 0.0).then_some((rate * 125.0 * duration? as f64) as u64)
        })
        .filter(|size| *size > 0)
}

impl Hints {
    pub(super) fn read(formats: &[MediaFormat], duration: Option<u64>) -> Self {
        use MediaFormatKind::*;
        let has_audio_track = formats.iter().any(|f| !f.is_drm && f.kind == Audio);
        let tracks: Vec<_> = formats
            .iter()
            .filter(|f| !f.is_drm && f.kind == if has_audio_track { Audio } else { Progressive })
            .collect();
        let rate = if let [only] = tracks.as_slice() {
            only.abr
                .or(if has_audio_track { only.tbr } else { None })
                .filter(|n| n.is_finite() && *n >= 1. && *n <= u16::MAX as f64)
                .map(|n| n.round() as u16)
        } else {
            None
        };
        let mut output = Self {
            original_audio: has_audio_track,
            unknown_audio: formats.is_empty()
                || !has_audio_track
                    && tracks.iter().any(|f| {
                        f.acodec.is_none()
                            && f.audio_channels.unwrap_or_default() == 0
                            && f.abr.unwrap_or_default() == 0.
                    }),
            audio_rate: rate,
            ..Default::default()
        };
        let audio = formats
            .iter()
            .filter(|f| !f.is_drm && f.kind == Audio)
            .filter_map(|f| bytes(f, duration))
            .max();
        for f in formats
            .iter()
            .filter(|f| !f.is_drm && matches!(f.kind, Audio | Video | Progressive))
        {
            if let Some(language) = f.language.as_ref().filter(|v| valid_language(v)) {
                if f.kind != Video
                    && output.languages.len() < 20
                    && !output.languages.contains(language)
                {
                    output.languages.push(language.clone());
                }
            }
            let protocol = f.protocol.as_deref().unwrap_or_default();
            if protocol.contains("m3u8") {
                output.stream = Some("hls")
            } else if protocol.contains("dash") {
                output.stream = Some("dash")
            }
            let Some(mut value) = bytes(f, duration) else {
                continue;
            };
            if f.kind == Video {
                value = value.saturating_add(audio.unwrap_or_default())
            }
            output.source_bytes = Some(output.source_bytes.unwrap_or_default().max(value));
            if let Some(height) = f
                .height
                .and_then(|v| u16::try_from(v).ok())
                .filter(|h| *h > 0)
            {
                let old = output.sizes.entry(height).or_default();
                *old = (*old).max(value);
            }
        }
        output.languages.sort();
        output
    }
}

fn valid_language(raw: &str) -> bool {
    (1..=24).contains(&raw.len())
        && raw
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

pub(super) struct Output {
    pub selector: String,
    pub audio: Option<AudioFormat>,
    pub video: Option<VideoFormat>,
}

impl Track {
    pub(super) fn required_bytes(&self, choice: &Choice) -> u64 {
        let source = self.hints.source_bytes.unwrap_or_default();
        match choice.target {
            TargetKind::Audio => {
                let estimate = self
                    .duration
                    .unwrap_or_default()
                    .saturating_mul(choice.quality.unwrap_or(320) as u64)
                    .saturating_mul(125);
                source.max(estimate)
            }
            TargetKind::Video => choice
                .quality
                .and_then(|q| self.hints.sizes.get(&q))
                .copied()
                .unwrap_or(source),
        }
    }

    pub(super) fn output(&self, choice: &Choice) -> Option<Output> {
        let mut selector = self.selector(&choice.target, choice.quality)?;
        let format = choice.format.as_deref();
        let mut output = Output {
            selector: String::new(),
            audio: None,
            video: None,
        };
        match choice.target {
            TargetKind::Audio if format == Some("original") => {
                if !self.hints.original_audio
                    || choice.quality.is_some()
                    || choice.language.is_some()
                {
                    return None;
                }
                selector = "bestaudio".into();
            }
            TargetKind::Audio => {
                let fmt = AudioFormat::from_str(format.unwrap_or("mp3"))?;
                if choice.language.is_some()
                    || choice.quality.is_some() && !matches!(fmt, AudioFormat::Mp3)
                {
                    return None;
                }
                output.audio = Some(fmt);
            }
            TargetKind::Video => {
                let fmt = VideoFormat::from_str(format.unwrap_or("mp4"))?;
                if matches!(
                    crate::instagram::media(&self.url),
                    Some(crate::instagram::Media::Story | crate::instagram::Media::Collection)
                ) && !matches!(fmt, VideoFormat::Mp4)
                {
                    return None;
                }
                if let Some(language) = choice.language.as_deref() {
                    if !self.audio
                        || !valid_language(language)
                        || !self.hints.languages.iter().any(|l| l == language)
                    {
                        return None;
                    }
                    let height = choice
                        .quality
                        .map(|h| format!("[height={h}]"))
                        .unwrap_or_default();
                    selector = format!(
                        "bv{height}+ba[language={language}]/b{height}[language={language}]"
                    );
                }
                output.video = Some(fmt);
            }
        }
        output.selector = selector;
        Some(output)
    }

    pub(super) fn saved(&self, target: &TargetKind) -> crate::online::SavedLink {
        crate::online::SavedLink {
            url: self.url.clone(),
            title: self.title.clone(),
            uploader: self.artist.clone().unwrap_or_default(),
            duration_sec: self.duration,
            kind: target.as_str().into(),
            artwork_path: self.thumbnail.clone(),
            part: self.part,
            video_id: (!self.id.is_empty()).then(|| self.id.clone()),
            ..Default::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chrome::tests::sample_track;
    use serde_json::json;

    #[test]
    fn original_audio_requires_a_separate_track_and_never_reencodes() {
        let mut track = sample_track();
        let mut pick: Choice =
            serde_json::from_value(json!({"ticket":"ok","target":"audio","format":"original"}))
                .unwrap();
        assert!(track.output(&pick).is_none());
        let formats = crate::commands::parse_formats(&json!({"formats":[
            {"format_id":"a","vcodec":"none","acodec":"opus","ext":"webm","abr":135}
        ]}));
        track.hints = Hints::read(&formats, Some(60));
        let out = track.output(&pick).unwrap();
        assert_eq!(out.selector, "bestaudio");
        assert!(out.audio.is_none());
        pick.quality = Some(192);
        assert!(track.output(&pick).is_none());
    }

    #[test]
    fn quality_space_and_language_require_the_analyzed_tracks() {
        let formats = crate::commands::parse_formats(&json!({"formats":[
            {"format_id":"v","height":720,"acodec":"none","vcodec":"avc1","filesize":1000},
            {"format_id":"a","vcodec":"none","acodec":"aac","language":"fr","filesize":250},
            {"format_id":"other","height":360,"vcodec":"avc1","acodec":"aac","tbr":32},
            {"format_id":"private","height":720,"vcodec":"avc1","has_drm":true,"language":"secret","filesize":700000},
            {"format_id":"bad","vcodec":"none","language":"en]/best","acodec":"aac"}
        ]}));
        let mut track = sample_track();
        track.hints = Hints::read(&formats, Some(10));
        assert_eq!(track.hints.sizes[&720], 1250);
        assert_eq!(track.hints.sizes[&360], 40000);
        assert_eq!(track.hints.languages, ["fr"]);
        let mut pick: Choice = serde_json::from_value(
            json!({"ticket":"ok","target":"video","language":"fr","quality":720}),
        )
        .unwrap();
        assert_eq!(track.required_bytes(&pick), 1250);
        let selector = track.output(&pick).unwrap().selector;
        assert!(selector
            .split('/')
            .all(|s| s.contains("height=720") && s.contains("language=fr")));
        pick.language = Some("en]/best".into());
        assert!(track.output(&pick).is_none());
        pick.language = None;
        pick.format = Some("exe".into());
        assert!(track.output(&pick).is_none());
        let mut input = track.saved(&TargetKind::Audio);
        assert_eq!(input.part, Some(1));
        assert_eq!(input.kind, "audio");
        assert!(input.id.is_empty());
        input.url.clear();
        assert!(crate::online::stable_url(&input.url).is_err());
    }
}
