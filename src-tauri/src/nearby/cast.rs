//! Short-lived, read-only Google Cast resources. The phone flow requires an
//! explicit grant per paired phone. The PC flow grants only the current item.
//! The receiver never sees the controller's TLS credentials or media identifiers.
mod desktop;
mod http;

use super::{
    catalog::{Projection, Resource},
    protocol::*,
    registry,
    server::{disk, Service},
};
use crate::state::AppState;
use parking_lot::Mutex;
use same_file::Handle;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{net::TcpListener, sync::watch};

const TTL_SECONDS: u64 = 16;
const GONE: u16 = 410;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    id: String,
    version: String,
    receiver: Ipv4Addr,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Control {
    session: String,
}

// The same address can belong to a different adapter after a reconnect.
#[derive(PartialEq, Eq)]
pub(super) struct Lan {
    host: Ipv4Addr,
    mask: Ipv4Addr,
    adapter: String,
}

impl Lan {
    pub(super) fn attached(host: Ipv4Addr) -> Option<Self> {
        #[cfg(debug_assertions)]
        if host == Ipv4Addr::LOCALHOST
            && (cfg!(test) || super::identity::emulator() && crate::isolated_ui_test())
        {
            return Some(Self {
                host,
                mask: Ipv4Addr::BROADCAST,
                adapter: "fixture".into(),
            });
        }
        if !is_private(host) {
            return None;
        }
        let mut matches = if_addrs::get_if_addrs()
            .ok()?
            .into_iter()
            .filter_map(|iface| {
                if !iface.is_oper_up() || iface.is_p2p() {
                    return None;
                }
                let if_addrs::IfAddr::V4(addr) = iface.addr else {
                    return None;
                };
                #[cfg(windows)]
                let adapter = iface.adapter_name;
                #[cfg(not(windows))]
                let adapter = iface.name;
                (addr.ip == host).then_some(Self {
                    host,
                    mask: addr.netmask,
                    adapter,
                })
            });
        let found = matches.next()?;
        matches.next().is_none().then_some(found)
    }

    fn admits(&self, phone: Ipv4Addr, tv: Ipv4Addr) -> bool {
        #[cfg(test)]
        if self.host == Ipv4Addr::LOCALHOST {
            return phone == self.host && tv == self.host;
        }
        phone != tv && self.permits(phone) && self.permits(tv)
    }

    fn permits(&self, tv: Ipv4Addr) -> bool {
        #[cfg(debug_assertions)]
        if self.host == Ipv4Addr::LOCALHOST {
            return tv == self.host;
        }
        let mask = u32::from(self.mask);
        let network = u32::from(self.host) & mask;
        let broadcast = network | !mask;
        let host_address = |ip: Ipv4Addr| {
            let value = u32::from(ip);
            is_private(ip) && value & mask == network && value != network && value != broadcast
        };
        mask.leading_ones() == mask.count_ones()
            && is_private(Ipv4Addr::from(network))
            && is_private(Ipv4Addr::from(broadcast))
            && self.host != tv
            && host_address(self.host)
            && host_address(tv)
    }
}

// Dropping Active drops the only sender. Listener, open connections and
// in-flight responses all observe that cancellation independently.
pub(super) struct Active {
    lease: Arc<Lease>,
    _stop: watch::Sender<()>,
}

impl Drop for Active {
    fn drop(&mut self) {
        // Invalidate outstanding body reads synchronously, even if the
        // listener task has not yet observed the channel closing.
        self.lease.expires.lock().wall = 0;
    }
}

struct Consent {
    lan: Arc<Lan>,
    active: Option<Active>,
}

// Lives on a Listening endpoint, never in the pairing registry or a backup.
// No listener is opened at consent time.
pub(super) struct Hub {
    pub epoch: String,
    host: Ipv4Addr,
    entries: Mutex<HashMap<String, Consent>>,
}

impl Hub {
    pub fn new(host: Ipv4Addr) -> Arc<Self> {
        Arc::new(Self {
            epoch: fresh_id(),
            host,
            entries: Mutex::default(),
        })
    }

