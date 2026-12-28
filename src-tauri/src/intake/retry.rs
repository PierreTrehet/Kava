//! Re-analyzing an independent clip must never convert it into a collection.
//! Regular playlist retries operate only on the unresolved entries, in source order.
use crate::{
    commands::{self, EnqueueDownloadPayload},
    state::{AppState, DownloadJob, JobState},
};
use serde::Serialize;

const MISSING: &str = "RETRY_UNAVAILABLE";

fn validate_retry_part(
    job: &DownloadJob,
    payload: &EnqueueDownloadPayload,
    part: u32,
) -> Result<(), String> {
    let previous = job.playlist_items.as_deref().ok_or(MISSING)?;
    let id = job
        .video_id
        .as_deref()
        .filter(|v| !v.is_empty())
        .ok_or(MISSING)?;
    let requested = payload.meta.as_ref().and_then(|m| m.video_id.as_deref());
    if !matches!(job.state, JobState::Error)
        || job.playlist_total.unwrap_or_default() != 0
        || part == 0
        || payload.playlist.is_some()
        || requested != Some(id)
        || commands::download_url(&payload.url, true)? != job.url
    {
        return Err(MISSING.into());
    }
    let scope = crate::instagram::media(&job.url);
    // A fresh analysis can legitimately return a different position. Stories
    // use the stable ID filter on the worker even if the order changes again.
    let valid = match scope {
        Some(crate::instagram::Media::Collection) => {
            crate::instagram::selection([Some(id)].into_iter()).as_deref() == Ok(previous)
        }
        Some(crate::instagram::Media::Story) => false,
        None | Some(crate::instagram::Media::Post) => previous.parse::<u32>().is_ok_and(|p| p > 0),
    };
    if !valid {
        return Err(MISSING.into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryMember {
    video_id: Option<String>,
    url: Option<String>,
}

fn pending(state: &AppState, id: &str) -> Result<Vec<RetryMember>, String> {
    let job = state.get_job(id).ok_or(MISSING)?;
    if !matches!(job.state, JobState::Error) || job.playlist_total.unwrap_or_default() == 0 {
        return Err(MISSING.into());
    }
    let db = state.db().connection();
    let mut query=db.prepare("SELECT source_video,page FROM collection_entries WHERE job_id=?1 AND media_id IS NULL ORDER BY seq")
        .map_err(|_|MISSING)?;
    let rows = query
        .query_map([id], |row| {
            Ok(RetryMember {
                video_id: row.get(0)?,
                url: row
                    .get::<_, Option<String>>(1)?
                    .and_then(|url| crate::online::stable_url(&url).ok()),
            })
        })
        .map_err(|_| MISSING)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| MISSING.into())
}

#[tauri::command]
pub fn intake_retry_selection(
    state: tauri::State<'_, AppState>,
    job: String,
) -> Result<Vec<RetryMember>, String> {
    pending(&state, &job)
}

#[tauri::command]
pub async fn intake_retry_part(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    job: String,
    part: u32,
    payload: EnqueueDownloadPayload,
) -> Result<commands::EnqueueDownloadResponse, String> {
    let old = state.get_job(&job).ok_or(MISSING)?;
    validate_retry_part(&old, &payload, part)?;
    commands::enqueue_part(app, state, payload, Some(part)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::Database,
        state::{JobState, Source, TargetKind},
    };
    const PAGE: &str = "https://x.com/kava/status/100";

    fn failed(url: &str, selection: &str) -> DownloadJob {
        let mut job =
            DownloadJob::new("job".into(), url.into(), Source::Unknown, TargetKind::Video);
        job.state = JobState::Error;
        job.video_id = Some("part-b".into());
        job.playlist_items = Some(selection.into());
        job
    }

    fn choice(url: &str, id: &str) -> EnqueueDownloadPayload {
        serde_json::from_value(serde_json::json!({
          "url":url,"target":"video","formatId":"track-360","meta":{"videoId":id}
        }))
        .unwrap()
    }

    #[test]
    fn retry_requires_the_same_failed_job_source_and_entry_even_after_reordering() {
        let mut job = failed(PAGE, "2");
        let original = choice(PAGE, "part-b");
        assert!(validate_retry_part(&job, &original, 1).is_ok());
        assert!(validate_retry_part(&job, &original, 0).is_err());
        assert!(validate_retry_part(&job, &choice(PAGE, "part-c"), 2).is_err());
        assert!(
            validate_retry_part(&job, &choice("https://example.org/post", "part-b"), 2).is_err()
        );
        job.playlist_total = Some(2);
        assert!(validate_retry_part(&job, &original, 2).is_err());
        job.playlist_total = None;
        job.state = JobState::Done;
        assert!(validate_retry_part(&job, &original, 2).is_err());
        let account = "https://www.instagram.com/stories/author/";
        let story = choice(account, "part-b");
        assert!(validate_retry_part(&failed(account, "stories:part-b"), &story, 4).is_ok());
        assert!(validate_retry_part(&failed(account, "stories:part-c"), &story, 1).is_err());
        assert!(validate_retry_part(&failed(account, "stories:part-b|part-c"), &story, 2).is_err());
    }

    #[test]
    fn pending_retry_entries_exclude_published_members_and_signed_urls() {
        let state = AppState::from_database(Database::memory().unwrap());
        let mut job = failed(PAGE, "1-3");
        job.playlist_total = Some(3);
        state.enqueue_job(job).unwrap();
        super::super::remember_collection(
            &state,
            "job",
            PAGE,
            &[
                (Some("published".into()), Some(PAGE.into()), Some(1)),
                (
                    Some("part-b".into()),
                    Some("https://example.org/video?token=fake".into()),
                    Some(2),
                ),
                (
                    Some("part-c".into()),
                    Some("https://example.org/public".into()),
                    Some(3),
                ),
            ],
        )
        .unwrap();
        state
            .db()
            .connection()
            .execute(
                "UPDATE collection_entries SET media_id='published' WHERE seq=0",
                [],
            )
            .unwrap();
        let missing = pending(&state, "job").unwrap();
        assert_eq!(missing.len(), 2);
        assert_eq!(missing[0].video_id.as_deref(), Some("part-b"));
        assert_eq!(missing[0].url.as_deref(), Some(PAGE));
        assert_eq!(missing[1].video_id.as_deref(), Some("part-c"));
        assert_eq!(
            missing[1].url.as_deref(),
            Some("https://example.org/public")
        );
        state.resume_job("job").unwrap();
        assert!(pending(&state, "job").is_err());
    }
}
