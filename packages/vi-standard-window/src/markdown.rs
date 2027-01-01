//! 消息安全 Markdown（R3.3）。
//!
//! 只做“展示层”的块/内联解析与类型化渲染：
//! - 解析器不依赖正则或第三方库，所有中间结果都有类型，原文不会被当作 HTML 注入；
//! - 外链只接受明确的 http(s) 且拒绝含用户名/密码的 authority；
//! - 图片不解析为 `<img>`：安全 http(s) 只给显式文字链接，其余协议（data/file/javascript/vi-media/…）保持原文；
//! - 未闭合围栏按代码块到 EOF 渲染，未闭合内联标记保持字面量，流式末尾不会凭空吞字或闪错。
//!
//! Dioxus 组件只在 `ui` feature 下编译；块/内联模型在无 UI 构建下也可复核。

#[cfg(feature = "ui")]
use dioxus::prelude::*;

/// 块级节点。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Block {
    Paragraph(String),
    Heading { level: u8, text: String },
    Quote(String),
    List { ordered: bool, items: Vec<String> },
    Code { lang: String, text: String, closed: bool },
    Rule,
}

/// 内联节点。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inline {
    Text(String),
    Code(String),
    Strong(Vec<Inline>),
    Emphasis(Vec<Inline>),
    Strike(Vec<Inline>),
    Link { href: String, label: Vec<Inline>, external_image: bool },
}

const MAX_INLINE_DEPTH: usize = 8;
const MAX_LINK_SCAN: usize = 4096;

/// 把消息正文解析成块。保留正文里的换行；只识别围栏代码，不猜缩进代码块。
pub fn parse_blocks(text: &str) -> Vec<Block> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut blocks = Vec::new();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];

        if let Some((marker, fence_len, info)) = parse_fence_open(line) {
            i += 1;
            let mut body = Vec::new();
            let mut closed = false;
            while i < lines.len() {
                if is_fence_close(lines[i], marker, fence_len) {
                    closed = true;
                    i += 1;
                    break;
                }
                body.push(lines[i]);
                i += 1;
            }
            blocks.push(Block::Code {
                lang: info.trim().to_string(),
                text: body.join("\n"),
                closed,
            });
            continue;
        }

        if line.trim().is_empty() {
            i += 1;
            continue;
        }

        if is_rule(line) {
            blocks.push(Block::Rule);
            i += 1;
            continue;
        }

        if let Some((level, heading)) = parse_heading(line) {
            blocks.push(Block::Heading { level, text: heading });
            i += 1;
            continue;
        }

        if parse_quote_line(line).is_some() {
            let mut quoted = Vec::new();
            while i < lines.len() {
                match parse_quote_line(lines[i]) {
                    Some(body) => {
                        quoted.push(body);
                        i += 1;
                    }
                    None => break,
                }
            }
            blocks.push(Block::Quote(quoted.join("\n")));
            continue;
        }

        if let Some((ordered, _)) = parse_list_item(line) {
            let mut items = Vec::new();
            while i < lines.len() {
                match parse_list_item(lines[i]) {
                    Some((next_ordered, item)) if next_ordered == ordered => {
                        items.push(item);
                        i += 1;
                    }
                    _ => break,
                }
            }
            blocks.push(Block::List { ordered, items });
            continue;
        }

        // 段落：吸收到空行或下一个块起点为止，保留原文换行。
        let mut para = Vec::new();
        while i < lines.len() {
            let current = lines[i];
            if current.trim().is_empty() {
                break;
            }
            if !para.is_empty() && starts_block(current) {
                break;
            }
            para.push(current);
            i += 1;
        }
        let paragraph = para.join("\n");
        if !paragraph.trim().is_empty() {
            blocks.push(Block::Paragraph(paragraph));
        }
    }

    blocks
}

fn starts_block(line: &str) -> bool {
    parse_fence_open(line).is_some()
        || is_rule(line)
        || parse_heading(line).is_some()
        || parse_quote_line(line).is_some()
        || parse_list_item(line).is_some()
}

fn trim_leading_ws(line: &str) -> &str {
    line.trim_start_matches(|c| c == ' ' || c == '\t')
}

