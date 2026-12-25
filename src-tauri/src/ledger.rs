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
        let conflict = || format!("{} 的花色对不上，请检查之前的记录", RANKS[i]);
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
            .ok_or_else(|| format!("剩下的 {} 不够，请检查是否多记了", RANKS[i]))?;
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
// 只给同一手漏读留出短暂补全时间，不能跨座位或把后一手拼进来。
#[derive(Clone, Debug)]
struct Reread {
    play: Play,
    frame: [Cards; 4],
    previous: Cards,
    remaining: u8,
}
// 每个点数相对识别结果的差值，顺序为合计、黑桃、红桃、梅花、方块。
pub type Adjustments = std::collections::BTreeMap<usize, [i8; 5]>;
#[derive(Clone, Serialize, Debug)]
pub struct Game {
    pub level: usize,
    pub initial: Cards,
    pub hand: Cards,
    pub others: Cards,
    pub adjustments: Adjustments,
    pub left: [u8; 4],
    pub entries: Vec<Entry>,
    pub paused: bool,
    pub warning: String,
    pub review: Option<Play>,
    pub capture_issue: bool,
    #[serde(skip)]
    reread: Option<Reread>,
    pub live: bool,
    pub continuous: bool,
    pub round: u32,
    pub waiting: Option<&'static str>,
    pub auto_hold: bool,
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
    Adjust(usize, Option<[i8; 5]>),
    Hand(Cards),
    Append,
    Replace(usize, Entry),
    Remove(usize, Entry),
}
// 三家出牌与手动余牌修正合并后再扣库存，正向修正退回误扣，负向修正补扣。
// 仅修正点数时无法指定退回哪张花色，保留每种花色能确定的最少出牌数。
fn accounted(mut played: Cards, adjustments: &Adjustments) -> Result<Cards, String> {
    for (&i, offset) in adjustments {
        let total = i16::from(played[i]) - i16::from(offset[0]);
        if total < 0 {
            return Err(format!("{} 已全部计入，请核对手牌或出牌记录", RANKS[i]));
        }
        played[i] = total as u8;
        if i < 2 {
            continue;
        }
        let mut known = [0i16; 4];
        for (s, n) in known.iter_mut().enumerate() {
            *n = (i16::from(played.known[s][i - 2]) - i16::from(offset[s + 1])).max(0);
        }
        let unassigned = (known.iter().sum::<i16>() - total).max(0);
        for (s, n) in known.into_iter().enumerate() {
            played.known[s][i - 2] = (n - unassigned).max(0) as u8;
        }
    }
    Ok(played)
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
            adjustments: Default::default(),
            left: [27; 4],
            entries: vec![],
            paused: false,
            warning: String::new(),
            review: None,
            capture_issue: false,
            reread: None,
            live,
            continuous: false,
            round: 1,
            waiting: None,
            auto_hold: false,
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
            if seat == 0 {
                deduct(&mut hand, &cards).map_err(|msg| format!("第 {} 手：{msg}", i + 1))?;
            }
            cards.validate()?;
            let bucket = &mut played[usize::from(seat != 0)];
            for (n, add) in bucket.iter_mut().zip(cards.ranks) {
                *n += add;
            }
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
        played[1] = accounted(played[1], &self.adjustments)?;
        deduct(&mut others, &played[1])?;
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
            self.pause("三家已出完，请核对记录后点「结束本局」。")
        }
        Ok(())
    }
    // 用户修改的是当前手牌。把已出的本家牌加回再回放，避免重复扣除。
    pub fn correct_hand(&mut self, mut hand: Cards) -> Result<(), String> {
        if count(&hand) != u32::from(self.left[0]) {
            return Err(format!(
                "请保留 {} 张手牌，张数不对时请修正出牌记录",
                self.left[0]
            ));
        }
        if hand == self.hand {
            return Ok(());
        }
        for e in self.entries.iter().filter(|e| e.play.seat == 0) {
            for (n, add) in hand.iter_mut().zip(e.play.cards.ranks) {
                *n += add;
            }
            for (row, add) in hand.known.iter_mut().zip(e.play.cards.known) {
                for (n, v) in row.iter_mut().zip(add) {
                    *n += v;
                }
            }
        }
        hand.validate()?;
        let old = std::mem::replace(&mut self.initial, hand);
        if let Err(e) = self.apply(self.entries.clone()) {
            self.initial = old;
            return Err(e);
        }
        self.edits.push(Undo::Hand(old));
        self.can_undo = true;
        Ok(())
    }
    fn set_adjustment(&mut self, rank: usize, value: Option<[i8; 5]>) {
        if let Some(offset) = value {
            self.adjustments.insert(rank, offset);
        } else {
            self.adjustments.remove(&rank);
        }
    }
    // 余牌校正不生成虚构的出牌记录，也不改变识别器的去重状态。
    pub fn adjust(&mut self, rank: usize, offset: [i8; 5]) -> Result<(), String> {
        if rank >= 15
            || offset[0].unsigned_abs() > if rank < 2 { 2 } else { 8 }
            || offset[1..]
                .iter()
                .any(|n| n.unsigned_abs() > if rank < 2 { 0 } else { 2 })
        {
            return Err("请检查余牌张数和花色".into());
        }
        let old = self.adjustments.get(&rank).copied();
        if old.unwrap_or_default() == offset {
            return Ok(());
        }
        self.set_adjustment(rank, (offset != [0; 5]).then_some(offset));
        if let Err(e) = self.apply(self.entries.clone()) {
            self.set_adjustment(rank, old);
            return Err(e);
        }
        self.edits.push(Undo::Adjust(rank, old));
        self.can_undo = true;
        Ok(())
    }
    /// 返回是否只撤销了余牌校正，供会话判断是否需要暂停识别。
    pub fn undo(&mut self) -> Result<bool, String> {
        let previous = self.edits.last().cloned().ok_or("还没有可撤销的操作")?;
        let mut entries = self.entries.clone();
        let initial = self.initial;
        let offsets = self.adjustments.clone();
        let adjustment = matches!(previous, Undo::Adjust(..));
        match previous {
            Undo::Adjust(rank, old) => self.set_adjustment(rank, old),
            Undo::Hand(cards) => self.initial = cards,
            Undo::Append => {
                entries.pop();
            }
            Undo::Replace(i, e) => entries[i] = e,
            Undo::Remove(i, e) => entries.insert(i, e),
        }
        if let Err(e) = self.apply(entries) {
            self.initial = initial;
            self.adjustments = offsets;
            return Err(e);
        }
        self.edits.pop();
        self.can_undo = !self.edits.is_empty();
        Ok(adjustment)
    }
    pub fn wait_round(&mut self, stage: &'static str) -> bool {
        if self.waiting == Some(stage) {
            return false;
        }
        self.pause("");
        self.paused = false;
        self.waiting = Some(stage);
        true
    }
    // 用户停止采集时保留尚未核对的一手，避免丢失纠错入口。
    pub fn stop_capture(&mut self) {
        if self.auto_hold {
            self.auto_hold = false;
        } else {
            self.pause("");
        }
    }
    pub fn pause(&mut self, msg: &str) {
        self.auto_hold = false;
        self.reread = None;
        self.review = None;
        self.capture_issue = false;
        self.paused = true;
        self.warning = msg.into();
        self.tracker.missed = [false; 4];
        self.tracker.candidates = Default::default()
    }
    pub fn resolve(&mut self, play: Play) -> Result<(), String> {
        if !self.paused || self.review.is_none() {
            return Err("这手已处理，请查看出牌记录。".into());
        }
        play.cards.validate()?;
        if !playable(&play.cards, self.level) {
            return Err("这些牌还凑不成一手，请检查张数和红桃级牌。".into());
        }
        self.edit(None, Some(play), false)?;
        // 第三家出完时 edit 已结束本局，不再恢复采集。
        if self.review.is_some() {
            self.resume();
        }
        Ok(())
    }
    pub fn resume(&mut self) {
        self.auto_hold = false;
        self.review = None;
        self.capture_issue = false;
        self.paused = false;
        self.warning.clear();
        // 恢复后用首帧建立基线，避免把暂停期间已补录的牌再次扣除。
        self.tracker.baseline = self.live;
    }
    pub fn observe(&mut self, frame: [Cards; 4]) -> bool {
        self.observe_frame(frame, false)
    }
    pub fn observe_frame(&mut self, frame: [Cards; 4], classic: bool) -> bool {
        if self.paused {
            return false;
        }
        if let Some(mut retry) = self.reread.take() {
            let seat = retry.play.seat;
            let cards = frame[seat];
            let original = retry.play.cards;
            let same_turn =
                cards != ZERO && (0..4).all(|i| i == seat || frame[i] == retry.frame[i]);
            // 新画面必须保留原先读到的点数和花色，且连续两帧完整一致。
            if same_turn
                && cards == retry.previous
                && original.iter().zip(cards.ranks).all(|(&a, b)| a <= b)
                && original
                    .known
                    .iter()
                    .flatten()
                    .zip(cards.known.iter().flatten())
                    .all(|(a, b)| a <= b)
                && playable(&cards, self.level)
            {
                self.tracker.shown[seat] = cards;
                self.tracker.accept(seat);
                return self.record_seen(Play { seat, cards });
            }
            retry.remaining -= 1;
            if same_turn && retry.remaining > 0 {
                retry.previous = cards;
                self.reread = Some(retry);
                return false;
            }
            let name = ["你", "左家", "对家", "右家"][seat];
            self.pause(&format!("没看清{name}的牌，暂未记。"));
            self.review = Some(retry.play);
            return true;
        }
        let before = self.tracker.shown;
        let recent = self.tracker.recent;
        let plays = self.tracker.advance(frame, classic, self.level);
        // 同一手花色重新露出时只更新明细，不新增一手、不重复扣点数。
        let mut enriched = false;
        for (seat, old) in before.into_iter().enumerate() {
            let full = self.tracker.shown[seat];
            if old == full
                || old.ranks != full.ranks
                || !old
                    .known
                    .iter()
                    .flatten()
                    .zip(full.known.iter().flatten())
                    .all(|(a, b)| a <= b)
            {
                continue;
            }
            let mut next = self.entries.clone();
            if let Some(last) = next.iter_mut().rev().find(|e| e.play.seat == seat) {
                if last.source == "识别" && last.play.cards == old {
                    last.play.cards = full;
                    enriched |= self.apply(next).is_ok();
                }
            }
        }
        if plays.is_empty() {
            return enriched;
        }
        if plays.len() != 1 {
            self.pause("几家同时出牌，没看清顺序。请按座位补上漏记的牌。");
            return true;
        }
        let p = plays[0].clone();
        let old = before[p.seat];
        if old != ZERO && old.iter().zip(p.cards.ranks).all(|(&a, b)| a <= b) {
            // 动画先露出一部分合法的牌（如对子），随后才露全。只允许短时间内
            // 原位补全最后一次自动记录，不能改写人工修正或跨座位合并。
            if classic
                && recent == Some(p.seat)
                && playable(&p.cards, self.level)
                && old
                    .known
                    .iter()
                    .flatten()
                    .zip(p.cards.known.iter().flatten())
                    .all(|(a, b)| a <= b)
            {
                let mut next = self.entries.clone();
                if let Some(last) = next.last_mut() {
                    if last.source == "识别" && last.play.seat == p.seat && last.play.cards == old
                    {
                        last.play.cards = p.cards;
                        if self.apply(next).is_ok() {
                            if self.left.iter().filter(|n| **n == 0).count() >= 3 {
                                self.pause("三家已出完，请核对记录后点「结束本局」。");
                            }
                            return true;
                        }
                    }
                }
            }
            self.pause("上一手可能少记了。请点出牌记录修改。");
            return true;
        }
        if !playable(&p.cards, self.level) {
            self.reread = Some(Reread {
                previous: p.cards,
                play: p,
                frame,
                remaining: 4,
            });
            return false;
        }
        self.record_seen(p)
    }
    fn record_seen(&mut self, p: Play) -> bool {
        if let Err(msg) = self.edit(None, Some(p.clone()), true) {
            self.pause(&msg);
            self.review = Some(p);
        }
        true
    }
}
// 只对已确认的红桃级牌尝试代用，最多两张。仅在点数副本上验证牌型，
// 实际扣牌仍用原始牌面。未知花色、其他花色和大小王不能当配牌。
fn playable(cards: &Cards, level: usize) -> bool {
    if normal(cards) {
        return true;
    }
    let wild = cards.known[1][level - 2];
    if !(1..=2).contains(&wild) || cards[level] < wild {
        return false;
    }
    let mut trial = *cards;
    trial[level] -= wild;
    for a in 2..15 {
        trial[a] += 1;
        if wild == 1 {
            if normal(&trial) {
                return true;
            }
        } else {
            for b in a..15 {
                trial[b] += 1;
                if normal(&trial) {
                    return true;
                }
                trial[b] -= 1;
            }
        }
        trial[a] -= 1;
    }
    false
}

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
    candidates: [Option<(Cards, u8)>; 4],
    baseline: bool,
    // 确认空白后仍保留原牌，直到另一家真正出牌才允许同牌再计。
    cleared: [bool; 4],
    missed: [bool; 4],
    // 清空待确认的第一帧，另一家可能已完成出牌。不能让确认顺序吃掉这一轮。
    reply_in_gap: [bool; 4],
    recent: Option<usize>,
    age: u8,
}
impl Tracker {
    fn accept(&mut self, seat: usize) {
        self.recent = Some(seat);
        self.age = 0;
        for i in 0..4 {
            if i != seat && self.candidates[i].is_some_and(|(cards, _)| cards == ZERO) {
                self.reply_in_gap[i] = true;
            }
            if i != seat && self.cleared[i] {
                self.shown[i] = ZERO;
                self.cleared[i] = false;
            }
        }
    }

