//! A transfer can overlap an offline download on Windows. Check the edition
//! again in the same transaction that claims its ID and records the receipt.
use super::*;
use crate::{
    db::{Database, LibraryCacheRecord},
    portable::{check_path, Published},
};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(PartialEq)]
struct Linked {
    id: String,
    status: Option<String>,
    path: Option<PathBuf>,
}

pub(super) fn same_page(item: &Upload, page: &SavedLink) -> bool {
    item.kind == page.kind
        && item.link == page.url
        && compatible_duration(item.seconds, page.duration_sec.unwrap_or(0))
        && !matches!((&item.video_id, &page.video_id), (Some(a), Some(b)) if a != b)
        && crate::online::identity(&item.link, item.part, item.video_id.as_deref())
            == crate::online::identity(&page.url, page.part, page.video_id.as_deref())
}

fn linked(conn: &Connection, item: &Upload) -> Result<Option<Linked>, String> {
    if item.link.is_empty() {
        return Ok(None);
    }
    let key = crate::online::identity(&item.link, item.part, item.video_id.as_deref());
    // A stable page can have changed its contents since being saved. An
    // explicit, incompatible source video ID means a different rendition.
    let row = conn.query_row(
        "SELECT l.id, d.status, COALESCE(c.path, CASE WHEN d.status='done' THEN d.path END), l.data
         FROM saved_links l LEFT JOIN downloads d ON d.id=l.id
         LEFT JOIN library_cache c ON c.id=l.id
         WHERE l.identity=?1 AND l.kind=?2",
        params![key,item.kind],
        |r| Ok((Linked {
            id: r.get(0)?,
            status: r.get(1)?,
            path: r.get::<_, Option<String>>(2)?.map(PathBuf::from),
        }, r.get::<_, String>(3)?)),
    ).optional().map_err(|_| "link.libraryUnavailable")?;
    let Some((candidate, data)) = row else {
        return Ok(None);
    };
    let page = serde_json::from_str(&data).map_err(|_| "link.libraryUnavailable")?;
    Ok(same_page(item, &page).then_some(candidate))
}

pub(super) fn mark(
    data: &mut Registry,
    batch: &Incoming,
    item: &Upload,
    local: &str,
) -> Result<(), String> {
    let row = data
        .inbox
        .iter_mut()
        .find(|b| b.id == batch.id && b.peer == batch.peer && b.status == "accepted")
        .ok_or("link.alreadyReceived")?;
    if row.local.contains_key(&item.id) {
        return Err("link.alreadyReceived".into());
    }
    for twin in &row.items {
        if twin.id == item.id
            || (item.size > 0 && twin.digest == item.digest && twin.kind == item.kind)
        {
            row.local.insert(twin.id.clone(), local.to_owned());
        }
    }
    Ok(())
}

fn matches_file(state: &AppState, path: &Path, item: &Upload) -> bool {
    offset(path) == item.size
        && crate::commands::checked_media_path(state, path).is_ok()
        && File::open(path)
            .ok()
            .and_then(|mut file| file_digest(&mut file).ok())
            .is_some_and(|sum| sum == item.digest)
}

