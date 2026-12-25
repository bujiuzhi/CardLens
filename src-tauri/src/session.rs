use crate::{
    capture,
    ledger::{Cards, Game, Play, RANKS},
    rounds::{self, Cues, Follow},
    storage::Profile,
    vision::{self, Patterns},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct Table(Mutex<Inner>);
#[derive(Default)]
struct Inner {
    update: Option<UpdatePhase>,
    revision: u64,
    game: Option<Game>,
    scanner: Option<Arc<Scanner>>,
}
// 更新与开局共用同一把锁。网络请求期间不持锁，失败或取消后自动允许开局。
enum UpdatePhase {
    Download,
    Install,
}
pub(crate) struct UpdateLease<'a>(&'a Mutex<Inner>);
impl UpdateLease<'_> {
    pub(crate) fn installing(&self) {
        self.0.lock().unwrap().update = Some(UpdatePhase::Install);
    }
}
impl Drop for UpdateLease<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap().update = None;
    }
}
impl Table {
    // 管理操作与开始牌局、升级互斥，暂停中的识别也保留原配置。
    pub(crate) fn while_idle(
        &self,
        change: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let state = self.0.lock().map_err(|_| "无法读取牌局状态")?;
        if state.game.is_some() || state.update.is_some() {
            return Err("请在牌局或更新结束后管理配置".into());
        }
        change()
    }
    pub fn installing(&self) -> bool {
        matches!(self.0.lock().unwrap().update, Some(UpdatePhase::Install))
    }
    pub(crate) fn begin_update(&self) -> Result<UpdateLease<'_>, String> {
        let mut inner = self.0.lock().unwrap();
        if inner.game.is_some() {
            return Err("请先结束本局再更新。".into());
        }
        if inner.update.is_some() {
            return Err("更新正在进行，请勿重复安装。".into());
        }
        inner.update = Some(UpdatePhase::Download);
        Ok(UpdateLease(&self.0))
    }
}

struct Scanner {
    source: String,
    config: Profile,
    patterns: Patterns,
}
impl Scanner {
    fn bind(source: String, config: Profile, game: &mut Game) -> Result<Arc<Self>, String> {
        config.validate()?;
        let patterns = vision::compile(&config.templates)?;
        // 仅有某种花色的模板不能覆盖该点数的其他花色。
        let labels: std::collections::HashSet<_> = config
            .templates
            .iter()
            .filter(|t| t.scope != vision::Scope::Hand)
            .map(|t| t.label.as_str())
            .collect();
        game.limited = RANKS.iter().enumerate().any(|(i, &rank)| {
            !labels.contains(rank)
                && (i < 2
                    || crate::ledger::SUITS
                        .iter()
                        .any(|s| !labels.contains(format!("{s}{rank}").as_str())))
        });
        game.live = true;
        Ok(Arc::new(Self {
            source,
            config,
            patterns,
        }))
    }

