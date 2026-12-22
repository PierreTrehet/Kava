#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod artwork;
mod commands;
mod conversion;
mod conversion_plan;
mod db;
mod diagnostics;
mod media;
mod path_utils;
mod player;
mod process;
mod recycle;
mod runtime;
mod state;
mod video;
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
    // Check a staged executable before an upgrade without opening WebView2,
    // taking the session lock or migrating the user's database.
    if std::env::args_os().skip(1).eq(["--version"]) {
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), "Kava {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    setup_tracing();
    let session = runtime::install::session().ok().flatten();

    let builder = tauri::Builder::default();

    let builder = builder.plugin(tauri_plugin_dialog::init()).plugin(
        tauri::plugin::Builder::<_, ()>::new("navigation")
            .on_navigation(|_, url| {
                let local = matches!(
                    (url.scheme(), url.host_str()),
                    ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                ) && url.port().is_none();
                local
                    || (cfg!(debug_assertions)
                        && url.origin().ascii_serialization() == "http://127.0.0.1:1420")
            })
            .build(),
    );

    builder
        .setup(|app| {
            use tauri::Manager;
            if let Ok(dir) = artwork::directory() {
                if !dir.is_symlink() && std::fs::create_dir_all(&dir).is_ok() {
                    app.asset_protocol_scope().allow_directory(&dir, false)?;
                }
            }
            Ok(())
        })
        .manage(state::AppState::default())
        .manage(video::VideoSession::default())
        .invoke_handler(tauri::generate_handler![
            artwork::media_thumbnail,
            video::video_prepare,
            video::video_stream_open,
            video::video_stream_next,
            video::video_stream_close,
            video::video_captions,
            commands::analyze_url,
            commands::enqueue_download,
            commands::get_queue_snapshot,
            commands::queue_control_batch,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::remove_job,
            commands::system_info,
            commands::diagnostics_get,
            commands::library_get_items,
            commands::library_sync,
            commands::library_request_rescan,
            commands::library_rescan_items,
            commands::library_get_playlists,
            commands::library_get_favorites,
            commands::library_set_favorite,
            commands::library_get_folders,
            commands::library_create_folder,
            commands::library_update_folder,
            commands::library_delete_folder,
            commands::library_get_default_paths,
            commands::directory_exists,
            commands::directory_create,
            commands::prefs_get,
            commands::prefs_set,
            commands::license_status,
            commands::license_activate,
            commands::license_verify,
            commands::license_remove,
            commands::system_maintenance,
            commands::system_check_update,
            commands::system_download_update,
            commands::system_cancel_update,
            commands::system_show_releases,
            commands::system_check_runtime,
            commands::system_check_platforms,
            commands::system_probe_platforms,
            commands::system_update_ytdlp,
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
            commands::library_edit_playlist,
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
        .build(tauri::generate_context!())
        .expect("failed to build tauri application")
        .run(move |app, event| {
            use tauri::Manager;
            if matches!(event, tauri::RunEvent::Exit)
                && session.is_some()
                && app
                    .state::<state::AppState>()
                    .preferences()
                    .is_ok_and(|p| p.unwrap_or_default().updates_auto)
            {
                if let Err(error) = runtime::install::on_exit() {
                    tracing::warn!(%error,"automatic installation deferred");
                }
            }
        });
}

fn setup_tracing() {
    let base = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let filter = base;

    #[cfg(all(not(debug_assertions), target_os = "windows"))]
    {
        let log_dir = crate::db::resolve_data_dir()
            .unwrap_or_else(|_| PathBuf::from(".").join(".kava"))
            .join("logs")
            .join("daily");
        if log_dir.is_symlink() || log_dir.parent().is_some_and(|parent| parent.is_symlink()) {
            return;
        }
        let Ok(file_appender) = tracing_appender::rolling::RollingFileAppender::builder()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix("kava")
            .filename_suffix("log")
            .max_log_files(7)
            .build(log_dir)
        else {
            return;
        };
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
