//! VI Base · 桌面壳的**小球（岛）**（feature `desktop`）。
//!
//! 形态照现役 Electron 壳（`packages/vi-seen-desktop/island/island-main.mjs`、`island/island.css`）：
//! - **同进程第二个 webview**：72×96 DIP 的 frameless 透明浮窗，球 44×44，top 8；
//! - **不进任务栏**、**置顶**；初始不显示（竖窗在前）；
//! - **单击＝轻碰**（陷一下＋暖一下；**不开口、不弹字、不出声**）；
//! - 标准球：单击轻碰 + 三击呼唤（第 5 步第一段局部动效 + 顶爆方案 A），关闭旧 5 连点飞走以免打断呼唤或锁右键；
//! - Sirius 球：2.6 秒内 5 连点 → 飞走（判定在纯逻辑层的 `BallTaps`，行为不变）；
//! - **右键 → 单项自绘菜单「打开 Sirius」**（回纯逻辑层：`ReopenSource::BallMenu`）；
//! - 竖窗收起回球有 **180ms 交接**（`HANDOFF_MS`，在 `crate::shell` 里做）。
//!
//! 隔离纪律（照现役 `island/island-preload.cjs`）：**球够不到对话 API** ——
//! 小球只拿自己的 `DesktopService`，不共享 CorePort。
//!
//! 已知差异（评估稿 R2）：tao 0.30 **没有** `focusable:false` 的等价物 →
//! Windows 上点小球会抢焦点（真机 **NOT-RUN**）。

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Instant;

use dioxus::prelude::*;
use dioxus_desktop::{Config, LogicalPosition, LogicalSize, WindowBuilder};

use vi_standard_window::ball_logic::{BallDragState, BallGesture, BallPointerKind, StandardSummonTaps, BALL_WINDOW_HEIGHT, BALL_WINDOW_WIDTH};

/// 小球右键菜单里那一项的 id（**打开 Sirius**）。
pub const BALL_OPEN_ITEM_ID: &str = "vi.ball.open-window";

/// 小球的页面骨架。
///
/// **必须含 `</head>` 与 `</body>`** —— Dioxus Desktop 的 index 拼装找不到这两个标签会直接 panic
/// （`dioxus-desktop-0.6.3/src/protocol.rs:152,159`）。
/// 拖拽捕获与手势桥都在页面内联脚本的 `window` 捕获监听中完成：
/// 1427 真机 trace 证明异步 `evaluate_script` 捕获从未生效；Stage16 1455 trace 进一步证明 Stage14 同步
/// `setPointerCapture` 已全程捕获成功、所有 move/up 也到达 `window` 捕获监听（target 恒为 `vi-ball`），
/// 但经 Dioxus DOM 冒泡 + 同步 XHR 的 `onpointermove`/`onpointerup` 链在首步移窗后不再推动窗口且漏计松手。
/// 因此同步捕获成功后直接把 `screenX/screenY` 事件交给桥队列经原生通道送 Rust 主线程处理；
/// 捕获不可用则 `stopPropagation` fail closed；右键与非主指针不碰，视觉样式/类名/属性一律不改。
/// 捕获不可用则 `stopPropagation` fail closed；右键与非主指针不碰，视觉样式/类名/属性一律不改。
const BALL_INDEX: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>Seen 岛</title></head>
<body><div id="main"></div>
<script>
(function(){
  var activePid = null;
  window.__viBallQueue = window.__viBallQueue || [];
  function push(m){
    if (window.__viBallSink) {
      try { window.__viBallSink.send(m); return; } catch (err) {}
    }
    window.__viBallQueue.push(m);
  }
  window.__viBallFlush = function(){
    var s = window.__viBallSink;
    if (!s) return;
    var q = window.__viBallQueue.slice();
    window.__viBallQueue.length = 0;
    for (var i = 0; i < q.length; i++) { try { s.send(q[i]); } catch (err) {} }
  };
  window.addEventListener('pointerdown', function(e){
    var t = e.target;
    var b = t && t.closest ? t.closest('#vi-ball') : null;
    if (!b || !e.isPrimary || e.button !== 0) return;
    var ok = false;
    try {
      b.setPointerCapture(e.pointerId);
      ok = b.hasPointerCapture(e.pointerId);
    } catch (err) { ok = false; }
    if (!ok) {
      try { b.releasePointerCapture(e.pointerId); } catch (err) {}
      if (activePid !== null) {
        push({k:'c', i:activePid, x:e.screenX, y:e.screenY, p:!!e.isPrimary, b:e.button, btns:e.buttons});
        activePid = null;
      }
      e.stopPropagation();
      return;
    }
    activePid = e.pointerId;
    push({k:'d', i:e.pointerId, x:e.screenX, y:e.screenY, p:!!e.isPrimary, b:e.button, btns:e.buttons});
  }, true);
  window.addEventListener('pointermove', function(e){
    if (activePid === null || e.pointerId !== activePid) return;
    push({k:'m', i:e.pointerId, x:e.screenX, y:e.screenY, p:!!e.isPrimary, b:e.button, btns:e.buttons});
  }, true);
  window.addEventListener('pointerup', function(e){
    if (activePid === null || e.pointerId !== activePid) return;
    activePid = null;
    push({k:'u', i:e.pointerId, x:e.screenX, y:e.screenY, p:!!e.isPrimary, b:e.button, btns:e.buttons});
  }, true);
  function dropGesture(e){
    if (activePid === null || e.pointerId !== activePid) return;
    activePid = null;
    push({k:'c', i:e.pointerId, x:e.screenX, y:e.screenY, p:!!e.isPrimary, b:e.button, btns:e.buttons});
  }
  window.addEventListener('pointercancel', dropGesture, true);
  window.addEventListener('lostpointercapture', dropGesture, true);
})();
</script>
</body>
</html>"#;

