//! 标准竖窗输入区：附件授权、键盘判定、提交门与失败/未确认/排队状态机（#291 R3.6）。
//!
//! 口径：
//! - 附件只经 `PictureSession` 的授权请求与已核验字节进入预览；不接受任意路径/URL，
//!   不读取用户附件、不隐式上传、不伪造发送成功。真实发送接口没有出站附件字段时，
//!   界面明确显示「附件发送接口不可用」，已就绪附件存在时禁止发送文本，避免静默丢件。
//! - 失败（明确未送出）、不确定投递（超时/断连/空洞/重连/身份切换）与排队分别建模。
//!   只有匹配会话/主体/代际、轮次 id 与 epoch 的 `Completed` turn 回执才释放对应排队；
//!   未知投递没有一键盲重发；身份切换把旧域排队停到待核，不带过新域、不泄漏旧正文。
//! - 中文输入法组合期间 Enter 只交给 IME 选字；组合结束后下一次明确 Enter 才发送一次；
//!   Shift+Enter（以及 Ctrl/Alt/Meta+Enter）保持换行，长按重复键不重复发送。

use std::collections::BTreeSet;

use crate::content::{
    Picture, PictureDelivery, PictureFailure, PictureRequest, PictureSession, PictureView,
    SessionScope,
};
use crate::placeholder::{PLACEHOLDER, SIRIUS_PLACEHOLDER};
use crate::ScopeStamp;

/// 单条消息最多随附件数（对齐 R27 attachment-bar 的 MAX_ITEMS）。
pub const MAX_ATTACHMENTS: usize = 16;
/// 单张合成/可信图片的大小上限（仅 UI 安全边界，不替代真实发送端限额）。
pub const MAX_ATTACHMENT_BYTES: u64 = 10 * 1024 * 1024;
/// 附件显示名长度上限（按 Unicode 字符计）。
pub const MAX_ATTACHMENT_NAME_CHARS: usize = 64;
/// 同一草稿连续提交的去抖窗口（毫秒）。
pub const SINGLE_FLIGHT_MS: u64 = 800;

/// 模型授权门。`Unreported` 表示当前 AppSnapshot 尚未传入模型状态，沿用既有已签的
/// 「连接＋非空草稿」行为，不虚构模型可用；显式 `Unavailable` 才禁用并说明原因。
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum ModelGate {
    #[default]
    Unreported,
    Available,
    Unavailable,
}

impl ModelGate {
    pub fn is_unavailable(self) -> bool {
        matches!(self, ModelGate::Unavailable)
    }
}

/// Enter 键判定结果。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EnterDecision {
    /// 不是 Enter/IME 相关键：不拦截。
    Ignore,
    /// 明确 Enter：应发送一次（调用方需 prevent_default）。
    Send,
    /// Shift/Ctrl/Alt/Meta+Enter：保留 textarea 换行，不拦截。
    Newline,
    /// 组合态、Process/键盘码 229 或长按重复：不发送。
    Hold,
}

/// 输入法组合与 Enter 的纯判定。`key_is_process` 覆盖浏览器在组合态发送的 Process /
/// Unidentified+Enter；`ime_composing` 来自 compositionstart/end 的本地锁定。
#[allow(clippy::too_many_arguments)]
pub fn decide_enter(
    key_is_enter: bool,
    key_is_process: bool,
    code_is_enter: bool,
    shift: bool,
    ctrl: bool,
    alt: bool,
    meta: bool,
    composing: bool,
    ime_composing: bool,
    auto_repeat: bool,
) -> EnterDecision {
    if auto_repeat {
        return EnterDecision::Hold;
    }
    if composing || ime_composing || key_is_process || (code_is_enter && !key_is_enter) {
        // 组合期/Process 键：不 preventDefault，让输入法完成选字。
        return EnterDecision::Hold;
    }
    if !key_is_enter {
        return EnterDecision::Ignore;
    }
    if shift || ctrl || alt || meta {
        EnterDecision::Newline
    } else {
        EnterDecision::Send
    }
}

/// 附件校验/接收失败原因（可显示、可测、无原始路径/URL）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AttachmentRejection {
    /// 真实发送接口未接入附件入口，界面只做明确不可用提示。
    NoTrustedIngress,
    TooMany,
    Duplicate,
    InvalidName,
    Empty,
    TooLarge,
    SizeMismatch,
    Picture(PictureFailure),
}

impl AttachmentRejection {
    pub fn code(self) -> &'static str {
        match self {
            AttachmentRejection::NoTrustedIngress => "ATTACHMENT_INGRESS_UNAVAILABLE",
            AttachmentRejection::TooMany => "ATTACHMENT_LIMIT",
            AttachmentRejection::Duplicate => "ATTACHMENT_DUPLICATE",
            AttachmentRejection::InvalidName => "ATTACHMENT_NAME_INVALID",
            AttachmentRejection::Empty => "ATTACHMENT_EMPTY",
            AttachmentRejection::TooLarge => "ATTACHMENT_TOO_LARGE",
            AttachmentRejection::SizeMismatch => "ATTACHMENT_SIZE_MISMATCH",
            AttachmentRejection::Picture(err) => err.code(),
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            AttachmentRejection::NoTrustedIngress => "当前发送接口未接入附件，未读取本地文件",
            AttachmentRejection::TooMany => "附件数量已达上限",
            AttachmentRejection::Duplicate => "这条附件已经在待发送列表里",
            AttachmentRejection::InvalidName => "附件名不可用",
            AttachmentRejection::Empty => "图片内容为空",
            AttachmentRejection::TooLarge => "图片超过大小上限",
            AttachmentRejection::SizeMismatch => "图片大小与声明不一致",
            AttachmentRejection::Picture(PictureFailure::InvalidReference) => "附件引用无效",
            AttachmentRejection::Picture(PictureFailure::SessionMismatch) => "附件不属于当前会话",
            AttachmentRejection::Picture(PictureFailure::PrincipalMismatch) => "附件不属于当前身份",
            AttachmentRejection::Picture(PictureFailure::MimeRejected) => "图片类型不被允许",
            AttachmentRejection::Picture(PictureFailure::InvalidData) => "图片内容不可用",
            AttachmentRejection::Picture(PictureFailure::ShaMismatch) => "图片校验未通过（哈希不一致）",
            AttachmentRejection::Picture(PictureFailure::IdUnavailable) => "当前会话没有这条附件",
            AttachmentRejection::Picture(PictureFailure::RequestRevoked) => "附件授权已撤销",
            AttachmentRejection::Picture(PictureFailure::RequestStale) => "附件授权请求已失效",
        }
    }
}