    pub fn devices(&self) -> HashMap<String, Option<Ipv4Addr>> {
        self.entries
            .lock()
            .iter()
            .map(|(peer, consent)| {
                (
                    peer.clone(),
                    consent
                        .active
                        .as_ref()
                        .and_then(|active| *active.lease.receiver.lock()),
                )
            })
            .collect()
    }

    pub fn shutdown(&self) {
        self.entries.lock().clear();
    }

    pub fn revoke(&self, peer: &str) {
        self.entries.lock().remove(peer);
    }

    pub fn permit(&self, state: &AppState, peer: &str, allow: bool) -> Result<(), String> {
        self.revoke(peer);
        if allow {
            let data = registry::read(state)?;
            let device = data.peer(peer)?;
            if !device.policy.stream
                || (device.selection.ids.is_empty() && device.selection.playlist_ids.is_empty())
            {
                return Err("link.tvNeedsStream".into());
            }
            let lan = Arc::new(Lan::attached(self.host).ok_or("link.needNetwork")?);
            self.entries
                .lock()
                .insert(peer.into(), Consent { lan, active: None });
        }
        Ok(())
    }

    pub async fn begin(
        self: &Arc<Self>,
        service: Arc<Service>,
        phone: Ipv4Addr,
        view: Arc<Projection>,
        start: Start,
    ) -> HttpResult<Value> {
        let peer = view.peer.id.clone();
        let lan = self.entries.lock().get(&peer).ok_or(403u16)?.lan.clone();
        let (receiver, host) = (start.receiver, self.host);
        // The emulator reaches the host loopback at 10.0.2.2. Both test
        // programs run on that one interface, never on the user's LAN.
        #[cfg(test)]
        let (receiver, host) =
            if self.host == Ipv4Addr::LOCALHOST && receiver == Ipv4Addr::new(10, 0, 2, 99) {
                (Ipv4Addr::LOCALHOST, Ipv4Addr::new(10, 0, 2, 2))
            } else {
                (receiver, host)
            };
        if !lan.admits(phone, receiver) || !view.peer.policy.stream {
            return Err(403);
        }
        let state = service.state.clone();
        let clip = disk(move || Clip::open(state, view, start.id, &start.version)).await?;
        let tcp = TcpListener::bind((self.host, 0))
            .await
            .map_err(|_| 503u16)?;
        let address = tcp.local_addr().map_err(|_| 503u16)?;
        if address.port() < 1024 {
            return Err(503);
        }
        let token = format!("{}{}", fresh_id(), fresh_id());
        let lease = Arc::new(Lease {
            clip,
            lan,
            phone: Some(phone),
            receiver: Mutex::new(Some(receiver)),
            host: format!("{host}:{}", address.port()),
            session: fresh_id(),
            token_proof: proof(&token),
            expires: Mutex::new(Deadline::new()),
        });
        lease.check().await?;
        let reply = json!({
            "session":lease.session, "mime":lease.clip.mime, "port":address.port(), "token":token
        });
        let (stop, canceled) = watch::channel(());
        {
            let mut entries = self.entries.lock();
            let entry = entries
                .get_mut(&peer)
                .filter(|e| Arc::ptr_eq(&e.lan, &lease.lan))
                .ok_or(GONE)?;
            entry.active = Some(Active {
                lease: lease.clone(),
                _stop: stop,
            });
        }
        service.notify();
        let hub = self.clone();
        tokio::spawn(async move {
            http::serve(tcp, lease.clone(), canceled).await;
            if hub.remove(&peer, &lease.session) {
                service.notify();
            }
        });
        Ok(reply)
    }

    fn remove(&self, peer: &str, session: &str) -> bool {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.get_mut(peer) {
            if entry
                .active
                .as_ref()
                .is_some_and(|a| a.lease.session == session)
            {
                entry.active = None;
                return true;
            }
        }
        false
    }

    #[cfg(test)]
    pub(super) fn active_test_session(&self, peer: &str) -> Option<String> {
        self.entries
            .lock()
            .get(peer)?
            .active
            .as_ref()
            .map(|active| active.lease.session.clone())
    }

