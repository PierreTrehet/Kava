fn main() {
    println!("cargo:rerun-if-env-changed=KAVA_UPDATER_PUBLIC_KEY");
    println!("cargo:rerun-if-changed=windows/maintenance.nsh");
    tauri_build::build()
}
