use crate::db::{Database, LibraryCacheRecord, PlaylistRecord};
use crate::state::AppState;

fn cached(id: &str, path: &str) -> LibraryCacheRecord {
    LibraryCacheRecord {
        id: id.into(),
        video_id: None,
        source: "unknown".into(),
        source_label: None,
        kind: "audio".into(),
        title: "Leçon".into(),
        uploader: "Équipe".into(),
        license_label: None,
        path: path.into(),
        artwork_path: None,
        webpage_url: None,
        duration_sec: Some(123),
        size_bytes: Some(42),
        created_at: "2026".into(),
        playlist_id: None,
        playlist_name: None,
        folder_id: None,
        folder_name: None,
        folder_path: None,
        folder_kind: None,
        updated_at: "2026".into(),
    }
}

fn list(id: &str, members: &[&str]) -> PlaylistRecord {
    PlaylistRecord {
        id: id.into(),
        name: id.into(),
        item_ids: members.iter().map(|v| v.to_string()).collect(),
        created_at: "2026".into(),
        updated_at: "2026".into(),
    }
}

#[test]
fn archive_additions_are_atomic_and_never_replace_an_existing_entry() {
    let state = AppState::from_database(Database::memory().unwrap());
    state
        .sync_library_cache(&[cached("old", "one.mp3")], &[])
        .unwrap();
    state.save_playlists(&[list("old-list", &["old"])]).unwrap();
    let lists = vec![list("old-list", &["old"]), list("new", &["new", "old"])];
    let row = cached("new", "two.mp3");
    for collision in [cached("bad", "one.mp3"), cached("old", "bad.mp3")] {
        assert!(state
            .save_catalog_with_files(&lists, &[], &[], &[row.clone(), collision])
            .is_err());
        let existing = state.cached_library_items().unwrap();
        assert_eq!(existing.len(), 1);
        assert_eq!(existing[0].id, "old");
        assert_eq!(existing[0].path, "one.mp3");
        assert_eq!(state.playlists().unwrap().len(), 1);
    }
    let mut invalid = lists.clone();
    invalid.push(invalid[1].clone());
    assert!(state
        .save_catalog_with_files(&invalid, &[], &[], std::slice::from_ref(&row))
        .is_err());
    assert_eq!(state.cached_library_items().unwrap().len(), 1);
    state
        .save_catalog_with_files(&lists, &[], &[], &[row])
        .unwrap();
    let items = state.cached_library_items().unwrap();
    assert_eq!(items.len(), 2);
    let badge = |name: &str| {
        items
            .iter()
            .find(|r| r.id == name)
            .unwrap()
            .playlist_id
            .clone()
    };
    assert_eq!(badge("old").as_deref(), Some("old-list"));
    assert_eq!(badge("new").as_deref(), Some("new"));
    assert_eq!(state.playlists().unwrap().len(), 2);
}
use super::{packing::*, schema::*, Work};
use std::{fs, io::Read, path::Path};

#[test]
fn shared_android_fixture_requires_flat_unique_media_and_exact_memberships() {
    let fixture = include_bytes!("../../../shared/kava-portable.fixture.json");
    let manifest = Manifest::parse(fixture).unwrap();
    assert_eq!(manifest.groups.len(), 2);
    assert_eq!(manifest.groups[0].media_ids, ["a", "b"]);
    assert_eq!(manifest.groups[1].media_ids, ["b"]);
    assert_eq!(manifest.media[0].sha256, digest(b"abc"));
    assert_eq!(manifest.media[1].sha256, digest(b"hello"));
    assert_eq!(
        Manifest::parse(&manifest.encode().unwrap()).unwrap(),
        manifest
    );
    let raw = serde_json::from_slice::<serde_json::Value>(fixture).unwrap();
    let rejects = |value: &serde_json::Value| {
        assert!(Manifest::parse(&serde_json::to_vec(value).unwrap()).is_err())
    };
    for invalid in [
        "../x.mp3",
        "media/a/b.mp3",
        "media\\foo.mp3",
        "C:/foo.mp3",
        "/media/b.mp3",
        "media/..mp3",
        "media/x.mp3:alternate",
        "media/%2f.mp3",
        "media/NUL.mp3",
    ] {
        let mut changed = raw.clone();
        changed["media"][0]["file"] = invalid.into();
        rejects(&changed);
    }
    for (key, value) in [
        ("bytes", 0.into()),
        ("bytes", (-1).into()),
        ("bytes", (1u64 << 41).into()),
        ("bytes", "3".into()),
        ("sha256", "abc".into()),
        ("id", "b".into()),
        ("file", "media/002.Mp4".into()),
        ("sha256", raw["media"][1]["sha256"].clone()),
        ("url", "https://example.org/".into()),
    ] {
        let mut changed = raw.clone();
        changed["media"][0][key] = value;
        rejects(&changed);
    }
    let mut changed = raw.clone();
    changed["playlists"][0]["mediaIds"][0] = "c".into();
    rejects(&changed);
    let mut changed = raw.clone();
    changed["playlists"][0]["name"] = "https://example.org/a".into();
    changed["playlists"][1]["name"] = "https://example.org/b".into();
    rejects(&changed);
    let mut changed = raw;
    changed["playlists"][0]["mediaIds"] = serde_json::json!(["b"]);
    rejects(&changed);
}

