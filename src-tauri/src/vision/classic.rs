// 微信掼蛋经典牌角：手牌的花色在点数右方，出牌在下方。
// 只分析当前帧的笔画与几何关系，不读取配置库、训练图或系统字体。
use super::{Hit, Rect};
use image::RgbImage;

#[derive(Debug)]
struct Ink {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    red: bool,
    density: f32,
    cells: [[f32; 3]; 5],
    shoulder: f32,
}
impl Ink {
    fn cx(&self) -> f32 {
        self.x as f32 + self.w as f32 * 0.5
    }
    fn cy(&self) -> f32 {
        self.y as f32 + self.h as f32 * 0.5
    }
    fn ratio(&self) -> f32 {
        self.w as f32 / self.h as f32
    }
    fn rank(&self) -> Option<&'static str> {
        if !(0.46..0.99).contains(&self.ratio()) || !(0.27..0.69).contains(&self.density) {
            return None;
        }
        let [top, high, mid, low, base] = self.cells;
        // 按上下横画、两侧竖画、腰部开口分组，拒绝不符合结构的杂字。
        if self.ratio() > 0.74 && high[0] > 0.43 && high[2] < 0.37 && mid[1] > 0.45 {
            return Some("K");
        }
        if self.ratio() > 0.74 && top[0] < 0.26 && top[2] < 0.28 && high[1] > 0.52 {
            return Some("A");
        }
        if top[0] > 0.55 && top[2] > 0.55 && low[1] > 0.57 && base[2] < 0.30 {
            return Some("7");
        }
        if base[0] > 0.62 && base[1] > 0.58 && base[2] > 0.6 && mid[0] < 0.30 {
            return Some("2");
        }
        if top[0] < 0.26 && top[1] > 0.36 {
            if mid[0] < 0.2 && low[0] < 0.25 && base[0] > 0.42 {
                return Some("J");
            }
            if low[1] > 0.38 && low[2] > 0.4 && base[0] < 0.28 {
                return Some("4");
            }
        }
        if high[0] > 0.48 && low[0] > 0.42 {
            if high[2] < 0.46 && mid[0] > 0.6 && low[2] > 0.5 {
                return Some("6");
            }
            if mid[1] > 0.48 && mid[0] < 0.75 {
                return Some("8");
            }
            if mid[2] > 0.41 && high[2] > 0.4 && low[1] > 0.35 && base[0] < 0.42 {
                return Some("Q");
            }
        }
        if high[0] > 0.55 && high[2] > 0.4 && low[0] < 0.43 && low[2] > 0.56 {
            return Some("9");
        }
        if low[2] > 0.55 && high[0] < 0.5 {
            if high[2] < 0.25 && top[1] > 0.49 && mid[0] > 0.24 {
                return Some("5");
            }
            if mid[0] < 0.24 && mid[1] > 0.4 && high[2] > 0.4 {
                return Some("3");
            }
        }
        None
    }
    // 叠放的 Q 尾部被下一张截短。上半部中空，下部有跨过中线的斜笔。
    fn hand_q(&self, unit: f32) -> bool {
        let [_, high, mid, low, base] = self.cells;
        (59.0..74.0).contains(&(self.h as f32 / unit))
            && (0.60..0.79).contains(&self.ratio())
            && high[1] < 0.18
            && mid[1] < 0.24
            && high[2] > 0.44
            && mid[2] > 0.48
            && low[0] > 0.53
            && low[1] > 0.36
            && low[2] > 0.42
            && base[1] > 0.30
            && base[2] > 0.39
    }
    fn suit(&self) -> Option<&'static str> {
        // 经典场用红色空心星标记红桃级牌。按实体花色记账，不能按代用点数扣牌。
        if self.red
            && (0.99..1.17).contains(&self.ratio())
            && (0.15..0.32).contains(&self.density)
            && self.cells[2][1] < 0.25
            // 缩小后空心星底边只有一两行像素，保留两角和空心约束。
            && (self.cells[4][1] > 0.25 || (self.w<=22 && self.cells[4][1]>0.18 && self.cells[4][0]>0.2 && self.cells[4][2]>0.2))
            && self.cells[0][0] + self.cells[0][2] < 0.33
        {
            return Some("♥");
        }
        if !(0.8..1.27).contains(&self.ratio()) || !(0.4..0.83).contains(&self.density) {
            return None;
        }
        let [top, upper, middle, lower, bottom] = self.cells;
        if middle[1] < 0.7 || bottom[1] < 0.32 {
            return None;
        }
        if self.red {
            if top[0] + top[2] > 0.8 && upper[0] > 0.7 && lower[1] > 0.7 {
                return Some("♥");
            }
            if top[0] + top[2] < 0.45 && lower[0] + lower[2] < 1.25 && middle[0] + middle[2] > 1.15
            {
                return Some("♦");
            }
        } else if lower[0] + lower[2] > 1.42 && bottom[0] + bottom[2] < 1.13 {
            if self.shoulder < 0.57 {
                return Some("♣");
            }
            if self.shoulder > 0.62 {
                return Some("♠");
            }
        }
        None
    }
}