fn parse_fence_open(line: &str) -> Option<(char, usize, String)> {
    let rest = trim_leading_ws(line);
    let marker = rest.chars().next()?;
    if marker != '`' && marker != '~' {
        return None;
    }
    let count = rest.chars().take_while(|c| *c == marker).count();
    if count < 3 {
        return None;
    }
    let after: String = rest.chars().skip(count).collect();
    // 与原 R27 围栏一致：反引号围栏的 info 里不能再出现反引号，避免把普通行误判成围栏。
    if marker == '`' && after.contains('`') {
        return None;
    }
    Some((marker, count, after))
}

fn is_fence_close(line: &str, marker: char, fence_len: usize) -> bool {
    let rest = trim_leading_ws(line);
    let count = rest.chars().take_while(|c| *c == marker).count();
    if count < fence_len {
        return false;
    }
    rest.chars().skip(count).all(|c| c == ' ' || c == '\t')
}

fn is_rule(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let mut marker = None;
    let mut count = 0usize;
    for c in trimmed.chars() {
        match c {
            ' ' | '\t' => {}
            '*' | '-' | '_' => {
                if let Some(m) = marker {
                    if m != c {
                        return false;
                    }
                } else {
                    marker = Some(c);
                }
                count += 1;
            }
            _ => return false,
        }
    }
    count >= 3
}

fn parse_heading(line: &str) -> Option<(u8, String)> {
    let rest = trim_leading_ws(line);
    let count = rest.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&count) {
        return None;
    }
    let after: String = rest.chars().skip(count).collect();
    if !after.starts_with(' ') && !after.starts_with('\t') {
        return None;
    }
    Some((count as u8, after.trim().to_string()))
}

fn parse_quote_line(line: &str) -> Option<String> {
    let rest = trim_leading_ws(line);
    let mut chars = rest.chars();
    if chars.next() != Some('>') {
        return None;
    }
    let body: String = chars.collect();
    let mut body_chars = body.chars();
    match body_chars.next() {
        Some(' ' | '\t') => Some(body_chars.collect()),
        _ => Some(body),
    }
}

fn parse_list_item(line: &str) -> Option<(bool, String)> {
    let rest = trim_leading_ws(line);
    let mut chars = rest.chars().peekable();
    let first = *chars.peek()?;
    if matches!(first, '-' | '*' | '+') {
        chars.next();
        if !matches!(chars.peek(), Some(' ' | '\t')) {
            return None;
        }
        let content: String = chars.collect();
        return Some((false, content.trim_start_matches(|c| c == ' ' || c == '\t').to_string()));
    }
    if first.is_ascii_digit() {
        let mut digits = String::new();
        while let Some(c) = chars.peek().copied() {
            if c.is_ascii_digit() && digits.len() < 9 {
                digits.push(c);
                chars.next();
            } else {
                break;
            }
        }
        if digits.is_empty() {
            return None;
        }
        if !matches!(chars.next(), Some('.' | ')')) {
            return None;
        }
        if !matches!(chars.peek(), Some(' ' | '\t')) {
            return None;
        }
        let content: String = chars.collect();
        return Some((true, content.trim_start_matches(|c| c == ' ' || c == '\t').to_string()));
    }
    None
}

// ---------------------------------------------------------------------------
// 内联解析
// ---------------------------------------------------------------------------

/// 解析一行/一段正文中的安全内联节点（不做 HTML 解析）。
pub fn parse_inline(text: &str) -> Vec<Inline> {
    let chars: Vec<char> = text.chars().collect();
    parse_inline_range(&chars, true, 0)
}