fn silence() -> Vec<u8> {
    let length = 16_000u32 * 2 * 3;
    let mut data = b"RIFF".to_vec();
    data.extend((length + 36).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend([1, 0, 1, 0]);
    data.extend(16_000u32.to_le_bytes());
    data.extend(32_000u32.to_le_bytes());
    data.extend([2, 0, 16, 0]);
    data.extend(b"data");
    data.extend(length.to_le_bytes());
    data.resize((length + 44) as usize, 0);
    data
}

pub(super) fn fixture_state(root: &Path) -> AppState {
    let state = AppState::from_database(Database::memory().unwrap());
    let mut rows = vec![];
    for id in ["cold", "twin"] {
        let file = root.join(format!("{id}.wav"));
        fs::write(&file, silence()).unwrap();
        let mut row = cached(id, &crate::path_utils::normalize_path(&file));
        row.title = "Silence".into();
        row.uploader = "Kava".into();
        row.duration_sec = Some(3);
        row.size_bytes = Some(fs::metadata(&file).unwrap().len());
        row.updated_at = crate::db::utc_now_string();
        row.webpage_url = Some("https://example.org/resource?access_token=private".into());
        rows.push(row);
    }
    state.sync_library_cache(&rows, &[]).unwrap();
    state
        .save_playlists(&[
            list("Portable A", &["cold", "twin"]),
            list("Portable B", &["twin"]),
        ])
        .unwrap();
    state
}

#[test]
fn replaced_copy_is_not_exported_as_the_previous_recording() {
    let tmp = tempfile::tempdir().unwrap();
    let state = fixture_state(tmp.path());
    let path = tmp.path().join("cold.wav");
    let check = || {
        let plan = prepare_export(&state, &["Portable A".into()], &Work::default()).unwrap();
        assert_eq!(plan.manifest.media.len(), 1);
        assert_eq!(plan.manifest.media[0].sha256, digest(silence()));
        assert_eq!(plan.omitted.len(), 1);
    };
    fs::write(&path, b"different").unwrap();
    check();

    let mut same_size = silence();
    same_size[85] = 1;
    fs::write(&path, &same_size).unwrap();
    let after = std::time::SystemTime::now() + std::time::Duration::from_secs(2);
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(after)
        .unwrap();
    check();
    assert_eq!(fs::read(path).unwrap(), same_size);
}

#[test]
fn zip_places_android_manifest_first_and_copies_each_digest_once() {
    let tmp = tempfile::tempdir().unwrap();
    let state = fixture_state(tmp.path());
    let work = Work::default();
    let plan = prepare_export(&state, &["Portable A".into(), "Portable B".into()], &work).unwrap();
    assert_eq!(plan.manifest.media.len(), 1);
    assert_eq!(plan.manifest.groups[0].media_ids, ["001"]);
    assert_eq!(plan.manifest.groups[1].media_ids, ["001"]);
    let file = tmp.path().join("portable.zip");
    plan.write_zip(&file, &work).unwrap();
    let bytes = fs::read(&file).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("private"));
    assert!(!String::from_utf8_lossy(&bytes).contains("cold.wav"));
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    zip.validate_header_consistency().unwrap();
    assert_eq!(zip.len(), 2);
    assert_eq!(zip.by_index(0).unwrap().name_raw(), b"kava.json");
    let mut actual = vec![];
    zip.by_index(1).unwrap().read_to_end(&mut actual).unwrap();
    assert_eq!(actual, silence());
    assert!(plan.write_zip(&file, &work).is_err());
    assert_eq!(fs::read(&file).unwrap(), bytes);
    let second = tmp.path().join("aborted.zip");
    fs::write(tmp.path().join("cold.wav"), b"changed").unwrap();
    assert!(plan.write_zip(&second, &work).is_err());
    assert!(!second.exists());
}

#[test]
fn a_saved_page_exports_the_labels_shown_in_the_library_and_never_its_url() {
    let tmp = tempfile::tempdir().unwrap();
    let state = fixture_state(tmp.path());
    crate::online::save_record(
        &state,
        crate::online::SavedLink {
            url: "https://example.org/recording".into(),
            title: "Titre de la fiche".into(),
            uploader: "Orchestre".into(),
            kind: "audio".into(),
            ..Default::default()
        },
        Some("cold"),
    )
    .unwrap();
    let plan = prepare_export(&state, &["Portable A".into()], &Work::default()).unwrap();
    let track = &plan.manifest.media[0];
    assert_eq!(track.title, "Titre de la fiche");
    assert_eq!(track.creator, "Orchestre");
    assert!(!String::from_utf8_lossy(&plan.manifest.encode().unwrap()).contains("example.org"));
}

