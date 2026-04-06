mod commands;
mod conversion;
mod conversion_plan;
mod db;
mod diagnostics;
mod media;
mod path_utils;
mod player;
mod runtime;
mod state;
mod worker;

use tracing_subscriber::EnvFilter;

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
            commands::system_update_ytdlp,
            commands::system_open_logs,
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
    let filter = base.add_directive("ultimate_downloader=debug".parse().unwrap());

    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}
