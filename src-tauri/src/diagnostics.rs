use serde::Serialize;
use tauri::AppHandle;

use crate::media::{probe_binary, BinaryKind, BinaryStatus};

#[derive(Debug, Serialize)]
pub struct DiagnosticsSnapshot {
    pub app_version: String,
    pub tauri_version: String,
    pub os: String,
    pub arch: String,
    pub yt_dlp: BinaryStatus,
    pub ffmpeg: BinaryStatus,
    pub libvlc: BinaryStatus,
}

pub fn collect(app: &AppHandle) -> DiagnosticsSnapshot {
    DiagnosticsSnapshot {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        tauri_version: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        yt_dlp: probe_binary(app, BinaryKind::YtDlp),
        ffmpeg: probe_binary(app, BinaryKind::Ffmpeg),
        libvlc: probe_binary(app, BinaryKind::LibVlc),
    }
}
