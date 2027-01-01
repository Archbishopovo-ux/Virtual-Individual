//! R3.4：Sirius 原表达分段的独立 display-only 实现。
//!
//! 本模块只把「已经被 host 明确判定为 Sirius 可见正文」的一段文本做无损分段：
//! 动作（全角 `（…）` / 单星 `*…*`）、对白（弯引号 `“…”`）、念尘（`【…】`）、
//! Markdown 保护 span 与段落范围。它不保存状态、不读会话、不猜 per-message 元数据。
//!
//! 生产入口只有在调用方持有 [`TrustedMessageMeta`]（来自 host/core 的显式
//! per-message 字段）时才允许调用 [`format_reply`]；当前 `Message` 没有这些字段，
//! 因此 `components::MessageRow` 的 Sirius 分支保持原文渲染。禁止把 session 级
//! preset 或静态 `META` 常量塞进这里冒充单条消息签名。

use std::collections::BTreeSet;

// ---------------------------------------------------------------------------
// 显式可信输入契约 + 显式 gate
// ---------------------------------------------------------------------------

/// 每条消息必须由 host/core 提供的可信元数据。
///
/// 字段来源要求（不是凭 UI 推断）：
/// - `role`：host message.role；默认只接受 `assistant`，显式拒绝 `user`/`tool`/`worker`/`system`。
/// - `visibility`：只有真实 `visible` 才可展示；`hidden`/未知一律拒绝。
/// - `source`：只接受 `text`；`reasoning`/`thinking` 显式拒绝，其余未知字段拒绝。
/// - `preset_id`：必须是该条消息所属会话/消息的 preset，不能拿 UI 侧 session 级值代签。
/// - `streaming`：host 当前流式事实；它不改变解析规则，只影响未闭合尾部是否按流式待续展示。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrustedMessageMeta {
    pub role: String,
    pub visibility: String,
    pub source: String,
    pub preset_id: Option<String>,
    pub streaming: bool,
}

