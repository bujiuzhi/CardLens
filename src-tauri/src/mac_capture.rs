// xcap 的当前桌面列表会漏掉其他空间的微信小程序。补充系统允许共享的独立窗口，
// 每次抓取都重新验证进程与窗口 ID，绝不降级为整屏截图。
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
pub fn sources() -> Vec<Source> {
    with_windows(|list| unsafe {
        list.windows()
            .iter()
            .filter_map(|w| {
                if w.frame().size.width < 120. || w.frame().size.height < 90. {
                    return None;
                }
                let name = w.title()?.to_string();
                if name.trim().is_empty() {
                    return None;
                }
                Some(Source {
                    key: key(&w)?,
                    name,
                })
            })
            .collect()
    })
    .unwrap_or_default()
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
