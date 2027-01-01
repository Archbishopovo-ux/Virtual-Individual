//! VI 托盘右键自绘菜单的**独立弹层窗口**（feature `desktop`）。
//!
//! 口径（#291 评论 8027791867 / 合同 8025464051）：
//! - Windows 不再给 tray-icon 绑定原生 `hpopupmenu`（`tray.rs` 不 `.with_menu`，refresh 也不挂）；
//! - 右键 **Up** 带物理坐标 → `ShellEvent::TrayMenuOpen` → 主线程命令泵 → 本模块的独立无框弹层；
//! - 同进程单实例窗口：启动首帧后离屏建一次并隐藏；每次右键只更新模型、移定位、显示并聚焦，
//!   **不新建第二个窗口**；不进任务栏、不点亮点亮主窗/小球；
//! - 菜单行全部来自 `crate::tray::popup_rows(status)`（`tray_menu(status)` 单一事实源）；
//! - 退出仍由 `ShellEvent::TrayMenuClick("vi.quit")` → `DesktopCommand::Quit` → 原 `quit()` 退出链；
//! - 原生 foreground 由 launch-root 核验；Esc 由弹层根组件键盘处理；
//! - 失败（建窗 panic 等）由 `shell.rs` 统一回退原生菜单并标未通过；本模块不自行回退。
//!
//! 非 Windows 平台保持既有原生菜单路径，本模块不参与。

use std::cell::RefCell;
use std::path::PathBuf;

use dioxus::prelude::*;
use dioxus_desktop::tao::dpi::{PhysicalPosition, PhysicalSize};
use dioxus_desktop::{
    Config, DesktopContext, LogicalSize, WindowBuilder, WindowCloseBehaviour,
};

use crate::shell::{enqueue, ShellEvent};
// Native focus events and foreground are reconciled by the launch-root handler in shell.rs.
use crate::tray::popup_model::{MenuRow, MenuView, Placement, Rect, RowKind};

/// 初始离屏坐标（隐藏预建窗；避免首帧在屏上闪一下白框）。
pub const POPUP_OFFSCREEN_X: i32 = -32000;
pub const POPUP_OFFSCREEN_Y: i32 = -32000;

/// Dioxus 自定义 index 必须含 `</head>` 与 `</body>`（否则 dioxus-desktop 拼装时 panic）。
const POPUP_INDEX: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>VI 托盘菜单</title></head>
<body><div id="main"></div></body>
</html>"#;

/// 弹层样式文件在同一模块目录；`include_str!` 随 crate 编译进二进制，无外置资源。
const POPUP_HEAD: &str = concat!("<style>", include_str!("popup.css"), "</style>");

const FOCUS_FIRST_JS: &str = r#"(function(){requestAnimationFrame(function(){var m=document.getElementById('vi-tray-menu');if(!m)return;var it=m.querySelectorAll('button.vi-tray-item:not(:disabled)');if(it.length)it[0].focus();});})()"#;
const FOCUS_LAST_JS: &str = r#"(function(){requestAnimationFrame(function(){var m=document.getElementById('vi-tray-menu');if(!m)return;var it=m.querySelectorAll('button.vi-tray-item:not(:disabled)');if(it.length)it[it.length-1].focus();});})()"#;
const FOCUS_NEXT_JS: &str = r#"(function(){var m=document.getElementById('vi-tray-menu');if(!m)return;var it=m.querySelectorAll('button.vi-tray-item:not(:disabled)');if(!it.length)return;var i=Array.prototype.indexOf.call(it,document.activeElement);it[i<0?0:(i+1)%it.length].focus();})()"#;
const FOCUS_PREV_JS: &str = r#"(function(){var m=document.getElementById('vi-tray-menu');if(!m)return;var it=m.querySelectorAll('button.vi-tray-item:not(:disabled)');if(!it.length)return;var i=Array.prototype.indexOf.call(it,document.activeElement);it[i<=0?it.length-1:i-1].focus();})()"#;


thread_local! {
    /// 弹层根组件登记的 Signal：主线程命令泵在重复右键/World 状态变化时直接写新快照。
    static POPUP_SIGNAL: RefCell<Option<Signal<MenuView>>> = RefCell::new(None);
    /// 首帧还没登记 Signal 前的最近快照（建窗/首次右键竞态时用它初始化根组件）。
    static LATEST_VIEW: RefCell<Option<MenuView>> = RefCell::new(None);
}

/// 弹层根组件 props：初始快照（首次右键或启动预建时传入）。
#[derive(Props, Clone, PartialEq)]
pub struct TrayPopupProps {
    pub initial: MenuView,
}

