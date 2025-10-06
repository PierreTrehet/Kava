mod commands;
mod db;
mod diagnostics;
mod media;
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
            commands::diagnostics_get
        ])
        .run(tauri::generate_context!())
        .expect("failed to run tauri application");
}

fn setup_tracing() {
    let base = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let filter = base.add_directive("ultimate_downloader=debug".parse().unwrap());

    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}
