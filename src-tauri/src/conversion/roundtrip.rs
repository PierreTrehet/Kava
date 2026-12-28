//! End-to-end conversions. All writes go to an isolated temporary folder.
use super::*;
use crate::db::Database;
use crate::media::{ConversionPreparation, ConversionSuggestion};
use serde_json::json;
use std::fs;

async fn probe(path: &Path) -> Result<ConversionPreparation> {
    media::probe_file(Path::new("ffprobe"), path).await
}

async fn generate(source: &Path, args: &[&str]) -> Result<()> {
    let output = TokioCommand::new("ffmpeg")
        .args(["-hide_banner", "-v", "error", "-nostdin"])
        .args(args)
        .arg(source)
        .output()
        .await?;
    anyhow::ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

fn plan_for(
    path: &Path,
    destination: &Path,
    choice: &ConversionSuggestion,
) -> Result<ConversionPlan> {
    let copy = choice.mode == "remux";
    let mut params = json!({});
    if choice.kind == "video" && !copy {
        params = json!({"videoCrf":22,"maxHeight":144,"fps":24});
        if choice.container != "webm" {
            params["videoPreset"] = json!("fast");
        }
    } else if matches!(choice.container.as_str(), "mp3" | "m4a" | "opus") {
        params = json!({"audioBitrate":160});
    }
    Ok(serde_json::from_value(json!({
        "sourcePath":path,
        "target":{"container":choice.container, "vcodec":choice.video_codec, "acodec":choice.audio_codec,"params":params},
        "options":{"remux":copy,"copySubs":choice.supports_subtitles,"copyChapters":choice.supports_chapters},
        "out":{"dir":destination,"template":"%(title)s.%(ext)s"}
    }))?)
}

async fn run(
    name: &str,
    plan: &ConversionPlan,
    source: &ConversionPreparation,
    dest: &Path,
) -> Result<ConversionPreparation> {
    let streams = validate_plan(plan, source).map_err(anyhow::Error::msg)?;
    let state = AppState::from_database(Database::memory()?);
    let filename = dest.join(format!("{name}.{}", plan.target.container));
    let mut job = ConversionJob::new(
        name.into(),
        plan.source_path.clone(),
        filename.display().to_string(),
        serde_json::to_string(plan)?,
        source.meta.kind.clone(),
        plan.target.container.clone(),
        false,
    );
    job.duration_sec = source.meta.duration_sec;
    state.enqueue_conversion(job)?;
    let job = state
        .update_conversion_status(name, ConversionStatus::Running)?
        .unwrap();

    encode_file(&state, &job, Path::new("ffmpeg"), &streams, |_| ())
        .await
        .with_context(|| format!("encode {name}"))?;
    let final_job = state.conversions_snapshot().remove(0);
    assert!(matches!(final_job.status, ConversionStatus::Done));
    assert_eq!(final_job.output_path.as_deref(), filename.to_str());
    let result = probe(&filename).await?;
    let codecs = result
        .meta
        .streams
        .iter()
        .filter_map(|s| s.codec.as_deref())
        .collect::<Vec<_>>();
    println!(
        "{name}: {codecs:?}, {} chapters, {} bytes",
        result.meta.chapter_count,
        fs::metadata(&filename)?.len()
    );
    Ok(result)
}

#[tokio::test]
#[ignore = "requires FFmpeg with libx264, AAC and FFprobe"]
async fn mp4_preserves_the_quicktime_track_as_well_as_the_chapter_names() -> Result<()> {
    // 25 fps, 44.1 kHz and a subtitle stream can give an automatic MP4
    // timebase of 1/441000000. Even a 6.5 s chapter then exceeds i32 ticks.
    let dir = tempfile::tempdir()?;
    let base = dir.path();
    let src = base.join("chapters.mkv");
    let sub = base.join("caption.srt");
    let chapters = base.join("markers.txt");
    fs::write(&sub, "1\n00:00:02,100 --> 00:00:07,100\nEssai\n\n")?;
    fs::write(
        &chapters,
        concat!(
            ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6500\ntitle=Début\n",
            "[CHAPTER]\nTIMEBASE=1/1000\nSTART=6500\nEND=16500\ntitle=Suite\n"
        ),
    )?;
    generate(
        &src,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=25:duration=16.5",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=stereo:d=16.5",
            "-i",
            sub.to_str().unwrap(),
            "-f",
            "ffmetadata",
            "-i",
            chapters.to_str().unwrap(),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:s",
            "-map_chapters",
            "3",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-c:s",
            "srt",
        ],
    )
    .await?;
    let info = probe(&src).await?;
    let mp4 = info
        .suggestions
        .iter()
        .find(|s| s.id == "video_mp4_h264")
        .unwrap();
    let mut plan = plan_for(&src, base, mp4)?;
    plan.target.params.fps = Some(25);
    let actual = run("chapters-ready", &plan, &info, base).await?;
    // FFprobe may still report two chapters via the alternative chpl atom
    // even if the QuickTime chapter track was completely dropped.
    assert_eq!(actual.meta.chapter_count, 2);
    let output = TokioCommand::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_tag_string:chapter=start_time,end_time",
            "-of",
            "json",
        ])
        .arg(base.join("chapters-ready.mp4"))
        .output()
        .await?;
    assert!(output.status.success());
    let result: serde_json::Value = serde_json::from_slice(&output.stdout)?;
    assert!(
        result["streams"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["codec_type"] == "data" && s["codec_tag_string"] == "text"),
        "missing QuickTime chapter track: {result}"
    );
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(result["chapters"][1]["start_time"], "6.500000");
    assert_eq!(result["chapters"][1]["end_time"], "16.500000");
    Ok(())
}

