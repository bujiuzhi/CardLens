// 桌面选区只接收指针坐标。透明层退出后才抓取目标，主界面只收到裁好的图。
use crate::{capture, vision::Rect};
use serde::Serialize;
use std::{
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use xcap::{Monitor, Window};

const FAIL: &str = "无法打开桌面选区，请检查屏幕权限后重试";
type Answer = Option<(String, Rect, Option<usize>)>;
static SESSION: Mutex<Option<mpsc::Sender<Answer>>> = Mutex::new(None);

#[derive(Serialize)]
pub struct Selection {
    source: capture::Source,
    rect: Rect,
    size: [u32; 2],
    url: String,
}

#[derive(Clone)]
struct Screen {
    id: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}
impl Screen {
    fn read(m: &Monitor) -> Option<Self> {
        Some(Self {
            id: m.id().ok()?,
            x: m.x().ok()?,
            y: m.y().ok()?,
            w: m.width().ok()?,
            h: m.height().ok()?,
        })
    }
    fn relative(&self, x: i32, y: i32, w: u32, h: u32) -> Option<Rect> {
        let (x, y) = ((x - self.x) as f64, (y - self.y) as f64);
        let (width, height) = (self.w as f64, self.h as f64);
        let (right, bottom) = ((x + w as f64).min(width), (y + h as f64).min(height));
        let (x, y) = (x.max(0.), y.max(0.));
        if right - x < 60. || bottom - y < 45. {
            return None;
        }
        Some(Rect {
            x: x / width,
            y: y / height,
            w: (right - x) / width,
            h: (bottom - y) / height,
        })
    }
}

// 松手时立即读取鼠标位置，不把枚举耗时算进落点。macOS 的 xcap 使用逻辑点。
#[tauri::command]
pub async fn dropped_window(window: WebviewWindow) -> Result<capture::Source, String> {
    if window.label() != "main" {
        return Err(FAIL.into());
    }
    let pos = window.cursor_position().map_err(|_| FAIL)?;
    #[cfg(target_os = "macos")]
    let pos = pos.to_logical::<f64>(
        window
            .primary_monitor()
            .map_err(|_| FAIL)?
            .ok_or(FAIL)?
            .scale_factor(),
    );
    let (x, y) = (pos.x.floor() as i32, pos.y.floor() as i32);
    capture::permission(true)?;
    let windows = Window::all().map_err(|_| FAIL)?;
    for w in windows {
        let (Ok(l), Ok(t), Ok(width), Ok(height)) = (w.x(), w.y(), w.width(), w.height()) else {
            continue;
        };
        if x < l || y < t || x >= l + width as i32 || y >= t + height as i32 {
            continue;
        }
        let Ok(pid) = w.pid() else { continue };
        #[cfg(target_os = "macos")]
        if crate::mac_capture::system_layer(pid as i32) {
            continue;
        }
        if pid == std::process::id() || width < 120 || height < 90 {
            break;
        }
        if let Some(key) = capture::key(&w) {
            return Ok(capture::Source {
                key,
                name: w
                    .title()
                    .ok()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "应用窗口".into()),
            });
        }
    }
    Err("请拖到游戏窗口内松手".into())
}

// 只绑定完全包含选区、未跨屏且最前面的窗口，保留用户选定的精确裁剪范围。
fn follow_crop(
    items: &[(Rect, capture::Source)],
    area: Rect,
    screen: &Screen,
    windows: &[Window],
) -> Option<(usize, Rect)> {
    let (i, (r, source)) = items.iter().enumerate().find(|(_, (r, _))| {
        area.x < r.x + r.w && area.x + area.w > r.x && area.y < r.y + r.h && area.y + area.h > r.y
    })?;
    if area.x < r.x || area.y < r.y || area.x + area.w > r.x + r.w || area.y + area.h > r.y + r.h {
        return None;
    }
    let w = windows
        .iter()
        .find(|w| capture::key(w).as_ref() == Some(&source.key))?;
    if w.width().ok()? != (r.w * screen.w as f64).round() as u32
        || w.height().ok()? != (r.h * screen.h as f64).round() as u32
    {
        return None;
    }
    let x = (area.x - r.x) / r.w;
    let y = (area.y - r.y) / r.h;
    Some((
        i,
        Rect {
            x,
            y,
            w: (area.w / r.w).min(1. - x),
            h: (area.h / r.h).min(1. - y),
        },
    ))
}

