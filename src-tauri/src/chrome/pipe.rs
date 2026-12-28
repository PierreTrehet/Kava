//! Chrome launches the registered Kava executable with redirected stdio.
// Handle that invocation before opening the database or creating any windows.
use super::{desktop, Catalog, Request};
use serde_json::json;
use std::{
    fs,
    io::{self, Read, Write},
    sync::{Arc, LazyLock},
    time::Duration,
};
use tauri::AppHandle;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    sync::Semaphore,
};

pub(super) const ORIGIN: &str = "chrome-extension://lggmppheocpgaofkknaoaaioiegmpgcn/";
const LIMIT: usize = 128 * 1024;
// Allow one bounded base64 image in a response. Chrome requests stay small.
const REPLY_LIMIT: usize = 768 * 1024;
const BACKGROUND: &str = "--chrome-background";
const PING: &[u8] = br#"{"action":"ping"}"#;
// Ephemeral only. Tickets from a previous process cannot be reused after a restart.
static SESSION: LazyLock<String> = LazyLock::new(|| uuid::Uuid::new_v4().to_string());

fn pipe_name() -> Option<String> {
    let dir = super::setup::directory().ok()?;
    let manifest = super::setup::manifest(&dir.join("host.json"))?;
    if fs::canonicalize(manifest["path"].as_str()?).ok()?
        != std::env::current_exe().ok()?.canonicalize().ok()?
    {
        return None;
    }
    let id = uuid::Uuid::parse_str(fs::read_to_string(dir.join("bridge.id")).ok()?.trim()).ok()?;
    Some(format!(r"\\.\pipe\kava-chrome-{id}"))
}

fn read_frame(input: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let size = u32::from_le_bytes(header) as usize;
    if !(1..=limit).contains(&size) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; size];
    input.read_exact(&mut data)?;
    Ok(data)
}

fn relay(data: &[u8]) -> io::Result<Vec<u8>> {
    let name = pipe_name().ok_or(io::ErrorKind::NotFound)?;
    // Simultaneous Chrome processes may connect before the server replaces
    // the previous pipe instance. Retry only the open, never a sent job.
    use std::os::windows::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).security_qos_flags(0x10000); // SECURITY_IDENTIFICATION
    let mut retries = 40;
    let mut pipe = loop {
        match options.open(&name) {
            Err(e) if e.raw_os_error() == Some(231) && retries > 0 => {
                retries -= 1;
                std::thread::sleep(Duration::from_millis(25));
            }
            result => break result?,
        }
    };
    pipe.write_all(&(data.len() as u32).to_le_bytes())?;
    pipe.write_all(data)?;
    read_frame(&mut pipe, REPLY_LIMIT)
}

// The native host may have other inheritable browser handles besides stdio.
// A long-lived desktop must not hold any of them open after Chrome exits.
fn start_background() -> io::Result<()> {
    use std::{os::windows::ffi::OsStrExt, ptr::null};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            CreateProcessW, CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW, PROCESS_INFORMATION,
            STARTUPINFOW,
        },
    };
    let exe = std::env::current_exe()?;
    let wide = |p: &std::path::Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let application = wide(&exe);
    let folder = wide(exe.parent().ok_or(io::ErrorKind::NotFound)?);
    let mut command = format!("Kava.exe {BACKGROUND}\0")
        .encode_utf16()
        .collect::<Vec<_>>();
    let startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut child = PROCESS_INFORMATION::default();
    // SAFETY: the absolute application path, directory and writable command
    // line are NUL-terminated and live throughout the call. No input from a
    // message enters these buffers. Close both handles returned on success.
    unsafe {
        if CreateProcessW(
            application.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            0,
            CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB,
            null(),
            folder.as_ptr(),
            &startup,
            &mut child,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
    }
    Ok(())
}

fn wake() -> io::Result<Vec<u8>> {
    pipe_name().ok_or(io::ErrorKind::NotFound)?;
    match relay(PING) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        reply => return reply,
    }
    start_background()?;
    for _ in 0..150 {
        std::thread::sleep(Duration::from_millis(60));
        match relay(PING) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            reply => return reply,
        }
    }
    Err(io::ErrorKind::TimedOut.into())
}

