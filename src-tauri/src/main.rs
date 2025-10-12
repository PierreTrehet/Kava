mod commands;
mod conversion;
mod conversion_plan;
mod db;
mod diagnostics;
mod media;
mod player;
mod state;
mod worker;

use tracing_subscriber::EnvFilter;

fn main() {
    setup_tracing();

    tauri::Builder::default()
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
            commands::player_state,
            commands::player_prepare_html5
        ])
        .run(tauri::generate_context!())
        .expect("failed to run tauri application");
}

fn setup_tracing() {
    let base = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let filter = base.add_directive("ultimate_downloader=debug".parse().unwrap());

    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}
