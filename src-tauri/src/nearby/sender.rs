//! Google Cast from the Windows player. Chrome only controls a single title.
//! Its loopback controller and the receiver's LAN URL never share a token.
//! Neither the Android service nor its credentials are used by this flow.
mod http;
#[cfg(test)]
mod tests;

use super::{
    cast::{Active, Clip, Deadline, Lan},
    protocol::{fresh_id, proof, HttpResult},
    server::disk,
};
use crate::state::AppState;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{net::TcpListener, sync::watch};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Waiting,
    Preparing,
    Loading,
    Playing,
    Paused,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Reason {
    Stopped,
    Finished,
    Cancelled,
    Disconnected,
    Error,
    Expired,
}

#[derive(Serialize, Clone)]
pub(crate) struct Snapshot {
    session: String,
    id: String,
    phase: Phase,
    position: Option<f64>,
    reason: Option<Reason>,
    #[cfg(debug_assertions)]
    #[serde(skip_serializing_if = "Option::is_none", rename = "labUrl")]
    lab_url: Option<String>,
}

struct Running {
    view: Snapshot,
    initialized: bool,
    file: Option<Clip>,
    active: Option<Active>,
    until: Deadline,
}

struct Session {
    origin: String,
    proof: String,
    lan: Arc<Lan>,
    language: String,
    title: String,
    kind: String,
    state: Mutex<Running>,
    changed: watch::Sender<()>,
}

fn seconds(n: f64) -> bool {
    n.is_finite() && (0.0..=31_536_000.0).contains(&n)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Init {},
    Watch {},
    Load {},
    Progress {
        position: f64,
        paused: bool,
    },
    End {
        reason: Reason,
        position: Option<f64>,
    },
}

