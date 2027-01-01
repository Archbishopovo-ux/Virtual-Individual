//! Literal R2 HTML view; the parent App continues to own all domain guards and callbacks.
use dioxus::prelude::*;
use serde_json::Value;
use std::{cell::RefCell,rc::Rc};
pub const SOURCE_ORIGINAL: &str=include_str!("../assets/r2-source-original.html");
pub const SOURCE_WINDOW: &str=include_str!("../assets/r2-source-window.html");
pub const SOURCE_CSS: &str=include_str!("../assets/r2-source.css");
pub const HOST_CSS: &str=include_str!("styles/r2_source_host.css");
// Q6-NATIVE: independent Q6 CSS/JS resources (merge note: CSS appended after HOST_CSS).
pub const Q6_CSS: &str=include_str!("styles/r2_source_q6.css");
const BEGIN: &str=include_str!("r2_source_begin.js");
pub const VISUAL: &str=include_str!("r2_source_visual.js");
const Q6_SCRIPT: &str=include_str!("r2_source_q6.js");
const DRAWER_SEARCH_JS:&str=include_str!("r2_drawer_search.js");
pub const DRAWER_SEARCH_CSS:&str=include_str!("styles/r2_drawer_search.css");
const Q17_SCRIPT: &str=include_str!("r2_source_q17.js");
pub const Q17_CSS: &str=include_str!("styles/r2_source_q17.css");
const BRIDGE: &str=include_str!("r2_source_bridge.js");
const HOT_RUNTIME:&str=include_str!("r2_hot_runtime.js");
const HOT_MARKER:&str="// Native-only style updates use the same live Dioxus channel as the owner view.";
#[path="r2_hot_bundle.rs"]
mod hot_bundle;

fn bridge_body(value:&str)->&str{value.split_once(HOT_MARKER).map(|(prefix,_)|prefix).unwrap_or(value)}
fn required_ids()->Vec<&'static str>{SOURCE_WINDOW.split("id=\"").skip(1).filter_map(|x|x.split_once('"').map(|(id,_)|id)).collect()}
fn bundle_script(snapshot:&Value,owner:u64,b:&hot_bundle::Bundle)->String{
    let visual=b.get("visual.js",VISUAL);let drawer=b.get("drawer.js",DRAWER_SEARCH_JS);
    let q6=b.get("q6.js",Q6_SCRIPT);let q17=b.get("q17.js",Q17_SCRIPT);
    let bridge=bridge_body(b.get("bridge.js",BRIDGE));let ids=serde_json::to_string(&required_ids()).unwrap();
    format!("const EXPECTED_OWNER = '{owner}';\nconst R2_REQUIRED_IDS={ids};\n{BEGIN}\n{visual}\n{drawer}\nconst INITIAL_SNAPSHOT = {snapshot};\n{q6}\n{q17}\n{bridge}\n{HOT_RUNTIME}")
}
pub fn script(snapshot:&Value,owner:u64)->String {bundle_script(snapshot,owner,&hot_bundle::Bundle::embedded())}
fn run_script(snapshot:&Value,owner:u64,b:&hot_bundle::Bundle,replace:bool)->String{
    let actual=bundle_script(snapshot,owner,b);
    let replacement=if replace{
        let html=serde_json::to_string(b.get("window.html",SOURCE_WINDOW)).unwrap();
        format!("const h=document.getElementById('r2-source-host');if(!h||h.dataset.owner!=='{owner}')return;window.__viSourceR2?.dispose();window.__viR2HotEmergencyAbort?.();h.setAttribute('inert','');delete h.dataset.sourceReady;h.innerHTML={html};")
    }else{String::new()};
    let rev=serde_json::to_string(&b.id).unwrap();
    format!("try{{{replacement}\n{actual}\n}}catch(_error){{window.__viR2HotEmergencyAbort?.();dioxus.send({{kind:'__r2_frontend_failed',owner:'{owner}',revision:{rev}}});}}")
}