#[test]
fn an_explicitly_empty_playlist_can_round_trip_as_an_empty_archive() {
    let tmp = tempfile::tempdir().unwrap();
    let state = fixture_state(tmp.path());
    state.save_playlists(&[list("Vide", &[])]).unwrap();
    let plan = prepare_export(&state, &["Vide".into()], &Work::default()).unwrap();
    let file = tmp.path().join("empty.zip");
    plan.write_zip(&file, &Work::default()).unwrap();
    let other = AppState::from_database(Database::memory().unwrap());
    let review = super::reading::prepare_import(&other, &file, &Work::default()).unwrap();
    assert_eq!(review.manifest().groups[0].name, "Vide");
    assert!(review.manifest().media.is_empty());
}

#[test]
#[cfg(windows)]
#[ignore = "Opt in with KAVA_PORTABLE_LARGE_DIR on a local sparse-capable disk with 10 GiB free"]
fn real_zip64_preview_and_one_gib_volumes() {
    use super::{parts::GIB, Output, Prepared};
    use std::io::Write;
    use std::path::PathBuf;

    const LENGTH: u64 = 4 * GIB + 120;
    let root = PathBuf::from(std::env::var_os("KAVA_PORTABLE_LARGE_DIR").unwrap());
    assert!(root.is_absolute() && root.is_dir());
    super::check_path(&root).unwrap();
    assert!(crate::intake::free_space(&root).unwrap() > 10 * GIB);
    let temp = tempfile::Builder::new()
        .prefix("kava-zip64-")
        .tempdir_in(root)
        .unwrap();
    let path = temp.path().join("silence.wav");
    fs::File::create_new(&path).unwrap();
    let fsutil = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join("System32")
        .join("fsutil.exe");
    let result = std::process::Command::new(fsutil)
        .current_dir(temp.path())
        .args(["sparse", "setflag"])
        .arg(&path)
        .output()
        .unwrap();
    assert!(result.status.success(), "Cannot mark test file sparse");
    {
        // RF64 PCM silence. The only allocated data are the 80-byte header and
        // filesystem metadata. Its logical size needs ZIP64 in the local header.
        let mut file = fs::File::options().write(true).open(&path).unwrap();
        let pcm = LENGTH - 80;
        let mut header = b"RF64".to_vec();
        header.extend(u32::MAX.to_le_bytes());
        header.extend(b"WAVEds64");
        header.extend(28u32.to_le_bytes());
        header.extend((LENGTH - 8).to_le_bytes());
        header.extend(pcm.to_le_bytes());
        header.extend((pcm / 2).to_le_bytes());
        header.extend(0u32.to_le_bytes());
        header.extend_from_slice(&silence()[12..40]);
        header.extend(u32::MAX.to_le_bytes());
        assert_eq!(header.len(), 80);
        file.write_all(&header).unwrap();
        file.set_len(LENGTH).unwrap();
        file.sync_all().unwrap();
    }
    let state = AppState::from_database(Database::memory().unwrap());
    let mut row = cached("rf64", &crate::path_utils::normalize_path(&path));
    row.size_bytes = Some(LENGTH);
    row.updated_at = crate::db::utc_now_string();
    row.duration_sec = Some((LENGTH - 80) / 32000);
    state.sync_library_cache(&[row], &[]).unwrap();
    state.save_playlists(&[list("Long", &["rf64"])]).unwrap();
    let work = Work::default();
    let target = temp.path().join("Volumes");
    println!("Source length {LENGTH}, calculating SHA-256");
    let start = std::time::Instant::now();
    let request = Prepared::Export {
        plan: prepare_export(&state, &["Long".into()], &work).unwrap(),
        path: target.clone(),
        output: Output::Parts,
    };
    let preview = request.review().unwrap();
    let layout = preview.parts.unwrap();
    println!(
        "Preview {layout:?}, {} files, {:?} elapsed",
        layout.count(),
        start.elapsed()
    );
    assert_eq!(layout.count(), 5);
    assert_eq!(layout.size, GIB);
    assert!(layout.bytes > LENGTH && layout.bytes < LENGTH + 4096);
    assert!(preview.volumes[0].required > layout.bytes);
    let Prepared::Export { plan, .. } = request else {
        unreachable!()
    };
    plan.write_parts(&target, GIB, &work).unwrap();
    let actual: Vec<_> = (1..=layout.count())
        .map(|i| {
            fs::metadata(target.join(format!("kava.zip.{i:04}")))
                .unwrap()
                .len()
        })
        .collect();
    println!("Written {actual:?}, {:?} elapsed", start.elapsed());
    assert_eq!(actual, [GIB, GIB, GIB, GIB, layout.bytes - 4 * GIB]);
    let empty = AppState::from_database(Database::memory().unwrap());
    let read = super::reading::prepare_import(&empty, &target, &work).unwrap();
    assert_eq!(read.manifest(), &plan.manifest);
    assert_eq!(read.needed(), LENGTH);
    assert_eq!(read.contents.parts.unwrap().layout(), layout);
    println!(
        "ZIP64 headers, CRC and SHA-256 verified in {:?}",
        start.elapsed()
    );
    temp.close().unwrap();
}

