// Standard VI native window coordinator. Original popup and ball visuals; no individual state.
use dioxus::prelude::*;
use dioxus_desktop::{DesktopContext,WeakDesktopContext};
use std::{cell::RefCell,collections::VecDeque,rc::Rc,sync::{Mutex,OnceLock},time::Duration};
use crate::tray::{popup,popup_model::{Point,Rect,MenuRow,Theme,PopupMachine,ClickOutcome,FocusOutcome,monitor_probe_point,place_menu,tray_safe_work_area}};
use vi_standard_window::ball_logic::{BALL_WINDOW_WIDTH,BALL_ANCHOR_Y,HANDOFF_MS};
#[derive(Clone,Debug)]
pub enum ShellEvent{Reopen,Collapse,Quit,Bootstrap,HandoffElapsed(u64),TrayMenuOpen{cursor:Point,tray:Rect},BallMenuOpen{cursor:Point,anchor:Rect},TrayMenuClick{action_id:String},TrayMenuDismiss}
static QUEUE:OnceLock<Mutex<VecDeque<ShellEvent>>>=OnceLock::new();
pub fn enqueue(event:ShellEvent){if let Ok(mut q)=QUEUE.get_or_init(Default::default).lock(){q.push_back(event)}}
fn pop()->Option<ShellEvent>{QUEUE.get_or_init(Default::default).lock().ok()?.pop_front()}
fn rows(ball:bool)->Vec<MenuRow>{if ball{vec![MenuRow::item("打开窗口",crate::ball::BALL_OPEN_ITEM_ID,true)]}else{vec![MenuRow::item("打开窗口","vi.open-window",true),MenuRow::separator(),MenuRow::item("退出 VI","vi.quit",true)]}}
struct Registry{vertical:Option<WeakDesktopContext>,ball:Option<WeakDesktopContext>,popup:Option<WeakDesktopContext>,tray:Option<tray_icon::TrayIcon>,popup_machine:PopupMachine,generation:u64,token:u64,handoff:Option<u64>,collapsed:bool,quitting:bool}
impl Default for Registry{fn default()->Self{Self{vertical:None,ball:None,popup:None,tray:None,popup_machine:PopupMachine::new(Theme::Standard,rows(false)),generation:0,token:0,handoff:None,collapsed:false,quitting:false}}}
thread_local!{static REG:RefCell<Registry>=RefCell::new(Registry::default());}
fn reg<R>(f:impl FnOnce(&mut Registry)->R)->R{REG.with(|r|f(&mut r.borrow_mut()))}
fn vertical()->Option<DesktopContext>{reg(|r|r.vertical.as_ref().and_then(|x|x.upgrade()))}
fn ball()->Option<DesktopContext>{reg(|r|r.ball.as_ref().and_then(|x|x.upgrade()))}
fn menu()->Option<DesktopContext>{reg(|r|r.popup.as_ref().and_then(|x|x.upgrade()))}
pub fn register_vertical(ctx:&DesktopContext)->u64{
 let g=reg(|r|{r.generation=r.generation.wrapping_add(1);r.vertical=Some(Rc::downgrade(ctx));r.generation});
 spawn_command_pump(ctx.clone());
 spawn(async move{tokio::time::sleep(Duration::from_millis(260)).await;enqueue(ShellEvent::Bootstrap);});
 g
}
pub fn retire_vertical(g:u64){if reg(|r|{if r.generation!=g||r.quitting{return false}r.vertical=None;true}){enqueue(ShellEvent::Collapse)}}
pub fn spawn_command_pump(ctx:DesktopContext){
 let weak=Rc::downgrade(&ctx);
 spawn(async move{
  loop{
   tokio::time::sleep(Duration::from_millis(30)).await;
   let Some(ctx)=weak.upgrade()else{return};
   if crate::REOPEN.get().is_some_and(|r|r.swap(false,std::sync::atomic::Ordering::SeqCst)){enqueue(ShellEvent::Reopen)}
   for _ in 0..16{let Some(e)=pop()else{break};apply(&ctx,e);}
   #[cfg(windows)]
   if let Some(m)=menu(){if m.window.is_visible(){
    let owned=popup::foreground_is_popup(&m);let decision=reg(|r|{let open=r.popup_machine.view.opening;r.popup_machine.foreground(open,owned,false)});
    if decision==FocusOutcome::Dismiss{dismiss();}
   }}
  }
 });
}
fn ensure_ball(ctx:&DesktopContext){
 if ball().is_some(){return}
 let scale=ctx.window.scale_factor();let (x,y)=ctx.window.current_monitor().map(|m|{let p=m.position();let s=m.size();(((p.x as f64+s.width as f64/2.0)/scale-BALL_WINDOW_WIDTH/2.0).round() as i32,(p.y as f64/scale+BALL_ANCHOR_Y).round() as i32)}).unwrap_or((500,12));
 let weak=ctx.new_window(VirtualDom::new(crate::ball::BallRoot),crate::ball::window_config((x,y)));
 reg(|r|r.ball=Some(weak));
}
fn ensure_popup(ctx:&DesktopContext){
 if menu().is_some(){return}
 let view=reg(|r|r.popup_machine.snapshot());
 popup::clear_signal();
 let weak=ctx.new_window(VirtualDom::new_with_props(popup::TrayPopupRoot,popup::TrayPopupProps{initial:view.clone()}),popup::window_config(&view));
 reg(|r|{r.popup=Some(weak);r.popup_machine.note_window_created();});
}
fn ensure_tray(){if reg(|r|r.tray.is_none()){match crate::tray::install(){Ok(t)=>reg(|r|r.tray=Some(t)),Err(e)=>crate::startup_log("tray.install-failed",&e)}}}
fn collapse(ctx:&DesktopContext){
 dismiss();
 reg(|r|{r.token=r.token.wrapping_add(1);r.handoff=None;r.collapsed=true;});
 ensure_ball(ctx);ensure_tray();
 if let Some(b)=ball(){b.window.set_visible(true);let _=b.webview.evaluate_script(crate::ball::BALL_ENTER_JS);if let Some(v)=vertical(){v.window.set_visible(false);}}else if reg(|r|r.tray.is_some()){if let Some(v)=vertical(){v.window.set_visible(false);}}else{crate::startup_log("ball.collapse-failed","keep vertical visible")}
}
fn show_vertical(ctx:&DesktopContext){
 if let Some(b)=ball(){b.window.set_visible(false)}
 reg(|r|{r.collapsed=false;r.handoff=None;});
 if let Some(v)=vertical(){v.window.set_visible(true);v.window.set_focus();}else{
  let _=ctx.new_window(VirtualDom::new(crate::StandardRoot),crate::window_config(&crate::instance_root()));
 }
}
fn reopen(ctx:&DesktopContext){
 dismiss();
 if let Some(b)=ball(){if b.window.is_visible(){
  if reg(|r|r.handoff.is_some()){return}
  let _=b.webview.evaluate_script(crate::ball::BALL_LEAVE_JS);
  let token=reg(|r|{r.token=r.token.wrapping_add(1);r.handoff=Some(r.token);r.token});
  std::thread::spawn(move||{std::thread::sleep(Duration::from_millis(HANDOFF_MS));enqueue(ShellEvent::HandoffElapsed(token));});return;
 }}
 show_vertical(ctx);
}
fn show_menu(ctx:&DesktopContext,point:Point,anchor:Rect,ball_only:bool){
 ensure_popup(ctx);
 let Some(w)=menu()else{crate::startup_log("popup.open-failed","no popup");return};
 let probe=monitor_probe_point(point,anchor);
 let Some((work,monitor,scale))=popup::work_area_at(probe.x,probe.y)else{crate::startup_log("popup.workarea-failed","no work area");return};
 #[cfg(windows)] let safe=if ball_only{work}else{tray_safe_work_area(work,monitor,anchor,popup::visible_taskbar_at(probe))};
 #[cfg(not(windows))] let safe=work;
 let view=reg(|r|{r.popup_machine.sync_rows(rows(ball_only));r.popup_machine.right_click();r.popup_machine.snapshot()});
 let placement=place_menu(point,safe,scale,&view.rows);popup::show(&w,&view,placement);
}
fn dismiss(){if reg(|r|r.popup_machine.dismiss()){if let Some(m)=menu(){popup::hide(&m)}}}
pub fn dispatch_menu_id(id:&str){match id{"vi.open-window"=>enqueue(ShellEvent::Reopen),"vi.quit"=>enqueue(ShellEvent::Quit),_=>{}}}
fn owned_native_close<T:Eq>(id:T,vertical:Option<T>,ball:Option<T>)->bool{
 vertical.as_ref()==Some(&id)||ball.as_ref()==Some(&id)
}
/// Native Alt+F4 / taskbar Close on a bound shell must use the same quit path
/// as its tray item; closing only the WebView can strand the command pump.
pub fn quit_on_native_close(id:dioxus_desktop::tao::window::WindowId){
 if owned_native_close(id,vertical().map(|w|w.window.id()),ball().map(|w|w.window.id())){quit()}
}
#[cfg(test)]
mod native_close_tests{
 use super::owned_native_close;
 #[test] fn only_bound_shell_windows_request_quit(){
  assert!(owned_native_close(1,Some(1),Some(2)));
  assert!(owned_native_close(2,Some(1),Some(2)));
  assert!(owned_native_close(2,None,Some(2)));
  assert!(!owned_native_close(3,Some(1),Some(2))); // popup
  assert!(!owned_native_close(1,None,None)); // unbound / retired
 }
}
fn quit(){
 if reg(|r|{if r.quitting{return true}r.quitting=true;false}){return}
 // Visible surface closes first; launcher waits this desktop exit before
 // releasing its independently owned Host/Core and sealing its receipt.
 let p=menu();let b=ball();let v=vertical();
 for w in [&p,&b,&v].into_iter().flatten(){w.window.set_visible(false)}
 reg(|r|{r.tray.take();r.popup_machine.dismiss();});
 crate::release_instance();
 for w in [p,b,v].into_iter().flatten(){w.close()}
 std::process::exit(0)
}
fn apply(ctx:&DesktopContext,event:ShellEvent){
 if reg(|r|r.quitting){return}
 match event{
  ShellEvent::Bootstrap=>{ensure_tray();ensure_ball(ctx);ensure_popup(ctx);},
  ShellEvent::Collapse=>collapse(ctx),ShellEvent::Reopen=>reopen(ctx),ShellEvent::Quit=>quit(),
  ShellEvent::HandoffElapsed(t)=>{if reg(|r|r.handoff==Some(t)){show_vertical(ctx)}},
  ShellEvent::TrayMenuOpen{cursor,tray}=>show_menu(ctx,cursor,tray,false),
  ShellEvent::BallMenuOpen{cursor,anchor}=>show_menu(ctx,cursor,anchor,true),
  ShellEvent::TrayMenuDismiss=>dismiss(),
  ShellEvent::TrayMenuClick{action_id}=>{
   if let ClickOutcome::Dispatched{action_id}=reg(|r|r.popup_machine.click(&action_id)){
    if let Some(m)=menu(){popup::hide(&m)}
    match action_id.as_str(){"vi.open-window"|"vi.ball.open-window"=>reopen(ctx),"vi.quit"=>quit(),_=>{}}
   }
  }
 }
}

