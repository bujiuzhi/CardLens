#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod capture;
mod updates;
mod vision;
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            capture::sources,
            capture::snapshot,
            vision::recognize,
            updates::check_update,
            updates::open_release
        ])
        .run(tauri::generate_context!())
        .expect("无法启动牌镜");
}
