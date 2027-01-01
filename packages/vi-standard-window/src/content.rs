//! 原稿里 Rust 侧尚未实现的内容件（纯逻辑，不依赖框架）。
//!
//! 对应 R8 交接 README 的「还没做的」清单：日期分隔 `.day`、动作卡 `.acts`、
//! 图片块 `.pic`、她那边的反应徽章，以及滚动相关的跳转钮／上沿渐隐。
//! 这里只管数据契约与可测不变量；DOM 在 `components.rs`，样式在 `styles/app.css`。
//!
//! 口径：
//! - 原件 HTML 当前不可得（#291 已登记缺口），这些件先按现有设计语言与 token 落地，
//!   语义、可达名与数据不变量可独立验证；与原件逐像素对照保留为 NOT-VERIFIED。
//! - 内容件由 Core 给（`Message` 携带），UI 不自己编内容；空／无效数据不渲染假件。
//! - 图片不接受任意 URL：只接收同会话授权附件引用（attachment id ＋ SHA-256），
//!   由 CorePort 读取字节后在此核验会话、id、MIME 与内容哈希；未核验不渲染 `<img>`。
//!   切会话或失效时清掉已核验字节，晚到的旧会话应答不会被接回。

use std::collections::{BTreeMap, BTreeSet};

const ALLOWED_IMAGE_MIMES: [&str; 6] = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/bmp",
    "image/avif",
];

/// 日期分隔（原稿 `.day`）：跨日时插在消息流里的一条日期标记。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct DayDivider {
    /// 显示文本，例如「12月23日 周二」或「今天」。
    pub label: String,
}

impl DayDivider {
    /// 空标签不算分隔：返回 `None`，调用方不渲染空条。
    pub fn new(label: impl Into<String>) -> Option<Self> {
        let label = label.into();
        if label.trim().is_empty() {
            None
        } else {
            Some(DayDivider { label })
        }
    }
}

/// 图片核验失败原因（与既有 Seen 附件条目的错误码同口径）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PictureFailure {
    /// 引用本身无效（会话/主体/附件 id 缺失、像是 URL、哈希非 64 位 hex、MIME 不支持、尺寸为 0）。
    InvalidReference,
    /// 应答来自别的会话，或当前会话不匹配。
    SessionMismatch,
    /// 应答来自别的主体，或当前主体不匹配。
    PrincipalMismatch,
    /// 返回的 MIME 不是允许的静态位图类型。
    MimeRejected,
    /// 返回空字节或不可用数据。
    InvalidData,
    /// 重算内容 SHA-256 与引用/应答声明不一致。
    ShaMismatch,
    /// 当前会话里没有这条附件引用，不能凭 id 猜读。
    IdUnavailable,
    /// 这条附件的授权请求已被单条撤销。
    RequestRevoked,
    /// 应答携带的是旧世代/旧请求身份，不能接回当前图片。
    RequestStale,
}

impl PictureFailure {
    pub fn code(self) -> &'static str {
        match self {
            PictureFailure::InvalidReference => "ATTACHMENT_REF_INVALID",
            PictureFailure::SessionMismatch => "ATTACHMENT_SESSION_MISMATCH",
            PictureFailure::PrincipalMismatch => "ATTACHMENT_PRINCIPAL_MISMATCH",
            PictureFailure::MimeRejected => "ATTACHMENT_MIME_REJECTED",
            PictureFailure::InvalidData => "ATTACHMENT_DATA_INVALID",
            PictureFailure::ShaMismatch => "ATTACHMENT_SHA_MISMATCH",
            PictureFailure::IdUnavailable => "ATTACHMENT_ID_UNAVAILABLE",
            PictureFailure::RequestRevoked => "ATTACHMENT_REQUEST_REVOKED",
            PictureFailure::RequestStale => "ATTACHMENT_REQUEST_STALE",
        }
    }
}

/// 当前授权作用域：会话 ＋ 主体。切换任一项都要丢弃旧请求与已核验缓存。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct SessionScope {
    session_id: String,
    principal_id: String,
}

impl SessionScope {
    pub fn new(session_id: impl Into<String>, principal_id: impl Into<String>) -> Option<Self> {
        let session_id = session_id.into();
        let principal_id = principal_id.into();
        (valid_session_id(&session_id) && valid_principal_id(&principal_id)).then_some(Self {
            session_id,
            principal_id,
        })
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn principal_id(&self) -> &str {
        &self.principal_id
    }
}

/// CorePort 读回的一条同会话附件应答；必须携带授权请求身份。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct PictureDelivery {
    request_id: String,
    session_id: String,
    principal_id: String,
    attachment_id: String,
    mime: String,
    sha256: String,
    bytes: Vec<u8>,
}

impl PictureDelivery {
    pub fn new(
        request_id: impl Into<String>,
        session_id: impl Into<String>,
        principal_id: impl Into<String>,
        attachment_id: impl Into<String>,
        mime: impl Into<String>,
        sha256: impl Into<String>,
        bytes: Vec<u8>,
    ) -> Self {
        Self {
            request_id: request_id.into(),
            session_id: session_id.into(),
            principal_id: principal_id.into(),
            attachment_id: attachment_id.into(),
            mime: mime.into(),
            sha256: sha256.into(),
            bytes,
        }
    }

    pub fn for_request(
        request: &PictureRequest,
        mime: impl Into<String>,
        sha256: impl Into<String>,
        bytes: Vec<u8>,
    ) -> Self {
        Self::new(
            request.request_id.clone(),
            request.scope.session_id.clone(),
            request.scope.principal_id.clone(),
            request.attachment_id.clone(),
            mime,
            sha256,
            bytes,
        )
    }

    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn principal_id(&self) -> &str {
        &self.principal_id
    }

    pub fn attachment_id(&self) -> &str {
        &self.attachment_id
    }

