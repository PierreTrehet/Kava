//! This opt-in test uses the bundled tools and the real named-pipe transport.
//! The only audio output is a PCM file in a dedicated temporary directory.
use super::*;
use crate::process::configure_background_command;
use std::{
    fs,
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

struct Fixtures(PathBuf);

impl Drop for Fixtures {
    fn drop(&mut self) {
        for name in ["a.wav", "b.wav", "joined.wav"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

fn tool(name: &str, cwd: &Path) -> Command {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("resources/bin/win-x64")
        .join(name);
    let mut cmd = Command::new(file);
    configure_background_command(&mut cmd);
    cmd.current_dir(cwd);
    cmd
}

fn create_wavs() -> Fixtures {
    let path = std::env::temp_dir().join(format!("kava-pcm-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    let files = Fixtures(path);
    for (name, level) in [("a.wav", "volume=-8dB"), ("b.wav", "volume=8dB")] {
        let status = tool("ffmpeg.exe", &files.0)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=f=500:r=48000:d=2",
                "-af",
                level,
                "-ac",
                "2",
                name,
            ])
            .status()
            .unwrap();
        assert!(status.success());
    }
    files
}

fn capture(root: &Path, gain: f64, fade: f64) -> Result<Vec<f32>> {
    let mut cmd = tool("mpv.exe", root);
    cmd.args([
        "--ao=pcm",
        "--ao-pcm-file=joined.wav",
        "--audio-format=s16",
        "--audio-channels=stereo",
    ]);
    let mut mpv = MpvContext::launch(cmd, 100)?;
    let first = normalize_path(&root.join("a.wav"));
    let second = normalize_path(&root.join("b.wav"));
    mpv.load_media(&first, MediaKind::Audio, 0, gain)?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while mpv.property("duration")?.as_f64().unwrap_or_default() < 1.9 {
        ensure!(Instant::now() < deadline, "first track failed to open");
        thread::sleep(Duration::from_millis(10));
    }
    let plan = Plan {
        id: "one".into(),
        path: first,
        db: gain,
        continuous: true,
        next: None,
    };
    let next = Pending {
        from: "one".into(),
        id: "two".into(),
        path: second.clone(),
        shape: Shape::new(-gain, fade, 0., 0.)?,
    };
    assert!(mpv.plan(plan, Some(next))?);
    mpv.play()?;
    loop {
        let snap = mpv.snapshot(BackendKind::Mpv, 100);
        if snap.state == "ended" {
            assert_eq!(snap.path, second);
            assert_eq!(snap.joined.unwrap().id, "two");
            assert_eq!(snap.volume, 100);
            break;
        }
        ensure!(Instant::now() < deadline, "second track did not end");
        thread::sleep(Duration::from_millis(15));
    }
    let _ = mpv.send_simple(json!({"command":["quit"]}));
    while mpv.process.try_wait()?.is_none() {
        ensure!(
            Instant::now() < deadline,
            "mpv failed to finish its WAV file"
        );
        thread::sleep(Duration::from_millis(10));
    }
    let out = tool("ffmpeg.exe", root)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-i",
            "joined.wav",
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            "48000",
            "pipe:1",
        ])
        .output()?;
    assert!(out.status.success());
    fs::remove_file(root.join("joined.wav"))?;
    Ok(out
        .stdout
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
        .collect())
}

fn rms(pcm: &[f32]) -> f64 {
    let energy = pcm.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>();
    10.0 * (energy / pcm.len() as f64).log10()
}

#[test]
#[ignore = "Windows only, bundled FFmpeg and mpv, synthetic PCM sink"]
fn gain_gapless_and_fades_are_audible_in_the_actual_mpv_pcm() -> Result<()> {
    let files = create_wavs();
    let raw = capture(&files.0, 0., 0.)?;
    let even = capture(&files.0, 8., 0.)?;
    let fade = capture(&files.0, 8., 0.6)?;
    let contrast = |pcm: &[f32]| (rms(&pcm[12000..72000]) - rms(&pcm[120000..180000])).abs();
    println!(
        "mpv WAV frames {:?}, RMS difference {:.3} -> {:.3} dB, fade edges {:.2}/{:.2} dB",
        [raw.len(), even.len(), fade.len()],
        contrast(&raw),
        contrast(&even),
        rms(&fade[93600..96000]) - rms(&fade[24000..48000]),
        rms(&fade[96000..98400]) - rms(&fade[144000..168000])
    );
    for pcm in [&raw, &even, &fade] {
        assert_eq!(pcm.len(), 4 * 48_000);
    }
    assert!((contrast(&raw) - 16.).abs() < 0.1);
    assert!(contrast(&even) < 0.1);
    // In the middle of the joined, unfaded 500 Hz tone there is no inserted quiet block.
    for interval in even[91200..100800].chunks_exact(96) {
        assert!((rms(interval) - rms(&even[48000..49000])).abs() < 0.25);
    }
    assert!(rms(&fade[93600..96000]) < rms(&fade[24000..48000]) - 15.);
    assert!(rms(&fade[96000..98400]) < rms(&fade[144000..168000]) - 15.);
    Ok(())
}
