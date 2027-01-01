//! 托盘右键自绘菜单的纯逻辑（不依赖 Dioxus、WebView 或任何系统 API）。
//!
//! 这一层只做五件可单测的事：
//! 1. 外观（标准浅暖灰 / Sirius 深色）解析；
//! 2. 菜单尺寸（DIP）与按托盘所在屏 work area、DPI 缩放后的窗口定位；
//! 3. 单实例弹层状态机（首次建立 / 重复右键复用同窗 / 关闭 / 销毁重建）；
//! 4. 真实动作开关与禁用项闸门（禁用/只读状态/未知 id 一律不发命令）；
//! 5. 方向键/Home/End 的可见焦点游走（跳过分隔线、只读状态与禁用项）。
//!
//! 菜单内容本身不在这里另造：运行时由 `crate::tray_menu(status)` 生成行后喂进来，
//! 本模块只负责展示与交互约束；窗口/DPI/Win32 work area 接线在 `tray/popup.rs` 与 `shell.rs`。

/// 菜单逻辑宽（DIP）。
pub const MENU_WIDTH_DIP: f64 = 224.0;
/// 每个菜单项（动作/只读状态）逻辑高（DIP）。
pub const MENU_ITEM_HEIGHT_DIP: f64 = 36.0;
/// 分隔线块逻辑高（DIP，含上下留白与 1px 细线）。
pub const MENU_SEPARATOR_HEIGHT_DIP: f64 = 9.0;
/// 菜单容器上下内边距合计（DIP）。CSS `padding:5px 0` → 10；边框 1px×2 与行高合计
/// 正好等于 [`menu_size_dip`]：198 + 10 + 2 = 210（DIP）。
pub const MENU_PADDING_Y_DIP: f64 = 10.0;
/// 菜单容器左右边框合计（DIP）。窗口尺寸只计宽/高；高度里已含上下边框。
pub const MENU_BORDER_DIP: f64 = 2.0;

/// 两套产品外观（与 `vi-base-ui` 的 `Appearance` 解析口径一致）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Theme {
    /// 标准浅暖灰竖窗。
    Standard,
    /// Sirius 带立绘人格深色外观。
    Sirius,
}

impl Theme {
    /// 与 `vi-base-ui::appearance::Appearance::parse` 及桌面 `ui.rs` 的环境口径一致：
    /// 未设置 `VI_BASE_APPEARANCE` → Sirius；设置后只有 sirius/persona/portrait 为 Sirius，
    /// 其余（含 `standard`）为 Standard。
    pub fn from_env(value: Option<&str>) -> Self {
        match value {
            None => Theme::Sirius,
            Some(raw) => match raw.trim().to_ascii_lowercase().as_str() {
                "sirius" | "persona" | "portrait" => Theme::Sirius,
                _ => Theme::Standard,
            },
        }
    }

    /// DOM 属性 `data-theme` 的值。
    pub fn as_str(self) -> &'static str {
        match self {
            Theme::Standard => "standard",
            Theme::Sirius => "sirius",
        }
    }
}

/// 物理像素矩形（屏幕坐标，允许负坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Rect { left, top, right, bottom }
    }

    pub fn width(self) -> i32 {
        self.right.saturating_sub(self.left)
    }

    pub fn height(self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    pub fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// 物理像素点。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub fn new(x: i32, y: i32) -> Self {
        Point { x, y }
    }
}

/// 菜单行类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowKind {
    Item,
    Separator,
}

/// 一行菜单（动作项／只读状态行／分隔线）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MenuRow {
    pub kind: RowKind,
    pub label: String,
    /// 动作项的稳定 id（来自 `TrayAction::id()`）；只读状态行为 `None`。
    pub action_id: Option<String>,
    pub enabled: bool,
}

impl MenuRow {
    pub fn item(label: impl Into<String>, action_id: impl Into<String>, enabled: bool) -> Self {
        MenuRow {
            kind: RowKind::Item,
            label: label.into(),
            action_id: Some(action_id.into()),
            enabled,
        }
    }

