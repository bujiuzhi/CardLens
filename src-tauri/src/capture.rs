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
pub(crate) fn permission(request: bool) -> Result<(), String> {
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
const LOST: &str = "看不到牌桌。请展开游戏窗口，检查录屏权限或重新选窗。";
pub(crate) fn key(w: &Window) -> Option<String> {
    Some(format!("w-{}-{}", w.pid().ok()?, w.id().ok()?))
}
#[tauri::command]
pub async fn sources() -> Result<Vec<Source>, String> {
    permission(true)?;
    #[cfg(target_os = "macos")]
    return crate::mac_capture::sources().ok_or_else(|| LOST.into());
    #[cfg(not(target_os = "macos"))]
    visible_windows()
}
#[cfg(not(target_os = "macos"))]
fn visible_windows() -> Result<Vec<Source>, String> {
    let mut list = Vec::new();
    for w in Window::all().map_err(|_| LOST)? {
        if w.pid().ok() == Some(std::process::id())
            || w.is_minimized().unwrap_or(true)
            || w.width().unwrap_or_default() < 120
            || w.height().unwrap_or_default() < 90
        {
            continue;
        }
        if let (Some(key), Ok(name)) = (key(&w), w.title()) {
            if !name.trim().is_empty() {
                list.push(Source { key, name })
            }
        }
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
            return Err("牌镜挡住了牌桌，请移开牌镜再继续。".into());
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
        return Err("没看到游戏画面，请展开窗口后重新选择。".into());
    }
    Ok(frame)
}
#[tauri::command]
pub async fn snapshot(
    source: String,
    crop: Option<crate::vision::Rect>,
    size: Option<[u32; 2]>,
) -> Result<String, String> {
    encode(capture_region(source, crop, size, false)?)
}

// 系统窗口边框偶尔变化几像素。仅免标注整窗允许这种偏差；屏幕选区和
// 固定像素模板继续严格检查，避免把邻窗画面或错位模板纳入识别。
pub(crate) fn size_matches(
    source: &str,
    rect: Option<crate::vision::Rect>,
    size: [u32; 2],
    actual: (u32, u32),
    builtin: bool,
) -> bool {
    actual == (size[0], size[1])
        || (builtin
            && source.starts_with("w-")
            && rect.is_some_and(|r| r.x == 0. && r.y == 0. && r.w == 1. && r.h == 1.)
            && actual.0.abs_diff(size[0]) <= 4
            && actual.1.abs_diff(size[1]) <= 4)
}

fn capture_region(
    source: String,
    crop: Option<crate::vision::Rect>,
    size: Option<[u32; 2]>,
    builtin: bool,
) -> Result<RgbaImage, String> {
    if source.starts_with("m-") {
        check_overlap(&source, crop.ok_or("请先在桌面框选牌桌")?)?;
    }
    let frame = grab(&source)?;
    if size.is_some_and(|size| !size_matches(&source, crop, size, frame.dimensions(), builtin)) {
        return Err("游戏窗口大小变了，请重新框选牌桌。".into());
    }
    let frame = if let Some(rect) = crop {
        let (x, y, w, h) = rect.pixels(frame.width(), frame.height())?;
        if (w, h) == frame.dimensions() {
            frame
        } else {
            image::imageops::crop_imm(&frame, x, y, w, h).to_image()
        }
    } else {
        frame
    };
    Ok(frame)
}

// 免标注预览只采集一次。直接识别原始像素，避免整幅 PNG 在前后端间往返和重复解码。
#[tauri::command]
pub async fn preview_table(
    source: String,
    crop: crate::vision::Rect,
    size: [u32; 2],
    regions: [crate::vision::Rect; 5],
) -> Result<(String, Vec<crate::vision::Hit>, Option<crate::rounds::Cues>), String> {
    let frame = capture_region(source, Some(crop), Some(size), true)?;
    let rgb = image::DynamicImage::ImageRgba8(frame).into_rgb8();
    let hits = crate::vision::detect(&rgb, &regions, &vec![], 0)?;
    // 系统文字识别首次加载可能耗时数秒。只允许一帧在途，与 PNG 编码并行，
    // 超时的阶段结果直接丢弃，不能套用到之后的牌局。
    let rgb = std::sync::Arc::new(rgb);
    let cues = cfg!(target_os = "macos").then(|| {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        };
        static READING: AtomicBool = AtomicBool::new(false);
        let (tx, rx) = mpsc::channel();
        if !READING.swap(true, Ordering::AcqRel) {
            let image = rgb.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let result = crate::rounds::read(&image, true);
                READING.store(false, Ordering::Release);
                let _ = tx.send(result);
            });
        }
        rx
    });
    let mut buf = Cursor::new(Vec::new());
    rgb.write_to(&mut buf, ImageFormat::Png).map_err(|_| LOST)?;
    let cues = cues.map(|rx| {
        rx.recv_timeout(std::time::Duration::from_millis(170))
            .unwrap_or_default()
    });
    Ok((
        format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(buf.into_inner())
        ),
        hits,
        cues,
    ))
}
pub(crate) fn encode(frame: RgbaImage) -> Result<String, String> {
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
    fn tolerate_only_small_builtin_window_drift() {
        let full = crate::vision::Rect {
            x: 0.,
            y: 0.,
            w: 1.,
            h: 1.,
        };
        let check = |source: &str, rect, actual, builtin| {
            size_matches(source, Some(rect), [1920, 1143], actual, builtin)
        };
        assert!(check("w-1", full, (1922, 1143), true));
        assert!(!check("w-1", full, (1922, 1143), false));
        assert!(!check("m-1", full, (1922, 1143), true));
        assert!(!check(
            "w-1",
            crate::vision::Rect { w: 0.9, ..full },
            (1922, 1143),
            true
        ));
        assert!(!check("w-1", full, (1920, 1080), true));
    }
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
