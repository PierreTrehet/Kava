use super::{packing::prepare_export, reading::*, schema::*, Status, Work};
use crate::{db::Database, state::AppState};
use std::{fs, io::Write, path::Path};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

fn archive(path: &Path, entries: &[(&str, &[u8])]) {
    let mut writer = ZipWriter::new(fs::File::create_new(path).unwrap());
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in entries {
        writer.start_file(name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn inspect_validates_payloads_and_reports_missing_and_unknown_formats_separately() {
    let fixture = include_bytes!("../../../shared/kava-portable.fixture.json");
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::from_database(Database::memory().unwrap());
    let work = Work::default();
    let mut manifest = Manifest::parse(fixture).unwrap();
    manifest.media[0].file = "media/001.xyz".into();
    let zip = temp.path().join("example.zip");
    archive(
        &zip,
        &[
            ("kava.json", &manifest.encode().unwrap()),
            ("media/001.xyz", b"abc"),
        ],
    );
    let review = prepare_import(&state, &zip, &work).unwrap();
    assert_eq!(
        review.status(&review.manifest().media[0]),
        Status::Unsupported
    );
    assert_eq!(review.status(&review.manifest().media[1]), Status::Missing);
    assert_eq!(review.needed(), 0);
    for (n, entries) in [
        vec![
            ("kava.json", fixture.as_slice()),
            ("media/001.mp3", "bad".as_bytes()),
        ],
        vec![
            ("kava.json", fixture.as_slice()),
            ("../unwanted.exe", "bad".as_bytes()),
        ],
        vec![
            ("media/001.mp3", b"abc".as_slice()),
            ("kava.json", fixture.as_slice()),
        ],
        vec![
            ("kava.json", fixture.as_slice()),
            ("media/001.mp3", "abcd".as_bytes()),
        ],
        vec![
            ("kava.json", fixture.as_slice()),
            ("media/001.mp3", b"abc".as_slice()),
            ("other", "bad".as_bytes()),
        ],
    ]
    .into_iter()
    .enumerate()
    {
        let file = temp.path().join(format!("unsafe-{n}.zip"));
        archive(&file, &entries);
        assert!(prepare_import(&state, &file, &work).is_err());
    }
    assert!(state.cached_library_items().unwrap().is_empty());
    assert!(state.playlists().unwrap().is_empty());
}

#[test]
fn a_renamed_local_copy_satisfies_two_lists_without_another_file() {
    let temp = tempfile::tempdir().unwrap();
    let state = super::tests::fixture_state(temp.path());
    let work = Work::default();
    let plan = prepare_export(&state, &["Portable A".into(), "Portable B".into()], &work).unwrap();
    let file = temp.path().join("saved.zip");
    plan.write_zip(&file, &work).unwrap();
    let review = prepare_import(&state, &file, &work).unwrap();
    assert_eq!(review.status(&review.manifest().media[0]), Status::Present);
    assert_eq!(review.needed(), 0);
}

#[test]
fn split_folder_is_one_zip_even_when_entries_cross_many_boundaries() {
    let temp = tempfile::tempdir().unwrap();
    let source = super::tests::fixture_state(temp.path());
    let work = Work::default();
    let plan =
        super::packing::prepare_export(&source, &["Portable A".into(), "Portable B".into()], &work)
            .unwrap();
    let zip = temp.path().join("test.zip");
    plan.write_zip(&zip, &work).unwrap();
    let zip = std::fs::read(&zip).unwrap();
    let dir = temp.path().join("Portable");
    std::fs::create_dir(&dir).unwrap();
    let mut parts = vec![];
    for (index, part) in zip.chunks(521).enumerate() {
        std::fs::write(dir.join(format!("kava.zip.{:04}", index + 1)), part).unwrap();
        parts.push(serde_json::json!({"sha256":super::schema::digest(part),"bytes":part.len()}));
    }
    let descriptor =
        serde_json::json!({"version":1,"format":"kava-zip-parts","bytes":zip.len(),"parts":parts});
    std::fs::write(dir.join("kava.parts.json"), descriptor.to_string()).unwrap();
    let state = AppState::from_database(Database::memory().unwrap());
    let read = prepare_import(&state, &dir, &work).unwrap();
    assert_eq!(read.manifest(), &plan.manifest);
    assert_eq!(read.needed(), 96044);
    assert_eq!(prepare_import(&source, &dir, &work).unwrap().needed(), 0);
}

#[test]
fn invalid_split_descriptor_cannot_fall_back_to_the_plain_folder() {
    let temp = tempfile::tempdir().unwrap();
    let source = super::tests::fixture_state(temp.path());
    let work = Work::default();
    let plan = super::packing::prepare_export(&source, &["Portable A".into()], &work).unwrap();
    let path = temp.path().join("Ordinaire");
    plan.write_folder(&path, &work).unwrap();
    std::fs::write(path.join("kava.parts.json"), b"{}").unwrap();
    assert!(prepare_import(&source, &path, &work).is_err());
}

#[test]
#[ignore = "Optional Android-generated sample with two lists sharing a single local WAV"]
fn read_android_sample() {
    let path = super::tests::android_sample_path();
    let state = AppState::from_database(Database::memory().unwrap());
    let review = prepare_import(&state, &path, &Work::default()).unwrap();
    assert_eq!(review.manifest().groups.len(), 2);
    assert_eq!(
        review.manifest().groups[0].media_ids,
        review.manifest().groups[1].media_ids
    );
    assert_eq!(review.manifest().media.len(), 1);
    assert_eq!(review.manifest().media[0].title, "Silence");
    assert_eq!(review.needed(), 96044);
}
