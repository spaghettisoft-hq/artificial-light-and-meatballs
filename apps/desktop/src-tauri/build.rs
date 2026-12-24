fn main() {
    println!("cargo:rerun-if-env-changed=ALM_DESKTOP_ORIGIN");
    tauri_build::build();
}
