use dioxus::prelude::*;
use serde_json::{json,Value};
use vi_standard_window::first_use::{FirstUseEvent,FirstUseState,FirstUseView,valid_request};
fn request(preferred:Value)->Value{json!({"schema":"vi-first-use-window/1","preferredIndex":preferred,"routes":[{"provider":"fixture","model":"synthetic","costNotice":"test only; no fee"}]})}
fn root()->Element{rsx!{FirstUseView{request:request(Value::Null),on_finish:|_|{},on_close:|_|{},on_drag:|_|{},on_pin:|_|{}}}}
fn event(kind:&str)->Value{json!({"scope":"first-use","kind":kind})}
fn draft(s:&mut FirstUseState,q:&Value){assert_eq!(s.intent(q,&json!({"scope":"first-use","kind":"draft","text":"你好"})),FirstUseEvent::None);}
#[test]
fn first_surface_uses_standard_r2_no_preemptive_form(){
 let mut dom=VirtualDom::new(root);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);
 assert!(html.contains("r2-source-host"));assert!(html.contains("msgInput"));assert!(!html.contains("id=\"vi-first-use-connect\""));assert!(!html.contains("adopt-name"));assert!(!html.contains("adopt-route"));assert!(!html.contains("fixture / synthetic"));
}
#[test]
fn missing_connection_only_on_send_cancel_keeps_draft(){
 let q=request(Value::Null);let mut s=FirstUseState::default();
 assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::None);assert!(!s.choosing);
 draft(&mut s,&q);assert!(!s.choosing);assert!(s.snapshot()["canSend"]==true);
 assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::None);assert!(s.choosing);assert_eq!(s.confirm(&q),FirstUseEvent::None);s.choose(&q,9);assert_eq!(s.confirm(&q),FirstUseEvent::None);
 s.cancel();assert_eq!(s.draft,"你好");assert!(s.snapshot()["canSend"]==true);
 s.intent(&q,&event("send"));s.choose(&q,0);assert_eq!(s.confirm(&q),FirstUseEvent::Finish(json!({"schema":"vi-first-use-choice/1","index":0,"draft":"你好"})));assert_eq!(s.confirm(&q),FirstUseEvent::None);
}
#[test]
fn explicit_preferred_route_no_picker_but_no_finish_without_user_send(){
 let q=request(json!(0));let mut s=FirstUseState::default();assert!(valid_request(&q));assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::None);
 draft(&mut s,&q);assert!(!s.finished);assert_eq!(s.intent(&q,&json!({"scope":"1","kind":"send"})),FirstUseEvent::None);
 assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::Finish(json!({"schema":"vi-first-use-choice/1","index":0,"draft":"你好"})));assert!(!s.choosing);
}
#[test]
fn zero_routes_and_stale_or_overlong_input_never_create_choice(){
 let q=json!({"schema":"vi-first-use-window/1","preferredIndex":null,"routes":[]});let mut s=FirstUseState::default();
 assert!(valid_request(&q));draft(&mut s,&q);s.intent(&q,&event("send"));s.choose(&q,0);assert_eq!(s.confirm(&q),FirstUseEvent::None);s.intent(&q,&event("escape"));assert_eq!(s.draft,"你好");
 s.intent(&q,&json!({"scope":"first-use","kind":"draft","text":"字".repeat(8192)}));assert_eq!(s.draft,"你好");
}

#[test]
fn recovered_draft_is_visible_in_state_and_retry_requires_explicit_user_intent(){
 let mut q=request(json!(0));q["recovery"]=json!("retry");q["initialDraft"]=json!("保留草稿");
 let mut s=FirstUseState::from_request(&q);
 assert!(valid_request(&q));assert_eq!(s.snapshot()["draft"],"保留草稿");assert!(!s.finished);
 assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::Finish(json!({"schema":"vi-first-use-choice/1","index":0,"draft":"保留草稿"})));
 let q=json!({"schema":"vi-first-use-window/1","routes":[],"preferredIndex":null,"recovery":"blocked","initialDraft":"保留草稿"});
 assert!(valid_request(&q));let mut s=FirstUseState::from_request(&q);assert_eq!(s.draft,"保留草稿");assert!(s.snapshot()["canSend"]==false);
 assert_eq!(s.intent(&q,&event("send")),FirstUseEvent::None);assert_eq!(s.confirm(&q),FirstUseEvent::None);assert!(!s.finished&&!s.choosing);
 let mut q=q;q["recovery"]=json!("retry");assert!(!valid_request(&q));
}
#[test]
fn blocked_draft_is_read_only(){
 fn blocked()->Element{rsx!{FirstUseView{request:json!({"schema":"vi-first-use-window/1","preferredIndex":null,"routes":[],"recovery":"blocked","initialDraft":"kept"}),on_finish:|_|{},on_close:|_|{},on_drag:|_|{},on_pin:|_|{}}}}
 let mut dom=VirtualDom::new(blocked);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);
 assert!(html.contains("readonly")&&html.contains("kept")&&!html.contains("type=\"password\""));
}
#[test]
fn setup_requires_action(){
 fn setup()->Element{rsx!{vi_standard_window::first_use::ConnectionView{model:"deepseek-flash".to_string(),on_finish:|_|{},on_close:|_|{}}}}
 let mut dom=VirtualDom::new(setup);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);
 assert!(html.contains("password")&&html.contains("disabled")&&html.contains("同意保存并验证"));
}
#[test]
fn credential_failure_states(){
 fn uncertain()->Element{rsx!{vi_standard_window::first_use::ConnectionView{model:"deepseek-flash".to_string(),status:"uncertain".to_string(),on_finish:|_|{},on_close:|_|{}}}}
 fn revoked()->Element{rsx!{vi_standard_window::first_use::ConnectionView{model:"deepseek-flash".to_string(),status:"revoked".to_string(),on_finish:|_|{},on_close:|_|{}}}}
 let mut dom=VirtualDom::new(uncertain);dom.rebuild_in_place();let h=dioxus_ssr::render(&dom);
 assert!(h.contains("清理待确认")&&!h.contains("password"));
 let mut dom=VirtualDom::new(revoked);dom.rebuild_in_place();let h=dioxus_ssr::render(&dom);
 assert!(h.contains("401")&&h.contains("确认替换")&&h.contains("取消"));
}

fn login_request()->Value{json!({"schema":"vi-first-use-window/1","preferredIndex":null,"connectFirst":true,"routes":[{"provider":"deepseek-account","model":"deepseek-flash","costNotice":"账号授权"},{"provider":"deepseek-official","model":"deepseek-flash","costNotice":"API Key"}]})}
#[test]
fn preconnect_requires_explicit_choice_and_sends_no_draft(){let q=login_request();let mut s=FirstUseState::from_request(&q);assert!(valid_request(&q));assert!(s.choosing);assert_eq!(s.draft,"");assert!(s.snapshot()["canSend"]==false);assert_eq!(s.confirm(&q),FirstUseEvent::None);draft(&mut s,&q);assert_eq!(s.draft,"");s.choose(&q,0);assert_eq!(s.confirm(&q),FirstUseEvent::Finish(json!({"schema":"vi-first-use-choice/1","index":0,"draft":""})));}
#[test]
fn login_page_is_the_first_surface(){fn login()->Element{rsx!{FirstUseView{request:login_request(),on_finish:|_|{},on_close:|_|{},on_drag:|_|{},on_pin:|_|{}}}}let mut dom=VirtualDom::new(login);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);assert!(html.contains("登录 DeepSeek 账号")&&html.contains("使用 API Key")&&html.contains("vi-connection-page"));}