    fn scan(
        &self,
        cache: &mut Option<(image::RgbImage, [Cards; 4])>,
        check: bool,
        waiting: bool,
    ) -> Result<([Cards; 4], Option<Cues>, Cards), String> {
        if self.source.starts_with("m-") {
            capture::check_overlap(&self.source, self.config.rect)?;
        }
        let frame = capture::grab(&self.source)?;
        let p = &self.config;
        if !capture::size_matches(
            &self.source,
            Some(p.rect),
            p.size,
            frame.dimensions(),
            self.patterns.is_empty(),
        ) {
            return Err("游戏窗口大小变了，请重新框选牌桌。".into());
        }
        let (x, y, w, h) = p.rect.pixels(frame.width(), frame.height())?;
        let crop = image::imageops::crop_imm(&frame, x, y, w, h).to_image();
        let rgb = image::DynamicImage::ImageRgba8(crop).into_rgb8();
        if rgb.as_raw().iter().step_by(13).all(|v| *v < 9) {
            return Err("看不到游戏画面，请重新选择窗口。".into());
        }
        let cues = check.then(|| rounds::read(&rgb, waiting));
        let mut hand = Cards::default();
        if waiting && cues.is_some_and(|c| !c.settled && c.exchange.is_none()) {
            for hit in vision::detect(&rgb, &p.regions[..1], &self.patterns, 0)? {
                hand.add_label(&hit.label)?;
            }
        }
        // 静止区域复用结果，仍送入稳定帧判定。背景动画和手牌变化无需重新匹配。
        if let Some((previous, cards)) = cache {
            let unchanged = previous.dimensions() == rgb.dimensions()
                && p.regions.iter().skip(1).all(|rect| {
                    let Ok((x, y, a, b)) = rect.pixels(w, h) else {
                        return false;
                    };
                    (y..y + b).all(|row| {
                        let start = ((row * w + x) * 3) as usize;
                        let range = start..start + a as usize * 3;
                        previous.as_raw()[range.clone()] == rgb.as_raw()[range]
                    })
                });
            if unchanged {
                return Ok((*cards, cues, hand));
            }
        }
        let mut result = [Cards::default(); 4];
        for hit in vision::detect(&rgb, &p.regions, &self.patterns, 1)? {
            result[hit.region - 1].add_label(&hit.label)?;
        }
        *cache = Some((rgb, result));
        Ok((result, cues, hand))
    }
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    revision: u64,
    game: Option<Game>,
}
impl Inner {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            revision: self.revision,
            game: self.game.clone(),
        }
    }
    fn notify(&mut self, app: &AppHandle) -> Snapshot {
        self.revision += 1;
        let state = self.snapshot();
        if let Some(tray) = app.tray_by_id("cardlens") {
            let status = match self.game.as_ref() {
                None => "待机",
                Some(g) if g.auto_hold => "待核对",
                Some(g) if g.paused => "已暂停",
                Some(g) if g.waiting.is_some() => "等下一局",
                Some(g) if g.live => "采集中",
                Some(_) => "手动记牌",
            };
            let active = self.game.is_some();
            // UI 线程也可能正在请求暂停，持有牌账锁时不能同步等待托盘。
            let _ = app.run_on_main_thread(move || {
                let _ = tray.set_tooltip(Some(format!("牌镜 · {status}")));
                #[cfg(target_os = "macos")]
                let _ = tray.set_title(Some(if active { status } else { "" }));
            });
        }
        let _ = app.emit("table-change", &state);
        state
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Hand {
        cards: Cards,
    },
    Adjust {
        rank: usize,
        offset: [i8; 5],
    },
    Start {
        #[serde(default)]
        adjustments: Vec<(usize, [i8; 5])>,
        hand: Cards,
        level: usize,
        source: Option<String>,
        profile: Option<Box<Profile>>,
    },
    Rebind {
        source: String,
        profile: Box<Profile>,
    },
    Pause,
    Resume,
    Resolve {
        play: Play,
    },
    Undo,
    Edit {
        id: Option<usize>,
        play: Option<Play>,
    },
    Reset,
}
#[tauri::command]
pub fn table_state(table: tauri::State<Table>) -> Snapshot {
    table.0.lock().unwrap().snapshot()
}

