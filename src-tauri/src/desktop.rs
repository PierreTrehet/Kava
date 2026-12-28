//! Commands independent of focus. Never take over a user's keyboard until
//! they opt in. No media names are passed to the notification area.
pub(crate) mod bindings;

use crate::state::{AppState, JobState, QueueAction};
use bindings::{bind, Activity};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// No webview or stored language preference is available if SQLite fails.
pub fn library_unavailable(newer: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let code = crate::commands::normalize_language_code(sys_locale::get_locale().as_deref());
    let labels = bindings::labels(&code);
    let message = if newer {
        &labels.newer_library
    } else {
        &labels.library_unavailable
    };
    let title: Vec<u16> = "Kava".encode_utf16().chain([0]).collect();
    let text: Vec<u16> = message.encode_utf16().chain([0]).collect();
    // Both strings outlive the synchronous dialog and are NUL-terminated.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

const TRAY: &str = "kava-chrome";
const KEY: &str = "desktop_controls_v1";
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preferences {
    preset: String,
    quick: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            preset: "off".into(),
            quick: true,
        }
    }
}

#[derive(Clone, Default, Serialize)]
pub struct Report {
    options: Preferences,
    conflict: Option<String>,
    tray: bool,
}
#[derive(Default)]
pub struct Controller {
    report: Mutex<Report>,
    operation: Mutex<()>,
    player: AtomicU8,
    language: Mutex<String>,
}
fn read(state: &AppState) -> Preferences {
    state
        .db()
        .connection()
        .query_row(
            "SELECT value FROM library_options WHERE key=?1",
            [KEY],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}
fn save(state: &AppState, options: &Preferences) -> Result<(), String> {
    let json = serde_json::to_string(options).map_err(|_| "Réglages invalides.")?;
    state
        .db()
        .connection()
        .execute(
            "INSERT OR REPLACE INTO library_options(key,value) VALUES(?1,?2)",
            [KEY, &json],
        )
        .map_err(|_| "Impossible de conserver ces raccourcis.")?;
    Ok(())
}
fn reserve(app: &AppHandle, preset: &str) -> Result<(), String> {
    let manager = app.global_shortcut();
    manager
        .unregister_all()
        .map_err(|_| "Désactivation impossible. Relancez Kava.".to_owned())?;
    if let Err(key) = bind(preset, |key, action| {
        manager
            .on_shortcut(key, move |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    trigger(app, action);
                }
            })
            .is_ok()
    }) {
        // A failed chord must not leave half of the set active.
        manager
            .unregister_all()
            .map_err(|_| "Relancez Kava pour libérer les raccourcis.".to_owned())?;
        return Err(key.into());
    }
    Ok(())
}
fn configure(
    app: &AppHandle,
    change: Option<Preferences>,
    startup: bool,
) -> Result<Report, String> {
    let controller = app.state::<Controller>();
    let _operation = controller.operation.lock();
    let state = app.state::<AppState>();
    let previous = controller.report.lock().clone();
    let mut options = if startup {
        read(&state)
    } else if let Some(value) = change {
        value
    } else {
        return Ok(previous);
    };
    if !matches!(options.preset.as_str(), "letters" | "function" | "off") {
        return Err("Groupe de raccourcis inconnu.".into());
    }
    let changed = options.preset != previous.options.preset;
    let mut conflict = None;
    if changed {
        if let Err(key) = reserve(app, &options.preset) {
            options.preset = "off".into();
            conflict = Some(key);
        }
    }
    if !startup {
        if let Err(error) = save(&state, &options) {
            if changed {
                let _ = reserve(app, &previous.options.preset);
            }
            return Err(error);
        }
    }
    let status = Report {
        options,
        conflict,
        tray: app.tray_by_id(TRAY).is_some(),
    };
    *controller.report.lock() = status.clone();
    Ok(status)
}
#[tauri::command]
pub async fn desktop_options(
    app: AppHandle,
    options: Option<Preferences>,
) -> Result<Report, String> {
    tokio::task::spawn_blocking(move || configure(&app, options, false))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn desktop_player(state: State<Controller>, player: u8) {
    state.player.store(player.min(2), Ordering::Relaxed);
}

fn transfer_button(app: &AppHandle, intent: &str) -> anyhow::Result<()> {
    let state = app.state::<AppState>();
    let rows = state.queue_snapshot();
    let active = |s: &JobState| {
        matches!(
            s,
            JobState::Downloading | JobState::Queued | JobState::Probing
        )
    };
    let pause = match intent {
        "pause-transfers" => true,
        "resume-transfers" => false,
        _ => rows.iter().any(|j| active(&j.state)),
    };
    let selected: std::collections::HashSet<_> = rows
        .into_iter()
        .filter(|j| {
            if pause {
                active(&j.state)
            } else {
                matches!(j.state, JobState::Paused)
            }
        })
        .map(|j| j.id)
        .collect();
    if selected.is_empty() {
        return Ok(());
    }
    let changed = state.control_jobs(
        selected.clone(),
        if pause {
            QueueAction::Pause
        } else {
            QueueAction::Resume
        },
    )?;
    if changed > 0 {
        let jobs = state
            .queue_snapshot()
            .into_iter()
            .filter(|j| selected.contains(&j.id))
            .collect();
        crate::worker::emit_job_batch(app, jobs, false);
        crate::worker::start_available(app);
    }
    Ok(())
}

fn trigger(app: &AppHandle, action: &'static str) {
    if matches!(action, "transfers" | "pause-transfers" | "resume-transfers") {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if transfer_button(&app, action).is_err() {
                let _ = app.emit_to("main", "desktop-command", "transfer-error");
            }
        });
        return;
    }
    if app.get_webview_window("main").is_some() {
        let _ = app.emit_to("main", "desktop-command", action);
    }
}
pub fn tray_action(app: &AppHandle, id: &str) {
    match id {
        "desktop-play" => trigger(app, "resume"),
        "desktop-pause" => trigger(app, "pause"),
        "desktop-prev" => trigger(app, "previous"),
        "desktop-next" => trigger(app, "next"),
        "desktop-mute" => trigger(app, "mute"),
        "desktop-freeze" => trigger(app, "pause-transfers"),
        "desktop-go" => trigger(app, "resume-transfers"),
        _ => (),
    }
}

