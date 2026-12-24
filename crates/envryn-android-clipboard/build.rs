const COMMANDS: &[&str] = &["writeSensitiveText", "readText", "clear", "openInBrowser"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
