#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
use std::ffi::{CStr, CString};
use std::{
    env,
    path::{Path, PathBuf},
};

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use tauri::AppHandle;
use tracing::{debug, warn};
use vlc::{self, Instance, Media, MediaPlayer, State as VlcState};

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
}

pub struct PlayerController {
    context: Option<VlcContext>,
    cached_volume: i32,
}

impl PlayerController {
    pub fn new() -> Self {
        Self {
            context: None,
            cached_volume: 80,
        }
    }

    fn ensure_context(&mut self, app: &AppHandle) -> Result<&mut VlcContext> {
        if self.context.is_none() {
            let context = VlcContext::create(app, self.cached_volume)?;
            self.context.replace(context);
        }
        Ok(self.context.as_mut().expect("context must exist"))
    }

    pub fn load(&mut self, app: &AppHandle, path: &str, kind: MediaKind) -> Result<PlayerSnapshot> {
        let cached_volume = self.cached_volume;
        let context = self.ensure_context(app)?;
        context.load_media(path, kind)?;
        Ok(context.snapshot(true, cached_volume))
    }

    pub fn play(&mut self) -> Result<PlayerSnapshot> {
        let context = self
            .context
            .as_mut()
            .ok_or_else(|| anyhow!("Aucun média chargé"))?;
        context.play()?;
        let cached_volume = self.cached_volume;
        Ok(context.snapshot(true, cached_volume))
    }

    pub fn pause(&mut self) -> Result<PlayerSnapshot> {
        let context = self
            .context
            .as_mut()
            .ok_or_else(|| anyhow!("Aucun média chargé"))?;
        context.pause();
        let cached_volume = self.cached_volume;
        Ok(context.snapshot(true, cached_volume))
    }

    pub fn stop(&mut self) -> Result<PlayerSnapshot> {
        if let Some(context) = self.context.as_mut() {
            context.stop();
            let cached_volume = self.cached_volume;
            return Ok(context.snapshot(true, cached_volume));
        }
        Ok(PlayerSnapshot::idle())
    }

    pub fn seek(&mut self, position_ms: i64) -> Result<PlayerSnapshot> {
        let context = self
            .context
            .as_mut()
            .ok_or_else(|| anyhow!("Aucun média chargé"))?;
        context.seek(position_ms);
        let cached_volume = self.cached_volume;
        Ok(context.snapshot(true, cached_volume))
    }

    pub fn set_volume(&mut self, volume: i32) -> Result<PlayerSnapshot> {
        let clamped = volume.clamp(0, 100);
        self.cached_volume = clamped;
        if let Some(context) = self.context.as_mut() {
            context.set_volume(clamped);
            return Ok(context.snapshot(true, clamped));
        }
        Ok(PlayerSnapshot {
            volume: clamped,
            ..PlayerSnapshot::idle()
        })
    }

    pub fn snapshot(&mut self) -> PlayerSnapshot {
        if let Some(context) = self.context.as_ref() {
            return context.snapshot(true, self.cached_volume);
        }
        PlayerSnapshot::idle()
    }
}

struct VlcContext {
    instance: Instance,
    player: MediaPlayer,
    media: Option<Media>,
    current_path: Option<String>,
    kind: MediaKind,
}

impl VlcContext {
    fn create(app: &AppHandle, initial_volume: i32) -> Result<Self> {
        let lib_path = media::binary_path(app, BinaryKind::LibVlc).ok_or_else(|| {
            anyhow!("libVLC introuvable. Ajoutez le bundle libvlc dans resources/bin.")
        })?;

        configure_environment(&lib_path)?;

        let instance = Instance::new().ok_or_else(|| anyhow!("Impossible d'initialiser libVLC"))?;
        let player = MediaPlayer::new(&instance)
            .ok_or_else(|| anyhow!("Impossible de créer le player libVLC"))?;

        configure_audio_output(&instance, &player);

        unsafe {
            vlc::sys::libvlc_audio_set_volume(player.raw(), initial_volume);
        }

        Ok(Self {
            instance,
            player,
            media: None,
            current_path: None,
            kind: MediaKind::Audio,
        })
    }

    fn load_media(&mut self, path: &str, kind: MediaKind) -> Result<()> {
        if !Path::new(path).exists() {
            return Err(anyhow!("Fichier introuvable: {}", path));
        }

        self.player.stop();
        self.media.take();

        let media = Media::new_path(&self.instance, path)
            .with_context(|| format!("Impossible de charger le média {}", path))?;

        self.player.set_media(&media);
        self.media = Some(media);
        self.current_path = Some(path.to_string());
        self.kind = kind;

        Ok(())
    }

    fn play(&self) -> Result<()> {
        self.player
            .play()
            .map_err(|_| anyhow!("libVLC n'arrive pas à lire le média"))
    }

    fn pause(&self) {
        self.player.pause();
    }

    fn stop(&self) {
        self.player.stop();
    }

    fn seek(&self, position_ms: i64) {
        if position_ms >= 0 {
            self.player.set_time(position_ms);
        }
    }

    fn set_volume(&self, volume: i32) {
        unsafe {
            vlc::sys::libvlc_audio_set_volume(self.player.raw(), volume);
        }
    }

    fn snapshot(&self, using_vlc: bool, fallback_volume: i32) -> PlayerSnapshot {
        let path = self.current_path.clone().unwrap_or_default();
        let kind = self.kind.as_str().to_string();
        let volume = unsafe { vlc::sys::libvlc_audio_get_volume(self.player.raw()) };
        let volume = if volume >= 0 { volume } else { fallback_volume };

        let position = self.player.get_time().unwrap_or(0);
        let duration = unsafe { vlc::sys::libvlc_media_player_get_length(self.player.raw()) };
        let state = self.player.state();

        let state_label = match state {
            VlcState::Playing | VlcState::Opening | VlcState::Buffering => "playing",
            VlcState::Paused => "paused",
            VlcState::Ended | VlcState::Stopped => "stopped",
            VlcState::Error => "error",
            _ => "idle",
        }
        .to_string();

        PlayerSnapshot {
            path,
            kind,
            state: state_label,
            position_ms: position.max(0),
            duration_ms: if duration > 0 { duration } else { 0 },
            volume,
            using_vlc,
        }
    }
}

