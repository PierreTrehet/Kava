use std::{env, fs, path::PathBuf, process::Command};

// MinGW GCC 16 appends a second RT_MANIFEST to each executable. Keep all of
// this compiler's original endfile rules except its optional fallback object.
// The change is local to the Kava binary and never touches the toolchain.
fn use_application_manifest() {
    if env::var("TARGET").as_deref() != Ok("x86_64-pc-windows-gnu") {
        return;
    }
    let linker = env::var_os("RUSTC_LINKER").unwrap_or_else(|| "gcc".into());
    let Ok(output) = Command::new(linker).arg("-dumpspecs").output() else {
        return;
    };
    let specs = String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n");
    let Some((_, rules)) = specs.split_once("*endfile:\n") else {
        return;
    };
    let Some((end, _)) = rules.split_once("\n\n") else {
        return;
    };
    let fallback = "%{!shared:%:if-exists(default-manifest.o%s)}";
    if output.status.success() && end.contains(fallback) {
        let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("kava.specs");
        fs::write(
            &path,
            format!("*endfile:\n{}\n\n", end.replace(fallback, "")),
        )
        .expect("write Kava linker specs");
        println!("cargo:rustc-link-arg-bin=kava=-specs={}", path.display());
    }
}

fn main() {
    println!("cargo:rerun-if-env-changed=KAVA_UPDATER_PUBLIC_KEY");
    println!("cargo:rerun-if-changed=windows/maintenance.nsh");
    println!("cargo:rerun-if-changed=windows/Kava.manifest");
    use_application_manifest();
    let windows =
        tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows/Kava.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("prepare Kava build");
}
