// 只记实际牌面。配牌代表的组合不改变实体牌库存。
use serde::{Deserialize, Serialize};

pub const RANKS: [&str; 15] = [
    "大王", "小王", "2", "A", "K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3",
];
// 前 15 项为点数总量，随后按 ♠♥♣♦ 各存 13 项已确认数。旧的 15 项输入仍然有效。
pub const SUITS: [char; 4] = ['♠', '♥', '♣', '♦'];
pub fn parse_label(label: &str) -> Option<(usize, Option<usize>)> {
    let suit = SUITS.iter().position(|&s| label.starts_with(s));
    let rank = RANKS
        .iter()
        .position(|&r| r == suit.map_or(label, |s| &label[SUITS[s].len_utf8()..]))?;
    (rank >= 2 || suit.is_none()).then_some((rank, suit))
}
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<u8>", into = "Vec<u8>")]
pub struct Cards {
    ranks: [u8; 15],
    known: [[u8; 13]; 4],
}
impl std::ops::Deref for Cards {
    type Target = [u8; 15];
    fn deref(&self) -> &Self::Target {
        &self.ranks
    }
}
impl std::ops::DerefMut for Cards {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.ranks
    }
}
impl From<Cards> for Vec<u8> {
    fn from(c: Cards) -> Self {
        c.ranks
            .into_iter()
            .chain(c.known.into_iter().flatten())
            .collect()
    }
}
impl TryFrom<Vec<u8>> for Cards {
    type Error = String;
    fn try_from(v: Vec<u8>) -> Result<Self, String> {
        if !matches!(v.len(), 15 | 67) {
            return Err("牌面数据长度不正确".into());
        }
        let mut c = ZERO;
        c.ranks.copy_from_slice(&v[..15]);
        for (s, row) in v[15..].as_chunks::<13>().0.iter().enumerate() {
            c.known[s].copy_from_slice(row)
        }
        c.validate()?;
        Ok(c)
    }
}
impl Cards {
    pub fn add_label(&mut self, label: &str) -> Result<(), String> {
        let (i, s) = parse_label(label).ok_or("牌角标签无效")?;
        self[i] = self[i].saturating_add(1);
        if let Some(s) = s {
            let v = &mut self.known[s][i - 2];
            *v = v.saturating_add(1)
        }
        Ok(())
    }
    fn validate(&self) -> Result<(), String> {
        for i in 2..15 {
            if self.known.iter().any(|r| r[i - 2] > 2)
                || self.known.iter().map(|r| r[i - 2] as usize).sum::<usize>() > self[i] as usize
            {
                return Err(format!("{} 花色数量不正确", RANKS[i]));
            }
        }
        Ok(())
    }
}
const ZERO: Cards = Cards {
    ranks: [0; 15],
    known: [[0; 13]; 4],
};
const DECK: Cards = Cards {
    ranks: [2, 2, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8],
    ..ZERO
};