// 在识别区内做八连通分割。哨兵边缘避免逐点越界检查，巨型背景不参与分类。
fn components(img: &RgbImage, area: Rect, unit: f32, dim: bool) -> Result<Vec<Ink>, String> {
    let (x, y, w, h) = area.pixels(img.width(), img.height())?;
    let (x, y, w, h) = (x as usize, y as usize, w as usize, h as usize);
    let stride = w + 2;
    let (green, blue, black) = if dim { (65, 70, 60) } else { (115, 130, 112) };
    let mut mask = vec![0u8; stride * (h + 2)];
    for row in 0..h {
        let offset = ((y + row) * img.width() as usize + x) * 3;
        for (i, p) in img.as_raw()[offset..offset + w * 3]
            .chunks_exact(3)
            .enumerate()
        {
            if p[1] < green && p[2] < blue && (p[0] < black || p[0] as i32 - p[1] as i32 > 29) {
                mask[(row + 1) * stride + 1 + i] = 1;
            }
        }
    }
    let mut out = Vec::new();
    let mut queue = Vec::new();
    for seed in stride + 1..(h + 1) * stride {
        if mask[seed] == 0 {
            continue;
        }
        mask[seed] = 0;
        queue.clear();
        queue.push(seed);
        let (mut l, mut t, mut r, mut b) = (stride, h + 1, 0usize, 0usize);
        let mut pos = 0;
        while pos < queue.len() {
            let i = queue[pos];
            pos += 1;
            // 超出最大牌角尺寸的背景只需遍历，丢弃已经处理的队列前缀。
            if pos >= 16384
                && ((r.saturating_sub(l) as f32) > 75. * unit
                    || (b.saturating_sub(t) as f32) > 72. * unit)
            {
                queue.drain(..pos);
                pos = 0;
            }
            l = l.min(i % stride);
            r = r.max(i % stride);
            t = t.min(i / stride);
            b = b.max(i / stride);
            for j in [
                i - stride - 1,
                i - stride,
                i - stride + 1,
                i - 1,
                i + 1,
                i + stride - 1,
                i + stride,
                i + stride + 1,
            ] {
                if mask[j] != 0 {
                    mask[j] = 0;
                    queue.push(j);
                }
            }
        }
        let (cw, ch) = (r - l + 1, b - t + 1);
        if !(12.0..75.0).contains(&(cw as f32 / unit))
            || !(16.0..72.0).contains(&(ch as f32 / unit))
        {
            continue;
        }
        let mut red = 0;
        let mut cells = [[0.; 3]; 5];
        let mut shoulder = 0;
        for &i in &queue {
            let (u, v) = (i % stride - l, i / stride - t);
            cells[v * 5 / ch][u * 3 / cw] += 1.;
            if v * 4 >= ch && v * 8 < ch * 3 {
                shoulder += 1;
            }
            let p = img.get_pixel((x + l + u - 1) as u32, (y + t + v - 1) as u32);
            if p[0] as i32 - p[1] as i32 > 24 {
                red += 1
            }
        }
        for (i, row) in cells.iter_mut().enumerate() {
            let rows = ((i + 1) * ch).div_ceil(5) - (i * ch).div_ceil(5);
            for (j, value) in row.iter_mut().enumerate() {
                let cols = ((j + 1) * cw).div_ceil(3) - (j * cw).div_ceil(3);
                *value /= (cols * rows) as f32;
            }
        }
        out.push(Ink {
            x: x + l - 1,
            y: y + t - 1,
            w: cw,
            h: ch,
            red: red * 2 > queue.len(),
            cells,
            density: queue.len() as f32 / (cw * ch) as f32,
            shoulder: shoulder as f32 / (cw * ((ch * 3).div_ceil(8) - ch.div_ceil(4))) as f32,
        });
        if out.len() > 512 {
            return Err("画面过于复杂，请缩小选区".into());
        }
    }
    Ok(out)
}

