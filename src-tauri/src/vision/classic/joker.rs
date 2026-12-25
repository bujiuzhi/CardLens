// 微信经典场大小王。按实拍牌角的字高归一化，检测笔画和留白，
// 不要求缩放后的 J、O、K 仍是三个独立连通块。
use super::{Hit, Rect, RgbImage};

struct Corner<'a> {
    img: &'a RgbImage,
    bounds: (u32, u32, u32, u32),
    x: f32,
    y: f32,
    line: f32,
    red: bool,
}

impl Corner<'_> {
    // 原点是 J 的中心。只看当前识别区，不能借用其他座位的像素。
    fn pixel(&self, dx: f32, dy: f32) -> Option<[u8; 3]> {
        let x = (self.x + dx * self.line).floor() as u32;
        let y = (self.y + dy * self.line).floor() as u32;
        let (l, t, w, h) = self.bounds;
        if x < l || x >= l + w || y < t || y >= t + h {
            return None;
        }
        Some(self.img.get_pixel(x, y).0)
    }

    fn valid(&self) -> bool {
        let Some([_, white, _]) = self.pixel(-0.2, -0.14) else {
            return false;
        };
        if white < 85 {
            return false;
        }
        let paper = |x, y| {
            self.pixel(x, y)
                .is_some_and(|[_, g, _]| g.abs_diff(white) < 35)
        };
        let ink = |x, y| {
            self.pixel(x, y).is_some_and(|[r, g, b]| {
                g < white.saturating_sub(36)
                    && if self.red {
                        r.saturating_sub(g) > 24
                    } else {
                        r.abs_diff(g) < 23 && b.abs_diff(g) < 32
                    }
            })
        };
        // J 竖笔、左弯钩及两侧留白。普通 J 的字高约为这里的两倍。
        if [-0.29, -0.14, 0., 0.14, 0.25]
            .iter()
            .filter(|&&y| ink(0.10, y) && paper(-0.19, y) && paper(0.37, y))
            .count()
            < 4
            || ![0.36, 0.40, 0.44].iter().any(|&y| ink(-0.16, y))
        {
            return false;
        }
        // 只露出上半个 O 也能核对两侧同色弧线及空心。
        let arcs = |ys: &[f32]| {
            ys.iter()
                .filter(|&&y| ink(-0.32, y) && ink(0.32, y) && paper(0., y))
                .count()
        };
        if arcs(&[0.80, 0.86, 0.92, 0.98, 1.04, 1.1]) < 2 {
            return false;
        }
        // 完整牌面还应具备 O 下半部与 K 竖笔、交叉笔画。
        if arcs(&[1.14, 1.2, 1.26, 1.32]) >= 2
            && [1.92, 2.03, 2.16, 2.29, 2.4]
                .iter()
                .filter(|&&y| ink(-0.25, y))
                .count()
                >= 3
            && [2.05, 2.12, 2.19].iter().any(|&y| ink(-0.04, y))
        {
            return true;
        }
        // 叠牌或操作提示挡住 K 时，额外核对右方人物头饰：上方留白，
        // 下方同时有深色轮廓和亮色间隙。托管压暗时仍使用相对对比度。
        let mut dark = 0;
        let mut bright = 0;
        for column in 0..12 {
            let x = 1.3 + column as f32 * 0.1;
            if !paper(x, 0.) {
                return false;
            }
            for dy in [0.45, 0.55, 0.65, 0.75, 0.85] {
                let Some([_, g, _]) = self.pixel(x, dy) else {
                    return false;
                };
                dark += usize::from(g < white.saturating_sub(45));
                bright += usize::from(g.abs_diff(white) < 25);
            }
        }
        dark >= 8 && bright >= 8
    }
}