pub fn stylesheet()->String{format!("{SOURCE_CSS}\n{HOST_CSS}\n{Q6_CSS}\n{DRAWER_SEARCH_CSS}\n{Q17_CSS}")}
/// Native R2 must have the full original CSS and its host rules before any DOM paint.
#[path="r2_hot_style.rs"]
mod hot_style;
pub fn startup_head()->String {format!(r#"<meta charset="utf-8"><style data-vi="r2-native">{}</style>"#,stylesheet())}
#[component]
pub fn R2SourceView(snapshot:Value,on_intent:EventHandler<Value>)->Element {
    let owner=use_hook(||{static NEXT:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(1);NEXT.fetch_add(1,std::sync::atomic::Ordering::Relaxed)});
    let latest=use_hook(||Rc::new(RefCell::new((snapshot.clone(),on_intent))));
    *latest.borrow_mut()=(snapshot.clone(),on_intent);
    let mounted=latest.clone();

    let alive=use_hook(||Rc::new(std::cell::Cell::new(true)));
    let running=alive.clone();
    use_effect(move || {
        let state=mounted.clone();let alive=running.clone();
        spawn(async move {
            use hot_bundle::{Bundle,ReadBundle};
            let reader=hot_bundle::Reader::new();
            let mut active=Bundle::embedded();let mut good=active.clone();
            let mut replace=false;
            let mut rejected=std::collections::BTreeSet::new();
            while alive.get(){
                let initial=state.borrow().0.clone();
                let mut eval=document::eval(&run_script(&initial,owner,&active,replace));
                let mut hot=hot_style::HotStyleSession::new();
                let mut offer:Option<Bundle>=None;let mut reload=false;let mut ready=false;
                while alive.get(){
                    let Ok(event)=eval.recv::<Value>().await else{break};
                    let kind=event.get("kind").and_then(Value::as_str).unwrap_or("");
                    if matches!(kind,"__r2_hot_poll"|"__r2_frontend_accept"|"__r2_frontend_reject"|"__r2_frontend_failed"){
                        if event.get("owner").and_then(Value::as_str)!=Some(&owner.to_string()){continue}
                        if kind=="__r2_hot_poll"{
                            if !ready {good=active.clone();ready=true;}
                            let mut response=hot.poll();offer=None;
                            let (status,candidate)=match reader.poll(){
                                ReadBundle::Missing=>("embedded",Some(Bundle::embedded())),
                                ReadBundle::Rejected=>("rejected",None),
                                ReadBundle::Valid(b)=>("applied",Some(b)),
                            };
                            response["frontendStatus"]=serde_json::json!(status);
                            if let Some(b)=candidate{
                                if rejected.contains(&b.id){response["frontendStatus"]=serde_json::json!("rejected");}
                                else if b.id!=active.id{
                                    response["frontendStatus"]=serde_json::json!("pending");
                                    response["frontend"]=hot_bundle::candidate(&b,&bundle_script(&serde_json::json!({}),owner,&b),b.get("window.html",SOURCE_WINDOW));
                                    offer=Some(b);
                                }
                            }
                            if eval.send(response).is_err(){break}
                            continue;
                        }
                        if kind=="__r2_frontend_failed"{
                            if event.get("revision").and_then(Value::as_str)==Some(active.id.as_str())&&active.id!=good.id{
                                rejected.insert(active.id.clone());active=good.clone();reload=true;
                            }
                            break;
                        }
                        let revision=event.get("revision").and_then(Value::as_str);
                        if let Some(b)=offer.take().filter(|b|revision==Some(b.id.as_str())){
                            if kind=="__r2_frontend_reject"{rejected.insert(b.id);continue}
                            // Recheck the exact generation on disk after preflight; no partial or stale commit.
                            let unchanged=match reader.poll(){ReadBundle::Missing=>b.id=="embedded",ReadBundle::Valid(v)=>v==b,_=>false};
                            let snapshot=state.borrow().0.clone();
                            let safe=event.get("scope").and_then(Value::as_str)==snapshot.get("scope").and_then(Value::as_str) && snapshot.get("state").and_then(Value::as_str)!=Some("thinking")
                                &&snapshot.get("stopReady").and_then(Value::as_bool)!=Some(true)
                                &&snapshot.get("queuePresent").and_then(Value::as_bool)!=Some(true);
                            if unchanged&&safe{active=b;reload=true;break}
                        }
                        continue;
                    }
                    let cb=state.borrow().1;cb.call(event);
                }
                if !alive.get(){break}
                if !reload&&!ready&&active.id!=good.id{rejected.insert(active.id.clone());active=good.clone();reload=true;}
                if !reload{break}
                replace=true;
            }
        });
    });

    use_effect(use_reactive((&snapshot,),move |(snap,)| {
        let js=format!("const h=document.getElementById('r2-source-host');if(h?.dataset.owner==='{owner}'){{if(window.__viSourceR2?.owner==='{owner}')window.__viSourceR2.update({snap});else h.__viSourcePendingSnapshot={snap};}}");
        let _=document::eval(&js);
    }));
    use_drop(move || {alive.set(false);let _=document::eval(&format!("if(window.__viSourceR2?.owner==='{owner}')window.__viSourceR2.dispose();"));});
    let state=snapshot.get("state").and_then(Value::as_str).unwrap_or("offline");
    let enabled=snapshot.get("canSend").and_then(Value::as_bool).unwrap_or(false);
    let count=snapshot.get("messages").and_then(Value::as_array).map_or(0,Vec::len);
    rsx! { div { id:"r2-source-host", "inert": "", "data-owner":"{owner}", "data-authority-state":state, "data-authority-send":if enabled {"1"} else {"0"}, "data-authority-message-count":"{count}", dangerous_inner_html:SOURCE_WINDOW } }
}
/// R2 exact source glyph semantics; the r41 picker retains its existing six.
pub const R2_SOURCE_REACTIONS:[(char,&str);6]=[('❤',"heart"),('👍',"thumb"),('✨',"spark"),('☺',"smile"),('🤔',"think"),('🔥',"flame")];
pub fn source_reaction_allowed(emoji:char)->bool {
    R2_SOURCE_REACTIONS.iter().any(|(v,_)|*v==emoji)||crate::EMOJI.contains(&emoji)
}
mod q6;
mod q17;
mod rich;
pub(crate) use q6::{q6_projection,Q6Inputs};
pub(crate) use q17::q17_live_projection;
/// Existing Rust safe Markdown parser remains the base parser. The source DOM
/// renderer receives typed nodes rather than executable HTML or arbitrary URLs.
pub fn markdown_projection(text:&str)->Value {
    use crate::markdown::{parse_blocks,parse_inline,Block,Inline};use serde_json::json;
    fn inline(xs:Vec<Inline>)->Vec<Value>{xs.into_iter().map(|x|match x{
        Inline::Text(t)=>json!({"kind":"text","text":t}),Inline::Code(t)=>json!({"kind":"code","text":t}),
        Inline::Strong(t)=>json!({"kind":"strong","children":inline(t)}),Inline::Emphasis(t)=>json!({"kind":"em","children":inline(t)}),Inline::Strike(t)=>json!({"kind":"s","children":inline(t)}),
        Inline::Link{href,label,external_image}=>json!({"kind":"link","href":href,"children":inline(label),"externalImage":external_image}),
    }).collect()}
    Value::Array(parse_blocks(text).into_iter().flat_map(|x|{if let Block::Paragraph(t)=&x{return rich::paragraph_projection(t,inline);}vec![match x{
        Block::Paragraph(_)=>unreachable!(),
        Block::Heading{level,text}=>json!({"kind":"heading","level":level,"children":inline(parse_inline(&text))}),
        Block::Quote(t)=>json!({"kind":"blockquote","children":inline(parse_inline(&t))}),
        Block::List{ordered,items}=>json!({"kind":"list","ordered":ordered,"items":items.into_iter().map(|t|inline(parse_inline(&t))).collect::<Vec<_>>()}),
        Block::Code{lang,text,closed}=>json!({"kind":"code","tokens":rich::code_tokens(&lang,&text),"lang":lang,"text":text,"closed":closed}),Block::Rule=>json!({"kind":"hr"}),
    }]}).collect())
}
/// Routine success has an existing source affordance (receipt, quote bar, reaction badge, image or empty state).
/// Keep it as a live announcement, never expand the original 52px composer. Copy/action details use the existing source toast.
pub fn source_announcement_toast(value:&str)->Option<String> {
    let v=value.trim();
    if v=="已复制这条消息" {Some("已复制消息".into())}
    else if v.starts_with("动作已执行：")||v.starts_with("动作已执行（重复回执）："){Some(v.to_owned())}
    else{None}
}
pub fn source_visible_announcement(value:&str)->bool {
    let v=value.trim(); !v.is_empty()&&!matches!(v,"已发送"|"已读"|"已引用这条消息"|"已取消引用"|"已选中这条消息"|"已加表情回应"|"已撤销表情回应"|"已开一条新会话"|"图片已核验")&&source_announcement_toast(v).is_none()
}
