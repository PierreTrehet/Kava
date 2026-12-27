//! First-party sign-in in an isolated WebView2 profile. Only booleans cross the IPC boundary.
use anyhow::{anyhow, Result};
use std::{
    collections::BTreeSet,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tempfile::{TempDir, TempPath};
use url::Url;

pub const LABEL: &str = "instagram-login";
const SITE: &str = "https://www.instagram.com/";
const LOGIN: &str = "https://www.instagram.com/accounts/login/";
static PROFILE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static LOGIN_READY: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.host_str(), Some("www.instagram.com" | "instagram.com"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Media {
    Story,
    Collection,
    Post,
}

pub fn media(link: &str) -> Option<Media> {
    let url = Url::parse(link).ok()?;
    if !origin(&url) {
        return None;
    }
    let valid = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_'))
    };
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    match parts.as_slice() {
        ["", "stories", "highlights", id]
            if !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit()) =>
        {
            Some(Media::Collection)
        }
        ["", "stories", user, id]
            if *user != "highlights"
                && valid(user)
                && !id.is_empty()
                && id.bytes().all(|c| c.is_ascii_digit()) =>
        {
            Some(Media::Story)
        }
        ["", "stories", user] if *user != "highlights" && valid(user) => Some(Media::Collection),
        ["", "p" | "tv" | "reel", id]
            if !id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) =>
        {
            Some(Media::Post)
        }
        _ => None,
    }
}

// The contents of an Instagram story tray change as individual videos expire. Pin IDs, not
// positions, even after a pause or restart. Keep the ordinary playlist range format elsewhere.
pub fn selection<'a>(ids: impl Iterator<Item = Option<&'a str>>) -> Result<String, String> {
    let mut unique = BTreeSet::new();
    for id in ids {
        let id = id.ok_or("Missing story ID")?;
        if id.is_empty()
            || id.len() > 32
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            || !unique.insert(id)
        {
            return Err("Invalid story ID".into());
        }
    }
    let value = unique.into_iter().collect::<Vec<_>>().join("|");
    if value.is_empty() || value.len() > 16384 {
        return Err("Invalid story selection".into());
    }
    Ok(format!("stories:{value}"))
}

pub fn story_filter(value: &str) -> Result<String> {
    let raw = value
        .strip_prefix("stories:")
        .ok_or_else(|| anyhow!("Invalid story selection"))?;
    if selection(raw.split('|').map(Some)).as_deref() != Ok(value) {
        anyhow::bail!("Invalid story selection");
    }
    Ok(format!("id~=^(?:{raw})$"))
}

// volumedetect's 16-bit floor is -91 dB. Read only the filter's own
// summary, never a similarly named metadata tag or filename.
fn has_sound(stderr: &str) -> bool {
    stderr.lines().any(|line| {
        line.starts_with("[Parsed_volumedetect_")
            && line
                .split_once("] max_volume: ")
                .and_then(|(_, value)| value.strip_suffix(" dB"))
                .and_then(|value| value.parse::<f64>().ok())
                .is_some_and(|peak| peak > -91.0 && peak <= 0.0)
    })
}

pub async fn verify_sound(ffmpeg: &Path, file: &Path, video: bool) -> Result<bool> {
    let mut command = Command::new(ffmpeg);
    command
        .args([
            "-hide_banner",
            "-nostdin",
            "-nostats",
            "-v",
            "info",
            "-protocol_whitelist",
            "file",
            "-i",
        ])
        .arg(file);
    if video {
        // Uppercase V excludes an audio file's embedded cover.
        command.args(["-map", "0:V:0", "-c:v", "copy"]);
    }
    command.args(["-map", "0:a:0?", "-af", "volumedetect", "-f", "null", "-"]);
    let output = crate::process::bounded_output(command, 30, 4096).await?;
    if !output.status.success() {
        anyhow::bail!("Story audio verification failed");
    }
    Ok(has_sound(&String::from_utf8_lossy(&output.stderr)))
}

