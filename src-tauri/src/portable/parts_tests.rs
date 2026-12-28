use super::*;
use crate::portable::{
    packing::prepare_export, reading::prepare_import, tests::fixture_state, Output, Prepared,
};
use crate::{db::Database, state::AppState};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;

fn pack(root: &Path) -> crate::portable::packing::Export {
    prepare_export(
        &fixture_state(root),
        &["Portable A".into(), "Portable B".into()],
        &Work::default(),
    )
    .unwrap()
}

#[test]
fn descriptor_is_strict_bounded_and_contains_no_paths() {
    let hash = "ab".repeat(32);
    let part = json!({"bytes":2,"sha256":hash});
    let valid = json!({"format":FORMAT,"version":1,"parts":[part,part,{"sha256":hash,"bytes":1}],"bytes":5});
    let parse = |value: &Value| Inventory::parse(&serde_json::to_vec(value).unwrap());
    // serde derives normally accept positional arrays for structs. This
    // interchange format requires a JSON object at both levels.
    let top_array = json!([FORMAT, 1, 5, valid["parts"]]);
    assert!(parse(&top_array).is_err());
    let mut nested_array = valid.clone();
    nested_array["parts"][0] = json!([2, hash]);
    assert!(parse(&nested_array).is_err());
    assert_eq!(
        parse(&valid).unwrap().layout(),
        Layout { bytes: 5, size: 2 }
    );
    for (key, value) in [
        ("format", json!("kava-portable")),
        ("version", json!(2)),
        ("version", json!(1.0)),
        ("filename", json!("kava.zip.0001")),
        ("bytes", json!(true)),
        ("bytes", json!("5")),
        ("bytes", json!(4)),
        ("bytes", json!(-5)),
        ("bytes", json!(5.0)),
        ("parts", json!([])),
    ] {
        let mut test = valid.clone();
        test[key] = value;
        assert!(parse(&test).is_err(), "{key}");
    }
    for (key, value) in [
        ("path", json!("../music")),
        ("bytes", json!("2")),
        ("bytes", json!(2.0)),
        ("sha256", json!(hash.to_uppercase())),
        ("sha256", json!("z".repeat(64))),
        ("sha256", json!("a".repeat(65))),
        ("sha256", json!(null)),
    ] {
        let mut test = valid.clone();
        test["parts"][1][key] = value;
        assert!(parse(&test).is_err(), "{key}");
    }
    for lengths in [
        vec![1, 0],
        vec![1, 2],
        vec![2, 1, 2],
        vec![0],
        vec![2 * GIB + 1],
        vec![1; MAX_PARTS + 1],
    ] {
        let mut test = valid.clone();
        test["bytes"] = json!(lengths.iter().sum::<u64>());
        test["parts"] = json!(lengths
            .iter()
            .map(|size| json!({"bytes":size,"sha256":hash}))
            .collect::<Vec<_>>());
        assert!(parse(&test).is_err());
    }
    let maximum = json!({"format":FORMAT,"version":1,"bytes":2*GIB*MAX_PARTS as u64,
        "parts":vec![json!({"bytes":2*GIB,"sha256":hash});MAX_PARTS]});
    assert_eq!(parse(&maximum).unwrap().layout().count(), MAX_PARTS);
    let repeated = valid.to_string().replacen('{', "{\"version\":1,", 1);
    assert!(Inventory::parse(repeated.as_bytes()).is_err());
    let mut padded = valid.to_string().into_bytes();
    padded.resize(MAX_DESCRIPTOR as usize, b' ');
    assert!(Inventory::parse(&padded).is_ok());
    padded.push(b' ');
    assert!(Inventory::parse(&padded).is_err());
    padded.truncate(10);
    padded[1] = 0xff;
    assert!(Inventory::parse(&padded).is_err());
}

#[test]
fn only_application_settings_control_part_size() {
    use crate::portable::Request;
    let request = json!({"mode":"exportParts","ids":["first"]});
    assert!(matches!(
        serde_json::from_value::<Request>(request.clone()).unwrap(),
        Request::ExportParts { ids } if ids == ["first"]
    ));
    for key in ["path", "limit", "size", "parts"] {
        let mut modified = request.clone();
        modified[key] = json!(123);
        assert!(serde_json::from_value::<Request>(modified).is_err());
    }
}

