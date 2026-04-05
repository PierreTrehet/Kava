use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
use std::os::windows::io::AsRawHandle;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    thread,
    time::Duration,
};

#[cfg(target_os = "windows")]
use std::fs::OpenOptions;
#[cfg(target_os = "windows")]
use std::os::windows::fs::OpenOptionsExt;
#[cfg(target_os = "windows")]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject, JOBOBJECTINFOCLASS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

#[cfg(target_os = "windows")]
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: JOBOBJECTINFOCLASS = 9;

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
#[cfg(target_os = "windows")]
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tracing::{debug, warn};
#[cfg(target_os = "windows")]
use uuid::Uuid;

use crate::media;
use crate::media::BinaryKind;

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
        if self.mpv_unavailable {
            return Err(anyhow!("mpv previously marked unavailable"));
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

    pub fn load(&mut self, app: &AppHandle, path: &str, kind: MediaKind) -> Result<PlayerSnapshot> {
        if path.trim().is_empty() {
            return Err(anyhow!("Chemin média vide"));
        }

        let target = Path::new(path);
        if !target.exists() {
            return Err(anyhow!("Fichier introuvable: {}", path));
        }

        let _ = app.fs_scope().allow_file(target);
        if let Some(parent) = target.parent() {
            let _ = app.fs_scope().allow_directory(parent, true);
        }

        let cached_volume = self.cached_volume;

        match self.attempt_mpv(app, path, kind, cached_volume) {
            Ok(snapshot) => {
                self.backend = BackendKind::Mpv;
                return Ok(snapshot);
            }
            Err(error) => {
                warn!(
                    target = "ultimate_downloader",
                    %error,
                    path = %path,
                    "unable to load media with mpv, falling back to HTML media element"
                );
                if self.mpv_context.is_some() {
                    self.mpv_context = None;
                }
                self.mpv_unavailable = true;
            }
        }

        self.backend = BackendKind::Html;
        self.html_context.load(path, kind);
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
    ) -> Result<PlayerSnapshot> {
        let context = self.ensure_mpv(app)?;
        context.load_media(path, kind)?;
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

    fn snapshot(&self, backend: BackendKind, requested_volume: i32) -> PlayerSnapshot {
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
                volume: self.volume.max(requested_volume),
                using_vlc: false,
                engine: backend.engine_label().to_string(),
            },
            None => PlayerSnapshot {
                path: String::new(),
                kind: MediaKind::Audio.as_str().into(),
                state: "idle".into(),
                position_ms: 0,
                duration_ms: 0,
                volume: self.volume.max(requested_volume),
                using_vlc: false,
                engine: backend.engine_label().to_string(),
            },
        }
    }
}

#[cfg(target_os = "windows")]
struct JobHandle(HANDLE);