fn directory(app: &AppHandle) -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("KAVA_TEST_DATA_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Ok(path.join("instagram"));
    }
    Ok(app.path().app_local_data_dir()?.join("instagram"))
}

pub fn cleanup(app: &AppHandle) {
    if let Ok(root) = directory(app) {
        let jobs = root.join("jobs");
        if root.is_symlink() || jobs.is_symlink() {
            return;
        }
        if let Ok(entries) = jobs.read_dir() {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("kava-ig-plugin-")
                    && entry.file_type().is_ok_and(|t| t.is_dir())
                {
                    let _ = std::fs::remove_dir_all(entry.path());
                } else if name.starts_with("kava-ig-") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn profile(app: &AppHandle) -> Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let base = directory(app)?;
    let data = base.join("webview");
    if base.is_symlink() || data.is_symlink() {
        anyhow::bail!("Invalid profile");
    }
    std::fs::create_dir_all(&data)?;
    let window =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(Url::parse("about:blank")?))
            .data_directory(data)
            .title("Instagram · www.instagram.com")
            .inner_size(490., 730.)
            .visible(false)
            .focused(false)
            .center()
            .devtools(false)
            .disable_drag_drop_handler()
            .on_page_load(|_, page| {
                if matches!(page.event(), PageLoadEvent::Finished) && origin(page.url()) {
                    LOGIN_READY.notify_waiters();
                }
            })
            .on_download(|_, _| false)
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()?;
    Ok(window)
}

fn jar<'a>(pairs: impl Iterator<Item = (&'a str, &'a str)>) -> Option<String> {
    let mut text = String::from("# Netscape HTTP Cookie File\n");
    let mut signed_in = false;
    for (name, value) in pairs {
        if matches!(
            name,
            "sessionid" | "csrftoken" | "ds_user_id" | "mid" | "ig_did" | "rur"
        ) && !value.is_empty()
            && value.len() <= 4096
            && value.bytes().all(|b| b.is_ascii_graphic())
        {
            signed_in |= name == "sessionid";
            text.push_str(&format!(
                ".instagram.com\tTRUE\t/\tTRUE\t0\t{name}\t{value}\n"
            ));
        }
    }
    signed_in.then_some(text)
}

fn session(window: &WebviewWindow) -> Result<Option<String>> {
    let cookies = window.cookies_for_url(Url::parse(SITE)?)?;
    Ok(jar(cookies.iter().map(|c| (c.name(), c.value()))))
}

fn saved(app: &AppHandle) -> Result<Option<String>> {
    if !directory(app)?.join("enabled").is_file() {
        return Ok(None);
    }
    session(&profile(app)?)
}

#[tauri::command]
pub async fn instagram_connected(app: AppHandle) -> Result<bool, ()> {
    let _lock = PROFILE.lock().await;
    saved(&app).map(|s| s.is_some()).map_err(|_| ())
}

fn forget(app: &AppHandle, window: &WebviewWindow) -> Result<()> {
    let flag = directory(app)?.join("enabled");
    if flag.exists() {
        std::fs::remove_file(flag)?;
    }
    for cookie in window.cookies_for_url(Url::parse(SITE)?)? {
        window.delete_cookie(cookie)?;
    }
    window.clear_all_browsing_data()?;
    Ok(())
}

#[tauri::command]
pub async fn instagram_disconnect(app: AppHandle) -> Result<(), ()> {
    let _lock = PROFILE.lock().await;
    let window = profile(&app).map_err(|_| ())?;
    forget(&app, &window).map_err(|_| ())?;
    let _ = window.destroy();
    Ok(())
}

