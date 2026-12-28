//! Local excerpts and on-demand speech recognition.
//! A single, cancellable worker owns temporary files until verification.
use crate::{
    intake::free_space,
    media::{self, BinaryKind},
    organizer, process,
    state::AppState,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use tokio::process::Command;

type Result<T> = std::result::Result<T, String>;
const CANCELLED: &str = "Traitement annulé.";
const INVALID: &str = "Document local ou destination invalide.";
const BAD_SPEECH: &str = "Aucune parole reconnue. Vérifiez la langue et la piste audio.";
const FAIL: &str = "Échec du traitement. Vérifiez les pistes et l’espace disponible.";
const INSTALL: &str =
    "Téléchargement incomplet ou non vérifié. Vérifiez votre connexion puis réessayez.";

#[derive(Default)]
pub struct Passages {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
}
struct Work<'a> {
    state: &'a Passages,
    token: String,
    cancel: Arc<AtomicBool>,
}
impl Passages {
    fn begin(&self, token: &str) -> Result<Work<'_>> {
        if token.is_empty()
            || token.len() > 80
            || !token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return Err(INVALID.into());
        }
        let mut active = self.active.lock();
        if active.is_some() {
            return Err("Un traitement est déjà en cours. Patientez un instant.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *active = Some((token.to_owned(), cancel.clone()));
        Ok(Work {
            state: self,
            cancel,
            token: token.to_owned(),
        })
    }
    fn cancel(&self, key: &str) {
        if let Some((token, stop)) = self.active.lock().as_ref() {
            if token == key {
                stop.store(true, Ordering::Release);
            }
        }
    }
}
impl Drop for Work<'_> {
    fn drop(&mut self) {
        *self.state.active.lock() = None;
    }
}
impl Work<'_> {
    fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }
    async fn cancelled(&self) {
        while self.check().is_ok() {
            tokio::time::sleep(Duration::from_millis(90)).await;
        }
    }
    fn stage(&self, app: &AppHandle, label: &str, done: u64, total: u64) {
        let _ = app.emit(
            "kava-passage",
            json!({"token":self.token,"label":label,"done":done,"total":total}),
        );
    }
    async fn run(&self, mut command: Command, timeout: u64) -> Result<()> {
        self.check()?;
        process::configure_background_tokio_command(&mut command);
        let mut child = command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| FAIL)?;
        #[cfg(windows)]
        let _tree = process::supervise(&child).map_err(|_| FAIL)?;
        let result = tokio::select! {
            _=self.cancelled()=>Err(CANCELLED),
            _=tokio::time::sleep(Duration::from_secs(timeout))=>Err("Délai de traitement dépassé."),
            exit=child.wait()=>if exit.is_ok_and(|s|s.success()){Ok(())}else{Err(FAIL)}
        };
        if let Err(e) = result {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(e.into());
        }
        self.check()
    }
}

fn checked_target(path: PathBuf, ext: &str) -> Result<PathBuf> {
    let target = crate::commands::safe_local_path(&path.to_string_lossy())?;
    if target.try_exists().unwrap_or(true) || target.is_symlink() {
        return Err("Choisissez un nouveau nom. Le fichier existant sera conservé.".into());
    }
    if !target
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
        || !target.parent().is_some_and(|p| p.is_dir())
        || !media::AUDIO_EXTENSIONS.contains(&ext) && !media::VIDEO_EXTENSIONS.contains(&ext)
    {
        return Err(format!("Choisissez un nouveau fichier au format {ext}."));
    }
    Ok(target)
}

