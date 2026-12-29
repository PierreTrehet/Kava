//! Only an existing persistent pairing may resume on desktop startup.
//! The browser connector can stage or revoke batches;
//! only the desktop may start a listener, approve phones or change permissions.
mod adapters;
mod cast;
#[cfg(test)]
mod cast_tests;
mod catalog;
mod identity;
mod incoming;
#[cfg(test)]
mod lab;
pub(crate) mod phone;
mod posters;
mod protocol;
mod registry;
pub(crate) mod sender;
mod server;
mod sync;
mod web_artwork;
use crate::state::AppState;
use parking_lot::Mutex;
pub(crate) use protocol::stream_page;
use protocol::{now, Invitation, MAX_ITEMS};
use registry::{change, forget, read, Batch, Policy, Position, Selection, StreamingSelection};
pub(crate) use registry::{mobile_receipt, queue_mobile, revoke_mobile};
use serde::Deserialize;
use serde_json::{json, Value};
use server::{Listening, Service};
use std::{collections::HashMap, net::Ipv4Addr, path::PathBuf, sync::Arc};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Nearby {
    active: Mutex<Option<Listening>>,
    commands: tokio::sync::Mutex<()>,
}

impl Nearby {
    fn service(&self) -> Result<Arc<Service>, String> {
        self.active
            .lock()
            .as_ref()
            .map(|l| l.service.clone())
            .ok_or_else(|| "link.needSharing".into())
    }

    pub fn shutdown(&self) {
        self.active.lock().take();
    }

    // Rebinding is explicit. A DHCP change must never start listening on
    // another network without consent or silently reset the pinned identity.
    async fn rebind(&self, address: Ipv4Addr, identity: identity::Identity) -> Result<(), String> {
        let service = {
            let guard = self.active.lock();
            let current = guard.as_ref().ok_or("link.stopped")?;
            if current.pin != identity.fingerprint {
                return Err("link.identityChanged".into());
            }
            current.service.clone()
        };
        let next = server::listen(service.clone(), address, identity).await?;
        let mut guard = self.active.lock();
        if !guard
            .as_ref()
            .is_some_and(|previous| Arc::ptr_eq(&previous.service, &service))
        {
            return Err("link.stopped".into());
        }
        *guard = Some(next);
        Ok(())
    }
}

fn storage() -> Result<PathBuf, String> {
    crate::db::resolve_data_dir().map_err(|_| "link.storageUnavailable".into())
}

#[derive(Deserialize)]
pub struct SharingLabels {
    title: String,
    status: String,
    stop: String,
    #[serde(default)]
    order: String,
}

fn label_order(service: &Service, labels: Option<&SharingLabels>) {
    if let Some(order) = labels
        .map(|l| l.order.as_str())
        .filter(|s| !s.is_empty() && protocol::public_text(s, 36) == *s)
    {
        *service.order_label.lock() = order.to_owned();
    }
}

