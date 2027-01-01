#![cfg_attr(target_os="windows",windows_subsystem="windows")]
use dioxus::prelude::*;
use dioxus_desktop::{Config,WindowBuilder,LogicalSize,WindowCloseBehaviour};
use serde_json::{Value,json};
use std::{io::BufRead,path::{PathBuf,Path},sync::{OnceLock,mpsc},time::Duration};
use vi_standard_window::{fresh_port::FreshPort,r2_source::R2SourceView};
mod ball;mod tray;mod shell;mod icon;
static CFG:OnceLock<Value>=OnceLock::new();
static INITIAL_DRAFT:OnceLock<std::sync::Mutex<Option<String>>>=OnceLock::new();
thread_local!{static INSTANCE:std::cell::RefCell<Option<vi_standard_window::instance::InstanceGuard>>=std::cell::RefCell::new(None);}
fn release_instance(){INSTANCE.with(|c|{c.borrow_mut().take();});}
fn instance_root()->PathBuf{PathBuf::from(CFG.get().expect("bound instance")["root"].as_str().expect("root"))}
fn startup_log(stage:&str,message:&str){eprintln!("VI_SHELL {stage} {message}");}
static REOPEN:OnceLock<std::sync::Arc<std::sync::atomic::AtomicBool>>=OnceLock::new();
fn window_config(root:&Path)->Config{
 // Original Standard/R2 vertical_window_config geometry and WebView2 surface mode.
 let window=WindowBuilder::new().with_title("VI").with_inner_size(LogicalSize::new(400.0,800.0)).with_resizable(false).with_transparent(true).with_decorations(false).with_window_icon(Some(icon::window_icon()));
 #[cfg(target_os="windows")]
 let window={use dioxus_desktop::tao::platform::windows::WindowBuilderExtWindows;window.with_no_redirection_bitmap(true).with_undecorated_shadow(false).with_taskbar_icon(Some(icon::window_icon()))};
 Config::new().with_window(window).with_data_directory(root.join("seen-webview2")).with_close_behaviour(WindowCloseBehaviour::CloseWindow).with_custom_head(vi_standard_window::r2_source::startup_head())
}
// One-shot setup windows have no live individual, tray, or shutdown lease.
// A native close must cancel their launcher protocol instead of leaving it waiting.
fn setup_window_config(root:&Path)->Config{
 window_config(root).with_custom_event_handler(|event,_|{
  use dioxus_desktop::tao::event::{Event,WindowEvent};
  if let Event::WindowEvent{event:WindowEvent::CloseRequested,..}=event{std::process::exit(0)}
 })
}
fn StandardRoot()->Element{
 let cfg=CFG.get().expect("bound instance").clone();
 let initial=use_hook(||INITIAL_DRAFT.get_or_init(Default::default).lock().ok().and_then(|mut d|d.take()).unwrap_or_default());
 let first=initial.clone();
 let mut snapshot=use_signal(move||json!({"scope":"1","state":"connecting","connection":"连接中","draft":first,"messages":[],"attachments":[],"canSend":false,"normalEmptyReady":false,"stopReady":false,"queuePresent":false,"attachmentIngress":false,"attachmentCommand":false,"queueMode":false,"sendTitle":"发送"}));
 let mut pinned=use_signal(||false);
 let pipe=use_hook(move || {
  let(cmd_tx,cmd_rx)=mpsc::channel::<Value>();let(out_tx,out_rx)=mpsc::channel::<Value>();let out_rx=std::rc::Rc::new(std::cell::RefCell::new(out_rx));
  std::thread::spawn(move||{
   let Ok(mut port)=FreshPort::open(Path::new(cfg["root"].as_str().unwrap_or_default()),cfg["origin"].as_str().unwrap_or_default(),cfg["token"].as_str().unwrap_or_default())else{
    let _=out_tx.send(json!({"scope":"1","state":"offline","connection":"没连上","draft":initial,"readOnlyDraft":true,"messages":[],"attachments":[],"canSend":false,"sendTitle":"发送","notice":"VI 绑定未确认，未发送草稿保留"}));return;
   };
   if port.configure_models(&cfg["model"],&cfg["modelChoices"]).is_err(){let _=out_tx.send(json!({"scope":"1","state":"offline","connection":"没连上","draft":initial,"readOnlyDraft":true,"messages":[],"attachments":[],"canSend":false,"sendTitle":"发送","notice":"模型配置未确认，未发送草稿保留"}));return;}
   let mut draft=initial.clone();let mut notice=None::<String>;let mut next=std::time::Instant::now();
   loop{
    match cmd_rx.recv_timeout(Duration::from_millis(100)){
     Ok(v)=>match v["kind"].as_str(){
      Some("draft")=>{if let Some(t)=v["text"].as_str().filter(|t|t.len()<=8192){draft=t.into();}},
      Some("send")=>{if let Some(t)=v["text"].as_str().filter(|t|*t==draft){let scope=v["scope"].as_str().and_then(|x|x.parse().ok()).unwrap_or(0);match port.send(scope,t){Ok(())=>{draft.clear();notice=None},Err(e)=>notice=Some(format!("{e:?}"))}}},
      Some("escape")=>{if let Some(token)=v["stop"].as_str(){let scope=v["scope"].as_str().and_then(|v|v.parse().ok()).unwrap_or(0);if let Err(e)=port.stop(scope,token){notice=Some(format!("{e:?}"));}}},
      Some("modelChoose")=>{let scope=v["scope"].as_str().and_then(|x|x.parse().ok()).unwrap_or(0);if !draft.trim().is_empty(){notice=Some("请先处理未发送的草稿".into());}else if let Err(e)=port.choose_model(scope,v["index"].as_u64().unwrap_or(u64::MAX) as usize,v["confirm"]==true){notice=Some(format!("{e:?}"))}},
      Some("modelCancel")=>{port.clear_model_proposal();},
      Some("attachmentAdd")=>{let scope=v["scope"].as_str().and_then(|x|x.parse().ok()).unwrap_or(0);if let Err(e)=port.attach_png(scope,v["name"].as_str().unwrap_or(""),v["data"].as_str().unwrap_or("")){notice=Some(format!("{e:?}"))}},
      Some("attachmentCancel")=>{let scope=v["scope"].as_str().and_then(|x|x.parse().ok()).unwrap_or(0);if let Err(e)=port.cancel_attachment(scope,v["id"].as_str().unwrap_or("")){notice=Some(format!("{e:?}"))}},
      Some("history")=>{let scope=v["scope"].as_str().and_then(|x|x.parse().ok()).unwrap_or(0);if let Err(e)=port.load_history(scope){notice=Some(format!("{e:?}"));}},
      Some("reconnect")=>{if let Err(e)=port.reconnect(){notice=Some(format!("{e:?}"));}next=std::time::Instant::now();},
      _=>{}
     },
     Err(mpsc::RecvTimeoutError::Timeout)=>{},
     Err(mpsc::RecvTimeoutError::Disconnected)=>break,
    }
    if std::time::Instant::now()>=next{if let Err(e)=port.refresh(){notice=Some(format!("{e:?}"));}next=std::time::Instant::now()+Duration::from_millis(500);}
    let _=port.poll_follow();
    if out_tx.send(port.snapshot(&draft,notice.as_deref())).is_err(){break}
   }
  });
  (cmd_tx,out_rx)
 });
 let rx=pipe.1.clone();
 use_future(move||{let rx=rx.clone();async move{loop{
  while let Ok(mut v)=rx.borrow_mut().try_recv(){v["pinned"]=json!(*pinned.peek());if *snapshot.peek()!=v{snapshot.set(v);}}
  tokio::time::sleep(Duration::from_millis(50)).await;
 }}});
 let tx=pipe.0.clone();
 let desktop=dioxus_desktop::use_window();
 let gen=use_hook({let ctx=desktop.clone();move||{let g=shell::register_vertical(&ctx);eprintln!("VI_DESKTOP_READY");g}});
 use_drop(move||shell::retire_vertical(gen));
 dioxus_desktop::use_tray_menu_event_handler(|event|shell::dispatch_menu_id(event.id().0.as_str()));
 let on_intent=EventHandler::new(move|v:Value|{
  if v["scope"]!=snapshot.peek()["scope"]{return}
  match v["kind"].as_str(){
   Some("pin")=>{let on=!*pinned.peek();pinned.set(on);desktop.window.set_always_on_top(on);let mut snap=snapshot.peek().clone();snap["pinned"]=json!(on);snapshot.set(snap);},
   Some("drag")=>{let _=desktop.window.drag_window();},
   Some("close")=>shell::enqueue(shell::ShellEvent::Collapse),
   Some("send")=>{let observed=snapshot.peek();if observed["canSend"]==true{let mut intent=v.clone();intent["text"]=observed["draft"].clone();let _=tx.send(intent);}},
   Some("draft"|"reconnect"|"escape"|"history"|"attachmentAdd"|"attachmentCancel"|"modelChoose"|"modelCancel")=>{let _=tx.send(v);},
   _=>{}
  }
 });
 let view=snapshot();
 if view["state"]=="offline"&&view["readOnlyDraft"]==true{
  return rsx!{vi_standard_window::first_use::ReadOnlyDraft{text:view["draft"].as_str().unwrap_or("").to_owned(),on_close:move |_|shell::enqueue(shell::ShellEvent::Collapse)}}
 }
 rsx! { R2SourceView {snapshot:view,on_intent} }
}
fn AdoptionRoot()->Element{
 let ctx=dioxus_desktop::use_window();
 let close=ctx.clone();let drag=ctx.clone();
 rsx!{vi_standard_window::adoption::AdoptionView{
  request:CFG.get().expect("adoption request").clone(),
  on_finish:move|v:Value|{use std::io::Write;let mut out=std::io::stdout().lock();if writeln!(out,"{}",v).and_then(|_|out.flush()).is_ok(){ctx.close()}},
  on_cancel:move |_|close.close(),
  on_drag:move |_|{let _=drag.window.drag_window();}
 }}
}
fn ConnectionRoot()->Element{
 let ctx=dioxus_desktop::use_window();let close=ctx.clone();
 let model=CFG.get().unwrap()["model"].as_str().unwrap().to_owned();
 let status=CFG.get().unwrap()["status"].as_str().unwrap_or("new").to_owned();
 rsx!{vi_standard_window::first_use::ConnectionView{model,status,
  on_finish:move|v:Value|{use std::io::Write;let mut out=std::io::stdout().lock();if writeln!(out,"{}",v).and_then(|_|out.flush()).is_ok(){ctx.close()}},
  on_close:move |_|close.close()
 }}
}
fn FirstUseRoot()->Element{
 let ctx=dioxus_desktop::use_window();
 let close=ctx.clone();let drag=ctx.clone();let pin=ctx.clone();
 let request=CFG.get().expect("first use request").clone();let keep=request["keepLoginGate"]==true;
 let mut stage=use_signal(String::new);let stage_dir=request["profileDir"].as_str().map(PathBuf::from);let stage_ctx=ctx.clone();
 use_future(move||{let dir=stage_dir.clone();let stage_ctx=stage_ctx.clone();async move{if !keep{return}let Some(dir)=dir else{return};let file=dir.join("vi-login-stage.json");loop{if let Ok(meta)=std::fs::metadata(&file){if meta.is_file()&&meta.len()<=256{if let Ok(raw)=std::fs::read_to_string(&file){if let Ok(v)=serde_json::from_str::<Value>(&raw){if let Some(next)=v["stage"].as_str().filter(|s|matches!(*s,"connecting"|"browser"|"verifying"|"closing"|"failed"|"close")){if next=="close"{stage_ctx.close();return}if stage.peek().as_str()!=next{stage.set(next.to_owned())}}}}}}tokio::time::sleep(Duration::from_millis(80)).await;}}});
 rsx!{vi_standard_window::first_use::FirstUseView{stage:stage(),
  request,
  on_finish:move|v:Value|{use std::io::Write;let mut out=std::io::stdout().lock();if writeln!(out,"{}",v).and_then(|_|out.flush()).is_ok()&&!keep{ctx.close()}},
  on_close:move |_|close.close(),
  on_drag:move |_|{let _=drag.window.drag_window();},on_pin:move|v|pin.window.set_always_on_top(v)
 }}
}
fn main(){
 let mut line=String::new();if std::io::stdin().lock().read_line(&mut line).is_err(){eprintln!("VI_DESKTOP_STDIN");std::process::exit(2)}
 let Ok(mut cfg)=serde_json::from_str::<Value>(&line)else{eprintln!("VI_DESKTOP_CONFIG");std::process::exit(2)};
 if cfg["schema"]=="vi-connect/1"{
  let Some(dir)=cfg["profileDir"].as_str().map(PathBuf::from)else{std::process::exit(2)};
  if !dir.is_absolute()||!dir.is_dir()||!matches!(cfg["model"].as_str(),Some("deepseek-flash"|"deepseek-v4-pro")){std::process::exit(2)}
  if CFG.set(cfg).is_err(){std::process::exit(2)}
  dioxus_desktop::launch::launch_virtual_dom(VirtualDom::new(ConnectionRoot),setup_window_config(&dir));return
 }
 if cfg["schema"]=="vi-first-use-window/1"{
  let Some(dir)=cfg["profileDir"].as_str().map(PathBuf::from)else{std::process::exit(2)};
  if !dir.is_absolute()||!dir.is_dir()||!vi_standard_window::first_use::valid_request(&cfg){std::process::exit(2)}
  if CFG.set(cfg).is_err(){std::process::exit(2)}
  #[cfg(windows)] if std::env::var_os("WEBVIEW2_DEFAULT_BACKGROUND_COLOR").is_none(){std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR","00000000");}
  dioxus_desktop::launch::launch_virtual_dom(VirtualDom::new(FirstUseRoot),setup_window_config(&dir));return
 }
 if cfg["schema"]=="vi-adoption-window/1"{
  let Some(dir)=cfg["profileDir"].as_str().map(PathBuf::from)else{std::process::exit(2)};
  if !dir.is_absolute()||!dir.is_dir()||vi_standard_window::adoption::route_count(&cfg)==0{std::process::exit(2)}
  if CFG.set(cfg).is_err(){std::process::exit(2)}
  #[cfg(windows)] if std::env::var_os("WEBVIEW2_DEFAULT_BACKGROUND_COLOR").is_none(){std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR","00000000");}
  dioxus_desktop::launch::launch_virtual_dom(VirtualDom::new(AdoptionRoot),setup_window_config(&dir));return
 }
 let Some(root)=cfg["root"].as_str().map(PathBuf::from)else{eprintln!("VI_DESKTOP_ROOT");std::process::exit(2)};
 if let Err(e)=vi_standard_window::fresh_port::OwnerBinding::open(&root){eprintln!("VI_DESKTOP_BINDING {e:?}");std::process::exit(2)}
 let guard=match vi_standard_window::instance::acquire(&root){Ok(vi_standard_window::instance::InstanceRole::Primary(g))=>g,Ok(vi_standard_window::instance::InstanceRole::Secondary)=>return,Err(e)=>{eprintln!("VI_DESKTOP_INSTANCE {e}");std::process::exit(2)}};
 if REOPEN.set(guard.reopen_signal()).is_err(){return}
 INSTANCE.with(|c|*c.borrow_mut()=Some(guard));
 let initial=cfg.as_object_mut().and_then(|m|m.remove("initialDraft")).and_then(|v|v.as_str().map(str::to_owned)).filter(|v|v.len()<=8192&&!v.contains('\0'));
 if INITIAL_DRAFT.set(std::sync::Mutex::new(initial)).is_err(){return}
 if CFG.set(cfg).is_err(){return}
 #[cfg(windows)] if std::env::var_os("WEBVIEW2_DEFAULT_BACKGROUND_COLOR").is_none(){std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR","00000000");}
 tray::install_event_handler();
 // A window-manager close is an explicit app shutdown, unlike the custom X
 // (Collapse). Route it before Dioxus destroys the scope that pumps tray events.
 let cfg=window_config(&root).with_custom_event_handler(|event,_|{
  use dioxus_desktop::tao::event::{Event,WindowEvent};
  if let Event::WindowEvent{window_id,event:WindowEvent::CloseRequested,..}=event{
   shell::quit_on_native_close(*window_id);
  }
 });
 dioxus_desktop::launch::launch_virtual_dom(VirtualDom::new(StandardRoot),cfg);
}