impl Session {
    async fn bind(
        state: AppState,
        id: String,
        address: Ipv4Addr,
        language: String,
        discreet: bool,
    ) -> Result<(Arc<Self>, String), String> {
        if id.is_empty()
            || id.len() > 512
            || language.len() > 32
            || !language
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || x == b'-')
        {
            return Err("failed".into());
        }
        let media = id.clone();
        let (lan, (clip, title, kind)) = disk(move || {
            let lan = Lan::attached(address).ok_or(503u16)?;
            let file = Clip::desktop(state, &media, discreet)?;
            Ok((Arc::new(lan), file))
        })
        .await
        .map_err(|code| if code == 503 { "network" } else { "media" })?;
        let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| "failed")?;
        let origin = format!("http://{}", tcp.local_addr().map_err(|_| "failed")?);
        let secret = format!("{}{}", fresh_id(), fresh_id());
        let bootstrap = format!("{origin}/#{secret}");
        let session = Arc::new(Self {
            origin,
            proof: proof(&secret),
            lan,
            title,
            kind,
            language,
            state: Mutex::new(Running {
                view: Snapshot {
                    session: fresh_id(),
                    id,
                    phase: Phase::Waiting,
                    position: None,
                    reason: None,
                    #[cfg(debug_assertions)]
                    lab_url: None,
                },
                initialized: false,
                file: Some(clip),
                active: None,
                until: Deadline::after(180),
            }),
            changed: watch::channel(()).0,
        });
        tokio::spawn(http::serve(tcp, session.clone()));
        Ok((session, bootstrap))
    }

    fn snapshot(&self) -> Snapshot {
        self.state.lock().view.clone()
    }

    fn finish(&self, reason: Reason, position: Option<f64>) {
        let mut current = self.state.lock();
        if current.view.phase == Phase::Ended {
            return;
        }
        if current.active.is_some() {
            if let Some(last) = position.filter(|p| seconds(*p)) {
                current.view.position = Some(last);
            }
        }
        current.active = None; // invalidate the URL and any in-flight byte reads immediately
        current.file = None;
        current.view.phase = Phase::Ended;
        current.view.reason = Some(reason);
        self.changed.send_replace(());
    }

    fn ended(&self) -> bool {
        let why = {
            let state = self.state.lock();
            if state.view.phase == Phase::Ended {
                return true;
            }
            if state.until.past() || state.active.as_ref().is_some_and(|a| !a.live()) {
                Some(if state.view.phase == Phase::Waiting {
                    Reason::Expired
                } else {
                    Reason::Disconnected
                })
            } else {
                None
            }
        };
        if let Some(reason) = why {
            self.finish(reason, None);
            true
        } else {
            false
        }
    }

    // WebView2 acknowledges a real local pause before the TV gets a URL.
    fn ready(&self, position: f64) -> Result<(), String> {
        let mut state = self.state.lock();
        if !seconds(position) || state.view.phase != Phase::Preparing || state.until.past() {
            return Err("gone".into());
        }
        state.view.position = Some(position);
        state.view.phase = Phase::Loading;
        state.until = Deadline::after(32);
        self.changed.send_replace(());
        Ok(())
    }

    async fn load(&self) -> HttpResult<Value> {
        let mut changed = self.changed.subscribe();
        let file = {
            let mut current = self.state.lock();
            if !current.initialized || current.view.phase != Phase::Waiting || current.until.past()
            {
                return Err(409);
            }
            current.view.phase = Phase::Preparing;
            current.until = Deadline::after(8);
            current.file.take().ok_or(410u16)?
        };
        if tokio::time::timeout(Duration::from_secs(8), changed.changed())
            .await
            .is_err()
        {
            self.finish(Reason::Error, None);
            return Err(410);
        }
        if self.state.lock().view.phase != Phase::Loading {
            return Err(410);
        }
        let result = file.publish(self.lan.clone()).await;
        let Ok((grant, url, mime)) = result else {
            self.finish(Reason::Error, None);
            return Err(410);
        };
        let mut current = self.state.lock();
        if current.view.phase != Phase::Loading || current.until.past() {
            return Err(410);
        }
        current.active = Some(grant);
        Ok(json!({"url":url,"mime":mime,"position":current.view.position}))
    }

    async fn handle(&self, request: Request) -> HttpResult<Value> {
        if self.ended() {
            return if matches!(request, Request::Watch {}) {
                Ok(json!({"reason": self.snapshot().reason}))
            } else if matches!(request, Request::Progress { .. }) {
                Ok(json!({"stop":true}))
            } else {
                Err(410)
            };
        }
        match request {
            Request::Init {} => {
                let mut state = self.state.lock();
                if state.initialized || state.view.phase != Phase::Waiting {
                    return Err(409);
                }
                state.initialized = true;
                Ok(json!({"language":self.language,"title":self.title,"kind":self.kind}))
            }
            Request::Watch {} => {
                // During the picker and LOAD there is no progress heartbeat yet.
                // Observe PC cancellation without extending the lease.
                let mut changed = self.changed.subscribe();
                {
                    let state = self.state.lock();
                    if !state.initialized {
                        return Err(409);
                    }
                    if state.view.phase == Phase::Ended {
                        return Ok(json!({"reason":state.view.reason}));
                    }
                }
                let _ = tokio::time::timeout(Duration::from_secs(15), changed.changed()).await;
                Ok(json!({"reason": self.snapshot().reason}))
            }
            Request::Load {} => self.load().await,
            Request::Progress { position, paused } => {
                let mut changed = self.changed.subscribe();
                {
                    let mut state = self.state.lock();
                    if !seconds(position) {
                        return Err(400);
                    }
                    if !state.active.as_ref().is_some_and(Active::renew) {
                        return Err(410);
                    }
                    state.view.position = Some(position);
                    state.view.phase = if paused {
                        Phase::Paused
                    } else {
                        Phase::Playing
                    };
                    state.until = Deadline::after(16);
                }
                // A pending HTTP request also works in a throttled Chrome tab.
                let _ = tokio::time::timeout(Duration::from_millis(1500), changed.changed()).await;
                Ok(json!({"stop":self.ended()}))
            }
            Request::End { reason, position } => {
                if !self.state.lock().initialized || position.is_some_and(|n| !seconds(n)) {
                    return Err(400);
                }
                self.finish(reason, position);
                Ok(json!({}))
            }
        }
    }
}