    /// 只读状态行：不是动作、不可聚焦、永远不可点。
    pub fn status(label: impl Into<String>) -> Self {
        MenuRow {
            kind: RowKind::Item,
            label: label.into(),
            action_id: None,
            enabled: false,
        }
    }

    pub fn separator() -> Self {
        MenuRow {
            kind: RowKind::Separator,
            label: String::new(),
            action_id: None,
            enabled: false,
        }
    }

    /// 可聚焦且可产生命令的行。
    pub fn is_actionable(&self) -> bool {
        self.kind == RowKind::Item && self.action_id.is_some() && self.enabled
    }
}

/// 菜单视图快照（纯数据，可直接作为 Dioxus Signal 值）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MenuView {
    pub theme: Theme,
    pub rows: Vec<MenuRow>,
    /// 每次重新打开或菜单模型变化递增；弹层据此把焦点重置到首个可用项。
    pub generation: u64,
    /// Only changes for a new opening, never a row/theme update.
    pub opening: u64,
}

impl MenuView {
    pub fn new(theme: Theme, rows: Vec<MenuRow>) -> Self {
        MenuView { theme, rows, generation: 1, opening: 0 }
    }

    pub fn size_dip(&self) -> (f64, f64) {
        menu_size_dip(&self.rows)
    }
}

/// 按行数计算逻辑尺寸（DIP）：宽固定，高＝上下内边距 + 行高合计 + 上下 1px 边框。
pub fn menu_size_dip(rows: &[MenuRow]) -> (f64, f64) {
    let mut height = MENU_PADDING_Y_DIP + MENU_BORDER_DIP;
    for row in rows {
        height += match row.kind {
            RowKind::Separator => MENU_SEPARATOR_HEIGHT_DIP,
            RowKind::Item => MENU_ITEM_HEIGHT_DIP,
        };
    }
    (MENU_WIDTH_DIP, height)
}

/// 弹层最终落点与物理像素尺寸。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placement {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// 归一化 DPI 缩放：非法值（NaN/0/负数/无穷）回退 1.0。
pub fn normalize_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

/// 选托盘所在屏的探测点：优先托盘图标中心（物理像素），矩形无效时回退光标点。
pub fn monitor_probe_point(cursor: Point, tray: Rect) -> Point {
    if tray.width() > 0 && tray.height() > 0 {
        Point {
            x: tray.left.saturating_add(tray.width() / 2),
            y: tray.top.saturating_add(tray.height() / 2),
        }
    } else {
        cursor
    }
}

/// 把菜单放到托盘所在屏的 **work area**（物理像素；不含任务栏）内。
///
/// 规则（对齐 Windows `TrackPopupMenu` 的底部/左侧对齐习惯，再补屏幕方向与 DPI）：
/// - 任务栏在下：贴着托盘上沿向上开，避免盖住任务栏；
/// - 任务栏在上：贴着托盘下沿向下开；
/// - 任务栏在右：向左开；任务栏在左：向右开；
/// - 光标落在 work area 内：优先在光标下方开，下方放不下且上方放得下则翻到上方；
/// - 最后按 work area 边界夹取（含负坐标、左右/上下多屏偏移）；菜单比 work area 还大时
///   左上角贴 work area 左上角（不伪造缩放）。
pub fn place_menu(cursor: Point, work: Rect, scale: f64, rows: &[MenuRow]) -> Placement {
    let (logical_w, logical_h) = menu_size_dip(rows);
    let scale = normalize_scale(scale);
    let width = (logical_w * scale).round().max(1.0) as i32;
    let height = (logical_h * scale).round().max(1.0) as i32;
    let work_w = work.width().max(1);
    let work_h = work.height().max(1);

    let outside_top = cursor.y < work.top;
    let outside_bottom = cursor.y >= work.bottom;
    let outside_left = cursor.x < work.left;
    let outside_right = cursor.x >= work.right;

    let desired_x = if outside_right {
        cursor.x.saturating_sub(width)
    } else if outside_left {
        cursor.x
    } else {
        cursor.x
    };

    let desired_y = if outside_bottom {
        cursor.y.saturating_sub(height)
    } else if outside_top {
        cursor.y
    } else if cursor.y.saturating_add(height) > work.bottom
        && cursor.y.saturating_sub(height) >= work.top
    {
        cursor.y.saturating_sub(height)
    } else {
        cursor.y
    };

    let x = clamp_axis(desired_x, work.left, work_w, width);
    let y = clamp_axis(desired_y, work.top, work_h, height);
    Placement { x, y, width, height }
}