#[tauri::command]
pub fn finish_snip(window: WebviewWindow, rect: Option<Rect>, index: Option<usize>) {
    if !window.label().starts_with("snip-") {
        return;
    }
    if let Some(tx) = SESSION.lock().unwrap().as_ref() {
        let _ = tx.send(rect.map(|r| (window.label().to_owned(), r, index)));
    }
}

// 窗口按从前到后的顺序列出。只把可见边界交给选区，窗口标识留在原生端。
fn targets(screen: &Screen, windows: &[Window]) -> Vec<(Rect, capture::Source)> {
    windows
        .iter()
        .filter_map(|w| {
            let pid = w.pid().ok()?;
            if pid == std::process::id() || w.is_minimized().ok()? {
                return None;
            }
            // 程序坞有覆盖整个桌面的透明窗口，按包名过滤以兼容不同系统语言。
            #[cfg(target_os = "macos")]
            if crate::mac_capture::system_layer(pid as i32) {
                return None;
            }
            let rect =
                screen.relative(w.x().ok()?, w.y().ok()?, w.width().ok()?, w.height().ok()?)?;
            let name = w
                .title()
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "应用窗口".into());
            Some((
                rect,
                capture::Source {
                    key: capture::key(w)?,
                    name,
                },
            ))
        })
        .collect()
}

// xcap 在 macOS 使用左上原点的点坐标，AppKit 的原点位于主屏左下角。
#[cfg(target_os = "macos")]
fn place(layer: &WebviewWindow, screen: &Screen, primary_height: u32) -> Result<(), String> {
    let window = layer.clone();
    let s = screen.clone();
    let (tx, rx) = mpsc::channel();
    layer
        .run_on_main_thread(move || {
            if let Ok(ptr) = window.ns_window() {
                // 只在主线程内使用 Tauri 持有的 NSWindow。
                let ns = unsafe { &*ptr.cast::<objc2_app_kit::NSWindow>() };
                let mut frame = ns.frame();
                frame.origin.x = s.x as f64;
                frame.origin.y = primary_height as f64 - s.y as f64 - s.h as f64;
                frame.size.width = s.w as f64;
                frame.size.height = s.h as f64;
                ns.setLevel(25);
                ns.setFrame_display(frame, true);
                let _ = tx.send(());
            }
        })
        .map_err(|_| FAIL)?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| FAIL.into())
}
#[cfg(not(target_os = "macos"))]
fn place(layer: &WebviewWindow, s: &Screen, _: u32) -> Result<(), String> {
    layer
        .set_position(tauri::PhysicalPosition::new(s.x, s.y))
        .map_err(|_| FAIL)?;
    layer
        .set_size(tauri::PhysicalSize::new(s.w, s.h))
        .map_err(|_| FAIL.into())
}

#[derive(Default)]
struct Session {
    hidden: Vec<WebviewWindow>,
    layers: Vec<WebviewWindow>,
}
impl Session {
    fn close_layers(&mut self) {
        for win in self.layers.drain(..) {
            let _ = win.destroy();
        }
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.close_layers();
        for w in self.hidden.iter().rev() {
            let _ = w.show();
        }
        if let Some(w) = self.hidden.first() {
            let _ = w.set_focus();
        }
        *SESSION.lock().unwrap() = None;
    }
}

