//! Actions that operate only on analyzed tracks or validated public pages.
//! There is no arbitrary file, command, library query or URL fetch interface.
use super::{batch::Batch, check_url, desktop, inventory, Catalog, Choice, Request};
use crate::{
    online::{self, SavedLink},
    state::{AppState, TargetKind},
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

fn missing() -> Value {
    json!({"error":"expired"})
}

fn saved_copy(state: &AppState, track: &super::Track, target: &TargetKind) -> Option<String> {
    online::list_links(state)
        .ok()?
        .into_iter()
        .find(|link| {
            link.kind == target.as_str()
                && link.url == track.url
                && crate::commands::post_selection(
                    crate::instagram::media(&link.url),
                    link.part,
                    link.video_id.as_deref(),
                )
                .is_ok_and(|selection| {
                    track.same_entry(link.video_id.as_deref(), selection.as_deref())
                })
        })
        .map(|link| link.id)
}

impl Catalog {
    async fn save(
        &self,
        app: &AppHandle,
        items: Vec<Choice>,
        list: Option<String>,
        mobile: bool,
    ) -> Value {
        if items.is_empty() || items.len() > 50 {
            return json!({"error":"limit"});
        }
        let state = app.state::<AppState>();
        let Ok(playlist) = inventory::resolve_list(&state, list.as_deref()) else {
            return json!({"error":"destination"});
        };
        let mut results = vec![];
        let mut links = vec![];
        for choice in items {
            let Some(track) = self.track(&choice.ticket).await else {
                results.push("expired");
                continue;
            };
            if track.selector(&choice.target, None).is_none() {
                results.push("format");
                continue;
            }
            let attach = inventory::local_copy(&state, &track, &choice.target);
            let saved = online::online_save(
                app.clone(),
                state.clone(),
                track.saved(&choice.target),
                playlist.clone(),
                attach,
            );
            match saved {
                Ok(link) => {
                    results.push("saved");
                    links.push(link)
                }
                Err(_) => results.push("failed"),
            }
        }
        if !links.is_empty() {
            let _ = app.emit("kava-library-changed", ());
            if mobile {
                match crate::nearby::queue_mobile(&state, links) {
                    Ok(id) => return json!({"results":results,"mobile":id,"state":"waiting"}),
                    Err(_) => return json!({"results":results,"error":"mobile"}),
                }
            }
        }
        json!({"results":results})
    }

    pub(super) async fn action(&self, app: AppHandle, request: Request) -> Value {
        let state = app.state::<AppState>();
        match request {
            Request::Settings {} => inventory::settings(&state),
            Request::Save { items, playlist } => self.save(&app, items, playlist, false).await,
            Request::SavePage {
                url,
                title,
                kind,
                playlist,
                mobile,
            } => {
                let Some(url) = check_url(&url).await else {
                    return json!({"error":"address"});
                };
                let Ok(list) = inventory::resolve_list(&state, playlist.as_deref()) else {
                    return json!({"error":"destination"});
                };
                let card = SavedLink {
                    url,
                    title: inventory::metadata(&title, ""),
                    kind: kind.as_str().to_string(),
                    ..Default::default()
                };
                match online::online_save(app.clone(), state.clone(), card, list, None) {
                    Ok(link) if mobile => match crate::nearby::queue_mobile(&state, vec![link]) {
                        Ok(id) => json!({"ok":true,"mobile":id}),
                        Err(_) => json!({"error":"mobile"}),
                    },
                    Ok(_) => json!({"ok":true}),
                    Err(_) => json!({"error":"temporary"}),
                }
            }
            Request::Play { ticket, target } => {
                let Some(track) = self.track(&ticket).await else {
                    return missing();
                };
                let Some(id) = inventory::local_copy(&state, &track, &target)
                    .or_else(|| saved_copy(&state, &track, &target))
                else {
                    return json!({"error":"unavailable"});
                };
                desktop::reveal(&app, "kava-open-media", json!(id)).await
            }
            Request::Classify {
                ticket,
                target,
                playlist,
            } => {
                let Some(track) = self.track(&ticket).await else {
                    return missing();
                };
                let Some(id) = inventory::local_copy(&state, &track, &target) else {
                    return json!({"error":"unavailable"});
                };
                let Ok(Some(list)) = inventory::resolve_list(&state, Some(&playlist)) else {
                    return json!({"error":"destination"});
                };
                if state.add_to_playlist(vec![id], &list).is_err() {
                    return json!({"error":"destination"});
                }
                let _ = app.emit("kava-library-changed", ());
                json!({"ok":true})
            }
            Request::Mobile { items } => self.save(&app, items, None, true).await,
            Request::MobileStatus { id } => match crate::nearby::mobile_receipt(&state, &id) {
                Ok((status, confirmed, total)) => json!({
                    "ok":true,"state":status,"confirmed":confirmed,"total":total
                }),
                Err(_) => missing(),
            },
            Request::Revoke { id } => match crate::nearby::revoke_mobile(&state, &id) {
                Ok(()) => json!({"ok":true,"state":"revoked"}),
                Err(_) => missing(),
            },
            Request::Receipt { id } => {
                let Some(batch) = Batch::load(&state, &id) else {
                    return missing();
                };
                batch.status(&app, &state).await
            }
            Request::Transfers { id } => {
                let Some(batch) = Batch::load(&state, &id) else {
                    return missing();
                };
                desktop::reveal(
                    &app,
                    "kava-open-transfers",
                    json!({"id":batch.id,"jobIds":batch.jobs}),
                )
                .await
            }
            Request::Instagram {} => {
                // The login window owns the interaction. Chrome neither blocks on a
                // long login nor learns anything about the local Instagram account.
                if !desktop::open_main(&app).await {
                    return json!({"error":"startup"});
                }
                tauri::async_runtime::spawn(async move {
                    let _ = crate::instagram::instagram_login(app).await;
                });
                json!({"ok":true})
            }
            _ => json!({"error":"invalid"}),
        }
    }
}