    pub fn mime(&self) -> &str {
        &self.mime
    }

    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

/// 一次附件授权的请求身份：绑定会话/主体、附件 id、预期哈希、MIME 与世代。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct PictureRequest {
    request_id: String,
    generation: u64,
    scope: SessionScope,
    attachment_id: String,
    sha256: String,
    mime: String,
}

impl PictureRequest {
    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    /// 这次授权所属的会话/主体范围（供 CorePort 台账与 UI 范围一致性核对）。
    pub fn scope(&self) -> &SessionScope {
        &self.scope
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn session_id(&self) -> &str {
        self.scope.session_id()
    }

    pub fn principal_id(&self) -> &str {
        self.scope.principal_id()
    }

    pub fn attachment_id(&self) -> &str {
        &self.attachment_id
    }

    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    pub fn mime(&self) -> &str {
        &self.mime
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct VerifiedImage {
    request_id: String,
    generation: u64,
    scope: SessionScope,
    attachment_id: String,
    sha256: String,
    mime: String,
    bytes: Vec<u8>,
}

impl VerifiedImage {
    fn matches(&self, entry: &PictureEntry, generation: u64, scope: &SessionScope) -> bool {
        self.request_id == entry.request.request_id
            && self.generation == generation
            && self.generation == entry.request.generation
            && self.scope == *scope
            && self.scope == entry.picture.scope
            && self.attachment_id == entry.picture.attachment_id
            && self.sha256 == entry.picture.sha256
            && self.mime == entry.picture.mime
            && !self.bytes.is_empty()
    }
}

/// 图片块（原稿 `.pic`）：消息里带的图，带占位比例防跳动。
///
/// **没有原始 URL 字段，字段全部私有且不可重标记**：`attachment_id` 只作为同会话
/// 授权附件引用；已核验字节由 `PictureSession` 持有，UI 只通过 `PictureSession::view`
/// 取得当前会话仍有效的只读视图。切换会话/主体、单条撤销或清理后，旧克隆与旧应答
/// 都不能重新点亮图片。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Picture {
    scope: SessionScope,
    attachment_id: String,
    /// 预期内容哈希（64 位 hex SHA-256，规范化为小写）。
    sha256: String,
    /// 预期 MIME，只允许 PNG/JPEG/WebP/GIF/BMP/AVIF。
    mime: String,
    /// 可达名：图讲什么（不是装饰图的空 alt）。
    alt: String,
    caption: Option<String>,
    /// 原图宽高（CSS 像素），用于 `aspect-ratio` 占位。
    width: u32,
    height: u32,
}

impl Picture {
    pub fn reference(
        session_id: impl Into<String>,
        principal_id: impl Into<String>,
        attachment_id: impl Into<String>,
        sha256: impl Into<String>,
        mime: impl Into<String>,
        alt: impl Into<String>,
        width: u32,
        height: u32,
    ) -> Result<Self, PictureFailure> {
        let scope = SessionScope::new(session_id, principal_id).ok_or(PictureFailure::InvalidReference)?;
        let attachment_id = attachment_id.into();
        let sha256 = sha256.into();
        let mime = mime.into();
        let alt = alt.into();
        let mime = normalized_mime(&mime).ok_or(PictureFailure::InvalidReference)?;
        if !valid_attachment_id(&attachment_id)
            || !valid_sha256(&sha256)
            || alt.trim().is_empty()
            || width == 0
            || height == 0
        {
            return Err(PictureFailure::InvalidReference);
        }
        Ok(Self {
            scope,
            attachment_id,
            sha256: sha256.to_ascii_lowercase(),
            mime,
            alt,
            caption: None,
            width,
            height,
        })
    }

    pub fn with_caption(mut self, caption: impl Into<String>) -> Self {
        let caption = caption.into();
        self.caption = (!caption.trim().is_empty()).then_some(caption);
        self
    }

    pub fn scope(&self) -> &SessionScope {
        &self.scope
    }

    pub fn session_id(&self) -> &str {
        self.scope.session_id()
    }

    pub fn principal_id(&self) -> &str {
        self.scope.principal_id()
    }

    pub fn attachment_id(&self) -> &str {
        &self.attachment_id
    }

    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    pub fn mime(&self) -> &str {
        &self.mime
    }

    pub fn alt(&self) -> &str {
        &self.alt
    }

    pub fn caption(&self) -> Option<&str> {
        self.caption.as_deref()
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    /// 引用元数据是否合法（不含是否已加载）。
    pub fn reference_valid(&self) -> bool {
        valid_session_id(self.session_id())
            && valid_principal_id(self.principal_id())
            && valid_attachment_id(&self.attachment_id)
            && valid_sha256(&self.sha256)
            && normalized_mime(&self.mime).as_deref() == Some(self.mime.as_str())
            && !self.alt.trim().is_empty()
            && self.width > 0
            && self.height > 0
    }

    /// 占位比例（宽 / 高）。
    pub fn aspect_ratio(&self) -> f32 {
        self.width as f32 / self.height as f32
    }

    /// 给 HTML `style` 用的 `aspect-ratio` 字面值（仅数值，不掺颜色）。
    pub fn aspect_ratio_css(&self) -> String {
        format!("{} / {}", self.width, self.height)
    }
}

/// 当前会话里可渲染的只读图片视图（由 `PictureSession` 按当前世代即时核出）。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct PictureView {
    request_id: String,
    attachment_id: String,
    alt: String,
    caption: Option<String>,
    width: u32,
    height: u32,
    data_url: String,
}

impl PictureView {
    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    pub fn attachment_id(&self) -> &str {
        &self.attachment_id
    }

    pub fn alt(&self) -> &str {
        &self.alt
    }

    pub fn caption(&self) -> Option<&str> {
        self.caption.as_deref()
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn aspect_ratio_css(&self) -> String {
        format!("{} / {}", self.width, self.height)
    }

    pub fn data_url(&self) -> &str {
        &self.data_url
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
enum PictureState {
    Pending,
    Verified(VerifiedImage),
    Failed(PictureFailure),
    Revoked,
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct PictureEntry {
    picture: Picture,
    request: PictureRequest,
    state: PictureState,
}

/// 当前会话的图片册：按会话/主体隔离，绑定授权请求世代；失效或切换后丢弃旧请求与缓存。
#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct PictureSession {
    scope: Option<SessionScope>,
    generation: u64,
    next_request: u64,
    /// 本实例已签发过的请求身份（CorePort 签发的唯一身份也不得在本实例内复用）。
    issued_requests: BTreeSet<String>,
    pictures: BTreeMap<String, PictureEntry>,
}

impl PictureSession {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn session_id(&self) -> Option<&str> {
        self.scope.as_ref().map(SessionScope::session_id)
    }

    pub fn principal_id(&self) -> Option<&str> {
        self.scope.as_ref().map(SessionScope::principal_id)
    }

    pub fn scope(&self) -> Option<&SessionScope> {
        self.scope.as_ref()
    }

    /// 切换会话/主体：任一项变化就递增世代，清掉全部旧引用、旧请求与已核验缓存。
    /// 因此 A→B→A 回到相同 id 也不会接回第一次 A 的旧应答。
    pub fn switch_session(&mut self, session_id: Option<&str>, principal_id: Option<&str>) {
        let next = match (session_id, principal_id) {
            (Some(session_id), Some(principal_id)) => SessionScope::new(session_id, principal_id),
            _ => None,
        };
        if self.scope == next {
            return;
        }
        self.generation = self.generation.wrapping_add(1).max(1);
        self.scope = next;
        self.pictures.clear();
    }

    pub fn switch_scope(&mut self, scope: Option<SessionScope>) {
        if self.scope == scope {
            return;
        }
        self.generation = self.generation.wrapping_add(1).max(1);
        self.scope = scope;
        self.pictures.clear();
    }

    /// 登记一条当前会话/主体的附件引用并创建新的授权请求身份。
    /// 同一有效引用重复登记返回原请求；撤销后再登记必定生成新请求，旧应答仍被拒绝。
    pub fn register(&mut self, picture: Picture) -> Result<PictureRequest, PictureFailure> {
        if !picture.reference_valid() {
            return Err(PictureFailure::InvalidReference);
        }
        let Some(scope) = self.scope.clone() else {
            return Err(PictureFailure::SessionMismatch);
        };
        if scope.session_id() != picture.session_id() {
            return Err(PictureFailure::SessionMismatch);
        }
        if scope.principal_id() != picture.principal_id() {
            return Err(PictureFailure::PrincipalMismatch);
        }
        if let Some(existing) = self.pictures.get(&picture.attachment_id) {
            if !matches!(existing.state, PictureState::Revoked) && existing.picture == picture {
                return Ok(existing.request.clone());
            }
        }
        self.generation = self.generation.max(1);
        self.next_request = self.next_request.wrapping_add(1).max(1);
        let request_id = format!("req-{}-{}", self.generation, self.next_request);
        self.insert_request(picture, request_id)
    }

    /// 登记 CorePort 签发的授权请求身份（CorePort 必须保证身份跨实例/重开唯一）。
    ///
    /// 与 `register` 相同地绑定当前会话/主体与当前世代；同一有效引用重复登记返回原请求。
    /// 请求身份在本实例内不得重复，撤销/切换后的旧身份不可复用。
    pub fn register_with_request_id(
        &mut self,
        picture: Picture,
        request_id: impl Into<String>,
    ) -> Result<PictureRequest, PictureFailure> {
        if !picture.reference_valid() {
            return Err(PictureFailure::InvalidReference);
        }
        let Some(scope) = self.scope.clone() else {
            return Err(PictureFailure::SessionMismatch);
        };
        if scope.session_id() != picture.session_id() {
            return Err(PictureFailure::SessionMismatch);
        }
        if scope.principal_id() != picture.principal_id() {
            return Err(PictureFailure::PrincipalMismatch);
        }
        if let Some(existing) = self.pictures.get(&picture.attachment_id) {
            if !matches!(existing.state, PictureState::Revoked) && existing.picture == picture {
                return Ok(existing.request.clone());
            }
        }
        let request_id = request_id.into();
        if !valid_request_id(&request_id) || self.issued_requests.contains(&request_id) {
            return Err(PictureFailure::RequestStale);
        }
        self.generation = self.generation.max(1);
        self.next_request = self.next_request.wrapping_add(1).max(1);
        self.insert_request(picture, request_id)
    }

    /// 兼容别名：CorePort 签发请求身份时使用。
    pub fn register_issued(
        &mut self,
        picture: Picture,
        request_id: impl Into<String>,
    ) -> Result<PictureRequest, PictureFailure> {
        self.register_with_request_id(picture, request_id)
    }

    fn insert_request(
        &mut self,
        picture: Picture,
        request_id: String,
    ) -> Result<PictureRequest, PictureFailure> {
        let Some(scope) = self.scope.clone() else {
            return Err(PictureFailure::SessionMismatch);
        };
        if !valid_request_id(&request_id) {
            return Err(PictureFailure::InvalidReference);
        }
        self.issued_requests.insert(request_id.clone());
        let request = PictureRequest {
            request_id,
            generation: self.generation,
            scope,
            attachment_id: picture.attachment_id.clone(),
            sha256: picture.sha256.clone(),
            mime: picture.mime.clone(),
        };
        self.pictures.insert(
            picture.attachment_id.clone(),
            PictureEntry {
                picture,
                request: request.clone(),
                state: PictureState::Pending,
            },
        );
        Ok(request)
    }

    /// 只按调用方显式给出的当前 scope 返回图片视图：册自身 scope 或调用 scope 不匹配都拒绝。
    /// 这是 App 层防「陈旧 prop/克隆」泄漏旧图的硬关口。
    pub fn view_in_scope(&self, picture: &Picture, scope: &SessionScope) -> Option<PictureView> {
        if self.scope.as_ref() != Some(scope) || &picture.scope != scope {
            return None;
        }
        self.view(picture)
    }

    /// 当前册是否正绑定到这个 scope。
    pub fn is_for_scope(&self, scope: &SessionScope) -> bool {
        self.scope.as_ref() == Some(scope)
    }

    /// 当前有效请求（供 CorePort/壳核对；不暴露内部缓存）。
    pub fn request_for(&self, attachment_id: &str) -> Option<&PictureRequest> {
        self.pictures.get(attachment_id).map(|entry| &entry.request)
    }

    /// 当前是否已持有某附件的有效请求（未撤销、未失败）。
    pub fn has_active_request(&self, attachment_id: &str) -> bool {
        self.pictures.get(attachment_id).is_some_and(|entry| {
            matches!(entry.state, PictureState::Pending | PictureState::Verified(_))
        })
    }

    /// 只接受当前会话/主体、当前世代、当前授权请求的应答；撤销/切换后的旧应答一律拒绝。
    pub fn accept_delivery(&mut self, delivery: &PictureDelivery) -> Result<(), PictureFailure> {
        let Some(scope) = self.scope.clone() else {
            return Err(PictureFailure::SessionMismatch);
        };
        if delivery.session_id != scope.session_id() {
            return Err(PictureFailure::SessionMismatch);
        }
        if delivery.principal_id != scope.principal_id() {
            return Err(PictureFailure::PrincipalMismatch);
        }
        let generation = self.generation;
        let Some(entry) = self.pictures.get_mut(&delivery.attachment_id) else {
            return Err(PictureFailure::IdUnavailable);
        };
        if matches!(entry.state, PictureState::Revoked) {
            return Err(PictureFailure::RequestRevoked);
        }
        if delivery.request_id != entry.request.request_id
            || entry.request.generation != generation
            || entry.request.scope != scope
        {
            return Err(PictureFailure::RequestStale);
        }
        let expected_mime = match normalized_mime(&entry.picture.mime) {
            Some(m) => m,
            None => return Self::fail_entry(entry, PictureFailure::InvalidReference),
        };
        if normalized_mime(&delivery.mime).as_deref() != Some(expected_mime.as_str()) {
            return Self::fail_entry(entry, PictureFailure::MimeRejected);
        }
        if delivery.bytes.is_empty() {
            return Self::fail_entry(entry, PictureFailure::InvalidData);
        }
        let actual = sha256_hex(&delivery.bytes);
        let declared = delivery.sha256.to_ascii_lowercase();
        if actual != entry.picture.sha256 || declared != actual {
            return Self::fail_entry(entry, PictureFailure::ShaMismatch);
        }
        entry.state = PictureState::Verified(VerifiedImage {
            request_id: delivery.request_id.clone(),
            generation: entry.request.generation,
            scope,
            attachment_id: entry.picture.attachment_id.clone(),
            sha256: actual,
            mime: expected_mime,
            bytes: delivery.bytes.clone(),
        });
        Ok(())
    }

    fn fail_entry(entry: &mut PictureEntry, reason: PictureFailure) -> Result<(), PictureFailure> {
        entry.state = PictureState::Failed(reason);
        Err(reason)
    }

    /// 单条失效：丢弃该请求的已核验缓存并撤销请求；只有重新登记的新请求才可恢复。
    pub fn invalidate(&mut self, attachment_id: &str) {
        if let Some(entry) = self.pictures.get_mut(attachment_id) {
            entry.state = PictureState::Revoked;
        }
    }

    /// 整会话失效/清理：丢掉所有图片、旧请求与已核验缓存，并递增当前世代。
    pub fn clear(&mut self) {
        self.generation = self.generation.wrapping_add(1).max(1);
        self.pictures.clear();
    }

    /// 返回当前会话/主体、当前世代、当前请求下仍有效的只读图片视图。
    pub fn view(&self, picture: &Picture) -> Option<PictureView> {
        let scope = self.scope.as_ref()?;
        if scope != &picture.scope {
            return None;
        }
        let entry = self.pictures.get(&picture.attachment_id)?;
        if &entry.picture != picture || entry.request.generation != self.generation {
            return None;
        }
        let PictureState::Verified(verified) = &entry.state else {
            return None;
        };
        if !verified.matches(entry, self.generation, scope)
            || sha256_hex(&verified.bytes) != verified.sha256
        {
            return None;
        }
        Some(PictureView {
            request_id: verified.request_id.clone(),
            attachment_id: entry.picture.attachment_id.clone(),
            alt: entry.picture.alt.clone(),
            caption: entry.picture.caption.clone(),
            width: entry.picture.width,
            height: entry.picture.height,
            data_url: format!(
                "data:{};base64,{}",
                verified.mime,
                base64_encode(&verified.bytes)
            ),
        })
    }

    pub fn view_by_attachment(&self, attachment_id: &str) -> Option<PictureView> {
        let entry = self.pictures.get(attachment_id)?;
        self.view(&entry.picture)
    }

    pub fn is_verified(&self, attachment_id: &str) -> bool {
        self.view_by_attachment(attachment_id).is_some()
    }

    pub fn get(&self, attachment_id: &str) -> Option<&Picture> {
        self.pictures.get(attachment_id).map(|entry| &entry.picture)
    }

    pub fn pictures(&self) -> impl Iterator<Item = &Picture> {
        self.pictures.values().map(|entry| &entry.picture)
    }
}

/// 动作卡里的一项（原稿 `.acts` 的每个按钮）。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ActionItem {
    pub id: String,
    pub label: String,
}

/// 动作卡（原稿 `.acts`）：Core 给的下一步动作建议；点击把 `(卡 id, 条目 id)` 回传。
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ActionCard {
    pub id: String,
    pub title: String,
    pub items: Vec<ActionItem>,
    /// CorePort 分配给这条动作卡/回合的请求身份；缺失时整张卡不可派发，绝不回退 `id`。
    request_id: String,
}

impl ActionCard {
    pub fn new(id: impl Into<String>, title: impl Into<String>, items: Vec<ActionItem>) -> Self {
        ActionCard {
            id: id.into(),
            title: title.into(),
            items,
            request_id: String::new(),
        }
    }

    pub fn with_request_id(mut self, request_id: impl Into<String>) -> Self {
        self.request_id = request_id.into();
        self
    }

    pub fn request_id(&self) -> &str {
        self.request_id.as_str()
    }

    /// 可点的条目：整张卡 id/请求 id 有效，且条目 id 与文案都非空。
    pub fn actionable(&self) -> Vec<ActionItem> {
        if !valid_action_id(&self.id) || !valid_action_id(self.request_id()) {
            return Vec::new();
        }
        self.items
            .iter()
            .filter(|i| valid_action_id(&i.id) && !i.label.trim().is_empty())
            .cloned()
            .collect()
    }

    /// 有任意可点条目才算一张能用的动作卡（卡 id 与请求 id 也必须有效）。
    pub fn is_actionable(&self) -> bool {
        valid_action_id(&self.id)
            && valid_action_id(self.request_id())
            && self
                .items
                .iter()
                .any(|i| valid_action_id(&i.id) && !i.label.trim().is_empty())
    }

    /// 只有存在真实回调时才允许把按钮画出来；空回调不亮假按钮。
    pub fn accepts(&self, has_callback: bool) -> bool {
        has_callback && self.is_actionable()
    }

    /// 构造带会话/主体、卡与项请求身份的派发键；无效条目返回 `None`。
    pub fn dispatch(&self, scope: &SessionScope, item_id: &str) -> Option<ActionDispatch> {
        if !self.is_actionable() {
            return None;
        }
        let item = self
            .items
            .iter()
            .find(|i| i.id == item_id && valid_action_id(&i.id) && !i.label.trim().is_empty())?;
        ActionDispatch::new(scope, &self.id, &item.id, self.request_id())
    }
}

/// 动作卡一次派发的完整身份：会话/主体 ＋ 卡 id ＋ 项 id ＋ 请求 id。
/// 它是 CorePort 持久去重的最终键；重挂载/重开必须继续用它查 `ActionGate`。
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct ActionDispatch {
    session_id: String,
    principal_id: String,
    card_id: String,
    item_id: String,
    request_id: String,
}

impl ActionDispatch {
    pub fn new(
        scope: &SessionScope,
        card_id: &str,
        item_id: &str,
        request_id: &str,
    ) -> Option<Self> {
        if !valid_action_id(card_id)
            || !valid_action_id(item_id)
            || !valid_action_id(request_id)
        {
            return None;
        }
        Some(Self {
            session_id: scope.session_id().to_string(),
            principal_id: scope.principal_id().to_string(),
            card_id: card_id.trim().to_string(),
            item_id: item_id.trim().to_string(),
            request_id: request_id.trim().to_string(),
        })
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn principal_id(&self) -> &str {
        &self.principal_id
    }

    pub fn card_id(&self) -> &str {
        &self.card_id
    }

    pub fn item_id(&self) -> &str {
        &self.item_id
    }

    pub fn request_id(&self) -> &str {
        &self.request_id
    }
}

/// 动作卡一次性派发门：按完整 `ActionDispatch` 身份去重，可由 CorePort 跨重挂载/重开持有。
#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct ActionGate {
    used: BTreeSet<ActionDispatch>,
}

impl ActionGate {
    /// 第一次合法调用返回 `true`，重复点击或空身份返回 `false`。
    pub fn try_take(&mut self, dispatch: &ActionDispatch) -> bool {
        self.used.insert(dispatch.clone())
    }

    /// 从持久权威台账恢复已派发集（重开 UI 时只读快照）。
    pub fn from_used(iter: impl IntoIterator<Item = ActionDispatch>) -> Self {
        ActionGate { used: iter.into_iter().collect() }
    }

    /// 仅用于权威台账重建快照；UI 点击路径必须走 `try_take`。
    pub fn restore_used(&mut self, dispatch: ActionDispatch) -> bool {
        self.used.insert(dispatch)
    }

    /// 合并两份已派发集（UI 本地门 ＋ CorePort 持久快照）用于只读展示。
    pub fn union_with(&self, other: &ActionGate) -> ActionGate {
        let mut merged = self.used.clone();
        merged.extend(other.used.iter().cloned());
        ActionGate { used: merged }
    }

    pub fn is_used(&self, dispatch: &ActionDispatch) -> bool {
        self.used.contains(dispatch)
    }

    pub fn len(&self) -> usize {
        self.used.len()
    }

    pub fn is_empty(&self) -> bool {
        self.used.is_empty()
    }
}

/// 反应徽章的可达名：谁点的 ＋ 哪个表情 ＋ 几个。
pub fn reaction_label(emoji: char, count: u32, mine: bool) -> String {
    if mine {
        format!("你的表情回应 {emoji} ×{count}")
    } else {
        format!("她的表情回应 {emoji} ×{count}")
    }
}

fn valid_session_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 512 && !id.chars().any(|c| c.is_control())
}

fn valid_principal_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 512 && !id.chars().any(|c| c.is_control())
}

fn valid_attachment_id(id: &str) -> bool {
    let id = id.trim();
    !id.is_empty()
        && id.len() <= 512
        && !id.chars().any(|c| c.is_control() || c.is_whitespace())
        && !id.contains("://")
        && !id.starts_with("data:")
        && !id.starts_with("//")
}

fn valid_sha256(sha: &str) -> bool {
    sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit())
}

fn valid_action_id(id: &str) -> bool {
    let id = id.trim();
    !id.is_empty() && id.len() <= 256 && !id.chars().any(|c| c.is_control())
}

/// 授权请求身份（CorePort 签发）：只接受显式、非空、有限长度的身份。
fn valid_request_id(id: &str) -> bool {
    let id = id.trim();
    !id.is_empty() && id.len() <= 512 && !id.chars().any(|c| c.is_control())
}

fn normalized_mime(mime: &str) -> Option<String> {
    let lower = mime.trim().to_ascii_lowercase();
    ALLOWED_IMAGE_MIMES
        .contains(&lower.as_str())
        .then_some(lower)
}

/// 计算字节内容的小写 hex SHA-256（零外部依赖，供附件完整性核验与测试复用）。
pub fn sha256_hex(bytes: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    let mut message = bytes.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in message.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in w.iter_mut().take(16).enumerate() {
            *word = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }
    state.iter().map(|word| format!("{word:08x}")).collect()
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // 真实合法的 2×1 PNG（72 B）夹具；与浏览器夹具同一份字节。
    const PNG_2X1: &[u8] = &[
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1,
        8, 2, 0, 0, 0, 123, 64, 232, 221, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 156, 229,
        234, 192, 192, 192, 0, 0, 6, 3, 1, 33, 232, 98, 145, 30, 0, 0, 0, 0, 73, 69, 78, 68, 174,
        66, 96, 130,
    ];
    const PNG_2X1_SHA: &str = "e247bba3c6360668bb111bd5add376deda6617781459c655be15ddeb9cddcf53";

    fn png_picture(session: &str, principal: &str, attachment: &str) -> Picture {
        Picture::reference(
            session,
            principal,
            attachment,
            PNG_2X1_SHA,
            "image/png",
            "她发来的截图",
            2,
            1,
        )
        .unwrap()
    }

    fn png_delivery(request: &PictureRequest) -> PictureDelivery {
        PictureDelivery::for_request(
            request,
            "image/png",
            PNG_2X1_SHA,
            PNG_2X1.to_vec(),
        )
    }

    #[test]
    fn 日期分隔空标签不渲染() {
        assert!(DayDivider::new("").is_none());
        assert!(DayDivider::new("   ").is_none());
        let d = DayDivider::new("12月23日 周二").unwrap();
        assert_eq!(d.label, "12月23日 周二");
    }

    #[test]
    fn sha256和base64与标准向量一致() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(PNG_2X1),
            PNG_2X1_SHA,
            "夹具必须是真实合法 PNG 且摘要稳定"
        );
        assert_eq!(&PNG_2X1[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"hello"), "aGVsbG8=");
    }

    #[test]
    fn 图片块需同会话主体授权且核验真实png哈希才可渲染() {
        let pic = png_picture("s1", "p1", "att-1").with_caption("2×1 测试图");
        assert!(pic.reference_valid());
        assert_eq!(pic.session_id(), "s1");
        assert_eq!(pic.principal_id(), "p1");
        assert_eq!(pic.attachment_id(), "att-1");
        assert_eq!(pic.aspect_ratio_css(), "2 / 1");

        let mut book = PictureSession::new();
        assert!(book.register(pic.clone()).is_err(), "没有会话时不能登记");
        book.switch_session(Some("s1"), Some("p1"));
        let request = book.register(pic.clone()).unwrap();
        assert_eq!(request.session_id(), "s1");
        assert_eq!(request.principal_id(), "p1");
        assert!(book.view(&pic).is_none(), "未拿到授权字节前不可渲染");

        let good = png_delivery(&request);
        // 别的会话、别的主体、未登记 id 都不能点亮。
        let wrong_session = PictureDelivery::new(
            request.request_id(),
            "s2",
            "p1",
            "att-1",
            "image/png",
            PNG_2X1_SHA,
            PNG_2X1.to_vec(),
        );
        assert_eq!(
            book.accept_delivery(&wrong_session),
            Err(PictureFailure::SessionMismatch)
        );
        let wrong_principal = PictureDelivery::new(
            request.request_id(),
            "s1",
            "p2",
            "att-1",
            "image/png",
            PNG_2X1_SHA,
            PNG_2X1.to_vec(),
        );
        assert_eq!(
            book.accept_delivery(&wrong_principal),
            Err(PictureFailure::PrincipalMismatch)
        );
        let wrong_id = PictureDelivery::new(
            request.request_id(),
            "s1",
            "p1",
            "att-2",
            "image/png",
            PNG_2X1_SHA,
            PNG_2X1.to_vec(),
        );
        assert_eq!(
            book.accept_delivery(&wrong_id),
            Err(PictureFailure::IdUnavailable)
        );
        // 错 MIME、错哈希、空字节都不能点亮。
        let mut wrong_mime = good.clone();
        wrong_mime.mime = "image/svg+xml".into();
        assert_eq!(
            book.accept_delivery(&wrong_mime),
            Err(PictureFailure::MimeRejected)
        );
        let mut wrong_sha = good.clone();
        wrong_sha.bytes = b"tampered".to_vec();
        assert_eq!(
            book.accept_delivery(&wrong_sha),
            Err(PictureFailure::ShaMismatch)
        );
        let mut empty = good.clone();
        empty.bytes.clear();
        assert_eq!(
            book.accept_delivery(&empty),
            Err(PictureFailure::InvalidData)
        );
        assert!(!book.is_verified("att-1"));

        assert_eq!(book.accept_delivery(&good), Ok(()));
        assert!(book.is_verified("att-1"));
        let view = book.view(&pic).expect("核验通过后可渲染");
        assert_eq!(view.attachment_id(), "att-1");
        assert_eq!(view.alt(), "她发来的截图");
        assert_eq!(view.caption(), Some("2×1 测试图"));
        assert_eq!(view.width(), 2);
        assert_eq!(view.height(), 1);
        assert_eq!(view.request_id(), request.request_id());
        assert!(view.data_url().starts_with("data:image/png;base64,"));
        assert!(!view.data_url().contains("http"));
        assert_eq!(
            view.data_url(),
            format!("data:image/png;base64,{}", base64_encode(PNG_2X1))
        );
    }

    #[test]
    fn 图片引用不接受任意url和无效元数据() {
        assert_eq!(
            Picture::reference(
                "s1",
                "p1",
                "https://evil.example/x.png",
                PNG_2X1_SHA,
                "image/png",
                "图",
                1,
                1
            ),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference(
                "s1",
                "p1",
                "data:image/png;base64,AA==",
                PNG_2X1_SHA,
                "image/png",
                "图",
                1,
                1
            ),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("s1", "p1", "a1", "not-a-sha", "image/png", "图", 1, 1),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("s1", "p1", "a1", PNG_2X1_SHA, "image/svg+xml", "图", 1, 1),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("s1", "p1", "a1", PNG_2X1_SHA, "image/png", " ", 1, 1),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("s1", "p1", "a1", PNG_2X1_SHA, "image/png", "图", 0, 1),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("", "p1", "a1", PNG_2X1_SHA, "image/png", "图", 1, 1),
            Err(PictureFailure::InvalidReference)
        );
        assert_eq!(
            Picture::reference("s1", "", "a1", PNG_2X1_SHA, "image/png", "图", 1, 1),
            Err(PictureFailure::InvalidReference)
        );
        // 大写 hex 规范化成小写；有效引用不依赖 URL。
        let upper = Picture::reference(
            "s1",
            "p1",
            "a1",
            PNG_2X1_SHA.to_ascii_uppercase(),
            "IMAGE/PNG",
            "图",
            2,
            1,
        )
        .unwrap();
        assert_eq!(upper.sha256(), PNG_2X1_SHA);
        assert_eq!(upper.mime(), "image/png");
    }

    #[test]
    fn 单条撤销后迟到响应不能重新点亮且重新授权新请求可恢复() {
        let pic = png_picture("s1", "p1", "a1");
        let mut book = PictureSession::new();
        book.switch_session(Some("s1"), Some("p1"));
        let first = book.register(pic.clone()).unwrap();
        let first_delivery = png_delivery(&first);
        book.accept_delivery(&first_delivery).unwrap();
        assert!(book.view(&pic).is_some());
        assert_eq!(first.generation(), 1);

        // 单条撤销：清掉已验证缓存；旧应答迟到不能再接回。
        book.invalidate("a1");
        assert!(book.view(&pic).is_none());
        assert_eq!(
            book.accept_delivery(&first_delivery),
            Err(PictureFailure::RequestRevoked)
        );
        assert!(book.view(&pic).is_none(), "撤销后旧应答不能重新点亮");

        // 重新授权必须创建新请求身份；旧应答仍然无效，只接受新请求的应答。
        let second = book.register(pic.clone()).unwrap();
        assert_ne!(first.request_id(), second.request_id());
        assert_eq!(
            book.accept_delivery(&first_delivery),
            Err(PictureFailure::RequestStale)
        );
        assert!(book.view(&pic).is_none());
        let second_delivery = png_delivery(&second);
        book.accept_delivery(&second_delivery).unwrap();
        assert!(book.view(&pic).is_some());

        // 整会话清理同样丢弃旧请求，迟到应答返回 IdUnavailable/Stale 类拒绝。
        book.clear();
        assert!(book.view(&pic).is_none());
        assert_eq!(
            book.accept_delivery(&second_delivery),
            Err(PictureFailure::IdUnavailable)
        );
    }

    #[test]
    fn a到b再回a旧世代应答被拒绝且主体或权限变化清空缓存() {
        let pic = png_picture("s1", "p1", "a1");
        let mut book = PictureSession::new();
        book.switch_session(Some("s1"), Some("p1"));
        let first = book.register(pic.clone()).unwrap();
        let late_from_first_a = png_delivery(&first);

        // A -> B：旧 A 应答跨会话被拒。
        book.switch_session(Some("s2"), Some("p1"));
        assert!(book.register(pic.clone()).is_err());
        assert_eq!(
            book.accept_delivery(&late_from_first_a),
            Err(PictureFailure::SessionMismatch)
        );

        // B -> A：相同 id/hash 也必须重新授权，旧 A 应答因请求身份过期被拒。
        book.switch_session(Some("s1"), Some("p1"));
        let second = book.register(pic.clone()).unwrap();
        assert_ne!(first.request_id(), second.request_id());
        assert_eq!(
            book.accept_delivery(&late_from_first_a),
            Err(PictureFailure::RequestStale)
        );
        assert!(book.view(&pic).is_none());
        book.accept_delivery(&png_delivery(&second)).unwrap();
        assert!(book.view(&pic).is_some());

        // 同会话换主体：清掉旧缓存，旧图片与旧应答都不能用。
        let old_delivery = png_delivery(&second);
        book.switch_session(Some("s1"), Some("p2"));
        assert!(book.view(&pic).is_none());
        assert_eq!(
            book.accept_delivery(&old_delivery),
            Err(PictureFailure::PrincipalMismatch)
        );
        assert_eq!(
            book.register(pic.clone()),
            Err(PictureFailure::PrincipalMismatch)
        );
        let other_principal_pic = png_picture("s1", "p2", "a1");
        let other_request = book.register(other_principal_pic.clone()).unwrap();
        book.accept_delivery(&png_delivery(&other_request)).unwrap();
        assert!(book.view(&other_principal_pic).is_some());
    }

    #[test]
    fn 已验证图片绑定引用快照不能被重标记() {
        let pic = png_picture("s1", "p1", "att-1");
        let mut book = PictureSession::new();
        book.switch_session(Some("s1"), Some("p1"));
        let request = book.register(pic.clone()).unwrap();
        book.accept_delivery(&png_delivery(&request)).unwrap();
        assert!(book.view(&pic).is_some());

        // 另一主体/另一附件 id 的同哈希引用不能复用已验证内容。
        let other_principal = png_picture("s1", "p2", "att-1");
        let other_attachment = png_picture("s1", "p1", "att-2");
        assert!(book.view(&other_principal).is_none());
        assert!(book.view(&other_attachment).is_none());

        // 即使内部元数据被意外重标记，VerifiedImage 绑定快照也会让视图失效。
        let entry = book.pictures.get_mut("att-1").unwrap();
        entry.picture.scope = SessionScope::new("s1", "p2").unwrap();
        assert!(book.view_by_attachment("att-1").is_none());
        let entry = book.pictures.get_mut("att-1").unwrap();
        entry.picture.scope = SessionScope::new("s1", "p1").unwrap();
        entry.picture.attachment_id = "att-2".into();
        assert!(book.view_by_attachment("att-1").is_none());
    }

    #[test]
    fn 动作卡只保留有效条目且空回调不亮按钮() {
        let card = ActionCard::new(
            "c1",
            "下一步",
            vec![
                ActionItem {
                    id: "a".into(),
                    label: "去写".into(),
                },
                ActionItem {
                    id: " ".into(),
                    label: "空 id".into(),
                },
                ActionItem {
                    id: "b".into(),
                    label: "".into(),
                },
                ActionItem {
                    id: "d".into(),
                    label: "再说".into(),
                },
            ],
        )
        .with_request_id("turn-1");
        assert!(card.is_actionable());
        assert!(card.accepts(true));
        assert!(!card.accepts(false), "没有真实回调时不能亮按钮");
        let got = card.actionable();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].id, "a");
        assert_eq!(got[1].id, "d");
        let empty = ActionCard::new("c2", "空", vec![]);
        assert!(!empty.is_actionable());
        assert!(!empty.accepts(true));
        let blank_id = ActionCard::new(
            " ",
            "无卡 id",
            vec![ActionItem {
                id: "a".into(),
                label: "做".into(),
            }],
        );
        assert!(!blank_id.is_actionable());
        assert!(blank_id.actionable().is_empty());
    }

    #[test]
    fn 动作卡按会话主体卡项请求id一次性派发且可从持久台账重开() {
        let scope_a = SessionScope::new("s1", "p1").unwrap();
        let scope_b = SessionScope::new("s2", "p1").unwrap();
        let scope_other_principal = SessionScope::new("s1", "p2").unwrap();
        let card = ActionCard::new(
            "c1",
            "下一步",
            vec![ActionItem {
                id: "a".into(),
                label: "去写".into(),
            }],
        )
        .with_request_id("turn-1");

        let dispatch = card.dispatch(&scope_a, "a").unwrap();
        assert_eq!(dispatch.session_id(), "s1");
        assert_eq!(dispatch.principal_id(), "p1");
        assert_eq!(dispatch.card_id(), "c1");
        assert_eq!(dispatch.item_id(), "a");
        assert_eq!(dispatch.request_id(), "turn-1");

        let mut gate = ActionGate::default();
        assert!(gate.try_take(&dispatch));
        assert!(!gate.try_take(&dispatch), "同一身份不能二次派发");
        assert!(gate.is_used(&dispatch));
        assert_eq!(gate.len(), 1);

        // 同卡同项，换会话/主体/请求身份都是新的合法派发键。
        let other_session = card.dispatch(&scope_b, "a").unwrap();
        let other_principal = card.dispatch(&scope_other_principal, "a").unwrap();
        let next_turn_card = ActionCard::new(
            "c1",
            "下一步",
            vec![ActionItem {
                id: "a".into(),
                label: "去写".into(),
            }],
        )
        .with_request_id("turn-2");
        let next_turn = next_turn_card.dispatch(&scope_a, "a").unwrap();
        assert!(gate.try_take(&other_session));
        assert!(gate.try_take(&other_principal));
        assert!(gate.try_take(&next_turn));
        assert_eq!(gate.len(), 4);

        // CorePort 持久化台账重开后：旧身份仍判定已用，不能再次派发。
        let mut reopened = gate.clone();
        assert!(reopened.is_used(&dispatch));
        assert!(!reopened.try_take(&dispatch));
        assert!(!card.dispatch(&scope_a, "不存在").is_some());
        assert!(ActionCard::new(
            " ",
            "无卡 id",
            vec![ActionItem {
                id: "a".into(),
                label: "做".into(),
            }]
        )
        .dispatch(&scope_a, "a")
        .is_none());
    }

    #[test]
    fn 反应徽章可达名区分归属() {
        assert_eq!(reaction_label('👍', 1, true), "你的表情回应 👍 ×1");
        assert_eq!(reaction_label('🌸', 2, false), "她的表情回应 🌸 ×2");
    }

    #[test]
    fn 消息可挂日期图片和动作卡() {
        use crate::interaction::{Message, Speaker};
        let pic = png_picture("s1", "p1", "a1");
        let msg = Message::new(1, Speaker::Her, "在。")
            .with_day("12月23日 周二")
            .with_picture(pic)
            .with_actions(ActionCard::new("c1", "下一步", vec![]));
        assert!(msg.day.is_some());
        assert!(msg.picture.is_some());
        assert!(msg.actions.is_some());
        let bare = Message::new(2, Speaker::You, "嗯").with_day("   ");
        assert!(bare.day.is_none());
    }
}
