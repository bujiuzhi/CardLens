use base64::prelude::*;
use image::{
    imageops::{resize, FilterType},
    RgbImage,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize, Debug)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
impl Rect {
    // 坐标相对图像，负屏幕原点与窗口移动不参与像素换算。
    pub fn pixels(self, w: u32, h: u32) -> Result<(u32, u32, u32, u32), String> {
        let Self { x, y, w: rw, h: rh } = self;
        if !(x >= 0. && y >= 0. && rw > 0. && rh > 0. && x + rw <= 1.000001 && y + rh <= 1.000001) {
            return Err("请重新框选有效区域".into());
        }
        let px = |a: f64, b: u32| (a * b as f64).round() as u32;
        let (l, t) = (px(x, w), px(y, h));
        let (r, b) = (px(x + rw, w), px(y + rh, h));
        if l >= r || t >= b {
            return Err("选区过小".into());
        }
        Ok((l, t, r - l, b - t))
    }
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Template {
    pub label: String,
    pub url: String,
}
#[derive(Serialize, Debug)]
pub struct Hit {
    pub region: usize,
    pub label: String,
    score: u32,
    rect: Rect,
}

pub fn decode(url: &str, max: u32) -> Result<RgbImage, String> {
    let err = "图片无效或尺寸过大";
    let bytes = BASE64_STANDARD
        .decode(url.split_once(',').ok_or(err)?.1)
        .map_err(|_| err)?;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| err)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(max);
    limits.max_image_height = Some(max);
    let mut reader = reader;
    reader.limits(limits);
    Ok(reader.decode().map_err(|_| err)?.into_rgb8())
}
// 用最深和最浅的像素优先排除背景，再对整个牌角计算 RGB 平均绝对误差。
fn search(
    frame: &RgbImage,
    region: usize,
    area: Rect,
    pattern: &RgbImage,
    label: &str,
    hits: &mut Vec<Hit>,
) -> Result<(), String> {
    let (fw, fh) = frame.dimensions();
    let (l, t, rw, rh) = area.pixels(fw, fh)?;
    let (w, h) = pattern.dimensions();
    if w > rw || h > rh {
        return Ok(());
    }
    let brightness = |p: &image::Rgb<u8>| p.0.iter().map(|v| *v as u16).sum::<u16>();
    let dark = pattern
        .enumerate_pixels()
        .min_by_key(|p| brightness(p.2))
        .unwrap();
    let light = pattern
        .enumerate_pixels()
        .max_by_key(|p| brightness(p.2))
        .unwrap();
    if brightness(light.2) - brightness(dark.2) < 150 {
        return Err("牌角对比度不足，请框住完整点数和少量背景".into());
    }
    let diff = |a: &[u8], b: &[u8]| {
        a.iter()
            .zip(b)
            .map(|(x, y)| x.abs_diff(*y) as u32)
            .sum::<u32>()
    };
    let n = w * h * 3;
    for y in t..=t + rh - h {
        'scan: for x in l..=l + rw - w {
            for (dx, dy, p) in [dark, light] {
                if diff(&frame.get_pixel(x + dx, y + dy).0, &p.0) > 210 {
                    continue 'scan;
                }
            }
            let mut sum = 0;
            for row in 0..h {
                let start = (((y + row) * fw + x) * 3) as usize;
                let len = w as usize * 3;
                let offset = row as usize * len;
                sum += diff(
                    &frame.as_raw()[start..start + len],
                    &pattern.as_raw()[offset..offset + len],
                );
                if sum > n * 22 {
                    continue 'scan;
                }
            }
            if hits.len() >= 10000 {
                return Err("候选太多，请缩小区域或重新标注".into());
            }
            hits.push(Hit {
                region,
                label: label.into(),
                score: 100 - (sum * 100 / (255 * n)),
                rect: Rect {
                    x: x as f64 / fw as f64,
                    y: y as f64 / fh as f64,
                    w: w as f64 / fw as f64,
                    h: h as f64 / fh as f64,
                },
            });
        }
    }
    Ok(())
}
fn suppress(mut hits: Vec<Hit>) -> Vec<Hit> {
    hits.sort_by_key(|a| std::cmp::Reverse(a.score));
    let mut kept: Vec<Hit> = vec![];
    for hit in hits {
        let a = hit.rect;
        if !kept.iter().any(|k| {
            let b = k.rect;
            (a.x + a.w / 2. - b.x - b.w / 2.).abs() < a.w.max(b.w) * 0.56
                && (a.y + a.h / 2. - b.y - b.h / 2.).abs() < a.h.max(b.h) * 0.56
        }) {
            kept.push(hit)
        }
    }
    kept.sort_by_key(|h| (h.region, (h.rect.x * 10000.) as u32));
    kept
}
#[tauri::command]
pub async fn recognize(
    url: String,
    regions: Vec<Rect>,
    templates: Vec<Template>,
) -> Result<Vec<Hit>, String> {
    if regions.len() != 5 || templates.is_empty() || templates.len() > 60 {
        return Err("请检查区域或模板数量".into());
    }
    let frame = decode(&url, 8192)?;
    let patterns = compile(&templates)?;
    detect(&frame, &regions, &patterns, 0)
}

pub type Patterns = Vec<(String, RgbImage)>;
pub fn compile(templates: &[Template]) -> Result<Patterns, String> {
    if templates.is_empty() || templates.len() > 60 {
        return Err("请先标注牌角".into());
    }
    let mut result = vec![];
    for template in templates {
        let img = decode(&template.url, 160)?;
        if img.width() < 5 || img.height() < 7 {
            return Err("牌角过小".into());
        }
        for scale in [1., 0.9, 1.1] {
            result.push((
                template.label.clone(),
                resize(
                    &img,
                    (img.width() as f64 * scale).round() as u32,
                    (img.height() as f64 * scale).round() as u32,
                    FilterType::Triangle,
                ),
            ));
        }
    }
    Ok(result)
}
pub fn detect(
    frame: &RgbImage,
    regions: &[Rect],
    patterns: &Patterns,
    skip: usize,
) -> Result<Vec<Hit>, String> {
    let mut hits = vec![];
    for (label, pattern) in patterns {
        for (i, area) in regions.iter().enumerate().skip(skip) {
            search(frame, i, *area, pattern, label, &mut hits)?
        }
    }
    Ok(suppress(hits))
}
#[cfg(test)]
mod tests {
    use super::*;
    const ALL: Rect = Rect {
        x: 0.,
        y: 0.,
        w: 1.,
        h: 1.,
    };
    #[test]
    fn retina() {
        assert_eq!(
            Rect {
                x: 0.5,
                w: 0.5,
                ..ALL
            }
            .pixels(1800, 1100)
            .unwrap(),
            (900, 0, 900, 1100)
        );
        assert!(Rect { x: -0.1, ..ALL }.pixels(30, 30).is_err());
    }
    #[test]
    fn adjacent() {
        let p = RgbImage::from_fn(10, 12, |x, y| {
            image::Rgb([if x == y || x == 5 { 0 } else { 255 }; 3])
        });
        let mut f = RgbImage::new(40, 20);
        for x in [4, 14] {
            image::imageops::replace(&mut f, &p, x, 4)
        }
        let mut hits = vec![];
        for _ in 0..2 {
            search(&f, 0, ALL, &p, "A", &mut hits).unwrap()
        }
        assert_eq!(suppress(hits).len(), 2);
        assert!(search(&f, 0, ALL, &RgbImage::new(8, 8), "A", &mut vec![]).is_err())
    }
}
