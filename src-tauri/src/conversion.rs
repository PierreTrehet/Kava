use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use once_cell::sync::Lazy;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;
use tokio::time::sleep;

use crate::conversion_plan::ConversionPlan;
use crate::media;
use crate::media::BinaryKind;
use crate::process::configure_background_tokio_command;
use crate::state::{AppState, ConversionJob, ConversionStatus};

pub const CONVERSION_EVENT: &str = "conversion://job";

#[derive(Clone, Serialize)]
pub struct ConversionEventPayload {
    pub job: ConversionJob,
    pub removed: bool,
}

fn emit_conversion_payload(app: &AppHandle, payload: ConversionEventPayload) {
    if let Err(error) = app.emit_all(CONVERSION_EVENT, payload) {
        tracing::warn!(target = "kava", %error, "failed to emit conversion event");
    }
}

pub fn emit_conversion_event(app: &AppHandle, job: &ConversionJob) {
    emit_conversion_payload(
        app,
        ConversionEventPayload {
            job: job.clone(),
            removed: false,
        },
    );
}

pub fn emit_conversion_removed(app: &AppHandle, job: &ConversionJob) {
    emit_conversion_payload(
        app,
        ConversionEventPayload {
            job: job.clone(),
            removed: true,
        },
    );
}

static CONVERSION_GUARD: Lazy<Arc<Mutex<()>>> = Lazy::new(|| Arc::new(Mutex::new(())));

pub fn spawn_conversion_worker(app: AppHandle, job_id: String) {
    tauri::async_runtime::spawn(async move {
        let state_handle = app.state::<AppState>();
        let app_state = state_handle.clone();
        drop(state_handle);

        if let Err(err) = run_conversion_job(&app, &app_state, &job_id).await {
            tracing::error!(target = "kava", job_id = %job_id, %err, "conversion worker failed");
            let _ = app_state
                .update_conversion_error(&job_id, Some(err.to_string()))
                .map_err(|error| tracing::error!(target = "kava", %error, "conversion error persistence failed"))
                .map(|maybe| maybe.map(|job| emit_conversion_event(&app, &job)));
        }
    });
}

async fn run_conversion_job(app: &AppHandle, state: &AppState, job_id: &str) -> Result<()> {
    let guard = CONVERSION_GUARD.clone();
    let _lock = guard.lock().await;

    let job = state
        .get_conversion(job_id)
        .ok_or_else(|| anyhow!("conversion job not found"))?;

    state
        .update_conversion_status(job_id, ConversionStatus::Running)
        .context("failed to mark conversion running")?;
    emit_conversion_event(app, &job);

    let plan: ConversionPlan =
        serde_json::from_str(&job.params_json).context("invalid conversion parameters")?;

    let source_path = PathBuf::from(&job.source_path);
    if !source_path.is_file() {
        return Err(anyhow!("source file introuvable"));
    }

    let desired_path = PathBuf::from(&job.desired_path);
    let output_dir = desired_path
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| anyhow!("chemin de sortie invalide"))?;

    tokio::fs::create_dir_all(&output_dir)
        .await
        .context("impossible de créer le dossier de sortie")?;

    let _ = app.fs_scope().allow_file(&source_path);
    let _ = app.fs_scope().allow_file(&desired_path);

    let mut actual_output = desired_path.clone();
    if !plan.out.overwrite && actual_output.exists() {
        actual_output = unique_path(&desired_path).await?;
    }

    let _ = state
        .set_conversion_output(job_id, Some(actual_output.display().to_string()), None)
        .map(|maybe| maybe.map(|updated| emit_conversion_event(app, &updated)));

    let ffmpeg_path =
        media::binary_path(app, BinaryKind::Ffmpeg).ok_or_else(|| anyhow!("ffmpeg introuvable"))?;
    let mut command = TokioCommand::new(ffmpeg_path);
    configure_background_tokio_command(&mut command);
    if plan.out.overwrite {
        command.arg("-y");
    } else {
        command.arg("-n");
    }
    command.arg("-hide_banner");
    command.arg("-loglevel").arg("error");
    command.arg("-i").arg(&job.source_path);

    build_conversion_command(&plan, &mut command, actual_output.as_path())?;

    command.stdout(Stdio::null());
    command.stderr(Stdio::piped());

    let mut child = command.spawn().context("impossible de lancer ffmpeg")?;

    let stderr = child.stderr.take().map(BufReader::new);
    if let Some(mut reader) = stderr {
        let mut line = String::new();
        loop {
            tokio::select! {
                read = reader.read_line(&mut line) => {
                    if read? == 0 {
                        break;
                    }
                    if let Some(progress) = parse_ffmpeg_progress(&line, job.duration_sec) {
                        let _ = state.update_conversion_progress(job_id, progress.percent, progress.rate_bps, progress.eta_sec, Some(progress.stage.clone()))
                            .map(|maybe| maybe.map(|updated| emit_conversion_event(app, &updated)));
                    }
                    line.clear();
                }
                _ = sleep(Duration::from_secs(1)) => {
                    if let Some(current) = state.get_conversion(job_id) {
                        if matches!(current.status, ConversionStatus::Canceled) {
                            let _ = child.kill().await;
                            let _ = child.wait().await;
                            let _ = state.update_conversion_status(job_id, ConversionStatus::Canceled)
                                .map(|maybe| maybe.map(|updated| emit_conversion_event(app, &updated)));
                            return Ok(());
                        }
                    }
                }
            }
        }
    }

    let status = child.wait().await.context("ffmpeg inattendu")?;
    if !status.success() {
        return Err(anyhow!("ffmpeg a retourné un code d'erreur"));
    }

    let size_bytes = tokio::fs::metadata(&actual_output)
        .await
        .ok()
        .map(|meta| meta.len());

    let final_path = actual_output.display().to_string();
    let updated_job = state
        .set_conversion_output(job_id, Some(final_path), size_bytes)
        .context("impossible de renseigner la sortie")?
        .ok_or_else(|| anyhow!("conversion introuvable après finalisation"))?;

    let finalized = state
        .update_conversion_status(job_id, ConversionStatus::Done)
        .context("impossible de finaliser le statut")?
        .unwrap_or(updated_job);
    emit_conversion_event(app, &finalized);
    Ok(())
}

