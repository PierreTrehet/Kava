//! yt-dlp uses the DOM position in IDs like "page-2". Use a reproducible
//! reference to each HTML5 source, never the signed stream or its position.
//! These are source identifiers, not checksums of the media bytes.
use super::{dump_playlist_json, resolve_binary, BinaryKind};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use tauri::AppHandle;
use url::Url;

const PREFIX: &str = "kava-html5-v1-";
pub(crate) const UNAVAILABLE: &str = "Impossible de relire la page. Réessayez l’analyse.";
pub(crate) const CHANGED: &str = "Le lecteur de la page a changé ou est ambigu. Utilisez « Réparer le lien » pour choisir à nouveau.";

pub(crate) fn is_key(value: &str) -> bool {
    value.strip_prefix(PREFIX).is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

pub(crate) fn html_player(entry: &Value) -> bool {
    entry["extractor"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case("html5"))
        || entry["extractor_key"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case("HTML5MediaEmbed"))
}

fn positional(parent: &Value, entry: &Value, number: usize) -> bool {
    if html_player(entry) {
        return true;
    }
    if matches!(entry["_type"].as_str(), Some("url" | "url_transparent")) {
        return false;
    }
    let extractor = |v: &Value| {
        v["extractor"]
            .as_str()
            .or_else(|| v["extractor_key"].as_str())
            .map(|s| s.eq_ignore_ascii_case("generic"))
    };
    if !extractor(entry)
        .or_else(|| extractor(parent))
        .unwrap_or(false)
    {
        return false;
    }
    let prefix = entry["playlist_id"]
        .as_str()
        .or_else(|| parent["id"].as_str());
    let index = entry["playlist_index"].as_u64().unwrap_or(number as u64);
    prefix.is_some_and(|p| !p.is_empty() && entry["id"] == format!("{p}-{index}"))
}

fn target(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    if host.is_empty() {
        return None;
    }
    let mut result = format!("{}://{}", url.scheme(), host);
    if let Some(port) = url.port() {
        result.push_str(&format!(":{port}"));
    }
    result.push_str(url.path());
    // Only include public identity fields. Never include a signature, cookie,
    // expiry or fragment. Keep this in sync with shared/kava-html5.fixture.json.
    let mut fields = BTreeSet::new();
    for (name, value) in url.query_pairs() {
        let k = name.to_ascii_lowercase();
        if matches!(
            k.as_str(),
            "id" | "v" | "video" | "video_id" | "track" | "item" | "episode" | "part" | "season"
        ) && (1..=140).contains(&value.len())
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-'))
        {
            fields.insert(format!("{k}={value}"));
        }
    }
    if !fields.is_empty() {
        result.push('?');
        result.push_str(&fields.into_iter().collect::<Vec<_>>().join("&"));
    }
    Some(result)
}

fn manifest(value: &Value) -> Option<&str> {
    value["manifest_url"].as_str().filter(|s| !s.is_empty())
}

fn adaptive(entry: &Value) -> bool {
    manifest(entry).is_some()
        || entry["formats"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|f| manifest(f).is_some()))
}

// The identity of an adaptive player is defined by its manifests. A direct
// fallback listed alongside them is not part of that identity, even if it has
// better quality. It must not become the default stream, preview or copy.
pub(crate) fn formats(entry: &Value) -> Vec<crate::commands::MediaFormat> {
    if !adaptive(entry) {
        return crate::commands::parse_formats(entry);
    }
    let covered: Vec<_> = entry["formats"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|f| manifest(f).is_some())
        .collect();
    crate::commands::parse_formats(&json!({"formats":covered}))
}

fn keep_bound_sources(entry: &mut Value) -> Result<(), String> {
    let has_manifest = adaptive(entry);
    if let Some(items) = entry.get_mut("formats").and_then(Value::as_array_mut) {
        if !items.is_empty() {
            items.retain(|f| {
                (!has_manifest || manifest(f).is_some())
                    && f["url"].as_str().and_then(target).is_some()
            });
            if items.is_empty() {
                return Err(CHANGED.into());
            }
            // The top-level URL is yt-dlp's earlier choice. Re-select only from
            // formats authorized above. Do not use that URL as a fallback.
            entry.as_object_mut().unwrap().remove("url");
            return Ok(());
        }
    }
    if let Some(url) = manifest(entry) {
        entry["url"] = json!(url);
    }
    Ok(())
}