/// 标准球独立样式与局部动效脚本（从定稿 HTML 精确提取；Sirius 不加载）。
const STANDARD_BALL_CSS: &str = include_str!("standard-ball.css");
const STANDARD_BALL_JS: &str = include_str!("standard-ball.js");

fn standard_ball_head() -> String {
    format!("<style>{STANDARD_BALL_CSS}</style><script>{STANDARD_BALL_JS}</script>")
}

/// 原生手势桥 Rust↔JS 长连接（Dioxus `eval` 通道，底层为 `window.ipc.postMessage` 非阻塞原生 IPC）：
/// 绑定当前 `dioxus` 通道并排空内联脚本在桥就绪前排队的早期事件；随后挂起等待，由 Rust `eval.recv()` 收消息。
const BALL_BRIDGE_EVAL_JS: &str = r#"
window.__viBallSink = dioxus;
if (typeof window.__viBallFlush === 'function') window.__viBallFlush();
await dioxus.recv();
"#;

const BALL_TAP_JS: &str = r#"(function(){var b=document.getElementById('vi-ball');if(!b)return;b.classList.remove('vi-tap');void b.offsetWidth;b.classList.add('vi-tap');setTimeout(function(){b.classList.remove('vi-tap');},190);})()"#;
pub const BALL_LEAVE_JS: &str = r#"(function(){var b=document.getElementById('vi-ball');if(b)b.classList.add('vi-leave');})()"#;
const BALL_SUMMON_JS: &str = r#"(function(){if(window.__viStandardBall)window.__viStandardBall.triggerSummon();})()"#;
pub const BALL_ENTER_JS: &str = r#"(function(){var b=document.getElementById('vi-ball');if(!b)return;b.classList.remove('vi-leave');if(window.__viStandardBall)window.__viStandardBall.enter();})()"#;

/// 小球窗的配置（72×96 DIP、frameless、透明、置顶、不进任务栏、初始不显示）。
///
/// `position` 是左上角（DIP）；锚点算法在纯逻辑层（`ball_anchor_x`）。
pub fn window_config(position: (i32, i32)) -> Config {
    let mut builder = WindowBuilder::new()
        .with_title("Seen 岛")
        .with_inner_size(LogicalSize::new(BALL_WINDOW_WIDTH, BALL_WINDOW_HEIGHT))
        .with_window_icon(Some(crate::icon::window_icon()))
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_resizable(false)
        // 初始不显示：竖窗在前（现役：球只在竖窗收起时上场）。
        .with_visible(false)
        .with_position(LogicalPosition::new(position.0, position.1));
    // 不进任务栏（Windows 扩展 trait；tao 0.30.8 `platform/windows.rs:298`）。
    #[cfg(target_os = "windows")]
    {
        use dioxus_desktop::tao::platform::windows::WindowBuilderExtWindows;
        builder = builder
            .with_skip_taskbar(true)
            // WebView2 透明窗：去掉重定向表面，避免透明区域被白底方块覆盖。
            .with_no_redirection_bitmap(true);
    }
    Config::new()
        .with_window(builder)
        // 小球是第二个 WebView；给独立 WebView2 数据目录，避免与主窗共用默认
        // user-data-folder 时第二套 WebView2 环境创建失败/卡住（主窗先可见再建球）。
        .with_data_directory(ball_data_dir())
        .with_custom_index(BALL_INDEX.to_string())
        .with_custom_head(standard_ball_head())
        // WebView 自带的右键菜单关掉 → 右键只出我们的原生菜单。
        .with_disable_context_menu(true)
        .with_background_color((0, 0, 0, 0))
}