fn parse_inline_range(chars: &[char], allow_links: bool, depth: usize) -> Vec<Inline> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut i = 0usize;

    while i < chars.len() {
        let c = chars[i];

        // 行内代码：反引号成对才算；未闭合的反引号保持字面量，不猜闭合。
        if c == '`' {
            let run = count_run(chars, i, '`');
            if let Some(close) = find_backtick_close(chars, i + run, run) {
                flush_text(&mut out, &mut buf);
                out.push(Inline::Code(chars[i + run..close].iter().collect()));
                i = close + run;
                continue;
            }
            for _ in 0..run {
                buf.push('`');
            }
            i += run;
            continue;
        }

        // 链接与图片：![alt](url) / [label](url)。仅安全 http(s) 才成节点，否则保留原文。
        if allow_links && (c == '[' || (c == '!' && i + 1 < chars.len() && chars[i + 1] == '[')) {
            let is_image = c == '!';
            let open_bracket = if is_image { i + 1 } else { i };
            if let Some(link) = parse_link_syntax(chars, open_bracket) {
                let url: String = chars[link.url_start..link.url_end].iter().collect();
                let label_chars = &chars[open_bracket + 1..link.label_end];
                if safe_external_url(&url) {
                    flush_text(&mut out, &mut buf);
                    if is_image {
                        let alt: String = label_chars.iter().collect();
                        let label_text = if alt.trim().is_empty() { url.clone() } else { alt };
                        out.push(Inline::Link {
                            href: url,
                            label: vec![Inline::Text(label_text)],
                            external_image: true,
                        });
                    } else {
                        let label = if depth < MAX_INLINE_DEPTH {
                            parse_inline_range(label_chars, false, depth + 1)
                        } else {
                            vec![Inline::Text(label_chars.iter().collect())]
                        };
                        out.push(Inline::Link {
                            href: url,
                            label,
                            external_image: false,
                        });
                    }
                } else {
                    // 危险协议、带凭据 URL、或格式不完整：整段保持原样，不进 href。
                    let raw: String = chars[i..link.end].iter().collect();
                    buf.push_str(&raw);
                }
                i = link.end;
                continue;
            }
        }

        // 粗体 / 斜体 / 删除线。单 `*` 只在标准 Markdown 里解释，绝不用于 Sirius 的星号动作。
        if depth < MAX_INLINE_DEPTH && matches!(c, '*' | '_' | '~') {
            let run = count_run(chars, i, c);
            let delimiter = if c == '~' {
                if run >= 2 { 2 } else { 0 }
            } else if run >= 2 {
                2
            } else {
                1
            };
            if delimiter > 0 {
                let trailing = if c == '~' { run - delimiter } else { run - delimiter };
                // 例如 `~~~` 或 `****` 这类非常规连续标记先按字面量保留，不猜测嵌套。
                if trailing == 0 && can_open_delimiter(chars, i, delimiter, c) {
                    if let Some(close) = find_closing_delimiter(chars, i + delimiter, delimiter, c) {
                        let inner = &chars[i + delimiter..close];
                        if !inner.is_empty() {
                            let children = parse_inline_range(inner, allow_links, depth + 1);
                            flush_text(&mut out, &mut buf);
                            let node = match (c, delimiter) {
                                ('~', 2) => Inline::Strike(children),
                                (_, 2) => Inline::Strong(children),
                                _ => Inline::Emphasis(children),
                            };
                            out.push(node);
                            i = close + delimiter;
                            continue;
                        }
                    }
                }
            }
            // 未闭合/不合法：把这一整个连续标记当字面量，避免流式末尾闪成错误样式。
            for _ in 0..run {
                buf.push(c);
            }
            i += run;
            continue;
        }

        buf.push(c);
        i += 1;
    }

    flush_text(&mut out, &mut buf);
    out
}

fn flush_text(out: &mut Vec<Inline>, buf: &mut String) {
    if buf.is_empty() {
        return;
    }
    let text = std::mem::take(buf);
    if let Some(Inline::Text(prev)) = out.last_mut() {
        prev.push_str(&text);
    } else {
        out.push(Inline::Text(text));
    }
}

fn count_run(chars: &[char], start: usize, value: char) -> usize {
    chars[start..].iter().take_while(|c| **c == value).count()
}

fn find_backtick_close(chars: &[char], mut i: usize, run: usize) -> Option<usize> {
    while i < chars.len() {
        if chars[i] == '`' {
            let found = count_run(chars, i, '`');
            if found == run {
                return Some(i);
            }
            i += found;
        } else {
            i += 1;
        }
    }
    None
}

