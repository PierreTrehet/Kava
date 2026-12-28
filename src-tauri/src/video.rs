//! Local video playback. Compatible files go directly to WebView2. When
//! needed, FFmpeg produces fragmented MP4 on a pipe, paced by the consumer.
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use anyhow::{ensure, Context, Result};
use serde::Serialize;
use tauri::{AppHandle, State};
use tokio::{
    io::AsyncReadExt,
    process::{Child, ChildStdout, Command},
    sync::Mutex,
};
use uuid::Uuid;

use crate::{
    commands::allow_local_path,
    media::{self, BinaryKind, ProbeStream},
    path_utils::normalize_path,
    process::{bounded_output, configure_background_tokio_command},
    state::AppState,
};

fn local_video(app: &AppHandle, state: &AppState, path: &str) -> Result<PathBuf, String> {
    let checked = crate::dropped::playback_path(app, state, Path::new(path))?;
    if !checked
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|s| media::VIDEO_EXTENSIONS.contains(&s.to_ascii_lowercase().as_str()))
    {
        return Err("Vidéo introuvable".into());
    }
    Ok(checked)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    path: String,
    duration_sec: Option<u64>,
    streams: Vec<ProbeStream>,
    chapters: Vec<media::Chapter>,
    gain: media::ReplayGain,
}