#[cfg(target_os = "windows")]
impl JobHandle {
    fn new_kill_on_close() -> Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle == 0 {
                return Err(std::io::Error::last_os_error().into());
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            if SetInformationJobObject(
                handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                let err = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(err.into());
            }

            Ok(Self(handle))
        }
    }

    fn assign_process(&self, process: &Child) -> Result<()> {
        unsafe {
            if AssignProcessToJobObject(self.0, process.as_raw_handle() as HANDLE) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
impl Drop for JobHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[cfg(target_os = "windows")]
struct MpvContext {
    job: JobHandle,
    process: Child,
    writer: std::fs::File,
    reader: BufReader<std::fs::File>,
    request_id: u64,
    current_path: Option<String>,
    kind: MediaKind,
    paused: bool,
    volume: i32,
}

#[cfg(target_os = "windows")]
impl MpvContext {
    fn create(app: &AppHandle, initial_volume: i32) -> Result<Self> {
        let mpv_path = media::binary_path(app, BinaryKind::Mpv)
            .ok_or_else(|| anyhow!("mpv introuvable. Ajoutez mpv.exe dans resources/bin."))?;

        let pipe_name = format!(r"\\.\pipe\kava-mpv-{}", Uuid::new_v4());

        let mut command = Command::new(mpv_path);
        command
            .arg("--no-terminal")
            .arg("--no-config")
            .arg("--quiet")
            .arg("--idle=yes")
            .arg("--keep-open=yes")
            .arg("--force-window=no")
            .arg("--no-video")
            .arg("--pause")
            .arg(format!("--input-ipc-server={}", pipe_name));
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let job = JobHandle::new_kill_on_close()?;
        let mut process = command.spawn().map_err(|err| anyhow!(err))?;
        if let Err(err) = job.assign_process(&process) {
            let _ = process.kill();
            return Err(err);
        }

        let writer = Self::connect_pipe(&pipe_name, &mut process)?;
        let reader = {
            let reader_file = writer
                .try_clone()
                .map_err(|err| anyhow!("Impossible de dupliquer le canal mpv: {}", err))?;
            BufReader::new(reader_file)
        };

        let mut context = Self {
            job,
            process,
            writer,
            reader,
            request_id: 0,
            current_path: None,
            kind: MediaKind::Audio,
            paused: true,
            volume: initial_volume.clamp(0, 100),
        };

        let _ = context.set_volume(initial_volume);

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

    fn load_media(&mut self, path: &str, kind: MediaKind) -> Result<()> {
        if !Path::new(path).exists() {
            return Err(anyhow!("Fichier introuvable: {}", path));
        }

        self.send_simple(json!({ "command": ["loadfile", path, "replace"] }))?;
        self.send_simple(json!({ "command": ["set_property", "pause", true] }))?;
        self.send_simple(json!({ "command": ["set_property", "volume", self.volume] }))?;

        self.current_path = Some(path.to_string());
        self.kind = kind;
        self.paused = true;
        Ok(())
    }

    fn play(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["set_property", "pause", false] }))?;
        self.paused = false;
        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["set_property", "pause", true] }))?;
        self.paused = true;
        Ok(())
    }

    fn stop(&mut self) -> Result<()> {
        self.send_simple(json!({ "command": ["stop"] }))?;
        self.current_path = None;
        self.paused = true;
        Ok(())
    }

    fn seek(&mut self, position_ms: i64) -> Result<()> {
        let target = (position_ms.max(0) as f64) / 1000.0;
        self.send_simple(json!({ "command": ["seek", target, "absolute"] }))?;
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
        let position = self
            .query_property("time-pos")
            .ok()
            .flatten()
            .and_then(|value| value.as_f64())
            .map(|secs| (secs * 1000.0) as i64)
            .unwrap_or(0);
        let duration = self
            .query_property("duration")
            .ok()
            .flatten()
            .and_then(|value| value.as_f64())
            .map(|secs| (secs * 1000.0) as i64)
            .unwrap_or(0);
        let paused = self
            .query_property("pause")
            .ok()
            .flatten()
            .and_then(|value| value.as_bool())
            .unwrap_or(self.paused);
        self.paused = paused;

        PlayerSnapshot {
            path,
            kind,
            state: if paused {
                "paused".into()
            } else {
                "playing".into()
            },
            position_ms: position.max(0),
            duration_ms: duration.max(0),
            volume: self.volume.max(fallback_volume),
            using_vlc: false,
            engine: backend.engine_label().to_string(),
        }
    }

    fn send_simple(&mut self, payload: Value) -> Result<()> {
        let _ = self.send_request(payload)?;
        Ok(())
    }

    fn send_request(&mut self, mut payload: Value) -> Result<Value> {
        self.request_id += 1;
        let id = self.request_id;
        payload["request_id"] = Value::from(id);
        let line = serde_json::to_string(&payload)?;
        self.writer.write_all(line.as_bytes())?;
        self.writer.write_all(b"\n")?;
        self.writer.flush()?;

        loop {
            let mut response = String::new();
            let bytes = self.reader.read_line(&mut response)?;
            if bytes == 0 {
                return Err(anyhow!("connexion mpv fermée"));
            }
            if response.trim().is_empty() {
                continue;
            }
            let value: Value = serde_json::from_str(response.trim())?;
            if value
                .get("request_id")
                .and_then(Value::as_u64)
                .unwrap_or_default()
                == id
            {
                return Ok(value);
            }
        }
    }

    fn query_property(&mut self, name: &str) -> Result<Option<Value>> {
        let response = self.send_request(json!({ "command": ["get_property", name] }))?;
        if response
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("success")
            != "success"
        {
            return Ok(None);
        }
        Ok(response.get("data").cloned())
    }
}

#[cfg(target_os = "windows")]
impl Drop for MpvContext {
    fn drop(&mut self) {
        let _ = self.send_simple(json!({ "command": ["quit"] }));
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

    fn load_media(&mut self, _path: &str, _kind: MediaKind) -> Result<()> {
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

unsafe impl Send for PlayerController {}
unsafe impl Sync for PlayerController {}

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
            engine: BackendKind::None.engine_label().to_string(),
        }
    }
}

impl Default for PlayerController {
    fn default() -> Self {
        Self::new()
    }
}
