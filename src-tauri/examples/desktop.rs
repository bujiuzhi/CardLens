// 显式运行的桌面验收，窗口隐藏，仅检查掼蛋或测试进程的窗口，不保存图像。
use cardlens::{capture, session, snip, storage, updates, vision, windows};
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
// 检查选区显示期间能否透过 WebView 看到主屏上的青色测试窗口。
#[tauri::command]
async fn fixture_visible() -> bool {
    if std::env::var_os("CARDLENS_SNIP_TEST").is_none() {
        return false;
    }
    let Some(m) = xcap::Monitor::all().ok().and_then(|all| all.into_iter()
        .find(|m| m.x().ok() == Some(0) && m.y().ok() == Some(0))) else { return false };
    let Ok(frame) = m.capture_image() else { return false };
    let scale = frame.width() as f64 / m.width().unwrap() as f64;
    let [r,g,b,_] = frame.get_pixel((80. * scale) as u32, frame.height() - (350. * scale) as u32).0;
    g > r && b > r
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Seen::default()).manage(session::Table::default()).manage(windows::Keys::default())
        .invoke_handler(tauri::generate_handler![
            capture::sources,
            capture::snapshot,
            snip::dropped_window,
            snip::pick_desktop, snip::finish_snip,
            vision::recognize,
            capture::preview_table,
            updates::check_update,
            updates::open_release,
            session::table_state, session::table_action,windows::counter,windows::shortcut,overlay_seen,
            storage::storage_info, storage::change_profile, storage::open_data,
            storage::profiles, storage::save_profile, storage::load_profile,
            classic_report, fixture_visible, finish
        ])
        .on_page_load(|webview, event| {
            if event.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if std::env::var_os("CARDLENS_SNIP_TEST").is_some(){
                assert!(std::env::var_os("CARDLENS_ACCEPT_ROOT").is_some());
                if webview.label().starts_with("snip-"){
                    webview.eval(include_str!("../../tools/snip-layer-qa.js")).unwrap();
                }else if webview.label()=="main"{
                    let pid=std::env::var("CARDLENS_FIXTURE_PID").unwrap().parse::<u32>().unwrap();
                    webview.eval(format!("window.fixturePid={pid};")).unwrap();
                    webview.eval(include_str!("../../tools/snip-qa.js")).unwrap();
                }
                return
            }
            if webview.label().starts_with("snip-"){return;}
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
            if std::env::var_os("CARDLENS_SNIP_TEST").is_none() {
                app.get_webview_window("main").unwrap().hide()?;
            }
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
