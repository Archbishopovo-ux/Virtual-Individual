// Extracted original native ball pointer state; standard ball always disables legacy Away.
pub const BALL_WINDOW_WIDTH:f64=72.0;
pub const BALL_WINDOW_HEIGHT:f64=96.0;
/// 小球手势（现役 `island/island.mjs`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BallGesture {
    /// 轻碰：陷一下＋暖一下；**不开口、不弹字、不出声**。
    Tap,
    /// 连点够数 → 飞走。
    Away,
}

/// 连点判定窗口（毫秒；现役：2.6 秒内 5 下）。
pub const BALL_AWAY_WINDOW_MS: u64 = 2600;
/// 连点满几下方才飞走。
pub const BALL_AWAY_CLICKS: u32 = 5;
/// 飞走动画时长（毫秒；现役 `data-away` 5.2s）。
pub const BALL_AWAY_MS: u64 = 5200;
/// 竖窗与小球的交接时长（毫秒；现役 `HANDOFF_MS`）。
pub const HANDOFF_MS: u64 = 180;

/// 小球连点判定器（纯逻辑；时间由调用方给 → 测得准）。
#[derive(Clone, Debug, Default)]
pub struct BallTaps {
    /// 这一轮连点的次数。
    count: u32,
    /// 这一轮连点的第一下（毫秒）。
    started_at_ms: Option<u64>,
}

impl BallTaps {
    /// 空的判定器（还没点过）。
    pub fn new() -> Self {
        Self::default()
    }

    /// 记一下点击（`at_ms`＝单调时钟毫秒），返回这一下的手势。
    ///
    /// 口径：2.6 秒内点满 5 下 → `Away`（飞走），并把计数清零（下一轮从头数）；
    /// 其余都是 `Tap`（轻碰）。
    pub fn tap(&mut self, at_ms: u64) -> BallGesture {
        let in_window = match self.started_at_ms {
            Some(start) => at_ms.saturating_sub(start) <= BALL_AWAY_WINDOW_MS,
            None => false,
        };
        if !in_window {
            // 上一轮过期了（或还没开始）→ 重新数。
            self.started_at_ms = Some(at_ms);
            self.count = 0;
        }
        self.count += 1;
        if self.count >= BALL_AWAY_CLICKS {
            self.count = 0;
            self.started_at_ms = None;
            return BallGesture::Away;
        }
        BallGesture::Tap
    }

    /// 这一轮已经点了几下（读数用）。
    pub fn count(&self) -> u32 {
        self.count
    }
}

/// 回程动画时长（毫秒；与现役旧岛 `island.mjs` 的 `5200 + 1000` away 超时一致）。
pub const BALL_BACK_MS: u64 = 1000;
/// 5 连点触发飞走后的完整输入保护窗（5200ms 飞走 + 1000ms 回程）。
pub const BALL_AWAY_GUARD_MS: u64 = BALL_AWAY_MS + BALL_BACK_MS;
/// 拖拽阈值（屏幕 DIP 坐标差绝对值严格大于 3；与旧岛 `island.mjs` 一致）。
pub const BALL_DRAG_THRESHOLD_DIP: f64 = 3.0;

#[derive(Clone, Copy, Debug)]
struct ActiveBallPointer {
    pointer_id: i32,
    start_x: f64,
    start_y: f64,
    origin_x: i32,
    origin_y: i32,
    scale: f64,
    moved: bool,
}

/// 小球拖拽、连点与 away 保护状态机（纯逻辑；屏幕 DIP 位移按窗口 scale 换算为原生外框物理坐标）。
#[derive(Clone, Debug, Default)]
pub struct BallDragState {
    taps: BallTaps,
    away_until_ms: Option<u64>,
    active: Option<ActiveBallPointer>,
    /// 仅标准球置 true：关闭 5 连点飞走与 away 保护窗，保留 Tap 回调供轻碰/三击呼唤。
    /// 默认 false（Sirius 与既有默认行为完全不变）。
    disable_away: bool,
}

/// 原生窗口捕获桥转发的指针事件种类（来自页面 window 捕获监听，不经 Dioxus DOM 冒泡委托）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BallPointerKind {
    Down,
    Move,
    Up,
    Cancel,
}