fn canonical(entry: &Value) -> Option<String> {
    let formats = entry["formats"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut sources = std::iter::once(entry)
        .chain(formats)
        .filter_map(|f| f["manifest_url"].as_str())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    if sources.is_empty() {
        sources.extend(
            formats
                .iter()
                .filter_map(|f| f["url"].as_str())
                .filter(|s| !s.is_empty()),
        );
    }
    if sources.is_empty() {
        sources.push(entry["url"].as_str()?);
    }
    let keys = sources
        .into_iter()
        .map(target)
        .collect::<Option<BTreeSet<_>>>()?;
    Some(keys.into_iter().collect::<Vec<_>>().join("\n"))
}

fn key(entry: &Value) -> Option<String> {
    let hash = Sha256::digest(canonical(entry)?.as_bytes());
    let digest: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    Some(format!("{PREFIX}{digest}"))
}

pub(crate) fn single_id(entry: &Value) -> Option<String> {
    if html_player(entry) {
        key(entry)
    } else {
        entry["id"].as_str().map(str::to_owned)
    }
}

pub(super) enum Player {
    Ordinary,
    Identified(String),
    Ambiguous,
}

pub(super) fn identities(page: &Value, entries: &[Value]) -> Vec<Player> {
    let mut counts = HashMap::<String, usize>::new();
    let mut players: Vec<_> = entries
        .iter()
        .enumerate()
        .map(|(i, entry)| {
            if !positional(page, entry, i + 1) {
                return Player::Ordinary;
            }
            if let Some(id) = key(entry) {
                *counts.entry(id.clone()).or_default() += 1;
                Player::Identified(id)
            } else {
                Player::Ambiguous
            }
        })
        .collect();
    for item in &mut players {
        if let Player::Identified(id) = item {
            if counts.get(id) != Some(&1) {
                *item = Player::Ambiguous;
            }
        }
    }
    players
}

// Never give yt-dlp a page to re-extract on error. Hand it the exact resolved
// clips on stdin, keeping their media URLs and request headers out of argv,
// files, transfer history, screenshots and error reports.
fn select(mut page: Value, wanted: &[String]) -> Result<Vec<Value>, String> {
    if wanted.is_empty() || wanted.iter().any(|s| !is_key(s)) {
        return Err(CHANGED.into());
    }
    let entries = if let Some(rows) = page.get_mut("entries") {
        rows.as_array_mut().map(std::mem::take).ok_or(CHANGED)?
    } else {
        vec![page.take()]
    };
    let ids = identities(&page, &entries);
    let mut found = HashMap::new();
    for (player, entry) in ids.into_iter().zip(entries) {
        if let Player::Identified(id) = player {
            found.insert(id, entry);
        }
    }
    let mut result = Vec::with_capacity(wanted.len());
    for id in wanted {
        let mut entry = found.remove(id).ok_or(CHANGED)?;
        if entry["has_drm"] == true
            || entry["_has_drm"] == true
            || entry["formats"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["has_drm"] == true))
        {
            return Err("Cette source est protégée. Ouvrez-la sur sa plateforme.".into());
        }

        keep_bound_sources(&mut entry)?;
        let object = entry.as_object_mut().ok_or(CHANGED)?;
        object.retain(|name, _| {
            matches!(
                name.as_str(),
                "title"
                    | "extractor"
                    | "extractor_key"
                    | "formats"
                    | "thumbnail"
                    | "duration"
                    | "uploader"
                    | "url"
                    | "is_live"
                    | "live_status"
                    | "protocol"
                    | "ext"
                    | "format_id"
                    | "vcodec"
                    | "acodec"
                    | "manifest_url"
                    | "http_headers"
                    | "width"
                    | "height"
            )
        });
        object.insert("id".into(), Value::String(id.clone()));
        object.insert("_type".into(), json!("video"));
        result.push(entry);
    }
    Ok(result)
}

async fn resolve(app: &AppHandle, url: &str, ids: &[String]) -> Result<Vec<Value>, String> {
    let path = resolve_binary(app, BinaryKind::YtDlp).ok_or("yt-dlp introuvable.")?;
    let page = dump_playlist_json(path, url, true, None)
        .await
        .map_err(|_| UNAVAILABLE)?
        .ok_or(CHANGED)?;
    select(page, ids)
}

pub(crate) async fn playback(app: &AppHandle, url: &str, id: &str) -> Result<Value, String> {
    resolve(app, url, &[id.to_owned()])
        .await?
        .pop()
        .ok_or_else(|| CHANGED.into())
}

pub(crate) struct Input {
    pub bytes: Vec<u8>,
    pub expected: Vec<String>,
}

