//! 标准竖窗 · 交互状态机（纯逻辑，不依赖框架）
//!
//! 这里只管「发生了什么」，不管长什么样。规则来自 r41 设计稿与《前端基本功》：
//! - 长按 500ms 出菜单；位移超过 10px 就算滚动／拖选，不算长按（真机手指不会纹丝不动）；
//! - **热区是整行**：按在气泡旁的空白、时间戳上都算（消息组按内容收缩，空白不在盒子里，所以按坐标找行）；
//! - 表情盘只给「她的话」；菜单所有消息都有；
//! - 「已读」＝发送成功＋模型收到——**UI 不得自己编造**，只认 Core 报上来的状态。

/// 谁说的。`You` 是你，`Her` 是她。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Speaker {
    You,
    Her,
}

/// 已读回执。语义＝**发送成功 ＋ 模型收到**（不是送达，也不是她回复了）。
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Receipt {
    /// 还没发出去。
    #[default]
    None,
    /// 发出去了，但模型还没收到。
    Sent,
    /// 模型收到了（界面显示「已读」）。
    Read,
    /// 没发出去。**不给回执**，就地提示失败。
    Failed,
}

impl Receipt {
    /// 界面上要不要显示「已读」两个字。失败与未发出都不显示。
    pub fn shows_read_label(self) -> bool {
        matches!(self, Receipt::Read)
    }

    /// **行内提示**文案：失败就地提示「没发出去」（中性墨 ＋ 警示图标），
    /// 已读显示「已读」；其余状态不给提示（不谎称状态）。
    pub fn inline_hint(self) -> Option<&'static str> {
        match self {
            Receipt::Read => Some("已读"),
            Receipt::Failed => Some("没发出去"),
            _ => None,
        }
    }
}

/// 一条消息。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Message {
    pub(crate) publication: Option<PublishedBody>,
    pub id: u64,
    pub speaker: Speaker,
    pub text: String,
    /// 回复引用：这条消息引的是哪一条。
    pub quote: Option<Quote>,
    /// 时间戳（显示用，格式化在 UI 层做）。
    pub time: String,
    pub receipt: Receipt,
    /// 表情回应（你的消息上没有：由 Core 那边加）。
    pub reactions: Vec<Reaction>,
    /// 这条消息之前的日期分隔（原稿 `.day`；`None`＝不显示）。
    pub day: Option<crate::content::DayDivider>,
    /// 图片块（原稿 `.pic`）。
    pub picture: Option<crate::content::Picture>,
    /// 动作卡（原稿 `.acts`）。
    pub actions: Option<crate::content::ActionCard>,
}

impl Message {
    pub fn new(id: u64, speaker: Speaker, text: impl Into<String>) -> Self {
        Message {
            publication: None,
            id,
            speaker,
            text: text.into(),
            quote: None,
            time: String::new(),
            receipt: Receipt::None,
            reactions: Vec::new(),
            day: None,
            picture: None,
            actions: None,
        }
    }

    /// 挂日期分隔（空标签忽略）。
    pub fn with_day(mut self, label: impl Into<String>) -> Self {
        self.day = crate::content::DayDivider::new(label);
        self
    }

    /// 挂图片块。
    pub fn with_picture(mut self, picture: crate::content::Picture) -> Self {
        self.picture = Some(picture);
        self
    }

    /// 挂动作卡。
    pub fn with_actions(mut self, actions: crate::content::ActionCard) -> Self {
        self.actions = Some(actions);
        self
    }

    /// 这条消息能不能挂表情盘。**只给「她的话」**——你的消息上没有操作入口，
    /// 只有 Core 能给你加回应。
    pub fn can_react(&self) -> bool {
        self.speaker == Speaker::Her
    }
}

/// 引用块：引的是哪条消息的哪段话。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Quote {
    pub source_id: u64,
    pub text: String,
}

/// 表情回应。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Reaction {
    pub emoji: char,
    pub count: u32,
    /// 是你自己点的（可撤），还是 Core 那边加的（只读）。
    pub mine: bool,
}

/// 屏幕坐标（CSS 像素）。
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

/// 一条消息所占的**行**在对话栏里的上下边界。
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Row {
    pub id: u64,
    pub top: f32,
    pub bottom: f32,
}

/// 行之间的容差（px）：手指压着行与行之间时，也算压着上面那行。
pub const ROW_SLACK: f32 = 5.0;

/// 长按触发要按住的时长（ms）。
pub const LONG_PRESS_MS: u64 = 500;

/// 按住之后允许的位移（px）。超过就算滚动／拖选。
pub const MOVE_TOLERANCE: f32 = 10.0;

/// 找到坐标落在哪一行。**热区是整行**：x 不参与判断——气泡旁的空白、时间戳都算。
pub fn row_at(rows: &[Row], y: f32) -> Option<u64> {
    rows
        .iter()
        .find(|r| y >= r.top - ROW_SLACK && y <= r.bottom + ROW_SLACK)
        .map(|r| r.id)
}

/// 长按状态机的输入。
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum PointerPhase {
    Down,
    Move,
    Up,
    Cancel,
}