    #[cfg(test)]
    pub(super) fn expire_for_test(&self, peer: &str) {
        let entries = self.entries.lock();
        let lease = &entries[peer].active.as_ref().unwrap().lease;
        lease.expires.lock().wall = now();
    }

    #[cfg(test)]
    pub(super) fn active_reader(&self, peer: &str) -> impl Fn() -> bool {
        let lease = self.entries.lock()[peer]
            .active
            .as_ref()
            .unwrap()
            .lease
            .clone();
        move || lease.live()
    }

    pub async fn control(
        &self,
        service: &Service,
        peer: &str,
        phone: Ipv4Addr,
        request: Control,
        renew: bool,
    ) -> HttpResult<()> {
        let lease = self
            .entries
            .lock()
            .get(peer)
            .and_then(|e| e.active.as_ref())
            .filter(|a| a.lease.session == request.session && Some(phone) == a.lease.phone)
            .map(|a| a.lease.clone())
            .ok_or(GONE)?;
        if renew && lease.check().await.is_ok() {
            // A slow renewal cannot resurrect a stopped or expired listener.
            let entries = self.entries.lock();
            let current = entries
                .get(peer)
                .and_then(|e| e.active.as_ref())
                .ok_or(GONE)?;
            let mut expiry = lease.expires.lock();
            if !Arc::ptr_eq(&lease, &current.lease) || expiry.past() {
                return Err(GONE);
            }
            *expiry = Deadline::new();
            return Ok(());
        }
        if self.remove(peer, &request.session) {
            service.notify();
        }
        if renew {
            Err(GONE)
        } else {
            Ok(())
        }
    }
}

// Check both clocks. The wall clock accounts for machine sleep, monotonic time
// prevents a clock correction from keeping a capability alive indefinitely.
pub(super) struct Deadline {
    instant: Instant,
    wall: u64,
}
impl Deadline {
    fn new() -> Self {
        Self::after(TTL_SECONDS)
    }
    pub(super) fn after(seconds: u64) -> Self {
        Self {
            instant: Instant::now() + Duration::from_secs(seconds),
            wall: now() + 1000 * seconds,
        }
    }
    pub(super) fn past(&self) -> bool {
        Instant::now() >= self.instant || now() >= self.wall
    }
}

struct Lease {
    clip: Clip,
    lan: Arc<Lan>,
    phone: Option<Ipv4Addr>,
    receiver: Mutex<Option<Ipv4Addr>>,
    host: String,
    session: String,
    token_proof: String,
    expires: Mutex<Deadline>,
}

impl Lease {
    // Android supplies the receiver IP up front. The Web Sender API does
    // not, so bind the private grant to the first valid GET or HEAD.
    fn accepts(&self, peer: Ipv4Addr) -> bool {
        self.lan.permits(peer) && self.receiver.lock().is_none_or(|ip| ip == peer)
    }

    fn claim(&self, peer: Ipv4Addr) -> bool {
        self.lan.permits(peer) && *self.receiver.lock().get_or_insert(peer) == peer
    }

    fn live(&self) -> bool {
        !self.expires.lock().past()
    }

    async fn check(self: &Arc<Self>) -> HttpResult<()> {
        if !self.live() {
            return Err(GONE);
        }
        let current = self.clone();
        disk(move || {
            if Lan::attached(current.lan.host).as_ref() != Some(&current.lan) {
                return Err(GONE);
            }
            current.clip.file()?;
            Ok(())
        })
        .await?;
        if !self.live() {
            return Err(GONE);
        }
        Ok(())
    }
}

enum Permission {
    Phone {
        projection: Arc<Projection>,
        revision: AtomicI64,
        id: String,
    },
    Desktop(Box<Resource>),
}

pub(super) struct Clip {
    state: AppState,
    permission: Permission,
    identity: Handle,
    mime: &'static str,
    length: u64,
}