#[tauri::command]
pub async fn table_action(
    app: AppHandle,
    revision: u64,
    action: Action,
) -> Result<Snapshot, String> {
    let table = app.state::<Table>();
    let mut inner = table.0.lock().unwrap();
    if revision != inner.revision {
        return Err("牌局已更新，请核对后重试".into());
    }
    let start = inner.dispatch(action)?;
    let result = inner.notify(&app);
    if start {
        let scanner = inner.scanner.clone().unwrap();
        let handle = app.clone();
        std::thread::spawn(move || monitor(handle, scanner));
    }
    Ok(result)
}
// 每局仅一个串行采集线程。截图和匹配不持锁，提交前校验局身份与修订号。
fn monitor(app: AppHandle, scanner: Arc<Scanner>) {
    let table = app.state::<Table>();
    let mut cache = None;
    let mut follow = Follow::default();
    let mut tick = 0u32;
    loop {
        let now = Instant::now();
        let revision = {
            let inner = table.0.lock().unwrap();
            if !inner
                .scanner
                .as_ref()
                .is_some_and(|s| Arc::ptr_eq(s, &scanner))
            {
                return;
            }
            inner
                .game
                .as_ref()
                .filter(|g| !g.paused || g.auto_hold)
                .map(|g| (inner.revision, g.continuous, g.waiting.is_some()))
        };
        if let Some((revision, continuous, waiting)) = revision {
            // 正常出牌按原频率采样，阶段文字降低频率读取，不阻塞界面。
            let result = scanner.scan(
                &mut cache,
                continuous && (waiting || tick % 4 == 0),
                waiting,
            );
            tick = tick.wrapping_add(1);
            let mut inner = table.0.lock().unwrap();
            if revision == inner.revision {
                if let Some(g) = inner.game.as_mut() {
                    let changed = match result {
                        Ok((frame, cues, hand)) => {
                            let transition = continuous && follow.step(g, cues, hand, frame);
                            if transition
                                || g.waiting.is_some()
                                || g.paused
                                || cues.is_some_and(|c| c.settled)
                            {
                                transition
                            } else {
                                let changed = g.observe_frame(frame, scanner.patterns.is_empty());
                                // 自动纠错停扣牌但允许监听结算。用户主动暂停始终停止采集。
                                if g.paused && continuous {
                                    if g.left.iter().filter(|n| **n == 0).count() >= 3 {
                                        g.wait_round("等待下一局");
                                    } else {
                                        g.auto_hold = true;
                                    }
                                }
                                changed
                            }
                        }
                        Err(msg) => {
                            g.pause(&msg);
                            g.capture_issue = true;
                            true
                        }
                    };
                    if changed {
                        inner.notify(&app);
                    }
                }
            }
        } else {
            cache = None;
            follow = Follow::default();
        }
        std::thread::sleep(Duration::from_millis(200).saturating_sub(now.elapsed()));
    }
}
pub fn pause(app: &AppHandle) {
    let table = app.state::<Table>();
    let mut inner = table.0.lock().unwrap();
    if let Some(g) = inner.game.as_mut() {
        if !g.paused || g.auto_hold {
            g.stop_capture();
            inner.notify(app);
        }
    }
}