/// Windows 10 composes a thin native frame/shadow when Tao retains WS_CAPTION.
/// Limit the frameless correction to the application's own island HWND; do not alter system DWM settings.
#[cfg(target_os = "windows")]
pub(crate) fn strip_native_frame(ctx: &dioxus_desktop::DesktopContext) -> bool {
    use dioxus_desktop::tao::platform::windows::WindowExtWindows;
    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
        fn SetWindowLongW(hwnd: isize, index: i32, value: i32) -> i32;
        fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }
    const GWL_STYLE: i32 = -16;
    const FRAME_FLAGS: i32 = 0x00CF0000; // caption, thickframe, sysmenu, minimize/maximize boxes
    const WS_POPUP: i32 = i32::MIN;
    let hwnd = ctx.window.hwnd();
    // SAFETY: hwnd belongs to this already-created owned popup; preserve all unrelated flags, do not move or activate it.
    unsafe {
        let old = GetWindowLongW(hwnd, GWL_STYLE);
        let new = (old & !FRAME_FLAGS) | WS_POPUP;
        if old != new {
            SetWindowLongW(hwnd, GWL_STYLE, new);
            if GetWindowLongW(hwnd, GWL_STYLE) != new || SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0037) == 0 {
                return false;
            }
        }
    }
    true
}

#[cfg(target_os = "windows")]
pub(crate) fn reconcile_native_frame(ctx: &dioxus_desktop::DesktopContext) -> bool {
    if !strip_native_frame(ctx) { return false; }
    let scale = ctx.window.scale_factor();
    crate::tray::popup::fit_client_physical(ctx, (BALL_WINDOW_WIDTH * scale).round() as i32, (BALL_WINDOW_HEIGHT * scale).round() as i32)
}
/// Shared native floating-object frame correction for the explicitly gated State B development window.
#[cfg(all(target_os = "windows", feature = "visual-dev"))]
pub fn reconcile_visual_preview_frame(ctx: &dioxus_desktop::DesktopContext, width: f64, height: f64) -> bool {
    if !strip_native_frame(ctx) { return false; }
    let scale = ctx.window.scale_factor();
    crate::tray::popup::fit_client_physical(ctx, (width * scale).round() as i32, (height * scale).round() as i32)
}
pub fn ball_data_dir() -> std::path::PathBuf { crate::instance_root().join("seen-ball-webview2") }