/// 清掉旧窗口的 Signal 登记（窗口销毁/重建前调用，避免向已卸载作用域写 Signal）。
pub fn clear_signal() {
    POPUP_SIGNAL.with(|cell| *cell.borrow_mut() = None);
    LATEST_VIEW.with(|cell| *cell.borrow_mut() = None);
}

/// 主线程更新菜单快照：有已挂载的根组件 Signal 就写它，否则写 LATEST 供首次挂载读取。
/// 返回是否已有已登记的 Signal。
pub fn push_view(view: MenuView) -> bool {
    let had_signal = POPUP_SIGNAL.with(|cell| {
        if let Some(mut signal) = *cell.borrow() {
            signal.set(view.clone());
            true
        } else {
            false
        }
    });
    LATEST_VIEW.with(|cell| *cell.borrow_mut() = Some(view));
    had_signal
}

/// 弹层 WebView2 独立数据目录（可由 `VI_BASE_TRAY_MENU_DATA_DIR` 覆盖；仅用于隔离 profile）。
pub fn popup_data_dir() -> PathBuf { crate::instance_root().join("seen-popup-webview2") }

/// 独立无框菜单窗的 Dioxus Desktop 配置。
///
/// - 离屏、无边框、透明、置顶、不进任务栏、不可缩放、禁用 WebView 右键菜单；
/// - 独立 WebView2 数据目录，避免第三套 WebView 共用 profile 卡住；
/// - 由 launch-root 原生 foreground 核验决定是否失焦关闭；
/// - 关闭行为 `CloseWindow`：关掉弹层绝不退进程（真退出仍只走托盘「退出 VI」）。
pub fn window_config(view: &MenuView) -> Config {
    let (width_dip, height_dip) = view.size_dip();
    let mut builder = WindowBuilder::new()
        .with_title("VI 托盘菜单")
        .with_inner_size(LogicalSize::new(width_dip, height_dip))
        .with_position(PhysicalPosition::new(POPUP_OFFSCREEN_X, POPUP_OFFSCREEN_Y))
        .with_window_icon(Some(crate::icon::window_icon()))
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_resizable(false)
        .with_visible(false)
        .with_focused(false);
    #[cfg(target_os = "windows")]
    {
        use dioxus_desktop::tao::platform::windows::WindowBuilderExtWindows;
        builder = builder
            .with_skip_taskbar(true)
            // 透明 WebView2 窗：去掉重定向表面，避免透明区域被白底覆盖（同主窗/小球）。
            .with_no_redirection_bitmap(true);
    }
    Config::new()
        .with_window(builder)
        .with_data_directory(popup_data_dir())
        .with_custom_index(POPUP_INDEX.to_string())
        .with_custom_head(POPUP_HEAD.to_string())
        .with_disable_context_menu(true)
        .with_background_color((0, 0, 0, 0))
        .with_close_behaviour(WindowCloseBehaviour::CloseWindow)
}

/// 应用物理像素落点/尺寸并显示聚焦弹层（复用同一个窗口）。
/// Correct the real Windows frameless client size after WebView creation.
#[cfg(target_os = "windows")]
pub(crate) fn fit_client_physical(ctx: &DesktopContext, tw: i32, th: i32) -> bool {
    use dioxus_desktop::tao::platform::windows::WindowExtWindows;
    #[repr(C)]
    struct WinRect { left: i32, top: i32, right: i32, bottom: i32 }
    #[link(name = "user32")]
    extern "system" {
        fn GetWindowRect(hwnd: isize, rect: *mut WinRect) -> i32;
        fn GetClientRect(hwnd: isize, rect: *mut WinRect) -> i32;
        fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }
    let hwnd = ctx.window.hwnd();
    let mut outer = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
    let mut client = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: ctx is our own already-created window; read rects and resize only it.
    unsafe {
        if tw < 1 || th < 1 || GetWindowRect(hwnd, &mut outer) == 0 || GetClientRect(hwnd, &mut client) == 0 { return false; }
        let cw = client.right - client.left; let ch = client.bottom - client.top;
        if cw == tw && ch == th { return true; }
        let w = tw + (outer.right - outer.left) - cw;
        let h = th + (outer.bottom - outer.top) - ch;
        w > 0 && h > 0 && SetWindowPos(hwnd, 0, 0, 0, w, h, 0x0016) != 0
    }
}