fn excerpt_args(
    file: &Path,
    out: &Path,
    start: f64,
    end: f64,
    exact: bool,
    video: bool,
) -> Result<Vec<OsString>> {
    if file == out
        || !(0.0..=31_536_000.).contains(&start)
        || !(0.25..=31_536_000.).contains(&(end - start))
    {
        return Err("Bornes d’extrait invalides.".into());
    }
    let mut args: Vec<OsString> = [
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-ss",
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    args.extend([
        format!("{start:.3}").into(),
        "-i".into(),
        file.into(),
        "-t".into(),
        format!("{:.3}", end - start).into(),
    ]);
    let mut add = |values: &[&str]| args.extend(values.iter().map(OsString::from));
    if video {
        add(&["-map", "0:V:0", "-map", "0:a:0?"]);
    } else {
        add(&["-map", "0:a:0", "-vn"]);
    }
    add(&["-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn"]);
    if exact {
        if video {
            add(&[
                "-c:v",
                "libx264",
                "-vf",
                "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-pix_fmt",
                "yuv420p",
                "-crf",
                "20",
                "-preset",
                "veryfast",
                "-threads",
                "4",
            ]);
        }
        add(&["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]);
    } else {
        add(&["-c", "copy", "-avoid_negative_ts", "make_zero"]);
    }
    args.push(out.into());
    Ok(args)
}

async fn export_clip(
    app: &AppHandle,
    work: &Work<'_>,
    source: &Path,
    target: PathBuf,
    start: f64,
    end: f64,
    exact: bool,
    video: bool,
) -> Result<String> {
    let ext = output_type(source, video, exact)?;
    let target = checked_target(target, &ext)?;
    let parent = target.parent().ok_or(INVALID)?;
    if free_space(parent).is_some_and(|v| v < 8 * 1024 * 1024) {
        return Err("Espace insuffisant pour l’extrait.".into());
    }
    let bin = media::binary_path(app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    let output = tempfile::Builder::new()
        .prefix(".kava-passage-")
        .suffix(&format!(".{ext}"))
        .tempfile_in(parent)
        .map_err(|_| "Dossier non accessible en écriture.")?
        .into_temp_path();
    let args = excerpt_args(source, &output, start, end, exact, video)?;
    work.stage(
        app,
        if exact {
            "Réencodage de l’extrait…"
        } else {
            "Copie des pistes…"
        },
        0,
        0,
    );
    let mut cmd = Command::new(bin);
    cmd.args(args);
    work.run(cmd, 12 * 3600).await?;
    work.stage(app, "Vérification du nouveau fichier…", 0, 0);
    let probe = media::prepare_conversion(app, &output)
        .await
        .map_err(|_| FAIL)?
        .meta;
    if !probe
        .streams
        .iter()
        .any(|s| s.kind == if video { "video" } else { "audio" })
        || exact
            && probe
                .duration_sec
                .is_some_and(|v| (v as f64 - (end - start)).abs() > 1.1)
    {
        return Err("Extrait illisible ou incomplet. Aucun fichier créé.".into());
    }
    work.check()?;
    output
        .persist_noclobber(&target)
        .map_err(|_| "Ce nom n’est plus disponible. Choisissez un nouveau fichier.")?;
    Ok(target
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned())
}

fn output_type(file: &Path, video: bool, exact: bool) -> Result<String> {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !media::VIDEO_EXTENSIONS.contains(&ext.as_str())
        && !media::AUDIO_EXTENSIONS.contains(&ext.as_str())
    {
        return Err(INVALID.into());
    }
    Ok(if !exact {
        ext
    } else if video {
        "mp4".into()
    } else {
        "m4a".into()
    })
}

struct Asset {
    name: &'static str,
    url: &'static str,
    size: u64,
    sha: &'static str,
}
const MODEL: Asset = Asset {
    name: "ggml-base.bin",
    size: 147951465,
    sha: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true",
};
const CLI: Asset = Asset {
    name: "whisper-x64-b5907.zip",
    size: 9168428,
    sha: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
};
fn verified(file: &Path, spec: &Asset) -> bool {
    file.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == spec.size)
        && organizer::hash_file(file).is_ok_and(|actual| actual == spec.sha)
}
fn language(s: &str) -> bool {
    "auto fr en es pt de it nl ru ar zh ja ko hi pl tr sv uk he vi el da fi no ca ro hu cs th id bn ta ur fa sw ms cy eu gl is"
        .split_whitespace().any(|v|v==s)
}
fn tools() -> Result<PathBuf> {
    let folder = crate::db::resolve_data_dir()
        .map_err(|_| FAIL)?
        .join("speech-v1");
    if folder.is_symlink() {
        return Err(INVALID.into());
    }
    Ok(folder)
}
#[derive(Serialize)]
pub struct Status {
    ready: bool,
    free: Option<u64>,
    occupied: u64,
}
fn status() -> Result<Status> {
    let folder = tools()?;
    let ready = [&MODEL, &CLI]
        .iter()
        .all(|asset| verified(&folder.join(asset.name), asset));
    let occupied = [&MODEL, &CLI]
        .iter()
        .filter_map(|a| folder.join(a.name).symlink_metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum();
    Ok(Status {
        ready,
        free: free_space(&folder),
        occupied,
    })
}
#[tauri::command]
pub async fn passage_status() -> Result<Status> {
    tokio::task::spawn_blocking(status)
        .await
        .map_err(|_| FAIL)?
}
#[tauri::command]
pub fn passage_cancel(state: State<Passages>, token: String) {
    state.cancel(&token);
}

async fn install(app: &AppHandle, work: &Work<'_>) -> Result<()> {
    let folder = tools()?;
    fs::create_dir_all(&folder).map_err(|_| "Dossier des outils inaccessible.")?;
    if free_space(&folder).is_some_and(|n| n < CLI.size + MODEL.size + 8 * 1024 * 1024) {
        return Err("Espace insuffisant pour les outils.".into());
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(50))
        .timeout(Duration::from_secs(3600))
        .user_agent("Kava/0.5 local speech setup")
        .build()
        .map_err(|_| INSTALL)?;
    for (asset, label) in [
        (&CLI, "Moteur de transcription…"),
        (&MODEL, "Modèle de langue…"),
    ] {
        work.check()?;
        let path = folder.join(asset.name);
        let existing = path.clone();
        if tokio::task::spawn_blocking(move || verified(&existing, asset))
            .await
            .map_err(|_| INSTALL)?
        {
            continue;
        }
        work.stage(app, label, 0, asset.size);
        let mut response = tokio::select! {
            _=work.cancelled()=>return Err(CANCELLED.into()),
            r=client.get(asset.url).send()=>r.map_err(|_|INSTALL)?.error_for_status().map_err(|_|INSTALL)?,
        };
        if response.content_length().is_some_and(|v| v != asset.size) {
            return Err(INSTALL.into());
        }
        let mut tmp = NamedTempFile::new_in(&folder).map_err(|_| INSTALL)?;
        let mut total = 0;
        let mut last = Instant::now();
        loop {
            let chunk = tokio::select! {
                _=work.cancelled()=>return Err(CANCELLED.into()),
                r=response.chunk()=>r.map_err(|_|INSTALL)?,
            };
            let Some(chunk) = chunk else { break };
            total += chunk.len() as u64;
            if total > asset.size {
                return Err(INSTALL.into());
            }
            tmp.write_all(&chunk).map_err(|_| INSTALL)?;
            if last.elapsed() >= Duration::from_millis(220) {
                work.stage(app, label, total, asset.size);
                last = Instant::now();
            }
        }
        work.stage(
            app,
            "Vérification de l’empreinte locale…",
            total,
            asset.size,
        );
        tmp.as_file().sync_all().map_err(|_| INSTALL)?;
        let check = tmp.path().to_path_buf();
        if !tokio::task::spawn_blocking(move || verified(&check, asset))
            .await
            .map_err(|_| INSTALL)?
        {
            return Err(INSTALL.into());
        }
        work.check()?;
        tmp.persist(path).map_err(|_| INSTALL)?;
    }
    Ok(())
}

fn remove_tools() -> Result<()> {
    let folder = tools()?;
    for name in [CLI.name, MODEL.name] {
        let file = folder.join(name);
        if file.symlink_metadata().is_ok_and(|m| m.is_file()) {
            fs::remove_file(file).map_err(|_| "Un outil est encore occupé.")?;
        }
    }
    Ok(())
}

/// Always extract from the pinned zip to a fresh, private working directory.
/// Neither the webview nor a saved setting chooses an executable or a model.
fn executable(folder: &Path, workdir: &Path) -> Result<PathBuf> {
    use sha2::{Digest, Sha256};
    let archive = folder.join(CLI.name);
    if !archive
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == CLI.size)
    {
        return Err(INSTALL.into());
    }
    let bytes = fs::read(&archive).map_err(|_| INSTALL)?;
    let actual: String = Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if actual != CLI.sha {
        return Err(INSTALL.into());
    }
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| INSTALL)?;
    for i in 0..zip.len() {
        let mut item = zip.by_index(i).map_err(|_| INSTALL)?;
        let full = item.name().map_err(|_| INSTALL)?;
        let Some(name) = full.strip_prefix("Release/") else {
            continue;
        };
        if !matches!(
            name,
            "whisper-cli.exe" | "whisper.dll" | "ggml.dll" | "ggml-base.dll"
        ) && !(name.starts_with("ggml-cpu-") && name.ends_with(".dll"))
        {
            continue;
        }
        if !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
            || item.size() > 12 * 1024 * 1024
        {
            return Err(INSTALL.into());
        }
        let mut out = File::create_new(workdir.join(name)).map_err(|_| INSTALL)?;
        std::io::copy(&mut item, &mut out).map_err(|_| INSTALL)?;
    }
    let binary = workdir.join("whisper-cli.exe");
    if !binary.is_file() {
        return Err(INSTALL.into());
    }
    Ok(binary)
}

async fn transcribe(app: &AppHandle, work: &Work<'_>, file: &Path, lang: &str) -> Result<Value> {
    if !language(lang) {
        return Err("Choisissez une langue reconnue.".into());
    }
    work.stage(app, "Vérification locale du modèle…", 0, 0);
    let folder = tools()?;
    let model = folder.join(MODEL.name);
    let meta = media::prepare_conversion(app, file)
        .await
        .map_err(|_| FAIL)?
        .meta;
    if !meta.streams.iter().any(|s| s.kind == "audio") {
        return Err("Ce média ne contient aucune piste audio.".into());
    }
    let seconds = meta
        .duration_sec
        .filter(|v| *v > 0 && *v <= 36_000)
        .ok_or("Durée inconnue ou supérieure à dix heures. Choisissez un extrait.")?;
    let size = 64 * 1024 * 1024 + (seconds + 2) * 32000;
    if free_space(&folder).is_some_and(|n| n < size) {
        return Err("Espace insuffisant pour le son temporaire.".into());
    }
    let stage = tokio::task::spawn_blocking(move || -> Result<_> {
        if !verified(&model, &MODEL) {
            return Err(INSTALL.into());
        }
        let dir = tempfile::Builder::new()
            .prefix("work-")
            .tempdir_in(&folder)
            .map_err(|_| FAIL)?;
        let binary = executable(&folder, dir.path())?;
        Ok((dir, binary, model))
    })
    .await
    .map_err(|_| FAIL)??;
    let (dir, binary, model) = stage;
    let start = Instant::now();
    let ffmpeg = media::binary_path(app, BinaryKind::Ffmpeg).ok_or("FFMPEG_MISSING")?;
    work.stage(app, "Préparation du son temporaire…", 0, 0);
    let mut convert = Command::new(ffmpeg);
    convert
        .current_dir(dir.path())
        .args([
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(file)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            "-t",
            &(seconds + 2).to_string(),
            "voice.wav",
        ]);
    work.run(convert, seconds + 180).await?;
    work.stage(app, "Reconnaissance de la parole sur ce PC…", 0, 0);
    let mut recognize = Command::new(binary);
    recognize
        .current_dir(dir.path())
        .env_remove("GGML_BACKEND_PATH")
        .args([
            "-ng",
            "-t",
            "4",
            "-f",
            "voice.wav",
            "-l",
            lang,
            "-ovtt",
            "-of",
            "text",
            "-m",
        ])
        .arg(model);
    work.run(recognize, seconds * 10 + 180).await?;
    let dest = dir.path().join("text.vtt");
    if dest.metadata().map_err(|_| BAD_SPEECH)?.len() > 16 * 1024 * 1024 {
        return Err("Texte trop long. Choisissez un extrait.".into());
    }
    let vtt = fs::read_to_string(&dest).map_err(|_| BAD_SPEECH)?;
    if !vtt.starts_with("WEBVTT") || !vtt.contains("-->") {
        return Err(BAD_SPEECH.into());
    }
    work.check()?;
    Ok(json!({"vtt":vtt,"elapsed":start.elapsed().as_millis() as u64}))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Task {
    Install,
    Uninstall,
    Transcribe {
        id: String,
        language: String,
    },
    Clip {
        id: String,
        name: String,
        start: f64,
        end: f64,
        exact: bool,
    },
}

async fn destination(app: AppHandle, name: String, ext: String) -> Result<Option<PathBuf>> {
    let name = sanitize_filename::sanitize(name);
    #[cfg(debug_assertions)]
    if crate::isolated_ui_test() {
        let root = crate::db::resolve_data_dir()
            .map_err(|_| INVALID)?
            .join("test-exports");
        fs::create_dir_all(&root).map_err(|_| INVALID)?;
        return Ok(Some(root.join(name)));
    }
    tokio::task::spawn_blocking(move || {
        let Some(p) = app
            .dialog()
            .file()
            .add_filter("Extrait", &[&ext])
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        p.into_path().map(Some).map_err(|_| INVALID.to_owned())
    })
    .await
    .map_err(|_| FAIL)?
}

#[tauri::command]
pub async fn passage_work(
    app: AppHandle,
    worker: State<'_, Passages>,
    state: State<'_, AppState>,
    token: String,
    action: Task,
) -> Result<Value> {
    let job = worker.begin(&token)?;
    match action {
        Task::Install => install(&app, &job).await?,
        Task::Uninstall => remove_tools()?,
        Task::Transcribe { id, language } => {
            let file = organizer::registered(&state, id)?;
            return transcribe(&app, &job, &file, &language).await;
        }
        Task::Clip {
            id,
            name,
            start,
            end,
            exact,
        } => {
            let file = organizer::registered(&state, id)?;
            let meta = media::prepare_conversion(&app, &file)
                .await
                .map_err(|_| FAIL)?
                .meta;
            if meta.duration_sec.is_none_or(|d| d as f64 + 0.1 < end) {
                return Err("Vérifiez les limites du passage.".into());
            }
            let video = meta.kind == "video";
            let ext = output_type(&file, video, exact)?;
            let Some(out) = destination(app.clone(), name, ext).await? else {
                return Ok(Value::Null);
            };
            job.check()?;
            return export_clip(&app, &job, &file, out, start, end, exact, video)
                .await
                .map(Value::String);
        }
    }
    passage_status().await.map(|s| json!(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guarded_candidates_never_overwrite_and_reject_wrong_file_types() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("sample.mp4");
        std::fs::write(&original, b"keep").unwrap();
        for name in ["sample.mp4", "sample.exe", "sample.mp4.cmd", "other.webm"] {
            assert!(checked_target(root.path().join(name), "mp4").is_err());
        }
        assert!(checked_target(root.path().join("new.MP4"), "mp4").is_ok());
        assert_eq!(std::fs::read(&original).unwrap(), b"keep");
        assert!(excerpt_args(&original, &original, 5., 4., false, true).is_err());
        assert!(excerpt_args(&original, &original, 0., f64::NAN, false, true).is_err());
        let out = root.path().join("new.mp4");
        let quick = excerpt_args(&original, &out, 4., 8., false, true).unwrap();
        let exact = excerpt_args(&original, &out, 4., 8., true, true).unwrap();
        assert!(quick.iter().any(|s| s == "copy"));
        assert!(exact.iter().any(|s| s == "libx264"));
    }

    #[test]
    fn cancellation_is_scoped_to_its_request() {
        let state = Passages::default();
        let one = state.begin("one").unwrap();
        assert!(state.begin("other").is_err());
        state.cancel("other");
        assert!(one.check().is_ok());
        state.cancel("one");
        assert!(one.check().is_err());
        drop(one);
        assert!(state.begin("two").is_ok());
    }

    #[test]
    fn runtime_and_model_need_both_size_and_digest_before_use() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("model.bin");
        std::fs::write(&file, b"abc").unwrap();
        let sample = Asset {
            name: "model.bin",
            url: "https://example.org/model",
            size: 3,
            sha: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(verified(&file, &sample));
        assert!(!verified(&file, &MODEL));
        std::fs::write(&file, b"bad").unwrap();
        assert!(!verified(&file, &sample));
        assert!(!language("../fr"));
        assert!(language("auto") && language("fr"));
    }
}