#[tokio::test]
#[ignore = "requires FFmpeg, FFprobe and the encoders offered by Kava"]
async fn all_profiles_preserve_requested_tracks_and_options() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let base = dir.path();
    let src = base.join("Séquence de test.mkv");
    let sub = base.join("caption.srt");
    let chapters = base.join("parts.txt");
    fs::write(
        &sub,
        "1\n00:00:00,000 --> 00:00:01,200\nSous-titre de test\n\n",
    )?;
    fs::write(&chapters,";FFMETADATA1\ntitle=Kava\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=700\ntitle=Intro\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=700\nEND=2000\ntitle=Fin\n")?;
    generate(
        &src,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=30:duration=2",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono:d=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:sample_rate=48000:duration=2",
            "-i",
            sub.to_str().unwrap(),
            "-i",
            chapters.to_str().unwrap(),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:a",
            "-map",
            "3:s",
            "-map_chapters",
            "4",
            "-map_metadata",
            "4",
            "-metadata:s:a:0",
            "language=eng",
            "-metadata:s:a:1",
            "language=fra",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-c:s",
            "srt",
        ],
    )
    .await?;
    let saved = fs::read(&src)?;
    let source = probe(&src).await?;
    assert_eq!(source.meta.chapter_count, 2);
    assert_eq!(source.suggestions.len(), 10);
    for choice in &source.suggestions {
        let mut plan = plan_for(&src, base, choice)?;
        let video = choice.kind == "video";
        if !video {
            plan.options.audio_stream = Some(2);
            plan.options.loudnorm = Some(choice.container == "mp3");
        }
        let result = run(&choice.id, &plan, &source, base).await?;
        let actual = &result.meta;
        assert_eq!(actual.duration_sec, Some(2), "{}", choice.id);
        assert_eq!(actual.kind, choice.kind);
        assert_eq!(actual.container.as_ref(), Some(&choice.container));
        assert_eq!(actual.title.as_deref(), Some("Kava"));
        assert_eq!(
            actual.chapter_count,
            if choice.supports_chapters { 2 } else { 0 },
            "{}",
            choice.id
        );
        let audio = actual
            .streams
            .iter()
            .filter(|s| s.kind == "audio")
            .collect::<Vec<_>>();
        assert_eq!(audio.len(), if video { 2 } else { 1 });
        let codec = match choice.container.as_str() {
            "mp3" => "mp3",
            "opus" | "webm" => "opus",
            "flac" => "flac",
            "wav" => "pcm_s16le",
            _ => "aac",
        };
        assert!(audio.iter().all(|s| s.codec.as_deref() == Some(codec)));
        if video {
            let picture = actual.streams.iter().find(|s| s.kind == "video").unwrap();
            let copy = choice.mode == "remux";
            let dims = if copy { (320, 180) } else { (256, 144) };
            assert_eq!((picture.width.unwrap(), picture.height.unwrap()), dims);
            assert!((picture.fps.unwrap() - if copy { 30.0 } else { 24.0 }).abs() < 0.05);
            assert_eq!(
                picture.codec.as_deref(),
                Some(match (copy, choice.container.as_str()) {
                    (false, "mkv") => "hevc",
                    (_, "webm") => "vp9",
                    _ => "h264",
                })
            );
            let subs = actual
                .streams
                .iter()
                .find(|s| s.kind == "subtitle")
                .expect("subtitle kept");
            assert_eq!(
                subs.codec.as_deref(),
                Some(match choice.container.as_str() {
                    "mp4" => "mov_text",
                    "webm" => "webvtt",
                    _ => "subrip",
                })
            );
        } else {
            // Only the chosen second track contains a signal.
            let encoded = base.join(format!("{}.{}", choice.id, choice.container));
            let pcm = TokioCommand::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(encoded)
                .args(["-t", "0.4", "-vn", "-f", "s16le", "pipe:1"])
                .output()
                .await?;
            assert!(pcm.status.success() && pcm.stdout.iter().any(|b| *b != 0));
        }
    }
    let copy = source
        .suggestions
        .iter()
        .find(|s| s.mode == "remux")
        .unwrap();
    let mut bad = plan_for(&src, base, copy)?;
    bad.options.audio_stream = Some(3); // subtitle
    assert!(validate_plan(&bad, &source).is_err());
    bad.options.audio_stream = Some(2);
    bad.target.params.max_height = Some(720);
    assert!(validate_plan(&bad, &source).is_err());
    bad.target.params.max_height = None;
    bad.options.copy_subs = Some(false);
    bad.options.copy_chapters = Some(false);
    let fewer = run("one-track", &bad, &source, base).await?;
    assert_eq!(fewer.meta.chapter_count, 0);
    assert_eq!(fewer.meta.streams.len(), 2);
    assert_eq!(fs::read(&src)?, saved);
    Ok(())
}