pub fn show(ctx: &DesktopContext, view: &MenuView, placement: Placement) {
    push_view(view.clone());
    #[cfg(target_os = "windows")]
    if !fit_client_physical(ctx, placement.width.max(1), placement.height.max(1)) {
        ctx.window.set_inner_size(PhysicalSize::new(placement.width.max(1) as u32, placement.height.max(1) as u32));
    }
    #[cfg(not(target_os = "windows"))]
    ctx.window.set_inner_size(PhysicalSize::new(placement.width.max(1) as u32, placement.height.max(1) as u32));
    ctx.window.set_outer_position(PhysicalPosition::new(placement.x, placement.y));
    ctx.window.set_visible(true);
    #[cfg(target_os = "windows")]
    {
        // The popup draws its own rounded border; remove only the redundant Win32 frame.
        let _ = crate::ball::strip_native_frame(ctx);
        let _ = fit_client_physical(ctx, placement.width.max(1), placement.height.max(1));
    }
    ctx.window.set_focus();
}

/// 隐藏弹层窗口（不销毁 WebView，下次右键复用）。
pub fn hide(ctx: &DesktopContext) {
    ctx.window.set_visible(false);
}

/// Read the real foreground root, not a delayed WebView blur event.
#[cfg(windows)]
pub fn foreground_is_popup(ctx: &DesktopContext) -> bool {
    use dioxus_desktop::tao::platform::windows::WindowExtWindows;
    #[link(name="user32")]
    extern "system" { fn GetForegroundWindow() -> isize; fn GetAncestor(hwnd:isize,flags:u32)->isize; }
    unsafe { let fg=GetForegroundWindow(); fg!=0 && GetAncestor(fg,2)==ctx.window.hwnd() }
}

/// The visible taskbar's actual rect, only when the supplied tray point hits a shell taskbar.
#[cfg(windows)]
pub fn visible_taskbar_at(p: crate::tray::popup_model::Point) -> Option<Rect> {
    #[repr(C)] struct P {x:i32,y:i32}
    #[repr(C)] struct R {left:i32,top:i32,right:i32,bottom:i32}
    #[link(name="user32")]
    extern "system" {
        fn WindowFromPoint(p:P)->isize; fn GetAncestor(hwnd:isize,flags:u32)->isize;
        fn GetClassNameW(hwnd:isize,name:*mut u16,max:i32)->i32;
        fn GetWindowRect(hwnd:isize,rect:*mut R)->i32;
    }
    unsafe {
        let root=GetAncestor(WindowFromPoint(P{x:p.x,y:p.y}),2);
        if root==0 {return None;}
        let mut name=[0u16;64];let n=GetClassNameW(root,name.as_mut_ptr(),64);
        if n<=0 || !matches!(String::from_utf16_lossy(&name[..n as usize]).as_str(),"Shell_TrayWnd"|"Shell_SecondaryTrayWnd") {return None;}
        let mut rect=R{left:0,top:0,right:0,bottom:0};
        if GetWindowRect(root,&mut rect)==0 {return None;}
        let rect=Rect::new(rect.left,rect.top,rect.right,rect.bottom);
        rect.contains(p.x,p.y).then_some(rect)
    }
}

/// 托盘所在屏的 **work area**（物理像素）与 DPI 缩放（96 DPI = 1.0）。
///
/// Windows：`MonitorFromPoint` 取光标/托盘所在显示器，`GetMonitorInfoW` 的 `rcWork`
/// 自动含上下左右任务栏与负坐标多屏布局；`GetDpiForMonitor(MDT_EFFECTIVE_DPI)` 得缩放。
/// 非 Windows：返回 `None`（既有原生菜单路径不使用自绘弹层）。
#[cfg(target_os = "windows")]
pub fn work_area_at(x: i32, y: i32) -> Option<(Rect, Rect, f64)> {
    #[repr(C)]
    struct WinPoint {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    struct WinRect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: WinRect,
        rc_work: WinRect,
        dw_flags: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromPoint(pt: WinPoint, flags: u32) -> *mut core::ffi::c_void;
        fn GetMonitorInfoW(monitor: *mut core::ffi::c_void, info: *mut MonitorInfo) -> i32;
    }
    #[link(name = "shcore")]
    extern "system" {
        fn GetDpiForMonitor(
            monitor: *mut core::ffi::c_void,
            dpi_type: u32,
            dpi_x: *mut u32,
            dpi_y: *mut u32,
        ) -> i32;
    }
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const MDT_EFFECTIVE_DPI: u32 = 0;
    unsafe {
        let monitor = MonitorFromPoint(WinPoint { x, y }, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return None;
        }
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: WinRect { left: 0, top: 0, right: 0, bottom: 0 },
            rc_work: WinRect { left: 0, top: 0, right: 0, bottom: 0 },
            dw_flags: 0,
        };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        let scale = if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) == 0
            && dpi_x > 0
        {
            dpi_x as f64 / 96.0
        } else {
            1.0
        };
        Some((
            Rect::new(
                info.rc_work.left,
                info.rc_work.top,
                info.rc_work.right,
                info.rc_work.bottom,
            ),
            Rect::new(info.rc_monitor.left, info.rc_monitor.top, info.rc_monitor.right, info.rc_monitor.bottom),
            scale,
        ))
    }
}

