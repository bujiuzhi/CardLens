#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use cardlens::{capture, session, snip, storage, updates, vision, windows};
use tauri::Manager;
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            windows::show_main(app)
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(session::Table::default())
        .manage(windows::Keys::default())
        .setup(|app| {
            windows::tray(app)?;
            Ok(())
        })
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if w.app_handle().tray_by_id("cardlens").is_some() {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            capture::sources,
            capture::snapshot,
            snip::dropped_window,
            snip::pick_desktop,
            snip::finish_snip,
            vision::recognize,
            capture::preview_table,
            updates::check_update,
            updates::open_release,
            updates::install_update,
            session::table_state,
            session::table_action,
            storage::storage_info,
            storage::change_profile,
            storage::open_data,
            storage::profiles,
            storage::save_profile,
            storage::load_profile,
            windows::shortcut,
            windows::counter
        ])
        .build(tauri::generate_context!())
        .expect("无法启动牌镜")
        .run(|app, event| {
            // 下载中退出不会改动安装目录。替换应用时只接受更新器发起的重启。
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code != Some(tauri::RESTART_EXIT_CODE)
                    && app.state::<session::Table>().installing()
                {
                    api.prevent_exit();
                }
            }
        });
}