fn build_conversion_command(
    plan: &ConversionPlan,
    command: &mut TokioCommand,
    output: &Path,
) -> Result<()> {
    if plan.options.remux.unwrap_or(false)
        && plan.target.video_codec.is_none()
        && plan.target.audio_codec.is_none()
    {
        command.arg("-c").arg("copy");
    } else {
        if let Some(vcodec) = plan.target.video_codec.as_deref() {
            command.arg("-c:v").arg(vcodec);
            if let Some(preset) = plan.target.params.video_preset.as_deref() {
                command.arg("-preset").arg(preset);
            }
            if let Some(crf) = plan.target.params.video_crf {
                command.arg("-crf").arg(crf.to_string());
            }
            if let Some(height) = plan.target.params.max_height {
                command
                    .arg("-vf")
                    .arg(format!("scale='min({height},iw)':-2"));
            }
            if let Some(fps) = plan.target.params.fps {
                command.arg("-r").arg(fps.to_string());
            }
        } else {
            command.arg("-vn");
        }

        if let Some(acodec) = plan.target.audio_codec.as_deref() {
            command.arg("-c:a").arg(acodec);
            if let Some(bitrate) = plan.target.params.audio_bitrate {
                command.arg("-b:a").arg(format!("{}k", bitrate));
            }
            if let Some(vbr) = plan.target.params.audio_vbr_quality {
                command.arg("-q:a").arg(vbr.to_string());
            }
            if let Some(sample_rate) = plan.target.params.sample_rate {
                command.arg("-ar").arg(sample_rate.to_string());
            }
            if let Some(channels) = plan.target.params.channels {
                command.arg("-ac").arg(channels.to_string());
            }
        } else {
            command.arg("-an");
        }
    }

    if plan.options.copy_subs.unwrap_or(false) {
        command.arg("-c:s").arg("copy");
    } else {
        command.arg("-sn");
    }

    if plan.options.copy_chapters.unwrap_or(true) {
        command.arg("-map_metadata").arg("0");
    }

    if plan.options.loudnorm.unwrap_or(false) {
        command.arg("-af").arg("loudnorm=I=-16:TP=-1.5:LRA=11");
    }

    command.arg(output);
    Ok(())
}

struct ProgressSnapshot {
    pub percent: f32,
    pub rate_bps: Option<u64>,
    pub eta_sec: Option<u64>,
    pub stage: String,
}

fn parse_ffmpeg_progress(line: &str, duration: Option<u64>) -> Option<ProgressSnapshot> {
    if !line.contains("time=") {
        return None;
    }

    let duration_sec = duration?.max(1);

    let mut time_sec: Option<f32> = None;
    let mut speed: Option<f32> = None;

    for token in line.split_whitespace() {
        if token.starts_with("time=") {
            let value = token.trim_start_matches("time=");
            if let Some(parsed) = parse_timecode(value) {
                time_sec = Some(parsed);
            }
        }
        if token.starts_with("speed=") {
            let value = token.trim_start_matches("speed=").trim_end_matches('x');
            if let Ok(parsed) = value.parse::<f32>() {
                speed = Some(parsed);
            }
        }
    }

    let progress_time = time_sec?;
    let percent = ((progress_time / duration_sec as f32) * 100.0).clamp(0.0, 100.0);
    let remaining = duration_sec as f32 - progress_time;
    let eta = speed.and_then(|spd| {
        if spd > 0.0 {
            Some((remaining / spd).max(0.0) as u64)
        } else {
            None
        }
    });

    Some(ProgressSnapshot {
        percent,
        rate_bps: None,
        eta_sec: eta,
        stage: "encode".into(),
    })
}

fn parse_timecode(value: &str) -> Option<f32> {
    let parts: Vec<&str> = value.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours = parts[0].parse::<f32>().ok()?;
    let minutes = parts[1].parse::<f32>().ok()?;
    let seconds = parts[2].parse::<f32>().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}

async fn unique_path(path: &Path) -> Result<PathBuf> {
    let mut index = 1;
    loop {
        let candidate = match path.file_stem().and_then(|stem| stem.to_str()) {
            Some(stem) => {
                let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
                if ext.is_empty() {
                    path.with_file_name(format!("{} ({})", stem, index))
                } else {
                    path.with_file_name(format!("{} ({}).{}", stem, index, ext))
                }
            }
            None => path.with_file_name(format!("output-{}", index)),
        };
        if !candidate.exists() {
            return Ok(candidate);
        }
        index += 1;
        if index > 100 {
            return Err(anyhow!("Impossible de générer un nom de fichier unique"));
        }
    }
}