#[test]
#[ignore = "Prepared on demand to cross-check Android import with a synthetic PCM source"]
fn write_android_sample() {
    let file = std::path::PathBuf::from(std::env::var_os("KAVA_PORTABLE_TEST_EXPORT").unwrap());
    assert!(file.is_absolute() && !file.exists());
    let tmp = tempfile::tempdir().unwrap();
    let work = Work::default();
    let state = fixture_state(tmp.path());
    let plan = prepare_export(&state, &["Portable A".into(), "Portable B".into()], &work).unwrap();
    match file.file_name().unwrap().to_str() {
        Some("portable-windows.zip") => plan.write_zip(&file, &work).unwrap(),
        Some("portable-windows-parts") => plan.write_parts(&file, 521, &work).unwrap(),
        _ => panic!("Specify portable-windows.zip or portable-windows-parts in a test directory"),
    }
}

pub(super) fn android_sample_path() -> std::path::PathBuf {
    let path = std::path::PathBuf::from(std::env::var_os("KAVA_PORTABLE_TEST_IMPORT").unwrap());
    assert!(path.is_absolute());
    match path.file_name().unwrap().to_str() {
        Some("portable-android.zip") => assert!(path.is_file()),
        Some(
            "portable-android-parts"
            | "portable-android-parts-api29"
            | "portable-android-parts-api36",
        ) => assert!(path.is_dir()),
        _ => panic!("Expected the Android-generated portable ZIP or parts directory"),
    }
    path
}
#[test]
fn folder_can_be_moved_and_imported_without_overwriting_a_previous_copy() {
    let root = tempfile::tempdir().unwrap();
    let source = fixture_state(root.path());
    let work = Work::default();
    let plan = prepare_export(&source, &["Portable A".into(), "Portable B".into()], &work).unwrap();
    let folder = root.path().join("Prepared");
    plan.write_folder(&folder, &work).unwrap();
    assert!(plan.write_folder(&folder, &work).is_err());
    let renamed = root.path().join("Renommé");
    fs::rename(&folder, &renamed).unwrap();
    let empty = AppState::from_database(Database::memory().unwrap());
    let read = super::reading::prepare_import(&empty, &renamed, &work).unwrap();
    assert_eq!(read.needed(), 96044);
    assert_eq!(read.manifest(), &plan.manifest);
    fs::write(renamed.join("media").join("unexpected.exe"), b"not media").unwrap();
    assert!(super::reading::prepare_import(&empty, &renamed, &work).is_err());
}

#[test]
fn shared_labels_hide_encoded_private_information_in_the_manifest() {
    let labels: serde_json::Value =
        serde_json::from_str(include_str!("../../../shared/kava-labels.fixture.json")).unwrap();
    for field in ["private", "public"] {
        for item in labels[field].as_array().unwrap() {
            let text = item.as_str().unwrap();
            let expected = if field == "private" { "" } else { text };
            assert_eq!(label(text, 240), expected, "{text}");
        }
    }
}

#[test]
fn archive_labels_never_include_local_or_account_material() {
    for text in [
        "C:\\Users\\someone\\clip.mov",
        "/home/account/private.mp4",
        "https://example.org/item",
        "cookie=abc",
        "Authorization: Bearer secret",
        "Session token = value",
        "part www.example.org",
    ] {
        assert!(label(text, 240).is_empty(), "{text}");
    }
    assert_eq!(label("Béatrice 🖋", 10), "Béatrice");
}

#[test]
fn only_the_request_owner_can_cancel_an_active_task() {
    let desk = super::Portable::default();
    let id = uuid::Uuid::new_v4().to_string();
    let task = desk.begin(&id).unwrap();
    assert!(desk.begin(&uuid::Uuid::new_v4().to_string()).is_err());
    desk.cancel("unrelated");
    assert!(!task.stop.load(std::sync::atomic::Ordering::Relaxed));
    desk.cancel(&id);
    assert!(task.stop.load(std::sync::atomic::Ordering::Relaxed));
    drop(task);
    assert!(desk.begin(&id).is_ok());
}
