//! Time windows and priority belong to transfers, never to the listening queue.
use super::*;

use rusqlite::OptionalExtension;
use tauri::Manager;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DispatchPolicy {
    pub enabled: bool,
    pub start: u16,
    pub end: u16,
    pub max_kib: u32,
}
impl Default for DispatchPolicy {
    fn default() -> Self {
        Self {
            enabled: false,
            start: 1320,
            end: 360,
            max_kib: 0,
        }
    }
}
impl DispatchPolicy {
    fn validate(&self) -> Result<()> {
        anyhow::ensure!(
            self.start < 1440 && self.end < 1440 && (!self.enabled || self.start != self.end),
            "Choisissez deux heures distinctes."
        );
        anyhow::ensure!(
            self.max_kib == 0 || (16..=1048576).contains(&self.max_kib),
            "Choisissez un débit de 16 à 1 048 576 Kio/s ou 0 pour le désactiver."
        );
        Ok(())
    }
    pub(super) fn open(&self, minute: u16) -> bool {
        !self.enabled
            || if self.start < self.end {
                (self.start..self.end).contains(&minute)
            } else {
                minute >= self.start || minute < self.end
            }
    }
}
pub(super) fn now() -> u16 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::GetLocalTime};
        let mut stamp = SYSTEMTIME::default();
        // GetLocalTime fills the caller-owned structure, including DST.
        unsafe {
            GetLocalTime(&mut stamp);
        }
        stamp.wHour * 60 + stamp.wMinute
    }
    #[cfg(not(windows))]
    {
        let stamp = time::OffsetDateTime::now_utc();
        u16::from(stamp.hour()) * 60 + u16::from(stamp.minute())
    }
}
fn read<T: serde::de::DeserializeOwned + Default>(db: &Database, key: &str) -> T {
    db.connection()
        .query_row(
            "SELECT value FROM library_options WHERE key=?1",
            [key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}
pub(super) fn restore(db: &Database, jobs: &mut [DownloadJob]) -> DispatchPolicy {
    let policy: DispatchPolicy = read(db, "dispatch");
    let order: Vec<String> = read(db, "waiting_order");
    if !order.is_empty() {
        let rank = order
            .into_iter()
            .enumerate()
            .map(|(n, id)| (id, n))
            .collect::<HashMap<_, _>>();
        jobs.sort_by_key(|j| rank.get(&j.id).copied().unwrap_or(usize::MAX));
    }
    if policy.validate().is_ok() {
        policy
    } else {
        DispatchPolicy::default()
    }
}
fn waiting(q: &QueueState) -> Vec<String> {
    q.jobs
        .iter()
        .filter(|j| matches!(j.state, JobState::Queued) && !q.workers.contains(&j.id))
        .map(|j| j.id.clone())
        .collect()
}

impl AppState {
    fn set_dispatch(&self, policy: DispatchPolicy) -> Result<()> {
        policy.validate()?;
        let mut q = self.queue_mut();
        self.db().connection().execute(
            "INSERT OR REPLACE INTO library_options(key,value) VALUES('dispatch',?1)",
            [serde_json::to_string(&policy)?],
        )?;
        q.policy = policy;
        Ok(())
    }
    #[cfg(test)]
    fn waiting_ids(&self) -> Vec<String> {
        waiting(&self.queue_mut())
    }
    pub(crate) fn download_ceiling(&self) -> Option<u64> {
        let q = self.queue_mut();
        (q.policy.max_kib > 0).then(|| u64::from(q.policy.max_kib) * 1024 / q.limit.max(1) as u64)
    }
    fn move_waiting(&self, id: &str, position: usize) -> Result<()> {
        let mut q = self.queue_mut();
        let mut ids = waiting(&q);
        let old = ids
            .iter()
            .position(|k| k == id)
            .ok_or_else(|| anyhow::anyhow!("Ce transfert n’est plus en attente."))?;
        let item = ids.remove(old);
        ids.insert(position.min(ids.len()), item);
        self.db().connection().execute(
            "INSERT OR REPLACE INTO library_options(key,value) VALUES('waiting_order',?1)",
            [serde_json::to_string(&ids)?],
        )?;
        let at = q.jobs.iter().position(|j| j.id == id).unwrap();
        let item = q.jobs.remove(at).unwrap();
        let next = q
            .jobs
            .iter()
            .enumerate()
            .filter(|(_, j)| matches!(j.state, JobState::Queued) && !q.workers.contains(&j.id))
            .nth(position)
            .map_or(q.jobs.len(), |(n, _)| n);
        q.jobs.insert(next, item);
        Ok(())
    }
    fn hold_closed(&self, minute: u16) -> Result<Vec<DownloadJob>> {
        let mut q = self.queue_mut();
        if q.policy.open(minute) {
            return Ok(vec![]);
        }
        let mut changes = vec![];
        for job in q
            .jobs
            .iter()
            .filter(|j| matches!(j.state, JobState::Downloading | JobState::Probing))
        {
            let mut update = job.clone();
            update.state = JobState::Queued;
            update.updated_at = utc_now_string();
            update.eta_sec = None;
            update.rate_bps = None;
            changes.push(update);
        }
        if !changes.is_empty() {
            self.db().apply_queue_batch(&changes, false)?;
            for job in &changes {
                if let Some(entry) = q.jobs.iter_mut().find(|j| j.id == job.id) {
                    entry.clone_from(job);
                }
            }
        }
        Ok(changes)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchReport {
    policy: DispatchPolicy,
    waiting: Vec<String>,
    running: usize,
    open: bool,
    parallel: usize,
}

fn report(state: &AppState) -> DispatchReport {
    let q = state.queue_mut();
    DispatchReport {
        policy: q.policy.clone(),
        waiting: waiting(&q),
        running: q.workers.len(),
        parallel: q.limit,
        open: q.policy.open(now()),
    }
}
fn tick(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(changes) = state.hold_closed(now()) {
        crate::worker::emit_job_batch(app, changes, false);
    }
    crate::worker::start_available(app);
}
pub fn start(app: &tauri::AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tick(&handle);
            tokio::time::sleep(Elapsed::from_secs(15)).await;
        }
    });
}
#[tauri::command]
pub fn transfer_dispatch(state: tauri::State<'_, AppState>) -> DispatchReport {
    report(&state)
}
#[tauri::command]
pub fn transfer_schedule(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    policy: DispatchPolicy,
) -> Result<DispatchReport, String> {
    state.set_dispatch(policy).map_err(|e| e.to_string())?;
    tick(&app);
    Ok(report(&state))
}
#[tauri::command]
pub fn transfer_priority(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    position: usize,
) -> Result<DispatchReport, String> {
    state
        .move_waiting(&id, position)
        .map_err(|e| e.to_string())?;
    tick(&app);
    Ok(report(&state))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn job(id: &str) -> DownloadJob {
        DownloadJob::new(
            id.into(),
            "https://example.org/test".into(),
            Source::Unknown,
            TargetKind::Video,
        )
    }
    #[test]
    fn overnight_window_is_half_open_tracks_local_clock_and_reserves_only_free_slots() -> Result<()>
    {
        let policy = DispatchPolicy {
            enabled: true,
            start: 22 * 60,
            end: 6 * 60,
            max_kib: 1000,
        };
        for minute in [1320, 1439, 2, 359] {
            assert!(policy.open(minute));
        }
        for minute in [360, 900, 1319] {
            assert!(!policy.open(minute));
        }
        assert!(DispatchPolicy {
            start: 360,
            ..policy.clone()
        }
        .validate()
        .is_err());
        assert!(DispatchPolicy {
            start: 1440,
            ..policy.clone()
        }
        .validate()
        .is_err());
        let state = AppState::from_database(Database::memory()?);
        state.set_dispatch(policy)?;
        for id in ["a", "b", "c", "d"] {
            state.enqueue_job(job(id))?;
        }
        assert_eq!(state.reserve_at(400), None);
        assert_eq!(state.reserve_at(1320), Some("a".into()));
        assert_eq!(state.reserve_at(1320), Some("b".into()));
        state.update_job_state("a", JobState::Probing)?;
        state.update_job_state("a", JobState::Postproc)?;
        state.update_job_state("b", JobState::Probing)?;
        state.update_job_state("b", JobState::Downloading)?;
        assert!(state.move_waiting("a", 0).is_err());
        state.move_waiting("d", 0)?;
        assert_eq!(state.waiting_ids(), ["d", "c"]);
        assert!(state.reserve_at(1321).is_none());
        assert_eq!(state.download_ceiling(), Some(512000));
        let changes = state.hold_closed(360)?;
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].id, "b");
        assert!(matches!(state.job_state("a"), Some(JobState::Postproc)));
        assert!(matches!(state.job_state("b"), Some(JobState::Queued)));
        state.release_download("a");
        assert!(state.reserve_at(1000).is_none());
        assert_eq!(state.reserve_at(1400), Some("d".into()));
        Ok(())
    }
    #[test]
    fn a_scheduled_queue_survives_restart_with_pending_order_and_manual_pause() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let open =
            || -> Result<AppState> { Ok(AppState::from_database(Database::open_in(dir.path())?)) };
        let state = open()?;
        state.set_dispatch(DispatchPolicy {
            enabled: true,
            start: 300,
            end: 1230,
            max_kib: 0,
        })?;
        for id in ["a", "b", "c"] {
            state.enqueue_job(job(id))?;
        }
        state.move_waiting("c", 0)?;
        state.update_job_state("b", JobState::Paused)?;
        drop(state);
        let state = open()?;
        assert_eq!(state.waiting_ids(), ["c", "a"]);
        assert!(matches!(state.job_state("b"), Some(JobState::Paused)));
        assert_eq!(state.reserve_at(299), None);
        assert_eq!(state.reserve_at(300), Some("c".into()));
        Ok(())
    }
}