pub(super) fn publish_file(
    state: &AppState,
    batch: &Incoming,
    item: &Upload,
    path: &Path,
    duration: Option<u64>,
) -> HttpResult<String> {
    let previous = linked(&state.db().connection(), item).map_err(|_| 503u16)?;
    if previous
        .as_ref()
        .and_then(|v| v.status.as_deref())
        .is_some_and(|status| !matches!(status, "error" | "done"))
    {
        return Err(424);
    }
    if let Some(found) = previous.as_ref().filter(|v| {
        v.path
            .as_deref()
            .is_some_and(|p| matches_file(state, p, item))
    }) {
        change(state, false, |data| mark(data, batch, item, &found.id)).map_err(|_| 409u16)?;
        return Ok(found.id.clone());
    }
    // Only turn a link-only record into a local copy. A different file already
    // on disk keeps its own ID, bookmarks and metadata, even for the same page.
    let id = previous
        .as_ref()
        .filter(|v| v.path.is_none() && v.status.as_deref() != Some("done"))
        .map(|v| v.id.clone())
        .unwrap_or_else(|| format!("fs-{}", uuid::Uuid::new_v4()));
    let directory = crate::intake::destination(state, &item.kind, None).map_err(|_| 507u16)?;
    check_path(&directory).map_err(|_| 507u16)?;
    fs::create_dir_all(&directory).map_err(|_| 507u16)?;
    check_path(&directory).map_err(|_| 507u16)?;
    if crate::intake::free_space(&directory)
        .is_some_and(|space| space < item.size + 32 * 1024 * 1024)
    {
        return Err(507);
    }
    let base = sanitize_filename::sanitize(item.title.chars().take(96).collect::<String>());
    let base = if base.trim().is_empty() {
        "Kava"
    } else {
        base.trim()
    };
    let mut scratch = tempfile::Builder::new()
        .prefix(".kava-move-")
        .tempfile_in(&directory)
        .map_err(|_| 507u16)?;
    let mut src = File::open(path).map_err(|_| 410u16)?;
    std::io::copy(&mut src, scratch.as_file_mut()).map_err(|_| 507u16)?;
    scratch.flush().map_err(|_| 507u16)?;
    scratch.as_file().sync_all().map_err(|_| 507u16)?;
    verify(scratch.path(), item)?;
    // This function runs on the blocking executor. Let scans proceed during
    // the long copy, but never publish into a directory a scan is walking
    // with an older cache snapshot. That would claim this path a second time.
    let _write = crate::commands::LIBRARY_WRITE.blocking_lock();
    let target = (0..10000u32)
        .map(|n| {
            let suffix = if n == 0 {
                String::new()
            } else {
                format!(" ({n})")
            };
            directory.join(format!("{base}{suffix}.{}", item.format))
        })
        .find(|candidate| candidate.symlink_metadata().is_err())
        .ok_or(507u16)?;
    let path = normalize_path(&target);
    let now = utc_now_string();
    let row = LibraryCacheRecord {
        id: id.clone(),
        video_id: item.video_id.clone(),
        source: "unknown".into(),
        source_label: Some("Téléphone".into()),
        kind: item.kind.clone(),
        title: item.title.clone(),
        uploader: item.creator.clone(),
        license_label: None,
        path,
        artwork_path: None,
        webpage_url: None,
        duration_sec: duration.or_else(|| (item.seconds > 0).then_some(item.seconds)),
        size_bytes: Some(item.size),
        created_at: now.clone(),
        playlist_id: None,
        playlist_name: None,
        folder_id: None,
        folder_name: None,
        folder_path: None,
        folder_kind: None,
        updated_at: now,
    };
    let mut placed = Published::default();
    transaction(state, false, |data, tx| {
        if linked(tx, item)? != previous {
            return Err("link.receiptChanged".into());
        }
        mark(data, batch, item, &id)?;
        Database::store_cache_records(tx, std::slice::from_ref(&row), false)
            .map_err(|_| "link.libraryUnavailable")?;
        if item.link.is_empty() {
            let (id, labels) = crate::portable::imported_labels(&row)?;
            tx.execute(
                "INSERT OR IGNORE INTO library_details(id,data) VALUES(?1,?2)",
                params![id, labels],
            )
            .map_err(|_| "link.libraryUnavailable")?;
        }
        // The file is already verified on the destination volume. Persisting
        // it without replacement only needs a rename while SQLite is locked.
        placed
            .place(scratch.into_temp_path(), &target)
            .map_err(|_| "link.receiptUnavailable")?;
        Ok(())
    })
    .map_err(|message| match message.as_str() {
        "link.receiptUnavailable" => 507u16,
        "link.alreadyReceived" | "link.receiptChanged" => 409u16,
        _ => 503u16,
    })?;
    placed.commit();
    Ok(id)
}