// 右家单张的小花色会被灰色出牌按钮挡住。从同张牌大图案的上尖角
// 核对红方块。只取出牌区内部像素，避免裁剪或缓存变化影响判断。
fn covered_diamond(img: &RgbImage, zone: Rect, rank: &Ink, unit: f32) -> bool {
    if !rank.red {
        return false;
    }
    let sample = |dx: f32, dy: f32| {
        let x = (rank.cx() + dx * unit).round() as u32;
        let y = (rank.cy() + dy * unit).round() as u32;
        if x as f64 >= (zone.x + zone.w) * img.width() as f64
            || y as f64 >= (zone.y + zone.h) * img.height() as f64
        {
            return None;
        }
        img.get_pixel_checked(x, y).map(|p| p.0)
    };
    if !sample(0., 47.).is_some_and(|[r, g, b]| {
        (110..205).contains(&r) && r.abs_diff(g) < 15 && r.abs_diff(b) < 15
    }) {
        return false;
    }
    let red = |x, y| {
        sample(x, y)
            .is_some_and(|[r, g, b]| r > 110 && g < 108 && b < 115 && r.saturating_sub(g) > 60)
    };
    // 尖角两侧近似 45 度。要求上窄下宽且外围是亮色牌底。
    [-3., 0., 3.].into_iter().any(|shift| {
        let x = 59. + shift;
        red(x, 57.)
            && red(x - 9., 68.)
            && red(x + 9., 68.)
            && [-14., 14.]
                .into_iter()
                .all(|d| sample(x + d, 57.).is_some_and(|[r, g, b]| r > 180 && g > 165 && b > 160))
    })
}