#[test]
fn split_output_is_an_exact_zip_with_real_sizes_and_no_intermediate_archive() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let work = Work::default();
    let plan = pack(root);
    let zip = root.join("plain.zip");
    plan.write_zip(&zip, &work).unwrap();
    let ordinary = fs::read(&zip).unwrap();
    let dir = root.join("Volumes");
    let split = Layout::for_archive(&plan.manifest, 521).unwrap();
    assert_eq!(split.bytes, ordinary.len() as u64);
    assert_eq!(split.count(), ordinary.len().div_ceil(521));
    assert!(
        plan.volume(&dir, Some(split)).unwrap().required
            > plan.volume(&dir, None).unwrap().required
    );
    plan.write_parts(&dir, 521, &work).unwrap();
    assert!(plan.write_parts(&dir, 521, &work).is_err());
    assert_eq!(fs::read_dir(&dir).unwrap().count(), split.count() + 1);
    for (i, expected) in ordinary.chunks(521).enumerate() {
        assert_eq!(fs::read(dir.join(name(i))).unwrap(), expected);
    }
    let (index, mut input) = open(&dir, None, &work).unwrap();
    assert_eq!(index.layout(), split);
    let mut window = [0; 9];
    input.seek(SeekFrom::Start(518)).unwrap();
    input.read_exact(&mut window).unwrap();
    assert_eq!(window, ordinary[518..527]);
    input.seek(SeekFrom::End(-9)).unwrap();
    input.read_exact(&mut window).unwrap();
    assert_eq!(window, ordinary[ordinary.len() - 9..]);
    assert_eq!(input.read(&mut window).unwrap(), 0);
    assert!(input
        .seek(SeekFrom::End(-(ordinary.len() as i64) - 1))
        .is_err());
    drop(input);
    let target = AppState::from_database(Database::memory().unwrap());
    let moved = root.join("Musique été");
    fs::rename(&dir, &moved).unwrap();
    let review = prepare_import(&target, &moved, &work).unwrap();
    assert_eq!(review.manifest(), &plan.manifest);
    assert_eq!(review.contents.parts.as_ref(), Some(&index));
    let single = root.join("Small");
    plan.write_parts(&single, GIB, &work).unwrap();
    assert_eq!(fs::read_dir(&single).unwrap().count(), 2);
    assert_eq!(fs::read(single.join(name(0))).unwrap(), ordinary);
    let preview = Prepared::Export {
        plan,
        path: dir,
        output: Output::Parts,
    }
    .review()
    .unwrap();
    assert_eq!(
        preview.parts.unwrap(),
        Layout {
            bytes: split.bytes,
            size: split.bytes
        }
    );
    assert!(root
        .read_dir()
        .unwrap()
        .flatten()
        .all(|f| !f.file_name().to_string_lossy().starts_with(".kava-export")));
}

#[test]
fn seek_across_headers_and_exact_end_never_creates_an_empty_part() {
    let temp = tempfile::tempdir().unwrap();
    let work = Work::default();
    let state = fixture_state(temp.path());
    let mut lists = state.playlists().unwrap();
    lists[0].item_ids.clear();
    state.save_playlists(&lists).unwrap();
    let empty = prepare_export(&state, &["Portable A".into()], &work).unwrap();
    let length = Layout::for_archive(&empty.manifest, GIB).unwrap().bytes;
    for size in [1, 7, 17, length] {
        let dir = temp.path().join(format!("Split-{size}"));
        empty.write_parts(&dir, size, &work).unwrap();
        assert_eq!(
            fs::read_dir(&dir).unwrap().count(),
            length.div_ceil(size) as usize + 1
        );
        let read = prepare_import(&state, &dir, &work).unwrap();
        assert_eq!(read.manifest(), &empty.manifest);
    }
}

#[test]
fn missing_bad_extra_or_linked_parts_are_refused_before_any_media_is_processed() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let work = Work::default();
    let dir = root.join("Safe");
    pack(root).write_parts(&dir, 32_768, &work).unwrap();
    let (index, _) = open(&dir, None, &work).unwrap();
    let last = dir.join(name(index.parts.len() - 1));
    let valid = fs::read(&last).unwrap();
    let check = || {
        crate::portable::reading::inspect(&dir, None, &work, |_, _| panic!("unexpected write"))
            .unwrap_err()
    };
    let other = root.join("Outside");
    fs::rename(&last, &other).unwrap();
    assert_eq!(check(), MISSING);
    fs::hard_link(&other, &last).unwrap();
    assert_eq!(check(), INVALID);
    fs::rename(&last, root.join("Link")).unwrap();
    fs::write(&last, vec![0; valid.len()]).unwrap();
    assert_eq!(check(), DAMAGED);
    fs::write(&last, &valid[..valid.len() - 1]).unwrap();
    assert_eq!(check(), DAMAGED);
    fs::write(&last, &valid).unwrap();
    fs::write(dir.join("kava.zip.0000"), b"extra").unwrap();
    assert_eq!(check(), INVALID);
    fs::rename(dir.join("kava.zip.0000"), root.join("Extra")).unwrap();
    fs::create_dir(dir.join("media")).unwrap();
    assert_eq!(check(), INVALID);
    fs::rename(dir.join("media"), root.join("Directory")).unwrap();
    fs::rename(dir.join(DESCRIPTOR), root.join("Descriptor")).unwrap();
    assert_eq!(check(), MISSING);
    assert_eq!(fs::read(&other).unwrap(), valid);
}

#[test]
fn cancelled_or_changed_exports_leave_no_folder_or_previous_file_damage() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let dir = root.join("Cancelled");
    let plan = pack(root);
    let mut work = Work::default();
    let stop = work.cancelled.clone();
    work.progress = Some(tauri::ipc::Channel::new(move |_| {
        stop.store(true, Ordering::Relaxed);
        Ok(())
    }));
    assert_eq!(
        plan.write_parts(&dir, 8192, &work).unwrap_err(),
        "link.operationCancelled"
    );
    assert!(!dir.exists());
    let work = Work::default();
    let mut changed = fs::read(root.join("cold.wav")).unwrap();
    changed[48] = 255;
    fs::write(root.join("cold.wav"), &changed).unwrap();
    assert_eq!(
        plan.write_parts(&dir, 8192, &work).unwrap_err(),
        "link.digestChanged"
    );
    assert_eq!(fs::read(root.join("cold.wav")).unwrap(), changed);
    assert!(!dir.exists());
    assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    assert!(Layout::for_archive(&plan.manifest, 1).is_err());
    assert!(Layout::for_archive(&plan.manifest, 0).is_err());
    assert!(Layout::for_archive(&plan.manifest, 2 * GIB + 1).is_err());
}