/// 长按状态机的输出：界面照着做。
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Action {
    /// 出菜单（长按成立）。
    OpenMenu { message_id: u64 },
    /// 收起所有浮层（盘与菜单），并撤掉聚焦变暗。
    CloseAll,
    /// 长按聚焦：整屏变暗，只有这条保持原亮度。`None`＝撤掉。
    Focus(Option<u64>),
    /// 回复这条（把引用条填上）。
    StartQuote { message_id: u64 },
    /// 复制这条的正文。
    CopyText { message_id: u64 },
    /// 选中这条的正文。
    SelectText { message_id: u64 },
    /// 加／撤一个表情回应。
    ToggleReaction { message_id: u64, emoji: char },
    /// 清掉引用条。
    ClearQuote,
}

/// 长按状态机。
///
/// 时间由外面注入（`now_ms`），所以它**不依赖时钟、可以在测试里逐毫秒推进**。
#[derive(Clone, Debug, Default)]
pub struct LongPress {
    /// 正在按着的行。
    armed_row: Option<u64>,
    /// 按下的位置。
    origin: Option<Point>,
    /// 按下时的时刻。
    since: Option<u64>,
    /// 已经触发过了（触发后抬手不再重复触发）。
    fired: bool,
}

impl LongPress {
    /// 指针按下。`row`＝按在了哪一行（`None`＝没按在任何消息行上）。
    pub fn on_down(&mut self, now_ms: u64, at: Point, row: Option<u64>) -> Vec<Action> {
        self.armed_row = row;
        self.origin = Some(at);
        self.since = Some(now_ms);
        self.fired = false;
        match row {
            // 按在消息行上：先撤掉别的浮层（点别处＝收起），但不打断这次长按
            Some(_) => vec![Action::CloseAll],
            // 按在行外（输入区、顶栏、空白）：收起所有，然后不计时
            None => vec![Action::CloseAll],
        }
    }

    /// 指针移动。位移超过容差就取消长按（那是滚动或拖选）。
    pub fn on_move(&mut self, at: Point) -> Vec<Action> {
        let (Some(origin), Some(_)) = (self.origin, self.armed_row) else {
            return vec![];
        };
        let dx = (at.x - origin.x).abs();
        let dy = (at.y - origin.y).abs();
        if dx > MOVE_TOLERANCE || dy > MOVE_TOLERANCE {
            self.reset();
            return vec![];
        }
        vec![]
    }

    /// 指针抬起／取消。
    pub fn on_up(&mut self) -> Vec<Action> {
        self.reset();
        vec![]
    }

    /// 到了触发时刻没有？由界面按帧／定时器调用。
    pub fn poll(&mut self, now_ms: u64) -> Vec<Action> {
        let (Some(row), Some(since)) = (self.armed_row, self.since) else {
            return vec![];
        };
        if self.fired || now_ms.saturating_sub(since) < LONG_PRESS_MS {
            return vec![];
        }
        self.fired = true;
        vec![Action::OpenMenu { message_id: row }, Action::Focus(Some(row))]
    }

    /// 复位。
    pub fn reset(&mut self) {
        self.armed_row = None;
        self.origin = None;
        self.since = None;
        self.fired = false;
    }

    /// 现在是不是正按着某一行（界面用它决定要不要显示「按住中」的提示）。
    pub fn armed(&self) -> Option<u64> {
        self.armed_row
    }

    /// 已经触发过长按（抬手时不再触发一次）。
    pub fn fired(&self) -> bool {
        self.fired
    }
}

/// 浮层开在哪儿：
/// - `Menu` ＝ 长按出来的操作菜单（回复／复制／选择文本），**所有消息都有**；
/// - `Picker` ＝ 表情盘，**只给「她的话」**。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Overlay {
    Menu,
    Picker,
}

/// 界面此刻开着的浮层。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct OverlayState {
    pub message_id: u64,
    pub kind: Overlay,
}

/// 菜单项。顺序＝显示顺序；键盘 ↑↓/Home/End **只在可见项之间游走**。
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum MenuItem {
    #[default]
    Reply,
    Copy,
    SelectText,
}

impl MenuItem {
    pub const ALL: [MenuItem; 3] = [MenuItem::Reply, MenuItem::Copy, MenuItem::SelectText];

    pub fn label(self) -> &'static str {
        match self {
            MenuItem::Reply => "回复",
            MenuItem::Copy => "复制",
            MenuItem::SelectText => "选择文本",
        }
    }

    /// 这个键落在哪一项上。返回 None＝不动（已经到头／到根）。**到头不绕圈**（标准 §1.6）。
    pub fn move_focus(self, key: MenuKey) -> Option<MenuItem> {
        let idx = MenuItem::ALL.iter().position(|m| *m == self)?;
        let next = match key {
            MenuKey::Up => idx.checked_sub(1)?,
            MenuKey::Down => {
                let n = idx + 1;
                if n >= MenuItem::ALL.len() { return None; }   /* 到头不动，不绕圈 */
                n
            }
            MenuKey::Home => 0,
            MenuKey::End => MenuItem::ALL.len() - 1,
        };
        MenuItem::ALL.get(next).copied()
    }
}

