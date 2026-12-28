//! Publication tests use an isolated SQL database and short synthetic bytes.
//! The full transport fixture exercises FFprobe on genuine files separately.
use super::*;
use crate::{
    db::{Database, PreferencesRecord},
    state::{DownloadJob, Source, TargetKind},
};

const SOURCE: &str = "https://example.org/recording/5";
const AUDIO: &[u8] = b"ID3passage";

struct Test {
    tmp: tempfile::TempDir,
    state: AppState,
    peer: String,
    id: String,
    incoming: Upload,
}
impl Test {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::from_database(Database::memory().unwrap());
        let peer = fresh_id();
        let id = fresh_id();
        let destination = tmp.path().join("received");
        fs::create_dir(&destination).unwrap();
        state
            .save_preferences(&PreferencesRecord {
                audio_dir: Some(normalize_path(&destination)),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            crate::intake::destination(&state, "audio", None).unwrap(),
            destination
        );
        change(&state, true, |data| {
            data.peers.push(Peer {
                id: peer.clone(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let incoming = Upload {
            id: fresh_id(),
            digest: hash(AUDIO),
            size: AUDIO.len() as u64,
            title: "Extrait".into(),
            kind: "audio".into(),
            format: "mp3".into(),
            link: SOURCE.into(),
            part: Some(2),
            video_id: Some("B".into()),
            ..Default::default()
        };
        Self {
            state,
            tmp,
            peer,
            id,
            incoming,
        }
    }
    fn saved(&self) -> SavedLink {
        crate::online::save_link(&self.state, as_link(&self.incoming)).unwrap()
    }
    fn offer(&self) {
        let data = json!({"id":self.id,"title":"Essai","items":[self.incoming]});
        propose(
            &self.state,
            &self.peer,
            serde_json::from_value(data).unwrap(),
        )
        .unwrap();
        self.compare(false).unwrap();
    }
    fn compare(&self, accept: bool) -> Result<(), String> {
        review(&self.state, self.tmp.path(), &self.id, accept)
    }
    fn row(&self) -> Incoming {
        read(&self.state).unwrap().inbox[0].clone()
    }
    fn prepare(&self) {
        self.offer();
        self.compare(true).unwrap();
    }
    fn publish(&self) -> HttpResult<String> {
        let batch = self.row();
        let temp = staging(self.tmp.path(), &batch, &self.incoming)?;
        fs::write(&temp, AUDIO).unwrap();
        publish_file(&self.state, &batch, &self.incoming, &temp, None)
    }
    fn received(&self) -> usize {
        fs::read_dir(self.tmp.path().join("received"))
            .unwrap()
            .count()
    }
    fn job(&self, link: &SavedLink) -> DownloadJob {
        DownloadJob::new(
            link.id.clone(),
            link.url.clone(),
            Source::Unknown,
            TargetKind::Audio,
        )
    }
}

#[test]
fn single_html5_player_sent_via_chrome_recognizes_a_returning_copy_after_a_reorder() {
    let mut test = Test::new();
    let key = format!("kava-html5-v1-{}", "e".repeat(64));
    test.incoming.video_id = Some(key.clone());
    test.incoming.part = None;
    let original = test.saved();
    let batch = queue_mobile(&test.state, vec![original.clone()]).unwrap();
    let (_, wire) = super::super::catalog::build(&test.state, &test.peer).unwrap();
    let card = &wire["items"][0];
    assert!(card.get("part").is_none());
    assert_eq!(card["videoId"], key);
    assert_eq!(card["link"], SOURCE);
    test.incoming.part = Some(3);
    test.prepare();
    assert_eq!(test.publish().unwrap(), original.id);
    let service = Service::new(test.state.clone(), None, test.tmp.path().into());
    complete(&service, &test.peer, &test.id).unwrap();
    assert_eq!(crate::online::list_links(&test.state).unwrap().len(), 1);
    assert_eq!(mobile_status(&test.state, &batch).unwrap(), "waiting");
    let (_, wire) = super::super::catalog::build(&test.state, &test.peer).unwrap();
    assert_eq!(wire["items"][0]["size"], AUDIO.len());
    assert_eq!(wire["items"][0]["videoId"], key);
}

#[test]
fn page_then_combined_copy_keeps_one_id_and_its_local_favorite() {
    let test = Test::new();
    let page = test.saved();
    test.state.set_favorite(&page.id, true).unwrap();
    test.prepare();
    assert_eq!(test.publish().unwrap(), page.id);
    let state = &test.state;
    assert_eq!(library(state).unwrap().len(), 1);
    assert_eq!(test.received(), 1);
    assert_eq!(test.row().local[&test.incoming.id], page.id);
    let service = Service::new(state.clone(), None, test.tmp.path().into());
    complete(&service, &test.peer, &test.id).unwrap();
    assert!(state.favorites().unwrap().contains(&page.id));
    let error = state.enqueue_job(test.job(&page)).unwrap_err().to_string();
    assert!(error.contains("bibliothèque"), "{error}");
    assert_eq!(state.queue_snapshot().len(), 0);
}

#[test]
fn publication_rolls_back_the_new_file_if_the_registry_cannot_commit() {
    let test = Test::new();
    test.prepare();
    test.state
        .db()
        .connection()
        .execute_batch(
            "CREATE TRIGGER fail_receipt BEFORE UPDATE ON nearby_registry
        BEGIN SELECT RAISE(ABORT,'full volume'); END;",
        )
        .unwrap();
    assert!(test.publish().is_err());
    assert_eq!(test.received(), 0);
    assert!(test.row().local.is_empty());
    assert!(test.state.cached_library_items().unwrap().is_empty());
    let staged = staging(test.tmp.path(), &test.row(), &test.incoming).unwrap();
    assert_eq!(fs::read(staged).unwrap(), AUDIO);
}

#[test]
fn a_transfer_started_after_comparison_excludes_a_parallel_publication() {
    let test = Test::new();
    let page = test.saved();
    test.prepare();
    test.state.enqueue_job(test.job(&page)).unwrap();
    assert!(test.publish().is_err());
    assert_eq!(test.received(), 0);
    assert!(test.row().local.is_empty());
    assert!(test.state.cached_library_items().unwrap().is_empty());
}

#[test]
fn a_download_prepared_earlier_must_find_the_just_received_copy() {
    let test = Test::new();
    let page = test.saved();
    let path = test.tmp.path().join("new.mp3");
    fs::write(&path, AUDIO).unwrap();
    let row = super::super::catalog::fixture(&page.id, &path, "Extrait");
    test.state.sync_library_cache(&[row], &[]).unwrap();
    let error = test
        .state
        .enqueue_job(test.job(&page))
        .unwrap_err()
        .to_string();
    assert!(error.contains("bibliothèque"), "{error}");
    assert!(test.state.queue_snapshot().is_empty());
    assert_eq!(fs::read(path).unwrap(), AUDIO);
}

#[test]
fn a_copy_arriving_from_another_transfer_after_review_is_reused_only_for_matching_bytes() {
    for (data, same) in [(AUDIO, true), (b"ID3remixed" as &[u8], false)] {
        let test = Test::new();
        let page = test.saved();
        test.prepare();
        let path = test.tmp.path().join("just-finished.mp3");
        fs::write(&path, data).unwrap();
        let row = super::super::catalog::fixture(&page.id, &path, "Nouvelle copie");
        test.state.sync_library_cache(&[row], &[]).unwrap();
        assert_eq!(test.publish().unwrap() == page.id, same);
        assert_eq!(test.received(), usize::from(!same));
        assert_eq!(fs::read(path).unwrap(), data);
    }
}

#[test]
fn another_edition_never_uses_the_identity_of_the_old_link() {
    let mut test = Test::new();
    let page = test.saved();
    test.incoming.video_id = Some("C".into());
    test.prepare();
    assert_ne!(test.publish().unwrap(), page.id);
    assert!(test.state.cached_media_path(&page.id).unwrap().is_none());
    assert_eq!(
        crate::online::by_id(&test.state, &page.id)
            .unwrap()
            .video_id
            .as_deref(),
        Some("B")
    );
}

#[test]
fn a_reused_page_with_a_different_duration_does_not_overwrite_a_bookmark() {
    let mut test = Test::new();
    test.incoming.seconds = 7200;
    let page = test.saved();
    test.incoming.seconds = 1200;
    test.prepare();
    assert_ne!(test.publish().unwrap(), page.id);
    assert!(test.state.cached_media_path(&page.id).unwrap().is_none());
    let service = Service::new(test.state.clone(), None, test.tmp.path().into());
    assert_eq!(complete(&service, &test.peer, &test.id).unwrap_err(), 428);
    assert_eq!(test.received(), 1);
    assert_eq!(test.row().status, "accepted");
}

#[test]
fn labels_from_a_new_phone_file_survive_the_first_local_metadata_probe() {
    let mut test = Test::new();
    test.incoming.title = "Volume 2 · Extrait".into();
    test.incoming.creator = "Studio".into();
    test.incoming.link.clear();
    test.incoming.video_id = None;
    test.incoming.part = None;
    test.prepare();
    let id = test.publish().unwrap();
    let mut rows = test.state.cached_library_items().unwrap();
    rows[0].title = "Extrait (2)".into();
    rows[0].uploader = "Inconnu".into();
    test.state.sync_library_cache(&rows, &[]).unwrap();
    let view = library(&test.state).unwrap();
    assert_eq!(view[&id].title, test.incoming.title);
    assert_eq!(view[&id].artist, test.incoming.creator);
}

#[test]
fn a_disappearing_duplicate_requires_a_new_review_before_copying() {
    let test = Test::new();
    let path = test.tmp.path().join("old.mp3");
    fs::write(&path, AUDIO).unwrap();
    let local = super::super::catalog::fixture("old", &path, "Extrait initial");
    test.state.sync_library_cache(&[local], &[]).unwrap();
    test.offer();
    assert_eq!(test.row().required, 0);
    fs::write(&path, b"ID3remixed").unwrap();
    assert_eq!(test.compare(true), Err("link.receiptChanged".into()));
    assert_eq!(test.row().status, "waiting");
    assert_eq!(test.row().required, AUDIO.len() as u64);
    test.compare(true).unwrap();
    assert_eq!(test.row().status, "accepted");
    assert_eq!(fs::read(path).unwrap(), b"ID3remixed");
}

#[test]
fn an_index_walk_cannot_claim_a_just_published_file_under_a_second_id() {
    let test = Test::new();
    test.prepare();
    // The scanner has already read the cache. Seeing a new file before its
    // pass completes would assign a different ID to that same path.
    let scan = crate::commands::LIBRARY_WRITE.blocking_lock();
    let (started, ready) = std::sync::mpsc::channel();
    let (finished, receipt) = std::sync::mpsc::channel();
    std::thread::scope(|threads| {
        threads.spawn(|| {
            started.send(()).unwrap();
            finished.send(test.publish()).unwrap();
        });
        ready.recv().unwrap();
        let early = receipt.recv_timeout(std::time::Duration::from_millis(250));
        drop(scan);
        assert!(
            matches!(early, Err(std::sync::mpsc::RecvTimeoutError::Timeout)),
            "{early:?}"
        );
        assert!(receipt.recv().unwrap().is_ok());
    });
    assert_eq!(test.received(), 1);
}

#[tokio::test]
async fn hidden_public_pages_can_be_confirmed_privately_without_becoming_visible() {
    let mut test = Test::new();
    test.incoming.size = 0;
    test.incoming.digest.clear();
    test.incoming.format.clear();
    let page = test.saved();
    crate::organizer::save_details(
        &test.state,
        &page.id,
        crate::organizer::Details {
            hide_source: true,
            ..Default::default()
        },
    )
    .unwrap();
    test.prepare();
    let service = Service::new(test.state.clone(), None, test.tmp.path().into());
    let path = format!("{}/{}", test.id, test.incoming.id);
    finish(&service, &test.peer, &path).await.unwrap();
    complete(&service, &test.peer, &test.id).unwrap();
    assert_eq!(test.row().local[&test.incoming.id], page.id);
    assert_eq!(library(&test.state).unwrap()[&page.id].link, None);
}

#[tokio::test]
async fn the_original_page_alone_does_not_confirm_a_different_edition() {
    let mut test = Test::new();
    test.incoming.size = 0;
    test.incoming.digest.clear();
    test.incoming.format.clear();
    let page = test.saved();
    test.prepare();
    let service = Service::new(test.state.clone(), None, test.tmp.path().into());
    let path = format!("{}/{}", test.id, test.incoming.id);
    finish(&service, &test.peer, &path).await.unwrap();
    crate::online::replace_source(&test.state, &page.id, SOURCE, Some(3), Some("C".into()))
        .unwrap();
    assert_eq!(complete(&service, &test.peer, &test.id).unwrap_err(), 412);
    assert_eq!(test.row().status, "waiting");
}
