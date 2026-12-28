pub(crate) mod mix;
#[cfg(any(windows, test))]
mod transport;

#[cfg(windows)]
use crate::process::JobHandle;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
use std::path::Path;

#[cfg(target_os = "windows")]
use std::{
    process::{Child, Command, Stdio},
    thread,
    time::Duration,
};

use anyhow::{anyhow, Result};
use serde::Serialize;
#[cfg(target_os = "windows")]
use serde_json::{json, Value};
#[cfg(target_os = "windows")]
use std::fs::OpenOptions;
#[cfg(target_os = "windows")]
use std::os::windows::fs::OpenOptionsExt;
use tauri::{AppHandle, Manager};
use tracing::warn;
#[cfg(target_os = "windows")]
use uuid::Uuid;

#[cfg(target_os = "windows")]
use crate::media;
#[cfg(target_os = "windows")]
use crate::media::BinaryKind;
#[cfg(target_os = "windows")]
use crate::process::configure_background_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Audio,
    Video,
}

impl MediaKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            MediaKind::Audio => "audio",
            MediaKind::Video => "video",
        }
    }
}

impl From<&str> for MediaKind {
    fn from(value: &str) -> Self {
        match value {
            "video" => MediaKind::Video,
            _ => MediaKind::Audio,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PlayerSnapshot {
    pub path: String,
    pub kind: String,
    pub state: String,
    #[serde(rename = "positionMs")]
    pub position_ms: i64,
    #[serde(rename = "durationMs")]
    pub duration_ms: i64,
    pub volume: i32,
    #[serde(rename = "usingVlc")]
    pub using_vlc: bool,
    pub engine: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub joined: Option<mix::Joined>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PlaybackState {
    Idle,
    Playing,
    Paused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BackendKind {
    None,
    Html,
    Mpv,
}

impl BackendKind {
    fn engine_label(self) -> &'static str {
        match self {
            BackendKind::None => "none",
            BackendKind::Html => "mediaElement",
            BackendKind::Mpv => "mpv",
        }
    }
}

pub struct PlayerController {
    mpv_context: Option<MpvContext>,
    mpv_unavailable: bool,
    html_context: HtmlContext,
    backend: BackendKind,
    cached_volume: i32,
}

impl PlayerController {
    pub fn new() -> Self {
        Self {
            mpv_context: None,
            mpv_unavailable: false,
            html_context: HtmlContext::new(),
            backend: BackendKind::None,
            cached_volume: 80,
        }
    }

    fn ensure_mpv(&mut self, app: &AppHandle) -> Result<&mut MpvContext> {
        #[cfg(debug_assertions)]
        if crate::isolated_ui_test() && std::env::var("KAVA_FORCE_HTML").as_deref() == Ok("1") {
            return Err(anyhow!("HTML fallback requested by isolated test"));
        }
        if self.mpv_unavailable {
            return Err(anyhow!("mpv previously marked unavailable"));
        }
        #[cfg(windows)]
        if self
            .mpv_context
            .as_mut()
            .is_some_and(|ctx| ctx.process.try_wait().ok().flatten().is_some())
        {
            self.mpv_context = None;
        }
        if self.mpv_context.is_none() {
            match MpvContext::create(app, self.cached_volume) {
                Ok(context) => {
                    self.mpv_context.replace(context);
                }
                Err(error) => {
                    self.mpv_unavailable = true;
                    return Err(error);
                }
            }
        }
        Ok(self.mpv_context.as_mut().expect("mpv context must exist"))
    }

    pub fn load(
        &mut self,
        app: &AppHandle,
        path: &str,
        kind: MediaKind,
        start_ms: u64,
        gain_db: f64,
    ) -> Result<PlayerSnapshot> {
        anyhow::ensure!((-24.0..=12.0).contains(&gain_db), "Gain incorrect.");
        if path.trim().is_empty() {
            return Err(anyhow!("Chemin média vide"));
        }

        let target = Path::new(path);
        if !target.exists() {
            return Err(anyhow!("Fichier introuvable: {}", path));
        }

        app.asset_protocol_scope().allow_file(target)?;

        let cached_volume = self.cached_volume;

        match self.attempt_mpv(app, path, kind, cached_volume, start_ms, gain_db) {
            Ok(snapshot) => {
                self.backend = BackendKind::Mpv;
                return Ok(snapshot);
            }
            Err(_) => {
                warn!(
                    target = "kava",
                    "mpv cannot play this file, trying the HTML media element"
                );
                // An individual unsupported file must not disable mpv for the session.
                self.mpv_context = None;
            }
        }

        self.backend = BackendKind::Html;
        self.html_context.load(path, kind);
        self.html_context.seek(start_ms as i64)?;
        self.html_context.set_volume(cached_volume);
        Ok(self.html_context.snapshot(BackendKind::Html, cached_volume))
    }

    pub fn play(&mut self) -> Result<PlayerSnapshot> {
        match self.backend {
            BackendKind::Mpv => {
                let context = self
                    .mpv_context
                    .as_mut()
                    .ok_or_else(|| anyhow!("mpv non initialisé"))?;
                context.play()?;
                Ok(context.snapshot(BackendKind::Mpv, self.cached_volume))
            }
            BackendKind::Html => {
                self.html_context.play()?;
                Ok(self
                    .html_context
                    .snapshot(BackendKind::Html, self.cached_volume))
            }
            BackendKind::None => Err(anyhow!("Aucun média chargé")),
        }
    }

    pub fn pause(&mut self) -> Result<PlayerSnapshot> {
        match self.backend {
            BackendKind::Mpv => {
                let context = self
                    .mpv_context
                    .as_mut()
                    .ok_or_else(|| anyhow!("mpv non initialisé"))?;
                context.pause()?;
                Ok(context.snapshot(BackendKind::Mpv, self.cached_volume))
            }
            BackendKind::Html => {
                self.html_context.pause()?;
                Ok(self
                    .html_context
                    .snapshot(BackendKind::Html, self.cached_volume))
            }
            BackendKind::None => Err(anyhow!("Aucun média chargé")),
        }
    }

    pub fn stop(&mut self) -> Result<PlayerSnapshot> {
        match self.backend {
            BackendKind::Mpv => {
                if let Some(context) = self.mpv_context.as_mut() {
                    context.stop()?;
                    Ok(context.snapshot(BackendKind::Mpv, self.cached_volume))
                } else {
                    Ok(PlayerSnapshot::idle_with_volume(self.cached_volume))
                }
            }
            BackendKind::Html => {
                self.html_context.stop();
                Ok(self
                    .html_context
                    .snapshot(BackendKind::Html, self.cached_volume))
            }
            BackendKind::None => Ok(PlayerSnapshot::idle_with_volume(self.cached_volume)),
        }
    }

    pub fn seek(&mut self, position_ms: i64) -> Result<PlayerSnapshot> {
        match self.backend {
            BackendKind::Mpv => {
                let context = self
                    .mpv_context
                    .as_mut()
                    .ok_or_else(|| anyhow!("mpv non initialisé"))?;
                context.seek(position_ms)?;
                Ok(context.snapshot(BackendKind::Mpv, self.cached_volume))
            }
            BackendKind::Html => {
                self.html_context.seek(position_ms)?;
                Ok(self
                    .html_context
                    .snapshot(BackendKind::Html, self.cached_volume))
            }
            BackendKind::None => Err(anyhow!("Aucun média chargé")),
        }
    }

    pub fn set_volume(&mut self, volume: i32) -> Result<PlayerSnapshot> {
        let clamped = volume.clamp(0, 100);
        self.cached_volume = clamped;

        match self.backend {
            BackendKind::Mpv => {
                if let Some(context) = self.mpv_context.as_mut() {
                    context.set_volume(clamped)?;
                    Ok(context.snapshot(BackendKind::Mpv, self.cached_volume))
                } else {
                    Ok(PlayerSnapshot::idle_with_volume(self.cached_volume))
                }
            }
            BackendKind::Html => {
                self.html_context.set_volume(clamped);
                Ok(self
                    .html_context
                    .snapshot(BackendKind::Html, self.cached_volume))
            }
            BackendKind::None => Ok(PlayerSnapshot::idle_with_volume(self.cached_volume)),
        }
    }

    pub fn speed(&mut self, value: f64) -> Result<()> {
        anyhow::ensure!((0.25..=3.0).contains(&value), "Vitesse de lecture invalide");
        #[cfg(windows)]
        if matches!(self.backend, BackendKind::Mpv) {
            if let Some(context) = self.mpv_context.as_mut() {
                context.send_simple(json!({"command":["set_property","speed",value]}))?;
            }
        }
        Ok(())
    }

    pub fn snapshot(&mut self) -> PlayerSnapshot {
        match self.backend {
            BackendKind::Mpv => self
                .mpv_context
                .as_mut()
                .map(|ctx| ctx.snapshot(BackendKind::Mpv, self.cached_volume))
                .unwrap_or_else(|| PlayerSnapshot::idle_with_volume(self.cached_volume)),
            BackendKind::Html => self
                .html_context
                .snapshot(BackendKind::Html, self.cached_volume),
            BackendKind::None => PlayerSnapshot::idle_with_volume(self.cached_volume),
        }
    }

    fn attempt_mpv(
        &mut self,
        app: &AppHandle,
        path: &str,
        kind: MediaKind,
        volume: i32,
        start_ms: u64,
        gain_db: f64,
    ) -> Result<PlayerSnapshot> {
        let context = self.ensure_mpv(app)?;
        context.load_media(path, kind, start_ms, gain_db)?;
        Ok(context.snapshot(BackendKind::Mpv, volume))
    }
}

struct HtmlContext {
    current_path: Option<String>,
    current_kind: MediaKind,
    state: PlaybackState,
    position_ms: i64,
    duration_ms: i64,
    volume: i32,
}

impl HtmlContext {
    fn new() -> Self {
        Self {
            current_path: None,
            current_kind: MediaKind::Audio,
            state: PlaybackState::Idle,
            position_ms: 0,
            duration_ms: 0,
            volume: 80,
        }
    }

    fn load(&mut self, path: &str, kind: MediaKind) {
        self.current_path = Some(path.to_string());
        self.current_kind = kind;
        self.state = PlaybackState::Paused;
        self.position_ms = 0;
        self.duration_ms = 0;
    }

    fn play(&mut self) -> Result<()> {
        if self.current_path.is_none() {
            return Err(anyhow!("Aucun média chargé"));
        }
        self.state = PlaybackState::Playing;
        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        if self.current_path.is_none() {
            return Err(anyhow!("Aucun média chargé"));
        }
        self.state = PlaybackState::Paused;
        Ok(())
    }

    fn stop(&mut self) {
        self.state = PlaybackState::Idle;
        self.current_path = None;
        self.current_kind = MediaKind::Audio;
        self.position_ms = 0;
        self.duration_ms = 0;
    }

    fn seek(&mut self, position_ms: i64) -> Result<()> {
        if self.current_path.is_none() {
            return Err(anyhow!("Aucun média chargé"));
        }
        self.position_ms = position_ms.max(0);
        Ok(())
    }

    fn set_volume(&mut self, volume: i32) {
        self.volume = volume.clamp(0, 100);
    }

    fn snapshot(&self, backend: BackendKind, _requested_volume: i32) -> PlayerSnapshot {
        match &self.current_path {
            Some(path) => PlayerSnapshot {
                path: path.clone(),
                kind: self.current_kind.as_str().into(),
                state: match self.state {
                    PlaybackState::Idle => "idle".into(),
                    PlaybackState::Playing => "playing".into(),
                    PlaybackState::Paused => "paused".into(),
                },
                position_ms: self.position_ms,
                duration_ms: self.duration_ms,
                volume: self.volume.clamp(0, 100),
                using_vlc: false,
                joined: None,
                engine: backend.engine_label().to_string(),
            },
            None => PlayerSnapshot {
                path: String::new(),
                kind: MediaKind::Audio.as_str().into(),
                state: "idle".into(),
                position_ms: 0,
                duration_ms: 0,
                volume: self.volume.clamp(0, 100),
                using_vlc: false,
                joined: None,
                engine: backend.engine_label().to_string(),
            },
        }
    }
}

// Keep the user's cursor while paused. Depending on the output buffer,
// mpv can report the last audible time instead of the requested position.
// In keep-open mode eof-reached can also precede the end of audio output.
#[cfg(any(windows, test))]
#[derive(Default)]
struct MpvClock {
    pause_requested: bool,
    cursor: Option<i64>,
}

#[cfg(any(windows, test))]
impl MpvClock {
    fn seek(&mut self, position: i64) {
        self.cursor = self.pause_requested.then_some(position.max(0));
    }

    fn play(&mut self) {
        self.pause_requested = false;
        self.cursor = None;
    }

    fn read(&self, reported: i64, duration: i64, paused: bool, eof: bool) -> (i64, bool) {
        let position = if paused {
            self.cursor.unwrap_or(reported)
        } else {
            reported
        };
        let position = if duration > 0 {
            position.min(duration)
        } else {
            position
        };
        (position.max(0), paused && eof && !self.pause_requested)
    }
}

#[cfg(test)]
#[test]
fn paused_seek_is_stable_until_play_and_does_not_skip_the_track() {
    let mut clock = MpvClock {
        pause_requested: true,
        cursor: None,
    };
    clock.seek(720_550);
    assert_eq!(
        clock.read(720_398, 5_613_000, true, false),
        (720_550, false)
    );
    clock.seek(550);
    assert_eq!(clock.read(407, 1000, true, true), (550, false));
    clock.seek(1050);
    assert_eq!(clock.read(999, 1000, true, true), (1000, false));
    clock.play();
    assert_eq!(clock.read(616, 1000, false, true), (616, false));
    assert_eq!(clock.read(1000, 1000, true, true), (1000, true));
    clock.pause_requested = true;
    assert_eq!(clock.read(600, 1000, true, false), (600, false));
}

#[cfg(target_os = "windows")]
struct MpvContext {
    _job: JobHandle,
    process: Child,
    pipe: transport::Transport,
    current_path: Option<String>,
    kind: MediaKind,
    clock: MpvClock,
    mix: mix::MixState,
    volume: i32,
}

#[cfg(target_os = "windows")]
impl MpvContext {
    fn create(app: &AppHandle, initial_volume: i32) -> Result<Self> {
        let mpv_path = media::binary_path(app, BinaryKind::Mpv)
            .ok_or_else(|| anyhow!("mpv introuvable. Ajoutez mpv.exe dans resources/bin."))?;

        let command = Command::new(mpv_path);
        #[cfg(debug_assertions)]
        let command = {
            let mut command = command;
            if crate::isolated_ui_test() {
                command.arg("--ao=null");
            }
            command
        };
        Self::launch(command, initial_volume)
    }

    fn launch(mut command: Command, initial_volume: i32) -> Result<Self> {
        let pipe_name = format!(r"\\.\pipe\kava-mpv-{}", Uuid::new_v4());
        configure_background_command(&mut command);
        command
            .arg("--no-terminal")
            .arg("--no-config")
            .arg("--no-ytdl")
            .arg("--load-scripts=no")
            .arg("--access-references=no")
            .arg("--quiet")
            .arg("--idle=yes")
            .arg("--keep-open=yes")
            .arg("--gapless-audio=yes")
            .arg("--prefetch-playlist=yes")
            .arg("--force-window=no")
            .arg("--no-video")
            .arg("--pause")
            .arg(format!("--input-ipc-server={}", pipe_name));
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        let job = JobHandle::new_kill_on_close()?;
        let mut process = command.spawn().map_err(|err| anyhow!(err))?;
        if let Err(err) = job.assign_process(process.as_raw_handle()) {
            let _ = process.kill();
            return Err(err);
        }

        let writer = Self::connect_pipe(&pipe_name, &mut process)?;
        let reader = {
            let reader_file = writer
                .try_clone()
                .map_err(|err| anyhow!("Impossible de dupliquer le canal mpv: {}", err))?;
            reader_file
        };

        let mut context = Self {
            _job: job,
            process,
            pipe: transport::Transport::new(reader, writer)?,
            current_path: None,
            kind: MediaKind::Audio,
            clock: MpvClock {
                pause_requested: true,
                cursor: None,
            },
            mix: mix::MixState::default(),
            volume: initial_volume.clamp(0, 100),
        };

        context.set_volume(initial_volume)?;

        Ok(context)
    }

    fn connect_pipe(path: &str, process: &mut Child) -> Result<std::fs::File> {
        let mut attempts = 0;
        loop {
            match OpenOptions::new()
                .read(true)
                .write(true)
                .share_mode(0x1 | 0x2)
                .open(path)
            {
                Ok(file) => return Ok(file),
                Err(err) => {
                    if process.try_wait()?.is_some() {
                        return Err(anyhow!("mpv n’a pas démarré"));
                    }
                    if attempts > 40 {
                        let _ = process.kill();
                        return Err(anyhow!("mpv IPC indisponible: {}", err));
                    }
                    attempts += 1;
                    thread::sleep(Duration::from_millis(50));
                }
            }
        }
    }

    fn load_media(
        &mut self,
        path: &str,
        kind: MediaKind,
        start_ms: u64,
        gain_db: f64,
    ) -> Result<()> {
        if !Path::new(path).exists() {
            return Err(anyhow!("Fichier introuvable: {}", path));
        }

        // mpv fills an audio buffer even while paused. Apply the level before it decodes sample one.
        let mix = mix::MixState::starting(gain_db)?;
        let filters = mix.filters();
        // Start only this file at the saved position. The next song starts normally.
        let load = if start_ms == 0 {
            json!({ "command": ["loadfile", path, "replace", -1, {"af": filters}] })
        } else {
            let offset = format!("{:.3}", start_ms as f64 / 1000.);
            json!({ "command": ["loadfile", path, "replace", -1, {"start": offset, "af": filters}] })
        };
        let replies = self.exchange(vec![
            load,
            json!({ "command": ["set_property", "pause", true] }),
            json!({ "command": ["set_property", "volume", self.volume] }),
        ])?;
        anyhow::ensure!(
            replies.iter().all(|r| r["error"] == "success"),
            "Chargement mpv impossible"
        );

        self.current_path = Some(path.to_string());
        self.kind = kind;
        self.mix = mix;
        self.clock.pause_requested = true;
        self.clock.seek(start_ms as i64);
        Ok(())
    }

    fn play(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["set_property", "pause", false] }))?;
        self.clock.play();
        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["set_property", "pause", true] }))?;
        self.clock.pause_requested = true;
        Ok(())
    }

    fn stop(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["stop"] }))?;
        self.current_path = None;
        self.clock = MpvClock::default();
        self.mix = mix::MixState::default();
        Ok(())
    }

    fn seek(&mut self, position_ms: i64) -> Result<()> {
        let target = (position_ms.max(0) as f64) / 1000.0;
        self.send_simple(json!({ "command": ["seek", target, "absolute+exact"] }))?;
        self.clock.seek(position_ms);
        Ok(())
    }

    fn set_volume(&mut self, volume: i32) -> Result<()> {
        let clamped = volume.clamp(0, 100);
        self.send_simple(json!({ "command": ["set_property", "volume", clamped] }))?;
        self.volume = clamped;
        Ok(())
    }

    fn snapshot(&mut self, backend: BackendKind, fallback_volume: i32) -> PlayerSnapshot {
        if self.current_path.is_none() {
            let mut snapshot = PlayerSnapshot::idle_with_volume(fallback_volume);
            snapshot.engine = backend.engine_label().to_string();
            return snapshot;
        }

        let path = self.current_path.clone().unwrap_or_default();
        let kind = self.kind.as_str().to_string();
        let mut fields = vec!["time-pos", "duration", "pause", "eof-reached"];
        if self.mix.queued() {
            fields.push("path");
        }
        let commands = fields
            .into_iter()
            .map(|key| json!({ "command": ["get_property", key] }))
            .collect();
        let Ok(reply) = self.exchange(commands) else {
            return PlayerSnapshot {
                path,
                kind,
                state: "error".into(),
                engine: backend.engine_label().into(),
                ..PlayerSnapshot::idle_with_volume(fallback_volume)
            };
        };
        if let Some(playing) = reply.get(4).and_then(|v| v["data"].as_str()) {
            self.reached(playing);
        }
        let milliseconds =
            |index: usize| (reply[index]["data"].as_f64().unwrap_or_default() * 1000.0) as i64;
        let duration = milliseconds(1);
        let paused = reply[2]["data"]
            .as_bool()
            .unwrap_or(self.clock.pause_requested);
        let eof = reply[3]["data"].as_bool().unwrap_or(false);
        let (position, at_end) = self.clock.read(milliseconds(0), duration, paused, eof);

        PlayerSnapshot {
            path: self.current_path.clone().unwrap_or(path),
            joined: self.mix.joined.clone(),
            kind,
            state: if at_end {
                "ended".into()
            } else if paused {
                "paused".into()
            } else {
                "playing".into()
            },
            position_ms: position.max(0),
            duration_ms: duration.max(0),
            volume: self.volume.clamp(0, 100),
            using_vlc: false,
            engine: backend.engine_label().to_string(),
        }
    }

    fn exchange(&mut self, commands: Vec<Value>) -> Result<Vec<Value>> {
        let result = self.pipe.request(commands, Duration::from_secs(3));
        if result.is_err() {
            // Closing our child also wakes a blocked synchronous pipe read.
            let _ = self.process.kill();
        }
        result
    }

    fn send_simple(&mut self, payload: Value) -> Result<()> {
        let reply = self.exchange(vec![payload])?;
        anyhow::ensure!(reply[0]["error"] == "success", "Commande mpv refusée");
        Ok(())
    }
}

