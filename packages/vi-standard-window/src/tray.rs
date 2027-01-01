// Standard-only tray. Original VI icon and popup component, no unsupported World/session menu rows.
pub mod popup;
pub mod popup_model;
use tray_icon::{TrayIcon,TrayIconBuilder,TrayIconEvent,MouseButton,MouseButtonState};
use popup_model::{Point,Rect};
use crate::shell::{enqueue,ShellEvent};
pub fn install()->Result<TrayIcon,String>{
 let icon=tray_icon::Icon::from_rgba(crate::icon::rgba().ok_or("VI_ICON")?,crate::icon::SIZE,crate::icon::SIZE).map_err(|e|format!("{e:?}"))?;
 TrayIconBuilder::new().with_menu_on_left_click(false).with_tooltip("VI").with_icon(icon).build().map_err(|e|format!("{e:?}"))
}
pub fn install_event_handler(){
 TrayIconEvent::set_event_handler(Some(|event|{
  if let TrayIconEvent::Click{button,button_state,position,rect,..}=event{
   if button_state!=MouseButtonState::Up{return}
   match button{
    MouseButton::Left=>enqueue(ShellEvent::Reopen),
    MouseButton::Right=>{let cursor=Point::new(position.x.round() as i32,position.y.round() as i32);let left=rect.position.x.round() as i32;let top=rect.position.y.round() as i32;let tray=Rect::new(left,top,left.saturating_add(rect.size.width as i32),top.saturating_add(rect.size.height as i32));enqueue(ShellEvent::TrayMenuOpen{cursor,tray});},
    _=>{}
   }
  }
 }));
}

