// 显式运行的桌面验收，窗口隐藏，仅检查掼蛋或测试进程的窗口，不保存图像。
use cardlens::{capture, session, storage, updates, vision, windows};
#[tauri::command]
fn overlay_seen(state: tauri::State<Seen>, value: Option<usize>) -> usize {
    if let Some(n) = value {
        state.0.store(n, std::sync::atomic::Ordering::Relaxed)
    }
    state.0.load(std::sync::atomic::Ordering::Relaxed)
}
#[derive(Default)]
struct Seen(std::sync::atomic::AtomicUsize);

#[tauri::command]
fn finish(app: tauri::AppHandle, step: u8) {
    println!("WebView 测试结束，步骤 {step}");
    app.exit(if step == 5 { 0 } else { 1 });
}
#[tauri::command]
fn classic_report(rows: Vec<String>) {
    println!("手牌、本家、左家、对家、右家 {rows:?}");
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Seen::default()).manage(session::Table::default()).manage(windows::Keys::default())
        .invoke_handler(tauri::generate_handler![
            capture::sources,
            capture::snapshot,
            vision::recognize,
            updates::check_update,
            updates::open_release,
            session::table_state, session::table_action,windows::counter,windows::shortcut,overlay_seen,
            storage::storage_info, storage::change_profile, storage::open_data,
            storage::profiles, storage::save_profile, storage::load_profile,
            classic_report, finish
        ])
        .on_page_load(|webview, event| {
            if event.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if webview.label()=="main" && std::env::var_os("CARDLENS_CLASSIC").is_some(){
                assert!(std::env::var_os("CARDLENS_ACCEPT_ROOT").is_some());
                webview.eval(include_str!("../../tools/accept-classic.js")).unwrap();
                return
            }
            if webview.label()=="main" && std::env::var_os("CARDLENS_STORAGE_TEST").is_some(){
                assert!(std::env::var_os("CARDLENS_ACCEPT_ROOT").is_some());
                webview.eval(include_str!("../../tools/storage-qa.js")).unwrap();
                return
            }
            if webview.label()=="main" && std::env::var_os("CARDLENS_REOPEN").is_some(){
                if let Some(pid)=std::env::var("CARDLENS_FIXTURE_PID").ok().and_then(|v|v.parse::<u32>().ok()){
                    webview.eval(format!("window.fixturePid={pid}")).unwrap();
                }
                webview.eval(include_str!("../../tools/reopen.js")).unwrap();
                return
            }
            if webview.label()=="counter"{
                webview.eval(r#"setInterval(()=>{
 const b=document.querySelector('.float-head strong');
 if(b)window.__TAURI_INTERNALS__.invoke('overlay_seen',{value:Number(b.textContent.match(/[0-9]+/)[0])})
 },150)"#).unwrap();
                return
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
                assert!(std::env::var_os("CARDLENS_ACCEPT_ROOT").is_some());
                webview.eval(format!("window.fixturePid={pid}")).unwrap();
            }
            webview
                .eval(include_str!("../../tools/desktop.js"))
                .unwrap()
        })
        .setup(|app| {
            use tauri::Manager;
            if let Some(path)=std::env::var_os("CARDLENS_ACCEPT_ROOT"){
                windows::tray(app)?;
                app.manage(storage::ProfileRoot(path.into()));
            }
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