/// 小球的根组件（**只做小球这一件**：轻碰／飞走／右键菜单）。
///
/// 手势判定在纯逻辑层（`BallTaps`）；这里只把判定结果翻译成页面上的一下动画。
#[component]
pub fn BallRoot() -> Element {
    let ctx = dioxus_desktop::use_window();
    // 拖拽/轻碰/连点飞走/away 输入保护共用一份纯逻辑状态机。
    let gesture_state = use_hook(|| Rc::new(RefCell::new(BallDragState::new())));
    // 仅标准球关闭旧 5 连点飞走（默认 disable_away=false，Sirius 不变）。
    let gs_mode = gesture_state.clone();
    let summon_taps = use_hook(move || {
        gs_mode.borrow_mut().set_disable_away(true);
        Rc::new(RefCell::new(StandardSummonTaps::new()))
    });

    // 菜单事件（muda 的全局槽位**让给 Dioxus**，这里接 —— 评估稿 §4.6）。
    // 竖窗被硬关掉时，球这一份还在 → 托盘菜单照样能用。
    dioxus_desktop::use_tray_menu_event_handler(|event| {
        crate::shell::dispatch_menu_id(event.id().0.as_str());
    });
    // 小球右键菜单由 `muda::ContextMenu` 弹出，触发的是 `MudaMenuEvent`（不是 TrayMenuEvent）；
    // 不注册这个 hook，菜单项「打开 Sirius」点了也不会落到 `dispatch_menu_id`。
    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    dioxus_desktop::use_muda_event_handler(|event| {
        crate::shell::dispatch_menu_id(event.id().0.as_str());
    });

    // 命令泵（竖窗没了也能接托盘／第二实例的命令）：**只起一次**。
    use_hook({
        let ctx = ctx.clone();
        move || {
            crate::shell::spawn_command_pump(ctx.clone());
            crate::startup_log(
                "ball.render",
                &format!(
                    "visible={} minimized={} focused={}",
                    ctx.window.is_visible(),
                    ctx.window.is_minimized(),
                    ctx.window.is_focused()
                ),
            );
        }
    });

    // **初始不显示**：Dioxus 在 webview 初始化时按「第一个窗的可见性」把新窗点亮
    // （`dioxus-desktop-0.6.3/src/app.rs:285-299`）→ 这里按回来：
    // 球只在竖窗收起时上场（现役口径）。
    use_hook({
        let ctx = ctx.clone();
        move || {
            ctx.window.set_visible(false);
            #[cfg(target_os = "windows")]
            {
                let _ = reconcile_native_frame(&ctx);
            }
        }
    });

    // Dioxus/Tao may show the remaining island itself after the main window is hard-closed.
    // It can restore the cached native style; on the UI thread recheck only a visible island.
    #[cfg(target_os = "windows")]
    use_future({
        let ctx = ctx.clone();
        move || {
            let ctx = ctx.clone();
            async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    if ctx.window.is_visible() {
                        let _ = reconcile_native_frame(&ctx);
                    }
                }
            }
        }
    });
    // 原生手势桥：页面 window 捕获脚本在同步捕获成功后，把已捕获指针的 down/move/up/cancel 经
    // window.ipc（Dioxus eval 通道）非阻塞 FIFO 送入本主线程异步任务，避免 Stage14 DOM 冒泡 + 同步 XHR
    // 链在 Sirius 首步移窗后不再推动窗口、以及连点松手漏达导致 5 连点不进 away 的问题。
    use_future({
        let ctx = ctx.clone();
        let gs = gesture_state.clone();
        let st = summon_taps.clone();
        move || {
            let ctx = ctx.clone();
            let gs = gs.clone();
            let st = st.clone();
            async move {
                let mut eval = dioxus::document::eval(BALL_BRIDGE_EVAL_JS);
                while let Ok(msg) = eval.recv::<serde_json::Value>().await {
                    apply_ball_bridge_event(&ctx, &gs, &st, &msg);
                }
            }
        }
    });
    let gs_menu = gesture_state.clone();
    let on_menu = ctx.clone();

    rsx! {
        div {
            id: "ball-stage",
            class: "standard-stage",
            div {
            id: "vi-ball",
            class: "vi-ball",
            "data-piece": "ball",
            "data-touch": "1",
            oncontextmenu: move |evt: MouseEvent| {
                // 阻止 WebView 默认菜单；仅当不在 away 保护窗（含 1s 回程）时弹自绘菜单。
                evt.prevent_default();
                let allowed = gs_menu.borrow().context_menu_allowed(now_ms());
                if allowed {
                    open_ball_menu(&on_menu);
                }
            },
            div { class: "standard-ball-host", id: "vi-standard-ball" }
            }
        }
    }
}