    fn advance(&mut self, frame: [Cards; 4], classic: bool, level: usize) -> Vec<Play> {
        if self.baseline {
            // 暂停期间的首帧可能恰好被遮挡，空白不能抹去暂停前的牌。
            for (i, cards) in frame.into_iter().enumerate() {
                self.reply_in_gap[i] = false;
                self.cleared[i] = cards == ZERO;
                if cards != ZERO {
                    self.shown[i] = cards;
                }
            }
            self.recent = None;
            self.baseline = false;
            return vec![];
        }
        self.age = self.age.saturating_add(1);
        if self.age >= 7 {
            self.recent = None;
        }
        let mut plays = vec![];
        for (seat, cards) in frame.into_iter().enumerate() {
            if cards != ZERO {
                self.reply_in_gap[seat] = false;
            }
            let old = self.shown[seat];
            let candidate = &mut self.candidates[seat];
            // 一对王暂时只露出一张时保留候选一帧，必须再次看到完整对子才确认。
            if classic
                && !self.missed[seat]
                && candidate.is_some_and(|(prior, _)| {
                    count(&prior) == 2
                        && count(&cards) == 1
                        && (0..2).any(|rank| prior[rank] == 2 && cards[rank] == 1)
                })
            {
                self.missed[seat] = true;
                continue;
            }
            // 容忍一次完全丢帧，仍要求足够多的相同非空观察；连续空白正常清场。
            if classic
                && cards == ZERO
                && !self.missed[seat]
                && candidate.is_some_and(|(c, _)| c != ZERO)
            {
                self.missed[seat] = true;
                continue;
            }
            if self.missed[seat] && cards == ZERO {
                *candidate = Some((ZERO, 1));
            }
            self.missed[seat] = false;
            if old == cards {
                self.cleared[seat] = false;
                *candidate = None;
                continue;
            }
            // 经典场炸弹动画会连续遮住后几张的花色，短暂只露出首张。
            // 单张多等一帧，残缺牌型连续四帧后再尝试补全。正常成组出牌和清空仍用两帧。
            let required = if !classic || cards == ZERO {
                2
            } else if count(&cards) == 1 {
                3
            } else if !playable(&cards, level) {
                4
            } else {
                2
            };
            let repeats = match *candidate {
                Some((prior, n)) if prior == cards => n + 1,
                _ => 1,
            };
            if repeats < required {
                *candidate = Some((cards, repeats));
                continue;
            }
            *candidate = None;
            if cards == ZERO {
                if self.reply_in_gap[seat] {
                    self.shown[seat] = ZERO;
                    self.reply_in_gap[seat] = false;
                }
                self.cleared[seat] = true;
                continue;
            }
            self.cleared[seat] = false;
            // 同一手牌局部消失不产生新事件。空白后还需其他玩家的出牌证据。
            if cards.iter().zip(old.ranks).all(|(&a, b)| a <= b) {
                if cards.ranks == old.ranks
                    && old
                        .known
                        .iter()
                        .flatten()
                        .zip(cards.known.iter().flatten())
                        .all(|(a, b)| a <= b)
                {
                    self.shown[seat] = cards;
                }
                continue;
            }
            self.shown[seat] = cards;
            plays.push(Play { seat, cards });
        }
        if plays.len() == 1 {
            self.accept(plays[0].seat)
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
    fn adjustments_survive_plays_without_changing_history() {
        let mut g = game();
        assert!(g.adjust(15, [0; 5]).is_err());
        assert!(g.adjust(0, [0, 1, 0, 0, 0]).is_err());
        assert!(g.adjust(2, [0, -128, 0, 0, 0]).is_err());
        let change = [-1, 0, -1, 0, 0];
        g.adjust(2, change).unwrap();
        assert!(g.entries.is_empty());
        assert_eq!(count(&g.others), 80);
        g.edit(None, Some(play(2, 1)), false).unwrap();
        assert_eq!(g.adjustments[&2], change);
        assert_eq!(count(&g.others), 79);
        g.adjust(2, [0; 5]).unwrap();
        assert!(g.adjustments.is_empty());
        assert!(g.undo().unwrap());
        assert_eq!(g.adjustments[&2], change);
        assert!(!g.undo().unwrap());
        assert!(g.undo().unwrap());
        assert!(g.adjustments.is_empty() && !g.can_undo);
        assert_eq!(count(&g.others), 81);
    }
    #[test]
    fn manual_pool_takes_priority_and_hand_replays_once() {
        let mut g = game();
        g.edit(None, Some(play(0, 1)), false).unwrap();
        let mut corrected = g.hand;
        corrected[3] -= 1;
        corrected[2] += 1;
        g.correct_hand(corrected).unwrap();
        assert_eq!((g.hand[3], g.others[3], g.others[2]), (1, 6, 7));
        g.adjust(3, [-6, 0, 0, 0, 0]).unwrap();
        assert_eq!(g.others[3], 0);
        g.record_seen(play(1, 1));
        assert!(g.paused && g.review.is_some());
        assert_eq!(g.entries.len(), 1);
        assert_eq!(g.others[3], 0);
        assert!(g.undo().unwrap());
        assert!(!g.undo().unwrap());
        assert_eq!((g.hand[3], g.others[3], g.left[0]), (2, 5, 26));
    }
    #[test]
    fn returned_card_is_available_to_later_plays() {
        let mut g = game();
        g.edit(None, Some(play(1, 5)), true).unwrap();
        g.adjust(3, [1, 0, 0, 0, 0]).unwrap();
        g.edit(None, Some(play(2, 1)), true).unwrap();
        assert_eq!(g.others[3], 0);
        assert_eq!(g.entries.len(), 2);
        assert!(g.adjust(3, [-1, 0, 0, 0, 0]).is_err());
        assert_eq!(g.adjustments[&3][0], 1);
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
    fn wild_cards_validate_without_changing_inventory() {
        let cards = |labels: &[&str]| {
            let mut c = ZERO;
            for label in labels {
                c.add_label(label).unwrap();
            }
            c
        };
        let bomb = cards(&["♣5", "♣5", "♥5", "♥2"]);
        assert!(playable(&bomb, 2));
        assert!(!playable(&bomb, 3));
        assert!(!playable(&cards(&["♣5", "♣5", "♥5", "2"]), 2));
        assert!(!playable(&cards(&["♣5", "♣5", "♥5", "♦2"]), 2));
        assert!(!playable(&cards(&["大王", "♥2"]), 2));
        assert!(playable(&cards(&["♥2", "♥2", "♠3", "♣5", "♦7"]), 2));
        let mut g = game();
        let mut frame = [ZERO; 4];
        frame[1] = bomb;
        g.observe(frame);
        g.observe(frame);
        assert_eq!(g.entries[0].play.cards, bomb);
        assert_eq!(g.left[1], 23);
        assert_eq!(g.others[2], 7);
        assert_eq!(g.others.known[1][0], 1);
    }
    #[test]
    fn reread_only_accepts_stable_completion_of_the_same_play() {
        let mut g = game();
        let mut f = [ZERO; 4];
        for label in ["♣3", "♦8"] {
            f[1].add_label(label).unwrap();
        }
        for _ in 0..4 {
            assert!(!g.observe_frame(f, true));
        }
        let mut interrupted = g.clone();
        let mut changed = f;
        changed[2] = play(2, 1).cards;
        assert!(interrupted.observe_frame(changed, true));
        assert!(interrupted.paused && interrupted.entries.is_empty());
        assert_eq!(interrupted.review.as_ref().unwrap().seat, 1);
        interrupted.resume();
        assert!(interrupted.review.is_none());
        assert!(!interrupted.observe_frame(changed, true));
        for label in ["♠3", "♦3", "♠8"] {
            f[1].add_label(label).unwrap();
        }
        assert!(!g.observe_frame(f, true));
        assert!(g.observe_frame(f, true));
        assert!(!g.observe_frame(f, true));
        assert!(!g.paused);
        assert_eq!(g.entries.len(), 1);
        assert_eq!(g.entries[0].play.cards, f[1]);
        assert_eq!(count(&g.others), 76);
    }
    #[test]
    fn review_is_atomic_and_resume_never_charges_twice() {
        let mut g = game();
        let mut f = [ZERO; 4];
        f[1].add_label("♣3").unwrap();
        f[1].add_label("♦8").unwrap();
        for _ in 0..8 {
            g.observe_frame(f, true);
        }
        assert!(g.resolve(g.review.clone().unwrap()).is_err());
        assert!(g.paused && g.review.is_some());
        assert_eq!(count(&g.others), 81);
        let fixed = play(1, 2);
        g.resolve(fixed.clone()).unwrap();
        assert!(!g.paused && g.review.is_none());
        assert!(g.resolve(fixed.clone()).is_err());
        f[1] = fixed.cards;
        for _ in 0..8 {
            assert!(!g.observe_frame(f, true));
        }
        assert_eq!(count(&g.others), 79);
    }
    #[test]
    fn revealed_suit_updates_the_same_play_once() {
        let mut g = game();
        let mut f = [ZERO; 4];
        for label in ["♥4", "♣4", "4"] {
            f[1].add_label(label).unwrap();
        }
        assert!(!g.observe_frame(f, true));
        assert!(g.observe_frame(f, true));
        assert_eq!(count(&g.others), 78);
        f[1].known[2][11] += 1;
        assert!(!g.observe_frame(f, true));
        assert!(g.observe_frame(f, true));
        assert_eq!(g.entries[0].play.cards, f[1]);
        assert_eq!(g.entries.len(), 1);
        assert!(!g.paused);
        assert_eq!(count(&g.others), 78);
        g.undo().unwrap();
        assert_eq!(count(&g.others), 81);
    }
    #[test]
    fn classic_animation_does_not_commit_partial_plays() {
        let mut g = game();
        let mut f = [ZERO; 4];
        f[1] = play(1, 1).cards;
        for _ in 0..2 {
            assert!(!g.observe_frame(f, true));
        }
        f[1] = play(1, 4).cards;
        assert!(!g.observe_frame(f, true));
        assert!(g.observe_frame(f, true));
        assert_eq!(g.left[1], 23);
        f[2].add_label("♣3").unwrap();
        f[2].add_label("♥8").unwrap();
        for _ in 0..3 {
            assert!(!g.observe_frame(f, true));
        }
        for label in ["♦3", "♦3", "♠8"] {
            f[2].add_label(label).unwrap();
        }
        assert!(!g.observe_frame(f, true));
        assert!(g.observe_frame(f, true));
        assert_eq!(g.left[2], 22);
        assert!(!g.paused);
        assert_eq!(g.entries.len(), 2);
        f[3].add_label("♠9").unwrap();
        for _ in 0..2 {
            assert!(!g.observe_frame(f, true));
        }
        assert!(g.observe_frame(f, true));
        assert_eq!(g.left[3], 26);
        f[0].add_label("♣5").unwrap();
        f[0].add_label("♦7").unwrap();
        for _ in 0..7 {
            assert!(!g.observe_frame(f, true));
            assert!(!g.paused);
        }
        assert!(g.observe_frame(f, true));
        assert!(g.paused);
        assert_eq!(
            g.review,
            Some(Play {
                seat: 0,
                cards: f[0]
            })
        );
        assert_eq!(g.entries.len(), 3);
    }

    #[test]
    fn interrupted_straight_and_reappearing_subset() {
        let mut g = game();
        let mut f = [ZERO; 4];
        for label in ["♣6", "♣5", "♦4", "♠3", "♦2"] {
            f[3].add_label(label).unwrap();
        }
        for frame in [f, [ZERO; 4], f, f, [ZERO; 4], [ZERO; 4]] {
            g.observe_frame(frame, true);
        }
        assert_eq!(g.left[3], 22);
        let mut partial = [ZERO; 4];
        partial[3].add_label("♣6").unwrap();
        for frame in [partial, partial, partial, f, f] {
            g.observe_frame(frame, true);
        }
        assert_eq!(g.entries.len(), 1);
        assert_eq!(g.entries[0].play.cards, f[3]);
        assert_eq!(count(&g.others), 76);
        assert!(!g.paused);
    }
    #[test]
    fn animation_expands_one_automatic_play_and_undo() {
        let mut g = game();
        let mut f = [ZERO; 4];
        for label in ["♥5", "♠5"] {
            f[1].add_label(label).unwrap();
        }
        for _ in 0..2 {
            g.observe_frame(f, true);
        }
        for label in ["♦5", "♣5"] {
            f[1].add_label(label).unwrap();
        }
        for _ in 0..4 {
            g.observe_frame(f, true);
        }
        assert!(!g.paused);
        assert_eq!(g.entries.len(), 1);
        assert_eq!(g.left[1], 23);
        assert_eq!(count(&g.others), 77);
        g.undo().unwrap();
        assert_eq!(count(&g.others), 81);
        assert!(!g.can_undo);
    }
    #[test]
    fn new_play_during_clear_is_not_an_expansion() {
        let mut g = game();
        let mut f = [ZERO; 4];
        f[3].add_label("♥3").unwrap();
        for _ in 0..3 {
            g.observe_frame(f, true);
        }
        f[2].add_label("♦4").unwrap();
        for _ in 0..2 {
            g.observe_frame(f, true);
        }
        f[3] = ZERO;
        for _ in 0..2 {
            g.observe_frame(f, true);
        }
        f[2] = ZERO;
        for label in ["♠3", "♥3", "♦3", "♦3"] {
            f[3].add_label(label).unwrap();
        }
        for _ in 0..2 {
            g.observe_frame(f, true);
        }
        assert!(!g.paused);
        assert_eq!(g.entries.len(), 3);
        assert_eq!(g.left, [27, 27, 26, 22]);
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