fn share_tray(app: &AppHandle, labels: Option<&SharingLabels>) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if crate::isolated_ui_test() && identity::emulator() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use tauri::{
            menu::{Menu, MenuItem},
            tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        };
        let labels = labels.filter(|labels| {
            [&labels.title, &labels.stop, &labels.status]
                .into_iter()
                .all(|line| {
                    (1..=100).contains(&line.chars().count()) && !line.chars().any(char::is_control)
                })
        });
        let title = labels.map_or("Mes appareils", |l| &l.title);
        let stop_text = labels.map_or("Arrêter le partage local", |l| &l.stop);
        let tooltip = format!(
            "Kava · {}",
            labels.map_or("Partage local actif", |l| &l.status)
        );
        fn show(app: &AppHandle) {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit("kava-nearby-open", ());
            }
        }
        let failed = |_| "link.trayUnavailable".to_owned();
        let devices =
            MenuItem::with_id(app, "nearby-open", title, true, None::<&str>).map_err(failed)?;
        let end =
            MenuItem::with_id(app, "nearby-end", stop_text, true, None::<&str>).map_err(failed)?;
        let menu = Menu::with_items(app, &[&devices, &end]).map_err(failed)?;
        if let Some(tray) = app.tray_by_id("kava-nearby") {
            tray.set_menu(Some(menu)).map_err(failed)?;
            tray.set_tooltip(Some(&tooltip)).map_err(failed)?;
            return Ok(());
        }
        let icon = app.default_window_icon().ok_or("link.trayUnavailable")?;
        TrayIconBuilder::with_id("kava-nearby")
            .icon(icon.clone())
            .tooltip(tooltip)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|handle, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                ) {
                    show(handle.app_handle());
                }
            })
            .on_menu_event(|app, event| match event.id.as_ref() {
                "nearby-open" => show(app),
                "nearby-end" => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = app.state::<AppState>();
                        let nearby = app.state::<Nearby>();
                        let _guard = nearby.commands.lock().await;
                        let _ = stop(&app, &state, &nearby);
                    });
                }
                _ => (),
            })
            .build(app)
            .map_err(failed)?;
    }
    Ok(())
}

fn forget_phone(state: &AppState, id: &str, hub: Option<Arc<phone::Hub>>) -> Result<(), String> {
    let batches = read(state)?
        .inbox
        .into_iter()
        .filter(|b| b.peer == id && b.active())
        .collect::<Vec<_>>();
    forget(state, id)?;
    if let Some(phones) = hub {
        phones.forget(id);
    } else if let Ok(root) = storage() {
        posters::Cache::new(&root).forget(id);
    }
    if let Ok(root) = storage() {
        for batch in batches {
            incoming::clear_parts(&root, &batch);
        }
    }
    Ok(())
}

fn stop(app: &AppHandle, state: &AppState, nearby: &Nearby) -> Result<(), String> {
    nearby.shutdown();
    #[cfg(windows)]
    let _ = app.remove_tray_by_id("kava-nearby");
    let stopped = change(state, false, |data| {
        data.stop_sharing();
        Ok(())
    });
    let _ = app.emit("kava-nearby-changed", ());
    stopped?;
    for peer in read(state)?.peers.into_iter().filter(|p| p.temporary) {
        forget_phone(state, &peer.id, None)?;
    }
    Ok(())
}

fn invitation(live: &Listening) -> Option<Value> {
    let guard = live.service.invitation.lock();
    let invite = guard.as_ref().filter(|i| i.valid(now()))?;
    if let Some(pending) = &invite.pending {
        return Some(json!({"expires":invite.expires,"pending":pending}));
    }
    let code = format!(
        "KAVA1|{}|{}|{}|{}",
        live.endpoint(),
        live.pin,
        invite.token,
        invite.expires
    );
    let qr = qrcode::QrCode::new(code).ok()?;
    let width = qr.width();
    let cells = qr
        .to_colors()
        .into_iter()
        .map(|c| if c == qrcode::Color::Dark { '1' } else { '0' })
        .collect::<String>();
    Some(json!({
        "width":width,"cells":cells,"expires":invite.expires,"manual":invite.manual,
        "pin":live.pin[..24].to_ascii_uppercase()
    }))
}

