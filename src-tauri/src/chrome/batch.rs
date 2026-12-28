//! Receipts are bounded, local lists of independent transfer IDs. The extension
//! gets a random receipt and counts only. A 100% progress event is never proof
//! of a completed transfer.
use crate::state::AppState;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::VecDeque, sync::LazyLock};
use tauri::AppHandle;

const KEY: &str = "chrome.receipts";
const MAX_HISTORY: usize = 24;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Batch {
    pub id: String,
    pub jobs: Vec<String>,
    duplicates: usize,
    failed: usize,
    #[serde(default)]
    choices: Vec<Quality>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Quality {
    target: Option<u16>,
    source: Option<u16>,
    silent: bool,
    selector: Option<String>,
}

impl Quality {
    pub fn new(track: &super::Track, choice: &super::Choice) -> Self {
        use crate::state::TargetKind;
        let (target, source, unit) = match choice.target {
            TargetKind::Video => {
                let target = choice
                    .preference
                    .filter(|p| (1..=16384).contains(p))
                    .or(choice.quality);
                let source = choice.quality.or_else(|| {
                    if let [height] = track.heights.as_slice() {
                        Some(*height)
                    } else {
                        None
                    }
                });
                (target, source, "p")
            }
            TargetKind::Audio => (choice.quality, track.hints.audio_rate, " kb/s"),
        };
        Self {
            target,
            source,
            silent: !track.audio && !track.hints.unknown_audio,
            selector: choice
                .quality
                .filter(|_| choice.manual)
                .map(|n| format!("{n}{unit}")),
        }
    }
}

pub(super) fn quality(state: &AppState, job: &str) -> Option<Value> {
    let all = history(&state.db().connection())?;
    for receipt in all {
        if let Some(i) = receipt.jobs.iter().position(|id| id == job) {
            return serde_json::to_value(receipt.choices.get(i)?).ok();
        }
    }
    None
}

#[derive(Default)]
struct Snapshot {
    done: Vec<(usize, String, String)>,
    pending: usize,
    retry: usize,
}

fn history(db: &rusqlite::Connection) -> Option<VecDeque<Batch>> {
    let text = db
        .query_row(
            "SELECT value FROM library_options WHERE key=?1",
            [KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .ok()?;
    Some(match text {
        Some(value) => serde_json::from_str(&value).ok()?,
        None => VecDeque::new(),
    })
}

// Keep only the measured tracks in memory. Paths and raw FFprobe data do not
// belong in the receipt. Probe one new completed title per poll.
type Measurements = VecDeque<(String, String, Value)>;
static PROBES: LazyLock<parking_lot::Mutex<Measurements>> = LazyLock::new(Default::default);

impl Batch {
    pub fn store(
        state: &AppState,
        jobs: Vec<String>,
        duplicates: usize,
        failed: usize,
        choices: Vec<Quality>,
    ) -> Option<String> {
        let db = state.db().connection();
        let mut items = history(&db)?;
        let id = uuid::Uuid::new_v4().to_string();
        items.push_front(Self {
            id: id.clone(),
            jobs,
            duplicates,
            failed,
            choices,
        });
        items.truncate(MAX_HISTORY);
        db.execute(
            "INSERT OR REPLACE INTO library_options(key,value) VALUES(?1,?2)",
            rusqlite::params![KEY, serde_json::to_string(&items).ok()?],
        )
        .ok()?;
        Some(id)
    }

    pub fn load(state: &AppState, id: &str) -> Option<Self> {
        uuid::Uuid::parse_str(id).ok()?;
        history(&state.db().connection())?
            .into_iter()
            .find(|b| b.id == id)
    }

    fn snapshot(&self, state: &AppState) -> Snapshot {
        let mut result = Snapshot {
            retry: self.failed,
            ..Default::default()
        };
        for (index, id) in self.jobs.iter().enumerate() {
            let row=state.db().connection().query_row(
              "SELECT status,path,updated_at FROM downloads WHERE id=?1 AND id NOT IN (SELECT id FROM missing_media)",
              [id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?)));
            match row {
                Ok((status, Some(path), updated))
                    if status == "done" && super::inventory::playable(Some(&path)) =>
                {
                    result.done.push((index, path, updated));
                }
                Ok((status, _, _))
                    if matches!(
                        status.as_str(),
                        "queued" | "probing" | "downloading" | "postproc"
                    ) =>
                {
                    result.pending += 1
                }
                _ => result.retry += 1,
            }
        }
        result
    }

    pub async fn status(&self, app: &AppHandle, state: &AppState) -> Value {
        let snapshot = self.snapshot(state);
        let mut verified = vec![];
        let mut inspected = false;
        for (index, path, updated) in &snapshot.done {
            let id = &self.jobs[*index];
            let cached = PROBES
                .lock()
                .iter()
                .find(|(key, time, _)| key == id && time == updated)
                .map(|(_, _, v)| v.clone());
            let measurement = if let Some(value) = cached {
                value
            } else if inspected {
                continue;
            } else {
                inspected = true;
                let value=crate::media::prepare_conversion(app,std::path::Path::new(path)).await.ok().map(|data|{
                        let video=data.meta.streams.iter().find(|s|s.kind=="video"&&Some(s.index)!=data.meta.cover_stream);
                        let audio=data.meta.streams.iter().find(|s|s.kind=="audio");
                        json!({"height":video.and_then(|stream|stream.height),"audio":audio.is_some(),
                            "bitrate":audio.and_then(|stream|stream.bitrate).map(|bps|bps/1000),
                            "bytes":data.meta.size_bytes})
                    }).unwrap_or(Value::Null);
                let mut cache = PROBES.lock();
                cache.push_front((id.clone(), updated.clone(), value.clone()));
                cache.truncate(256);
                value
            };
            verified.push(json!({"index":index,"file":measurement}));
        }
        json!({"id":self.id,"finished":snapshot.done.len(),"pending":snapshot.pending,"retry":snapshot.retry,
            "duplicates":self.duplicates,"verified":verified,"total":self.jobs.len()})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::Database,
        state::{DownloadJob, JobState, Source, TargetKind},
    };

    #[test]
    fn only_a_published_file_is_finished_and_receipts_survive_restart() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("copy.mp4");
        std::fs::write(&file, b"first").unwrap();
        let open = || AppState::from_database(Database::open_in(root.path()).unwrap());
        let state = open();
        let mut job = DownloadJob::new(
            "film".into(),
            "https://studio.example/clip.mp4".into(),
            Source::Unknown,
            TargetKind::Video,
        );
        job.progress = 100.0;
        job.state = JobState::Postproc;
        state.enqueue_job(job.clone()).unwrap();
        let mut source = crate::chrome::tests::sample_track();
        source.heights = vec![360];
        let choice=serde_json::from_value(json!({"ticket":"fixture","target":"video","preference":720,"quality":360,"manual":true})).unwrap();
        let selected = Quality::new(&source, &choice);
        let first = Batch::store(&state, vec!["film".into()], 1, 0, vec![selected]).unwrap();
        let second = Batch::store(&state, vec!["lost".into()], 0, 1, vec![]).unwrap();
        assert_ne!(first, second);
        assert_eq!(
            Batch::load(&state, &first)
                .unwrap()
                .snapshot(&state)
                .pending,
            1
        );
        job.state = JobState::Done;
        state.db().upsert_download(&job).unwrap();
        assert!(Batch::load(&state, &first)
            .unwrap()
            .snapshot(&state)
            .done
            .is_empty());
        job.path = Some(file.to_string_lossy().into_owned());
        state.db().upsert_download(&job).unwrap();
        drop(state);
        let state = open();
        let batch = Batch::load(&state, &first).unwrap();
        assert_eq!(
            quality(&state, "film"),
            Some(json!({"target":720,"source":360,"selector":"360p","silent":false}))
        );
        assert_eq!(quality(&state, "lost"), None);
        assert_eq!(batch.jobs, ["film"]);
        assert_eq!(batch.snapshot(&state).done.len(), 1);
        assert_eq!(
            Batch::load(&state, &second).unwrap().snapshot(&state).retry,
            2
        );
        assert!(Batch::load(&state, "film").is_none());
        std::fs::remove_file(&file).unwrap();
        assert_eq!(batch.snapshot(&state).retry, 1);
    }
}
