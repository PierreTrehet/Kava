use anyhow::Result;
use std::path::PathBuf;

/// Never retry a failed recycle operation with permanent file deletion.
#[cfg(windows)]
pub fn move_to_trash(paths: Vec<PathBuf>) -> Result<()> {
    use windows::core::HSTRING;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName, FOFX_ADDUNDORECORD,
        FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_NO_UI, FOF_WANTNUKEWARNING,
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: Created only on successful COM initialization, on this same thread.
            unsafe { CoUninitialize() };
        }
    }

    // SAFETY: This thread owns all COM objects. Release them before the
    // apartment guard, without passing any raw paths across the FFI boundary.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _guard = Apartment;
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        operation.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOFX_ADDUNDORECORD
                | FOFX_EARLYFAILURE
                | FOF_NO_UI
                | FOF_WANTNUKEWARNING,
        )?;
        for path in paths {
            let name = HSTRING::from(path.as_os_str());
            let item: IShellItem = SHCreateItemFromParsingName(&name, None)?;
            operation.DeleteItem(&item, None)?;
        }
        operation.PerformOperations()?;
        if operation.GetAnyOperationsAborted()?.as_bool() {
            anyhow::bail!("Recycle operation cancelled");
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn move_to_trash(paths: Vec<PathBuf>) -> Result<()> {
    let status = std::process::Command::new("gio")
        .args(["trash", "--"])
        .args(paths)
        .status()?;
    anyhow::ensure!(status.success(), "Unable to move media to trash");
    Ok(())
}