fn clean_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_ATTACHMENT_NAME_CHARS
        || trimmed.chars().any(|c| c.is_control() || c == '/' || c == '\\')
        || trimmed.contains("://")
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn display_safe_name(name: &str) -> String {
    // 失败 chip 只留最后一段显示名：即便调用方误传路径，也不把目录结构写进 DOM。
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_ATTACHMENT_NAME_CHARS)
        .collect();
    if cleaned.trim().is_empty() {
        "图片".to_string()
    } else {
        cleaned
    }
}

/// 一条待发送附件：已就绪项持 `Picture` 引用（字节只在 `PictureSession`），
/// 失败项仅保留显示名/大小/错误码，不保留任何不可信字节或外链。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ComposerAttachment {
    id: String,
    display_name: String,
    byte_len: u64,
    picture: Option<Picture>,
    failure: Option<AttachmentRejection>,
}

impl ComposerAttachment {
    /// 接收一条已由 `PictureSession` 授权并核验的记录。
    ///
    /// 大小（声明值、实际字节、上限）、类型、哈希、请求身份、会话/主体全部核完；
    /// `PictureSession::accept_delivery` 负责再算实际哈希并绑定当前世代。
    pub fn accept_verified(
        session: &mut PictureSession,
        picture: Picture,
        display_name: &str,
        declared_bytes: u64,
        request: &PictureRequest,
        delivery: &PictureDelivery,
    ) -> Result<Self, AttachmentRejection> {
        let name = clean_name(display_name).ok_or(AttachmentRejection::InvalidName)?;
        if declared_bytes == 0 || delivery.bytes().is_empty() {
            return Err(AttachmentRejection::Empty);
        }
        if declared_bytes > MAX_ATTACHMENT_BYTES || delivery.bytes().len() as u64 > MAX_ATTACHMENT_BYTES {
            return Err(AttachmentRejection::TooLarge);
        }
        if delivery.bytes().len() as u64 != declared_bytes {
            return Err(AttachmentRejection::SizeMismatch);
        }
        if delivery.request_id() != request.request_id()
            || delivery.attachment_id() != picture.attachment_id()
            || request.attachment_id() != picture.attachment_id()
            || request.scope() != picture.scope()
        {
            return Err(AttachmentRejection::Picture(PictureFailure::RequestStale));
        }
        if delivery.session_id() != picture.session_id()
            || request.session_id() != picture.session_id()
        {
            return Err(AttachmentRejection::Picture(PictureFailure::SessionMismatch));
        }
        if delivery.principal_id() != picture.principal_id()
            || request.principal_id() != picture.principal_id()
        {
            return Err(AttachmentRejection::Picture(PictureFailure::PrincipalMismatch));
        }
        if delivery.mime() != picture.mime() || request.mime() != picture.mime() {
            return Err(AttachmentRejection::Picture(PictureFailure::MimeRejected));
        }
        if !delivery.sha256().eq_ignore_ascii_case(picture.sha256())
            || !request.sha256().eq_ignore_ascii_case(picture.sha256())
        {
            return Err(AttachmentRejection::Picture(PictureFailure::ShaMismatch));
        }
        if !session.is_for_scope(picture.scope()) {
            return Err(AttachmentRejection::Picture(match session.scope() {
                Some(scope) if scope.principal_id() != picture.principal_id() => {
                    PictureFailure::PrincipalMismatch
                }
                _ => PictureFailure::SessionMismatch,
            }));
        }
        session.accept_delivery(delivery).map_err(AttachmentRejection::Picture)?;
        if !session.is_verified(picture.attachment_id()) {
            return Err(AttachmentRejection::Picture(PictureFailure::IdUnavailable));
        }
        Ok(Self {
            id: picture.attachment_id().to_string(),
            display_name: name,
            byte_len: declared_bytes,
            picture: Some(picture),
            failure: None,
        })
    }

