mod classic;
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
#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    Any,
    Hand,
    Play,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Template {
    #[serde(default)]
    pub scope: Scope,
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
// 同一帧只索引一次高对比边缘。对低对比或极窄字形回退到普通滑窗。
struct Area {
    rect: Rect,
    region: usize,
    edges: Vec<(u32, u32)>,
}
impl Area {
    fn new(frame: &RgbImage, region: usize, rect: Rect) -> Result<Self, String> {
        let (l, t, w, h) = rect.pixels(frame.width(), frame.height())?;
        let mut edges = vec![];
        for y in t..t + h {
            for x in l..l + w.saturating_sub(4) {
                if frame.get_pixel(x, y)[1].abs_diff(frame.get_pixel(x + 4, y)[1]) >= 72 {
                    edges.push((x, y))
                }
            }
        }
        Ok(Self {
            rect,
            region,
            edges,
        })
    }
}
fn search(
    frame: &RgbImage,
    area: &Area,
    pattern: &RgbImage,
    label: &str,
    hits: &mut Vec<Hit>,
) -> Result<(), String> {
    let region = area.region;
    let (fw, fh) = frame.dimensions();
    let (l, t, rw, rh) = area.rect.pixels(fw, fh)?;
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
    let suited = crate::ledger::SUITS.iter().any(|&s| label.starts_with(s));
    let horizontal = suited && w > h;
    let split = h * 3 / 5;
    let edge = (0..h)
        .flat_map(|y| (0..w.saturating_sub(4)).map(move |x| (x, y)))
        .map(|(x, y)| {
            (
                pattern.get_pixel(x, y)[1].abs_diff(pattern.get_pixel(x + 4, y)[1]),
                x,
                y,
            )
        })
        .max();
    let candidates: Box<dyn Iterator<Item = (u32, u32)> + '_> = if let Some((155.., dx, dy)) = edge
    {
        Box::new(area.edges.iter().filter_map(move |&(a, b)| {
            let x = a.checked_sub(dx)?;
            let y = b.checked_sub(dy)?;
            (x >= l && y >= t && x + w <= l + rw && y + h <= t + rh).then_some((x, y))
        }))
    } else {
        Box::new((t..=t + rh - h).flat_map(|y| (l..=l + rw - w).map(move |x| (x, y))))
    };
    // 先检查分散在整个牌角的像素，减少重复白底和相邻字形带来的逐行计算。
    let probes: Vec<_> = (0..36)
        .map(|i| {
            let x = (i % 6 * 2 + 1) * w / 12;
            let y = (i / 6 * 2 + 1) * h / 12;
            (x, y, pattern.get_pixel(x, y))
        })
        .collect();
    'scan: for (x, y) in candidates {
        for (dx, dy, p) in [dark, light] {
            if diff(&frame.get_pixel(x + dx, y + dy).0, &p.0) > 210 {
                continue 'scan;
            }
        }
        let mut sample = 0;
        for &(dx, dy, p) in &probes {
            sample += diff(&frame.get_pixel(x + dx, y + dy).0, &p.0);
            if sample > 36 * 3 * 36 {
                continue 'scan;
            }
        }
        let mut sum = 0;
        let mut upper = 0;
        for row in 0..h {
            let start = (((y + row) * fw + x) * 3) as usize;
            let len = w as usize * 3;
            let offset = row as usize * len;
            let a = &frame.as_raw()[start..start + len];
            let b = &pattern.as_raw()[offset..offset + len];
            if horizontal {
                let mid = (w * 3 / 5 * 3) as usize;
                let rank = diff(&a[..mid], &b[..mid]);
                upper += rank;
                sum += rank + diff(&a[mid..], &b[mid..]);
            } else {
                sum += diff(a, b);
                if row + 1 == split {
                    upper = sum
                }
            }
            if sum > n * 22 {
                continue 'scan;
            }
        }
        // 横排手牌花色在右，竖排出牌花色在下。分别约束两部分误差。
        let rank_size = if horizontal {
            w * 3 / 5 * h * 3
        } else {
            split * w * 3
        };
        if suited && (upper > rank_size * 19 || sum - upper > (n - rank_size) * 13) {
            continue;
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
    Ok(())
}
fn suppress(mut hits: Vec<Hit>) -> Vec<Hit> {
    hits.sort_by_key(|a| {
        std::cmp::Reverse((
            a.score,
            crate::ledger::SUITS.iter().any(|&s| a.label.starts_with(s)),
        ))
    });
    let mut kept: Vec<Hit> = vec![];
    for hit in hits {
        let a = hit.rect;
        if let Some(best) = kept.iter_mut().find(|k| {
            let b = k.rect;
            (a.x + a.w / 2. - b.x - b.w / 2.).abs() < a.w.max(b.w) * 0.56
                && (a.y + a.h / 2. - b.y - b.h / 2.).abs() < a.h.max(b.h) * 0.56
        }) {
            // 手牌区与本家出牌区交叠。两种字高都命中同一个王时，优先归到出牌区。
            if best.region == 0
                && hit.region == 1
                && hit.score == 0
                && best.label == hit.label
                && matches!(hit.label.as_str(), "大王" | "小王")
            {
                *best = hit;
                continue;
            }
            // 同一位置两个花色得分相同，保留点数，避免按模板顺序猜花色。
            if best.score == hit.score && best.label != hit.label {
                if let (Some((a, Some(_))), Some((b, Some(_)))) = (
                    crate::ledger::parse_label(&best.label),
                    crate::ledger::parse_label(&hit.label),
                ) {
                    if a == b {
                        best.label = crate::ledger::RANKS[a].into()
                    }
                }
            }
        } else {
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
    if regions.len() != 5 || templates.len() > 120 {
        return Err("请检查区域或模板数量".into());
    }
    let frame = decode(&url, 8192)?;
    let patterns = compile(&templates)?;
    detect(&frame, &regions, &patterns, 0)
}

pub type Patterns = Vec<(String, RgbImage, Scope)>;
pub fn compile(templates: &[Template]) -> Result<Patterns, String> {
    if templates.len() > 120 {
        return Err("模板不能超过 120 个".into());
    }
    let mut result = vec![];
    for template in templates {
        if crate::ledger::parse_label(&template.label).is_none() {
            return Err("未知牌面".into());
        }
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
                template.scope,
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
    if patterns.is_empty() {
        return classic::read(frame, regions, skip).map(suppress);
    }
    let mut hits = vec![];
    for (i, rect) in regions.iter().enumerate().skip(skip) {
        let area = Area::new(frame, i, *rect)?;
        for (label, pattern, scope) in patterns {
            if (*scope == Scope::Hand && i != 0) || (*scope == Scope::Play && i == 0) {
                continue;
            }
            search(frame, &area, pattern, label, &mut hits)?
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
            search(&f, &Area::new(&f, 0, ALL).unwrap(), &p, "A", &mut hits).unwrap()
        }
        assert_eq!(suppress(hits).len(), 2);
        assert!(search(
            &f,
            &Area::new(&f, 0, ALL).unwrap(),
            &RgbImage::new(8, 8),
            "A",
            &mut vec![]
        )
        .is_err())
    }
    #[test]
    fn tied_suits_keep_only_rank() {
        let hits = ["♦A", "♥A", "A"].map(|label| Hit {
            region: 0,
            label: label.into(),
            score: 100,
            rect: ALL,
        });
        let kept = suppress(hits.into());
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].label, "A");
    }

    #[test]
    fn scopes_separate_overlapping_hand_and_play_areas() {
        let img = RgbImage::from_fn(56, 30, |x, y| {
            image::Rgb(
                [if (x < 23 && y < 21) || (x > 39 && y > 9) {
                    0
                } else {
                    255
                }; 3],
            )
        });
        let regions = [ALL, ALL];
        for (scope, region) in [(Scope::Play, 1), (Scope::Hand, 0)] {
            let patterns = vec![("♥A".to_string(), img.clone(), scope)];
            let hits = detect(&img, &regions, &patterns, 0).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].region, region);
            assert_eq!(hits[0].score, 100);
            assert_eq!(detect(&img, &regions, &patterns, 1).unwrap().len(), region);
        }
    }
}
