use super::*;
use crate::db::Database;
use std::fs;

#[test]
fn local_drop_forbids_virtual_roots_parent_and_secondary_streams() {
    #[cfg(windows)]
    for name in [
        r"C:\",
        r"\\server\share\film.mp4",
        r"\\?\C:\library\movie.mp4",
        r"\\.\C:\library\film.mp4",
        r"C:\library\..\movie.mp4",
        r"C:\library\movie.mp4:other.mp4",
        r"C:\library\movie.mp4 ",
        "file:///D:/film.mp4",
    ] {
        assert!(!local_path(Path::new(name), true), "{name}");
    }
    for name in ["", "https://example.net/a.mp3", "../one.wav", "track.mp3"] {
        assert!(!local_path(Path::new(name), true));
    }
    let tmp = tempfile::tempdir().unwrap();
    let movie = tmp.path().join("sound.wav");
    fs::write(&movie, b"not a real clip").unwrap();
    assert!(local_path(&movie, false));
    assert!(local_path(&tmp.path().join("new"), true));
    assert!(!local_path(&tmp.path().join("new"), false));
}

#[test]
fn origin_is_main_local_document_only() {
    assert!(trusted_source("http://tauri.localhost/"));
    assert!(trusted_source("https://tauri.localhost/index.html#library"));
    for url in [
        "https://instagram.com/",
        "file:///C:/music.mp3",
        "http://tauri.localhost.example.com",
        "https://tauri.localhost:345",
        "https://someone@tauri.localhost/",
        "data:text/html,x",
    ] {
        assert!(!trusted_source(url));
    }
}

#[test]
fn directory_and_known_file_are_separate_and_no_folder_is_authorized() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("sélection");
    let album = folder.join("album");
    fs::create_dir_all(&album).unwrap();
    let one = album.join("one.mp4");
    let known = tmp.path().join("known.mp3");
    let outside = tmp.path().join("outside.wav");
    for path in [&one, &known, &outside, &folder.join("ignore.txt")] {
        fs::write(path, b"x").unwrap();
    }
    let input = discover(vec![folder.clone(), known.clone(), one.clone()]);
    assert_eq!(input.folders, vec!["sélection"]);
    assert_eq!(input.paths.len(), 2);
    assert_eq!(input.duplicates, 1);
    assert!(input.paths.iter().any(|(path, _)| path == &one));
    assert!(input.paths.iter().any(|(path, _)| path == &known));
    assert!(input.paths.iter().all(|(path, _)| path != &outside));
    let empty = Inbox::default();
    assert!(empty.lease(&one, Action::Play).is_none());
    assert!(empty.lease(&folder, Action::Convert).is_none());
}

#[test]
fn copy_terms_account_for_both_media_kinds_on_a_single_drive() {
    let tmp = tempfile::tempdir().unwrap();
    let destinations = Destinations {
        audio: Destination {
            path: tmp.path().join("audio"),
            available: Some(29_000_000),
        },
        video: Destination {
            path: tmp.path().join("video"),
            available: Some(29_000_000),
        },
    };
    assert!(destinations.fits(10_000_000, 0));
    assert!(destinations.fits(0, 12_000_000));
    assert!(!destinations.fits(10_000_000, 12_000_000));
}

#[tokio::test]
#[ignore = "needs FFmpeg and FFprobe"]
async fn actual_media_only_no_indirect_playlist_and_no_grant_before_explicit_selection(
) -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("original.wav");
    let hidden = dir.path().join("unselected.wav");
    let indirect = dir.path().join("deceptive.mp4");
    let broken = dir.path().join("broken.mp4");
    let result = std::process::Command::new("ffmpeg")
        .args([
            "-loglevel",
            "error",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "sine=duration=1",
        ])
        .arg(&path)
        .status()?;
    assert!(result.success());
    fs::copy(&path, &hidden)?;
    fs::write(&indirect, "ffconcat version 1.0\nfile original.wav\n")?;
    fs::write(&broken, b"not a movie")?;
    let ffprobe = Path::new("ffprobe");
    let state = AppState::from_database(Database::memory()?);
    assert!(inspect(&state, &indirect, None, ffprobe).await.is_none());
    assert!(inspect(&state, &broken, None, ffprobe).await.is_none());
    let file = inspect(&state, &path, None, ffprobe).await.unwrap();
    let other = inspect(&state, &hidden, None, ffprobe).await.unwrap();
    assert_eq!(file.item.kind, "audio");
    assert_eq!(file.item.bytes, fs::metadata(&path)?.len());
    assert!(!serde_json::to_string(&file.item)?.contains("path"));
    let ticket = uuid::Uuid::new_v4().to_string();
    let id = file.item.id.clone();
    let inbox = Inbox::default();
    inbox.begin(&ticket);
    inbox.finish(&ticket, vec![file.clone(), other], None);
    assert!(inbox.lease(&path, Action::Play).is_none());
    assert!(inbox.take("other", &[id.clone()]).is_err());
    assert!(inbox.take(&ticket, &[String::from("bad")]).is_err());
    let chosen = inbox.take(&ticket, &[id.clone()]).unwrap();
    assert_eq!(chosen.len(), 1);
    assert!(inbox.take(&ticket, &[id.clone()]).is_err());
    inbox.grant(&ticket, Action::Play, chosen);
    assert!(inbox.lease(&path, Action::Play).is_some());
    assert!(inbox.lease(&hidden, Action::Play).is_none());
    assert!(inbox.lease(&path, Action::Convert).is_none());
    inbox.forget(&ticket);
    assert!(inbox.lease(&path, Action::Play).is_none());
    let folder = dir.path().join("import");
    fs::create_dir_all(&folder)?;
    let source = fs::read(&path)?;
    fs::write(folder.join("original.wav"), b"keep")?;
    assert!(publish_copy(&file, &folder)?);
    assert_eq!(fs::read(folder.join("original.wav"))?, b"keep");
    assert_eq!(fs::read(folder.join("original (1).wav"))?, source);
    assert!(!publish_copy(&file, &folder)?);
    assert_eq!(fs::read_dir(&folder)?.count(), 2);
    assert_eq!(fs::read(&path)?, source);
    Ok(())
}
