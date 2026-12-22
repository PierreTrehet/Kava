#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::Command;

use tokio::process::Command as TokioCommand;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
pub fn configure_background_command(_command: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        _command.creation_flags(CREATE_NO_WINDOW);
    }
}

pub fn configure_background_tokio_command(_command: &mut TokioCommand) {
    #[cfg(target_os = "windows")]
    {
        _command.as_std_mut().creation_flags(CREATE_NO_WINDOW);
    }
}

#[cfg(windows)]
use anyhow::Result;
#[cfg(target_os = "windows")]
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
#[cfg(target_os = "windows")]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject, JOBOBJECTINFOCLASS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

#[cfg(target_os = "windows")]
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: JOBOBJECTINFOCLASS = 9;

#[cfg(target_os = "windows")]
pub(crate) struct JobHandle(OwnedHandle);

#[cfg(target_os = "windows")]
impl JobHandle {
    pub(crate) fn new_kill_on_close() -> Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            if SetInformationJobObject(
                handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                let err = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(err.into());
            }

            Ok(Self(OwnedHandle::from_raw_handle(handle)))
        }
    }

    pub(crate) fn assign_process(&self, process: std::os::windows::io::RawHandle) -> Result<()> {
        unsafe {
            if AssignProcessToJobObject(self.0.as_raw_handle(), process as HANDLE) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        Ok(())
    }
}

// A Windows standalone yt-dlp runs a second process and may launch FFmpeg.
// Dropping this guard must stop the entire tree, including during a stalled read.
#[cfg(windows)]
pub(crate) fn supervise(child: &tokio::process::Child) -> Result<JobHandle> {
    let job = JobHandle::new_kill_on_close()?;
    let handle = child
        .raw_handle()
        .ok_or_else(|| anyhow::anyhow!("missing process handle"))?;
    job.assign_process(handle)?;
    Ok(job)
}

// Read both pipes concurrently. A hung extractor or an unexpectedly large playlist
// must not monopolize a worker, accumulate unbounded output or leave child processes.
async fn read_limited(
    reader: impl tokio::io::AsyncRead + Unpin,
    max_bytes: usize,
) -> std::io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::new();
    reader
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() > max_bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "output limit exceeded",
        ));
    }
    Ok(bytes)
}

pub(crate) async fn bounded_output(
    command: Command,
    seconds: u64,
    max_bytes: usize,
) -> anyhow::Result<std::process::Output> {
    use std::{process::Stdio, time::Duration};
    let mut command = TokioCommand::from(command);
    configure_background_tokio_command(&mut command);
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    #[cfg(windows)]
    let _guard = supervise(&child)?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("stdout unavailable"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow::anyhow!("stderr unavailable"))?;
    let output = tokio::time::timeout(Duration::from_secs(seconds), async {
        tokio::try_join!(
            child.wait(),
            read_limited(stdout, max_bytes),
            read_limited(stderr, 256 * 1024)
        )
    })
    .await;
    match output {
        Ok(Ok((status, stdout, stderr))) => Ok(std::process::Output {
            status,
            stdout,
            stderr,
        }),
        result => {
            let _ = child.kill().await;
            match result {
                Ok(Err(err)) => Err(err.into()),
                _ => anyhow::bail!("command timed out after {seconds}s"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn exact_output_limit_is_permitted() {
        assert_eq!(read_limited(&b"abcd"[..], 4).await.unwrap(), b"abcd");
        assert!(read_limited(&b"abcde"[..], 4).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn keeps_both_pipes_and_terminates_stalled_process() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "printf title; printf error >&2"]);
        let output = bounded_output(cmd, 2, 5).await.unwrap();
        assert_eq!(output.stdout, b"title");
        assert_eq!(output.stderr, b"error");
        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        let err = bounded_output(cmd, 1, 8).await.unwrap_err();
        assert!(err.to_string().contains("timed out"));
    }
}