    fn failed(id: String, display_name: &str, byte_len: u64, rejection: AttachmentRejection) -> Self {
        Self {
            id,
            display_name: display_safe_name(display_name),
            byte_len,
            picture: None,
            failure: Some(rejection),
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn display_name(&self) -> &str {
        &self.display_name
    }

    pub fn byte_len(&self) -> u64 {
        self.byte_len
    }

    pub fn failure(&self) -> Option<AttachmentRejection> {
        self.failure
    }

    pub fn is_ready(&self) -> bool {
        self.failure.is_none() && self.picture.is_some()
    }

    pub fn picture(&self) -> Option<&Picture> {
        self.picture.as_ref()
    }

    /// 只在当前 scope 与 `PictureSession` 一致且字节仍有效时返回视图；失败/过期返回 None。
    pub fn picture_view(&self, scope: &SessionScope, pictures: &PictureSession) -> Option<PictureView> {
        if self.failure.is_some() {
            return None;
        }
        let picture = self.picture.as_ref()?;
        pictures.view_in_scope(picture, scope)
    }

    pub fn size_label(&self) -> String {
        let kb = ((self.byte_len + 512) / 1024).max(1);
        format!("{kb} KB")
    }
}

/// 输入区附件条：顺序保留、失败留存、显式取消；预览只从可信图册即时取视图。
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct ComposerAttachments {
    items: Vec<ComposerAttachment>,
    preview_id: Option<String>,
    source_notice: Option<AttachmentRejection>,
    next_local_id: u64,
}

impl ComposerAttachments {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn items(&self) -> &[ComposerAttachment] {
        &self.items
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn preview_id(&self) -> Option<&str> {
        self.preview_id.as_deref()
    }

    pub fn source_notice(&self) -> Option<AttachmentRejection> {
        self.source_notice
    }

    pub fn set_source_notice(&mut self, rejection: AttachmentRejection) {
        self.source_notice = Some(rejection);
    }

    pub fn clear_source_notice(&mut self) {
        self.source_notice = None;
    }

    /// 接收已授权、已核验的附件；容量/重复先拒绝，之后任何校验失败都会留一条失败 chip。
    pub fn add_verified(
        &mut self,
        session: &mut PictureSession,
        picture: Picture,
        display_name: &str,
        declared_bytes: u64,
        request: &PictureRequest,
        delivery: &PictureDelivery,
    ) -> Result<String, AttachmentRejection> {
        if self.items.len() >= MAX_ATTACHMENTS {
            self.source_notice = Some(AttachmentRejection::TooMany);
            return Err(AttachmentRejection::TooMany);
        }
        if self.items.iter().any(|item| item.id == picture.attachment_id()) {
            return Err(AttachmentRejection::Duplicate);
        }
        match ComposerAttachment::accept_verified(
            session,
            picture,
            display_name,
            declared_bytes,
            request,
            delivery,
        ) {
            Ok(item) => {
                let id = item.id.clone();
                self.items.push(item);
                self.source_notice = None;
                Ok(id)
            }
            Err(rejection) => {
                let _ = self.record_failure(display_name, declared_bytes, rejection);
                Err(rejection)
            }
        }
    }

    /// 明确记录一次失败（例如迟到校验失败），chip 保留在原位直到用户取消。
    pub fn record_failure(
        &mut self,
        display_name: &str,
        byte_len: u64,
        rejection: AttachmentRejection,
    ) -> String {
        self.next_local_id = self.next_local_id.wrapping_add(1);
        let id = format!("local-attachment-{}", self.next_local_id);
        self.items.push(ComposerAttachment::failed(id.clone(), display_name, byte_len, rejection));
        self.source_notice = Some(rejection);
        id
    }

    /// 已就绪附件后来失效（例如迟到的校验失败/撤回）：保留 chip 并把预览收起。
    pub fn fail(&mut self, id: &str, rejection: AttachmentRejection) -> bool {
        let Some(item) = self.items.iter_mut().find(|item| item.id == id) else {
            return false;
        };
        item.failure = Some(rejection);
        item.picture = None;
        if self.preview_id.as_deref() == Some(id) {
            self.preview_id = None;
        }
        self.source_notice = Some(rejection);
        true
    }

    /// 取消/移除某条附件；返回是否实际移除了待发送项。
    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.items.len();
        self.items.retain(|item| item.id != id);
        if self.preview_id.as_deref() == Some(id) {
            self.preview_id = None;
        }
        self.items.len() != before
    }

    /// 只记录当前预览 id；具体是否可显像仍由 render 时的 `picture_view` 硬关口决定。
    pub fn open_preview(&mut self, id: &str) -> bool {
        let Some(item) = self.items.iter().find(|item| item.id == id) else {
            return false;
        };
        if !item.is_ready() {
            return false;
        }
        self.preview_id = Some(id.to_string());
        true
    }

    pub fn open_preview_if_verified(
        &mut self,
        id: &str,
        scope: &SessionScope,
        pictures: &PictureSession,
    ) -> bool {
        let Some(item) = self.items.iter().find(|item| item.id == id) else {
            return false;
        };
        if item.picture_view(scope, pictures).is_none() {
            return false;
        }
        self.preview_id = Some(id.to_string());
        true
    }

    pub fn close_preview(&mut self) {
        self.preview_id = None;
    }

    pub fn preview(&self, scope: &SessionScope, pictures: &PictureSession) -> Option<(&ComposerAttachment, Option<PictureView>)> {
        let id = self.preview_id.as_deref()?;
        let item = self.items.iter().find(|item| item.id == id)?;
        Some((item, item.picture_view(scope, pictures)))
    }

    /// 本地即时取消（未同步回父级前）的过滤视图。
    pub fn without_ids(&self, cancelled: &BTreeSet<String>) -> Self {
        let mut next = self.clone();
        next.items.retain(|item| !cancelled.contains(&item.id));
        if next.preview_id.as_ref().is_some_and(|id| cancelled.contains(id)) {
            next.preview_id = None;
        }
        next
    }
}

/// 从界面发往宿主的附件意图：只传类型/计数，不夹带任何路径、文件名或字节。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AttachmentIntent {
    Pick,
    Paste,
    Drop { count: usize },
}

/// 附件条交互命令；取消/预览由宿主转成对 `ComposerAttachments` 的受控修改。
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum AttachmentCommand {
    Preview(String),
    Cancel(String),
    ClosePreview,
}

/// 发送门原因。每个原因有稳定 code 与可显示文案，失败/不确定/排队分开。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SendBlockReason {
    EmptyText,
    NotConnected,
    ModelUnavailable,
    Busy,
    DeliveryUnknown,
    QuestionOpen,
    AttachmentsUnsupported,
    QueueNeedsReview,
    QueueAlreadyPending,
}

impl SendBlockReason {
    pub fn code(self) -> &'static str {
        match self {
            SendBlockReason::EmptyText => "EMPTY_TEXT",
            SendBlockReason::NotConnected => "NO_CONNECTION",
            SendBlockReason::ModelUnavailable => "MODEL_DISABLED",
            SendBlockReason::Busy => "TURN_BUSY",
            SendBlockReason::DeliveryUnknown => "DELIVERY_UNKNOWN",
            SendBlockReason::QuestionOpen => "QUESTION_OPEN",
            SendBlockReason::AttachmentsUnsupported => "ATTACHMENT_SEND_UNAVAILABLE",
            SendBlockReason::QueueNeedsReview => "QUEUE_HELD",
            SendBlockReason::QueueAlreadyPending => "QUEUE_PENDING",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            SendBlockReason::EmptyText => "先写点什么再发送。",
            SendBlockReason::NotConnected => "连接断开，草稿已保留。",
            SendBlockReason::ModelUnavailable => "这个窗口没有模型授权，草稿已保留。",
            SendBlockReason::Busy => "正在回复，等这一轮结束再发。",
            SendBlockReason::DeliveryUnknown => {
                "送出结果未确认，草稿已保留；请先核对会话，避免重复发送。"
            }
            SendBlockReason::QuestionOpen => "她正在等你回答，暂时不能发新消息。",
            SendBlockReason::AttachmentsUnsupported => {
                "当前发送接口未接入附件，无法连同附件发送；请先取消附件。"
            }
            SendBlockReason::QueueNeedsReview => "有一条排队草稿待核对，不会自动发送或覆盖。",
            SendBlockReason::QueueAlreadyPending => "已有一条排队，等这一轮结束后再发。",
        }
    }
}

/// 提交门输入（全来自当前渲染 props/coordinator，不猜模型或连接）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct SubmitInputs {
    pub connected: bool,
    pub busy: bool,
    pub model: ModelGate,
    pub delivery_unknown: bool,
    pub question_open: bool,
    pub queue_waiting: bool,
    pub queue_held: bool,
    pub has_queue_handler: bool,
}

impl Default for SubmitInputs {
    fn default() -> Self {
        Self {
            connected: true,
            busy: false,
            model: ModelGate::Unreported,
            delivery_unknown: false,
            question_open: false,
            queue_waiting: false,
            queue_held: false,
            has_queue_handler: false,
        }
    }
}

/// 提交判定：发送、排队或明确拒绝。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SubmitDecision {
    Send,
    Queue,
    Blocked(SendBlockReason),
}