pub(crate) async fn download_input(
    app: &AppHandle,
    state: &crate::state::AppState,
    job: &crate::state::DownloadJob,
    url: &str,
) -> Result<Option<Input>, String> {
    let total = job.playlist_total.unwrap_or_default() as usize;
    let ids = if total > 0 {
        let db = state.db().connection();
        let mut stmt = db
            .prepare("SELECT source_video FROM collection_entries WHERE job_id=?1 ORDER BY seq")
            .map_err(|_| CHANGED)?;
        let rows = stmt
            .query_map([&job.id], |row| row.get::<_, Option<String>>(0))
            .map_err(|_| CHANGED)?;
        let mut ids = Vec::new();
        for row in rows {
            ids.push(row.map_err(|_| CHANGED)?.unwrap_or_default());
        }
        if !ids.iter().any(|s| is_key(s)) {
            return Ok(None);
        }
        if ids.len() != total {
            return Err(CHANGED.into());
        }
        ids
    } else if let Some(id) = job.video_id.as_ref().filter(|s| is_key(s)) {
        vec![id.clone()]
    } else {
        return Ok(None);
    };
    let mut chosen = resolve(app, url, &ids).await?;
    if chosen
        .iter()
        .any(|entry| entry["is_live"] == true || entry["live_status"] == "is_live")
    {
        return Err("Ce direct n’est pas disponible hors connexion.".into());
    }
    // The loader removes a playlist's entries during sanitization. Give it
    // an array of selected individual videos, in requested order, instead.
    if total > 0 {
        for (i, entry) in chosen.iter_mut().enumerate() {
            entry["playlist_index"] = json!(i + 1);
            entry["playlist"] = json!(job.title.as_deref().unwrap_or("Kava"));
        }
    }
    let bytes = serde_json::to_vec(&chosen).map_err(|_| CHANGED)?;
    Ok(Some(Input {
        bytes,
        expected: ids,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixtures() -> Vec<Value> {
        serde_json::from_str(include_str!("../../../shared/kava-html5.fixture.json")).unwrap()
    }

    #[test]
    fn public_reference_is_the_same_as_on_android() {
        for row in fixtures() {
            let entry = &row["entry"];
            assert_eq!(canonical(entry).as_deref(), row["canonical"].as_str());
            let id = key(entry).unwrap();
            assert_eq!(id, row["id"]);
            assert!(is_key(&id));
            assert!(!is_key(&id[1..]));
        }
        for invalid in [
            "",
            "file:///c:/test",
            "https://me:password@example.org/v.mp4",
            "blob:some-video",
        ] {
            assert!(key(&json!({"url":invalid})).is_none());
        }
    }

    #[test]
    fn selection_uses_the_source_even_when_an_ordinal_is_recycled() {
        let row = &fixtures()[0];
        let target = row["id"].as_str().unwrap().to_owned();
        let mut first = row["entry"].clone();
        first["id"] = json!("post-1");
        first["playlist_index"] = json!(1);
        first["webpage_url"] = json!("https://example.org/post");
        first["additional_urls"] = json!(["https://example.org/next"]);
        let second =
            json!({"id":"post-2", "extractor":"html5", "url":"https://example.org/different.mp4"});
        let other = key(&second).unwrap();
        let page = json!({"id":"post","extractor":"generic","entries":[first,second]});
        let chosen = select(page, &[target.clone(), other.clone()]).unwrap();
        assert_eq!(chosen[0]["id"], target);
        assert_eq!(chosen[1]["id"], other);
        assert_eq!(chosen[0]["formats"], first["formats"]);
        assert!(chosen[0].get("webpage_url").is_none());
        assert!(chosen[0].get("additional_urls").is_none());
        for entries in [json!([first, first]), json!([second]), json!([])] {
            let page = json!({"id":"post","extractor":"generic","entries":entries});
            assert!(select(page, std::slice::from_ref(&target)).is_err());
        }
        let mut protected = first.clone();
        protected["has_drm"] = json!(true);
        assert!(select(protected, std::slice::from_ref(&target)).is_err());
        assert!(select(first, std::slice::from_ref(&target)).is_ok());
    }

    #[test]
    fn a_manifest_never_authorizes_an_unrelated_direct_sibling() {
        let row = &fixtures()[1];
        let id = row["id"].as_str().unwrap().to_owned();
        let mut entry = row["entry"].clone();
        entry["url"] = json!("https://other.example.org/wrong.mp4");
        entry["extractor"] = json!("html5");
        let chosen = select(entry, &[id]).unwrap().pop().unwrap();
        assert_eq!(chosen["formats"].as_array().unwrap().len(), 1);
        assert!(!chosen.to_string().contains("wrong.mp4"));
        assert!(!chosen.to_string().contains("ignored.mp4"));
        assert_eq!(
            chosen["formats"][0]["manifest_url"],
            row["entry"]["formats"][0]["manifest_url"]
        );
    }

    #[test]
    fn a_generic_feed_and_a_real_extractor_id_keep_their_own_identifiers() {
        let items = json!({"id":"post","extractor":"generic","_type":"playlist","entries":[
            {"id":"post-1","extractor":"generic","_type":"url","title":"Radio","url":"https://example.org/ep1"},
            {"id":"post-2","extractor":"youtube","webpage_url":"https://example.org/ep2"},
            {"id":"post-3","extractor":"generic","webpage_url":"https://example.org/post","url":"https://cdn.example.org/clip1"},
            {"id":"real","extractor":"generic","webpage_url":"https://example.org/post","url":"https://cdn.example.org/clip2"}
        ]});
        let (list, _) = super::super::parse_playlist_value(&items).unwrap().unwrap();
        assert_eq!(list.entries[0].id, "post-1");
        assert_eq!(list.entries[1].id, "post-2");
        assert!(is_key(&list.entries[2].id));
        assert_eq!(list.entries[3].id, "real");
        assert_eq!(list.entries[2].url, "https://example.org/post");
    }
}
