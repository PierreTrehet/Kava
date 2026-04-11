#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod app_update;
mod commands;
mod conversion;
mod conversion_plan;
mod db;
mod diagnostics;
mod media;
mod path_utils;
mod player;
mod process;
mod runtime;
mod state;
mod worker;

#[cfg(all(not(debug_assertions), target_os = "windows"))]
use once_cell::sync::OnceCell;
#[cfg(all(not(debug_assertions), target_os = "windows"))]
use std::path::PathBuf;
#[cfg(all(not(debug_assertions), target_os = "windows"))]
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::EnvFilter;

#[cfg(all(not(debug_assertions), target_os = "windows"))]
static TRACING_GUARD: OnceCell<WorkerGuard> = OnceCell::new();

fn main() {
    setup_tracing();

    let builder = tauri::Builder::default();

    let builder = builder;

    builder
        .manage(state::AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::analyze_url,
            commands::enqueue_download,
            commands::get_queue_snapshot,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::remove_job,
            commands::diagnostics_get,
            commands::library_get_items,
            commands::library_request_rescan,
            commands::library_rescan_items,
            commands::library_get_playlists,
            commands::library_get_folders,
            commands::library_create_folder,
            commands::library_update_folder,
            commands::library_delete_folder,
            commands::library_get_default_paths,
            commands::prefs_get,
            commands::prefs_set,
            commands::license_status,
            commands::license_activate,
            commands::license_verify,
            commands::license_remove,
            commands::system_check_update,
            commands::system_check_runtime,
            commands::system_update_app,
            commands::system_update_runtime,
            commands::system_update_ytdlp,
            commands::system_update_ffmpeg,
            commands::system_update_mpv,
            commands::system_open_logs,
            commands::window_set_mini_player_chrome,
            commands::window_set_transitions_disabled,
            commands::convert_prepare,
            commands::convert_enqueue,
            commands::convert_control,
            commands::convert_remove,
            commands::convert_list,
            commands::shell_open_path,
            commands::library_remove_items,
            commands::library_save_playlists,
            commands::downloads_set_playlist,
            commands::downloads_set_folder,
            commands::player_load,
            commands::player_play,
            commands::player_pause,
            commands::player_stop,
            commands::player_seek,
            commands::player_set_volume,
            commands::player_state
        ])
        .run(tauri::generate_context!())
        .expect("failed to run tauri application");
}

fn setup_tracing() {
    let base = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let filter = base.add_directive("kava=debug".parse().unwrap());

    #[cfg(all(not(debug_assertions), target_os = "windows"))]
    {
        let log_dir = crate::db::resolve_data_dir()
            .unwrap_or_else(|_| PathBuf::from(".").join(".kava"))
            .join("logs");
        let _ = std::fs::create_dir_all(&log_dir);
        let file_appender = tracing_appender::rolling::never(log_dir, "kava.log");
        let (writer, guard) = tracing_appender::non_blocking(file_appender);
        let _ = TRACING_GUARD.set(guard);
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(writer)
            .try_init();
        return;
    }

    #[cfg(any(debug_assertions, not(target_os = "windows")))]
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}
