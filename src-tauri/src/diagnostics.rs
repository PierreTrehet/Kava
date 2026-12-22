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
    pub ffprobe: BinaryStatus,
    pub mpv: BinaryStatus,
}

pub async fn collect(app: &AppHandle) -> DiagnosticsSnapshot {
    let (yt_dlp, ffmpeg, ffprobe, mpv) = tokio::join!(
        probe_binary(app, BinaryKind::YtDlp),
        probe_binary(app, BinaryKind::Ffmpeg),
        probe_binary(app, BinaryKind::Ffprobe),
        probe_binary(app, BinaryKind::Mpv),
    );
    DiagnosticsSnapshot {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        tauri_version: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        yt_dlp,
        ffmpeg,
        ffprobe,
        mpv,
    }
}