#[tauri::command]
pub async fn pick_desktop(window: WebviewWindow) -> Result<Option<Selection>, String> {
    if window.label() != "main" {
        return Err(FAIL.into());
    }
    tauri::async_runtime::spawn_blocking(move || pick(window))
        .await
        .map_err(|_| FAIL)?
}
fn pick(main: WebviewWindow) -> Result<Option<Selection>, String> {
    capture::permission(true)?;
    let (tx, rx) = mpsc::channel();
    {
        let mut current = SESSION.lock().unwrap();
        if current.is_some() {
            return Err("正在截图".into());
        }
        *current = Some(tx.clone());
    }
    let mut session = Session::default();
    for w in [Some(main.clone()), main.get_webview_window("counter")]
        .into_iter()
        .flatten()
    {
        if w.is_visible().unwrap_or(false) {
            w.hide().map_err(|_| FAIL)?;
            session.hidden.push(w);
        }
    }
    let screens: Vec<_> = Monitor::all()
        .map_err(|_| FAIL)?
        .iter()
        .filter_map(Screen::read)
        .collect();
    let primary = screens.iter().find(|s| s.x == 0 && s.y == 0).ok_or(FAIL)?;
    let windows = Window::all().unwrap_or_default();
    // 取消后可立即再次截图，旧窗口可能还在异步销毁。
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut choices = Vec::new();
    for screen in &screens {
        let label = format!("snip-{id}-{}", screen.id);
        let items = targets(screen, &windows);
        let bounds: Vec<_> = items.iter().map(|(rect, _)| *rect).collect();
        let layer = WebviewWindowBuilder::new(
            main.app_handle(),
            &label,
            WebviewUrl::App("index.html?snip".into()),
        )
        .initialization_script(format!(
            "window.snipBounds={}",
            serde_json::to_string(&bounds).map_err(|_| FAIL)?
        ))
        .title("牌镜 · 截图")
        .visible(false)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map_err(|_| FAIL)?;
        session.layers.push(layer.clone());
        let cancel = tx.clone();
        layer.on_window_event(move |ev| {
            if matches!(
                ev,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                let _ = cancel.send(None);
            }
        });
        place(&layer, screen, primary.h)?;
        choices.push((label, screen, items));
    }
    for layer in &session.layers {
        layer.show().map_err(|_| FAIL)?;
    }
    session.layers[0].set_focus().map_err(|_| FAIL)?;
    let Some((label, rect, index)) = rx.recv_timeout(Duration::from_secs(90)).unwrap_or(None)
    else {
        return Ok(None);
    };
    let (_, screen, items) = choices
        .into_iter()
        .find(|(l, _, _)| *l == label)
        .ok_or(FAIL)?;
    session.close_layers();
    // 等待窗口合成器移除蒙层，防止选框和指针提示被截入。
    std::thread::sleep(Duration::from_millis(150));
    let (source, rect) = if let Some(index) = index {
        let (_, source) = items.into_iter().nth(index).ok_or(FAIL)?;
        (
            source,
            Rect {
                x: 0.,
                y: 0.,
                w: 1.,
                h: 1.,
            },
        )
    } else if let Some((i, crop)) = follow_crop(&items, rect, screen, &windows) {
        (items.into_iter().nth(i).ok_or(FAIL)?.1, crop)
    } else {
        (
            capture::Source {
                key: format!("m-{}", screen.id),
                name: "截图区域".into(),
            },
            rect,
        )
    };
    let frame = capture::grab(&source.key)?;
    let size = [frame.width(), frame.height()];
    let (x, y, w, h) = rect.pixels(size[0], size[1])?;
    if w < 120 || h < 90 {
        return Err("选区过小，请截取完整牌桌".into());
    }
    let url = capture::encode(image::imageops::crop_imm(&frame, x, y, w, h).to_image())?;
    Ok(Some(Selection {
        source,
        rect,
        size,
        url,
    }))
}