/// Keep the native shell's occupied edge out of an auto-hide monitor's full rcWork.
pub fn tray_safe_work_area(work: Rect, monitor: Rect, tray: Rect, taskbar: Option<Rect>) -> Rect {
    if tray.width() <= 0 || tray.height() <= 0 || monitor.width() <= 0 || monitor.height() <= 0 { return work; }
    let center = monitor_probe_point(Point::new(tray.left,tray.top),tray);
    if !monitor.contains(center.x,center.y) { return work; }
    let bar = taskbar.filter(|b| b.contains(center.x,center.y));
    let occupied = bar.unwrap_or(tray);
    let gaps = [
        occupied.left.abs_diff(monitor.left), occupied.top.abs_diff(monitor.top),
        occupied.right.abs_diff(monitor.right), occupied.bottom.abs_diff(monitor.bottom),
    ];
    let edges: &[usize] = match bar {
        Some(b) if b.width() > b.height() => &[1,3],
        Some(b) if b.height() > b.width() => &[0,2],
        _ => &[0,1,2,3],
    };
    let edge = *edges.iter().min_by_key(|&&i| gaps[i]).unwrap();
    let mut safe = work;
    match edge {
        0 => safe.left = safe.left.max(occupied.right.max(tray.right)),
        1 => safe.top = safe.top.max(occupied.bottom.max(tray.bottom)),
        2 => safe.right = safe.right.min(occupied.left.min(tray.left)),
        _ => safe.bottom = safe.bottom.min(occupied.top.min(tray.top)),
    }
    if safe.width() > 0 && safe.height() > 0 { safe } else { work }
}

fn clamp_axis(desired: i32, start: i32, span: i32, item: i32) -> i32 {
    if item >= span {
        return start;
    }
    let max = start.saturating_add(span.saturating_sub(item));
    desired.max(start).min(max)
}

/// 重复右键的结果：首次建立窗口，或复用同一窗口并刷新位置/状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RightClickOutcome {
    Created { generation: u64 },
    Reused { generation: u64 },
}

/// 点击菜单项的结果（闸门在机器内；禁用项、只读状态行、未知 id、未打开时一律无命令）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClickOutcome {
    /// 弹层未打开（重复/迟到点击），不派发。
    Closed,
    /// 行不存在、只读状态行或当前状态禁用，不派发。
    Disabled,
    /// 合法动作：先把弹层置为关闭，再只派发一次。
    Dispatched { action_id: String },
}

/// Actual foreground arbitration; no timing threshold and no WebView blur inference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusOutcome { Ignored, Keep, Dismiss, ActivationFailed }

/// 托盘自绘菜单单实例状态机。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PopupMachine {
    pub view: MenuView,
    pub open: bool,
    pub window_exists: bool,
    focused_opening: Option<u64>,
}

impl PopupMachine {
    pub fn new(theme: Theme, rows: Vec<MenuRow>) -> Self {
        PopupMachine {
            view: MenuView::new(theme, rows),
            open: false,
            window_exists: false,
            focused_opening: None,
        }
    }

    /// 外观（标准/Sirius）变化：变了才写回并递增 generation；返回是否变化。
    pub fn set_theme(&mut self, theme: Theme) -> bool {
        if self.view.theme == theme {
            return false;
        }
        self.view.theme = theme;
        self.view.generation = self.view.generation.wrapping_add(1);
        true
    }