#[cfg(not(target_os = "windows"))]
pub fn work_area_at(_x: i32, _y: i32) -> Option<(Rect, Rect, f64)> {
    None
}

/// 弹层根组件：只渲染 `tray_menu` 喂来的行、处理键盘/点击；不碰 CorePort、对话、账户或私域。
#[component]
pub fn TrayPopupRoot(props: TrayPopupProps) -> Element {
    let ctx = dioxus_desktop::use_window();
    let initial = props.initial.clone();
    let view = use_signal(move || {
        LATEST_VIEW
            .with(|cell| cell.borrow().clone())
            .unwrap_or(initial)
    });

    // 首帧挂载：登记 Signal（供主线程后续更新）、立刻隐藏离屏预建窗。
    use_hook({
        let ctx = ctx.clone();
        move || {
            POPUP_SIGNAL.with(|cell| *cell.borrow_mut() = Some(view));
            let snapshot = view.peek().clone();
            if snapshot.opening == 0 { ctx.window.set_visible(false); }
            crate::startup_log(
                "tray.menu.render",
                &format!(
                    "theme={} rows={} generation={}",
                    snapshot.theme.as_str(),
                    snapshot.rows.len(),
                    snapshot.generation
                ),
            );
        }
    });

    // Reset keyboard focus only when opened, never when model rows refresh or while prebuilding.
    let last_opening = use_hook(|| std::rc::Rc::new(std::cell::Cell::new(0)));
    use_effect(move || {
        let opening = view.read().opening;
        if opening != 0 && last_opening.replace(opening) != opening {
            let _ = document::eval(FOCUS_FIRST_JS);
        }
    });

    let snapshot = view.read().clone();
    let theme = snapshot.theme.as_str();

    let on_key = move |e: KeyboardEvent| match e.key() {
        Key::Escape => {
            e.prevent_default();
            enqueue(ShellEvent::TrayMenuDismiss);
        }
        Key::ArrowDown => {
            e.prevent_default();
            let _ = document::eval(FOCUS_NEXT_JS);
        }
        Key::ArrowUp => {
            e.prevent_default();
            let _ = document::eval(FOCUS_PREV_JS);
        }
        Key::Home => {
            e.prevent_default();
            let _ = document::eval(FOCUS_FIRST_JS);
        }
        Key::End => {
            e.prevent_default();
            let _ = document::eval(FOCUS_LAST_JS);
        }
        Key::Tab => {
            e.prevent_default();
            let js = if e.modifiers().shift() { FOCUS_PREV_JS } else { FOCUS_NEXT_JS };
            let _ = document::eval(js);
        }
        _ => {}
    };

    let rows: Vec<MenuRow> = snapshot.rows.clone();
    rsx! {
        div {
            id: "vi-tray-menu",
            class: "vi-tray-menu",
            role: "menu",
            aria_label: "VI 托盘菜单",
            "data-theme": "{theme}",
            tabindex: "-1",
            onkeydown: on_key,
            for (idx, row) in rows.iter().enumerate() {
                if row.kind == RowKind::Separator {
                    div { key: "{idx}", class: "vi-tray-sep", role: "separator" }
                } else if let Some(action_id) = row.action_id.clone() {
                    button {
                        key: "{idx}",
                        id: "vi-tray-item-{idx}",
                        class: "vi-tray-item",
                        r#type: "button",
                        role: "menuitem",
                        disabled: !row.enabled,
                        "data-action": "{action_id}",
                        "data-danger": if action_id == "vi.quit" { "true" } else { "false" },
                        onclick: {
                            let click_id = action_id.clone();
                            move |_| {
                                enqueue(ShellEvent::TrayMenuClick { action_id: click_id.clone() });
                            }
                        },
                        "{row.label}"
                    }
                } else {
                    div {
                        key: "{idx}",
                        id: "vi-tray-item-{idx}",
                        class: "vi-tray-item vi-tray-status",
                        role: "menuitem",
                        aria_disabled: "true",
                        tabindex: "-1",
                        "{row.label}"
                    }
                }
            }
        }
    }
}