#[tokio::test]
#[ignore = "public examples from npm run test:sources -- --keep and FFmpeg"]
async fn public_sources_convert_with_covers_and_orientation() -> Result<()> {
    let Some(samples) = std::env::var_os("KAVA_TEST_SOURCE_DIR").map(std::path::PathBuf::from)
    else {
        anyhow::bail!("provide KAVA_TEST_SOURCE_DIR with the public samples");
    };
    let dir = tempfile::tempdir()?;
    for (stem, ext, format) in [
        ("youtube", "mp4", "mp3"),
        ("x", "mp4", "m4a"),
        ("instagram", "mp4", "flac"),
        ("youtube-mp3", "mp3", "flac"),
        ("instagram", "mp4", "webm"),
        ("youtube-mp3", "mp3", "mp3"),
    ] {
        let path = samples.join(format!("{stem}.{ext}"));
        let before = fs::metadata(&path)?.len();
        let src = probe(&path).await?;
        let choice = src
            .suggestions
            .iter()
            .find(|s| s.container == format && s.mode == "encode")
            .unwrap();
        let mut plan = plan_for(&path, dir.path(), choice)?;
        if format == "webm" {
            plan.target.params.max_height = Some(360);
        }
        let result = run(stem, &plan, &src, dir.path()).await?;
        assert_eq!(result.meta.kind, choice.kind);
        let duration = result.meta.duration_sec.unwrap();
        assert!(duration.abs_diff(src.meta.duration_sec.unwrap()) <= 1);
        if format == "webm" {
            let picture = result
                .meta
                .streams
                .iter()
                .find(|s| s.kind == "video")
                .unwrap();
            assert!(picture.width.unwrap() < picture.height.unwrap());
            assert_eq!(picture.height, Some(360));
        } else {
            assert!(src.meta.cover_stream.is_some(), "cover missing on {stem}");
            assert!(result.meta.cover_stream.is_some(), "cover lost on {stem}");
        }
        assert_eq!(fs::metadata(&path)?.len(), before);
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires FFmpeg, FFprobe and libx264rgb"]
async fn silent_odd_source_is_even_and_stays_silent() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("odd.mkv");
    generate(
        &path,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=181x319:duration=1",
            "-c:v",
            "libx264rgb",
        ],
    )
    .await?;
    let src = probe(&path).await?;
    assert!(src
        .suggestions
        .iter()
        .all(|s| s.kind == "video" && s.audio_codec.is_none()));
    let mut plan = plan_for(&path, dir.path(), &src.suggestions[0])?;
    plan.target.params.max_height = None;
    plan.options.loudnorm = Some(true);
    assert!(validate_plan(&plan, &src).is_err());
    plan.options.loudnorm = Some(false);
    let result = run("silent", &plan, &src, dir.path()).await?;
    let picture = &result.meta.streams[0];
    assert_eq!((picture.width, picture.height), (Some(182), Some(320)));
    assert!(!result.meta.streams.iter().any(|s| s.kind == "audio"));
    Ok(())
}