fn status(state: &AppState, nearby: &Nearby, network: bool) -> Result<Value, String> {
    let data = read(state)?;
    // The registry already limits completed batches. A second limit here
    // could hide an older waiting batch and prevent it from being revoked.
    let outgoing = data
        .outbox
        .iter()
        .map(|batch| {
            json!({
                "id":batch.id, "peer":batch.peer, "created":batch.created, "title":batch.title,
                "count":batch.ids.len(), "generated":batch.lists.len()!=1 || batch.title !=protocol::public_text(&batch.lists[0].name,100), "origin":batch.origin, "status":batch.status,
                "links":batch.links, "queuePosition":batch.queue_position, "confirmed":batch.confirmed,
            })
        })
        .collect::<Vec<_>>();
    let incoming = data.inbox.iter().take(64).map(|batch|{
        let titles = batch.items.iter().map(|item|json!({
            "title":item.title,"creator":item.creator,"size":item.size,"format":item.format,
            "kind":item.kind,"link":!item.link.is_empty(),
        })).collect::<Vec<_>>();
        let queue = if batch.queue_position.is_some() && batch.status=="received" {
            batch.items.iter().filter_map(|item|batch.local.get(&item.id)).collect::<Vec<_>>()
        } else { Vec::new() };
        json!({
            "id":batch.id, "peer":batch.peer, "created":batch.created, "title":batch.title,
            "items":titles, "status":batch.status, "count":batch.items.len(),
            "received":batch.local.len(), "reviewed":batch.reviewed,
            "required":batch.required,"peak":batch.peak,"free":batch.free,"duplicates":batch.duplicates,
            "queue":queue,"queuePosition":batch.queue_position, "playlist":batch.playlist,
        })
    }).collect::<Vec<_>>();
    let live = nearby.active.lock().as_ref().map(|active| {
        json!({
            "address":active.address.to_string(), "endpoint":active.endpoint(),
            "discovery":active.advertisement.is_some(), "invitation":invitation(active),
            "lastSeen":active.service.last_seen.lock().clone(),
            "castEpoch":active.cast.epoch, "cast":active.cast.devices(),
        })
    });
    let interfaces = network.then(adapters::interfaces);
    Ok(json!({
        "autoStart":!data.auto_start_disabled,
        "manualNetwork":data.network.as_ref().is_some_and(|n| n.network.is_none()),
        "time":now(),"live":live,"interfaces":interfaces,"peers":data.peers,"outgoing":outgoing,
        "incoming":incoming,"journal":data.journal,
    }))
}

#[tauri::command]
pub async fn nearby_status(
    state: State<'_, AppState>,
    nearby: State<'_, Nearby>,
    network: bool,
) -> Result<Value, String> {
    status(&state, &nearby, network)
}

#[tauri::command]
pub async fn nearby_phone_catalog(
    nearby: State<'_, Nearby>,
    since: Option<String>,
) -> Result<Value, String> {
    let active = nearby
        .active
        .lock()
        .as_ref()
        .map(|l| (l.phones.clone(), l.service.clone()));
    let Some((phones, service)) = active else {
        return Ok(json!({"revision":"", "phones":[]}));
    };
    server::disk(move || phones.catalog(&service, since.as_deref()))
        .await
        .map_err(|_| "link.phoneStreamUnavailable".into())
}

#[tauri::command]
pub fn nearby_phone_open(nearby: State<'_, Nearby>, id: String) -> Result<Value, String> {
    nearby
        .active
        .lock()
        .as_ref()
        .and_then(|l| l.phones.open(&id).ok())
        .ok_or_else(|| "link.phoneStreamUnavailable".into())
}

impl Nearby {
    pub(crate) fn phone_hub(&self) -> Option<Arc<phone::Hub>> {
        self.active.lock().as_ref().map(|live| live.phones.clone())
    }

    pub(crate) fn phone_reader(&self, id: &str) -> Option<phone::Reader> {
        self.active.lock().as_ref()?.phones.reader(id)
    }

    pub(crate) async fn phone_artwork(&self, id: &str) -> Result<Vec<u8>, u16> {
        let hub = self
            .active
            .lock()
            .as_ref()
            .map(|l| l.phones.clone())
            .ok_or(410u16)?;
        hub.artwork(id).await
    }