#[tauri::command]
pub async fn video_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<VideoInfo, String> {
    let file = local_video(&app, &state, &path)?;
    let path = normalize_path(&file);
    allow_local_path(&app, &path);
    // A missing probe should not prevent playback of a natively supported file.
    let info = media::prepare_conversion(&app, &file)
        .await
        .ok()
        .map(|p| p.meta);
    Ok(VideoInfo {
        path,
        duration_sec: info.as_ref().and_then(|meta| meta.duration_sec),
        chapters: info
            .as_ref()
            .map(|meta| meta.chapters.clone())
            .unwrap_or_default(),
        gain: info
            .as_ref()
            .map(|meta| meta.gain.clone())
            .unwrap_or_default(),
        streams: info.map(|meta| meta.streams).unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn video_captions(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    track: u32,
) -> Result<String, String> {
    let file = local_video(&app, &state, &path)?;
    let ffmpeg = media::binary_path(&app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    extract_captions(&ffmpeg, &file, track)
        .await
        .map_err(|e| e.to_string())
}

async fn extract_captions(binary: &Path, file: &Path, track: u32) -> Result<String> {
    ensure!(track < 128, "Invalid caption track");
    let mut cmd = std::process::Command::new(binary);
    cmd.args([
        "-v",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
    ])
    .arg(file)
    .arg("-map")
    .arg(format!("0:s:{track}"))
    .args(["-f", "webvtt", "pipe:1"]);
    let output = bounded_output(cmd, 30, 4 * 1024 * 1024).await?;
    ensure!(
        output.status.success() && output.stdout.starts_with(b"WEBVTT"),
        "Captions unavailable"
    );
    Ok(String::from_utf8(output.stdout)?)
}

struct Pipe {
    process: Child,
    output: ChildStdout,
    #[cfg(windows)]
    _tree: crate::process::JobHandle,
}

impl Pipe {
    fn open(binary: &Path, file: &Path, start: f64, audio: u32) -> Result<Self> {
        ensure!(
            start.is_finite() && (0.0..=31_536_000.0).contains(&start) && audio < 128,
            "Invalid playback selection"
        );
        let mut cmd = Command::new(binary);
        configure_background_tokio_command(&mut cmd);
        cmd.kill_on_drop(true).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
            .args(["-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file,pipe",
                "-threads", "2", "-ss"]).arg(format!("{start:.3}")).arg("-i").arg(file)
            .args(["-map", "0:V:0", "-map"]).arg(format!("0:a:{audio}?"))
            .args(["-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
                "-vf", "scale=w='min(iw,1920)':h='min(ih,1080)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                "-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-tune", "zerolatency",
                "-pix_fmt", "yuv420p", "-profile:v", "high", "-crf", "21", "-maxrate", "8M", "-bufsize", "16M",
                "-force_key_frames", "expr:gte(t,n_forced*2)", "-c:a", "aac", "-b:a", "192k", "-ac", "2",
                "-f", "mp4", "-movflags", "+empty_moov+default_base_moof+frag_keyframe",
                "-frag_duration", "1000000", "-flush_packets", "1", "pipe:1"]);
        let mut process = cmd.spawn()?;
        #[cfg(windows)]
        let _tree = crate::process::supervise(&process)?;
        let output = process.stdout.take().context("No video stream")?;
        Ok(Self {
            process,
            output,
            #[cfg(windows)]
            _tree,
        })
    }

    // Batch small pipe reads. Only one bounded response is in flight at a
    // time. When paused, a full OS pipe naturally throttles FFmpeg.
    async fn next(&mut self) -> Result<Vec<u8>> {
        const CHUNK: usize = 256 * 1024;
        let mut bytes = Vec::with_capacity(CHUNK);
        if self.output.read_buf(&mut bytes).await? == 0 {
            ensure!(
                self.process.wait().await?.success(),
                "Video adaptation failed"
            );
            return Ok(bytes);
        }
        let collect = async {
            while bytes.len() < CHUNK {
                if self.output.read_buf(&mut bytes).await? == 0 {
                    break;
                }
            }
            Ok::<_, std::io::Error>(())
        };
        if let Ok(r) = tokio::time::timeout(Duration::from_millis(24), collect).await {
            r?;
        }
        Ok(bytes)
    }
}

struct Active {
    id: String,
    pipe: Arc<Mutex<Pipe>>,
    cancel: tokio::sync::watch::Sender<bool>,
}

#[derive(Default)]
pub struct VideoSession(parking_lot::Mutex<Option<Active>>);

impl VideoSession {
    fn start(&self, pipe: Pipe) -> String {
        let id = Uuid::new_v4().to_string();
        let (cancel, _) = tokio::sync::watch::channel(false);
        let mut session = self.0.lock();
        if let Some(old) = session.take() {
            let _ = old.cancel.send(true);
        }
        *session = Some(Active {
            id: id.clone(),
            pipe: Arc::new(Mutex::new(pipe)),
            cancel,
        });
        id
    }

    fn close(&self, id: &str) {
        let mut session = self.0.lock();
        if session.as_ref().is_some_and(|active| active.id == id) {
            if let Some(old) = session.take() {
                let _ = old.cancel.send(true);
            }
        }
    }

    async fn read(&self, id: &str) -> Result<Vec<u8>> {
        let (pipe, mut cancel) = {
            let session = self.0.lock();
            let active = session
                .as_ref()
                .filter(|session| session.id == id)
                .context("Video session closed")?;
            (active.pipe.clone(), active.cancel.subscribe())
        };
        let mut guard = pipe.try_lock().context("Reader already active")?;
        let result = tokio::select! {
            _ = cancel.changed() => anyhow::bail!("Video session closed"),
            result = tokio::time::timeout(Duration::from_secs(30), guard.next()) =>
                result.context("Video timeout").and_then(|r| r)
        };
        if !matches!(&result, Ok(bytes) if !bytes.is_empty()) {
            self.close(id);
        }
        result
    }
}

#[tauri::command]
pub async fn video_stream_open(
    app: AppHandle,
    state: State<'_, AppState>,
    session: State<'_, VideoSession>,
    path: String,
    start: f64,
    audio: u32,
) -> Result<String, String> {
    let file = local_video(&app, &state, &path)?;
    let ffmpeg = media::binary_path(&app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    let pipe = Pipe::open(&ffmpeg, &file, start, audio).map_err(|err| err.to_string())?;
    Ok(session.start(pipe))
}

#[tauri::command]
pub async fn video_stream_next(
    session: State<'_, VideoSession>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    session
        .read(&id)
        .await
        .map(tauri::ipc::Response::new)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn video_stream_close(session: State<'_, VideoSession>, id: String) {
    session.close(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_playback_selection_never_spawns_a_child() {
        let invalid = Path::new("ffmpeg");
        for (start, audio) in [(f64::NAN, 0), (-1.0, 0), (0.0, 201)] {
            assert!(Pipe::open(invalid, invalid, start, audio).is_err());
        }
    }

    // Every advertised video extension must have a playback path, even when
    // the WebView has no native demuxer for it. Include a silent video too.
    #[tokio::test]
    #[ignore = "requires FFmpeg with the video encoders used for the fixtures"]
    async fn posters_and_compatibility_stream_for_all_video_extensions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let ffmpeg = Path::new("ffmpeg");
        for &ext in media::VIDEO_EXTENSIONS {
            let source = dir.path().join(format!("Été sur la côte.{ext}"));
            let (video, audio) = match ext {
                "avi" | "mkv" => ("mpeg4", "mp3"),
                "wmv" => ("wmv2", "wmav2"),
                "flv" => ("flv", "mp3"),
                "mpg" | "mpeg" | "ts" => ("mpeg2video", "mp2"),
                "webm" => ("libvpx-vp9", "libopus"),
                "ogv" => ("libtheora", "libvorbis"),
                "mov" => ("libx264", "pcm_s16le"),
                _ => ("libx264", "aac"),
            };
            let mut cmd = Command::new(ffmpeg);
            cmd.args([
                "-v",
                "error",
                "-nostdin",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=144x256:duration=0.8:rate=25",
            ]);
            if ext != "m4v" {
                cmd.args(["-f", "lavfi", "-i", "sine=duration=0.8", "-c:a", audio]);
            }
            let status = cmd
                .args(["-c:v", video, "-threads", "1"])
                .arg(&source)
                .status()
                .await?;
            ensure!(status.success(), "cannot generate {ext}");
            let preview = crate::artwork::preview(ffmpeg, &source, true).await;
            ensure!(preview.is_some(), "no thumbnail for {ext}");
            let mut pipe = Pipe::open(ffmpeg, &source, 0., 0)?;
            let mut out = Vec::<u8>::new();
            loop {
                let data = tokio::time::timeout(Duration::from_secs(5), pipe.next()).await??;
                if data.is_empty() {
                    break;
                }
                out.extend(&data);
                ensure!(out.len() < 1_000_000, "unexpected amount of data for {ext}");
            }
            let output = dir.path().join("result.mp4");
            std::fs::write(&output, out)?;
            let result = Command::new("ffprobe")
                .args(["-v", "error", "-show_streams", "-of", "json"])
                .arg(&output)
                .output()
                .await?;
            let probe: serde_json::Value = serde_json::from_slice(&result.stdout)?;
            let streams = probe["streams"].as_array().context("no output streams")?;
            assert_eq!(streams[0]["width"], 144, "{ext}");
            assert_eq!(streams[0]["height"], 256, "{ext}");
            assert_eq!(streams[0]["codec_name"], "h264", "{ext}");
            if ext == "m4v" {
                assert_eq!(streams.len(), 1);
            } else {
                assert_eq!(streams[1]["codec_name"], "aac", "{ext}");
            }
            println!("compatibility {ext} picture and playback OK");
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "needs ffmpeg and ffprobe"]
    async fn real_vertical_mkv_captions_stream_and_seek() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("portrait.mkv");
        let captions = temp.path().join("demo.srt");
        std::fs::write(&captions, "1\n00:00:00,100 --> 00:00:02,000\nAloha\n\n")?;
        let ffmpeg = Path::new("ffmpeg");
        let status = Command::new(ffmpeg)
            .args([
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=270x480:duration=4:rate=24",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=mono:duration=4",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=4",
                "-i",
            ])
            .arg(&captions)
            .args([
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-map",
                "2:a:0",
                "-map",
                "3:s:0",
                "-metadata:s:a:0",
                "title=Silence",
                "-metadata:s:a:1",
                "title=Piste 2",
                "-c:v",
                "mpeg4",
                "-c:a",
                "flac",
                "-c:s",
                "srt",
            ])
            .arg(&source)
            .status()
            .await?;
        assert!(status.success());
        let subs = extract_captions(ffmpeg, &source, 0).await?;
        assert!(subs.contains("Aloha"));
        let session = VideoSession::default();
        let old = session.start(Pipe::open(ffmpeg, &source, 0.0, 0)?);
        let id = session.start(Pipe::open(ffmpeg, &source, 1.0, 1)?);
        assert!(session.read(&old).await.is_err());
        session.close(&old);
        let mut bytes = Vec::new();
        loop {
            let chunk = session.read(&id).await?;
            assert!(chunk.len() <= 256 * 1024);
            if chunk.is_empty() {
                break;
            }
            bytes.extend(chunk);
        }
        assert!(session.0.lock().is_none());
        assert!(bytes.windows(4).any(|slice| slice == b"moof"));
        let processed = temp.path().join("stream.mp4");
        std::fs::write(&processed, bytes)?;
        let result = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
            ])
            .arg(&processed)
            .output()
            .await?;
        let probe: serde_json::Value = serde_json::from_slice(&result.stdout)?;
        assert_eq!(probe["streams"][0]["codec_name"], "h264");
        assert_eq!(probe["streams"][0]["width"], 270);
        assert_eq!(probe["streams"][0]["height"], 480);
        assert_eq!(probe["streams"][1]["codec_name"], "aac");
        assert_eq!(probe["streams"].as_array().unwrap().len(), 2);
        // The first audio track is silent. Decode the actual AAC output to
        // check that the selected second track reached the playback pipe.
        let decoded = Command::new(ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&processed)
            .args([
                "-map", "0:a", "-t", "1", "-ac", "1", "-ar", "8000", "-f", "s16le", "-",
            ])
            .output()
            .await?;
        assert!(decoded.status.success());
        let samples = decoded
            .stdout
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(i16::from_le_bytes)
            .skip(2000)
            .take(4000)
            .collect::<Vec<_>>();
        let crossings = samples.windows(2).filter(|p| p[0] < 0 && p[1] >= 0).count();
        assert!(
            (430..=450).contains(&crossings),
            "expected 880 Hz, got {crossings} positive zero crossings in 0.5s"
        );
        let seconds: f64 = probe["format"]["duration"].as_str().unwrap().parse()?;
        assert!((2.9..3.3).contains(&seconds));
        let status = Command::new(ffmpeg)
            .args(["-xerror", "-v", "error", "-i"])
            .arg(&processed)
            .args(["-f", "null", "-"])
            .status()
            .await?;
        assert!(status.success());
        Ok(())
    }
}
