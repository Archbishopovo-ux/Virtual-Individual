//! Extracted standard R2 window; no individual portrait or private runtime.
/// 一次界面渲染所绑定的主体/会话与代际；回调用它证明事件来自当前已渲染域，
/// 旧 DOM/旧闭包/迟到 IME 回调在切换后失配即拒收，不能写入或发送到新域。
/// 放在无 feature 门控的根模块，供 CorePort/服务层在无 UI 构建下共享同一戳类型。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ScopeStamp {
    pub principal_id: String,
    pub session_id: String,
    pub generation: u64,
}

/// Immutable UI cancellation intent: captured at the rendered turn, never rebound at delivery.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StopTurnIntent {
    pub scope: ScopeStamp,
    pub expected_turn: Option<u64>,
}
impl StopTurnIntent {
    pub fn new(scope: ScopeStamp, expected_turn: Option<u64>) -> Self { Self { scope, expected_turn } }
    pub fn token(&self) -> Option<String> {
        self.expected_turn.filter(|turn| *turn>0).map(|turn| format!("{}:{}", self.scope.generation, turn))
    }
}

pub mod r2_source;
pub mod standard_input;
pub mod content;
pub mod placeholder;
pub mod q17_protocol;
pub mod sirius_expression;
pub mod markdown;
pub const EMOJI: [char; 6] = ['\u{1F44D}', '\u{1F44F}', '\u{1F602}', '\u{1F389}', '\u{1F914}', '\u{1F64F}'];
pub mod interaction;

mod transport;
pub mod fresh_port;

pub mod instance;

pub mod ball_logic;

mod ws;
mod live_follow;

mod read_receipts;
mod bound_media;

pub mod adoption;
pub mod first_use;
