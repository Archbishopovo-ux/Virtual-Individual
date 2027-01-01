//! 应用图标：品牌 mark 最终矢量的栅格结果（**十六进制文本** → RGBA 字节）。
//!
//! 来源：项目负责人 2026-12-22 定方向的黑红最终矢量（VI-Logo-Final.svg）→ 栅格化 64²。
//! 为什么是十六进制文本不是二进制：仓内只走文本通道，**二进制资产推不上去**；
//! tao 只收 RGBA 字节（不解 PNG），所以在下面解一次。

/// 图标边长（像素）。
pub const SIZE: u32 = 64;

/// 64×64 RGBA 的十六进制文本（无空白）。
const RGBA_HEX: &str = include_str!("../assets/vi-logo-64.hex");

/// 十六进制文本 → RGBA 字节（解不开就返回 None，调用方退回系统默认图标）。
pub fn rgba() -> Option<Vec<u8>> {
    let hex: String = RGBA_HEX.chars().filter(|c| !c.is_whitespace()).collect();
    if hex.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for pair in hex.as_bytes().chunks(2) {
        let s = std::str::from_utf8(pair).ok()?;
        out.push(u8::from_str_radix(s, 16).ok()?);
    }
    (out.len() == (SIZE * SIZE * 4) as usize).then_some(out)
}

/// Same official brand asset used by the tray and all desktop surfaces.
pub fn window_icon() -> dioxus_desktop::tao::window::Icon {
    dioxus_desktop::tao::window::Icon::from_rgba(rgba().expect("VI logo bytes"), SIZE, SIZE).expect("VI logo dimensions")
}
