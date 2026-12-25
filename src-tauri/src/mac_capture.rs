// 已绑定的窗口在切换桌面后仍按进程与窗口 ID 抓取，不降级为整屏截图。
use crate::capture::Source;
use block2::RcBlock;
use image::RgbaImage;
use objc2::AnyThread;
use objc2_core_graphics::{CGDataProvider, CGImage};
use objc2_foundation::NSError;
use objc2_screen_capture_kit::{
    SCContentFilter, SCScreenshotManager, SCShareableContent, SCStreamConfiguration, SCWindow,
};
use std::{sync::mpsc::sync_channel, time::Duration};

const TIMEOUT: Duration = Duration::from_secs(3);
fn with_windows<T: Send + 'static>(
    read: impl Fn(&SCShareableContent) -> T + Send + Sync + 'static,
) -> Option<T> {
    if !objc2::available!(macos = 14.0) {
        return None;
    }
    let (tx, rx) = sync_channel(1);
    // 系统对象只在完成回调内借用，跨线程只传 Rust 数据。
    let callback = RcBlock::new(move |ptr: *mut SCShareableContent, error: *mut NSError| {
        let value = if error.is_null() {
            unsafe { ptr.as_ref() }.map(&read)
        } else {
            None
        };
        let _ = tx.send(value);
    });
    unsafe {
        SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(true,false,&callback)
    }
    rx.recv_timeout(TIMEOUT).ok().flatten()
}
fn key(w: &SCWindow) -> Option<String> {
    unsafe {
        let pid = w.owningApplication()?.processID();
        if pid <= 0 || pid as u32 == std::process::id() {
            return None;
        }
        Some(format!("w-{}-{}", pid, w.windowID()))
    }
}
// 一次读取当前空间的前后顺序。不要为下拉菜单枚举其他桌面或逐窗重复查询窗口列表。
pub fn sources() -> Option<Vec<Source>> {
    use objc2_core_foundation::{
        CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect,
    };
    use objc2_core_graphics::{
        CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    };
    let raw = CGWindowListCopyWindowInfo(
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
        0,
    )?;
    // CoreGraphics 返回的每项都是以 CFString 为键、CF 对象为值的窗口描述字典。
    let windows =
        unsafe { CFRetained::cast_unchecked::<CFArray<CFDictionary<CFString, CFType>>>(raw) };
    Some(
        windows
            .iter()
            .filter_map(|w| {
                let field = |key: &str| w.get(&CFString::from_str(key));
                let number = |key: &str| field(key)?.downcast_ref::<CFNumber>()?.as_i32();
                let pid = number("kCGWindowOwnerPID")?;
                if pid <= 0
                    || pid as u32 == std::process::id()
                    || number("kCGWindowLayer")? != 0
                    || number("kCGWindowSharingState")? == 0
                    || field("kCGWindowAlpha")?
                        .downcast_ref::<CFNumber>()?
                        .as_f64()?
                        <= 0.
                {
                    return None;
                }
                let bounds = field("kCGWindowBounds")?;
                let dict = bounds.downcast_ref::<CFDictionary>()?;
                let mut rect = CGRect::default();
                if !unsafe { CGRectMakeWithDictionaryRepresentation(Some(dict), &mut rect) }
                    || rect.size.width < 120.
                    || rect.size.height < 90.
                {
                    return None;
                }
                let title = field("kCGWindowName")?
                    .downcast_ref::<CFString>()?
                    .to_string();
                let name = title.trim();
                if name.is_empty() || system_layer(pid) {
                    return None;
                }
                let id = number("kCGWindowNumber")?;
                Some(Source {
                    key: format!("w-{pid}-{id}"),
                    name: name.into(),
                })
            })
            .collect(),
    )
}

pub fn system_layer(pid: i32) -> bool {
    objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .and_then(|app| app.bundleIdentifier())
        .is_some_and(|id| {
            matches!(
                id.to_string().as_str(),
                "com.apple.dock" | "com.apple.WindowManager" | "com.apple.systemuiserver"
            )
        })
}
fn pixels(img: &CGImage) -> Option<RgbaImage> {
    let image = Some(img);
    let (w, h, stride) = (
        CGImage::width(image),
        CGImage::height(image),
        CGImage::bytes_per_row(image),
    );
    if w == 0
        || h == 0
        || w > 8192
        || h > 8192
        || w * h > 24000000
        || CGImage::bits_per_pixel(image) != 32
        || stride < w * 4
    {
        return None;
    }
    let provider = CGImage::data_provider(image)?;
    let raw = CGDataProvider::data(Some(&provider))?.to_vec();
    let mut rgba = Vec::with_capacity(w * h * 4);
    for row in raw.chunks_exact(stride).take(h) {
        for pixel in row[..w * 4].as_chunks::<4>().0 {
            rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]])
        }
    }
    RgbaImage::from_raw(w as u32, h as u32, rgba)
}
pub fn grab(id: &str) -> Option<RgbaImage> {
    let id = id.to_owned();
    let rx = with_windows(move |list| unsafe {
        let w = list
            .windows()
            .iter()
            .find(|w| key(w).as_ref() == Some(&id))?;
        let filter =
            SCContentFilter::initWithDesktopIndependentWindow(SCContentFilter::alloc(), &w);
        let config = SCStreamConfiguration::new();
        let scale = filter.pointPixelScale() as f64;
        let size = w.frame().size;
        config.setWidth((size.width * scale).round() as usize);
        config.setHeight((size.height * scale).round() as usize);
        config.setPixelFormat(u32::from_be_bytes(*b"BGRA"));
        config.setIgnoreShadowsSingleWindow(true);
        config.setShowsCursor(false);
        let (tx, rx) = sync_channel(1);
        let callback = RcBlock::new(move |ptr: *mut CGImage, error: *mut NSError| {
            let image = if error.is_null() {
                ptr.as_ref().and_then(pixels)
            } else {
                None
            };
            let _ = tx.send(image);
        });
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            &filter,
            &config,
            Some(&callback),
        );
        Some(rx)
    })??;
    rx.recv_timeout(TIMEOUT).ok().flatten()
}