#[cfg(target_os = "windows")]
impl Drop for MpvContext {
    fn drop(&mut self) {
        // Do not wait for an IPC reply while the window is closing.
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

#[cfg(not(target_os = "windows"))]
struct MpvContext;

#[cfg(not(target_os = "windows"))]
impl MpvContext {
    fn create(_app: &AppHandle, _initial_volume: i32) -> Result<Self> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn load_media(
        &mut self,
        _path: &str,
        _kind: MediaKind,
        _start_ms: u64,
        _gain_db: f64,
    ) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn play(&mut self) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn pause(&mut self) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn stop(&mut self) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn seek(&mut self, _position_ms: i64) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn set_volume(&mut self, _volume: i32) -> Result<()> {
        Err(anyhow!("mpv unsupported on this platform"))
    }

    fn snapshot(&mut self, backend: BackendKind, fallback_volume: i32) -> PlayerSnapshot {
        let mut snapshot = PlayerSnapshot::idle_with_volume(fallback_volume);
        snapshot.engine = backend.engine_label().to_string();
        snapshot
    }
}

impl PlayerSnapshot {
    pub fn idle_with_volume(volume: i32) -> Self {
        Self {
            path: String::new(),
            kind: MediaKind::Audio.as_str().into(),
            state: "idle".into(),
            position_ms: 0,
            duration_ms: 0,
            volume,
            using_vlc: false,
            joined: None,
            engine: BackendKind::None.engine_label().to_string(),
        }
    }
}

impl Default for PlayerController {
    fn default() -> Self {
        Self::new()
    }
}
