//! Only a launch requested by Chrome starts without a WebView. The tray,
//! desktop shortcut and panel all reuse the same queue and main window.
use crate::state::{AppState, ConversionStatus, JobState};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

pub(super) const TRAY: &str = "kava-chrome";

pub(super) fn show(app: &AppHandle) -> tauri::Result<()> {
    // Create WebView2 off the event loop. Serialise a double click or a
    // simultaneous shortcut activation while the first window loads.
    static OPEN: Mutex<()> = Mutex::new(());
    let _guard = OPEN.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized()? {
            window.unminimize()?;
        }
        if !window.is_visible()? {
            window.show()?;
        }
        window.set_focus()?;
    } else if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") {
        WebviewWindowBuilder::from_config(app, config)?.build()?;
    }
    Ok(())
}

fn open(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = show(&app) {
            tracing::warn!(%error, "could not open Kava from tray");
        }
    });
}

fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let busy = state
        .queue_snapshot()
        .iter()
        .any(|j| j.state.running() || matches!(j.state, JobState::Queued))
        || state.conversions_snapshot().iter().any(|j| {
            matches!(
                j.status,
                ConversionStatus::Queued | ConversionStatus::Running
            )
        });
    if !busy {
        app.exit(0);
        return;
    }
    let handle = app.clone();
    app.dialog()
        .message("Quitter Kava interrompra les transferts et conversions en cours.")
        .title("Quitter Kava ?")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Quitter".into(),
            "Continuer en arrière-plan".into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                handle.exit(0);
            }
        });
}

pub(super) fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let reveal = MenuItem::with_id(app, "kava-open", "Ouvrir Kava", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "kava-quit", "Quitter Kava", true, None::<&str>)?;
    let divider = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&reveal, &divider, &exit])?;
    let icon = app
        .default_window_icon()
        .ok_or_else(|| std::io::Error::other("Missing Kava icon"))?;
    TrayIconBuilder::with_id(TRAY)
        .icon(icon.clone())
        .tooltip("Kava · En arrière-plan")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                open(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "kava-open" => open(app),
            "kava-quit" => quit(app),
            _ => (),
        })
        .build(app)?;
    Ok(())
}
