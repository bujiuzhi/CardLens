use base64::prelude::*;
use image::{ImageFormat, RgbaImage};
use serde::Serialize;
use std::io::Cursor;
use xcap::{Monitor, Window};

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}
fn permission(request: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    // 只在用户主动选择来源时请求一次，连续采样只检查权限。
    unsafe {
        static ASKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if !(CGPreflightScreenCaptureAccess()
            || request
                && !ASKED.swap(true, std::sync::atomic::Ordering::Relaxed)
                && CGRequestScreenCaptureAccess())
        {
            return Err("请在系统设置 → 隐私与安全性 → 屏幕与系统录音中允许牌镜，然后重启应用。也可导入图片。".into());
        }
    }
    Ok(())
}
#[derive(Serialize)]
pub struct Source {
    pub key: String,
    pub name: String,
}
const LOST: &str = "无法捕获，请展开目标窗口并检查屏幕录制权限，或重新选择来源。";
fn key(w: &Window) -> Option<String> {
    Some(format!("w-{}-{}", w.pid().ok()?, w.id().ok()?))
}
#[tauri::command]
pub async fn sources() -> Result<Vec<Source>, String> {
    permission(true)?;
    let mut list = Vec::new();
    for w in Window::all().map_err(|_| LOST)? {
        if w.pid().ok() == Some(std::process::id())
            || w.is_minimized().unwrap_or(true)
            || w.width().unwrap_or_default() < 120
        {
            continue;
        }
        if let (Some(key), Ok(name)) = (key(&w), w.title()) {
            if !name.trim().is_empty() {
                list.push(Source { key, name })
            }
        }
    }
    #[cfg(target_os = "macos")]
    for extra in crate::mac_capture::sources() {
        if !list.iter().any(|w| w.key == extra.key) {
            list.push(extra)
        }
    }
    list.sort_by_key(|s| !s.name.contains("掼蛋"));
    for (i, m) in Monitor::all().map_err(|_| LOST)?.iter().enumerate() {
        list.push(Source {
            key: format!("m-{}", m.id().map_err(|_| LOST)?),
            name: format!("屏幕 {} · 固定区域", i + 1),
        })
    }
    Ok(list)
}
// 使用同一套 xcap 桌面坐标，避免不同显示器的原点和缩放混用。
pub fn check_overlap(source: &str, rect: crate::vision::Rect) -> Result<(), String> {
    let monitor = Monitor::all()
        .map_err(|_| LOST)?
        .into_iter()
        .find(|m| m.id().is_ok_and(|id| format!("m-{id}") == source))
        .ok_or(LOST)?;
    let (x, y, w, h) = rect.pixels(
        monitor.width().map_err(|_| LOST)?,
        monitor.height().map_err(|_| LOST)?,
    )?;
    let l = monitor.x().map_err(|_| LOST)? as i64 + x as i64;
    let t = monitor.y().map_err(|_| LOST)? as i64 + y as i64;
    for win in Window::all().map_err(|_| LOST)? {
        if win.pid().ok() != Some(std::process::id()) || win.is_minimized().unwrap_or(false) {
            continue;
        }
        let a = win.x().map_err(|_| LOST)? as i64;
        let b = win.y().map_err(|_| LOST)? as i64;
        if a < l + w as i64
            && b < t + h as i64
            && a + win.width().map_err(|_| LOST)? as i64 > l
            && b + win.height().map_err(|_| LOST)? as i64 > t
        {
            return Err("牌镜窗口遮挡选区，请移出后核对继续，或改用窗口捕获".into());
        }
    }
    Ok(())
}
pub fn grab(source: &str) -> Result<RgbaImage, String> {
    permission(false)?;
    let frame = if source.starts_with("w-") {
        let visible = Window::all()
            .map_err(|_| LOST)?
            .into_iter()
            .find(|w| key(w).as_deref() == Some(source) && !w.is_minimized().unwrap_or(true));
        match visible {
            Some(window) => window.capture_image().map_err(|_| LOST)?,
            #[cfg(target_os = "macos")]
            None => crate::mac_capture::grab(source).ok_or(LOST)?,
            #[cfg(not(target_os = "macos"))]
            None => return Err(LOST.into()),
        }
    } else {
        Monitor::all()
            .map_err(|_| LOST)?
            .into_iter()
            .find(|m| m.id().is_ok_and(|id| format!("m-{id}") == source))
            .ok_or(LOST)?
            .capture_image()
            .map_err(|_| LOST)?
    };
    if frame
        .pixels()
        .step_by(17)
        .all(|p| p[3] == 0 || p.0[..3].iter().all(|c| *c < 9))
    {
        return Err("画面为空或受保护，请检查来源。".into());
    }
    Ok(frame)
}
#[tauri::command]
pub async fn snapshot(
    source: String,
    crop: Option<crate::vision::Rect>,
    size: Option<[u32; 2]>,
) -> Result<String, String> {
    let frame = grab(&source)?;
    if size.is_some_and(|[w, h]| frame.dimensions() != (w, h)) {
        return Err("来源尺寸已变化，请重新校准。".into());
    }
    let frame = if let Some(rect) = crop {
        let (x, y, w, h) = rect.pixels(frame.width(), frame.height())?;
        image::imageops::crop_imm(&frame, x, y, w, h).to_image()
    } else {
        frame
    };
    let mut buf = Cursor::new(Vec::new());
    frame
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|_| LOST)?;
    Ok(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(buf.into_inner())
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "仅在用户授权的本机掼蛋窗口执行"]
    fn live() {
        let list = tauri::async_runtime::block_on(sources()).unwrap();
        let s = list
            .iter()
            .find(|s| s.name == "掼蛋")
            .expect("未找到掼蛋窗口");
        for _ in 0..3 {
            let f = grab(&s.key).unwrap();
            println!("捕获尺寸 {:?}", f.dimensions());
        }
    }
}
