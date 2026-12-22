//! One coordinator for automatic and explicit checks. The date cache belongs to
//! the native process, not a webview. No JS-supplied version, clock or path is trusted.
use super::{
    cancellable, github_client, install,
    managed::{self, groups, Group, Ledger},
    release::ToolRelease,
    AppHandle, AppUpdate, Progress, RuntimeError, UpdateProgress, UPDATE_LOCK,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::ipc::Channel;

static BACKGROUND: AtomicBool = AtomicBool::new(false);

pub fn disable() {
    if BACKGROUND.load(Ordering::Acquire) {
        super::cancel_transfer();
    }
}

pub(super) fn now() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Status,
    Automatic,
    Check,
    Install,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    group: Group,
    phase: &'static str,
    progress: Option<UpdateProgress>,
}

struct Reporter<'a> {
    channel: &'a Channel<Event>,
    app: &'a AppHandle,
    group: Group,
    automatic: bool,
}
impl Reporter<'_> {
    fn emit(&self, phase: &'static str, progress: Option<UpdateProgress>) {
        let _ = self.channel.send(Event {
            group: self.group,
            phase,
            progress,
        });
    }
}
impl Progress for Reporter<'_> {
    fn report(&self, value: UpdateProgress) {
        self.emit(
            if value.verifying {
                "verifying"
            } else {
                "downloading"
            },
            Some(value),
        )
    }
    fn media_busy(&self) -> bool {
        use tauri::Manager;
        self.automatic && self.app.state::<crate::state::AppState>().is_downloading()
    }
    fn background(&self) -> bool {
        self.automatic
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    latest: Option<String>,
    available: bool,
    checked_at: Option<i64>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    packages: BTreeMap<Group, Package>,
    next_check_at: Option<i64>,
    pending_version: Option<String>,
    install_failed: bool,
    can_stage_app: bool,
    app_update: Option<AppUpdate>,
    updated: Vec<Group>,
    checked: Vec<Group>,
}

impl Ledger {
    fn due(&self, group: Group, at: i64) -> i64 {
        if group == Group::Kava && self.app_version != env!("CARGO_PKG_VERSION") {
            return 0;
        }
        self.entries.get(&group).map_or(0, |e| e.eligible_at(at))
    }
    fn repair_needed(&self, group: Group, root: &std::path::Path) -> bool {
        if group == Group::Kava {
            return self
                .pending
                .as_ref()
                .is_some_and(|p| !install::ready(root, p))
                && self.entries.get(&group).is_none_or(|e| e.failed.is_none());
        }
        self.entries.get(&group).is_some_and(|e| {
            e.failed.is_none() && e.current.as_ref().is_some_and(|v| !v.complete(root, group))
        })
    }
    fn report(&self, root: &std::path::Path, updated: Vec<Group>, checked: Vec<Group>) -> Report {
        let mut packages = BTreeMap::new();
        let now = now();
        let next = groups()
            .iter()
            .map(|&g| self.due(g, now))
            .min()
            .filter(|&t| t > 0);
        for &group in groups() {
            if let Some(e) = self.entries.get(&group) {
                packages.insert(
                    group,
                    Package {
                        latest: e.latest.clone(),
                        available: e.available,
                        checked_at: e.checked,
                        error: e.error.clone(),
                    },
                );
            }
        }
        let pending = self.pending.as_ref().filter(|p| install::ready(root, p));
        let app_update = packages.get(&Group::Kava).and_then(|e| {
            if self.app_version != env!("CARGO_PKG_VERSION") {
                return None;
            }
            Some(AppUpdate {
                current_version: self.app_version.clone(),
                available_version: e.latest.clone()?,
                status: if e.available {
                    "update_available"
                } else {
                    "up_to_date"
                },
                can_download: e.available && self.app_downloadable,
            })
        });
        Report {
            packages,
            next_check_at: next,
            pending_version: pending
                .filter(|p| !p.attempted)
                .map(|p| p.package.version.clone()),
            install_failed: pending.is_some_and(|p| p.attempted),
            can_stage_app: self.can_stage_app,
            updated,
            checked,
            app_update,
        }
    }
}

pub async fn run(
    app: &AppHandle,
    mode: Mode,
    enabled: bool,
    channel: &Channel<Event>,
) -> Result<Report, RuntimeError> {
    let root = managed::root();
    if mode == Mode::Status || (mode == Mode::Automatic && !enabled) {
        return Ok(Ledger::load(&root).report(&root, vec![], vec![]));
    }
    let _update = UPDATE_LOCK.try_lock().map_err(|_| RuntimeError::Busy)?;
    let _lease = managed::acquire(&root)?;
    let mut ledger = Ledger::load(&root);
    if ledger.app_version != env!("CARGO_PKG_VERSION") {
        ledger.app_version = env!("CARGO_PKG_VERSION").into();
        ledger.entries.remove(&Group::Kava);
        ledger.app_downloadable = false;
        ledger.can_stage_app = false;
    }
    ledger.cleanup(&root);
    let automatic = mode == Mode::Automatic;
    let at = now();
    let due = groups()
        .iter()
        .copied()
        .filter(|&g| !automatic || ledger.due(g, at) <= at || ledger.repair_needed(g, &root))
        .collect::<Vec<_>>();
    // Fast path on normal openings. No HTTP, process probes, file hashes or large writes.
    if due.is_empty() {
        return Ok(ledger.report(&root, vec![], vec![]));
    }
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            BACKGROUND.store(false, Ordering::Release);
        }
    }
    BACKGROUND.store(automatic, Ordering::Release);
    let _reset = Reset;
    let client = github_client()?;
    let mut updated = vec![];
    let mut checked = vec![];
    cancellable(async {
        for group in due {
            let reporter = Reporter {
                channel,
                app,
                group,
                automatic,
            };
            reporter.emit("checking", None);
            let result = async {
                if group == Group::Kava {
                    return install::check(
                        &client,
                        &root,
                        &mut ledger,
                        enabled && mode != Mode::Check,
                        mode == Mode::Install,
                        &reporter,
                    )
                    .await;
                }
                let release = ToolRelease::fetch(&client, group).await?;
                let e = ledger.entries.entry(group).or_default();
                let needed = release.needed(app, e).await;
                if needed && mode != Mode::Check {
                    let set = release.download(&client, &root, &reporter).await?;
                    e.activate(set);
                    updated.push(group);
                }
                Ok((release.version, needed && mode == Mode::Check))
            }
            .await;
            let e = ledger.entries.entry(group).or_default();
            match result {
                Ok((version, available)) => {
                    e.success(now(), version, available);
                    // A read-only manual check cannot defer an actionable automatic update.
                    e.preview = available && mode == Mode::Check;
                    checked.push(group);
                }
                Err(err) => {
                    tracing::warn!(?group,%err,"maintenance deferred");
                    e.failure(now(), &err);
                }
            }
            // Save independent outcomes before starting the next package. Cancellation
            // cannot interrupt the metadata commit or undo a previously finished set.
            ledger.save(&root)?;
        }
        Ok(ledger.report(&root, updated, checked))
    })
    .await
}