    pub(crate) fn close_phone(&self, id: &str) {
        if let Some(active) = self.active.lock().as_ref() {
            active.phones.close(id);
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Control {
    Resume,
    AutoStart {
        enabled: bool,
    },
    Start {
        address: Ipv4Addr,
    },
    Rebind {
        address: Ipv4Addr,
    },
    Stop,
    Relabel,
    Invite,
    CancelInvite,
    Confirm {
        id: String,
        accept: bool,
    },
    Forget {
        peer: String,
    },
    Cast {
        peer: String,
        epoch: String,
        allow: bool,
    },
    Rotate,
    Share {
        peer: String,
        selection: Selection,
        policy: Policy,
    },
    Streaming {
        peer: String,
        selection: StreamingSelection,
    },
    Send {
        peer: String,
        selection: Selection,
        links: bool,
        queue_position: Option<u64>,
    },
    Assign {
        peer: String,
        id: String,
    },
    Withdraw {
        id: String,
    },
    Review {
        id: String,
        accept: bool,
    },
    Reject {
        id: String,
    },
    ClearLog,
}

fn selection_data(
    state: &AppState,
    selection: &Selection,
) -> Result<(Vec<String>, Vec<registry::LocalList>), String> {
    let lists = catalog::selected_lists(state, selection)?;
    let ids = catalog::selected_ids(selection, &lists);
    if ids.len() > MAX_ITEMS {
        return Err("link.limitSelection".into());
    }
    let available = catalog::library(state)?;
    if ids.iter().any(|id| !available.contains_key(id)) {
        return Err("link.staleSelection".into());
    }
    Ok((ids, lists))
}

fn set_streaming(
    state: &AppState,
    peer: &str,
    selection: StreamingSelection,
) -> Result<(), String> {
    if selection.ids.len() + selection.playlist_ids.len() > MAX_ITEMS
        || selection.excluded_ids.len() > MAX_ITEMS
    {
        return Err("link.limitSelection".into());
    }
    // Stopping must still work after a playlist or its files have disappeared.
    let manual = !selection.ids.is_empty() || !selection.playlist_ids.is_empty();
    if selection.all && manual {
        return Err("link.staleSelection".into());
    }
    let empty = !selection.all && !manual;
    let lists = if empty {
        Vec::new()
    } else {
        state.playlists().map_err(|_| "link.staleSelection")?
    };
    let mut automatic = std::collections::HashSet::new();
    let count = if empty {
        0
    } else if selection.all {
        let library = catalog::library(state)?;
        automatic = catalog::automatic_media(&selection, &library, true);
        automatic.retain(|id| library[id].streamable());
        automatic.len()
    } else {
        if selection
            .playlist_ids
            .iter()
            .any(|id| !lists.iter().any(|list| *id == list.id))
        {
            return Err("link.staleSelection".into());
        }
        let mut ids = selection.keys(
            lists
                .iter()
                .filter(|list| selection.playlist_ids.contains(&list.id))
                .flat_map(|list| list.item_ids.iter()),
        );
        if ids.len() > MAX_ITEMS {
            return Err("link.limitSelection".into());
        }
        let available = catalog::library(state)?;
        ids.retain(|id| {
            available
                .get(id)
                .is_some_and(catalog::LocalMedia::streamable)
        });
        if ids.is_empty() || selection.ids.iter().any(|id| !ids.contains(id)) {
            return Err("link.staleSelection".into());
        }
        ids.len()
    };
    change(state, true, |data| {
        let device = data
            .peers
            .iter_mut()
            .find(|p| p.id == peer)
            .ok_or("link.phoneMissing")?;
        device.streaming = selection;
        if !empty {
            data.check_capacity_with_stream(peer, &lists, automatic)?;
        }
        data.record("link.catalogChanged", None, Some(count));
        Ok(())
    })
}

#[tauri::command]
pub async fn nearby_control(
    app: AppHandle,
    state: State<'_, AppState>,
    nearby: State<'_, Nearby>,
    action: Control,
    labels: Option<SharingLabels>,
) -> Result<Value, String> {
    let _guard = nearby.commands.lock().await;
    match action {
        Control::AutoStart { enabled } => {
            change(&state, false, |data| {
                data.auto_start_disabled = !enabled;
                Ok(())
            })?;
        }
        Control::Start { .. } | Control::Rebind { .. } | Control::Resume => {
            let requested = match action {
                Control::Start { address } | Control::Rebind { address } => Some(address),
                _ => None,
            };
            let move_listener = matches!(action, Control::Rebind { .. });
            let data = read(&state)?;
            let running = nearby.active.lock().is_some();
            // Check again under the same command lock as Stop and Forget. A
            // delayed startup attempt must never undo either user action.
            if requested.is_none() && (running || !data.may_resume()) {
                return status(&state, &nearby, false);
            }
            if !move_listener && running {
                return Err("link.alreadyActive".into());
            }
            let previous = data.network;
            let last_port = data.last_port;
            let endpoint = tokio::task::spawn_blocking(move || {
                adapters::endpoint(requested, previous.as_ref())
            })
            .await
            .map_err(|_| "link.needNetwork")?;
            let Some(endpoint) = endpoint else {
                if requested.is_none() {
                    return status(&state, &nearby, false);
                }
                return Err("link.needNetwork".into());
            };
            let address = endpoint.address;
            let root = storage()?;
            let identity = if requested.is_none() {
                identity::existing(&root)
            } else {
                identity::load(&root)
            }
            .map_err(|_| "link.pcIdentity")?;
            if move_listener {
                nearby.rebind(address, identity).await?;
                label_order(nearby.service()?.as_ref(), labels.as_ref());
            } else {
                let service = Service::new(state.inner().clone(), Some(app.clone()), root);
                label_order(&service, labels.as_ref());
                let live = server::listen_at(
                    service,
                    address,
                    identity,
                    if requested.is_none() { last_port } else { None },
                )
                .await?;
                share_tray(&app, labels.as_ref())?;
                *nearby.active.lock() = Some(live);
            }
            let port = nearby.active.lock().as_ref().map(|l| l.port);
            change(&state, false, |d| {
                d.network = Some(endpoint);
                d.last_port = port;
                if move_listener {
                    d.log("link.sharingMoved");
                } else {
                    d.positions.clear();
                    d.log("link.active");
                }
                Ok(())
            })?;
        }
        Control::Relabel => {
            if let Ok(service) = nearby.service() {
                label_order(&service, labels.as_ref());
                share_tray(&app, labels.as_ref())?;
            }
        }
        Control::Stop => stop(&app, &state, &nearby)?,
        Control::Invite => {
            *nearby.service()?.invitation.lock() = Some(Invitation::new(now()));
        }
        Control::CancelInvite => {
            *nearby.service()?.invitation.lock() = None;
        }
        Control::Confirm { id, accept } => {
            nearby
                .service()?
                .invitation
                .lock()
                .as_mut()
                .ok_or("link.expired")?
                .decide(&id, accept, now())
                .map_err(|_| "link.expired")?;
        }
        Control::Forget { peer } => {
            let phones = nearby
                .active
                .lock()
                .as_ref()
                .map(|live| live.phones.clone());
            let owner = peer.clone();
            let db = state.inner().clone();
            tokio::task::spawn_blocking(move || forget_phone(&db, &owner, phones))
                .await
                .map_err(|_| "link.storageUnavailable")??;
            if let Some(live) = nearby.active.lock().as_ref() {
                live.service.last_seen.lock().remove(&peer);
                live.cast.revoke(&peer);
            }
            if let Ok(service) = nearby.service() {
                service.projections.lock().remove(&peer);
            }
        }
        Control::Cast { peer, epoch, allow } => {
            let active = nearby.active.lock();
            let live = active
                .as_ref()
                .filter(|l| l.cast.epoch == epoch)
                .ok_or("link.needSharing")?;
            live.cast.permit(&state, &peer, allow)?;
        }
        Control::Rotate => {
            stop(&app, &state, &nearby)?;
            for peer in read(&state)?.peers {
                forget_phone(&state, &peer.id, None)?;
            }
            identity::reset(&storage()?).map_err(|_| "link.pcIdentity")?;
        }
        Control::Streaming { peer, selection } => {
            let owner = peer.clone();
            let db = state.inner().clone();
            tokio::task::spawn_blocking(move || set_streaming(&db, &owner, selection))
                .await
                .map_err(|_| "link.staleSelection")??;
            if let Ok(service) = nearby.service() {
                service.projections.lock().remove(&peer);
            }
        }
        Control::Share {
            peer,
            selection,
            policy,
        } => {
            let (ids, _) = selection_data(&state, &selection)?;
            let playlists = state.playlists().map_err(|_| "link.staleSelection")?;
            let count = ids.len();
            change(&state, true, |d| {
                let device = d
                    .peers
                    .iter_mut()
                    .find(|p| p.id == peer)
                    .ok_or("link.phoneMissing")?;
                device.selection = selection;
                device.policy = policy;
                if count > 0 {
                    d.check_capacity(&peer, &playlists)?;
                }
                if !d.peers.iter().any(|p| p.policy.positions) {
                    d.positions.clear();
                }
                d.record("link.catalogChanged", None, Some(count));
                Ok(())
            })?;
            if let Some(live) = nearby.active.lock().as_ref() {
                live.cast.revoke(&peer);
            }
            if let Ok(service) = nearby.service() {
                service.projections.lock().remove(&peer);
            }
        }
        Control::Send {
            peer,
            selection,
            links,
            queue_position,
        } => {
            let (ids, lists) = selection_data(&state, &selection)?;
            let playlists = state.playlists().map_err(|_| "link.staleSelection")?;
            let title = if queue_position.is_some() {
                "Suite de la lecture".into()
            } else if lists.len() == 1 && selection.ids.is_empty() {
                protocol::public_text(&lists[0].name, 100)
            } else {
                format!("Sélection de {} titre(s)", ids.len())
            };
            change(&state, true, |d| {
                d.peer(&peer)?;
                let id = d.offer(Batch {
                    peer: peer.clone(),
                    ids,
                    lists,
                    title,
                    links,
                    queue_position,
                    origin: "pc".to_string(),
                    ..Default::default()
                })?;
                d.check_capacity(&peer, &playlists)?;
                Ok(id)
            })?;
        }
        Control::Assign { peer, id } => {
            let playlists = state.playlists().map_err(|_| "link.staleSelection")?;
            change(&state, true, |d| {
                d.peer(&peer)?;
                let batch = d
                    .outbox
                    .iter_mut()
                    .find(|b| b.id == id && b.peer.is_empty() && b.active())
                    .ok_or("link.alreadyAssigned")?;
                batch.peer = peer.clone();
                d.check_capacity(&peer, &playlists)?;
                Ok(())
            })?;
        }
        Control::Withdraw { id } => {
            change(&state, true, |d| {
                let batch = d
                    .outbox
                    .iter_mut()
                    .find(|b| b.id == id && b.active())
                    .ok_or("link.alreadyReceived")?;
                batch.status = "revoked".into();
                d.log("link.cancelledSend");
                Ok(())
            })?;
        }
        Control::Review { id, accept } => {
            let db = state.inner().clone();
            let root = storage()?;
            tokio::task::spawn_blocking(move || incoming::review(&db, &root, &id, accept))
                .await
                .map_err(|_| "link.compareFailed")??;
        }
        Control::Reject { id } => {
            incoming::decline(&state, &storage()?, &id, None)
                .map_err(|_| "link.alreadyReceived")?;
        }
        Control::ClearLog => change(&state, false, |d| {
            d.journal.clear();
            d.inbox.retain(|b| b.active());
            d.outbox.retain(|b| b.active());
            Ok(())
        })?,
    }
    let _ = app.emit("kava-nearby-changed", ());
    status(&state, &nearby, false)
}

#[tauri::command]
pub async fn nearby_bookmarks(
    state: State<'_, AppState>,
    nearby: State<'_, Nearby>,
    active: Option<String>,
    positions: HashMap<String, Position>,
) -> Result<(), String> {
    if let Ok(service) = nearby.service() {
        *service.active_item.lock() = active;
        registry::mirror(&state, positions)?;
    }
    Ok(())
}