impl TrustedMessageMeta {
    /// 仅用于测试/fixture 的显式构造器；生产侧必须从 host/core DTO 映射。
    pub fn fixture_sirius(streaming: bool) -> Self {
        Self {
            role: "assistant".into(),
            visibility: "visible".into(),
            source: "text".into(),
            preset_id: Some("sirius-active".into()),
            streaming,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GateConfig {
    pub enabled: bool,
    pub preset_ids: Vec<String>,
    pub roles: Vec<String>,
}

impl GateConfig {
    pub fn default_disabled() -> Self {
        Self {
            enabled: false,
            preset_ids: vec!["sirius-active".into()],
            roles: vec!["assistant".into()],
        }
    }

    pub fn sirius_active() -> Self {
        Self {
            enabled: true,
            preset_ids: vec!["sirius-active".into()],
            roles: vec!["assistant".into()],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GateReason {
    Admitted,
    Disabled,
    NotAssistant,
    NotVisible,
    ReasoningSource,
    UnknownSource,
    UnknownPreset,
    PresetNotAllowed,
}

impl GateReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admitted => "ADMITTED",
            Self::Disabled => "DISABLED",
            Self::NotAssistant => "NOT_ASSISTANT",
            Self::NotVisible => "NOT_VISIBLE",
            Self::ReasoningSource => "REASONING_SOURCE",
            Self::UnknownSource => "UNKNOWN_SOURCE",
            Self::UnknownPreset => "UNKNOWN_PRESET",
            Self::PresetNotAllowed => "PRESET_NOT_ALLOWED",
        }
    }

    pub fn admitted(self) -> bool {
        self == Self::Admitted
    }
}

fn forbidden_role(role: &str) -> bool {
    matches!(role, "user" | "tool" | "worker" | "system")
}

/// 按原 `gate.mjs` 顺序判定：disabled → role → visibility → source → preset。
/// 即使调用方扩充 `roles`，`user/tool/worker/system` 也不会被重新纳入。
pub fn admit_reply(meta: &TrustedMessageMeta, config: &GateConfig) -> GateReason {
    if !config.enabled {
        return GateReason::Disabled;
    }
    let role = meta.role.trim();
    if role.is_empty()
        || forbidden_role(role)
        || !config.roles.iter().any(|allowed| allowed == role)
    {
        return GateReason::NotAssistant;
    }
    if meta.visibility != "visible" {
        return GateReason::NotVisible;
    }
    match meta.source.as_str() {
        "reasoning" | "thinking" => return GateReason::ReasoningSource,
        "text" => {}
        _ => return GateReason::UnknownSource,
    }
    let Some(preset) = meta.preset_id.as_deref() else {
        return GateReason::UnknownPreset;
    };
    let preset = preset.trim();
    if preset.is_empty() {
        return GateReason::UnknownPreset;
    }
    if !config.preset_ids.iter().any(|allowed| allowed == preset) {
        return GateReason::PresetNotAllowed;
    }
    GateReason::Admitted
}

// ---------------------------------------------------------------------------
// 保护 span + 段落范围
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SpanKind {
    Fence,
    BlockMarker,
    Escape,
    InlineCode,
    Link,
    Image,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Span {
    start: usize, // char index, inclusive
    end: usize,   // char index, exclusive
    kind: SpanKind,
    closed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Line {
    start: usize,
    end: usize,
    next: usize,
}

fn scan_lines(chars: &[char]) -> Vec<Line> {
    let n = chars.len();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < n {
        let mut j = i;
        while j < n && chars[j] != '\n' && chars[j] != '\r' {
            j += 1;
        }
        let mut next = j;
        if j < n {
            next = if chars[j] == '\r' && j + 1 < n && chars[j + 1] == '\n' {
                j + 2
            } else {
                j + 1
            };
        }
        out.push(Line { start: i, end: j, next });
        i = next;
    }
    if out.is_empty() {
        out.push(Line { start: 0, end: 0, next: 0 });
    }
    out
}

fn line_blank(chars: &[char], line: &Line) -> bool {
    chars[line.start..line.end]
        .iter()
        .all(|c| *c == ' ' || *c == '\t')
}

fn line_text(chars: &[char], line: &Line) -> String {
    chars[line.start..line.end].iter().collect()
}

fn leading_spaces(line: &str) -> usize {
    line.chars().take_while(|c| *c == ' ').count()
}

fn parse_fence_open(line: &str) -> Option<(char, usize, String)> {
    let spaces = leading_spaces(line);
    if spaces > 3 {
        return None;
    }
    let rest: String = line.chars().skip(spaces).collect();
    let fence_char = rest.chars().next()?;
    if fence_char != '`' && fence_char != '~' {
        return None;
    }
    let count = rest.chars().take_while(|c| *c == fence_char).count();
    if count < 3 {
        return None;
    }
    let info: String = rest.chars().skip(count).collect();
    if fence_char == '`' && info.contains('`') {
        return None;
    }
    Some((fence_char, count, info))
}

fn is_fence_close(line: &str, fence_char: char, min_count: usize) -> bool {
    let spaces = leading_spaces(line);
    if spaces > 3 {
        return false;
    }
    let rest: String = line.chars().skip(spaces).collect();
    let count = rest.chars().take_while(|c| *c == fence_char).count();
    if count < min_count {
        return false;
    }
    rest.chars().skip(count).all(|c| c == ' ' || c == '\t')
}

fn collect_fences(
    chars: &[char],
    lines: &[Line],
    spans: &mut Vec<Span>,
    diagnostics: &mut Vec<Diagnostic>,
) {
    let mut open: Option<(usize, char, usize)> = None;
    for line in lines {
        let text = line_text(chars, line);
        if let Some((start, fence_char, min_count)) = open {
            if is_fence_close(&text, fence_char, min_count) {
                spans.push(Span {
                    start,
                    end: line.next.min(chars.len()),
                    kind: SpanKind::Fence,
                    closed: true,
                });
                open = None;
            }
        } else if let Some((fence_char, count, _info)) = parse_fence_open(&text) {
            open = Some((line.start, fence_char, count));
        }
    }
    if let Some((start, _fence_char, _min_count)) = open {
        spans.push(Span {
            start,
            end: chars.len(),
            kind: SpanKind::Fence,
            closed: false,
        });
        diagnostics.push(Diagnostic {
            code: "UNCLOSED_FENCE",
            start,
            end: chars.len(),
        });
    }
}

fn protected_block_markers(line: &[char]) -> Vec<(usize, usize)> {
    // 返回相对 line 的 [start,end) char 区间；逐条对应 protect.mjs。
    let mut out = Vec::new();
    let mut cursor = 0usize;
    for _ in 0..8 {
        if cursor >= line.len() {
            break;
        }
        let spaces = line[cursor..].iter().take_while(|c| **c == ' ').count();
        if spaces > 3 {
            break;
        }
        let p = cursor + spaces;
        if p >= line.len() {
            break;
        }
        let ch = line[p];
        if ch == '#' {
            let n = line[p..].iter().take_while(|c| **c == '#').count();
            if n >= 1 && n <= 6 && (p + n == line.len() || line[p + n] == ' ' || line[p + n] == '\t') {
                out.push((p, p + n));
                cursor = p + n;
                continue;
            }
        } else if ch == '>' {
            out.push((p, p + 1));
            cursor = p + 1;
            continue;
        } else if ch == '-' || ch == '+' || ch == '*' {
            if p + 1 < line.len() && (line[p + 1] == ' ' || line[p + 1] == '\t') {
                out.push((p, p + 1));
                cursor = p + 1;
                continue;
            }
        } else if ch.is_ascii_digit() {
            let n = line[p..].iter().take_while(|c| c.is_ascii_digit()).count();
            if n <= 9 && p + n < line.len() {
                let delim = line[p + n];
                if (delim == '.' || delim == ')')
                    && (p + n + 1 == line.len() || line[p + n + 1] == ' ' || line[p + n + 1] == '\t')
                {
                    out.push((p, p + n + 1));
                    cursor = p + n + 1;
                    continue;
                }
            }
        }
        if ch == '|' {
            for k in p..line.len() {
                if line[k] == '|' {
                    out.push((k, k + 1));
                }
            }
            cursor = line.len();
            continue;
        }
        break;
    }
    out
}

fn collect_block_markers(chars: &[char], lines: &[Line], spans: &mut Vec<Span>) {
    for line in lines {
        if line_blank(chars, line) {
            continue;
        }
        let text: Vec<char> = chars[line.start..line.end].to_vec();
        for (a, b) in protected_block_markers(&text) {
            if b > a {
                spans.push(Span {
                    start: line.start + a,
                    end: line.start + b,
                    kind: SpanKind::BlockMarker,
                    closed: true,
                });
            }
        }
    }
}

fn run_length(chars: &[char], i: usize, _limit: usize, ch: char) -> usize {
    // JS runLength 不看 limit：同一 run 不能因段落/行末被截成较短 run。
    let mut j = i;
    while j < chars.len() && chars[j] == ch {
        j += 1;
    }
    j - i
}

fn find_run(chars: &[char], from: usize, limit: usize, ch: char, len: usize) -> Option<usize> {
    let mut i = from;
    while i < limit {
        if chars[i] != ch {
            i += 1;
            continue;
        }
        let run = run_length(chars, i, limit, ch);
        if run == len {
            return Some(i);
        }
        i += run;
    }
    None
}

fn inside_spans(pos: usize, spans: &[Span]) -> bool {
    spans.iter().any(|s| pos >= s.start && pos < s.end)
}

fn collect_inline_spans(
    chars: &[char],
    para: &ParagraphIndex,
    spans: &mut Vec<Span>,
    diagnostics: &mut Vec<Diagnostic>,
) {
    let n = chars.len();
    // 先记 fence 起点，内联保护范围遇 fence 即停。
    let mut fence_starts: Vec<usize> = spans
        .iter()
        .filter(|s| s.kind == SpanKind::Fence)
        .map(|s| s.start)
        .collect();
    fence_starts.sort_unstable();
    fence_starts.dedup();

    let limit_for = |i: usize, base: usize| -> usize {
        let mut limit = base;
        for start in &fence_starts {
            if *start > i {
                limit = limit.min(*start);
                break;
            }
        }
        limit
    };

    let mut i = 0usize;
    while i < n {
        if inside_spans(i, spans) {
            // 跳到包含 i 的 span 末尾，避免把 fence/block marker 内文字当内联语法。
            let end = spans
                .iter()
                .filter(|s| i >= s.start && i < s.end)
                .map(|s| s.end)
                .max()
                .unwrap_or(i + 1);
            i = end.max(i + 1);
            continue;
        }
        let ch = chars[i];
        if ch == '\\' && i + 1 < n && chars[i + 1] != '\n' && chars[i + 1] != '\r' {
            spans.push(Span {
                start: i,
                end: i + 2,
                kind: SpanKind::Escape,
                closed: true,
            });
            i += 2;
            continue;
        }
        if ch == '`' {
            let limit = limit_for(i, para.limit_at(i, n));
            let run = run_length(chars, i, limit, '`');
            if run > 0 {
                if let Some(close) = find_run(chars, i + run, limit, '`', run) {
                    spans.push(Span {
                        start: i,
                        end: close + run,
                        kind: SpanKind::InlineCode,
                        closed: true,
                    });
                    i = close + run;
                } else {
                    spans.push(Span {
                        start: i,
                        end: i + run,
                        kind: SpanKind::InlineCode,
                        closed: false,
                    });
                    diagnostics.push(Diagnostic {
                        code: "UNCLOSED_INLINE_CODE",
                        start: i,
                        end: i + run,
                    });
                    i += run;
                }
                continue;
            }
        }
        let is_image = ch == '!' && i + 1 < n && chars[i + 1] == '[';
        let is_link = ch == '[';
        if is_image || is_link {
            let marker_end = if is_image { i + 2 } else { i + 1 };
            let limit = limit_for(i, line_end_at(chars, i).min(n));
            let mut depth = 0usize;
            let mut rb: Option<usize> = None;
            let mut j = marker_end;
            let mut bail = false;
            while j < limit {
                let c = chars[j];
                if c == '\n' || c == '\r' {
                    bail = true;
                    break;
                }
                if c == '\\' {
                    j += 2;
                    continue;
                }
                if c == '[' {
                    depth += 1;
                    if depth > 8 {
                        bail = true;
                        break;
                    }
                } else if c == ']' {
                    if depth == 0 {
                        rb = Some(j);
                        break;
                    }
                    depth -= 1;
                }
                j += 1;
            }
            if bail || rb.is_none() {
                spans.push(Span {
                    start: i,
                    end: marker_end,
                    kind: if is_image { SpanKind::Image } else { SpanKind::Link },
                    closed: false,
                });
                diagnostics.push(Diagnostic {
                    code: if is_image { "UNCLOSED_IMAGE" } else { "UNCLOSED_LINK" },
                    start: i,
                    end: marker_end,
                });
                i = marker_end;
                continue;
            }
            let rb = rb.unwrap();
            if rb + 1 < limit && chars[rb + 1] == '(' {
                let mut parens = 0usize;
                let mut k = rb + 1;
                let mut end: Option<(usize, bool)> = None;
                while k < limit {
                    let c = chars[k];
                    if c == '\n' || c == '\r' {
                        break;
                    }
                    if c == '\\' {
                        k += 2;
                        continue;
                    }
                    if c == '(' {
                        parens += 1;
                    } else if c == ')' {
                        parens = parens.saturating_sub(1);
                        if parens == 0 {
                            end = Some((k + 1, true));
                            break;
                        }
                    }
                    k += 1;
                }
                let (end, closed) = end.unwrap_or((limit, false));
                spans.push(Span {
                    start: i,
                    end,
                    kind: if is_image { SpanKind::Image } else { SpanKind::Link },
                    closed,
                });
                if !closed {
                    diagnostics.push(Diagnostic {
                        code: if is_image { "UNCLOSED_IMAGE" } else { "UNCLOSED_LINK" },
                        start: i,
                        end,
                    });
                }
                i = end.max(i + 1);
                continue;
            }
            // `[label]` without `(` is not a protected link span; parser may still use label text.
        }
        i += 1;
    }
}

// ---------------------------------------------------------------------------
// 段落范围（空行为边界；软换行可配对）
// ---------------------------------------------------------------------------

struct ParagraphIndex {
    /// 段落末尾 char 索引（不含末尾换行）。
    limits: Vec<usize>,
    /// 每行起始 char 索引（用于查找所在行）。
    starts: Vec<usize>,
}

impl ParagraphIndex {
    fn new(chars: &[char]) -> Self {
        let n = chars.len();
        let lines = scan_lines(chars);
        let mut starts: Vec<usize> = lines.iter().map(|l| l.start).collect();
        let mut ends: Vec<usize> = lines.iter().map(|l| l.end).collect();
        // 对齐 paragraph.mjs：源以换行结束时补一个空末行。
        if ends.last().copied().unwrap_or(0) < n {
            // no-op: scan_lines 末尾已是非空行；若最后一行有空换行，补充空尾行
        }
        if n > 0 && chars[n - 1] == '\n' || n > 0 && chars[n - 1] == '\r' {
            starts.push(n);
            ends.push(n);
        }
        let count = starts.len();
        let mut limit = vec![0usize; count];
        limit[count - 1] = ends[count - 1];
        for k in (0..count.saturating_sub(1)).rev() {
            let next_blank = (starts[k + 1]..ends[k + 1])
                .all(|idx| chars.get(idx).is_some_and(|c| *c == ' ' || *c == '\t'));
            limit[k] = if next_blank { ends[k] } else { limit[k + 1] };
        }
        Self { limits: limit, starts }
    }

    fn limit_at(&self, offset: usize, n: usize) -> usize {
        if offset >= n || self.starts.is_empty() {
            return n;
        }
        let mut lo = 0usize;
        let mut hi = self.starts.len() - 1;
        while lo < hi {
            let mid = (lo + hi + 1) / 2;
            if self.starts[mid] <= offset {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        self.limits[lo]
    }

    fn block_index_at(&self, chars: &[char], offset: usize) -> usize {
        // 以空行分段；返回 offset 所在段落的 0-based block 编号。
        let lines = scan_lines(chars);
        let mut block = 0usize;
        let mut in_para = false;
        for line in lines {
            if line.start > offset {
                break;
            }
            let blank = line_blank(chars, &line);
            if blank {
                if in_para {
                    block += 1;
                    in_para = false;
                }
            } else {
                in_para = true;
            }
        }
        if in_para && offset > 0 {
            // 已进入当前段落，编号即 block。
        }
        block
    }
}

// ---------------------------------------------------------------------------
// 分段模型
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegmentKind {
    Text,
    Action,
    Dialogue,
    Thought,
    Protected,
}

impl SegmentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Action => "action",
            Self::Dialogue => "dialogue",
            Self::Thought => "thought",
            Self::Protected => "protected",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Segment {
    pub kind: SegmentKind,
    pub raw: String,
    /// 源文本 byte offset（左闭）
    pub start: usize,
    /// 源文本 byte offset（右开）
    pub end: usize,
    pub closed: bool,
    pub marker: Option<char>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: &'static str,
    /// 源文本 byte offset
    pub start: usize,
    /// 源文本 byte offset
    pub end: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ParseModel {
    pub source: String,
    pub length: usize,
    pub streaming: bool,
    pub pending_tail: bool,
    pub degraded: bool,
    pub segments: Vec<Segment>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Clone, Copy)]
struct Opener {
    open: char,
    kind: SegmentKind,
    close: char,
    marker: char,
    star: bool,
}

fn opener_for(ch: char) -> Option<Opener> {
    match ch {
        '（' => Some(Opener {
            open: '（',
            kind: SegmentKind::Action,
            close: '）',
            marker: '(',
            star: false,
        }),
        '“' => Some(Opener {
            open: '“',
            kind: SegmentKind::Dialogue,
            close: '”',
            marker: '“',
            star: false,
        }),
        '【' => Some(Opener {
            open: '【',
            kind: SegmentKind::Thought,
            close: '】',
            marker: '【',
            star: false,
        }),
        '*' => Some(Opener {
            open: '*',
            kind: SegmentKind::Action,
            close: '*',
            marker: '*',
            star: true,
        }),
        _ => None,
    }
}

fn star_boundary_char(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t' | '（' | '）' | '(' | ')' | '【' | '】' | '[' | ']' | '“' | '”' | '"' | '\''
            | '「' | '」' | '『' | '』' | '《' | '》' | '，' | '。' | '、' | '；' | '：' | '！' | '？'
            | ',' | '.' | ';' | ':' | '!' | '?' | '-' | '—' | '…' | '/' | '|' | '~' | '>' | '{' | '}'
    )
}

fn can_open_star(chars: &[char], i: usize) -> bool {
    let prev = if i > 0 { Some(chars[i - 1]) } else { None };
    let next = chars.get(i + 1).copied();
    if prev == Some('*') || next == Some('*') {
        return false;
    }
    let Some(next) = next else { return false };
    if next.is_whitespace() {
        return false;
    }
    match prev {
        None => true,
        Some(c) if c.is_whitespace() => true,
        Some(c) => star_boundary_char(c),
    }
}

fn can_close_star(chars: &[char], j: usize) -> bool {
    let prev = if j > 0 { Some(chars[j - 1]) } else { None };
    let next = chars.get(j + 1).copied();
    if prev == Some('*') || next == Some('*') {
        return false;
    }
    let Some(prev) = prev else { return false };
    if prev.is_whitespace() {
        return false;
    }
    match next {
        None => true,
        Some(c) if c.is_whitespace() => true,
        Some(c) => star_boundary_char(c),
    }
}

fn find_closer(
    chars: &[char],
    opener_idx: usize,
    info: Opener,
    limit: usize,
    mask: &[bool],
) -> Option<usize> {
    if info.star {
        let mut j = opener_idx + 1;
        while j < limit {
            if mask[j] {
                j += 1;
                continue;
            }
            if chars[j] != '*' {
                j += 1;
                continue;
            }
            // 双星等不是单星闭合，跳过整个 run。
            if chars.get(j + 1) == Some(&'*') {
                let mut k = j + 1;
                while k < chars.len() && chars[k] == '*' {
                    k += 1;
                }
                j = k;
                continue;
            }
            if can_close_star(chars, j) {
                return Some(j);
            }
            j += 1;
        }
        return None;
    }
    let mut depth = 0usize;
    for j in (opener_idx + 1)..limit {
        if mask[j] {
            continue;
        }
        let ch = chars[j];
        if ch == info.close {
            if depth == 0 {
                return Some(j);
            }
            depth -= 1;
        } else if ch == info.open {
            depth += 1;
        }
    }
    None
}

fn line_end_at(chars: &[char], i: usize) -> usize {
    let mut j = i;
    while j < chars.len() && chars[j] != '\n' && chars[j] != '\r' {
        j += 1;
    }
    j
}

/// 无损解析。字符索引在内部计算，对外统一换成 UTF-8 byte offset。
pub fn parse_reply(source: &str, streaming: bool) -> ParseModel {
    let chars: Vec<char> = source.chars().collect();
    let n = chars.len();
    let mut byte_offsets = Vec::with_capacity(n + 1);
    let mut acc = 0usize;
    for ch in &chars {
        byte_offsets.push(acc);
        acc += ch.len_utf8();
    }
    byte_offsets.push(acc);

    let lines = scan_lines(&chars);
    let para = ParagraphIndex::new(&chars);
    let mut spans: Vec<Span> = Vec::new();
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    collect_fences(&chars, &lines, &mut spans, &mut diagnostics);
    collect_block_markers(&chars, &lines, &mut spans);
    collect_inline_spans(&chars, &para, &mut spans, &mut diagnostics);

    spans.sort_by_key(|s| (s.start, s.end));
    // 去重/合并同起点（例如 fence 首行本身也是 block marker）；保护层只认最外层。
    let mut merged: Vec<Span> = Vec::new();
    for span in spans {
        if span.end <= span.start {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if span.start < last.end {
                // 若已被前一个 span 覆盖，保留外层（更早开始/更晚结束）。
                if span.end > last.end {
                    last.end = span.end;
                }
                continue;
            }
        }
        merged.push(span);
    }
    spans = merged;

    let mut mask = vec![false; n];
    for span in &spans {
        for cell in mask
            .iter_mut()
            .take(span.end.min(n))
            .skip(span.start.min(n))
        {
            *cell = true;
        }
    }
    let fence_starts: Vec<usize> = spans
        .iter()
        .filter(|s| s.kind == SpanKind::Fence)
        .map(|s| s.start)
        .collect();

    let scope_of = |i: usize| -> usize {
        let mut limit = para.limit_at(i, n);
        for fs in &fence_starts {
            if *fs > i {
                limit = limit.min(*fs);
                break;
            }
        }
        limit
    };

    let mut segments: Vec<Segment> = Vec::new();
    let mut degraded = false;
    let push_text = |segments: &mut Vec<Segment>, a: usize, b: usize| {
        if b > a {
            segments.push(Segment {
                kind: SegmentKind::Text,
                raw: chars[a..b].iter().collect(),
                start: byte_offsets[a],
                end: byte_offsets[b],
                closed: true,
                marker: None,
            });
        }
    };

    let mut i = 0usize;
    let mut text_start = 0usize;
    let mut span_idx = 0usize;
    while i < n {
        while span_idx < spans.len() && spans[span_idx].end <= i {
            span_idx += 1;
        }
        let span = spans.get(span_idx);
        if let Some(sp) = span {
            if sp.start == i {
                push_text(&mut segments, text_start, i);
                segments.push(Segment {
                    kind: SegmentKind::Protected,
                    raw: chars[sp.start..sp.end.min(n)].iter().collect(),
                    start: byte_offsets[sp.start],
                    end: byte_offsets[sp.end.min(n)],
                    closed: sp.closed,
                    marker: None,
                });
                i = sp.end.min(n);
                text_start = i;
                continue;
            }
            if i > sp.start && i < sp.end {
                i = sp.end.min(n);
                continue;
            }
        }
        let Some(info) = opener_for(chars[i]) else {
            i += 1;
            continue;
        };
        if mask[i] {
            i += 1;
            continue;
        }
        if info.star && !can_open_star(&chars, i) {
            i += 1;
            continue;
        }
        let limit = scope_of(i);
        let Some(close) = find_closer(&chars, i, info, limit, &mask) else {
            let end = line_end_at(&chars, i).max(i + 1).min(n);
            push_text(&mut segments, text_start, i);
            segments.push(Segment {
                kind: SegmentKind::Text,
                raw: chars[i..end].iter().collect(),
                start: byte_offsets[i],
                end: byte_offsets[end],
                closed: false,
                marker: Some(info.marker),
            });
            diagnostics.push(Diagnostic {
                code: "UNCLOSED_MARKER",
                start: i,
                end,
            });
            i = end;
            text_start = end;
            continue;
        };
        // 空对（`（）` / `“”` / `【】`）原样留作普通文本，不产生空 beat。
        if close == i + 1 {
            i += 1;
            continue;
        }
        let end = close + 1;
        push_text(&mut segments, text_start, i);
        segments.push(Segment {
            kind: info.kind,
            raw: chars[i..end].iter().collect(),
            start: byte_offsets[i],
            end: byte_offsets[end],
            closed: true,
            marker: Some(info.marker),
        });
        i = end;
        text_start = end;
    }
    push_text(&mut segments, text_start, n);

    // 字节不变量：连续、raw 精确等于源码切片、终到源码末尾。
    let mut cursor = 0usize;
    for seg in &segments {
        if seg.start != cursor
            || seg.end < seg.start
            || seg.end > source.len()
            || source.get(seg.start..seg.end) != Some(seg.raw.as_str())
            || cursor != seg.start
        {
            degraded = true;
            break;
        }
        cursor = seg.end;
    }
    if cursor != source.len() || segments.is_empty() && !source.is_empty() {
        degraded = true;
    }

    let diagnostics: Vec<Diagnostic> = diagnostics
        .into_iter()
        .map(|d| Diagnostic {
            code: d.code,
            start: byte_offsets.get(d.start).copied().unwrap_or(d.start.min(source.len())),
            end: byte_offsets.get(d.end).copied().unwrap_or(d.end.min(source.len())),
        })
        .collect();
    if degraded {
        ParseModel {
            source: source.to_string(),
            length: source.len(),
            streaming,
            pending_tail: false,
            degraded: true,
            segments: if source.is_empty() {
                Vec::new()
            } else {
                vec![Segment {
                    kind: SegmentKind::Text,
                    raw: source.to_string(),
                    start: 0,
                    end: source.len(),
                    closed: true,
                    marker: None,
                }]
            },
            diagnostics: vec![Diagnostic {
                code: "PARSE_DEGRADED",
                start: 0,
                end: source.len(),
            }],
        }
    } else {
        let pending_tail = segments.last().is_some_and(|s| !s.closed);
        ParseModel {
            source: source.to_string(),
            length: source.len(),
            streaming,
            pending_tail,
            degraded: false,
            segments,
            diagnostics,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormatOutcome {
    pub reason: GateReason,
    /// gate 拒绝时恒为 None，不回传 body。
    pub model: Option<ParseModel>,
}

impl FormatOutcome {
    pub fn admitted(&self) -> bool {
        self.reason.admitted()
    }
}

/// 先过 gate，再解析；未获可信输入时绝不生成分段模型。
pub fn format_reply(text: &str, meta: &TrustedMessageMeta, config: &GateConfig) -> FormatOutcome {
    let reason = admit_reply(meta, config);
    if !reason.admitted() {
        return FormatOutcome { reason, model: None };
    }
    FormatOutcome {
        reason,
        model: Some(parse_reply(text, meta.streaming)),
    }
}

/// R27 的流式/未闭合念尘保护：从首个未闭合 `【` 的尾部（或任一未闭合 marker）
/// 替换成念尘直到源码结尾，确保任何前缀都不会把没闭合的念尘漏成普通正文。
pub fn display_segments(model: &ParseModel) -> Vec<Segment> {
    let mut out = Vec::new();
    let mut replaced_tail: Option<usize> = None;
    for (idx, seg) in model.segments.iter().enumerate() {
        if seg.kind == SegmentKind::Text && !seg.closed && seg.marker == Some('【') {
            replaced_tail = Some(idx);
            break;
        }
    }
    if let Some(idx) = replaced_tail {
        out.extend(model.segments[..idx].iter().cloned());
        let start = model.segments[idx].start;
        out.push(Segment {
            kind: SegmentKind::Thought,
            raw: model.source[start..].to_string(),
            start,
            end: model.source.len(),
            closed: false,
            marker: Some('【'),
        });
        return out;
    }
    // 其他未闭合标记保持 parse 的原始事实（text/closed=false），原文不丢字、不吞下一行；
    // 只有未闭合念尘按 R27 在尾部收成 thought，避免流式前缀泄漏心声。
    out.extend(model.segments.iter().cloned());
    out
}

/// 剥去已闭合 segment 的外层标记；未闭合的只剥开头的标记（若有），正文尾保留。
pub fn inner_of(segment: &Segment) -> String {
    if segment.closed {
        let mut chars: Vec<char> = segment.raw.chars().collect();
        if chars.len() >= 2 {
            let first = chars.first().copied();
            let last = chars.last().copied();
            let strip = match segment.kind {
                SegmentKind::Action => {
                    (first == Some('（') && last == Some('）'))
                        || (first == Some('*') && last == Some('*'))
                }
                SegmentKind::Dialogue => first == Some('“') && last == Some('”'),
                SegmentKind::Thought => first == Some('【') && last == Some('】'),
                SegmentKind::Text | SegmentKind::Protected => false,
            };
            if strip {
                chars.remove(0);
                chars.pop();
            }
        }
        chars.into_iter().collect()
    } else if segment.kind == SegmentKind::Thought || segment.kind == SegmentKind::Dialogue || segment.kind == SegmentKind::Action {
        let mut chars: Vec<char> = segment.raw.chars().collect();
        if !chars.is_empty() {
            let first = chars[0];
            if matches!(first, '【' | '“' | '（' | '*') {
                chars.remove(0);
            }
        }
        chars.into_iter().collect()
    } else {
        segment.raw.clone()
    }
}

// ---------------------------------------------------------------------------
// 感知深度（short/medium/full）
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum PerceptionMode {
    Short,
    #[default]
    Medium,
    Full,
}

impl PerceptionMode {
    pub fn from_wire(value: &str) -> Self {
        match value {
            "short" => Self::Short,
            "full" => Self::Full,
            "medium" | "mid" => Self::Medium,
            _ => Self::Medium,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Short => "short",
            Self::Medium => "medium",
            Self::Full => "full",
        }
    }
}

/// 动作只在 short 隐藏；念尘只在 full 允许显示（且还需显式用户展开）；
/// 普通文本、受保护块、对白一律保留，绝不截断普通文本或真实任务正文。
pub fn select_perception_segments(segments: &[Segment], mode: PerceptionMode) -> Vec<(usize, &Segment)> {
    segments
        .iter()
        .enumerate()
        .filter(|(_, seg)| match seg.kind {
            SegmentKind::Action => mode != PerceptionMode::Short,
            SegmentKind::Thought => mode == PerceptionMode::Full,
            SegmentKind::Text | SegmentKind::Protected | SegmentKind::Dialogue => true,
        })
        .collect()
}

/// 稳定地址：message id + 段落 block 编号 + part + 该段内 segment 序号。
/// 同一位置流式文本增长不会换 key；两个相同心声按 segment 序号彼此独立。
pub fn segment_key(message_id: u64, block: usize, part: usize, segment: usize) -> String {
    format!("{message_id}#b{block}#p{part}#s{segment}")
}

pub fn block_index_at(model: &ParseModel, segment_start: usize) -> usize {
    let chars: Vec<char> = model.source.chars().collect();
    let para = ParagraphIndex::new(&chars);
    let mut byte_acc = 0usize;
    let mut char_idx = 0usize;
    for (i, ch) in chars.iter().enumerate() {
        if byte_acc >= segment_start {
            char_idx = i;
            break;
        }
        byte_acc += ch.len_utf8();
        char_idx = i + 1;
    }
    para.block_index_at(&chars, char_idx)
}

/// 展开状态机：按 reply scope 管理，换 reply 清空，切回 short/medium 清空。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ThoughtReveal {
    scope: Option<u64>,
    open: BTreeSet<String>,
    mode: PerceptionMode,
}

impl ThoughtReveal {
    pub fn new(scope: u64, mode: PerceptionMode) -> Self {
        let mut out = Self::default();
        out.scope_to(scope);
        out.set_mode(mode);
        out
    }

    /// 切换 reply scope；返回是否发生了切换（切换会清空所有展开）。
    pub fn scope_to(&mut self, scope: u64) -> bool {
        if self.scope == Some(scope) {
            return false;
        }
        self.scope = Some(scope);
        self.open.clear();
        true
    }

    /// 切回 medium/short 时必须清空展开，不得在返回 full 后泄漏。
    pub fn set_mode(&mut self, mode: PerceptionMode) {
        self.mode = mode;
        if mode != PerceptionMode::Full {
            self.open.clear();
        }
    }

    pub fn toggle(&mut self, key: &str) -> bool {
        if self.mode != PerceptionMode::Full || !self.scope.is_some_and(|scope| key.starts_with(&format!("{scope}#"))) {
            return false;
        }
        if self.open.contains(key) {
            self.open.remove(key);
            false
        } else {
            self.open.insert(key.to_string());
            true
        }
    }

    pub fn is_revealed(&self, key: &str) -> bool {
        self.mode == PerceptionMode::Full && self.open.contains(key)
    }

    pub fn open_keys(&self) -> Vec<String> {
        if self.mode != PerceptionMode::Full {
            return Vec::new();
        }
        self.open.iter().cloned().collect()
    }

    pub fn clear(&mut self) {
        self.open.clear();
    }
}

// ---------------------------------------------------------------------------
// UI（Dioxus，feature = "ui"）
// ---------------------------------------------------------------------------

#[cfg(feature = "ui")]
pub use ui::{render_inline_rsx, SiriusExpressionBody, SiriusExpressionView};

#[cfg(feature = "ui")]
mod ui {
    use super::*;
    use crate::markdown::{parse_inline, Inline, MarkdownText};
    use dioxus::prelude::*;

    fn render_inline_nodes(nodes: Vec<Inline>) -> Element {
        rsx! {
            for node in nodes {
                {render_inline_node(node)}
            }
        }
    }

    fn render_inline_node(node: Inline) -> Element {
        match node {
            Inline::Text(text) => rsx! { "{text}" },
            Inline::Code(code) => rsx! { code { class: "md-inline-code", "{code}" } },
            Inline::Strong(children) => {
                let children = render_inline_nodes(children);
                rsx! { strong { {children} } }
            }
            Inline::Emphasis(children) => {
                let children = render_inline_nodes(children);
                rsx! { em { {children} } }
            }
            Inline::Strike(children) => {
                let children = render_inline_nodes(children);
                rsx! { s { {children} } }
            }
            Inline::Link { href, label, external_image } => {
                // 安全外链只渲染文字；外部图片不自动生成请求，按普通文字展示。
                let label = render_inline_nodes(label);
                if external_image {
                    rsx! { span { class: "md-external-image-text", {label} } }
                } else {
                    rsx! {
                        a {
                            class: "md-link",
                            href: "{href}",
                            target: "_blank",
                            rel: "noopener noreferrer",
                            {label}
                        }
                    }
                }
            }
        }
    }

    /// 保留 Sirius 原有尖括号/反引号/外链语义：文本走安全文本节点；
    /// code 是 code 元素；链接是安全外链；外部图片只显示文字，不自动发请求。
    pub fn render_inline_rsx(raw: &str) -> Element {
        render_inline_nodes(parse_inline(raw))
    }

    #[derive(Props, Clone, PartialEq)]
    pub struct SiriusExpressionBodyProps {
        pub message_id: u64,
        pub meta: TrustedMessageMeta,
        pub text: String,
        #[props(default)]
        pub mode: PerceptionMode,
        /// 受控展开集合（独立组件测试/fixture 可直接给；生产由 SiriusExpressionView 管理）。
        #[props(default)]
        pub revealed_keys: Vec<String>,
        #[props(default)]
        pub on_toggle: EventHandler<String>,
        #[props(default)]
        pub on_thought_pointer: EventHandler<bool>,
        #[props(default)]
        pub on_thought_focus: EventHandler<bool>,
    }

    /// 独立 display-only body：过显式 gate 后按原表达分段渲染；
    /// 未获可信 meta 时只回退原文，绝不自行猜角色/preset/source。
    #[component]
    pub fn SiriusExpressionBody(props: SiriusExpressionBodyProps) -> Element {
        let outcome = format_reply(&props.text, &props.meta, &GateConfig::sirius_active());
        let Some(model) = outcome.model else {
            // Only independently certified visible text is eligible for a literal fallback.
            // Reasoning, hidden, unknown-source and worker/tool/system bodies never enter DOM.
            let safe_literal = props.meta.visibility == "visible" && props.meta.source == "text"
                && matches!(props.meta.role.trim(), "assistant" | "user");
            return rsx! {
                div { class: "b sirius sirius-expression-fallback", "data-gate": outcome.reason.as_str(),
                    if safe_literal { "{props.text}" }
                }
            };
        };
        let display = display_segments(&model);
        let selected = select_perception_segments(&display, props.mode);

        // 先把选中段按原顺序组织成节点。普通/受保护拼接成一段 Markdown；相邻对白共用气泡。
        let mut blocks: Vec<Element> = Vec::new();
        let mut plain = String::new();
        let mut dialogue: Vec<(usize, Segment)> = Vec::new();

        let flush_plain = |plain: &mut String, blocks: &mut Vec<Element>| {
            if plain.is_empty() {
                return;
            }
            let text = std::mem::take(plain);
            blocks.push(rsx! {
                div { class: "sirius-md-group", MarkdownText { text: text } }
            });
        };
        let flush_dialogue = |dialogue: &mut Vec<(usize, Segment)>, blocks: &mut Vec<Element>| {
            if dialogue.is_empty() {
                return;
            }
            let items = std::mem::take(dialogue);
            let nodes: Vec<Element> = items
                .into_iter()
                .map(|(idx, seg)| {
                    let inner = inner_of(&seg);
                    let parts = render_inline_rsx(&inner);
                    rsx! {
                        span {
                            class: "beat beat-dialogue",
                            "data-phrase": "{idx}",
                            "data-closed": if seg.closed { "true" } else { "false" },
                            {parts}
                        }
                    }
                })
                .collect();
            blocks.push(rsx! {
                p { class: "b sirius sirius-dialogue", {nodes.into_iter()} }
            });
        };

        for (idx, seg) in selected {
            match seg.kind {
                SegmentKind::Text | SegmentKind::Protected => {
                    flush_dialogue(&mut dialogue, &mut blocks);
                    plain.push_str(&seg.raw);
                }
                SegmentKind::Dialogue => {
                    flush_plain(&mut plain, &mut blocks);
                    dialogue.push((idx, seg.clone()));
                }
                SegmentKind::Action => {
                    flush_plain(&mut plain, &mut blocks);
                    flush_dialogue(&mut dialogue, &mut blocks);
                    let inner = inner_of(seg);
                    let parts = render_inline_rsx(&inner);
                    blocks.push(rsx! {
                        p {
                            class: "line act beat beat-action",
                            "data-phrase": "{idx}",
                            "data-pending": if seg.closed { "0" } else { "1" },
                            {parts}
                        }
                    });
                }
                SegmentKind::Thought => {
                    flush_plain(&mut plain, &mut blocks);
                    flush_dialogue(&mut dialogue, &mut blocks);
                    let key = segment_key(
                        props.message_id,
                        block_index_at(&model, seg.start),
                        0,
                        idx,
                    );
                    let pending = !seg.closed;
                    let revealed = !pending && props.revealed_keys.iter().any(|k| k == &key);
                    // A streaming/incomplete thought is not revealable even with a stale key.
                    // The body must not be present in the DOM before its closing marker.
                    let inner = if revealed { inner_of(seg) } else { "…".to_string() };
                    let label: &str = if pending { "心声尚未完成" } else if revealed { "再次遮住心声" } else { "揭开心声" };
                    let hint: &str = if pending { "心声尚未完成" } else if revealed { "再次遮住心声" } else { "点击揭开心声" };
                    let key_for_click = key.clone();
                    let on_toggle = props.on_toggle;
                    let on_thought_pointer = props.on_thought_pointer;
                    let on_thought_focus = props.on_thought_focus;
                    blocks.push(rsx! {
                        button {
                            r#type: "button",
                            class: "line thought beat beat-thought thought-spoiler",
                            "data-segment-key": "{key}",
                            "data-revealed": if revealed { "true" } else { "false" },
                            "data-pending": if pending { "1" } else { "0" },
                            role: "button",
                            aria_expanded: if revealed { "true" } else { "false" },
                            disabled: pending,
                            aria_label: "{label}",
                            title: "{hint}",
                            // 念尘开关只消费自身指针/点击与菜单快捷键，不冒泡触发父行长按、右键联动或菜单。
                            onclick: move |e| { e.stop_propagation(); if !pending { on_toggle.call(key_for_click.clone()); } },
                            onpointerdown: move |e| { e.stop_propagation(); },
                            onkeydown: move |e: KeyboardEvent| {
                                let mods = e.modifiers();
                                if e.key() == Key::ContextMenu || (e.key() == Key::F10 && mods.shift()) {
                                    e.stop_propagation();
                                }
                            },
                            onpointerenter: move |_e| on_thought_pointer.call(true),
                            onpointerleave: move |_e| on_thought_pointer.call(false),
                            onfocusin: move |_e| on_thought_focus.call(true),
                            onfocusout: move |_e| on_thought_focus.call(false),
                            span {
                                class: "thought-ink",
                                aria_hidden: if revealed { "false" } else { "true" },
                                "{inner}"
                            }
                        }
                    });
                }
            }
        }
        flush_plain(&mut plain, &mut blocks);
        flush_dialogue(&mut dialogue, &mut blocks);

        rsx! {
            div {
                class: "sirius-expression",
                "data-mode": props.mode.as_str(),
                "data-message-id": "{props.message_id}",
                "data-degraded": if model.degraded { "true" } else { "false" },
                "data-pending-tail": if display.iter().any(|seg| !seg.closed) { "1" } else { "0" },
                {blocks.into_iter()}
            }
        }
    }

    #[derive(Props, Clone, PartialEq)]
    pub struct SiriusExpressionViewProps {
        pub message_id: u64,
        pub meta: TrustedMessageMeta,
        pub text: String,
        #[props(default)]
        pub mode: PerceptionMode,
        #[props(default)]
        pub pause: bool,
        #[props(default)]
        pub on_thought_pointer: EventHandler<bool>,
        #[props(default)]
        pub on_thought_focus: EventHandler<bool>,
    }

    /// 独立组件入口：持有展开状态；同一 reply 流式增长保留展开，换 reply 清空，
    /// 离开 full 清空并在回 full 后不泄漏。`pause` 供浅层测试/调用方显式冻结（不参与生产）。
    #[component]
    pub fn SiriusExpressionView(props: SiriusExpressionViewProps) -> Element {
        let mut reveal = use_signal(|| ThoughtReveal::new(props.message_id, props.mode));
        let mid = props.message_id;
        let mode = props.mode;
        use_effect(use_reactive((&mid, &mode), move |(mid, mode)| {
            let mut r = reveal.write();
            r.scope_to(mid);
            r.set_mode(mode);
        }));
        let revealed = reveal.read().open_keys();
        let mut reveal_for_toggle = reveal;
        let on_toggle = EventHandler::new(move |key: String| {
            reveal_for_toggle.write().toggle(&key);
        });
        rsx! {
            SiriusExpressionBody {
                message_id: props.message_id,
                meta: props.meta.clone(),
                text: props.text.clone(),
                mode: props.mode,
                revealed_keys: revealed,
                on_toggle: on_toggle,
                on_thought_pointer: props.on_thought_pointer,
                on_thought_focus: props.on_thought_focus,
            }
        }
    }
}