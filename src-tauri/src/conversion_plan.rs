use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ConversionTarget {
    pub container: String,
    #[serde(rename = "vcodec")]
    pub video_codec: Option<String>,
    #[serde(rename = "acodec")]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub params: ConversionTargetParams,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct ConversionTargetParams {
    #[serde(rename = "videoPreset")]
    pub video_preset: Option<String>,
    #[serde(rename = "videoCrf")]
    pub video_crf: Option<u32>,
    #[serde(rename = "maxHeight")]
    pub max_height: Option<u32>,
    #[serde(rename = "fps")]
    pub fps: Option<u32>,
    #[serde(rename = "audioBitrate")]
    pub audio_bitrate: Option<u32>,
    #[serde(rename = "audioVbrQuality")]
    pub audio_vbr_quality: Option<u32>,
    #[serde(rename = "sampleRate")]
    pub sample_rate: Option<u32>,
    #[serde(rename = "channels")]
    pub channels: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct ConversionOptions {
    #[serde(rename = "remux")]
    pub remux: Option<bool>,
    #[serde(rename = "loudnorm")]
    pub loudnorm: Option<bool>,
    #[serde(rename = "copySubs")]
    pub copy_subs: Option<bool>,
    #[serde(rename = "copyChapters")]
    pub copy_chapters: Option<bool>,
    #[serde(rename = "maxHeight")]
    pub max_height: Option<u32>,
    #[serde(rename = "fps")]
    pub fps: Option<u32>,
    #[serde(rename = "crf")]
    pub crf: Option<u32>,
    #[serde(rename = "preset")]
    pub preset: Option<String>,
    #[serde(rename = "abitrate")]
    pub audio_bitrate: Option<u32>,
    #[serde(rename = "vbrq")]
    pub audio_vbr_quality: Option<u32>,
    #[serde(rename = "ar")]
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ConversionOutput {
    pub dir: String,
    pub template: String,
    #[serde(default)]
    pub overwrite: bool,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ConversionPlan {
    #[serde(rename = "sourcePath")]
    pub source_path: String,
    pub target: ConversionTarget,
    pub out: ConversionOutput,
    #[serde(default)]
    pub options: ConversionOptions,
}