#[derive(Default)]
pub(crate) struct Controller {
    current: Mutex<Option<Arc<Session>>>,
    start: tokio::sync::Mutex<()>,
    epoch: AtomicU64,
}

impl Controller {
    pub(crate) fn stop(&self) {
        let current = self.current.lock();
        self.epoch.fetch_add(1, Ordering::Relaxed);
        if let Some(session) = current.as_ref() {
            session.finish(Reason::Stopped, None);
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Action {
    Start {
        id: String,
        address: Ipv4Addr,
        language: String,
        discreet: bool,
    },
    Ready {
        session: String,
        position: f64,
    },
    Stop {
        session: String,
    },
    Status {
        session: String,
    },
}

#[tauri::command]
pub(crate) async fn desktop_cast(
    state: tauri::State<'_, AppState>,
    sender: tauri::State<'_, Controller>,
    action: Action,
) -> Result<Snapshot, String> {
    let find = |id: &str| {
        sender
            .current
            .lock()
            .as_ref()
            .filter(|s| s.state.lock().view.session == id)
            .cloned()
            .ok_or("gone")
    };
    let session = match action {
        Action::Start {
            id,
            address,
            language,
            discreet,
        } => {
            let epoch = sender.epoch.load(Ordering::Relaxed);
            let _start = sender.start.try_lock().map_err(|_| "busy")?;
            if sender.current.lock().as_ref().is_some_and(|s| !s.ended()) {
                return Err("busy".into());
            }
            #[cfg(debug_assertions)]
            if crate::isolated_ui_test()
                && !(address == Ipv4Addr::LOCALHOST && super::identity::emulator())
            {
                return Err("network".into());
            }
            let (session, url) =
                Session::bind(state.inner().clone(), id, address, language, discreet).await?;
            // A close request can arrive while the library file is being checked.
            // Never launch a controller after the Kava window has gone away.
            let mut current = sender.current.lock();
            if epoch != sender.epoch.load(Ordering::Relaxed) {
                session.finish(Reason::Stopped, None);
                return Ok(session.snapshot());
            }
            *current = Some(session.clone());
            #[cfg(debug_assertions)]
            if crate::isolated_ui_test() {
                let mut view = session.snapshot();
                view.lab_url = Some(url);
                return Ok(view);
            }
            if !chrome(&url) {
                session.finish(Reason::Error, None);
                return Err("chrome".into());
            }
            session
        }
        Action::Ready { session, position } => {
            let current = find(&session)?;
            current.ready(position)?;
            current
        }
        Action::Stop { session } => {
            let current = find(&session)?;
            current.finish(Reason::Stopped, None);
            current
        }
        Action::Status { session } => find(&session)?,
    };
    Ok(session.snapshot())
}

// WebView2 has no Cast picker. Start an installed Google Chrome directly,
// without a shell or a custom protocol handler, only after an explicit click.
fn chrome(url: &str) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        for folder in [
            std::env::var_os("ProgramFiles").map(std::path::PathBuf::from),
            std::env::var_os("ProgramFiles(x86)").map(std::path::PathBuf::from),
            dirs::data_local_dir(),
        ]
        .into_iter()
        .flatten()
        {
            let exe = folder.join(r"Google\Chrome\Application\chrome.exe");
            if exe.is_absolute()
                && exe.is_file()
                && Command::new(exe)
                    .arg("--new-tab")
                    .arg(url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
                    .spawn()
                    .is_ok()
            {
                return true;
            }
        }
    }
    false
}