#[tauri::command]
pub async fn instagram_login(app: AppHandle) -> Result<bool, ()> {
    let window = {
        let _lock = PROFILE.lock().await;
        let window = profile(&app).map_err(|_| ())?;
        if !window.is_visible().map_err(|_| ())? {
            // Persist the user's opt-in before navigation. If the app stops just after
            // sign-in, the next launch can still use the session kept by WebView2.
            // The empty marker alone never counts as a valid session.
            let path = directory(&app).map_err(|_| ())?.join("enabled");
            std::fs::write(path, []).map_err(|_| ())?;
            if session(&window).map_err(|_| ())?.is_some() {
                return Ok(true);
            }
            // Keep the progress indicator in Kava until the Instagram document
            // has loaded. Neither about:blank nor a past notification may wake us.
            let loaded = LOGIN_READY.notified();
            window
                .navigate(Url::parse(LOGIN).unwrap())
                .map_err(|_| ())?;
            if tokio::time::timeout(Duration::from_secs(15), loaded)
                .await
                .is_err()
            {
                let _ = window.destroy();
                return Err(());
            }
            window.show().map_err(|_| ())?;
        }
        window.set_focus().map_err(|_| ())?;
        window
    };
    loop {
        tokio::time::sleep(Duration::from_millis(750)).await;
        let _lock = PROFILE.lock().await;
        if !window.is_visible().unwrap_or(false) {
            return Ok(false);
        }
        if session(&window).map_err(|_| ())?.is_some() {
            let _ = window.hide();
            let _ = window.navigate(Url::parse("about:blank").unwrap());
            return Ok(true);
        }
    }
}

// One private temporary file per invocation. Its guard lives until the supervised child
// exits, including on failure/cancellation. No session values on the command line.
pub async fn job_file(app: &AppHandle, link: &str) -> Result<Option<TempPath>> {
    if media(link).is_none() {
        return Ok(None);
    }
    let _lock = PROFILE.lock().await;
    let Some(data) = saved(app)? else {
        return Ok(None);
    };
    let dir = directory(app)?.join("jobs");
    if dir.is_symlink() {
        anyhow::bail!("Invalid session directory");
    }
    std::fs::create_dir_all(&dir)?;
    let mut file = tempfile::Builder::new()
        .prefix("kava-ig-")
        .tempfile_in(dir)?;
    file.write_all(data.as_bytes())?;
    Ok(Some(file.into_temp_path()))
}

