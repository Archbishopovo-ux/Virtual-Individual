use dioxus::prelude::*;
use serde_json::{json,Value};
use crate::r2_source::R2SourceView;
const SCOPE:&str="first-use";
#[derive(Clone,Default,Debug,PartialEq,Eq)]
pub struct FirstUseState{pub draft:String,pub choosing:bool,pub selected:Option<usize>,pub finished:bool,pub pinned:bool,pub blocked:bool,pub retry:bool,pub connect_first:bool,pub connection_blocked:bool}
#[derive(Debug,PartialEq,Eq)]
pub enum FirstUseEvent{None,Close,Drag,Pin(bool),Finish(Value)}
pub fn valid_request(q:&Value)->bool{
 if q["schema"]!="vi-first-use-window/1"{return false}
 let recovery=q["recovery"].as_str();
 if !q["connectFirst"].is_null()&&!q["connectFirst"].is_boolean(){return false}
 let connect_first=q["connectFirst"]==true; if connect_first&&(recovery.is_some()||!q["preferredIndex"].is_null()){return false}
 if recovery.is_some(){if !matches!(recovery,Some("retry"|"blocked"|"connection-blocked"))||!q["initialDraft"].as_str().is_some_and(|s|s.len()<=8192&&!s.contains('\0')){return false}}else if !q["initialDraft"].is_null()||!q["recovery"].is_null(){return false}
 let Some(rs)=q["routes"].as_array().filter(|r|r.len()<=16)else{return false};
 if recovery==Some("retry")&&(rs.len()!=1||q["preferredIndex"]!=0){return false}
 if matches!(recovery,Some("blocked"|"connection-blocked"))&&(!rs.is_empty()||!q["preferredIndex"].is_null()){return false}
 if connect_first&&(rs.is_empty()||!rs.iter().all(|r|matches!(r["provider"].as_str(),Some("deepseek-account"|"deepseek-official")))){return false}
 if recovery==Some("connection-blocked")&&q["initialDraft"]!=""{return false}
 rs.iter().all(|r|r.as_object().is_some_and(|m|m.len()==3)&&["provider","model","costNotice"].iter().all(|k|r[k].as_str().is_some_and(|s|!s.trim().is_empty()&&s.len()<=512&&!s.chars().any(char::is_control))))
 &&(q["preferredIndex"].is_null()||q["preferredIndex"].as_u64().is_some_and(|i|i<rs.len() as u64))
}
impl FirstUseState{
 pub fn from_request(q:&Value)->Self{let mut s=Self::default();if valid_request(q){s.blocked=q["recovery"]=="blocked";s.retry=q["recovery"]=="retry";s.connect_first=q["connectFirst"]==true;s.connection_blocked=q["recovery"]=="connection-blocked";if s.connect_first{s.choosing=true;}if let Some(d)=q["initialDraft"].as_str(){s.draft=d.to_owned()}}s}
 pub fn snapshot(&self)->Value{json!({"scope":SCOPE,"state":"empty","connection":"","pinned":self.pinned,"draft":self.draft,"messages":[],"attachments":[],"canSend":!self.blocked&&!self.connect_first&&!self.choosing&&!self.finished&&!self.draft.trim().is_empty(),"normalEmptyReady":self.draft.trim().is_empty(),"stopReady":false,"queuePresent":false,"attachmentIngress":false,"attachmentCommand":false,"queueMode":false,"modelReady":false,"models":[],"sendTitle":if self.blocked{"暂不可发送"}else if self.retry{"重试连接"}else{"发送"}})}
 fn finish(&mut self,q:&Value,i:usize)->FirstUseEvent{
  if self.finished||(!self.connect_first&&self.draft.trim().is_empty())||(self.connect_first&&!self.draft.is_empty())||!valid_request(q)||i>=q["routes"].as_array().unwrap().len(){return FirstUseEvent::None}
  self.finished=true;FirstUseEvent::Finish(json!({"schema":"vi-first-use-choice/1","index":i,"draft":self.draft}))
 }
 pub fn intent(&mut self,q:&Value,v:&Value)->FirstUseEvent{
  if self.finished||v["scope"]!=SCOPE{return FirstUseEvent::None}
  match v["kind"].as_str(){
   Some("close")=>FirstUseEvent::Close,
   Some("escape") if self.choosing=>{self.cancel();FirstUseEvent::None},
   _ if self.choosing=>FirstUseEvent::None,
   Some("drag")=>FirstUseEvent::Drag,Some("pin")=>{self.pinned=!self.pinned;FirstUseEvent::Pin(self.pinned)},
   Some("draft") if !self.blocked&&!self.connect_first=>{if let Some(t)=v["text"].as_str().filter(|s|s.len()<=8192&&!s.contains('\0')){self.draft=t.to_owned()}FirstUseEvent::None},
   Some("send") if !self.blocked&&!self.connect_first&&!self.draft.trim().is_empty()&&valid_request(q)=>{if let Some(i)=q["preferredIndex"].as_u64(){return self.finish(q,i as usize)}self.choosing=true;self.selected=None;FirstUseEvent::None},
   _=>FirstUseEvent::None
  }
 }
 pub fn choose(&mut self,q:&Value,i:usize){if self.choosing&&!self.finished&&valid_request(q)&&i<q["routes"].as_array().unwrap().len(){self.selected=Some(i)}}
 pub fn cancel(&mut self){if !self.finished{self.choosing=false;self.selected=None}}
 pub fn confirm(&mut self,q:&Value)->FirstUseEvent{if self.choosing{if let Some(i)=self.selected{return self.finish(q,i)}}FirstUseEvent::None}
}
pub const CSS:&str=include_str!("styles/first_use.css");
#[component]
pub fn FirstUseView(request:Value,#[props(default)] stage:String,on_finish:EventHandler<Value>,on_close:EventHandler<()>,on_drag:EventHandler<()>,on_pin:EventHandler<bool>)->Element{
 let mut state=use_signal(||FirstUseState::from_request(&request));
 if state.read().connection_blocked{return rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",h2{"连接未完成"} p{"当前未连接模型服务。没有发送任何消息。关闭后可重新打开 VI 继续登录。"} footer{button{class:"connection-primary",onclick:move |_|on_close.call(()),"关闭"}}}}}}
 if state.read().blocked{return rsx!{ReadOnlyDraft{text:state.read().draft.clone(),on_close}}}
 if state.read().connect_first&&state.read().finished{
  let (title,body)=match stage.as_str(){"browser"=>("等待账号授权","请在浏览器完成 DeepSeek 官方授权，VI 将自动继续，不必点击官方桌面链接。"),"verifying"=>("正在验证连接","正在核实账号与模型连接。尚未发送任何消息。"),"closing"=>("正在打开 VI","连接已验证，即将进入你的 VI。"),"failed"=>("连接未完成","你可以关闭并重新打开 VI 重试。没有发送任何消息。"),_=>("正在连接 DeepSeek","正在准备本地个体与官方连接。尚未发送任何消息。")};
  return rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",role:"status",h2{"{title}"} p{"{body}"} footer{button{class:"connection-secondary",onclick:move |_|on_close.call(()),if stage=="failed"{"关闭"}else{"取消"}}}}}}}
 if state.read().connect_first{
  let routes=request["routes"].as_array().cloned().unwrap_or_default();
  return rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",role:"dialog",aria_modal:"true",aria_label:"连接模型",
  h2{"连接 DeepSeek"} p{"先连接模型服务，再开始与你的 VI 交流。领养免费，推理按服务实际使用计费。"}
  footer{
   for (i,r) in routes.iter().enumerate(){ {let rq=request.clone();let account=r["provider"]=="deepseek-account";rsx!{button{class:if account{"connection-primary"}else{"connection-secondary"},onclick:move |_|{
    state.write().choose(&rq,i);if let FirstUseEvent::Finish(v)=state.write().confirm(&rq){on_finish.call(v)}
   },if account{"登录 DeepSeek 账号"}else{"使用 API Key"}}}} }
   button{class:"connection-secondary",onclick:move |_|on_close.call(()),"取消"}
  }}}}
 }
 let iq=request.clone();let cq=request.clone();let fq=request.clone();
 let mut snap=state.read().snapshot();
 if request["recovery"]=="retry"{snap["notice"]=json!("连接窗口启动失败，草稿已保留。发送键现在仅重试连接。")}else if request["recovery"]=="blocked"{snap["notice"]=json!("暂时无法启动，草稿仍在这里。可以复制后关闭，当前没有可安全重试的连接。")}
 let choosing=state.read().choosing;let selected=state.read().selected;
 let routes=request["routes"].as_array().cloned().unwrap_or_default();
 rsx!{
  style{"{CSS}"}
  div{id:"vi-first-use-shell","inert":if choosing{Some("")}else{None::<&str>},
   R2SourceView{snapshot:snap,on_intent:move|v:Value|{
    match state.write().intent(&iq,&v){FirstUseEvent::Finish(v)=>on_finish.call(v),FirstUseEvent::Close=>on_close.call(()),FirstUseEvent::Drag=>on_drag.call(()),FirstUseEvent::Pin(v)=>on_pin.call(v),_=>{}}
   }}
  }
  if choosing{
   div{id:"vi-first-use-connect",role:"dialog",aria_modal:"true",aria_label:"连接模型",
    section{
     h2{"连接模型"}
     p{"第一次交流前，需要选择可用的模型连接。领养本身免费，模型服务费用由提供方决定。"}
     if routes.is_empty(){p{"还没有可用连接。先保留这句话，配置连接后再继续。"}}
     for (i,r) in routes.iter().enumerate(){
      {let cq=cq.clone();rsx!{button{class:"first-use-route",aria_pressed:selected==Some(i),onclick:move |_|state.write().choose(&cq,i),
       strong{{match r["provider"].as_str(){Some("deepseek-account")=>"DeepSeek 账号登录".to_owned(),Some("deepseek-official")=>"DeepSeek API Key".to_owned(),_=>format!("{} / {}",r["provider"].as_str().unwrap_or(""),r["model"].as_str().unwrap_or(""))}}}
       small{{r["costNotice"].as_str().unwrap_or("")}}
      }}}
     }
     footer{
      button{onclick:move |_|state.write().cancel(),"稍后"}
      button{class:"first-use-primary",disabled:selected.is_none(),onclick:move |_|{
       if let FirstUseEvent::Finish(v)=state.write().confirm(&fq){on_finish.call(v)}
      },"连接并继续"}
     }
    }
   }
  }
 }
}