#[tokio::test]
#[ignore = "requires FFmpeg, FFprobe and libx264"]
async fn bounded_batch_rechecks_fresh_duration_and_removes_two_pass_files() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("Démo originale.mp4");
    generate(
        &path,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=25:duration=12",
            "-f",
            "lavfi",
            "-i",
            "sine=duration=12",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
        ],
    )
    .await?;
    let source = probe(&path).await?;
    let saved = fs::read(&path)?;
    let config = json!({
        "sourcePath":path,
        "out":{"dir":dir.path(), "template":"phone.mp4"},
        "batch":{"id":uuid::Uuid::new_v4().to_string(),"estimatedBytes":770000,
            "profile":{"name":"Téléphone","format":"phone","height":720,"audioBitrate":128,"maxBytes":1000000}},
        "target":{"container":"mp4","vcodec":"libx264","acodec":"aac",
            "params":{"videoPreset":"fast","maxHeight":240,"videoBitrate":380,"audioBitrate":96}}
    });
    let parse = |value| serde_json::from_value::<ConversionPlan>(value).unwrap();
    for (field, value) in [
        ("/out/overwrite", json!(true)),
        ("/batch/profile/maxBytes", json!(150000)),
        ("/target/params/videoBitrate", json!(0)),
        ("/target/params/videoBitrate", json!(999999)),
        ("/target/params/videoBitrate", json!(null)),
        ("/batch/id", json!("not an identifier")),
    ] {
        let mut changed = config.clone();
        if field == "/out/overwrite" {
            changed["out"]["overwrite"] = value;
        } else {
            *changed.pointer_mut(field).unwrap() = value;
        }
        assert!(validate_plan(&parse(changed), &source).is_err(), "{field}");
    }
    let mut conflict = config.clone();
    conflict["target"]["params"]["videoCrf"] = json!(20);
    assert!(validate_plan(&parse(conflict), &source).is_err());
    let plan = parse(config);
    let mut longer = source.clone();
    longer.meta.duration_sec = Some(600);
    assert!(validate_plan(&plan, &longer).is_err());
    let result = run("phone", &plan, &source, dir.path()).await?;
    let actual = result.meta.size_bytes.unwrap();
    assert!((450000..=1000000).contains(&actual), "{actual} bytes");
    assert_eq!(result.meta.duration_sec, source.meta.duration_sec);
    assert_eq!(result.meta.streams[0].height, Some(240));
    assert_eq!(result.meta.streams[1].codec.as_deref(), Some("aac"));
    assert_eq!(fs::read(path)?, saved);
    assert_eq!(fs::read_dir(dir.path())?.count(), 2);
    Ok(())
}