/// 菜单键。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MenuKey {
    Up,
    Down,
    Home,
    End,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows() -> Vec<Row> {
        vec![
            Row { id: 1, top: 100.0, bottom: 140.0 },
            Row { id: 2, top: 150.0, bottom: 190.0 },
            Row { id: 3, top: 200.0, bottom: 240.0 },
        ]
    }

    #[test]
    fn 热区是整行_气泡旁的空白也算() {
        let rs = rows();
        // x 完全不参与判断：只要 y 落在行里就算
        assert_eq!(row_at(&rs, 120.0), Some(1));
        assert_eq!(row_at(&rs, 178.0), Some(2));
        // 行与行之间有容差
        assert_eq!(row_at(&rs, 145.0), Some(1));
        // 超出所有行 → 没有
        assert_eq!(row_at(&rs, 400.0), None);
    }

    #[test]
    fn 长按到时才触发() {
        let mut lp = LongPress::default();
        let mut acts = lp.on_down(1_000, Point { x: 10.0, y: 120.0 }, Some(1));
        assert_eq!(acts, vec![Action::CloseAll]);
        assert!(lp.poll(1_499).is_empty());
        assert_eq!(
            lp.poll(1_500),
            vec![Action::OpenMenu { message_id: 1 }, Action::Focus(Some(1))]
        );
        // 触发过一次不再触发
        assert!(lp.poll(2_000).is_empty());
    }

    #[test]
    fn 小幅移动仍触发_大幅移动取消() {
        let mut lp = LongPress::default();
        lp.on_down(0, Point { x: 100.0, y: 100.0 }, Some(2));
        lp.on_move(Point { x: 104.0, y: 103.0 });
        assert_eq!(lp.armed(), Some(2));
        assert_eq!(lp.poll(500).len(), 2);

        let mut lp2 = LongPress::default();
        lp2.on_down(0, Point { x: 100.0, y: 100.0 }, Some(2));
        lp2.on_move(Point { x: 130.0, y: 100.0 });
        assert_eq!(lp2.armed(), None);
        assert!(lp2.poll(500).is_empty());
    }

    #[test]
    fn 菜单键盘只在可见项之间游走() {
        assert_eq!(MenuItem::Reply.move_focus(MenuKey::Down), Some(MenuItem::Copy));
        assert_eq!(MenuItem::Copy.move_focus(MenuKey::Up), Some(MenuItem::Reply));
        // 到头就不动（不绕圈）
        assert_eq!(MenuItem::Reply.move_focus(MenuKey::Up), None);
        assert_eq!(MenuItem::SelectText.move_focus(MenuKey::Down), None);
        assert_eq!(MenuItem::Copy.move_focus(MenuKey::Home), Some(MenuItem::Reply));
        assert_eq!(MenuItem::Copy.move_focus(MenuKey::End), Some(MenuItem::SelectText));
    }

    #[test]
    fn 只有她的话能挂表情盘() {
        let mut her = Message::new(1, Speaker::Her, "在。");
        let mut you = Message::new(2, Speaker::You, "早。");
        assert!(her.can_react());
        assert!(!you.can_react());
    }

    #[test]
    fn 失败不给已读() {
        assert!(!Receipt::Failed.shows_read_label());
        assert!(!Receipt::Sent.shows_read_label());
        assert!(Receipt::Read.shows_read_label());
    }
}

// Only the admitted reply renderer can access this body. Public transcript,
// quotes, search and clipboard use Message.text. Debug must not serialize it.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct PublishedBody {
    pub(crate) scope: crate::content::SessionScope,
    pub(crate) key: String,
    pub(crate) meta: crate::sirius_expression::TrustedMessageMeta,
    pub(crate) raw: String,
}
impl std::fmt::Debug for PublishedBody {
    fn fmt(&self, f:&mut std::fmt::Formatter<'_>)->std::fmt::Result { f.write_str("PublishedBody(redacted)") }
}
impl Message {
    pub fn published(id:u64,scope:crate::content::SessionScope,key:String,
        meta:crate::sirius_expression::TrustedMessageMeta,raw:&str)->Option<Self>{
        use crate::sirius_expression::*;
        if meta.streaming||key.is_empty(){return None}
        let model=format_reply(raw,&meta,&GateConfig::sirius_active()).model?;
        let mut safe=String::new();
        for seg in display_segments(&model){
            if seg.kind==SegmentKind::Thought {
                if !seg.closed{return None}
            } else {
                // Unsupported nested/protected delimiters cannot become literal leaks.
                if seg.raw.contains(['【','】']){return None}
                safe.push_str(&seg.raw);
            }
        }
        let mut row=Self::new(id,Speaker::Her,safe);
        row.publication=Some(PublishedBody{scope,key,meta,raw:raw.to_owned()});
        Some(row)
    }
    pub fn has_publication(&self)->bool {self.publication.is_some()}
}
