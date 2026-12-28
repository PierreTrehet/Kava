//! Explicit, read-only local measurement. The FFmpeg child is killed on cancellation.
use crate::{
    media::{self, BinaryKind},
    organizer::registered,
    process::bounded_output,
    state::AppState,
};
use parking_lot::Mutex;
use serde::Serialize;
use std::{path::Path, process::Command};
use tauri::{AppHandle, State};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Analysis(Mutex<Option<(String, oneshot::Sender<()>)>>);

struct Session<'a>(&'a Analysis);

impl Drop for Session<'_> {
    fn drop(&mut self) {
        self.0 .0.lock().take();
    }
}

impl Analysis {
    fn begin(&self, id: String) -> Result<(Session<'_>, oneshot::Receiver<()>), String> {
        let mut active = self.0.lock();
        if active.is_some() {
            return Err("Analyse déjà en cours.".into());
        }
        let (tx, rx) = oneshot::channel();
        *active = Some((id, tx));
        Ok((Session(self), rx))
    }

    fn cancel(&self, id: &str) {
        let mut active = self.0.lock();
        if let Some((running, tx)) = active.as_mut() {
            if running == id {
                // Retain the busy slot until bounded_output has dropped its child guard.
                let (replacement, _) = oneshot::channel();
                let _ = std::mem::replace(tx, replacement).send(());
            }
        }
    }
}

#[derive(Serialize)]
pub struct Measurement {
    gain: f64,
    peak: f64,
    duration: f64,
}

fn analysis_value(stderr: &str, field: &str) -> Option<f64> {
    stderr.lines().rev().find_map(|line| {
        let (tag, data) = line.split_once("] ")?;
        if !tag.starts_with("[Parsed_volumedetect_") {
            return None;
        }
        data.strip_prefix(field)?
            .trim()
            .strip_suffix(" dB")?
            .parse::<f64>()
            .ok()
            .filter(|v| (-100.0..=0.0).contains(v))
    })
}

fn measurement(stderr: &[u8], progress: &[u8]) -> Option<Measurement> {
    let data = String::from_utf8_lossy(stderr);
    let mean = analysis_value(&data, "mean_volume:")?;
    let max = analysis_value(&data, "max_volume:")?;
    if mean <= -85.0 || max < mean {
        return None;
    }
    let micros = String::from_utf8_lossy(progress)
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("out_time_us=")?.parse::<u64>().ok())
        .unwrap_or_default();
    Some(Measurement {
        gain: -19.0 - mean,
        peak: 10f64.powf(max / 20.0),
        duration: micros as f64 / 1_000_000.0,
    })
}

fn analyze_args(ffmpeg: &Path, local: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-v",
        "info",
        "-protocol_whitelist",
        "file,pipe",
        "-threads",
        "2",
        "-i",
    ])
    .arg(local)
    .args([
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-filter_threads",
        "1",
        "-af",
        "volumedetect",
        "-stats_period",
        "2",
        "-progress",
        "pipe:1",
        "-f",
        "null",
        "-",
    ]);
    cmd
}

#[tauri::command]
pub async fn player_analyze_level(
    app: AppHandle,
    state: State<'_, AppState>,
    analysis: State<'_, Analysis>,
    id: String,
) -> Result<Option<Measurement>, String> {
    let (_session, cancel) = analysis.begin(id.clone())?;
    let state = state.inner().clone();
    let file = tokio::task::spawn_blocking(move || registered(&state, id))
        .await
        .map_err(|_| "Fichier inaccessible".to_string())??;
    let ffmpeg = media::binary_path(&app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    let result = tokio::select! {
        biased;
        _ = cancel => return Ok(None),
        out = bounded_output(analyze_args(&ffmpeg, &file), 600, 256 * 1024) => out,
    };
    result
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| measurement(&out.stderr, &out.stdout))
        .map(Some)
        .ok_or_else(|| "Niveau sonore indisponible.".into())
}

#[tauri::command]
pub fn player_cancel_analysis(analysis: State<'_, Analysis>, id: String) {
    analysis.cancel(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_requested_analysis_can_be_interrupted() {
        let lock = Analysis::default();
        let (guard, mut rx) = lock.begin("a".into()).unwrap();
        lock.cancel("b");
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        assert!(lock.begin("b".into()).is_err());
        lock.cancel("a");
        rx.await.unwrap();
        assert!(lock.begin("b".into()).is_err());
        drop(guard);
        assert!(lock.begin("b".into()).is_ok());
    }

    #[test]
    fn ffmpeg_levels_reach_the_same_rms_without_overwriting_the_source() {
        let quiet = b"[Parsed_volumedetect_0 @ 0] mean_volume: -29.1 dB\n[Parsed_volumedetect_0 @ 0] max_volume: -26.1 dB";
        let loud = b"[Parsed_volumedetect_0 @ 0] mean_volume: -12.9 dB\n[Parsed_volumedetect_0 @ 0] max_volume: -9.9 dB";
        let a = measurement(quiet, b"out_time_us=1000\nout_time_us=3525000\n").unwrap();
        let b = measurement(loud, b"out_time_us=3000000\n").unwrap();
        assert!((a.gain - 10.1).abs() < 0.001);
        assert!((b.gain + 6.1).abs() < 0.001);
        assert!((a.gain - 29.1 - (b.gain - 12.9)).abs() < 0.001);
        assert!((b.peak - 0.3199).abs() < 0.001);
        assert_eq!(a.duration, 3.525);
        let cmd = analyze_args(Path::new("ffmpeg"), Path::new("titre local.flac"));
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy()).collect();
        assert!(args
            .windows(2)
            .any(|w| w == ["-protocol_whitelist", "file,pipe"]));
        assert!(args.windows(2).any(|w| w == ["-i", "titre local.flac"]));
        assert!(args.windows(2).any(|w| w == ["-map", "0:a:0"]));
        assert!(args.ends_with(&["-f".into(), "null".into(), "-".into()]));
    }

    #[test]
    fn metadata_and_non_finite_silent_or_missing_values_are_not_analysis() {
        for v in ["-91.0", "NaN", "inf", "4.0", "abc"] {
            let err = format!("[Parsed_volumedetect_0 @ 0] mean_volume: {v} dB\n[Parsed_volumedetect_0 @ 0] max_volume: -4.0 dB");
            assert!(measurement(err.as_bytes(), b"").is_none());
        }
        let spoof = b"    mean_volume: -10 dB\n    max_volume: -1 dB";
        assert!(measurement(spoof, b"").is_none());
        assert!(measurement(b"", b"").is_none());
    }
}
