// 显式运行的桌面验收，窗口隐藏，仅检查掼蛋或测试进程的窗口，不保存图像。
#[path = "../src/capture.rs"]
mod capture;
#[path = "../src/updates.rs"]
mod updates;
#[path = "../src/vision.rs"]
mod vision;

#[tauri::command]
fn finish(app: tauri::AppHandle, step: u8) {
    println!("WebView 测试结束，步骤 {step}");
    app.exit(if step == 5 { 0 } else { 1 });
}
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            capture::sources,
            capture::snapshot,
            vision::recognize,
            updates::check_update,
            updates::open_release,
            finish
        ])
        .on_page_load(|webview, event| {
            if event.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if std::env::var_os("CARDLENS_TEST_UPDATE").is_some() {
                webview
                    .eval(include_str!("../../tools/check-update.js"))
                    .unwrap();
                return;
            }
            if let Some(pid) = std::env::var("CARDLENS_FIXTURE_PID")
                .ok()
                .and_then(|v| v.parse::<u32>().ok())
            {
                webview.eval(format!("window.fixturePid={pid}")).unwrap();
            }
            webview
                .eval(include_str!("../../tools/desktop.js"))
                .unwrap()
        })
        .setup(|app| {
            use tauri::Manager;
            app.get_webview_window("main").unwrap().hide()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(30));
                handle.exit(2)
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .unwrap();
}
