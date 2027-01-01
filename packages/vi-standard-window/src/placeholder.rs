//! 输入区的占位提示。
//!
//! **纯逻辑**（不依赖 Dioxus）→ 逻辑层与门禁都能直接测。
//! 原稿里占位提示是一层独立元素（`.composer-placeholder`），中文逐字、结尾省略号成段，
//! 聚焦时逐字浮起；这里只负责**分段**，动效在 CSS 里。

/// 标准浅色竖窗输入区的占位提示（照原稿：一句「我一直在...」）。
pub const PLACEHOLDER: &str = "我一直在...";

/// Sirius 现役竖窗输入区的占位提示（R27 `vi-window.html` 原文，中文六点省略号）。
pub const SIRIUS_PLACEHOLDER: &str = "和 VI 说点什么……";

/// 占位提示的分段：中文逐字，结尾的省略号算一段（照原稿 `.composer-placeholder` 的五个 `.lc`）。
pub fn placeholder_segments(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(pos) = rest.find("...") {
        for ch in rest[..pos].chars() {
            out.push(ch.to_string());
        }
        out.push("...".to_string());
        rest = &rest[pos + 3..];
    }
    for ch in rest.chars() {
        out.push(ch.to_string());
    }
    out
}