impl BallDragState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_away(&self, at_ms: u64) -> bool {
        self.away_until_ms.is_some_and(|until| at_ms < until)
    }

    /// 设置是否关闭 5 连点飞走（仅标准球调用；默认 false 不动 Sirius）。
    pub fn set_disable_away(&mut self, disable: bool) {
        self.disable_away = disable;
        if disable {
            self.away_until_ms = None;
        }
    }

    pub fn context_menu_allowed(&self, at_ms: u64) -> bool {
        !self.is_away(at_ms)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn pointer_down(
        &mut self,
        pointer_id: i32,
        is_primary: bool,
        primary_button: bool,
        sx: f64,
        sy: f64,
        origin_x: i32,
        origin_y: i32,
        scale: f64,
        at_ms: u64,
    ) -> bool {
        if self.is_away(at_ms) || !is_primary || !primary_button || self.active.is_some() {
            return false;
        }
        let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
        self.active = Some(ActiveBallPointer {
            pointer_id,
            start_x: sx,
            start_y: sy,
            origin_x,
            origin_y,
            scale,
            moved: false,
        });
        true
    }

    /// 返回需要移动到的原生外框物理坐标；仅由屏幕绝对坐标与按下时锚定原点计算，不自反馈累加。
    pub fn pointer_move(&mut self, pointer_id: i32, sx: f64, sy: f64, at_ms: u64) -> Option<(i32, i32)> {
        if self.is_away(at_ms) {
            self.active = None;
            return None;
        }
        let a = self.active.as_mut().filter(|a| a.pointer_id == pointer_id)?;
        let (dx, dy) = (sx - a.start_x, sy - a.start_y);
        if !a.moved {
            if !(dx.abs() > BALL_DRAG_THRESHOLD_DIP || dy.abs() > BALL_DRAG_THRESHOLD_DIP) {
                return None;
            }
            a.moved = true;
        }
        let x = a.origin_x.saturating_add((dx * a.scale).round() as i32);
        let y = a.origin_y.saturating_add((dy * a.scale).round() as i32);
        Some((x, y))
    }

    /// 匹配指针抬起：拖拽过、release 时位移超阈值或处于 away 保护期均不产生 tap。
    pub fn pointer_up(&mut self, pointer_id: i32, sx: f64, sy: f64, at_ms: u64) -> Option<BallGesture> {
        if self.active.as_ref().is_none_or(|a| a.pointer_id != pointer_id) {
            return None;
        }
        let a = self.active.take()?;
        let dragged = a.moved
            || (sx - a.start_x).abs() > BALL_DRAG_THRESHOLD_DIP
            || (sy - a.start_y).abs() > BALL_DRAG_THRESHOLD_DIP;
        if dragged || self.is_away(at_ms) {
            return None;
        }
        let gesture = if self.disable_away { BallGesture::Tap } else { self.taps.tap(at_ms) };
        if gesture == BallGesture::Away {
            self.away_until_ms = Some(at_ms.saturating_add(BALL_AWAY_GUARD_MS));
        }
        Some(gesture)
    }

    /// pointercancel / lostpointercapture 取消当前指针，绝不计 tap。
    pub fn pointer_cancel(&mut self, pointer_id: i32) {
        if self.active.as_ref().is_some_and(|a| a.pointer_id == pointer_id) {
            self.active = None;
        }
    }

    /// 原生 window 捕获桥单通道事件入口：返回（需移动到的外框物理坐标, 轻碰/飞走手势）。
    ///
    /// down/move/up/cancel 在同一队列按序串行处理；`Move` 时主键已不再按下（`buttons & 1 == 0`）
    /// 立即 fail closed 取消，绝不移窗或误计 tap。原 `pointer_*` 契约与阈值保持不变。
    #[allow(clippy::too_many_arguments)]
    pub fn bridge_event(
        &mut self,
        kind: BallPointerKind,
        pointer_id: i32,
        sx: f64,
        sy: f64,
        is_primary: bool,
        button: i16,
        buttons: u16,
        origin_x: i32,
        origin_y: i32,
        scale: f64,
        at_ms: u64,
    ) -> (Option<(i32, i32)>, Option<BallGesture>) {
        match kind {
            BallPointerKind::Down => {
                self.pointer_down(pointer_id, is_primary, button == 0, sx, sy, origin_x, origin_y, scale, at_ms);
                (None, None)
            }
            BallPointerKind::Move => {
                if buttons & 1 == 0 {
                    self.pointer_cancel(pointer_id);
                    return (None, None);
                }
                (self.pointer_move(pointer_id, sx, sy, at_ms), None)
            }
            BallPointerKind::Up => (None, self.pointer_up(pointer_id, sx, sy, at_ms)),
            BallPointerKind::Cancel => {
                self.pointer_cancel(pointer_id);
                (None, None)
            }
        }
    }
}

/// 小球在屏幕上的锚点 y（DIP；现役：顶部正中，y=12）。
pub const BALL_ANCHOR_Y: f64 = 12.0;

/// 小球窗左上角的 x（DIP；屏宽 − 球窗宽，除二 → 顶部正中）。
pub fn ball_anchor_x(screen_width_dip: f64) -> f64 {
    (screen_width_dip - BALL_WINDOW_WIDTH) / 2.0
}

/// 标准球三击呼唤窗口（毫秒；照 v8 原件 `taps.filter(t => now - t < 520)` 滑动窗口）。
pub const STANDARD_SUMMON_WINDOW_MS: u64 = 520;

/// 标准球三击计数：只接收桥判定完成的非拖拽 `Tap`，避免按下即触发导致拖动误播呼唤。
#[derive(Default, Debug)]
pub struct StandardSummonTaps {
    times: Vec<u64>,
}

impl StandardSummonTaps {
    pub fn new() -> Self {
        Self::default()
    }

    /// 记一次有效轻碰；满 3 击清零并返回 true（触发呼唤），其余返回 false（轻碰反馈）。
    pub fn tap(&mut self, at_ms: u64) -> bool {
        self.times.retain(|t| at_ms.saturating_sub(*t) < STANDARD_SUMMON_WINDOW_MS);
        self.times.push(at_ms);
        if self.times.len() >= 3 {
            self.times.clear();
            return true;
        }
        false
    }
}


#[cfg(test)]
mod generic_tests {
 use super::*;
 #[test] fn standard_taps_drag_and_cancel() {
 let mut g=BallDragState::new();g.set_disable_away(true);let mut t=StandardSummonTaps::new();
 for i in 0..3 {assert!(g.pointer_down(i,true,true,2.0,4.0,100,200,1.5,100*i as u64));assert_eq!(g.pointer_up(i,2.0,4.0,100*i as u64),Some(BallGesture::Tap));assert_eq!(t.tap(100*i as u64),i==2);}
 assert!(g.pointer_down(4,true,true,2.0,4.0,100,200,1.5,500));assert_eq!(g.pointer_move(4,6.0,8.0,510),Some((106,206)));assert_eq!(g.pointer_up(4,6.0,8.0,520),None);
 assert!(g.pointer_down(5,true,true,2.0,4.0,100,200,1.5,600));g.pointer_cancel(5);assert_eq!(g.pointer_up(5,2.0,4.0,610),None);assert!(g.context_menu_allowed(620));
 }
}