impl Inner {
    fn dispatch(&mut self, action: Action) -> Result<bool, String> {
        if self.update.is_some() {
            return Err("正在更新，暂时无法开始记牌。".into());
        }
        let mut start = false;
        match action {
            Action::Start {
                adjustments,
                hand,
                level,
                source,
                profile,
            } => {
                if self.game.is_some() {
                    return Err("请先结束当前牌局".into());
                }
                let mut game = Game::new(hand, level, source.is_some())?;
                for (rank, offset) in adjustments {
                    game.adjust(rank, offset)?;
                }
                if let Some(source) = source {
                    let config = *profile.ok_or("请先确认牌桌范围")?;
                    // 每局只由用户确认开始，旧客户端传入的连局选项也不启用。
                    self.scanner = Some(Scanner::bind(source, config, &mut game)?);
                    start = true;
                }
                self.game = Some(game);
            }
            Action::Rebind { source, profile } => {
                let game = self.game.as_mut().ok_or("没有正在进行的牌局")?;
                if !game.paused {
                    return Err("请先暂停，再更换采集区域".into());
                }
                let continuous = game.continuous && profile.templates.is_empty();
                self.scanner = Some(Scanner::bind(source, *profile, game)?);
                game.continuous = continuous;
                if !continuous {
                    game.waiting = None;
                }
                game.pause("已换好画面，请补上暂停时漏记的牌。");
                start = true;
            }
            Action::Reset => {
                self.scanner = None;
                self.game = None;
            }
            action => {
                let g = self.game.as_mut().ok_or("请先确认开局")?;
                if g.waiting.is_some() && !matches!(action, Action::Pause | Action::Resume) {
                    return Err("正在等待新一局，上局记录仅供查看。".into());
                }
                match action {
                    Action::Pause => g.stop_capture(),
                    Action::Resume => {
                        if g.waiting.is_none() && g.left.iter().filter(|n| **n == 0).count() >= 3 {
                            return Err("三家已出完，请结束本局或修正记录".into());
                        }
                        g.resume()
                    }
                    Action::Resolve { play } => g.resolve(play)?,
                    Action::Hand { cards } => g.correct_hand(cards)?,
                    Action::Adjust { rank, offset } => g.adjust(rank, offset)?,
                    Action::Undo => {
                        if !g.undo()? && g.live {
                            g.pause("已撤销，请核对牌面后继续")
                        }
                    }
                    Action::Edit { id, play } => {
                        g.edit(id, play, false)?;
                        if g.live {
                            g.pause("记录已改好，可以继续记牌。")
                        }
                    }
                    _ => unreachable!(),
                }
                if g.continuous
                    && g.waiting.is_none()
                    && g.left.iter().filter(|n| **n == 0).count() >= 3
                {
                    g.wait_round("等待下一局");
                }
            }
        }

        Ok(start)
    }
}
/// 无窗口手动事件验收，复用正式命令的状态转移和冲突校验。
pub fn replay(actions: Vec<Action>) -> Result<Snapshot, String> {
    let mut inner = Inner::default();
    for action in actions {
        if inner.dispatch(action)? {
            return Err("离线回放不能绑定采集源".into());
        }
        inner.revision += 1;
    }
    Ok(inner.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_templates_bind_live_with_caution() {
        let full = vision::Rect {
            x: 0.,
            y: 0.,
            w: 1.,
            h: 1.,
        };
        let mut table = Inner::default();
        let action = Action::Start {
            adjustments: Default::default(),
            hand: vec![0, 0, 8, 8, 8, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                .try_into()
                .unwrap(),
            level: 2,
            source: Some("w-test".into()),
            profile: Some(Box::new(Profile {
                name: String::new(),
                size: [1800, 1100],
                rect: full,
                regions: [full; 5],
                templates: vec![],
            })),
        };
        assert!(table.dispatch(action).unwrap());
        let game = table.game.unwrap();
        assert!(game.live && game.limited);
        assert!(table.scanner.unwrap().patterns.is_empty());
    }
    #[test]
    fn update_and_game_exclude_each_other() {
        let table = Table::default();
        let start = || Action::Start {
            adjustments: Default::default(),
            hand: vec![0, 0, 8, 8, 8, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                .try_into()
                .unwrap(),
            level: 2,
            source: None,
            profile: None,
        };
        let lease = table.begin_update().unwrap();
        assert!(table.while_idle(|| Ok(())).is_err());
        assert!(table.begin_update().is_err());
        assert!(table.0.lock().unwrap().dispatch(start()).is_err());
        assert!(!table.installing());
        lease.installing();
        assert!(table.installing());
        drop(lease);
        assert!(!table.installing());
        table.0.lock().unwrap().dispatch(start()).unwrap();
        assert!(table.while_idle(|| Ok(())).is_err());
        assert!(table.begin_update().is_err());
        table.0.lock().unwrap().dispatch(Action::Pause).unwrap();
        assert!(table.while_idle(|| Ok(())).is_err());
        assert!(table.begin_update().is_err());
        table.0.lock().unwrap().dispatch(Action::Reset).unwrap();
        assert!(table.while_idle(|| Ok(())).is_ok());
        assert!(table.begin_update().is_ok());
    }
}