/// 把页面原生桥送来的一条指针消息交给纯 `bridge_event`，再把结果落到本窗口位置与既有视觉脚本。
fn apply_ball_bridge_event(
    ctx: &dioxus_desktop::DesktopContext,
    gesture_state: &Rc<RefCell<BallDragState>>,
    summon_taps: &Rc<RefCell<StandardSummonTaps>>,
    msg: &serde_json::Value,
) {
    let Some(kind) = (match msg.get("k").and_then(|v| v.as_str()) {
        Some("d") => Some(BallPointerKind::Down),
        Some("m") => Some(BallPointerKind::Move),
        Some("u") => Some(BallPointerKind::Up),
        Some("c") => Some(BallPointerKind::Cancel),
        _ => None,
    }) else { return; };
    let pid = msg.get("i").and_then(|v| v.as_i64()).unwrap_or(-1) as i32;
    let sx = msg.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let sy = msg.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if !sx.is_finite() || !sy.is_finite() {
        return;
    }
    let is_primary = msg.get("p").and_then(|v| v.as_bool()).unwrap_or(false);
    let button = msg.get("b").and_then(|v| v.as_i64()).unwrap_or(-1) as i16;
    let buttons = msg.get("btns").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
    let (ox, oy, scale) = if kind == BallPointerKind::Down {
        let (ox, oy) = ctx.window.outer_position().map(|p| (p.x, p.y)).unwrap_or((0, 0));
        (ox, oy, ctx.window.scale_factor())
    } else {
        (0, 0, 1.0)
    };
    let (target, gesture) = gesture_state.borrow_mut().bridge_event(
        kind, pid, sx, sy, is_primary, button, buttons, ox, oy, scale, now_ms(),
    );
    if let Some((x, y)) = target {
        ctx.window.set_outer_position(dioxus_desktop::tao::dpi::PhysicalPosition::new(x, y));
    }
    match gesture {
        // Sirius 原路径逐字保留：轻碰 data-ack、5 连点飞走 data-away。

        // 标准球：只有桥判定为非拖拽完成的真实 Tap 才进三击计数；前两击轻碰、第三击呼唤。
        // 标准球 disable_away=true，不会再收到 Away，右键/后续拖动不被 away 保护窗阻塞。
        Some(BallGesture::Tap) => {
            if summon_taps.borrow_mut().tap(now_ms()) {
                let _ = ctx.webview.evaluate_script(BALL_SUMMON_JS);
            } else {
                let _ = ctx.webview.evaluate_script(BALL_TAP_JS);
            }
        }
        _ => {}
    }

    // 极窄 env-gated 诊断（设计复核-REVIEW 允许；仅设了 VI_BASE_STARTUP_LOG 时写摘要，逐 move 明细需另开 TRACE）。
    if kind == BallPointerKind::Down {
        crate::startup_log("ball.gesture", &format!("down pid={pid} sx={sx:.1} sy={sy:.1} origin={ox},{oy} scale={scale}"));
    } else if kind != BallPointerKind::Move {
        let pos = ctx.window.outer_position().map(|p| (p.x, p.y)).unwrap_or((0, 0));
        crate::startup_log("ball.gesture", &format!("end kind={kind:?} sx={sx:.1} sy={sy:.1} gesture={gesture:?} pos={pos:?}"));
    } else if std::env::var_os("VI_BASE_BALL_GESTURE_TRACE").is_some() {
        let pos = ctx.window.outer_position().map(|p| (p.x, p.y)).unwrap_or((0, 0));
        crate::startup_log("ball.gesture", &format!("move sx={sx:.1} sy={sy:.1} target={target:?} pos={pos:?}"));
    }
}

/// Windows 小球右键菜单（复用自绘弹层，仍只一项「打开 Sirius/窗口」）。
///
/// 菜单项 id 是 `BALL_OPEN_ITEM_ID` → 菜单事件回 `crate::shell` → 纯逻辑层的
/// `DesktopCommand::Reopen(ReopenSource::BallMenu)`。
pub fn open_ball_menu(ctx: &dioxus_desktop::DesktopContext) {
    #[cfg(target_os = "windows")]
    {
        use crate::shell::{enqueue, ShellEvent};
        use crate::tray::popup_model::{Point, Rect};
        #[repr(C)]
        struct WinPoint { x: i32, y: i32 }
        #[link(name = "user32")]
        extern "system" { fn GetCursorPos(p: *mut WinPoint) -> i32; }
        let mut cursor = WinPoint { x: 0, y: 0 };
        // SAFETY: reads a screen coordinate only; the action is deferred to the shell pump.
        if unsafe { GetCursorPos(&mut cursor) } == 0 { return; }
        let size = ctx.window.outer_size();
        let anchor = ctx.window.outer_position().map(|pos|
            Rect::new(pos.x, pos.y, pos.x.saturating_add(size.width as i32), pos.y.saturating_add(size.height as i32))
        ).unwrap_or(Rect::new(cursor.x, cursor.y, cursor.x+1, cursor.y+1));
        enqueue(ShellEvent::BallMenuOpen { cursor: Point::new(cursor.x, cursor.y), anchor });
    }
    #[cfg(not(target_os = "windows"))]
    { let _ = ctx; }
}

/// 单调时钟毫秒（连点判定用；测试里直接给数，不依赖这个）。
fn now_ms() -> u64 {
    thread_local! {
        static BASE: Instant = Instant::now();
    }
    BASE.with(|base| base.elapsed().as_millis() as u64)
}

