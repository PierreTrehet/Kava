//! Generate a short, muted WebM in memory, only after clicking Preview.
//! The extractor's temporary URL and the original media never reach Chrome.
use super::Track;
use crate::media::{self, BinaryKind};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use url::Url;

const INPUT: usize = 6 * 1024 * 1024;
const OUTPUT: usize = 512 * 1024;

fn choose(page: &Value, track: &Track) -> Option<Url> {
    if page["has_drm"] == true
        || page["is_live"] == true
        || (track.part.is_some()
            && !track.id.is_empty()
            && page["id"].as_str() != Some(track.id.as_str()))
    {
        return None;
    }
    page["formats"]
        .as_array()
        .into_iter()
        .flatten()
        .chain([page])
        .filter(|f| {
            f["has_drm"] != true
                && f["vcodec"] != "none"
                && !f["protocol"]
                    .as_str()
                    .is_some_and(|p| p.contains("dash") || p.contains("m3u8"))
        })
        .filter_map(|f| {
            let url = Url::parse(f["url"].as_str()?).ok()?;
            let authorized = matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
                && matches!(f["ext"].as_str(), Some("mp4" | "webm" | "mov" | "m4v"));
            authorized.then_some((f["height"].as_u64().unwrap_or(1080).abs_diff(360), url))
        })
        .min_by_key(|(score, _)| *score)
        .map(|(_, url)| url)
}

async fn prefix(url: Url) -> Option<Vec<u8>> {
    // public_client validates and pins the destination. No redirects,
    // authentication headers, browser cookies or playlists.
    let mut response = crate::online::public_client(&url)
        .await
        .ok()?
        .get(url)
        .header("range", format!("bytes=0-{}", INPUT - 1))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?;
    if !matches!(
        mime,
        "video/mp4" | "video/webm" | "video/quicktime" | "application/octet-stream"
    ) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        bytes.extend_from_slice(&chunk[..chunk.len().min(INPUT - bytes.len())]);
        if bytes.len() == INPUT {
            break;
        }
    }
    if !(bytes.get(4..8) == Some(b"ftyp") || bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])) {
        return None;
    }
    Some(bytes)
}

async fn encode(exe: &Path, bytes: Vec<u8>) -> Option<Vec<u8>> {
    let mut command = tokio::process::Command::new(exe);
    crate::process::configure_background_tokio_command(&mut command);
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "pipe",
            "-threads",
            "2",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map_metadata",
            "-1",
            "-an",
            "-sn",
            "-dn",
            "-t",
            "4",
            "-vf",
            "fps=10,scale=320:240:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-c:v",
            "libvpx",
            "-threads",
            "2",
            "-deadline",
            "realtime",
            "-cpu-used",
            "6",
            "-b:v",
            "240k",
            "-pix_fmt",
            "yuv420p",
            "-fs",
            "450000",
            "-f",
            "webm",
            "pipe:1",
        ])
        .spawn()
        .ok()?;
    #[cfg(windows)]
    let _guard = crate::process::supervise(&child).ok()?;
    let mut stdin = child.stdin.take()?;
    let mut stream = child.stdout.take()?.take(OUTPUT as u64 + 1);
    let mut output = Vec::new();
    let send = async move {
        let _ = stdin.write_all(&bytes).await;
        drop(stdin);
    };
    let (_, read) = tokio::join!(send, stream.read_to_end(&mut output));
    read.ok()?;
    if output.len() > OUTPUT
        || !output.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        || !child.wait().await.ok()?.success()
    {
        return None;
    }
    Some(output)
}

pub(super) async fn audition(app: &tauri::AppHandle, track: &Track) -> Option<String> {
    if !track.video {
        return None;
    }
    let ffmpeg = media::binary_path(app, BinaryKind::Ffmpeg)?;
    let data = if media::html5::is_key(&track.id) {
        media::html5::playback(app, &track.url, &track.id)
            .await
            .ok()?
    } else {
        media::analyze_stream(app, &track.url, track.selection.as_deref())
            .await
            .ok()?
    };
    let url = choose(&data, track)?;
    let bytes = tokio::time::timeout(Duration::from_secs(12), prefix(url))
        .await
        .ok()??;
    let clip = tokio::time::timeout(Duration::from_secs(12), encode(&ffmpeg, bytes))
        .await
        .ok()??;
    Some(format!("data:video/webm;base64,{}", STANDARD.encode(clip)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preview_requires_the_exact_unprotected_video() {
        let track = crate::chrome::tests::sample_track();
        let mut data = json!({"id":"123","formats":[
            {"url":"https://src.example/audio.mp4","ext":"mp4","vcodec":"none"},
            {"url":"https://src.example/locked.mp4","ext":"mp4","has_drm":true},
            {"url":"https://src.example/clip.mp4","height":360,"ext":"mp4"}
        ]});
        assert_eq!(choose(&data, &track).unwrap().path(), "/clip.mp4");
        data["id"] = json!("456");
        assert!(choose(&data, &track).is_none());
        data["id"] = json!("123");
        data["is_live"] = json!(true);
        assert!(choose(&data, &track).is_none());
        data["is_live"] = json!(false);
        data["has_drm"] = json!(true);
        assert!(choose(&data, &track).is_none());
    }

    #[tokio::test]
    #[cfg(windows)]
    async fn local_preview_output_has_no_audio_or_private_metadata() {
        let root =
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/bin/win-x64");
        let ffmpeg = root.join("ffmpeg.exe");
        if !ffmpeg.is_file() {
            return;
        }
        let mut command = std::process::Command::new(&ffmpeg);
        command.args([
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=15",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440",
            "-t",
            "1.0",
            "-metadata",
            "comment=private",
            "-c:v",
            "libvpx",
            "-deadline",
            "realtime",
            "-c:a",
            "libvorbis",
            "-f",
            "webm",
            "pipe:1",
        ]);
        let bytes = crate::process::bounded_output(command, 15, INPUT)
            .await
            .unwrap()
            .stdout;
        let clip = encode(&ffmpeg, bytes).await.unwrap();
        assert!(!clip.windows(7).any(|v| v == b"private"));
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("preview.webm");
        std::fs::write(&path, clip).unwrap();
        let result = media::probe_file(&root.join("ffprobe.exe"), &path)
            .await
            .unwrap();
        assert_eq!(result.meta.streams.len(), 1);
        assert_eq!(result.meta.streams[0].kind, "video");
    }
}