pub fn decide_submit(inputs: SubmitInputs, draft: &str, attachment_count: usize) -> SubmitDecision {
    if draft.trim().is_empty() {
        return SubmitDecision::Blocked(SendBlockReason::EmptyText);
    }
    if !inputs.connected {
        return SubmitDecision::Blocked(SendBlockReason::NotConnected);
    }
    if inputs.model.is_unavailable() {
        return SubmitDecision::Blocked(SendBlockReason::ModelUnavailable);
    }
    if inputs.question_open {
        return SubmitDecision::Blocked(SendBlockReason::QuestionOpen);
    }
    if inputs.delivery_unknown {
        return SubmitDecision::Blocked(SendBlockReason::DeliveryUnknown);
    }
    if attachment_count > 0 {
        return SubmitDecision::Blocked(SendBlockReason::AttachmentsUnsupported);
    }
    if inputs.queue_waiting || inputs.queue_held {
        return SubmitDecision::Blocked(if inputs.queue_waiting {
            SendBlockReason::QueueAlreadyPending
        } else {
            SendBlockReason::QueueNeedsReview
        });
    }
    if inputs.busy {
        if inputs.has_queue_handler {
            return SubmitDecision::Queue;
        }
        return SubmitDecision::Blocked(SendBlockReason::Busy);
    }
    SubmitDecision::Send
}

/// 不确定投递原因。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum UncertainCause {
    Timeout,
    Disconnected,
    Gap,
    Closed,
    ProtocolError,
    Reconnected,
    IdentityChanged,
}

impl UncertainCause {
    pub fn code(self) -> &'static str {
        match self {
            UncertainCause::Timeout => "UNCERTAIN_TIMEOUT",
            UncertainCause::Disconnected => "UNCERTAIN_DISCONNECTED",
            UncertainCause::Gap => "UNCERTAIN_GAP",
            UncertainCause::Closed => "UNCERTAIN_CLOSED",
            UncertainCause::ProtocolError => "UNCERTAIN_PROTOCOL",
            UncertainCause::Reconnected => "UNCERTAIN_RECONNECTED",
            UncertainCause::IdentityChanged => "UNCERTAIN_IDENTITY_CHANGED",
        }
    }

    pub fn hold_reason(self) -> QueueHoldReason {
        match self {
            UncertainCause::Disconnected => QueueHoldReason::Disconnected,
            UncertainCause::Gap => QueueHoldReason::IntervalGap,
            UncertainCause::Closed => QueueHoldReason::ConnectionClosed,
            UncertainCause::Reconnected => QueueHoldReason::Reconnected,
            UncertainCause::IdentityChanged => QueueHoldReason::IdentityChanged,
            UncertainCause::Timeout => QueueHoldReason::UnconfirmedDelivery,
            UncertainCause::ProtocolError => QueueHoldReason::TurnNotCompleted,
        }
    }
}

/// 排队草稿被暂停待核的原因：绝不自动送出，不覆盖当前草稿。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum QueueHoldReason {
    IntervalGap,
    Disconnected,
    ConnectionClosed,
    Reconnected,
    IdentityChanged,
    TurnNotCompleted,
    DraftModified,
    UnconfirmedDelivery,
}

impl QueueHoldReason {
    pub fn code(self) -> &'static str {
        match self {
            QueueHoldReason::IntervalGap => "QUEUE_HOLD_GAP",
            QueueHoldReason::Disconnected => "QUEUE_HOLD_DISCONNECTED",
            QueueHoldReason::ConnectionClosed => "QUEUE_HOLD_CLOSED",
            QueueHoldReason::Reconnected => "QUEUE_HOLD_RECONNECTED",
            QueueHoldReason::IdentityChanged => "QUEUE_HOLD_IDENTITY",
            QueueHoldReason::TurnNotCompleted => "QUEUE_HOLD_TURN_INCOMPLETE",
            QueueHoldReason::DraftModified => "QUEUE_HOLD_DRAFT_MODIFIED",
            QueueHoldReason::UnconfirmedDelivery => "QUEUE_HOLD_DELIVERY_UNKNOWN",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            QueueHoldReason::IntervalGap => "排队已暂停：连接出现空洞，待核对后再决定。",
            QueueHoldReason::Disconnected => "排队已暂停：连接断开，草稿仍保留。",
            QueueHoldReason::ConnectionClosed => "排队已暂停：会话连接已关闭，不会自动重发。",
            QueueHoldReason::Reconnected => "排队已暂停：重连后不会自动补发，请先核对。",
            QueueHoldReason::IdentityChanged => "排队已暂停：会话或身份已切换，旧排队不会带过来。",
            QueueHoldReason::TurnNotCompleted => "排队已暂停：上一轮没有正常完成，不会自动发送。",
            QueueHoldReason::DraftModified => "排队已暂停：草稿已被修改，不会用旧排队覆盖。",
            QueueHoldReason::UnconfirmedDelivery => "排队已暂停：上一句送出结果未确认，请先核对。",
        }
    }
}