    /// 当前快照（给弹层窗口/主线程日志用，不暴露可变引用）。
    pub fn snapshot(&self) -> MenuView {
        self.view.clone()
    }

    /// 窗口创建成功（`ensure` 阶段）登记；首次右键走 `Reused`（复用刚建好的隐藏窗）。
    pub fn note_window_created(&mut self) {
        self.window_exists = true;
    }

    /// 窗口销毁（被硬关/创建失败回退原生）。
    pub fn window_destroyed(&mut self) {
        self.window_exists = false;
        self.open = false;
    }

    /// 真实 World 状态变化：行有变化才写回并递增 generation；返回是否变化。
    pub fn sync_rows(&mut self, rows: Vec<MenuRow>) -> bool {
        if self.view.rows == rows {
            return false;
        }
        self.view.rows = rows;
        self.view.generation = self.view.generation.wrapping_add(1);
        true
    }

    /// 右键 Up（只在 Windows 自绘路径调用）：打开或复用同一个弹层，不创建第二个。
    pub fn right_click(&mut self) -> RightClickOutcome {
        self.open = true;
        self.view.opening = self.view.opening.wrapping_add(1);
        self.focused_opening = None;
        self.view.generation = self.view.generation.wrapping_add(1);
        if self.window_exists {
            RightClickOutcome::Reused { generation: self.view.generation }
        } else {
            self.window_exists = true;
            RightClickOutcome::Created { generation: self.view.generation }
        }
    }

    /// Reconcile only the current opening, with actual native foreground evidence.
    /// Initial activation is allowed to settle on the event loop, not a timer.
    pub fn foreground(&mut self, opening: u64, owned: bool, settled: bool) -> FocusOutcome {
        if !self.open || opening != self.view.opening { return FocusOutcome::Ignored; }
        if owned {
            self.focused_opening = Some(opening);
            return FocusOutcome::Keep;
        }
        if self.focused_opening == Some(opening) { return FocusOutcome::Dismiss; }
        if settled { FocusOutcome::ActivationFailed } else { FocusOutcome::Keep }
    }

    /// 关闭弹层（Esc/失焦/选择动作后）；返回之前是否打开。
    pub fn dismiss(&mut self) -> bool {
        let was_open = self.open;
        self.open = false;
        was_open
    }

    /// 点击动作 id：先核当前模型里该项是否可动作，通过才关闭并返回一次派发。
    pub fn click(&mut self, action_id: &str) -> ClickOutcome {
        if !self.open {
            return ClickOutcome::Closed;
        }
        let enabled = self.view.rows.iter().any(|row| {
            row.kind == RowKind::Item
                && row.enabled
                && row.action_id.as_deref() == Some(action_id)
        });
        if !enabled {
            return ClickOutcome::Disabled;
        }
        self.open = false;
        ClickOutcome::Dispatched { action_id: action_id.to_string() }
    }

    /// 当前可聚焦行的下标（跳过只读状态行、分隔线与禁用项）。
    pub fn focusables(&self) -> Vec<usize> {
        self.view
            .rows
            .iter()
            .enumerate()
            .filter_map(|(idx, row)| if row.is_actionable() { Some(idx) } else { None })
            .collect()
    }

    /// 方向键/Home/End 的目标下标（循环游走，只在可聚焦行之间）。
    pub fn step_focus(&self, current: Option<usize>, delta: i32) -> Option<usize> {
        let items = self.focusables();
        if items.is_empty() {
            return None;
        }
        let pos = current.and_then(|cur| items.iter().position(|&idx| idx == cur));
        let next = match (pos, delta.cmp(&0)) {
            (Some(p), std::cmp::Ordering::Greater) => (p + 1) % items.len(),
            (Some(p), std::cmp::Ordering::Less) => (p + items.len() - 1) % items.len(),
            (Some(p), std::cmp::Ordering::Equal) => p,
            (None, std::cmp::Ordering::Less) => items.len() - 1,
            (None, _) => 0,
        };
        Some(items[next])
    }
}