// 用竖笔的上沿定位，不依赖连通块。缩小或压暗后 J、O 和下方牌边可能全部粘连。
// 一条竖笔至少跨两条采样线，先用左右留白过滤桌面和整片深色背景。
pub(super) fn read(
    img: &RgbImage,
    zone: Rect,
    region: usize,
    unit: f32,
    hits: &mut Vec<Hit>,
) -> Result<(), String> {
    let bounds = zone.pixels(img.width(), img.height())?;
    let (l, t, w, h) = bounds;
    let line = unit
        * match region {
            0 => 33.,
            1 => 26.5,
            _ => 24.5,
        };
    let step = ((line * 0.25).round() as u32).max(1);
    let side = (line * 0.28).round() as u32;
    if w <= 2 * side || h < step * 4 {
        return Ok(());
    }
    let green = |x, y| img.get_pixel(x, y)[1];
    for row in (t + step..t + h - 2 * step).step_by(step as usize) {
        let mut col = l + side;
        while col < l + w - side {
            let [r, g, b] = img.get_pixel(col, row).0;
            let red = r.saturating_sub(g) > 24;
            if g > 125
                || (!red && (r.abs_diff(g) > 23 || b.abs_diff(g) > 32))
                || green(col - side, row) < g + 36
                || green(col + side, row) < g + 36
                || green(col, row + step) > g + 32
            {
                col += 1;
                continue;
            }
            let mut right = col + 1;
            while right < col + side && green(right, row) < g + 36 {
                right += 1;
            }
            let center = (col + right) / 2;
            let x = (col + right) as f32 * 0.5 - 0.1 * line;
            col = right;
            let mut top = row;
            while top > t && row - top < step * 3 && green(center, top - 1) < g + 40 {
                top -= 1;
            }
            if top == t || row - top >= step * 3 {
                continue;
            }
            let y = top as f32 + 0.5 * line;
            let corner = Corner {
                img,
                bounds,
                x,
                y,
                line,
                red,
            };
            // 字母外框取整和重采样各会偏移约半个像素。只校正定位，不降低笔画要求。
            if [0., -0.75, 0.75].iter().any(|&dx| {
                [0., -0.75, 0.75].iter().any(|&dy| {
                    Corner {
                        x: x + dx,
                        y: y + dy,
                        ..corner
                    }
                    .valid()
                })
            }) {
                let iw = img.width() as f64;
                let ih = img.height() as f64;
                // 同列两张王只隔约两个字高，去重仅使用 J 的包围框。
                hits.push(Hit {
                    region,
                    label: if red { "大王" } else { "小王" }.into(),
                    score: 0,
                    rect: Rect {
                        x: (x - 0.3 * line) as f64 / iw,
                        y: top as f64 / ih,
                        w: 0.6 * line as f64 / iw,
                        h: line as f64 / ih,
                    },
                });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;
    const ZONE: Rect = Rect {
        x: 0.,
        y: 0.,
        w: 1.,
        h: 1.,
    };
    // 用简单笔画构造正反样本，避免把用户的牌局画面作为测试资源。
    fn draw(img: &mut RgbImage, top: u32, red: bool, letters: u8, crown: bool) {
        let mut bar = |x, y, w, h| {
            for row in top + y..top + y + h {
                for col in x..x + w {
                    img.put_pixel(
                        col,
                        row,
                        Rgb(if red { [164, 35, 23] } else { [22, 21, 25] }),
                    );
                }
            }
        };
        bar(34, 0, 18, 3);
        bar(40, 0, 7, 30);
        bar(31, 25, 6, 6);
        bar(34, 29, 10, 4);
        if letters >= 2 {
            bar(26, 41, 7, 20);
            bar(48, 41, 7, 20);
            bar(30, 36, 21, 6);
            bar(30, 60, 21, 4);
        }
        if letters >= 3 {
            bar(29, 72, 7, 33);
            for n in 0..16 {
                bar(35 + n, 87 - n, 5, 2);
                bar(35 + n, 87 + n, 5, 2);
            }
        }
        if crown {
            bar(85, 29, 6, 16);
            bar(99, 32, 9, 14);
        }
    }
    fn labels(img: &RgbImage) -> Vec<String> {
        let mut hits = Vec::new();
        read(img, ZONE, 0, 1., &mut hits).unwrap();
        crate::vision::suppress(hits)
            .into_iter()
            .map(|h| h.label)
            .collect()
    }
    #[test]
    fn isolated_j_and_incomplete_letters_are_not_jokers() {
        for red in [true, false] {
            for (letters, crown) in [(1, false), (1, true), (2, false)] {
                let mut img = RgbImage::from_pixel(140, 160, Rgb([235; 3]));
                draw(&mut img, 12, red, letters, crown);
                assert!(labels(&img).is_empty());
            }
        }
    }
    #[test]
    fn stacked_jokers_keep_separate_corners() {
        for red in [true, false] {
            let mut img = RgbImage::from_pixel(140, 210, Rgb([235; 3]));
            draw(&mut img, 12, red, 2, true);
            draw(&mut img, 77, red, 3, false);
            let name = if red { "大王" } else { "小王" };
            assert_eq!(labels(&img), [name, name]);
        }
    }
}