// 逐花色约束初始归属。未知花色的出牌可以消耗任一剩余花色，只展示所有可行分配都保证的数量。
fn reconcile(
    initial: Cards,
    hand: &mut Cards,
    others: &mut Cards,
    played: [Cards; 2],
) -> Result<(), String> {
    for i in 2..15 {
        let j = i - 2;
        let mut lo = [0; 4];
        let mut hi = [0; 4];
        let conflict = || format!("{} 的花色与已有记录冲突", RANKS[i]);
        for s in 0..4 {
            lo[s] = initial.known[s][j].max(played[0].known[s][j]);
            hi[s] = 2u8
                .checked_sub(played[1].known[s][j])
                .ok_or_else(conflict)?;
            if lo[s] > hi[s] {
                return Err(conflict());
            }
        }
        let min = lo.iter().sum::<u8>();
        let max = hi.iter().sum::<u8>();
        if !(min..=max).contains(&initial[i]) {
            return Err(conflict());
        }
        for s in 0..4 {
            let own = lo[s].max(initial[i].saturating_sub(max - hi[s]));
            let other = 2 - hi[s].min(initial[i] - (min - lo[s]));
            for (side, cards, start, total) in [
                (0, &mut *hand, own, initial[i]),
                (1, &mut *others, other, 8 - initial[i]),
            ] {
                let unknown =
                    total - cards[i] - played[side].known.iter().map(|row| row[j]).sum::<u8>();
                cards.known[s][j] = start.saturating_sub(played[side].known[s][j] + unknown)
            }
        }
    }
    Ok(())
}
fn count(cards: &Cards) -> u32 {
    cards.iter().map(|&v| v as u32).sum()
}
fn deduct(from: &mut Cards, cards: &Cards) -> Result<(), String> {
    for (i, v) in from.iter_mut().enumerate() {
        *v = v
            .checked_sub(cards[i])
            .ok_or_else(|| format!("{} 超出剩余数量", RANKS[i]))?;
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Play {
    pub seat: usize,
    pub cards: Cards,
}
#[derive(Clone, Serialize, Debug)]
pub struct Entry {
    pub id: usize,
    pub play: Play,
    pub source: String,
}
#[derive(Clone, Serialize, Debug)]
pub struct Game {
    pub level: usize,
    pub initial: Cards,
    pub hand: Cards,
    pub others: Cards,
    pub left: [u8; 4],
    pub entries: Vec<Entry>,
    pub paused: bool,
    pub warning: String,
    pub live: bool,
    #[serde(skip)]
    edits: Vec<Undo>,
    pub can_undo: bool,
    pub limited: bool,
    #[serde(skip)]
    tracker: Tracker,
}
// 只保留变更前的单手，撤销不会为每次修正复制整局历史。
#[derive(Clone, Debug)]
enum Undo {
    Append,
    Replace(usize, Entry),
    Remove(usize, Entry),
}
impl Game {
    pub fn new(hand: Cards, level: usize, live: bool) -> Result<Self, String> {
        if count(&hand) != 27 || !(2..15).contains(&level) {
            return Err("请确认级牌和进还贡后的 27 张手牌".into());
        }
        let mut others = DECK;
        deduct(&mut others, &hand)?;
        hand.validate()?;
        let mut own = hand;
        reconcile(hand, &mut own, &mut others, [ZERO; 2])?;
        Ok(Self {
            level,
            initial: hand,
            hand: own,
            others,
            left: [27; 4],
            entries: vec![],
            paused: false,
            warning: String::new(),
            live,
            edits: vec![],
            can_undo: false,
            limited: false,
            tracker: Tracker::default(),
        })
    }
    // 先重放到临时余额，任一后续记录冲突则整次修正不生效。
    fn apply(&mut self, entries: Vec<Entry>) -> Result<(), String> {
        let mut hand = self.initial;
        let mut others = DECK;
        deduct(&mut others, &hand)?;
        let mut played = [ZERO; 2];
        let mut left = [27u8; 4];
        for (i, e) in entries.iter().enumerate() {
            let Play { seat, cards } = e.play;
            let n = count(&cards);
            if seat >= 4 || n == 0 || n > left[seat] as u32 {
                return Err(format!("第 {} 手张数或座位不正确", i + 1));
            }
            deduct(if seat == 0 { &mut hand } else { &mut others }, &cards)
                .map_err(|msg| format!("第 {} 手：{msg}", i + 1))?;
            cards.validate()?;
            for (row, add) in played[usize::from(seat != 0)]
                .known
                .iter_mut()
                .zip(cards.known)
            {
                for (v, n) in row.iter_mut().zip(add) {
                    *v += n
                }
            }
            left[seat] -= n as u8;
        }
        reconcile(self.initial, &mut hand, &mut others, played)?;
        self.hand = hand;
        self.left = left;
        self.others = others;
        self.entries = entries;
        Ok(())
    }
    pub fn edit(
        &mut self,
        id: Option<usize>,
        play: Option<Play>,
        auto: bool,
    ) -> Result<(), String> {
        let mut next = self.entries.clone();
        let previous;
        if let Some(id) = id {
            let idx = next
                .iter()
                .position(|e| e.id == id)
                .ok_or("记录已变化，请重新选择")?;
            if let Some(play) = play {
                previous = Undo::Replace(idx, next[idx].clone());
                next[idx].play = play;
                next[idx].source = "修正".into()
            } else {
                previous = Undo::Remove(idx, next.remove(idx));
            }
        } else {
            previous = Undo::Append;
            next.push(Entry {
                id: self.edits.len() + 1,
                play: play.ok_or("请选择牌面")?,
                source: if auto { "识别" } else { "手动" }.into(),
            });
        }
        self.apply(next)?;
        self.edits.push(previous);
        self.can_undo = true;
        if self.left.iter().filter(|n| **n == 0).count() >= 3 {
            self.pause("已有三家出完，请核对并重置牌局")
        }
        Ok(())
    }
    pub fn undo(&mut self) -> Result<(), String> {
        let previous = self.edits.pop().ok_or("还没有可撤销的操作")?;
        let mut entries = self.entries.clone();
        match previous {
            Undo::Append => {
                entries.pop();
            }
            Undo::Replace(i, e) => entries[i] = e,
            Undo::Remove(i, e) => entries.insert(i, e),
        }
        self.can_undo = !self.edits.is_empty();
        self.apply(entries)
    }
    pub fn pause(&mut self, msg: &str) {
        self.paused = true;
        self.warning = msg.into();
        self.tracker.candidates = Default::default()
    }
    pub fn resume(&mut self) {
        self.paused = false;
        self.warning.clear();
        // 恢复后用首帧建立基线，避免把暂停期间已补录的牌再次扣除。
        self.tracker.baseline = self.live;
    }
    pub fn observe(&mut self, frame: [Cards; 4]) -> bool {
        if self.paused {
            return false;
        }
        let before = self.tracker.shown;
        let plays = self.tracker.advance(frame);
        if plays.is_empty() {
            return false;
        }
        if plays.len() != 1 {
            self.pause("多家同时变化，顺序不明，请核对并补录");
            return true;
        }
        let p = plays[0].clone();
        let old = before[p.seat];
        if old != ZERO && old.iter().zip(p.cards.ranks).all(|(&a, b)| a <= b) {
            self.pause("同一出牌区出现补全，请核对上一手，避免重复扣牌");
            return true;
        }
        if !normal(&p.cards) {
            self.pause("牌型或配牌未确认，请按实际牌面补录");
            return true;
        }
        if let Err(msg) = self.edit(None, Some(p), true) {
            self.pause(&msg)
        }
        true
    }
}
// 常规组合可自动入账。级牌代用、特殊规则和不可辨认的组合交给人工核对。
fn normal(cards: &Cards) -> bool {
    let mut groups: Vec<_> = cards.iter().copied().filter(|&n| n != 0).collect();
    groups.sort();
    if groups.len() == 1 || groups == [2, 3] || (cards[0] == 2 && cards[1] == 2 && groups == [2, 2])
    {
        return true;
    }
    if cards[0] != 0 || cards[1] != 0 {
        return false;
    }
    let mut order = vec![cards[3]];
    order.push(cards[2]);
    order.extend(cards[4..].iter().rev());
    order.push(cards[3]);
    [(5, 1), (3, 2), (2, 3)].iter().any(|&(len, n)| {
        groups.len() == len && order.windows(len).any(|w| w.iter().all(|&v| v == n))
    })
}

#[derive(Default, Clone, Debug)]
struct Tracker {
    shown: [Cards; 4],
    candidates: [Option<Cards>; 4],
    baseline: bool,
    last: Option<(usize, [u8; 15])>,
}
impl Tracker {
    fn advance(&mut self, frame: [Cards; 4]) -> Vec<Play> {
        if self.baseline {
            self.shown = frame;
            self.baseline = false;
            return vec![];
        }
        let mut plays = vec![];
        for (seat, cards) in frame.into_iter().enumerate() {
            let old = self.shown[seat];
            let candidate = &mut self.candidates[seat];
            if old == cards {
                *candidate = None;
                continue;
            }
            if *candidate != Some(cards) {
                *candidate = Some(cards);
                continue;
            }
            *candidate = None;
            if cards == ZERO {
                self.shown[seat] = ZERO;
                continue;
            }
            // 同一手牌局部消失不产生新事件。空白后还需其他玩家的出牌证据。
            if cards.iter().zip(old.ranks).all(|(&a, b)| a <= b) {
                continue;
            }
            self.shown[seat] = cards;
            if self.last == Some((seat, cards.ranks)) {
                continue;
            }
            plays.push(Play { seat, cards });
        }
        if plays.len() == 1 {
            self.last = Some((plays[0].seat, plays[0].cards.ranks))
        }
        plays
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn game() -> Game {
        Game::new(
            Cards {
                ranks: [0, 0, 0, 3, 4, 4, 4, 4, 4, 4, 0, 0, 0, 0, 0],
                ..ZERO
            },
            2,
            true,
        )
        .unwrap()
    }
    fn play(seat: usize, n: u8) -> Play {
        let mut cards = ZERO;
        cards[3] = n;
        Play { seat, cards }
    }
    #[test]
    fn accounting() {
        let mut g = game();
        assert_eq!(count(&g.others), 81);
        g.edit(None, Some(play(0, 2)), false).unwrap();
        assert_eq!(count(&g.others), 81);
        g.edit(None, Some(play(2, 3)), false).unwrap();
        g.edit(None, Some(play(1, 2)), false).unwrap();
        assert_eq!(count(&g.others), 76);
        assert!(g.edit(Some(2), Some(play(2, 4)), false).is_err());
        assert_eq!(g.left, [25, 25, 24, 27]);
        g.edit(Some(2), Some(play(2, 1)), false).unwrap();
        assert_eq!(g.others[3], 2);
        g.undo().unwrap();
        assert_eq!(g.others[3], 0);
        g.edit(Some(2), None, false).unwrap();
        assert_eq!(g.others[3], 3);
    }
    #[test]
    fn stability() {
        let mut g = game();
        let mut f = [ZERO; 4];
        f[1] = play(1, 2).cards;
        for _ in 0..6 {
            g.observe(f);
        }
        g.observe([ZERO; 4]);
        g.observe(f);
        g.observe(f);
        for _ in 0..2 {
            g.observe([ZERO; 4]);
        }
        for _ in 0..2 {
            g.observe(f);
        }
        assert_eq!(g.entries.len(), 1);
        for _ in 0..2 {
            g.observe([ZERO; 4]);
        }
        let mut other = [ZERO; 4];
        other[2] = play(2, 1).cards;
        g.observe(other);
        g.observe(other);
        g.observe(f);
        g.observe(f);
        assert_eq!(g.entries.len(), 3);
        g.pause("中断");
        g.resume();
        g.observe(f);
        g.observe(f);
        assert_eq!(g.entries.len(), 3)
    }
    #[test]
    fn invalid() {
        assert!(Game::new(ZERO, 2, true).is_err());
        let mut g = game();
        let mut f = [ZERO; 4];
        f[1] = play(1, 3).cards;
        f[3] = f[1];
        g.observe(f);
        g.observe(f);
        assert!(g.paused);
        assert!(g.entries.is_empty())
    }

    #[test]
    fn expansion_is_not_a_second_play() {
        let mut g = game();
        let mut f = [ZERO; 4];
        for n in [1, 1, 2, 2] {
            f[1] = play(1, n).cards;
            g.observe(f);
        }
        assert!(g.paused);
        assert_eq!(g.left[1], 26);
    }
    #[test]
    fn complete_round_and_reset() {
        let mut g = game();
        // 人工构造每个座位 27 张的独立库存，逐张核对到第三家出完。
        let mut rest = g.others;
        for seat in [1, 2] {
            for _ in 0..27 {
                let index = rest.iter().position(|&v| v > 0).unwrap();
                rest[index] -= 1;
                if index >= 2 {
                    for row in &mut rest.known {
                        row[index - 2] = row[index - 2].saturating_sub(1)
                    }
                }
                let mut cards = ZERO;
                cards[index] = 1;
                g.edit(None, Some(Play { seat, cards }), false).unwrap();
            }
        }
        for _ in 0..27 {
            let mut cards = ZERO;
            cards[g.hand.iter().position(|&v| v > 0).unwrap()] = 1;
            g.edit(None, Some(Play { seat: 0, cards }), false).unwrap();
        }
        assert_eq!(g.others, rest);
        assert_eq!(g.left, [0, 0, 0, 27]);
        assert!(g.paused);
        assert!(game().entries.is_empty());
    }
    #[test]
    fn mixed_suit_accounting_and_undo() {
        let mut hand = game().initial;
        hand.known[0][1] = 2;
        hand.known[1][1] = 1;
        let mut g = Game::new(hand, 2, true).unwrap();
        assert_eq!(g.others.known.map(|row| row[1]), [0, 1, 2, 2]);
        let mut p = play(1, 1);
        p.cards.known[1][1] = 1;
        g.edit(None, Some(p.clone()), false).unwrap();
        assert!(g.edit(None, Some(p), false).is_err());
        assert_eq!(g.left[1], 26);
        g.edit(None, Some(play(0, 1)), false).unwrap();
        assert_eq!(g.hand.known.map(|row| row[1]), [1, 0, 0, 0]);
        g.undo().unwrap();
        assert_eq!(g.hand, hand);
        g.undo().unwrap();
        assert_eq!(g.others.known[1][1], 1);
    }
    #[test]
    fn labels_and_stability() {
        assert!(parse_label("♣小王").is_none());
        assert!(parse_label("♥").is_none());
        assert_eq!(parse_label("♦10"), Some((7, Some(3))));
        let mut g = game();
        let mut f = [ZERO; 4];
        f[1].add_label("♥A").unwrap();
        for frame in [f, f, [ZERO; 4], [ZERO; 4]] {
            g.observe(frame);
        }
        f[1] = play(1, 1).cards;
        g.observe(f);
        g.observe(f);
        assert_eq!(g.entries.len(), 1);
        assert_eq!(g.entries[0].play.cards.known[1][1], 1);
        assert_eq!(
            serde_json::from_str::<Cards>(&serde_json::to_string(&g.initial.ranks).unwrap())
                .unwrap(),
            g.initial
        );
        let mut v: Vec<u8> = g.initial.into();
        v[16] = 3;
        assert!(Cards::try_from(v).is_err());
    }
}
