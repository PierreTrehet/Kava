use super::{packing::prepare_export, publish::*, reading::prepare_import, Work};
use crate::{
    db::{Database, PreferencesRecord},
    path_utils::normalize_path,
    state::AppState,
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};

fn target(root: &Path) -> AppState {
    let state = AppState::from_database(Database::memory().unwrap());
    let dest = normalize_path(&root.join("received"));
    state
        .save_preferences(&PreferencesRecord {
            audio_dir: Some(dest.clone()),
            video_dir: Some(dest),
            ..Default::default()
        })
        .unwrap();
    state
}

fn archive(root: &Path) -> PathBuf {
    let state = super::tests::fixture_state(root);
    let file = root.join("portable.zip");
    let work = Work::default();
    prepare_export(&state, &["Portable A".into(), "Portable B".into()], &work)
        .unwrap()
        .write_zip(&file, &work)
        .unwrap();
    file
}

#[test]
fn insufficient_space_and_a_cancelled_copy_never_publish_anything() {
    let temp = tempfile::tempdir().unwrap();
    let state = target(temp.path());
    let work = Work::default();
    let file = archive(temp.path());
    let review = prepare_import(&state, &file, &work).unwrap();
    let placement = placement_with(&state, &review, |_| Some(review.needed() - 1)).unwrap();
    assert!(!placement.fits());
    assert!(stage(&state, &review, &placement, &work).is_err());
    let full = locations(&state, &review).unwrap();
    work.cancelled.store(true, Ordering::Relaxed);
    assert!(stage(&state, &review, &full, &work).is_err());
    assert!(!temp.path().join("received").exists());
    assert!(state.cached_library_items().unwrap().is_empty());
    assert!(state.playlists().unwrap().is_empty());
}

#[test]
fn changed_parts_require_another_review_before_staging_a_single_file() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let state = target(root);
    let source = super::tests::fixture_state(root);
    let work = Work::default();
    let dir = root.join("Volumes");
    prepare_export(&source, &["Portable A".into(), "Portable B".into()], &work)
        .unwrap()
        .write_parts(&dir, 8192, &work)
        .unwrap();
    let review = prepare_import(&state, &dir, &work).unwrap();
    let full = locations(&state, &review).unwrap();
    let low = placement_with(&state, &review, |_| Some(review.needed() - 1)).unwrap();
    assert!(!low.fits());
    assert!(stage(&state, &review, &low, &work).is_err());
    let count = review.contents.parts.as_ref().unwrap().layout().count();
    assert!(count > 1);
    let last = dir.join(format!("kava.zip.{count:04}"));
    let mut data = fs::read(&last).unwrap();
    data[0] ^= 1;
    fs::write(&last, &data).unwrap();
    assert_eq!(
        stage(&state, &review, &full, &work).err().unwrap(),
        "link.partsDamaged"
    );
    assert!(!root.join("received").exists());
    let descriptor = dir.join(super::parts::DESCRIPTOR);
    let mut index: serde_json::Value =
        serde_json::from_slice(&fs::read(&descriptor).unwrap()).unwrap();
    index["parts"][count - 1]["sha256"] = super::schema::digest(&data).into();
    fs::write(descriptor, serde_json::to_vec(&index).unwrap()).unwrap();
    assert_eq!(
        stage(&state, &review, &full, &work).err().unwrap(),
        "link.archiveChanged"
    );
    assert!(!root.join("received").exists());
    assert!(state.cached_library_items().unwrap().is_empty());
    assert!(state.playlists().unwrap().is_empty());
}

#[test]
fn a_destination_or_archive_change_requires_another_user_review() {
    let temp = tempfile::tempdir().unwrap();
    let state = target(temp.path());
    let work = Work::default();
    let file = archive(temp.path());
    let review = prepare_import(&state, &file, &work).unwrap();
    let initial = locations(&state, &review).unwrap();
    state
        .save_preferences(&PreferencesRecord {
            audio_dir: Some(normalize_path(&temp.path().join("elsewhere"))),
            ..Default::default()
        })
        .unwrap();
    assert!(stage(&state, &review, &initial, &work).is_err());
    let current = locations(&state, &review).unwrap();
    fs::write(&file, b"changed").unwrap();
    assert!(stage(&state, &review, &current, &work).is_err());
    assert!(!temp.path().join("received").exists());
    assert!(!temp.path().join("elsewhere").exists());
    assert!(state.playlists().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "Opt in with the Android-generated WAV zip and the project FFprobe executable"]
async fn publish_android_sample_then_repeat_and_handle_database_failure() {
    let path = super::tests::android_sample_path();
    let probe = PathBuf::from(std::env::var_os("KAVA_PORTABLE_TEST_FFPROBE").unwrap());
    assert!(probe.is_absolute() && probe.file_name().unwrap() == "ffprobe.exe");
    let temp = tempfile::tempdir().unwrap();
    let state = target(temp.path());
    let received = temp.path().join("received");
    fs::create_dir(&received).unwrap();
    let existing = received.join("Silence.wav");
    fs::write(&existing, b"keep this file").unwrap();
    let work = Work::default();
    for trial in 0..3 {
        let review = prepare_import(&state, &path, &work).unwrap();
        assert_eq!(review.needed(), if trial == 2 { 0 } else { 96044 });
        let plan = locations(&state, &review).unwrap();
        let staged = stage(&state, &review, &plan, &work).unwrap();
        let verified = staged.verify(&probe, &work).await.unwrap();
        if trial == 0 {
            state.db().connection().execute_batch(
                "CREATE TRIGGER fail_import BEFORE INSERT ON library_playlists BEGIN SELECT RAISE(ABORT, 'test rollback'); END;"
            ).unwrap();
            assert!(verified.publish(&state, &review, &work).is_err());
            state
                .db()
                .connection()
                .execute_batch("DROP TRIGGER fail_import;")
                .unwrap();
            assert!(
                state.cached_library_items().unwrap().is_empty()
                    && state.playlists().unwrap().is_empty()
            );
            assert_eq!(fs::read_dir(&received).unwrap().count(), 1);
            assert!(crate::organizer::all_details(&state).unwrap().is_empty());
        } else {
            let result = verified.publish(&state, &review, &work).unwrap();
            assert_eq!(result.files, if trial == 1 { 1 } else { 0 });
            assert_eq!(result.created, if trial == 1 { 2 } else { 0 });
            assert_eq!(fs::read_dir(&received).unwrap().count(), 2);
            let indexed = state.cached_library_items().unwrap();
            assert_eq!(indexed.len(), 1);
            assert_eq!(fs::metadata(&indexed[0].path).unwrap().len(), 96044);
            assert_eq!(indexed[0].webpage_url, None);
            // A collision adds a numeric suffix to the copied file name.
            // It must not rename the displayed title after a raw rescan.
            let mut probe = indexed[0].clone();
            probe.title = "Silence (2)".into();
            state.sync_library_cache(&[probe], &[]).unwrap();
            let exported =
                prepare_export(&state, &[state.playlists().unwrap()[0].id.clone()], &work).unwrap();
            assert_eq!(exported.manifest.media[0].title, "Silence");
            assert_eq!(state.playlists().unwrap().len(), 2);
            for group in state.playlists().unwrap() {
                assert_eq!(group.item_ids, [indexed[0].id.clone()]);
            }
        }
        assert_eq!(fs::read(&existing).unwrap(), b"keep this file");
    }
}
