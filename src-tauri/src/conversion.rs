use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use once_cell::sync::Lazy;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tempfile::TempPath;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;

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
    if let Err(error) = app.emit(CONVERSION_EVENT, payload) {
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

pub fn spawn_conversion_worker(app: AppHandle, job_id: String, selection: StreamSelection) {
    tauri::async_runtime::spawn(async move {
        let app_state = app.state::<AppState>();

        if let Err(err) = run_conversion_job(&app, &app_state, &job_id, &selection).await {
            tracing::error!(target = "kava", job_id = %job_id, %err, "conversion worker failed");
            let _ = app_state
                .update_conversion_error(&job_id, err.to_string())
                .map_err(|error| tracing::error!(target = "kava", %error, "conversion error persistence failed"))
                .map(|maybe| maybe.map(|job| emit_conversion_event(&app, &job)));
        }
    });
}

async fn run_conversion_job(
    app: &AppHandle,
    state: &AppState,
    job_id: &str,
    selection: &StreamSelection,
) -> Result<()> {
    let guard = CONVERSION_GUARD.clone();
    let _lock = guard.lock().await;

    let Some(job) = state
        .update_conversion_status(job_id, ConversionStatus::Running)
        .context("failed to mark conversion running")?
    else {
        // A queued conversion can have been canceled while waiting for the mutex.
        return Ok(());
    };
    emit_conversion_event(app, &job);
    let ffmpeg =
        media::binary_path(app, BinaryKind::Ffmpeg).ok_or_else(|| anyhow!("FFMPEG_MISSING"))?;
    encode_file(state, &job, &ffmpeg, selection, |updated| {
        emit_conversion_event(app, updated)
    })
    .await
}

// Built from fresh FFprobe output, never from client-supplied codec names
// or raw FFmpeg arguments. One real video excludes attached cover art.
#[derive(Debug, Default)]
pub struct StreamSelection {
    pub(crate) dropped: Option<Arc<crate::dropped::Picked>>,
    video: Option<u32>,
    audio: Vec<u32>,
    subtitles: Vec<(u32, &'static str)>,
    cover: Option<u32>,
}

pub fn validate_plan(
    plan: &ConversionPlan,
    preparation: &media::ConversionPreparation,
) -> Result<StreamSelection, String> {
    let target = &plan.target;
    let options = &target.params;
    let Some(choice) = preparation.suggestions.iter().find(|choice| {
        choice.container == target.container
            && choice.video_codec == target.video_codec
            && choice.audio_codec == target.audio_codec
    }) else {
        return Err("CONVERSION_CHANGED".into());
    };
    let remux = plan.options.remux == Some(true);
    let video_settings = options.video_preset.is_some()
        || options.video_crf.is_some()
        || options.video_bitrate.is_some()
        || options.max_height.is_some()
        || options.fps.is_some();
    let audio_settings = options.audio_bitrate.is_some()
        || options.audio_vbr_quality.is_some()
        || options.sample_rate.is_some()
        || options.channels.is_some();
    if (choice.mode == "remux") != remux
        || (remux && (video_settings || audio_settings || plan.options.loudnorm == Some(true)))
        || (choice.kind == "audio" && video_settings)
        || (choice.audio_codec.is_none() && audio_settings)
        || (choice.video_codec.as_deref() == Some("libvpx-vp9") && options.video_preset.is_some())
        || (plan.options.copy_subs == Some(true) && !choice.supports_subtitles)
        || (plan.options.copy_chapters == Some(true) && !choice.supports_chapters)
        || options.video_preset.as_deref().is_some_and(|preset| {
            !matches!(
                preset,
                "ultrafast"
                    | "superfast"
                    | "veryfast"
                    | "faster"
                    | "fast"
                    | "medium"
                    | "slow"
                    | "slower"
                    | "veryslow"
            )
        })
        || options.video_crf.is_some_and(|n| n > 51)
        || options
            .max_height
            .is_some_and(|n| !(2..=8192).contains(&n) || n % 2 != 0)
        || options.fps.is_some_and(|n| !(1..=240).contains(&n))
        || options
            .audio_bitrate
            .is_some_and(|n| !(8..=1536).contains(&n))
        || options.audio_vbr_quality.is_some_and(|n| n > 10)
        || options
            .sample_rate
            .is_some_and(|n| !(8000..=384000).contains(&n))
        || options.channels.is_some_and(|n| !(1..=8).contains(&n))
        || plan.out.template.len() > 1024
    {
        return Err("CONVERSION_CHANGED".into());
    }
    let meta = &preparation.meta;
    let video = if choice.kind == "video" {
        Some(
            meta.streams
                .iter()
                .find(|s| s.kind == "video")
                .ok_or("CONVERSION_CHANGED")?
                .index,
        )
    } else {
        None
    };
    let mut tracks = meta.streams.iter().filter(|s| s.kind == "audio");
    let audio = if let Some(index) = plan.options.audio_stream {
        if !tracks.any(|s| s.index == index) {
            return Err("CONVERSION_CHANGED".into());
        }
        vec![index]
    } else if video.is_none() {
        let preferred = tracks
            .clone()
            .find(|s| s.is_default)
            .or_else(|| tracks.next())
            .ok_or("CONVERSION_CHANGED")?;
        vec![preferred.index]
    } else {
        tracks.map(|s| s.index).collect()
    };
    if audio.is_empty() && plan.options.loudnorm == Some(true) {
        return Err("CONVERSION_CHANGED".into());
    }
    if !valid_batch(plan, meta, video.is_some(), audio.len()) {
        return Err("CONVERSION_CHANGED".into());
    }
    let mut subtitles = Vec::new();
    if plan.options.copy_subs == Some(true) {
        for track in meta.streams.iter().filter(|s| s.kind == "subtitle") {
            let codec = media::subtitle_codec(
                &target.container,
                track.codec.as_deref(),
                meta.container.as_ref() == Some(&target.container),
            )
            .ok_or("CONVERSION_CHANGED")?;
            subtitles.push((track.index, codec));
        }
    }
    let cover = meta
        .cover_stream
        .filter(|_| video.is_none() && matches!(target.container.as_str(), "mp3" | "m4a" | "flac"));
    Ok(StreamSelection {
        dropped: None,
        video,
        audio,
        subtitles,
        cover,
    })
}

// A batch is always a new copy. Recheck the budget against the current
// streams and duration, including a file replaced after the preview.
fn valid_batch(
    plan: &ConversionPlan,
    meta: &media::ProbeMeta,
    picture: bool,
    audio_tracks: usize,
) -> bool {
    let params = &plan.target.params;
    let Some(batch) = plan.batch.as_ref() else {
        return params.video_bitrate.is_none();
    };
    let profile = &batch.profile;
    let target = match profile.format.as_str() {
        "phone" if meta.kind == "video" => "mp4",
        "phone" => "m4a",
        "mp4" | "mp3" | "m4a" => &profile.format,
        _ => return false,
    };
    if plan.out.overwrite
        || plan.options.remux == Some(true)
        || uuid::Uuid::parse_str(&batch.id).is_err()
        || profile.name.encode_utf16().count() > 60
        || profile.name.chars().any(char::is_control)
        || plan.target.container != target
        || !matches!(profile.height, 360 | 480 | 540 | 720 | 1080 | 1440 | 2160)
        || !matches!(profile.audio_bitrate, 64 | 96 | 128 | 160 | 192 | 256 | 320)
        || params.max_height.is_some_and(|h| h > profile.height)
        || params.fps.is_some_and(|n| n > 30)
        || params.audio_vbr_quality.is_some()
        || audio_tracks > 1
        || audio_tracks == 1
            && !params.audio_bitrate.is_some_and(|n| {
                matches!(n, 64 | 96 | 128 | 160 | 192 | 256 | 320) && n <= profile.audio_bitrate
            })
    {
        return false;
    }
    let Some(limit) = profile.max_bytes else {
        return params.video_bitrate.is_none();
    };
    let Some(duration) = meta.duration_sec.filter(|s| *s > 0) else {
        return false;
    };
    if !(100_000..=100_000_000_000).contains(&limit)
        || picture
            && (plan.target.video_codec.as_deref() != Some("libx264")
                || params.video_crf.is_some()
                || !matches!(params.video_bitrate, Some(180..=80_000)))
    {
        return false;
    }
    // 1 kb/s = 125 bytes/s. Allow half a second for FFprobe rounding.
    let rate = params.video_bitrate.unwrap_or(0) + params.audio_bitrate.unwrap_or(0);
    let payload = u128::from(rate) * 125 * (2 * u128::from(duration) + 1);
    payload <= 2 * (u128::from(limit) * 94 / 100 - 65_536)
}

fn publish_conversion(mut pending: TempPath, desired: &Path, overwrite: bool) -> Result<String> {
    if overwrite {
        anyhow::ensure!(!desired.is_symlink(), "Destination de conversion invalide");
        pending.persist(desired).map_err(|err| err.error)?;
        return Ok(desired.display().to_string());
    }
    for index in 0..10000 {
        let candidate = crate::path_utils::numbered_path(desired, index);
        match pending.persist_noclobber(&candidate) {
            Ok(()) => return Ok(candidate.display().to_string()),
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => pending = err.path,
            Err(err) => return Err(err.error.into()),
        }
    }
    Err(anyhow!("Impossible de générer un nom de fichier unique"))
}

async fn encode_file(
    state: &AppState,
    job: &ConversionJob,
    ffmpeg_path: &Path,
    selection: &StreamSelection,
    notify: impl Fn(&ConversionJob),
) -> Result<()> {
    let job_id = &job.id;
    let plan: ConversionPlan =
        serde_json::from_str(&job.params_json).context("invalid conversion parameters")?;
    let source = Path::new(&job.source_path);
    if let Some(file) = &selection.dropped {
        anyhow::ensure!(file.intact(), "CONVERSION_CHANGED");
    }
    let desired = Path::new(&job.desired_path);
    anyhow::ensure!(
        source.is_file() && !source.is_symlink(),
        "Fichier source introuvable"
    );
    if desired.exists() {
        anyhow::ensure!(
            !desired.is_symlink() && source.canonicalize()? != desired.canonicalize()?,
            "Destination de conversion invalide"
        );
    }
    let dir = desired
        .parent()
        .ok_or_else(|| anyhow!("Chemin de sortie invalide"))?;
    tokio::fs::create_dir_all(dir)
        .await
        .context("Impossible de créer le dossier de sortie")?;
    let pending = tempfile::Builder::new()
        .prefix(".kava-convert-")
        .suffix(&format!(".{}", plan.target.container))
        .tempfile_in(dir)?
        .into_temp_path();

    // Confine x264's stats and mbtree files to an empty per-job directory.
    // Drop it on success, error and cancellation between either pass.
    let stats = plan
        .target
        .params
        .video_bitrate
        .map(|_| {
            tempfile::Builder::new()
                .prefix(".kava-pass-")
                .tempdir_in(dir)
        })
        .transpose()?;
    let passes = if stats.is_some() { 2 } else { 1 };
    for pass in 0..passes {
        if !state.conversion_running(job_id) {
            return Ok(());
        }
        let mut command = TokioCommand::new(ffmpeg_path);
        configure_background_tokio_command(&mut command);
        // -y applies only to the fresh staging file. Publish it on success.
        command
            .kill_on_drop(true)
            .args([
                "-y",
                "-hide_banner",
                "-nostdin",
                "-loglevel",
                "error",
                "-nostats",
                "-progress",
                "pipe:1",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
            ])
            .arg(source);
        if let Some(stats) = &stats {
            command
                .current_dir(stats.path())
                .arg("-pass:v:0")
                .arg((pass + 1).to_string())
                .args(["-passlogfile:v:0", "video"]);
        }
        build_conversion_command(&plan, selection, &mut command, &pending, pass + 1 < passes)?;
        run_pass(state, job, command, pass, passes, &notify).await?;
    }
    if !state.conversion_running(job_id) {
        return Ok(());
    }
    let meta = tokio::fs::symlink_metadata(&pending).await?;
    anyhow::ensure!(meta.is_file() && meta.len() > 0, "POSTPROCESSING_FAILED");
    if let Some(updated) = state.finish_conversion(job_id, meta.len(), || {
        publish_conversion(pending, desired, plan.out.overwrite)
    })? {
        notify(&updated);
    }
    Ok(())
}

async fn run_pass(
    state: &AppState,
    job: &ConversionJob,
    mut command: TokioCommand,
    pass: u8,
    passes: u8,
    notify: &impl Fn(&ConversionJob),
) -> Result<()> {
    let job_id = &job.id;
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    if !state.conversion_running(job_id) {
        return Ok(());
    }
    let mut child = command.spawn().context("Impossible de lancer FFmpeg")?;
    #[cfg(windows)]
    let _tree = crate::process::supervise(&child)?;

    let mut reader = BufReader::new(child.stdout.take().expect("piped stdout"));
    let mut stderr = child.stderr.take().expect("piped stderr");
    let errors = tokio::spawn(async move {
        let mut message = Vec::new();
        let _ = (&mut stderr).take(8192).read_to_end(&mut message).await;
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        String::from_utf8_lossy(&message).to_ascii_lowercase()
    });
    let mut check = tokio::time::interval(Duration::from_millis(200));
    check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut progress = FfmpegProgress::default();
    let mut line = Vec::new();
    let mut reading = true;
    let status = loop {
        anyhow::ensure!(line.len() < 8192, "Progression FFmpeg invalide");
        let mut chunk = (&mut reader).take((8192 - line.len()) as u64);
        tokio::select! {
            biased;
            _ = check.tick() => {
                if !state.conversion_running(job_id) {
                    let _ = child.kill().await;
                    return Ok(());
                }
            }
            read = chunk.read_until(b'\n', &mut line), if reading => {
                if read? == 0 { reading = false; continue; }
                if let Some((percent, eta)) = progress.push(&String::from_utf8_lossy(&line), job.duration_sec) {
                    let percent = (percent + f32::from(pass) * 100.) / f32::from(passes);
                    let eta = if pass + 1 < passes { None } else { eta };
                    if let Some(updated) = state.update_conversion_progress(job_id, percent, eta)? {
                        notify(&updated);
                    }
                }
                line.clear();
            }
            status = child.wait() => break status?,
        }
    };
    let errors = errors.await.unwrap_or_default();
    if !status.success() {
        if errors.contains("no space left") {
            return Err(anyhow!("DISK_FULL"));
        }
        if errors.contains("permission denied") {
            return Err(anyhow!("PERMISSION_DENIED"));
        }
        return Err(anyhow!("POSTPROCESSING_FAILED"));
    }
    Ok(())
}

fn build_conversion_command(
    plan: &ConversionPlan,
    selection: &StreamSelection,
    command: &mut TokioCommand,
    output: &Path,
    analysis_only: bool,
) -> Result<()> {
    if let Some(index) = selection.video {
        command.args(["-map", &format!("0:{index}")]);
    }
    if !analysis_only {
        for index in &selection.audio {
            command.args(["-map", &format!("0:{index}")]);
        }
    }
    if let Some(index) = selection.cover {
        command.args([
            "-map",
            &format!("0:{index}"),
            "-c:v:0",
            "copy",
            "-disposition:v:0",
            "attached_pic",
        ]);
    }
    if plan.options.remux.unwrap_or(false) {
        command.args(["-c:v", "copy", "-c:a", "copy"]);
    } else {
        if let Some(vcodec) = plan.target.video_codec.as_deref() {
            command
                .arg("-c:v")
                .arg(vcodec)
                .args(["-pix_fmt", "yuv420p"]);
            if vcodec == "libvpx-vp9" {
                command.args([
                    "-b:v",
                    "0",
                    "-row-mt",
                    "1",
                    "-threads:v",
                    "4",
                    "-cpu-used",
                    "2",
                ]);
            } else if let Some(preset) = plan.target.params.video_preset.as_deref() {
                command.arg("-preset").arg(preset);
            }
            if let Some(crf) = plan.target.params.video_crf {
                command.arg("-crf").arg(crf.to_string());
            }
            if let Some(bitrate) = plan.target.params.video_bitrate {
                command.arg("-b:v").arg(format!("{bitrate}k"));
            }
            // Keep the aspect ratio, avoid upscaling and make odd source
            // dimensions encodable using widely supported 4:2:0 formats.
            let filter = if let Some(height) = plan.target.params.max_height {
                format!("scale=-2:'min({height},max(2,trunc(ih/2)*2))'")
            } else {
                "pad=ceil(iw/2)*2:ceil(ih/2)*2".to_string()
            };
            command.args(["-vf", &filter]);
            if let Some(fps) = plan.target.params.fps {
                command.arg("-r").arg(fps.to_string());
            }
            if analysis_only {
                command.args([
                    "-an",
                    "-sn",
                    "-f",
                    "null",
                    if cfg!(windows) { "NUL" } else { "/dev/null" },
                ]);
                return Ok(());
            }
        } else if selection.cover.is_none() {
            command.arg("-vn");
        }

        if let Some(acodec) = plan.target.audio_codec.as_deref() {
            command.arg("-c:a").arg(acodec);
            if let Some(bitrate) = plan
                .target
                .params
                .audio_bitrate
                .filter(|_| !matches!(acodec, "flac" | "pcm_s16le"))
            {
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

    for (i, (index, codec)) in selection.subtitles.iter().enumerate() {
        command.args(["-map", &format!("0:{index}"), &format!("-c:s:{i}"), codec]);
    }
    if selection.subtitles.is_empty() {
        command.arg("-sn");
    }
    // FFmpeg infers a raw MPEG-4 stream for .m4v unless its muxer is explicit.
    if plan.target.container == "m4v" {
        command.args(["-f", "mp4"]);
    }
    if matches!(
        plan.target.container.as_str(),
        "mp4" | "m4v" | "m4a" | "mov"
    ) {
        command.args(["-movflags", "+faststart"]);
        // The automatic movie clock can overflow the QuickTime chapter
        // track with 44.1 kHz audio and mov_text. Preserve per-stream clocks.
        if plan.options.copy_chapters == Some(true) {
            command.args(["-movie_timescale", "1000"]);
        }
    }

    command.args([
        "-map_metadata",
        "0",
        "-map_chapters",
        if plan.options.copy_chapters.unwrap_or(false) {
            "0"
        } else {
            "-1"
        },
    ]);

    if plan.options.loudnorm.unwrap_or(false) {
        command.arg("-af").arg("loudnorm=I=-16:TP=-1.5:LRA=11");
    }

    command.arg(output);
    Ok(())
}

#[derive(Default)]
struct FfmpegProgress {
    seconds: Option<f64>,
    speed: Option<f64>,
}

impl FfmpegProgress {
    fn push(&mut self, line: &str, duration: Option<u64>) -> Option<(f32, Option<u64>)> {
        let (key, value) = line.trim().split_once('=')?;
        match key {
            "out_time_us" => {
                self.seconds = value
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .map(|n| n.max(0.0) / 1_000_000.0)
            }
            "speed" => {
                self.speed = value
                    .trim()
                    .trim_end_matches('x')
                    .parse::<f64>()
                    .ok()
                    .filter(|n| *n > 0.0 && n.is_finite())
            }
            "progress" => {
                let duration = duration?.max(1) as f64;
                let seconds = self.seconds?;
                let percent = (seconds / duration * 100.0).clamp(0.0, 99.9) as f32;
                let eta = self
                    .speed
                    .map(|speed| ((duration - seconds).max(0.0) / speed).ceil() as u64);
                return Some((percent, eta));
            }
            _ => (),
        }
        None
    }
}

#[cfg(test)]
mod roundtrip;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use std::fs;

    #[test]
    fn use_a_millisecond_movie_clock_only_when_copying_mov_chapters() -> Result<()> {
        for container in ["mp4", "m4v", "m4a", "mov", "mkv", "webm", "mp3"] {
            for copy in [true, false] {
                let plan = serde_json::from_value(serde_json::json!({
                    "sourcePath":"original.mkv", "target":{"container": container, "params":{}},
                    "options":{"copyChapters":copy}, "out":{"dir":"output","template":"result"}
                }))?;
                let mut command = TokioCommand::new("ffmpeg");
                build_conversion_command(
                    &plan,
                    &StreamSelection::default(),
                    &mut command,
                    Path::new("result"),
                    false,
                )?;
                let args: Vec<_> = command.as_std().get_args().collect();
                let clock = args.windows(2).find(|pair| pair[0] == "-movie_timescale");
                if copy && matches!(container, "mp4" | "m4v" | "m4a" | "mov") {
                    assert_eq!(clock.unwrap()[1], "1000");
                } else {
                    assert!(clock.is_none());
                }
            }
        }
        Ok(())
    }

    #[test]
    fn ffmpeg_progress_handles_units_and_never_announces_a_finished_file() {
        let mut value = FfmpegProgress::default();
        assert_eq!(value.push("out_time_us=1500000", Some(6)), None);
        value.push("speed= 1.5x", Some(6));
        assert_eq!(
            value.push("progress=continue", Some(6)),
            Some((25.0, Some(3)))
        );
        value.push("speed=NaN", Some(6));
        value.push("out_time_us=6100000", Some(6));
        assert_eq!(value.push("progress=end", Some(6)), Some((99.9, None)));
    }

    fn create_job(
        state: &AppState,
        source: &Path,
        output: &Path,
        overwrite: bool,
    ) -> Result<ConversionJob> {
        let params = serde_json::json!({
            "sourcePath":source,
            "target":{"container":"mp3","acodec":"libmp3lame","params":{"audioBitrate":192}},
            "out":{"dir":output.parent(),"template":"song.mp3","overwrite":overwrite}
        });
        let id = uuid::Uuid::new_v4().to_string();
        let mut job = ConversionJob::new(
            id.clone(),
            source.display().to_string(),
            output.display().to_string(),
            params.to_string(),
            "audio".into(),
            "mp3".into(),
            overwrite,
        );
        job.duration_sec = Some(2);
        state.enqueue_conversion(job)?;
        Ok(state
            .update_conversion_status(&id, ConversionStatus::Running)?
            .unwrap())
    }

    #[tokio::test]
    #[ignore = "needs ffmpeg and ffprobe"]
    async fn real_conversion_preserves_original_and_cleans_staging_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = AppState::from_database(Database::memory()?);
        let source = dir.path().join("sound.wav");
        let output = dir.path().join("song.mp3");
        fs::write(&output, b"existing")?;
        let status = TokioCommand::new("ffmpeg")
            .args(["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=2"])
            .arg(&source)
            .status()
            .await?;
        assert!(status.success());
        let job = create_job(&state, &source, &output, false)?;
        let selection = StreamSelection {
            audio: vec![0],
            ..Default::default()
        };
        encode_file(&state, &job, Path::new("ffmpeg"), &selection, |_| ()).await?;
        let done = &state.conversions_snapshot()[0];
        assert!(matches!(done.status, ConversionStatus::Done));
        assert_eq!(done.progress, 100.0);
        assert_eq!(fs::read(&output)?, b"existing");
        let path = dir.path().join("song (1).mp3");
        let probe = TokioCommand::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "csv=p=0",
            ])
            .arg(&path)
            .output()
            .await?;
        assert!(probe.status.success());
        assert_eq!(String::from_utf8_lossy(&probe.stdout).trim(), "mp3");
        assert_eq!(done.size_bytes, Some(fs::metadata(&path)?.len()));
        // Failed encoding with overwrite explicitly requested still preserves the original.
        fs::write(&source, b"invalid")?;
        let bad = create_job(&state, &source, &output, true)?;
        assert!(
            encode_file(&state, &bad, Path::new("ffmpeg"), &selection, |_| ())
                .await
                .is_err()
        );
        assert_eq!(fs::read(&output)?, b"existing");
        assert_eq!(fs::read_dir(dir.path())?.count(), 3);
        Ok(())
    }
}
