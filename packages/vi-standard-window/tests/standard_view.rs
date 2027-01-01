use dioxus::prelude::*;
use serde_json::json;
use vi_standard_window::r2_source::{R2SourceView,SOURCE_WINDOW,stylesheet,script};
fn root()->Element{rsx!{R2SourceView{snapshot:json!({"scope":"1","state":"empty","messages":[],"canSend":false}),on_intent:|_|{}}}}
#[test]
fn original_standard_dom_is_the_mounted_native_view(){
 let mut dom=VirtualDom::new(root);dom.rebuild_in_place();let html=dioxus_ssr::render(&dom);
 for id in ["r2-source-host","win","seenBtn","canopyMainPath","sendBtn","msgInput","retryBtn"]{assert!(html.contains(&format!("id=\"{}\"",id)),"missing {id}");}
 assert!(html.contains(SOURCE_WINDOW.trim()),"Native component did not use the original exact standard markup");
 assert!(stylesheet().contains("canopy-svg"));assert!(script(&json!({"scope":"1"}),1).contains("window.__viSourceR2"));
}