pub fn set_language(app: &AppHandle, language: &str) {
    *app.state::<Controller>().language.lock() = language.to_owned();
}

pub fn tray_labels(app: &AppHandle) -> &'static bindings::Labels {
    bindings::labels(&app.state::<Controller>().language.lock())
}

fn update(
    app: &AppHandle,
    quick: bool,
    activity: Activity,
    copy: &bindings::Labels,
) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(TRAY) else {
        return Ok(());
    };
    let command = |name: &str, label: &str, enabled: bool| {
        MenuItem::with_id(app, name, label, enabled, None::<&str>)
    };
    let open = command("kava-open", &copy.open, true)?;
    let exit = command("kava-quit", &copy.exit, true)?;
    let divider = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &divider])?;
    if quick {
        let media = activity.playback(copy);
        let previous = command("desktop-prev", &copy.previous, media.is_some())?;
        let play = command(
            if activity.player == 2 {
                "desktop-pause"
            } else {
                "desktop-play"
            },
            media.unwrap_or(&copy.stopped),
            media.is_some(),
        )?;
        let next = command("desktop-next", &copy.next, media.is_some())?;
        let mute = command("desktop-mute", &copy.mute, media.is_some())?;
        let transfer = activity.transfers(copy);
        let idle = if activity.finishing > 0 {
            &copy.finishing
        } else {
            &copy.no_jobs
        };
        let toggle = command(
            if activity.active > 0 {
                "desktop-freeze"
            } else {
                "desktop-go"
            },
            transfer.as_deref().unwrap_or(idle),
            transfer.is_some(),
        )?;
        let divider2 = PredefinedMenuItem::separator(app)?;
        let divider3 = PredefinedMenuItem::separator(app)?;
        menu.append_items(&[
            &play, &previous, &next, &mute, &divider2, &toggle, &divider3,
        ])?;
    }
    menu.append(&exit)?;
    tray.set_tooltip(Some(if quick {
        activity.summary(copy)
    } else {
        format!("Kava · {}", copy.background)
    }))?;
    tray.set_menu(Some(menu))
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = configure(&handle, None, true);
    });
    if app.tray_by_id(TRAY).is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous = None;
        while app.tray_by_id(TRAY).is_some() {
            let controller = app.state::<Controller>();
            let enabled = controller.report.lock().options.quick;
            let mut current = Activity::default();
            if enabled {
                current.player = controller.player.load(Ordering::Relaxed);
                (current.active, current.paused, current.finishing) =
                    app.state::<AppState>().transfer_counts();
            }
            let language = controller.language.lock().clone();
            let next = (enabled, current, language);
            if previous.as_ref() != Some(&next)
                && update(&app, enabled, current, bindings::labels(&next.2)).is_ok()
            {
                previous = Some(next);
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
}