// A signed-in page can describe both the viewer and the author. Use only the
// extractor compiled into Kava for current stories, never a user plugin folder.
// Keep its private directory alive until this particular child has exited.
pub fn configure(
    command: &mut Command,
    link: &str,
    cookies: Option<&Path>,
) -> Result<Option<TempDir>> {
    command.arg("--no-plugin-dirs");
    let Some(cookies) = cookies else {
        return Ok(None);
    };
    let Some(kind) = media(link) else {
        return Ok(None);
    };
    command.arg("--cookies").arg(cookies);
    if kind == Media::Post || Url::parse(link)?.path().starts_with("/stories/highlights/") {
        return Ok(None);
    }
    let directory = tempfile::Builder::new()
        .prefix("kava-ig-plugin-")
        .tempdir_in(
            cookies
                .parent()
                .ok_or_else(|| anyhow!("No job directory"))?,
        )?;
    let extractor = directory.path().join("kava/yt_dlp_plugins/extractor");
    std::fs::create_dir_all(&extractor)?;
    std::fs::write(
        extractor.join("kava_stories.py"),
        include_bytes!("../../shared/kava_stories.py"),
    )?;
    command
        .arg("--plugin-dirs")
        .arg(directory.path())
        .args(["--use-extractors", "kava:instagram:story"]);
    Ok(Some(directory))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_check_rejects_empty_silent_and_invalid_results() {
        assert!(has_sound(
            "[Parsed_volumedetect_0 @ 0xff] max_volume: -17.8 dB"
        ));
        assert!(!has_sound(
            "[Parsed_volumedetect_0 @ 0xff] max_volume: -91.0 dB"
        ));
        assert!(!has_sound("title: fake max_volume: -12.0 dB"));
        assert!(!has_sound("max_volume: -inf dB"));
    }

    #[tokio::test]
    #[ignore = "requires FFmpeg and the local story test media"]
    async fn check_final_files_for_sound() -> Result<()> {
        let dir = PathBuf::from(std::env::var("KAVA_TEST_STORY_MEDIA")?);
        let ffmpeg = Path::new("ffmpeg");
        assert!(verify_sound(ffmpeg, &dir.join("direct.mp4"), true).await?);
        assert!(verify_sound(ffmpeg, &dir.join("sound.m4a"), false).await?);
        assert!(!verify_sound(ffmpeg, &dir.join("picture.mp4"), true).await?);
        assert!(!verify_sound(ffmpeg, &dir.join("silence.mp4"), true).await?);
        assert!(verify_sound(ffmpeg, &dir.join("sound.m4a"), true)
            .await
            .is_err());
        Ok(())
    }

    #[test]
    fn extractor_is_scoped_to_each_signed_in_story() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let session = dir.path().join("fake");
        let story = "https://www.instagram.com/stories/demo/123/";
        let mut cmd = Command::new("yt-dlp");
        assert!(configure(&mut cmd, story, None)?.is_none());
        assert!(!cmd.get_args().any(|v| v == "--cookies"));
        for url in [
            "https://www.instagram.com/p/abc/",
            "https://www.instagram.com/stories/highlights/123/",
        ] {
            let mut cmd = Command::new("yt-dlp");
            assert!(configure(&mut cmd, url, Some(&session))?.is_none());
            assert!(!cmd.get_args().any(|v| v == "--plugin-dirs"));
        }
        let first = configure(&mut cmd, story, Some(&session))?.unwrap();
        let second = configure(&mut Command::new("yt-dlp"), story, Some(&session))?.unwrap();
        assert_ne!(first.path(), second.path());
        let plugin = first
            .path()
            .join("kava/yt_dlp_plugins/extractor/kava_stories.py");
        assert!(plugin.is_file());
        drop(first);
        assert!(!plugin.exists());
        assert!(second.path().is_dir());
        Ok(())
    }

    #[test]
    fn only_trusted_media_and_isolated_cookies() {
        assert_eq!(
            media("https://www.instagram.com/stories/demo/123?utm_source=x"),
            Some(Media::Story)
        );
        assert_eq!(
            media("https://instagram.com/stories/demo/"),
            Some(Media::Collection)
        );
        assert_eq!(
            media("https://www.instagram.com/reel/X-y_z/"),
            Some(Media::Post)
        );
        assert_eq!(
            media("https://instagram.com/stories/highlights/123/"),
            Some(Media::Collection)
        );
        for invalid in [
            "http://www.instagram.com/p/id",
            "https://instagram.com.evil.org/p/42",
            "https://example.com/?s=https://instagram.com/p/42",
            "https://instagram.com:8080/p/42",
            "https://user@instagram.com/p/abc",
            "https://instagram.com/stories/highlights/",
            "https://instagram.com/stories/highlights/abc/",
            "https://instagram.com/stories/demo/1/extra",
        ] {
            assert!(media(invalid).is_none());
        }
        assert!(jar([("sessionid", "fake\ninjected")].into_iter()).is_none());
        assert_eq!(
            jar([("sessionid", "mock%3D"), ("other", "private")].into_iter()).unwrap(),
            "# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\tmock%3D\n"
        );
    }

    #[test]
    fn selection_is_stable_and_never_accepts_filter_syntax() {
        let ids = selection([Some("B-z"), Some("A_b")].into_iter()).unwrap();
        assert_eq!(story_filter(&ids).unwrap(), "id~=^(?:A_b|B-z)$");
        for bad in [
            "1:3",
            "stories:",
            "stories:a|a",
            "stories:a.*",
            "stories:foo|bar&other",
        ] {
            assert!(story_filter(bad).is_err());
        }
    }
}