pub fn native_host() -> bool {
    let Some(origin) = std::env::args_os().nth(1) else {
        return false;
    };
    if !origin.to_string_lossy().starts_with("chrome-extension://") {
        return false;
    }
    if origin == ORIGIN {
        if let Ok(request) = read_frame(&mut io::stdin().lock(), LIMIT) {
            let data = if matches!(
                serde_json::from_slice::<Request>(&request),
                Ok(Request::Wake {})
            ) {
                wake().unwrap_or_else(|_| br#"{"error":"startup"}"#.to_vec())
            } else {
                relay(&request).unwrap_or_else(|_| br#"{"error":"offline"}"#.to_vec())
            };
            let mut output = io::stdout().lock();
            let _ = output
                .write_all(&(data.len() as u32).to_le_bytes())
                .and_then(|_| output.write_all(&data))
                .and_then(|_| output.flush());
        }
    }
    true
}

async fn handle(
    mut pipe: NamedPipeServer,
    app: AppHandle,
    catalog: Arc<Catalog>,
    slots: Arc<Semaphore>,
) -> io::Result<()> {
    let size = pipe.read_u32_le().await? as usize;
    if !(1..=LIMIT).contains(&size) {
        return Ok(());
    }
    let mut data = vec![0; size];
    pipe.read_exact(&mut data).await?;
    let reply = match serde_json::from_slice::<Request>(&data) {
        Ok(Request::Ping) => {
            super::setup::ping();
            json!({
              "protocol":2,"version":env!("CARGO_PKG_VERSION"),"panel":super::setup::PANEL,
              "ok":true, "session":SESSION.as_str(), "mp3Bitrates":crate::media::MP3_BITRATES,
              "canShow":true, "tray":app.tray_by_id(desktop::TRAY).is_some(),
              "instagramCollections":true, "qualityDetails":true
            })
        }
        Ok(Request::Hello { version }) => super::setup::hello(&version),
        Ok(Request::Versions {}) => match slots.try_acquire() {
            Ok(_permit) => super::setup::versions(&app).await,
            Err(_) => json!({"error":"busy"}),
        },
        Ok(Request::Show {}) => {
            let shown = tauri::async_runtime::spawn_blocking(move || desktop::show(&app)).await;
            json!({"ok":matches!(shown, Ok(Ok(())))})
        }
        Ok(Request::Analyze {
            url,
            player,
            players,
        }) => match slots.try_acquire() {
            Ok(_permit) => catalog.analyze(app, &url, player, players).await,
            Err(_) => json!({"error":"busy"}),
        },
        Ok(Request::Preview { ticket }) => match slots.try_acquire() {
            Ok(_permit) => json!({"image":catalog.preview(&ticket).await}),
            Err(_) => json!({"error":"busy"}),
        },
        Ok(Request::Audition { ticket }) => match slots.try_acquire() {
            Ok(_permit) => {
                if let Some(track) = catalog.track(&ticket).await {
                    json!({"clip":super::motion::audition(&app,&track).await})
                } else {
                    json!({"error":"expired"})
                }
            }
            Err(_) => json!({"error":"busy"}),
        },
        Ok(Request::Queue { items, destination }) => catalog.submit(app, items, destination).await,
        Ok(request) => catalog.action(app, request).await,
        Err(_) => json!({"error":"invalid"}),
    };
    let data = serde_json::to_vec(&reply)?;
    pipe.write_u32_le(data.len() as u32).await?;
    pipe.write_all(&data).await?;
    pipe.flush().await
}

pub struct Launch {
    pub background: bool,
    pipe: Option<(String, NamedPipeServer)>,
}

// Claim the registered endpoint BEFORE opening SQLite. A second instance
// must never mark the first instance's active transfers as interrupted.
pub fn prepare() -> Option<Launch> {
    let background = std::env::args_os().skip(1).eq([BACKGROUND]);
    let ordinary = || {
        (!background).then_some(Launch {
            background: false,
            pipe: None,
        })
    };
    let Some(name) = pipe_name() else {
        return ordinary();
    };
    let first = tauri::async_runtime::block_on(async {
        ServerOptions::new()
            .reject_remote_clients(true)
            .first_pipe_instance(true)
            .create(&name)
    });
    match first {
        Ok(pending) => Some(Launch {
            background,
            pipe: Some((name, pending)),
        }),
        Err(_) if background => None,
        Err(err) => {
            // A normal shortcut opens the existing window. A simultaneous
            // background start never requests focus or executes a second job.
            if relay(br#"{"action":"show"}"#).is_ok() || matches!(err.raw_os_error(), Some(5 | 231))
            {
                None
            } else {
                ordinary()
            }
        }
    }
}

impl Launch {
    pub fn start(self, app: &AppHandle) -> tauri::Result<()> {
        if self.background {
            desktop::install_tray(app)?;
        }
        if let Some((name, pending)) = self.pipe {
            listen(app.clone(), name, pending);
        }
        Ok(())
    }
}

type Listener = (String, tokio::sync::oneshot::Sender<()>);
static BOUND: parking_lot::Mutex<Option<Listener>> = parking_lot::Mutex::new(None);

pub(super) fn connected() -> bool {
    let Some(name) = pipe_name() else {
        return false;
    };
    BOUND
        .lock()
        .as_ref()
        .is_some_and(|(active, stop)| *active == name && !stop.is_closed())
}

pub(super) fn attach(app: &AppHandle) -> io::Result<()> {
    if connected() {
        return Ok(());
    }
    let name = pipe_name().ok_or(io::ErrorKind::NotFound)?;
    let pending = ServerOptions::new()
        .reject_remote_clients(true)
        .first_pipe_instance(true)
        .create(&name)?;
    listen(app.clone(), name, pending);
    Ok(())
}

pub(super) fn disconnect() {
    BOUND.lock().take();
}

fn listen(app: AppHandle, name: String, mut pending: NamedPipeServer) {
    let (stop, mut removed) = tokio::sync::oneshot::channel();
    *BOUND.lock() = Some((name.clone(), stop));
    tauri::async_runtime::spawn(async move {
        let catalog = Arc::new(Catalog::default());
        let slots = Arc::new(Semaphore::new(3));
        let mut options = ServerOptions::new();
        options.reject_remote_clients(true);
        loop {
            tokio::select! {
                _=&mut removed=>break,
                result=pending.connect()=>if result.is_err(){break}
            }
            let Ok(next) = options.first_pipe_instance(false).create(&name) else {
                break;
            };
            let task = handle(pending, app.clone(), catalog.clone(), slots.clone());
            tauri::async_runtime::spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(150), task).await;
            });
            pending = next;
        }
    });
}
