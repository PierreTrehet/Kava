//! Time-limited controls bound to this playback session. No saved timer.
use crate::{
    media::{self, BinaryKind},
    organizer::registered,
    process::bounded_output,
    state::AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use serde::Serialize;
use std::{path::Path, process::Command, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct SleepClock {
    expected: Mutex<Option<String>>,
    worker: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl SleepClock {
    fn replace(&self, next: Option<(String, u64)>) -> Result<(), String> {
        if next.as_ref().is_some_and(|(key, ms)| {
            key.is_empty() || key.len() > 80 || !(1..=86_400_000).contains(ms)
        }) {
            return Err("Minuteur invalide.".into());
        }
        *self.expected.lock() = next.map(|(k, _)| k);
        Ok(())
    }
    fn take(&self, key: &str) -> bool {
        let mut expected = self.expected.lock();
        if expected.as_deref() != Some(key) {
            return false;
        }
        *expected = None;
        true
    }
}

#[tauri::command]
pub async fn listening_sleep(
    app: AppHandle,
    clock: State<'_, SleepClock>,
    timer: Option<(String, u64)>,
) -> Result<(), String> {
    let mut worker = clock.worker.lock();
    clock.replace(timer.clone())?;
    if let Some(old) = worker.take() {
        old.abort();
    }
    if let Some((key, ms)) = timer {
        *worker = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            // The WebView can throttle timers while hidden. mpv is paused here
            // even if the window is minimized and its event loop is delayed.
            let _ = tokio::task::spawn_blocking(move || {
                let state = app.state::<AppState>();
                let mut player = state.player();
                if !app.state::<SleepClock>().take(&key) {
                    return;
                }
                let _ = player.pause();
                drop(player);
                let _ = app.emit("kava-sleep", key);
            })
            .await;
        }));
    }
    Ok(())
}

#[tauri::command]
pub async fn player_speed(state: State<'_, AppState>, speed: f64) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || state.player().speed(speed).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tags {
    duration_sec: Option<u64>,
    chapters: Vec<media::Chapter>,
    gain: media::ReplayGain,
    streams: Vec<media::ProbeStream>,
}
#[tauri::command]
pub async fn listening_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Tags, String> {
    let file = registered(&state, id)?;
    let m = media::prepare_conversion(&app, &file)
        .await
        .map_err(|_| "Informations indisponibles".to_string())?
        .meta;
    Ok(Tags {
        duration_sec: m.duration_sec,
        chapters: m.chapters,
        gain: m.gain,
        streams: m.streams,
    })
}

fn picture_args(binary: &Path, file: &Path, at: f64) -> Result<Command, String> {
    if !(0.0..=31_536_000.).contains(&at) {
        return Err("Instant invalide".into());
    }
    let mut cmd = Command::new(binary);
    cmd.args([
        "-v",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        "file,pipe",
        "-threads",
        "2",
        "-ss",
    ])
    .arg(format!("{at:.3}"))
    .arg("-i")
    .arg(file)
    .args([
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-dn",
        "-frames:v",
        "1",
        "-vf",
        "scale=240:135:force_original_aspect_ratio=decrease",
        "-q:v",
        "5",
        "-threads",
        "1",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
    ]);
    Ok(cmd)
}
static PREVIEW: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[tauri::command]
pub async fn listening_picture(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    at: f64,
) -> Result<String, String> {
    let _guard = PREVIEW
        .try_acquire()
        .map_err(|_| "Aperçu en cours".to_string())?;
    let file = registered(&state, id)?;
    let ffmpeg = media::binary_path(&app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    let cmd = picture_args(&ffmpeg, &file, at)?;
    let output = bounded_output(cmd, 5, 512 * 1024)
        .await
        .map_err(|_| "Aperçu indisponible".to_string())?;
    if !output.status.success() || !output.stdout.starts_with(&[255, 216, 255]) {
        return Err("Aperçu indisponible".into());
    }
    Ok(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(output.stdout)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replaced_or_cancelled_timer_cannot_pause_the_new_session() {
        let clock = SleepClock::default();
        assert!(clock.replace(Some(("a".into(), 0))).is_err());
        assert!(clock.replace(Some(("a".into(), 500_000_000))).is_err());
        clock.replace(Some(("a".into(), 900_000))).unwrap();
        clock.replace(Some(("b".into(), 1_800_000))).unwrap();
        assert!(!clock.take("a"));
        assert!(clock.take("b"));
        assert!(!clock.take("b"));
        clock.replace(Some(("c".into(), 1000))).unwrap();
        clock.replace(None).unwrap();
        assert!(!clock.take("c"));
    }
    #[test]
    fn valid_playback_speed_is_bounded_even_without_an_active_player() {
        let mut player = crate::player::PlayerController::new();
        assert!(player.speed(f64::NAN).is_err());
        assert!(player.speed(-1.).is_err());
        assert!(player.speed(1.4).is_ok());
    }
    #[test]
    fn thumbnails_use_one_small_frame_and_cannot_seek_forever() {
        let args = picture_args(
            std::path::Path::new("ffmpeg"),
            std::path::Path::new("clip with space.mp4"),
            121.1,
        )
        .unwrap();
        assert!(args.get_args().any(|s| s == "121.100"));
        assert!(args.get_args().any(|s| s == "mjpeg"));
        assert!(args
            .get_args()
            .any(|s| s == "scale=240:135:force_original_aspect_ratio=decrease"));
        assert!(picture_args(
            std::path::Path::new("ffmpeg"),
            std::path::Path::new("local"),
            f64::INFINITY
        )
        .is_err());
    }
}
