use crate::session;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
fn restore(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("counter") {
        let _ = w.set_ignore_cursor_events(false);
    }
    show_main(app)
}
#[derive(Default)]
pub struct Keys(Mutex<String>);
#[tauri::command]
pub async fn shortcut(app: AppHandle, letter: String) -> Result<(), String> {
    let state = app.state::<Keys>();
    let mut current = state.0.lock().unwrap();
    if !["", "P", "J", "K", "L"].contains(&letter.as_str()) {
        return Err("不支持该快捷键".into());
    }
    let new = if letter.is_empty() {
        letter
    } else {
        format!("CommandOrControl+Shift+{letter}")
    };
    if new == *current {
        return Ok(());
    }
    let service = app.global_shortcut();
    if !new.is_empty() {
        service
            .on_shortcut(new.as_str(), |app, _, e| {
                if e.state() == ShortcutState::Pressed {
                    session::pause(app);
                    restore(app)
                }
            })
            .map_err(|_| "快捷键注册失败，请检查冲突并换一个组合")?;
    }
    if !current.is_empty() && service.unregister(current.as_str()).is_err() {
        if !new.is_empty() {
            let _ = service.unregister(new.as_str());
        }
        return Err("旧快捷键解除失败".into());
    }
    *current = new;
    Ok(())
}

#[tauri::command]
pub async fn counter(app: AppHandle, op: String, value: Option<i32>) -> Result<(), String> {
    let fail = "无法操作悬浮窗，请重试";
    if op == "main" {
        show_main(&app);
        return Ok(());
    }
    if op == "restore" {
        restore(&app);
        return Ok(());
    }
    if op == "quit" {
        app.exit(0);
        return Ok(());
    }
    if op == "open" && app.get_webview_window("counter").is_none() {
        WebviewWindowBuilder::new(
            &app,
            "counter",
            WebviewUrl::App("index.html?counter".into()),
        )
        .title("牌镜 · 余牌")
        .inner_size(642., 140.)
        .min_inner_size(228., 140.)
        .decorations(false)
        .always_on_top(true)
        .focused(false)
        .skip_taskbar(true)
        .build()
        .map_err(|_| fail)?;
        return Ok(());
    }
    let Some(w) = app.get_webview_window("counter") else {
        return if op == "hide" || op == "reset" {
            Ok(())
        } else {
            Err("请先打开悬浮窗".into())
        };
    };
    let enabled = value == Some(1);
    match op.as_str() {
        "open" => w.set_ignore_cursor_events(false).and_then(|_| w.show()),
        "hide" => w.hide(),
        "reset" => w.destroy(),
        "drag" => w.start_dragging(),
        "lock" => w.set_resizable(!enabled),
        "pin" => w.set_always_on_top(enabled),
        "pass" => {
            if enabled && app.tray_by_id("cardlens").is_none() {
                return Err("未检测到托盘，无法启用穿透".into());
            }
            w.set_ignore_cursor_events(enabled)
        }
        "size" => {
            let (a, b) = match value {
                Some(1) => (642., 280.),
                Some(2) => (248., 532.),
                Some(3) => (568., 540.),
                _ => (642., 140.),
            };
            w.set_size(tauri::LogicalSize::new(a, b))
        }
        #[cfg(target_os = "macos")]
        "opacity" => {
            let target = w.clone();
            let alpha = value.unwrap_or(100).clamp(45, 100) as f64 / 100.;
            w.run_on_main_thread(move || {
                // 仅在主线程借用 Tauri 持有的 NSWindow，不跨回调保留原生指针。
                if let Ok(ptr) = target.ns_window() {
                    unsafe { (&*ptr.cast::<objc2_app_kit::NSWindow>()).setAlphaValue(alpha) }
                }
            })
        }
        _ => return Err("当前平台不支持此操作".into()),
    }
    .map_err(|_| fail.into())
}
pub fn tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::{menu::MenuBuilder, tray::TrayIconBuilder};
    let menu = MenuBuilder::new(app)
        .text("show", "显示牌镜")
        .text("pause", "暂停记牌")
        .text("restore", "解除穿透并显示")
        .separator()
        .text("quit", "退出牌镜")
        .build()?;
    TrayIconBuilder::with_id("cardlens")
        .icon(app.default_window_icon().expect("缺少图标").clone())
        .tooltip("牌镜")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "pause" => session::pause(app),
            "restore" => restore(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}