/// 可信 turn/end 原因；只有 `Completed` 能释放对应排队。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TurnEndReason {
    Completed,
    Cancelled,
    Failed,
    Unknown,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum QueueStage {
    Waiting,
    Held(QueueHoldReason),
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct QueuedDraft {
    scope: ScopeStamp,
    request_id: String,
    text: String,
    base_turn_id: String,
    base_epoch: u64,
    draft_revision: u64,
    stage: QueueStage,
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct QuestionLease {
    scope: ScopeStamp,
    question_id: String,
    turn_id: String,
    epoch: u64,
}

#[derive(Clone, PartialEq, Eq, Debug, Default)]
enum DeliveryPhase {
    #[default]
    Idle,
    Sending {
        scope: ScopeStamp,
        request_id: String,
        text: String,
    },
    Accepted {
        scope: ScopeStamp,
        request_id: String,
        turn_id: String,
        epoch: u64,
        text: String,
    },
    Failed {
        scope: ScopeStamp,
        request_id: String,
        text: String,
    },
    Uncertain {
        scope: ScopeStamp,
        request_id: String,
        text: String,
        cause: UncertainCause,
    },
    Completed {
        scope: ScopeStamp,
        request_id: String,
        turn_id: String,
        epoch: u64,
    },
    Stopped {
        scope: ScopeStamp,
        request_id: String,
        turn_id: String,
        epoch: u64,
        reason: TurnEndReason,
    },
}

impl DeliveryPhase {
    fn scope(&self) -> Option<&ScopeStamp> {
        match self {
            DeliveryPhase::Idle => None,
            DeliveryPhase::Sending { scope, .. }
            | DeliveryPhase::Accepted { scope, .. }
            | DeliveryPhase::Failed { scope, .. }
            | DeliveryPhase::Uncertain { scope, .. }
            | DeliveryPhase::Completed { scope, .. }
            | DeliveryPhase::Stopped { scope, .. } => Some(scope),
        }
    }
}

/// 发送动作回执（纯模型）。
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum SendResult {
    Send { request_id: String },
    Blocked(SendBlockReason),
    DuplicateIgnored,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AcceptResult {
    Accepted { draft_unchanged: bool },
    IgnoredStale,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FailResult {
    FailedRetained,
    UncertainRetained,
    IgnoredStale,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum TurnResult {
    Completed,
    ReleaseQueued { text: String, request_id: String },
    HeldQueue(QueueHoldReason),
    Stopped { queue_held: bool },
    IgnoredStale,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum QueueRequestResult {
    Queued { request_id: String },
    AlreadyQueued,
    Blocked(SendBlockReason),
    NotRunning,
    IgnoredStale,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum QuestionResolution {
    Settled,
    Expired,
    Ignored,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum RetryVerdict {
    ManualRetryAllowed,
    UncertainCannotBlindRetry,
    AlreadyCompleted,
    NotRetryable,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ReviewChoice {
    KeepPending,
    ClearAfterReview,
}

/// 当前 scope 的只读 UI 快照；旧域状态不进入当前域 outlook（只给通用 parked 标记）。
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum OutlookPhase {
    Idle,
    Sending,
    Accepted,
    Failed,
    Uncertain(UncertainCause),
    Completed,
    Stopped(TurnEndReason),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum QueueOutlook {
    Waiting,
    Held(QueueHoldReason),
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ComposerOutlook {
    pub phase: OutlookPhase,
    pub queue: Option<QueueOutlook>,
    pub question_open: bool,
    pub parked_review: bool,
}

impl ComposerOutlook {
    pub fn delivery_unknown(&self) -> bool {
        matches!(self.phase, OutlookPhase::Uncertain(_))
    }

    pub fn has_active_turn(&self) -> bool {
        matches!(self.phase, OutlookPhase::Sending | OutlookPhase::Accepted)
    }

    pub fn queue_waiting(&self) -> bool {
        matches!(self.queue, Some(QueueOutlook::Waiting))
    }

    pub fn queue_held(&self) -> bool {
        matches!(self.queue, Some(QueueOutlook::Held(_)))
    }

    /// 失败、不确定、问答、排队与旧域待核的可见提示；未知投递不提供盲重发。
    /// 在途失败与排队暂停可能同时成立（例如连接空洞时已有排队），必须一起说清，
    /// 不能只显示其中一条而让另一条处于“看起来正常”的假象。
    pub fn notice(&self) -> Option<String> {
        let mut parts: Vec<String> = Vec::new();
        match &self.phase {
            OutlookPhase::Uncertain(cause) => match cause {
                UncertainCause::IdentityChanged => parts.push(
                    "旧会话的送出结果未确认，草稿已保留；已在当前会话停止，不自动重发。"
                        .to_string(),
                ),
                _ => parts.push(SendBlockReason::DeliveryUnknown.message().to_string()),
            },
            OutlookPhase::Failed => parts.push("没发出去，草稿已保留。".to_string()),
            OutlookPhase::Stopped(_) => {
                parts.push("这一轮没有正常完成，排队的下一句不会自动发送。".to_string())
            }
            _ => {}
        }
        if self.question_open {
            parts.push(SendBlockReason::QuestionOpen.message().to_string());
        }
        match self.queue {
            Some(QueueOutlook::Waiting) => {
                parts.push("已排队 1 条，等这一轮结束后发送。".to_string())
            }
            Some(QueueOutlook::Held(reason)) => parts.push(reason.message().to_string()),
            None => {}
        }
        if parts.is_empty() && self.parked_review {
            parts.push("旧会话有发送记录待核对，不会自动重发。".to_string());
        }
        if parts.is_empty() {
            None
        } else {
            Some(parts.join(" "))
        }
    }
}

/// 输入、失败/不确定/排队协调器。它不持有草稿权威文本（草稿归 DesktopService）；
/// 只记录本次发送/排队的快照与 scope，并用调用方传入的当前草稿文本判断是否可清/可释放。
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct ComposerCoordinator {
    phase: DeliveryPhase,
    queue: Option<QueuedDraft>,
    parked_phases: Vec<DeliveryPhase>,
    parked_queues: Vec<QueuedDraft>,
    question: Option<QuestionLease>,
    seen_requests: BTreeSet<String>,
    queue_seq: u64,
    draft_revision: u64,
    last_draft: Option<(ScopeStamp, String)>,
}

impl ComposerCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    fn request_key(scope: &ScopeStamp, request_id: &str) -> String {
        format!(
            "{}:{}:{}:{}",
            scope.principal_id, scope.session_id, scope.generation, request_id
        )
    }

    /// 记录草稿变化：若已有等待排队且文本被改，立刻把排队置为待核（不覆盖新草稿）。
    pub fn note_draft_changed(&mut self, scope: &ScopeStamp, text: &str) -> u64 {
        let unchanged = matches!(&self.last_draft, Some((last_scope, last_text)) if last_scope == scope && last_text == text);
        if unchanged {
            return self.draft_revision;
        }
        self.last_draft = Some((scope.clone(), text.to_string()));
        self.draft_revision = self.draft_revision.wrapping_add(1);
        if let Some(queue) = self.queue.as_mut() {
            if queue.scope == *scope
                && queue.text != text
                && matches!(queue.stage, QueueStage::Waiting)
            {
                queue.stage = QueueStage::Held(QueueHoldReason::DraftModified);
            }
        }
        self.draft_revision
    }

    pub fn draft_revision(&self) -> u64 {
        self.draft_revision
    }

    /// 明确的发送请求（一条 request_id 只接受一次；同轮重复点击返回 DuplicateIgnored）。
    pub fn send_requested(
        &mut self,
        scope: &ScopeStamp,
        request_id: &str,
        text: &str,
    ) -> SendResult {
        if text.trim().is_empty() {
            return SendResult::Blocked(SendBlockReason::EmptyText);
        }
        if request_id.trim().is_empty() {
            return SendResult::Blocked(SendBlockReason::EmptyText);
        }
        let key = Self::request_key(scope, request_id);
        if self.seen_requests.contains(&key) {
            return SendResult::DuplicateIgnored;
        }
        if let Some(question) = &self.question {
            if question.scope == *scope {
                return SendResult::Blocked(SendBlockReason::QuestionOpen);
            }
        }
        if let Some(queue) = &self.queue {
            if queue.scope == *scope {
                return SendResult::Blocked(SendBlockReason::QueueNeedsReview);
            }
        }
        match &self.phase {
            DeliveryPhase::Sending { scope: s, .. } | DeliveryPhase::Accepted { scope: s, .. }
                if s == scope =>
            {
                return SendResult::Blocked(SendBlockReason::Busy);
            }
            DeliveryPhase::Uncertain { scope: s, .. } if s == scope => {
                return SendResult::Blocked(SendBlockReason::DeliveryUnknown);
            }
            _ => {}
        }
        self.seen_requests.insert(key);
        self.phase = DeliveryPhase::Sending {
            scope: scope.clone(),
            request_id: request_id.to_string(),
            text: text.to_string(),
        };
        SendResult::Send { request_id: request_id.to_string() }
    }

    /// 可信发送接受回执：仅在仍匹配本次 Sending 的 scope/request 时生效；
    /// `draft_unchanged` 明确告诉调用方是否能清草稿（被修改过的草稿绝不覆盖/清空）。
    pub fn accept_receipt(
        &mut self,
        scope: &ScopeStamp,
        request_id: &str,
        turn_id: &str,
        epoch: u64,
        current_draft: &str,
    ) -> AcceptResult {
        if turn_id.trim().is_empty() || request_id.trim().is_empty() {
            return AcceptResult::IgnoredStale;
        }
        let DeliveryPhase::Sending {
            scope: sent_scope,
            request_id: sent_request,
            text,
        } = &self.phase
        else {
            return AcceptResult::IgnoredStale;
        };
        if sent_scope != scope || sent_request != request_id {
            return AcceptResult::IgnoredStale;
        }
        let draft_unchanged = current_draft == text;
        self.phase = DeliveryPhase::Accepted {
            scope: scope.clone(),
            request_id: request_id.to_string(),
            turn_id: turn_id.to_string(),
            epoch,
            text: text.clone(),
        };
        AcceptResult::Accepted { draft_unchanged }
    }

    /// 明确失败与不确定投递分开：`definite=true` → Failed（可手动重试）；
    /// `definite=false`（超时/断连）→ Uncertain（禁止一键盲重发）。
    pub fn fail_receipt(
        &mut self,
        scope: &ScopeStamp,
        request_id: &str,
        definite: bool,
        cause: UncertainCause,
    ) -> FailResult {
        match &self.phase {
            DeliveryPhase::Sending {
                scope: sent_scope,
                request_id: sent_request,
                text,
            } if sent_scope == scope && sent_request == request_id => {
                if definite {
                    self.phase = DeliveryPhase::Failed {
                        scope: scope.clone(),
                        request_id: request_id.to_string(),
                        text: text.clone(),
                    };
                    FailResult::FailedRetained
                } else {
                    self.phase = DeliveryPhase::Uncertain {
                        scope: scope.clone(),
                        request_id: request_id.to_string(),
                        text: text.clone(),
                        cause,
                    };
                    FailResult::UncertainRetained
                }
            }
            DeliveryPhase::Accepted {
                scope: sent_scope,
                request_id: sent_request,
                text,
                ..
            } if sent_scope == scope && sent_request == request_id && !definite => {
                self.phase = DeliveryPhase::Uncertain {
                    scope: scope.clone(),
                    request_id: request_id.to_string(),
                    text: text.clone(),
                    cause,
                };
                if let Some(queue) = self.queue.as_mut() {
                    if queue.scope == *scope && matches!(queue.stage, QueueStage::Waiting) {
                        queue.stage = QueueStage::Held(QueueHoldReason::UnconfirmedDelivery);
                    }
                }
                FailResult::UncertainRetained
            }
            _ => FailResult::IgnoredStale,
        }
    }

    /// 空洞/断连/闭连/协议错：在途发送转不确定，等待排队转待核；已完成轮不降级。
    pub fn mark_uncertain(&mut self, scope: &ScopeStamp, cause: UncertainCause) -> bool {
        let mut changed = false;
        match &self.phase {
            DeliveryPhase::Sending {
                scope: sent_scope,
                request_id,
                text,
            }
            | DeliveryPhase::Accepted {
                scope: sent_scope,
                request_id,
                text,
                ..
            } if sent_scope == scope => {
                self.phase = DeliveryPhase::Uncertain {
                    scope: scope.clone(),
                    request_id: request_id.clone(),
                    text: text.clone(),
                    cause,
                };
                changed = true;
            }
            _ => {}
        }
        if let Some(queue) = self.queue.as_mut() {
            if queue.scope == *scope && matches!(queue.stage, QueueStage::Waiting) {
                queue.stage = QueueStage::Held(cause.hold_reason());
                changed = true;
            }
        }
        changed
    }

    pub fn connection_gap(&mut self, scope: &ScopeStamp) -> bool {
        self.mark_uncertain(scope, UncertainCause::Gap)
    }

    pub fn connection_closed(&mut self, scope: &ScopeStamp) -> bool {
        self.mark_uncertain(scope, UncertainCause::Closed)
    }

    pub fn protocol_error(&mut self, scope: &ScopeStamp) -> bool {
        self.mark_uncertain(scope, UncertainCause::ProtocolError)
    }

    /// 重连不自动补发：在途转不确定，排队转待核，已完成轮保持。
    pub fn reconnected(&mut self, scope: &ScopeStamp) -> bool {
        self.mark_uncertain(scope, UncertainCause::Reconnected)
    }

    /// 排队：只有当前确有一轮已接受且绑定对应 turn 时才允许；问答/不确定/旧排队都拒绝。
    // Caller has correlated an actual local source.rpcId with the active Host turn.
    // This records only a queue anchor; never synthesizes a send/receipt or clears draft.
    pub fn bind_observed_queue_anchor(&mut self, scope:&ScopeStamp, rpc:&str, turn:&str, epoch:u64) -> bool {
        if self.queue.is_some() || rpc.is_empty() || turn.is_empty() {return false;}
        self.phase=DeliveryPhase::Accepted {scope:scope.clone(),request_id:rpc.into(),
            turn_id:turn.into(),epoch,text:String::new()};
        true
    }
    pub fn hold_local_queue(&mut self, scope:&ScopeStamp, reason:QueueHoldReason) {
        if let Some(q)=self.queue.as_mut().filter(|q|q.scope==*scope) {
            q.stage=QueueStage::Held(reason);self.phase=DeliveryPhase::Idle;
        }
    }
    pub fn retain_failed_release(&mut self, prior:&Self, scope:&ScopeStamp) {
        self.queue=prior.queue.clone().filter(|q|q.scope==*scope);
        self.hold_local_queue(scope,QueueHoldReason::UnconfirmedDelivery);
    }
    pub fn queue_requested(
        &mut self,
        scope: &ScopeStamp,
        text: &str,
        base_turn_id: &str,
        base_epoch: u64,
    ) -> QueueRequestResult {
        if text.trim().is_empty() {
            return QueueRequestResult::Blocked(SendBlockReason::EmptyText);
        }
        if let Some(question) = &self.question {
            if question.scope == *scope {
                return QueueRequestResult::Blocked(SendBlockReason::QuestionOpen);
            }
        }
        match &self.phase {
            DeliveryPhase::Uncertain { scope: s, .. } if s == scope => {
                return QueueRequestResult::Blocked(SendBlockReason::DeliveryUnknown);
            }
            _ => {}
        }
        if let Some(queue) = &self.queue {
            if queue.scope == *scope {
                if matches!(queue.stage, QueueStage::Waiting) && queue.text == text {
                    return QueueRequestResult::AlreadyQueued;
                }
                return QueueRequestResult::Blocked(SendBlockReason::QueueNeedsReview);
            }
            return QueueRequestResult::Blocked(SendBlockReason::QueueNeedsReview);
        }
        let DeliveryPhase::Accepted {
            scope: active_scope,
            turn_id,
            epoch,
            ..
        } = &self.phase
        else {
            return QueueRequestResult::NotRunning;
        };
        if active_scope != scope || turn_id != base_turn_id || *epoch != base_epoch {
            return QueueRequestResult::NotRunning;
        }
        self.queue_seq = self.queue_seq.wrapping_add(1).max(1);
        let request_id = format!("queue-{}", self.queue_seq);
        self.queue = Some(QueuedDraft {
            scope: scope.clone(),
            request_id: request_id.clone(),
            text: text.to_string(),
            base_turn_id: base_turn_id.to_string(),
            base_epoch,
            draft_revision: self.draft_revision,
            stage: QueueStage::Waiting,
        });
        QueueRequestResult::Queued { request_id }
    }

    /// 取回等待中的排队（不发送、不覆盖当前草稿）。
    pub fn queue_cancel(&mut self, scope: &ScopeStamp) -> Option<String> {
        let matches_scope = self.queue.as_ref().is_some_and(|queue| queue.scope == *scope);
        if matches_scope {
            self.queue.take().map(|queue| queue.text)
        } else {
            None
        }
    }

    /// 可信 turn/end：只有匹配当前 Accepted 的 scope＋turn_id＋epoch 且 reason=Completed
    /// 才释放绑定同一 turn 的 Waiting 排队；重复/迟到/不匹配回执一律忽略，不自动重发已完成轮。
    pub fn turn_completed(
        &mut self,
        scope: &ScopeStamp,
        turn_id: &str,
        epoch: u64,
        reason: TurnEndReason,
        current_draft: &str,
    ) -> TurnResult {
        if turn_id.trim().is_empty() {
            return TurnResult::IgnoredStale;
        }
        let DeliveryPhase::Accepted {
            scope: active_scope,
            request_id,
            turn_id: active_turn,
            epoch: active_epoch,
            text,
        } = &self.phase
        else {
            return TurnResult::IgnoredStale;
        };
        if active_scope != scope || active_turn != turn_id || *active_epoch != epoch {
            return TurnResult::IgnoredStale;
        }
        let request_id = request_id.clone();
        let text = text.clone();
        if reason != TurnEndReason::Completed {
            let mut queue_held = false;
            if let Some(queue) = self.queue.as_mut() {
                if queue.scope == *scope
                    && queue.base_turn_id == turn_id
                    && queue.base_epoch == epoch
                    && matches!(queue.stage, QueueStage::Waiting)
                {
                    queue.stage = QueueStage::Held(QueueHoldReason::TurnNotCompleted);
                    queue_held = true;
                }
            }
            self.phase = DeliveryPhase::Stopped {
                scope: scope.clone(),
                request_id,
                turn_id: turn_id.to_string(),
                epoch,
                reason,
            };
            return TurnResult::Stopped { queue_held };
        }
        self.phase = DeliveryPhase::Completed {
            scope: scope.clone(),
            request_id,
            turn_id: turn_id.to_string(),
            epoch,
        };
        let queue_matches = self.queue.as_ref().is_some_and(|queue| {
            queue.scope == *scope
                && queue.stage == QueueStage::Waiting
                && queue.base_turn_id == turn_id
                && queue.base_epoch == epoch
        });
        if queue_matches {
            let modified = self
                .queue
                .as_ref()
                .is_some_and(|queue| queue.text != current_draft);
            if modified {
                if let Some(queue) = self.queue.as_mut() {
                    queue.stage = QueueStage::Held(QueueHoldReason::DraftModified);
                }
                return TurnResult::HeldQueue(QueueHoldReason::DraftModified);
            }
            if let Some(queue) = self.queue.take() {
                return TurnResult::ReleaseQueued { text: queue.text, request_id: queue.request_id };
            }
        }
        let _ = text;
        TurnResult::Completed
    }

    /// 身份/会话切换：旧域在途降为待核，旧排队停到 Held 并留在旧域（不带过、不自动发），
    /// 新域从 Idle 开始；旧正文不暴露到新域 outlook。
    pub fn switch_identity(&mut self, new_scope: &ScopeStamp) {
        let previous = std::mem::replace(&mut self.phase, DeliveryPhase::Idle);
        if !matches!(previous, DeliveryPhase::Idle) {
            if previous.scope() == Some(new_scope) {
                self.phase = previous;
            } else {
                let parked = match previous {
                    DeliveryPhase::Sending { scope, request_id, text } => DeliveryPhase::Uncertain {
                        scope,
                        request_id,
                        text,
                        cause: UncertainCause::IdentityChanged,
                    },
                    DeliveryPhase::Accepted { scope, request_id, text, .. } => {
                        DeliveryPhase::Uncertain {
                            scope,
                            request_id,
                            text,
                            cause: UncertainCause::IdentityChanged,
                        }
                    }
                    other => other,
                };
                self.parked_phases.push(parked);
            }
        }
        if let Some(mut queue) = self.queue.take() {
            if queue.scope == *new_scope {
                self.queue = Some(queue);
            } else {
                queue.stage = QueueStage::Held(QueueHoldReason::IdentityChanged);
                self.parked_queues.push(queue);
            }
        }
        if let Some(question) = self.question.as_ref() {
            if question.scope != *new_scope {
                self.question = None;
            }
        }
        self.draft_revision = self.draft_revision.wrapping_add(1);
        self.last_draft = None;
    }

    pub fn open_question(
        &mut self,
        scope: &ScopeStamp,
        question_id: &str,
        turn_id: &str,
        epoch: u64,
    ) -> bool {
        if question_id.trim().is_empty() || turn_id.trim().is_empty() {
            return false;
        }
        if let Some(existing) = &self.question {
            if existing.scope == *scope && existing.question_id == question_id {
                return false;
            }
            return false;
        }
        self.question = Some(QuestionLease {
            scope: scope.clone(),
            question_id: question_id.to_string(),
            turn_id: turn_id.to_string(),
            epoch,
        });
        true
    }

    /// 问答占用结束：只接受当前 scope/question_id 的结算；旧 id/过期迟到回应忽略。
    pub fn resolve_question(
        &mut self,
        scope: &ScopeStamp,
        question_id: &str,
        outcome: QuestionResolution,
    ) -> QuestionResolution {
        let Some(current) = self.question.as_ref() else {
            return QuestionResolution::Ignored;
        };
        if current.scope != *scope || current.question_id != question_id {
            return QuestionResolution::Ignored;
        }
        match outcome {
            QuestionResolution::Settled | QuestionResolution::Expired => {
                self.question = None;
                outcome
            }
            QuestionResolution::Ignored => QuestionResolution::Ignored,
        }
    }

    /// 不确定投递只能显式核对后清除（`ClearAfterReview` 只清状态，不发送、不改草稿）。
    pub fn review_uncertain(
        &mut self,
        scope: &ScopeStamp,
        request_id: &str,
        choice: ReviewChoice,
    ) -> bool {
        let DeliveryPhase::Uncertain {
            scope: pending_scope,
            request_id: pending_request,
            ..
        } = &self.phase
        else {
            return false;
        };
        if pending_scope != scope || pending_request != request_id {
            return false;
        }
        if choice == ReviewChoice::ClearAfterReview {
            self.phase = DeliveryPhase::Idle;
            true
        } else {
            false
        }
    }

    /// 重试判定：明确失败且草稿未改时可手动再发（新 request_id）；未知投递绝不盲重试。
    pub fn retry_verdict(
        &self,
        scope: &ScopeStamp,
        request_id: &str,
        current_draft: &str,
    ) -> RetryVerdict {
        match &self.phase {
            DeliveryPhase::Failed {
                scope: failed_scope,
                request_id: failed_request,
                text,
            } if failed_scope == scope && failed_request == request_id => {
                if current_draft == text {
                    RetryVerdict::ManualRetryAllowed
                } else {
                    RetryVerdict::NotRetryable
                }
            }
            DeliveryPhase::Uncertain { .. } => RetryVerdict::UncertainCannotBlindRetry,
            DeliveryPhase::Completed { .. } => RetryVerdict::AlreadyCompleted,
            _ => RetryVerdict::NotRetryable,
        }
    }

    pub fn outlook(&self, scope: &ScopeStamp) -> ComposerOutlook {
        let phase = match &self.phase {
            DeliveryPhase::Idle => OutlookPhase::Idle,
            DeliveryPhase::Sending { scope: s, .. } if s == scope => OutlookPhase::Sending,
            DeliveryPhase::Accepted { scope: s, .. } if s == scope => OutlookPhase::Accepted,
            DeliveryPhase::Failed { scope: s, .. } if s == scope => OutlookPhase::Failed,
            DeliveryPhase::Uncertain { scope: s, cause, .. } if s == scope => {
                OutlookPhase::Uncertain(*cause)
            }
            DeliveryPhase::Completed { scope: s, .. } if s == scope => OutlookPhase::Completed,
            DeliveryPhase::Stopped { scope: s, reason, .. } if s == scope => {
                OutlookPhase::Stopped(*reason)
            }
            _ => OutlookPhase::Idle,
        };
        let queue = self
            .queue
            .as_ref()
            .filter(|queue| queue.scope == *scope)
            .map(|queue| match queue.stage {
                QueueStage::Waiting => QueueOutlook::Waiting,
                QueueStage::Held(reason) => QueueOutlook::Held(reason),
            });
        let question_open = self
            .question
            .as_ref()
            .is_some_and(|question| question.scope == *scope);
        let parked_review = !self.parked_phases.is_empty() || !self.parked_queues.is_empty();
        ComposerOutlook { phase, queue, question_open, parked_review }
    }

    pub fn parked_pending(&self) -> usize {
        self.parked_phases.len() + self.parked_queues.len()
    }

    pub fn queue_waiting(&self, scope: &ScopeStamp) -> bool {
        self.queue.as_ref().is_some_and(|queue| queue.scope == *scope && queue.stage == QueueStage::Waiting)
    }
}

/// 标准版动态 placeholder 上下文（仅由真实字段派生）。
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct PlaceholderContext {
    pub connected: bool,
    /// Only the current authority snapshot can establish that a draft is retained.
    pub has_current_draft: bool,
    pub busy: bool,
    pub question_open: bool,
    pub delivery_unknown: bool,
    pub queue_waiting: bool,
    pub queue_held: bool,
    pub model_unavailable: bool,
}

/// 标准竖窗动态占位文字：空闲保持原稿「我一直在...」，真实门禁/忙/排队时用有限状态文案。
pub fn standard_placeholder(ctx: PlaceholderContext) -> &'static str {
    if !ctx.connected {
        "重连后继续输入..."
    } else if ctx.question_open {
        "先回答她的问题..."
    } else if ctx.delivery_unknown {
        "送出结果未确认，请先核对会话"
    } else if ctx.model_unavailable {
        "当前窗口没有模型授权..."
    } else if ctx.queue_held {
        "排队已暂停，请先核对..."
    } else if ctx.queue_waiting {
        "已排队，等这一轮结束..."
    } else if ctx.busy {
        "正在回复..."
    } else {
        PLACEHOLDER
    }
}

/// Sirius 竖窗动态占位文字：空闲保持 R27 原句。
pub fn sirius_placeholder(ctx: PlaceholderContext) -> &'static str {
    if !ctx.connected {
        if ctx.has_current_draft { "连接断开，草稿已保留……" }
        else { "连接断开，重连后继续输入……" }
    } else if ctx.question_open {
        "先回答她的问题……"
    } else if ctx.delivery_unknown {
        "送出结果未确认，请先核对会话"
    } else if ctx.model_unavailable {
        "当前窗口没有模型授权……"
    } else if ctx.queue_held {
        "排队已暂停，请先核对……"
    } else if ctx.queue_waiting {
        "已排队，等这一轮结束……"
    } else if ctx.busy {
        "正在回复……"
    } else {
        SIRIUS_PLACEHOLDER
    }
}

/// Esc 决策输入：组合态来自宿主信号与真实 DOM 事件双重门控，活动态来自当前真实快照。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EscapeInputs {
    pub overlay_open: bool,
    pub c1_open: bool,
    pub seal_open: bool,
    pub attach_preview_open: bool,
    pub persona_open: bool,
    pub stop_turn_ready: bool,
    pub ime_composing: bool,
    pub key_composing: bool,
    pub auto_repeat: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EscapeAction {
    Ignore,
    CloseOverlay,
    CloseC1,
    CloseSeal,
    CloseAttachmentPreview,
    ClosePersona,
    StopTurn,
}

/// Esc 统一优先级：IME 组合态/长按忽略 → 消息浮层/表情盘 → C1 → 令态 → 附件预览 → persona → 活动轮取消。
pub fn decide_escape(input: EscapeInputs) -> EscapeAction {
    if input.ime_composing || input.key_composing || input.auto_repeat {
        return EscapeAction::Ignore;
    }
    if input.overlay_open { EscapeAction::CloseOverlay }
    else if input.c1_open { EscapeAction::CloseC1 }
    else if input.seal_open { EscapeAction::CloseSeal }
    else if input.attach_preview_open { EscapeAction::CloseAttachmentPreview }
    else if input.persona_open { EscapeAction::ClosePersona }
    else if input.stop_turn_ready { EscapeAction::StopTurn }
    else { EscapeAction::Ignore }
}