pub(super) fn read(img: &RgbImage, zones: &[Rect], skip: usize) -> Result<Vec<Hit>, String> {
    let (w, h) = (img.width() as f32, img.height() as f32);
    if w < 540. || h < 270. {
        return Ok(Vec::new());
    }
    let unit = w / 1800.;
    let mut hits = vec![];
    for (region, zone) in zones.iter().enumerate().skip(skip) {
        let hand = region == 0;
        // 托管遮罩可能只压暗手牌下半行。暗色阈值只补缺失位置。
        for dim in [false, true] {
            let start = hits.len();
            let parts = components(img, *zone, unit, dim)?;
            let emit = |hits: &mut Vec<Hit>, label: String, a: &Ink, b: &Ink| {
                let (x, y) = (a.x.min(b.x), a.y.min(b.y));
                if dim
                    && hand
                    && hits[..start].iter().any(|hit| {
                        (hit.rect.x as f32 * w - x as f32).abs() < 12. * unit
                            && (hit.rect.y as f32 * h - y as f32).abs() < 12. * unit
                    })
                {
                    return;
                }
                hits.push(Hit {
                    label,
                    region,
                    score: 0,
                    rect: Rect {
                        x: x as f64 / w as f64,
                        y: y as f64 / h as f64,
                        w: ((a.x + a.w).max(b.x + b.w) - x) as f64 / w as f64,
                        h: ((a.y + a.h).max(b.y + b.h) - y) as f64 / h as f64,
                    },
                });
            };
            for a in &parts {
                let height = a.h as f32 / unit;
                // 大小王有纵排 JOKER，至少核对 J、O、K 三行，避免把普通 J 当王。
                let line = if hand { 33. } else { 25. };
                if (height - line).abs() < line * 0.15 && a.rank() == Some("J") {
                    let below = |n: f32| {
                        parts.iter().find(|p| {
                            p.red == a.red
                                && (p.cx() - a.cx()).abs() < line * unit * 0.22
                                && ((p.cy() - a.cy()) / unit - line * 1.09 * n).abs() < line * 0.18
                                && (p.h as f32 / unit - line).abs() < line * 0.2
                        })
                    };
                    if let (Some(o), Some(k)) = (below(1.), below(2.)) {
                        if o.ratio() > 0.67 && k.ratio() > 0.66 {
                            emit(&mut hits, if a.red { "大王" } else { "小王" }.into(), a, k)
                        }
                    }
                }
                // 结算时未打出的余牌会缩小后亮出，避免与最后一手同时入账。
                // 按 1800 宽归一化，常规出牌点数高约 46–52，缩小的余牌约 41。
                let hand_q = hand && a.hand_q(unit);
                if !hand_q && !(if hand { 44.0..66.0 } else { 44.0..57.0 }).contains(&height) {
                    continue;
                }
                let ten = parts.iter().find(|p| {
                    p.red == a.red
                        && (p.cy() - a.cy()).abs() < 4. * unit
                        && p.ratio() < 0.47
                        && (p.h.abs_diff(a.h) as f32) < 5. * unit
                        && ((a.x as f32 - p.x as f32) / unit - 16.).abs() < 5.
                        && a.ratio() < 0.64
                });
                let Some(rank) = (if hand_q {
                    Some("Q")
                } else if ten.is_some() {
                    Some("10")
                } else {
                    a.rank()
                }) else {
                    continue;
                };
                let left = ten.unwrap_or(a);
                let prior = hits.len();
                for b in &parts {
                    let (dx, dy) = ((b.cx() - a.cx()) / unit, (b.cy() - a.cy()) / unit);
                    if a.red != b.red {
                        continue;
                    }
                    let aligned = if hand {
                        (35.0..61.0).contains(&dx)
                            && dy.abs() < 9.
                            && (28.0..43.0).contains(&(b.h as f32 / unit))
                    } else {
                        (dx + if ten.is_some() { 7. } else { 0. }).abs() < 6.
                            // 结算亮牌中的 Q 高度接近正常牌，点数到花色的距离更短。
                            && (41.0..56.0).contains(&dy)
                            && (19.0..32.0).contains(&(b.h as f32 / unit))
                    };
                    if aligned {
                        if let Some(s) = b.suit() {
                            emit(&mut hits, format!("{s}{rank}"), left, b);
                            break;
                        }
                    }
                }
                if region == 4
                    && hits.len() == prior
                    && ten.is_none()
                    && covered_diamond(img, *zone, a, unit)
                {
                    emit(&mut hits, format!("♦{rank}"), a, a);
                }
                // 左家的花色会被橙色“不出”遮住。只接受紧靠已确认牌角、同一行
                // 且花色位置确实被按钮覆盖的点数，不能把孤立文字记成牌。
                if region == 2
                    && hits.len() == prior
                    && hits[start..].iter().any(|hit| {
                        let gap = (left.x as f32 - hit.rect.x as f32 * w).abs() / unit;
                        (35.0..49.0).contains(&gap)
                            && (left.y as f32 - hit.rect.y as f32 * h).abs() < 6. * unit
                    })
                {
                    let x = a.cx() as u32;
                    let y = (a.cy() + 47. * unit) as u32;
                    if img
                        .get_pixel_checked(x, y)
                        .is_some_and(|p| p[0] > 214 && p[1] > 107 && p[1] < 212 && p[2] < 122)
                    {
                        emit(&mut hits, rank.to_string(), left, a);
                    }
                }
            }
            // 顶端牌角被倒计时或操作按钮遮住时，必须有同列紧邻的 Q 作证。
            // 两轮阈值都找不到花色才补点数，不把红色直接猜成某一种花色。
            if hand && dim {
                for a in parts.iter().filter(|p| p.hand_q(unit)) {
                    let near = |hit: &Hit, step: f32| {
                        hit.region == region
                            && (hit.rect.x as f32 * w - a.x as f32).abs() < 6. * unit
                            && ((hit.rect.y as f32 * h - a.y as f32) / unit - step).abs() < 6.
                    };
                    if !hits.iter().any(|hit| near(hit, 0.))
                        && hits
                            .iter()
                            .any(|hit| near(hit, 70.) && hit.label.ends_with('Q'))
                    {
                        emit(&mut hits, "Q".into(), a, a);
                    }
                }
            }
            if !hand && hits.len() > start {
                break;
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stacked_q_needs_an_open_center_and_tail() {
        let mut glyph = Ink {
            x: 0,
            y: 0,
            w: 45,
            h: 63,
            red: false,
            density: 0.5,
            shoulder: 0.,
            cells: [
                [0.4, 0.3, 0.4],
                [0.6, 0., 0.7],
                [0.6, 0., 0.7],
                [0.8, 0.7, 0.7],
                [0.5, 0.6, 0.5],
            ],
        };
        assert!(glyph.hand_q(1.));
        glyph.cells[3][1] = 0.;
        assert!(!glyph.hand_q(1.));
        glyph.cells[3][1] = 0.7;
        glyph.cells[2][1] = 0.7;
        assert!(!glyph.hand_q(1.));
    }
    #[test]
    fn right_diamond_requires_gray_cover_and_visible_point() {
        use image::Rgb;
        let mut frame = RgbImage::from_pixel(150, 140, Rgb([240, 240, 240]));
        let zone = Rect {
            x: 0.,
            y: 0.,
            w: 1.,
            h: 1.,
        };
        let rank = Ink {
            x: 5,
            y: 5,
            w: 30,
            h: 50,
            red: true,
            density: 0.5,
            shoulder: 0.,
            cells: [[0.; 3]; 5],
        };
        for y in 82..112 {
            for x in 45u32..112 {
                if x.abs_diff(79) <= y - 82 {
                    frame.put_pixel(x, y, Rgb([160, 40, 30]));
                }
            }
        }
        assert!(!covered_diamond(&frame, zone, &rank, 1.));
        frame.put_pixel(20, 77, Rgb([150, 150, 150]));
        assert!(covered_diamond(&frame, zone, &rank, 1.));
        assert!(!covered_diamond(&frame, Rect { w: 0.5, ..zone }, &rank, 1.));
        for x in 45..112 {
            frame.put_pixel(x, 87, Rgb([160, 40, 30]));
        }
        assert!(!covered_diamond(&frame, zone, &rank, 1.));
    }
    #[test]
    fn only_red_hollow_star_means_heart() {
        let mut mark = Ink {
            x: 0,
            y: 0,
            w: 26,
            h: 25,
            red: true,
            density: 0.23,
            shoulder: 0.4,
            cells: [
                [0.1, 0.4, 0.1],
                [0.3, 0.2, 0.3],
                [0.2, 0.1, 0.2],
                [0.2, 0.1, 0.2],
                [0.2, 0.4, 0.2],
            ],
        };
        assert_eq!(mark.suit(), Some("♥"));
        mark.red = false;
        assert_eq!(mark.suit(), None);
        mark.red = true;
        mark.cells[2][1] = 0.9;
        assert_eq!(mark.suit(), None);
    }
}
