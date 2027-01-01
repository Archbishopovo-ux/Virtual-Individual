use dioxus::prelude::*;
use serde_json::json;
use vi_standard_window::adoption::{AdoptionView,selection};
fn request()->serde_json::Value{json!({"schema":"vi-adoption-window/1","routes":[{"provider":"synthetic","model":"demo"}]})}
fn root()->Element{rsx!{AdoptionView{request:request(),on_finish:|_|{},on_cancel:|_|{},on_drag:|_|{}}}}
#[test]
fn first_use_renders_explicit_model_and_optional_name_without_chat_or_task(){
 let mut dom=VirtualDom::new(root);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);
 for marker in ["vi-adoption","adopt-route","adopt-name","请选择","synthetic / demo","名字（可选）","领养","稍后","disabled"]{assert!(html.contains(marker),"{marker}");}
 assert!(!html.contains("msgInput"));assert!(!html.contains("apiKey"));
}
#[test]
fn choice_requires_explicit_valid_route_and_bounded_name(){
 let r=request();
 assert!(selection(&r,"","").is_none());assert!(selection(&r,"1","").is_none());
 assert!(selection(&r,"0","a\nb").is_none());assert!(selection(&r,"0",&"字".repeat(65)).is_none());
 assert_eq!(selection(&r,"0","").unwrap()["name"],"");
 assert_eq!(selection(&r,"0"," 小火 ").unwrap(),json!({"schema":"vi-adoption-choice/1","index":0,"name":"小火"}));
}