impl Clip {
    fn open(
        state: AppState,
        projection: Arc<Projection>,
        id: String,
        version: &str,
    ) -> HttpResult<Self> {
        // A queue hand-off or temporary offer alone is never a TV grant.
        let item = projection.shared_resource(&state, &id)?;
        if item.version != version {
            return Err(412);
        }
        if item.local.kind != "video" {
            return Err(415);
        }
        let (identity, mime, length) = Self::inspect(item, &state)?;
        Ok(Self {
            state,
            permission: Permission::Phone {
                revision: AtomicI64::new(projection.revision),
                projection,
                id,
            },
            identity,
            mime,
            length,
        })
    }

    fn local(item: &Resource, state: &AppState) -> HttpResult<File> {
        if item.size == 0 {
            return Err(415);
        }
        let path = item.local.path.as_deref().ok_or(GONE)?;
        let name = path
            .file_name()
            .and_then(|x| x.to_str())
            .ok_or(GONE)?
            .to_ascii_lowercase();
        if name.starts_with('.')
            || [".part.", ".partial.", ".temp.", ".tmp.", ".ytdl."]
                .iter()
                .any(|marker| name.contains(marker))
            || !crate::dropped::local_media_path(path)
        {
            return Err(GONE);
        }
        item.current_file(state)
    }

    fn authorized(&self) -> HttpResult<&Resource> {
        match &self.permission {
            Permission::Desktop(item) => Ok(item),
            Permission::Phone {
                projection,
                revision,
                id,
            } => {
                let peer = &projection.peer;
                if registry::peer_revision(&self.state, &peer.id)?
                    != revision.load(Ordering::Relaxed)
                {
                    let (new_revision, registry) =
                        registry::snapshot(&self.state).map_err(|_| GONE)?;
                    let current = registry.peer(&peer.id).map_err(|_| GONE)?;
                    if !current.policy.stream || current.selection != peer.selection {
                        return Err(GONE);
                    }
                    revision.store(new_revision, Ordering::Relaxed);
                }
                // Membership can change even without a change to the sharing policy.
                projection.shared_resource(&self.state, id)
            }
        }
    }

    fn file(&self) -> HttpResult<File> {
        let file = Self::local(self.authorized()?, &self.state)?;
        let identity = Handle::from_file(file.try_clone().map_err(|_| GONE)?).map_err(|_| GONE)?;
        if identity != self.identity {
            return Err(GONE);
        }
        Ok(file)
    }

    fn read(&self, first: u64, count: usize) -> HttpResult<Vec<u8>> {
        let mut file = self.file()?;
        file.seek(SeekFrom::Start(first)).map_err(|_| GONE)?;
        let mut block = vec![0; count];
        file.read_exact(&mut block).map_err(|_| GONE)?;
        self.authorized()?.verify_file(&file)?;
        Ok(block)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_distinct_private_hosts_on_the_selected_subnet_can_participate() {
        let network = Lan {
            host: Ipv4Addr::new(192, 168, 12, 130),
            mask: Ipv4Addr::new(255, 255, 255, 128),
            adapter: "sample".into(),
        };
        let phone = Ipv4Addr::new(192, 168, 12, 135);
        let tv = Ipv4Addr::new(192, 168, 12, 200);
        assert!(network.admits(phone, tv));
        for outside in [
            Ipv4Addr::UNSPECIFIED,
            Ipv4Addr::BROADCAST,
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::new(192, 168, 12, 4),
            Ipv4Addr::new(192, 168, 12, 128),
            Ipv4Addr::new(192, 168, 12, 255),
            Ipv4Addr::new(10, 0, 1, 20),
            Ipv4Addr::new(203, 0, 113, 1),
            network.host,
        ] {
            assert!(!network.admits(phone, outside));
            assert!(!network.admits(outside, tv));
        }
        assert!(!network.admits(phone, phone));
        let invalid = Lan {
            mask: Ipv4Addr::new(255, 0, 255, 0),
            ..network
        };
        assert!(!invalid.admits(phone, tv));
        let broad = Lan {
            mask: Ipv4Addr::UNSPECIFIED,
            ..invalid
        };
        assert!(!broad.admits(phone, tv));
    }
}