fn configure_environment(lib_path: &Path) -> Result<()> {
    let lib_dir = lib_path
        .parent()
        .ok_or_else(|| anyhow!("Impossible de déterminer le dossier libVLC"))?;

    debug!(
        target = "ultimate_downloader",
        lib = %lib_path.display(),
        dir = %lib_dir.display(),
        "libVLC détecté"
    );

    prepend_env_paths(lib_dir)?;

    let mut plugin_dirs = Vec::new();
    let direct = lib_dir.join("plugins");
    if direct.is_dir() {
        plugin_dirs.push(direct);
    }
    let nested = lib_dir.join("vlc").join("plugins");
    if nested.is_dir() {
        plugin_dirs.push(nested);
    }
    let sibling = lib_dir
        .parent()
        .map(|parent| parent.join("vlc").join("plugins"));
    if let Some(dir) = sibling {
        if dir.is_dir() {
            plugin_dirs.push(dir);
        }
    }

    if let Some(plugin_dir) = plugin_dirs.into_iter().next() {
        let value = plugin_dir.to_string_lossy().to_string();
        env::set_var("VLC_PLUGIN_PATH", &value);
        env::set_var("LIBVLC_PLUGIN_PATH", &value);
    }

    Ok(())
}

fn configure_audio_output(instance: &Instance, player: &MediaPlayer) {
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let _ = (instance, player);

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    {
        fn select_output(player: &MediaPlayer, name: &str) -> bool {
            if let Ok(cstr) = CString::new(name) {
                let result =
                    unsafe { vlc::sys::libvlc_audio_output_set(player.raw(), cstr.as_ptr()) };
                return result == 0;
            }
            false
        }

        let preferred: &[&str] = if cfg!(target_os = "windows") {
            &["mmdevice", "wasapi", "directsound", "waveout"]
        } else if cfg!(target_os = "macos") {
            &["coreaudio"]
        } else {
            &["pulse", "pipewire", "alsa"]
        };

        let outputs = unsafe {
            let mut names = Vec::new();
            let head = vlc::sys::libvlc_audio_output_list_get(instance.raw());
            if !head.is_null() {
                let mut node = head;
                while !node.is_null() {
                    let current = &*node;
                    if !current.psz_name.is_null() {
                        if let Ok(name) = CStr::from_ptr(current.psz_name).to_str() {
                            names.push(name.to_string());
                        }
                    }
                    node = current.p_next;
                }
                vlc::sys::libvlc_audio_output_list_release(head);
            }
            names
        };

        let mut fallback: Option<String> = None;
        for label in &outputs {
            if fallback.is_none() {
                fallback = Some(label.clone());
            }
            if preferred
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(label))
            {
                if select_output(player, label) {
                    debug!(
                        target = "ultimate_downloader",
                        audio_output = %label,
                        "libVLC audio output sélectionné"
                    );
                    return;
                }
            }
        }

        if let Some(label) = fallback {
            if select_output(player, &label) {
                debug!(
                    target = "ultimate_downloader",
                    audio_output = %label,
                    "libVLC sortie audio par défaut appliquée"
                );
                return;
            } else {
                warn!(
                    target = "ultimate_downloader",
                    audio_output = %label,
                    "libVLC: impossible de sélectionner la sortie audio"
                );
            }
        }

        if select_output(player, "dummy") {
            warn!(
                target = "ultimate_downloader",
                "libVLC: aucune sortie audio système détectée, usage du module 'dummy'"
            );
        } else {
            warn!(
                target = "ultimate_downloader",
                "libVLC: aucune sortie audio disponible et impossible de basculer sur 'dummy'"
            );
        }
    }
}

fn prepend_env_paths(dir: &Path) -> Result<()> {
    let mut vars = Vec::new();
    #[cfg(target_os = "windows")]
    {
        vars.push("PATH");
    }
    #[cfg(target_os = "linux")]
    {
        vars.push("LD_LIBRARY_PATH");
        vars.push("PATH");
    }
    #[cfg(target_os = "macos")]
    {
        vars.push("DYLD_LIBRARY_PATH");
        vars.push("PATH");
    }

    for var in vars {
        prepend_env_path(var, dir)?;
    }

    Ok(())
}

fn prepend_env_path(var: &str, dir: &Path) -> Result<()> {
    let mut paths: Vec<PathBuf> = env::var_os(var)
        .map(|value| env::split_paths(&value).collect())
        .unwrap_or_default();

    if !paths.iter().any(|existing| existing == dir) {
        paths.insert(0, dir.to_path_buf());
    }

    let joined = env::join_paths(paths)?;
    env::set_var(var, joined);
    Ok(())
}

impl PlayerSnapshot {
    pub fn idle() -> Self {
        PlayerSnapshot {
            path: String::new(),
            kind: "audio".into(),
            state: "idle".into(),
            position_ms: 0,
            duration_ms: 0,
            volume: 0,
            using_vlc: false,
        }
    }
}

impl Default for PlayerController {
    fn default() -> Self {
        Self::new()
    }
}

unsafe impl Send for PlayerController {}
unsafe impl Sync for PlayerController {}
unsafe impl Send for VlcContext {}
unsafe impl Sync for VlcContext {}
