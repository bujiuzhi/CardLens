// 牌桌阶段独立于出牌识别。没有明确的跨局证据时，宁可保留原账也不覆盖。
use crate::ledger::{Cards, Game};
use image::RgbImage;
use serde::Serialize;

#[derive(Default, Clone, Copy, Serialize, Debug, PartialEq, Eq)]
pub struct Cues {
    pub level: Option<usize>,
    pub settled: bool,
    pub exchange: Option<&'static str>,
    pub playable: bool,
}
#[cfg(target_os = "macos")]
pub fn read(frame: &RgbImage, badge: bool) -> Cues {
    extern "C" {
        fn cardlens_read(rgb: *const u8, w: usize, h: usize, badge: i32) -> i32;
    }
    let scale = frame.width() as f64 / 1800.;
    let offset = frame.height() as f64 - 1100. * scale;
    if scale < 0.3 || offset.abs() > 140. * scale {
        return Cues::default();
    }
    let read_region = |x: f64, y: f64, w: f64, h: f64, is_level: bool| {
        let top = (offset + y * scale).max(0.) as u32;
        let bottom = (offset + (y + h) * scale) as u32;
        if bottom <= top || bottom > frame.height() {
            return 0;
        }
        let crop = image::imageops::crop_imm(
            frame,
            (x * scale) as u32,
            top,
            (w * scale) as u32,
            bottom - top,
        )
        .to_image();
        // FFI 同步读取连续 RGB8 像素，不保留指针。
        unsafe {
            cardlens_read(
                crop.as_ptr(),
                crop.width() as usize,
                crop.height() as usize,
                is_level as i32,
            )
        }
    };
    let level = if badge {
        read_region(115., 95., 95., 76., true)
    } else {
        0
    };
    let flags = read_region(210., 126., 1380., 850., false);
    Cues {
        level: (2..15).contains(&level).then_some(level as usize),
        // 结算后的转运礼包可完全挡住胜负标题，须同时命中专属礼包及月卡文字。
        settled: flags & 1 != 0 || flags & 96 == 96,
        exchange: if flags & 8 != 0 {
            Some("抗贡")
        } else if flags & 4 != 0 {
            Some("还贡")
        } else if flags & 2 != 0 {
            Some("进贡")
        } else {
            None
        },
        playable: flags & 16 != 0,
    }
}
#[cfg(not(target_os = "macos"))]
pub fn read(_: &RgbImage, _: bool) -> Cues {
    Cues::default()
}

#[derive(Default)]
pub struct Follow {
    ended: u8,
    candidate: Option<(Cards, usize, u8)>,
    missed: bool,
}
impl Follow {
    // 等待期继续显示上局结果。新局必须从一手完整牌开始，不从上一局反推出新库存。
    pub fn step(
        &mut self,
        g: &mut Game,
        cues: Option<Cues>,
        hand: Cards,
        plays: [Cards; 4],
    ) -> bool {
        let Some(c) = cues else { return false };
        if c.settled {
            self.candidate = None;
            self.ended = self.ended.saturating_add(1);
            if self.ended >= 2 {
                self.missed = false;
                return g.wait_round("等待下一局");
            }
            return false;
        }
        self.ended = 0;
        if let Some(stage) = c.exchange {
            self.candidate = None;
            self.missed = false;
            return g.wait_round(stage);
        }
        if g.waiting.is_none() {
            return false;
        }
        if plays.iter().any(|p| *p != Cards::default()) {
            self.candidate = None;
            // 结算刚消失时桌上仍有上局的牌。已开始发牌才把出牌视为错过开局。
            if hand.iter().map(|n| *n as usize).sum::<usize>() >= 20 {
                self.missed = true
            }
            return false;
        }
        let Some(level) = c.level else {
            self.candidate = None;
            return false;
        };
        if self.missed {
            return g.wait_round("已出牌，等待下局");
        }
        let Ok(mut next) = Game::new(hand, level, true) else {
            self.candidate = None;
            return false;
        };
        let n = match self.candidate {
            Some((old, r, n)) if old == hand && r == level => n + 1,
            _ => 1,
        };
        self.candidate = Some((hand, level, n));
        if n < 3 {
            return g.wait_round("核对新手牌");
        }
        next.continuous = true;
        next.limited = g.limited;
        next.round = g.round + 1;
        *g = next;
        *self = Self::default();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hand() -> Cards {
        Cards::try_from(vec![0, 0, 8, 8, 8, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap()
    }
    #[test]
    fn consecutive_rounds_keep_the_old_book_until_new_cards_are_stable() {
        let mut g = Game::new(hand(), 2, true).unwrap();
        let mut f = Follow::default();
        let mut plays = [Cards::default(); 4];
        let settled = Some(Cues {
            settled: true,
            ..Default::default()
        });
        for level in [4, 9, 2] {
            plays[1].add_label("♠3").unwrap();
            assert!(!g.observe_frame(plays, true));
            assert!(!g.observe_frame(plays, true));
            assert!(g.observe_frame(plays, true));
            assert_eq!(g.left[1], 26);
            g.pause("待核对");
            g.auto_hold = true;
            assert!(!f.step(&mut g, settled, hand(), plays));
            assert!(g.paused);
            assert!(f.step(&mut g, settled, hand(), plays));
            assert!(!g.paused);
            assert_eq!(g.left[1], 26);
            for stage in ["进贡", "还贡", "抗贡"] {
                let cue = Cues {
                    level: Some(level),
                    exchange: Some(stage),
                    ..Default::default()
                };
                for _ in 0..5 {
                    f.step(&mut g, Some(cue), hand(), plays);
                }
                assert_eq!(g.waiting, Some(stage));
                assert_eq!(g.entries.len(), 1);
            }
            plays = [Cards::default(); 4];
            let cue = Some(Cues {
                level: Some(level),
                playable: true,
                ..Default::default()
            });
            f.step(&mut g, cue, hand(), plays);
            f.step(&mut g, cue, hand(), plays);
            f.step(&mut g, Some(Cues::default()), hand(), plays);
            for _ in 0..2 {
                f.step(&mut g, cue, hand(), plays);
                assert_eq!(g.entries.len(), 1);
            }
            assert!(f.step(&mut g, cue, hand(), plays));
            assert!(g.waiting.is_none() && g.entries.is_empty() && !g.can_undo);
            assert_eq!(g.level, level);
            assert_eq!(g.others.iter().sum::<u8>(), 81);
            assert_eq!(g.left, [27; 4]);
            for _ in 0..5 {
                assert!(!f.step(&mut g, cue, hand(), plays));
            }
        }
        assert_eq!(g.round, 4);
    }
    #[test]
    fn missed_opening_cannot_restart_after_plays_disappear() {
        let mut g = Game::new(hand(), 2, true).unwrap();
        let mut f = Follow::default();
        let mut plays = [Cards::default(); 4];
        g.wait_round("等待下一局");
        let cue = Some(Cues {
            level: Some(5),
            ..Default::default()
        });
        plays[2].add_label("♦3").unwrap();
        f.step(&mut g, cue, hand(), plays);
        for _ in 0..6 {
            f.step(&mut g, cue, hand(), [Cards::default(); 4]);
        }
        assert_eq!(g.round, 1);
        assert!(g.waiting.is_some());
    }
}