fn is_ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn can_open_delimiter(chars: &[char], start: usize, len: usize, marker: char) -> bool {
    let next = start + len;
    let Some(&after) = chars.get(next) else { return false };
    if after.is_whitespace() {
        return false;
    }
    let prev = if start > 0 { Some(chars[start - 1]) } else { None };
    if marker == '_' && prev.is_some_and(is_ascii_word) {
        return false;
    }
    if marker == '*' && len == 1 {
        if let Some(prev) = prev {
            if is_ascii_word(prev) && is_ascii_word(after) {
                return false;
            }
        }
    }
    true
}

fn can_close_delimiter(chars: &[char], start: usize, len: usize, marker: char) -> Option<usize> {
    let prev = if start > 0 { chars.get(start - 1).copied() } else { None }?;
    if prev.is_whitespace() {
        return None;
    }
    let end = start + len;
    let next = chars.get(end).copied();
    if marker == '_' && next.is_some_and(is_ascii_word) {
        return None;
    }
    if marker == '*' && len == 1 {
        if let Some(next) = next {
            if is_ascii_word(prev) && is_ascii_word(next) {
                return None;
            }
        }
    }
    Some(end)
}

fn find_closing_delimiter(chars: &[char], mut i: usize, len: usize, marker: char) -> Option<usize> {
    while i < chars.len() {
        // A paired code span or complete link owns its interior; an outer emphasis
        // delimiter must not consume characters inside it.
        if chars[i] == '`' {
            let run = count_run(chars, i, '`');
            if let Some(close) = find_backtick_close(chars, i + run, run) {
                i = close + run;
                continue;
            }
            i += run;
            continue;
        }
        if chars[i] == '[' || (chars[i] == '!' && chars.get(i + 1) == Some(&'[')) {
            let open = if chars[i] == '!' { i + 1 } else { i };
            if let Some(link) = parse_link_syntax(chars, open) {
                i = link.end;
                continue;
            }
        }
        if chars[i] == marker {
            let run = count_run(chars, i, marker);
            // 连续标记必须整段恰好等于当前分隔符；更长的连续标记留给外层或按字面量。
            if run == len && can_close_delimiter(chars, i, len, marker).is_some() {
                return Some(i);
            }
            i += run;
        } else {
            i += 1;
        }
    }
    None
}

struct LinkSyntax {
    label_end: usize,
    url_start: usize,
    url_end: usize,
    end: usize,
}

fn parse_link_syntax(chars: &[char], open_bracket: usize) -> Option<LinkSyntax> {
    if chars.get(open_bracket) != Some(&'[') {
        return None;
    }
    let mut i = open_bracket + 1;
    let mut depth = 1usize;
    let scan_limit = (open_bracket + MAX_LINK_SCAN).min(chars.len());
    let mut label_end = None;
    while i < scan_limit {
        let c = chars[i];
        if c == '\n' || c == '\r' {
            return None;
        }
        if c == '[' {
            depth += 1;
        } else if c == ']' {
            depth -= 1;
            if depth == 0 {
                label_end = Some(i);
                break;
            }
        }
        i += 1;
    }
    let label_end = label_end?;
    if chars.get(label_end + 1) != Some(&'(') {
        return None;
    }
    let url_start = label_end + 2;
    let mut j = url_start;
    while j < chars.len() && j < url_start + MAX_LINK_SCAN {
        let c = chars[j];
        if c == '\n' || c == '\r' || c.is_whitespace() {
            return None;
        }
        if c == ')' {
            return Some(LinkSyntax {
                label_end,
                url_start,
                url_end: j,
                end: j + 1,
            });
        }
        j += 1;
    }
    None
}

/// 只接受带明确 http(s) scheme、非空主机、且 authority 不含用户名/密码（@）的地址。
pub fn safe_external_url(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 2048 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    let rest = if let Some(rest) = lower.strip_prefix("https://") {
        &raw[raw.len() - rest.len()..]
    } else if let Some(rest) = lower.strip_prefix("http://") {
        &raw[raw.len() - rest.len()..]
    } else {
        return false;
    };
    if rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#') {
        return false;
    }
    let authority_end = rest.find(|c| matches!(c, '/' | '?' | '#')).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') || authority.starts_with(':') || authority.ends_with(':') {
        return false;
    }
    // 拒绝反斜杠或引号/尖括号等可能被浏览器重新解释的字符。
    if raw.chars().any(|c| matches!(c, '\\' | '"' | '\'' | '<' | '>' | '`')) {
        return false;
    }
    // 拒绝空端口/畸形端口；IPv6 的 [::1] 允许，普通 host:port 要求端口是数字。
    if authority.starts_with('[') {
        if !authority.contains(']') {
            return false;
        }
    } else if let Some((host, port)) = authority.rsplit_once(':') {
        if host.is_empty() || port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return false;
        }
    }
    true
}