#[component]
pub fn ConnectionBackdrop()->Element{
 let snapshot=json!({"scope":"setup","state":"empty","connection":"","pinned":false,"draft":"","messages":[],"attachments":[],"canSend":false,"normalEmptyReady":false,"stopReady":false,"queuePresent":false,"attachmentIngress":false,"attachmentCommand":false,"queueMode":false,"modelReady":false,"models":[],"sendTitle":"发送"});
 rsx!{div{id:"vi-connection-background","inert":"",R2SourceView{snapshot,on_intent:move|_:Value|{}}}}
}
#[component]
pub fn ReadOnlyDraft(text:String,on_close:EventHandler<()>)->Element{
 rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",h2{"消息尚未发送"} p{"连接未完成，草稿已保留。你可以复制后关闭。"} textarea{class:"connection-draft",readonly:true,value:text} footer{button{class:"connection-primary",onclick:move |_|on_close.call(()),"关闭"}}}}}
}
#[component]
pub fn ConnectionView(model:String,#[props(default)] status:String,on_finish:EventHandler<Value>,on_close:EventHandler<()>)->Element{
 let mut key=use_signal(String::new);
 let mut sent=use_signal(||false);
 if status=="uncertain"{return rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",h2{"凭据清理待确认"} p{"无法确认本次保存或验证的结果。未自动删除或重写。请在该个体的 DSH 凭据管理中核对。"} footer{button{class:"connection-secondary",onclick:move |_|on_close.call(()),"关闭"}}}}}}
 if status=="account"||status=="account-wait"{let waiting=status=="account-wait";return rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",h2{if waiting{"等待账号授权"}else{"连接 DeepSeek 账号"}} p{if waiting{"请在浏览器完成官方授权，然后返回此窗继续。草稿尚未发送。"}else{"通过 DeepSeek 官方网页登录并授权本地个体。领养免费，模型费用按账号实际使用计费。"}} footer{button{class:"connection-primary",onclick:move |_|on_finish.call(json!({"consent":true,"method":if waiting{"account-complete"}else{"account"}})),if waiting{"我已完成授权"}else{"打开 DeepSeek 登录"}} button{class:"connection-secondary",onclick:move |_|on_close.call(()),"取消"}}}}}}
 let replace=status=="revoked";
 rsx!{style{"{CSS}"} ConnectionBackdrop{} div{id:"vi-connection-page",section{class:"connection-card",
 h2{"连接 DeepSeek API"}
 p{"模型 {model} · 交流和记忆处理使用同一连接，按服务商标准计费。"}
 if replace{p{"服务商拒绝了已保存的密钥（401）。未删除或重试。可取消保留，或明确替换此个体的 DSH 密钥，下次打开时验证。"}}else{p{"只在这个个体的 DSH 本地文件中保存密钥。确认后将向 api.deepseek.com 查询模型列表，重开时重新检查。不会发送草稿。"}}
 label{class:"connection-field","API 密钥" input{r#type:"password",autocomplete:"off",spellcheck:"false",maxlength:"512",oninput:move|e|key.set(e.value())}}
 footer{
 button{class:"connection-primary",disabled:sent()||key.read().is_empty(),onclick:move |_|{
   if !sent(){sent.set(true);let value=std::mem::take(&mut *key.write());on_finish.call(json!({"consent":true,"replace":replace,"key":value}));}
 },{if replace{"确认替换已保存的密钥"}else{"同意保存并验证"}}}
 button{class:"connection-secondary",onclick:move |_|on_close.call(()),"取消"}
 }}}
 }
}
