#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::Command;

use tokio::process::Command as TokioCommand;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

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