// ---------------------------------------------------------------------------
// Dioxus 渲染
// ---------------------------------------------------------------------------

#[cfg(feature = "ui")]
#[derive(Props, Clone, PartialEq)]
pub struct MarkdownTextProps {
    pub text: String,
}

#[cfg(feature = "ui")]
#[component]
pub fn MarkdownText(props: MarkdownTextProps) -> Element {
    let blocks = parse_blocks(&props.text);
    rsx! {
        div { class: "md", "data-markdown": "safe",
            for block in blocks {
                {render_block(block)}
            }
        }
    }
}

#[cfg(feature = "ui")]
fn render_block(block: Block) -> Element {
    match block {
        Block::Paragraph(text) => {
            let inlines = render_inlines(parse_inline(&text));
            rsx! { p { class: "md-p", {inlines} } }
        }
        Block::Heading { level, text } => {
            let inlines = render_inlines(parse_inline(&text));
            let class = format!("md-h md-h{level}");
            match level {
                1 => rsx! { h1 { class: "{class}", {inlines} } },
                2 => rsx! { h2 { class: "{class}", {inlines} } },
                3 => rsx! { h3 { class: "{class}", {inlines} } },
                4 => rsx! { h4 { class: "{class}", {inlines} } },
                5 => rsx! { h5 { class: "{class}", {inlines} } },
                _ => rsx! { h6 { class: "{class}", {inlines} } },
            }
        }
        Block::Quote(text) => {
            let inlines = render_inlines(parse_inline(&text));
            rsx! { blockquote { class: "md-quote", {inlines} } }
        }
        Block::List { ordered, items } => {
            let nodes = items
                .into_iter()
                .map(|item| {
                    let inlines = render_inlines(parse_inline(&item));
                    rsx! { li { {inlines} } }
                })
                .collect::<Vec<_>>();
            if ordered {
                rsx! { ol { class: "md-list md-list-ol", for node in nodes { {node} } } }
            } else {
                rsx! { ul { class: "md-list md-list-ul", for node in nodes { {node} } } }
            }
        }
        Block::Code { lang, text, closed } => {
            let closed_attr = if closed { "true" } else { "false" };
            rsx! {
                pre {
                    class: "md-code",
                    "data-lang": "{lang}",
                    "data-md-closed": "{closed_attr}",
                    code { class: "md-code-inner", "{text}" }
                }
            }
        }
        Block::Rule => rsx! { hr { class: "md-rule" } },
    }
}

#[cfg(feature = "ui")]
fn render_inlines(nodes: Vec<Inline>) -> Element {
    rsx! {
        for node in nodes {
            {render_inline(node)}
        }
    }
}

#[cfg(feature = "ui")]
fn render_inline(node: Inline) -> Element {
    match node {
        Inline::Text(text) => rsx! { "{text}" },
        Inline::Code(text) => rsx! { code { class: "md-inline-code", "{text}" } },
        Inline::Strong(children) => {
            let children = render_inlines(children);
            rsx! { strong { {children} } }
        }
        Inline::Emphasis(children) => {
            let children = render_inlines(children);
            rsx! { em { {children} } }
        }
        Inline::Strike(children) => {
            let children = render_inlines(children);
            rsx! { s { {children} } }
        }
        Inline::Link { href, label, external_image } => {
            let class = if external_image {
                "md-link md-external-image"
            } else {
                "md-link"
            };
            let label = render_inlines(label);
            rsx! {
                a {
                    class: "{class}",
                    href: "{href}",
                    target: "_blank",
                    rel: "noopener noreferrer",
                    {label}
                }
            }
        }
    }
}