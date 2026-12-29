#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod archive;
mod artwork;
mod audio_levels;
mod captions;
#[cfg(any(windows, test))]
mod chrome;
mod commands;
mod conversion;
mod conversion_plan;
mod db;
#[cfg(windows)]
mod desktop;
mod diagnostics;
mod documents;
mod dropped;
mod instagram;
mod intake;
mod listening;
mod media;
mod nearby;
mod online;
mod organizer;
mod passages;
mod path_utils;
mod player;
mod portable;
mod process;
mod recycle;
mod runtime;
mod state;
mod storage;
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

// Apply the label check to every application command, including those added later.
fn main_window_only(
    handler: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    move |invoke| invoke.message.webview_ref().label() == "main" && handler(invoke)
}

#[cfg(debug_assertions)]
pub(crate) fn isolated_ui_test() -> bool {
    std::env::var_os("KAVA_ISOLATED_UI_TEST").as_deref() == Some(std::ffi::OsStr::new("1"))
        && std::env::var_os("KAVA_TEST_DATA_DIR")
            .map(std::path::PathBuf::from)
            .is_some_and(|dir| dir.is_absolute() && dir.join(".kava-synthetic-ui").is_file())
}

fn main() {
    // Check a staged executable before an upgrade without opening WebView2,
    // taking the session lock or migrating the user's database.
    if std::env::args_os().skip(1).eq(["--version"]) {
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), "Kava {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    #[cfg(windows)]
    if chrome::native_host() {
        return;
    }

    #[cfg(windows)]
    let Some(launch) = chrome::prepare() else {
        return;
    };
    let context = tauri::generate_context!();
    #[cfg(windows)]
    let context = {
        let mut context = context;
        #[cfg(debug_assertions)]
        if isolated_ui_test() {
            for window in &mut context.config_mut().app.windows {
                window.visible = false;
                window.focus = false;
            }
        }
        if launch.background {
            for window in &mut context.config_mut().app.windows {
                window.create = false;
            }
        }
        context
    };

    setup_tracing();
    let app_state = match state::AppState::open() {
        Ok(state) => state,
        Err(error) => {
            let newer = error.is::<db::NewerLibrary>();
            let reason = if newer { "newer-library" } else { "storage" };
            tracing::error!(reason, "database unavailable");
            #[cfg(debug_assertions)]
            if isolated_ui_test() {
                eprintln!("KAVA_OPEN_REFUSED {reason}");
                return;
            }
            #[cfg(windows)]
            desktop::library_unavailable(newer);
            return;
        }
    };
    let session = runtime::install::session().ok().flatten();

    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(desktop::Controller::default());

    let builder = builder.plugin(tauri_plugin_dialog::init()).plugin(
        tauri::plugin::Builder::<_, ()>::new("navigation")
            .on_webview_ready(dropped::setup)
            .on_page_load(dropped::page_loaded)
            .on_navigation(|webview, url| {
                if webview.label() == instagram::LABEL {
                    return url.as_str() == "about:blank" || instagram::origin(url);
                }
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
        .setup(move |app| {
            use tauri::Manager;
            #[cfg(debug_assertions)]
            if isolated_ui_test() {
                let state = app.state::<state::AppState>();
                let mut prefs = state.preferences()?.unwrap_or_default();
                prefs.updates_auto = false;
                prefs.lang = Some("fr".to_owned());
                state.save_preferences(&prefs)?;
            }
            instagram::cleanup(app.handle());
            state::dispatch::start(app.handle());
            #[cfg(windows)]
            launch.start(app.handle())?;
            #[cfg(windows)]
            desktop::start(app.handle());
            if let Ok(dir) = artwork::directory() {
                if !dir.is_symlink() && std::fs::create_dir_all(&dir).is_ok() {
                    app.asset_protocol_scope().allow_directory(&dir, false)?;
                }
            }
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("kavastream", online::streams::serve)
        .manage(app_state)
        .manage(dropped::Inbox::default())
        .manage(nearby::Nearby::default())
        .manage(nearby::sender::Controller::default())
        .manage(portable::Portable::default())
        .manage(video::VideoSession::default())
        .manage(listening::SleepClock::default())
        .manage(audio_levels::Analysis::default())
        .manage(passages::Passages::default())
        .on_window_event(|window, event| {
            use tauri::Manager;
            #[cfg(windows)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    window.state::<nearby::sender::Controller>().stop();
                }
                if window.label() == "main"
                    && window.app_handle().tray_by_id("kava-chrome").is_some()
                    && window.hide().is_ok()
                {
                    api.prevent_close();
                }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                dropped::clear(window.app_handle());
                if let Some(login) = window.get_webview_window(instagram::LABEL) {
                    let _ = login.destroy();
                }
            }
        })
        .invoke_handler(main_window_only(tauri::generate_handler![
            #[cfg(windows)]
            chrome::chrome_ready,
            #[cfg(windows)]
            desktop::desktop_options,
            #[cfg(windows)]
            desktop::desktop_player,
            #[cfg(windows)]
            chrome::chrome_connect,
            #[cfg(windows)]
            chrome::chrome_test,
            #[cfg(windows)]
            chrome::chrome_status,
            #[cfg(windows)]
            chrome::chrome_quality,
            instagram::instagram_connected,
            nearby::nearby_status,
            nearby::nearby_control,
            nearby::nearby_phone_catalog,
            nearby::nearby_phone_open,
            nearby::nearby_bookmarks,
            nearby::sender::desktop_cast,
            instagram::instagram_login,
            instagram::instagram_disconnect,
            artwork::media_thumbnail,
            video::video_prepare,
            captions::caption_library,
            listening::listening_metadata,
            listening::listening_picture,
            listening::listening_sleep,
            listening::player_speed,
            audio_levels::player_analyze_level,
            audio_levels::player_cancel_analysis,
            passages::passage_status,
            passages::passage_work,
            passages::passage_cancel,
            video::video_stream_open,
            video::video_stream_next,
            video::video_stream_close,
            video::video_captions,
            online::streams::online_open,
            online::streams::online_close,
            online::streams::online_segment,
            state::dispatch::transfer_dispatch,
            state::dispatch::transfer_priority,
            state::dispatch::transfer_schedule,
            intake::intake_feed,
            intake::intake_validate_endpoint,
            intake::intake_members,
            intake::retry::intake_retry_part,
            intake::retry::intake_retry_selection,
            intake::intake_collection,
            intake::intake_collections,
            intake::intake_link_collection,
            documents::document_open,
            documents::document_destination,
            documents::document_write,
            documents::document_open_note,
            archive::archive_hashes,
            archive::archive_restore,
            portable::portable_prepare,
            portable::portable_apply,
            portable::portable_cancel,
            storage::storage_overview,
            storage::storage_check,
            storage::storage_evict,
            organizer::organizer_details,
            organizer::organizer_edit,
            organizer::organizer_artwork,
            organizer::organizer_origin,
            organizer::organizer_inspect,
            organizer::organizer_relink,
            organizer::organizer_tags,
            online::online_list,
            online::online_save,
            online::online_replace,
            online::online_forget,
            online::online_offline,
            commands::online_drop_copy,
            online::online_inspect,
            intake::intake_profiles,
            intake::intake_save_profiles,
            intake::intake_space,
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
            commands::library_index_status,
            commands::library_retry_folder,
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
            dropped::drop_status,
            dropped::drop_accept,
            dropped::drop_forget,
            commands::convert_enqueue,
            commands::convert_control,
            commands::convert_remove,
            commands::convert_list,
            commands::shell_open_path,
            commands::library_remove_items,
            commands::library_edit_playlist,
            commands::downloads_set_playlist,
            commands::downloads_set_folder,
            player::mix::player_mix,
            player::mix::player_unqueue,
            commands::player_load,
            commands::player_play,
            commands::player_pause,
            commands::player_stop,
            commands::player_seek,
            commands::player_set_volume,
            commands::player_state
        ]))
        .build(context)
        .expect("failed to build tauri application")
        .run(move |app, event| {
            use tauri::Manager;
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<nearby::sender::Controller>().stop();
                app.state::<nearby::Nearby>().shutdown();
            }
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
