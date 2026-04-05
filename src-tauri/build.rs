use std::{env, path::PathBuf};

fn main() {
    link_libvlc();
    tauri_build::build();
    #[cfg(all(target_os = "windows"))]
    check_libvlc_runtime();
}

fn link_libvlc() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").expect("CARGO_CFG_TARGET_ARCH");

    let arch_dir = match target_arch.as_str() {
        "x86_64" => Some("win-x64"),
        "aarch64" => Some("win-arm64"),
        other => {
            println!(
                "cargo:warning=Unsupported target arch '{}' for libVLC linking; skipping",
                other
            );
            None
        }
    };

    if let Some(dir) = arch_dir {
        let lib_dir = manifest_dir.join("resources").join("lib").join(dir);
        if lib_dir.exists() {
            println!("cargo:rustc-link-search=native={}", lib_dir.display());
        } else {
            println!(
                "cargo:warning=Expected libVLC import library at '{}', but directory is missing",
                lib_dir.display()
            );
        }
    }
}

#[cfg(all(target_os = "windows"))]
fn check_libvlc_runtime() {
    use std::path::Path;

    let arch_dir = if cfg!(target_arch = "x86_64") {
        "win-x64"
    } else if cfg!(target_arch = "aarch64") {
        "win-arm64"
    } else {
        return;
    };

    let base = Path::new("resources")
        .join("bin")
        .join(arch_dir)
        .join("libvlc");
    let libvlc = base.join("libvlc.dll");
    let libvlccore = base.join("libvlccore.dll");

    if !libvlc.exists() || !libvlccore.exists() {
        println!(
            "cargo:warning=Missing libVLC runtime: expected '{}' and '{}'. \
             Without these DLLs on PATH the application will crash at startup.",
            libvlc.display(),
            libvlccore.display()
        );
    }
}
