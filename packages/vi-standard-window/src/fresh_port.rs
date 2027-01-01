use std::{fs,path::{Path,PathBuf},collections::{BTreeMap,BTreeSet}};
use serde_json::{Value,json};
use sha2::{Sha256,Digest};
use crate::transport::{CoreError,DshHostClient,DshProtocol,random_hex};
use crate::r2_source::{markdown_projection,q17_live_projection};
use crate::{ws::FollowSocket,live_follow::LiveFollow};
use std::time::{Duration,Instant};
use chrono::{Local,TimeZone};
use crate::read_receipts::proven_reads;
use crate::bound_media::Media;
use crate::content::{Picture,PictureSession,PictureDelivery};
use base64::{Engine,engine::general_purpose::STANDARD};
type Result<T>=std::result::Result<T,CoreError>;
fn bad(s:&str)->CoreError{CoreError::Rejected(s.into())}
fn hash(b:&[u8])->String{format!("{:x}",Sha256::digest(b))}
fn read_regular(p:&Path,max:usize)->Result<Vec<u8>>{
 let st=fs::symlink_metadata(p).map_err(|_|bad("VI_BINDING_FILE"))?;
 if !st.is_file()||st.file_type().is_symlink()||st.len()>max as u64{return Err(bad("VI_BINDING_FILE"))}
 let canonical=fs::canonicalize(p).map_err(|_|bad("VI_BINDING_FILE"))?;
 let parent=fs::canonicalize(p.parent().ok_or_else(||bad("VI_BINDING_FILE"))?).map_err(|_|bad("VI_BINDING_FILE"))?;
 if canonical!=parent.join(p.file_name().ok_or_else(||bad("VI_BINDING_FILE"))?){return Err(bad("VI_BINDING_FILE"))}
 let raw=fs::read(p).map_err(|_|bad("VI_BINDING_FILE"))?;
 if raw.len()>max{return Err(bad("VI_BINDING_FILE"))}Ok(raw)
}
fn decode(raw:&[u8])->Result<Value>{serde_json::from_slice(raw).map_err(|_|bad("VI_BINDING_JSON"))}
#[derive(Clone,Debug)]
pub struct OwnerBinding{root:PathBuf,sid:String,stamp:[String;4]}
impl OwnerBinding{
 pub fn open(root:&Path)->Result<Self>{
  let root=fs::canonicalize(root).map_err(|_|bad("VI_ROOT_INVALID"))?;
  let names=["individual.json","creation.complete","principal.json","identity-sessions.json"];
  let raw=names.map(|n|read_regular(&root.join(n),16384)).into_iter().collect::<Result<Vec<_>>>()?;
  let i=decode(&raw[0])?;let m=decode(&raw[1])?;let p=decode(&raw[2])?;let b=decode(&raw[3])?;
  let sid=i["sessionId"].as_str().filter(|v|v.starts_with("session-")&&v.len()==44).ok_or_else(||bad("VI_OWNER_BINDING"))?;
  let id=i["id"].as_str().filter(|v|v.starts_with("vi-")&&v.len()==39).ok_or_else(||bad("VI_OWNER_BINDING"))?;
  let slots=b["sessions"].as_object().ok_or_else(||bad("VI_OWNER_BINDING"))?;
  if i["schema"]!="vi-individual/1"||m["schema"]!="vi-individual-created/1"||m["id"]!=id||m["sessionId"]!=sid||root.file_name().and_then(|v|v.to_str())!=Some(id)||
    p!=json!({"schema":"vi-principal/v2","version":2,"identityId":"owner","role":"owner"})||
    b["schema"]!="vi-identity-sessions/v1"||slots.get("owner").and_then(Value::as_str)!=Some(sid)||slots.get("guest").and_then(Value::as_str)==Some(sid)||
    slots.keys().any(|k|k!="owner"&&k!="guest"){return Err(bad("VI_OWNER_BINDING"))}
  let stamp=[hash(&raw[0]),hash(&raw[1]),hash(&raw[2]),hash(&raw[3])];
  Ok(Self{root,sid:sid.into(),stamp})
 }
 pub fn valid(&self)->bool{Self::open(&self.root).is_ok_and(|n|n.sid==self.sid&&n.stamp==self.stamp)}
 pub fn session(&self)->&str{&self.sid}
}
#[derive(Default)]
struct Turn{started:bool,start_seq:u64,end_seq:u64,human:bool,initiative:Option<(String,String)>,mixed:bool,tool:bool,end:Option<String>,last_reply:Option<(u64,String,Value)>}
fn text(m:&Value)->String{m["content"].as_array().map(|xs|xs.iter().filter(|b|b["type"]=="text").filter_map(|b|b["text"].as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default()}
fn row(seq:u64,role:&str,body:&str)->Value{json!({"id":seq.to_string(),"role":role,"text":body,"markdown":markdown_projection(body),"q17":if role=="theirs"{q17_live_projection(body,false)}else{None},"quote":null,"day":null,"time":"","receipt":null,"reactable":false,"reactions":[],"picture":null,"actions":[],"actionTitle":null})}
fn release_ok(b:&OwnerBinding,turn:u64,seq:u64,epoch:&str,input:&str,assistant:&str)->bool{
 let name=format!("{}.json",hash(serde_json::to_string(&json!([b.sid,seq])).unwrap_or_default().as_bytes()));
 let dir=b.root.join("initiative-releases");let Ok(st)=fs::symlink_metadata(&dir)else{return false};
 if !st.is_dir()||st.file_type().is_symlink(){return false}
 let Ok(raw)=read_regular(&dir.join(name),8192)else{return false};let Ok(v)=decode(&raw)else{return false};
 v==json!({"schema":"vi-initiative-release/1","sessionId":b.sid,"sequence":seq,"hostEpoch":epoch,"turn":turn,"inputId":input,"assistantId":assistant})
}
#[derive(Clone,Debug)]
pub struct Projection{pub rows:Vec<Value>,pub active_turn:Option<u64>,pub active_human:Option<u64>,pub cursor:u64,pub more:bool,pub input_rpcs:BTreeSet<String>,media_refs:BTreeMap<u64,Value>,model:Option<Value>}
fn project(page:&Value,b:&OwnerBinding,cut:Option<u64>)->Result<Projection>{
 let cursor=page["cursor"].as_u64().ok_or_else(||bad("VI_EVENTS_CURSOR"))?;
 let more=page["hasMore"].as_bool().ok_or_else(||bad("VI_EVENTS_CURSOR"))?;
 if cut.is_some_and(|x|cursor>x)||page.get("sessionId").is_some_and(|v|v!=b.session()){return Err(bad("VI_EVENTS_SCOPE"))}
 let records=page["records"].as_array().ok_or_else(||bad("VI_EVENTS_RECORDS"))?;
 let mut media=Media::default();media.tag=Some(hash(serde_json::to_string(&json!([b.stamp[2],b.sid])).unwrap_or_default().as_bytes()));let mut media_refs=BTreeMap::new();let mut selected_model:Option<(u64,Value)>=None;
 let mut turns:BTreeMap<u64,Turn>=BTreeMap::new();let mut rows=BTreeMap::new();let mut current=None;let mut seen=BTreeSet::new();let mut input_rpcs=BTreeSet::new();let mut times:BTreeMap<u64,i64>=BTreeMap::new();
 for r in records{
  if r["type"]!="event"{return Err(bad("VI_EVENTS_RECORD"))}
  let e=&r["event"];let seq=e["seq"].as_u64().ok_or_else(||bad("VI_EVENTS_SEQ"))?;
  if seq>cursor||!seen.insert(seq)||[r.get("sessionId"),e.get("sessionId"),e.pointer("/data/sessionId"),e.pointer("/data/message/sessionId")].into_iter().flatten().any(|v|v!=b.session()){return Err(bad("VI_EVENTS_SCOPE"))}
  let kind=e["type"].as_str().ok_or_else(||bad("VI_EVENTS_TYPE"))?;let d=&e["data"];let turn=d["turn"].as_u64().or(current);if let Some(ms)=e["time"].as_i64().filter(|v|*v>0){times.insert(seq,ms);}
  media.observe(seq,kind,d);
  let route=if kind=="model/selection"{Some(d)}else if kind=="request/header"{d.pointer("/header/config")}else{None};if let Some(v)=route.and_then(model_route){if selected_model.as_ref().is_none_or(|(n,_)|*n<seq){selected_model=Some((seq,v));}}
  match kind{
   "turn/start"=>{let t=d["turn"].as_u64().ok_or_else(||bad("VI_TURN"))?;current=Some(t);let s=turns.entry(t).or_default();s.started=true;s.start_seq=seq;},
   "user/message"=>{let m=d.get("message").unwrap_or(d);let source=m.pointer("/source/kind").and_then(Value::as_str);
    let Some(t)=turn else{continue};let state=turns.entry(t).or_default();match source{
      Some("user")|Some("user-rpc")=>{if let Some(id)=m.pointer("/source/rpcId").and_then(Value::as_str).filter(|x|!x.is_empty()&&x.len()<=512){input_rpcs.insert(id.to_owned());}state.human=true;state.mixed|=state.initiative.is_some();let body=text(m);let mut pics=m["content"].as_array().into_iter().flatten().filter(|b|b["type"]=="image").filter_map(|b|b.get("attachment"));let image=pics.next().filter(|_|pics.next().is_none()).filter(|a|a["mediaType"]=="image/png"&&a["attachmentId"].as_str().is_some_and(|v|v.starts_with("sha256:")&&v.len()==71)&&a["bytes"].as_u64().is_some_and(|n|n>0&&n<=8*1024*1024));if let Some(a)=image{media_refs.insert(seq,a.clone());}if !body.trim().is_empty()||image.is_some(){rows.insert(seq,(t,row(seq,"mine",if body.trim().is_empty(){"图片暂不可用"}else{&body})));}},
      Some("vi-initiative")=>{state.mixed|=state.human||state.initiative.is_some();if let (Some(ep),Some(id))=(m.pointer("/source/hostEpoch").and_then(Value::as_str),m["id"].as_str()){state.initiative=Some((ep.into(),id.into()));}else{state.mixed=true;}},
      _=>{},
    }},
   "tool/call"=>if let Some(t)=turn{turns.entry(t).or_default().tool=true;},
   "assistant/message"=>{let Some(t)=turn else{continue};let m=&d["message"];
    if e["surfaceOp"]!="append"||m["role"]!="assistant"||m.pointer("/source/kind")!=Some(&json!("model"))||d["interrupted"]==true||["hidden","visibility","preset","worker","private"].iter().any(|k|e.get(k).is_some()){continue}
    let body=text(m);if body.trim().is_empty(){continue}
    let state=turns.entry(t).or_default();
    if let Some(id)=m["id"].as_str(){state.last_reply=Some((seq,id.into(),row(seq,"theirs",&body)));}
    if state.human&&!state.mixed{rows.insert(seq,(t,row(seq,"theirs",&body)));}
   },
   "turn/end"=>if let Some(t)=turn{let s=turns.entry(t).or_default();s.end_seq=seq;s.end=d.pointer("/reason/kind").and_then(Value::as_str).map(str::to_owned);if current==Some(t){current=None;}},
   _=>{}
  }
 }
 let active_human=current.filter(|t|turns.get(t).is_some_and(|s|s.started&&s.human&&!s.mixed));
 rows.retain(|_,(t,v)|v["role"]=="mine"||turns.get(t).is_some_and(|s|s.started&&s.human&&!s.mixed));
 for (t,s) in turns{
  if s.started&&s.human&&!s.mixed&&s.end.as_deref()==Some("completed"){if let Some((seq,a))=media.resolve(b.session(),t,s.start_seq,s.end_seq){media_refs.insert(seq,a);rows.insert(seq,(t,row(seq,"theirs","图片暂不可用")));}}
  if s.started&&!s.human&&!s.mixed&&!s.tool&&s.end.as_deref()==Some("completed"){
   if let (Some((epoch,input)),Some((seq,id,v)))=(s.initiative,s.last_reply){
    if v["text"].as_str().is_some_and(|x|!x.trim().eq_ignore_ascii_case("SILENT"))&&release_ok(b,t,seq,&epoch,&input,&id){rows.insert(seq,(t,v));}
   }
  }
 }
 let read=proven_reads(records);let mut last_day=None::<String>;let mut visible=Vec::new();
 for (seq,(_,mut v)) in rows{
  if let Some(dt)=times.get(&seq).and_then(|ms|Local.timestamp_millis_opt(*ms).single()){
   let day=dt.format("%Y-%m-%d").to_string();v["time"]=json!(dt.format("%H:%M").to_string());if last_day.as_ref()!=Some(&day){v["day"]=json!(day);last_day=Some(day);}
  }
  if v["role"]=="mine"&&read.contains(&seq){v["receipt"]=json!("已读");}
  visible.push(v);
 }
 Ok(Projection{rows:visible,active_turn:current,active_human,cursor,more,input_rpcs,media_refs,model:selected_model.map(|(_,v)|v)})
}
#[derive(Clone,Default)]
struct History{records:BTreeMap<u64,Value>,cursor:u64,more:bool,paged:bool,bytes:usize}
impl History{
 fn first(&self)->Option<u64>{self.records.keys().copied().find(|x|*x>0)}
 fn insert(&mut self,page:&Value)->Result<()>{
  for rec in page["records"].as_array().ok_or_else(||bad("VI_HISTORY_RECORDS"))?{
   let n=rec.pointer("/event/seq").and_then(Value::as_u64).ok_or_else(||bad("VI_HISTORY_SEQ"))?;
   if let Some(old)=self.records.get(&n){if old!=rec{return Err(bad("VI_HISTORY_REPLACED"));}}else{self.bytes=self.bytes.saturating_add(rec.to_string().len());self.records.insert(n,rec.clone());}
  }
  // Bounded retained view, not an independent persisted history database.
  if self.records.len()>20000||self.bytes>64*1024*1024{return Err(bad("VI_HISTORY_LIMIT"))}Ok(())
 }
 fn combined(&self)->Value{json!({"cursor":self.cursor,"hasMore":self.more,"records":self.records.values().collect::<Vec<_>>()})}
}
fn model_route(v:&Value)->Option<Value>{
 let p=v["provider"].as_str()?;let m=v["model"].as_str()?;
 let valid=|x:&str|!x.is_empty()&&x.len()<=128&&!x.chars().any(char::is_control);
 if !valid(p)||!valid(m){return None}
 let mut route=json!({"provider":p,"model":m});
 if let Some(e)=v.get("reasoningEffort"){let e=e.as_str()?;if !valid(e){return None}route["reasoningEffort"]=json!(e);}
 Some(route)
}
pub struct FreshPort{binding:OwnerBinding,client:DshHostClient,generation:u64,projection:Option<Projection>,pending:Option<(u64,String)>,revoked:bool,connected:bool,history:History,history_limit:u32,follow:Option<FollowSocket>,follow_id:String,live:LiveFollow,next_follow:Instant,pictures:BTreeMap<String,Value>,draft_image:Option<Value>,model_choices:Vec<Value>,initial_model:Option<Value>,selected_model:Option<Value>,model_proposal:Option<(u64,Value)>}
impl FreshPort{
 pub fn open(root:&Path,origin:&str,token:&str)->Result<Self>{Self::open_with_limit(root,origin,token,200)}
 pub fn open_with_limit(root:&Path,origin:&str,token:&str,history_limit:u32)->Result<Self>{if !(1..=200).contains(&history_limit){return Err(bad("VI_HISTORY_LIMIT"))}
  let binding=OwnerBinding::open(root)?;
  if !origin.starts_with("http://127.0.0.1:")||!origin["http://127.0.0.1:".len()..].parse::<u16>().is_ok_and(|n|n>0)||token.len()!=43||!token.bytes().all(|x|x.is_ascii_alphanumeric()||x==b'-'||x==b'_'){return Err(bad("VI_HOST_CARRIER"))}
  let client=DshHostClient::new_for_protocol(origin,token,DshProtocol::Alpha0411)?;
  Ok(Self{binding,client,generation:1,projection:None,pending:None,revoked:false,connected:false,history:History::default(),history_limit,follow:None,follow_id:String::new(),live:LiveFollow::default(),next_follow:Instant::now(),pictures:BTreeMap::new(),draft_image:None,model_choices:Vec::new(),initial_model:None,selected_model:None,model_proposal:None})
 }
 fn check_owner(&mut self)->Result<()>{
  if self.revoked||!self.binding.valid(){if !self.revoked{self.generation=self.generation.saturating_add(1);}self.revoked=true;self.projection=None;self.pending=None;self.history=History::default();self.pictures.clear();self.draft_image=None;self.model_choices.clear();self.initial_model=None;self.selected_model=None;self.model_proposal=None;self.connected=false;self.reset_follow();return Err(bad("VI_OWNER_REVOKED"))}Ok(())
 }
 fn adopt_tail(&mut self,page:&Value)->Result<Projection>{
  let incoming=project(page,&self.binding,None)?;
  if self.history.paged&&incoming.cursor<self.history.cursor{return self.projection.clone().ok_or_else(||bad("VI_HISTORY_STALE"))}
  let mut staged=if self.history.paged{self.history.clone()}else{History::default()};
  let first=page["records"].as_array().and_then(|rows|rows.iter().filter_map(|x|x.pointer("/event/seq").and_then(Value::as_u64)).filter(|x|*x>0).min());
  if self.history.paged{
   // Reconcile a new tail that began beyond our prior proved cursor. Bounded
   // backward page fetch, no re-send, commit only after continuity is proven.
   let mut edge=first.unwrap_or(staged.cursor);let base_cursor=staged.cursor;
   for _ in 0..4{
    if edge<=base_cursor.saturating_add(1){break}
    let cut=edge.saturating_sub(1);let b=&self.binding;
    let extra=self.client.rpc_inner("session/events",json!({"request":{"address":{"kind":"session","sessionId":b.session()},"throughSeq":cut,"maxMessages":200}}),false,Some(&||b.valid()))?;
    project(&extra,b,Some(cut))?;
    let n=extra["records"].as_array().and_then(|rows|rows.iter().filter_map(|x|x.pointer("/event/seq").and_then(Value::as_u64)).filter(|x|*x>0).min()).filter(|n|*n<edge).ok_or_else(||bad("VI_HISTORY_TAIL_GAP"))?;
    staged.insert(&extra)?;edge=n;
   }
   if edge>base_cursor.saturating_add(1){return Err(bad("VI_HISTORY_TAIL_GAP"))}
  }else{
   staged.more=incoming.more;
   // A deliberately short tail can start mid-turn. Acquire bounded preceding
   // leaves before giving up on its latest visible human/assistant pair.
   if incoming.more&&incoming.rows.is_empty(){
    let mut edge=first.unwrap_or(0);
    for _ in 0..2{
     if edge<=1{break}let cut=edge-1;let b=&self.binding;
     let extra=self.client.rpc_inner("session/events",json!({"request":{"address":{"kind":"session","sessionId":b.session()},"throughSeq":cut,"maxMessages":self.history_limit}}),false,Some(&||b.valid()))?;
     let older=project(&extra,b,Some(cut))?;
     let n=extra["records"].as_array().and_then(|rows|rows.iter().filter_map(|x|x.pointer("/event/seq").and_then(Value::as_u64)).filter(|x|*x>0).min()).filter(|n|*n<edge).ok_or_else(||bad("VI_HISTORY_BOUNDARY"))?;
     staged.insert(&extra)?;staged.more=older.more;edge=n;if !staged.more{break}
    }
   }
  }
  staged.cursor=incoming.cursor;staged.insert(page)?;
  let mut projected=project(&staged.combined(),&self.binding,None)?;
  self.hydrate_media(&mut projected)?;
  self.check_owner()?;
  if let Some((cursor,rpc))=self.pending.clone(){
   if projected.active_turn.is_none(){
    let mut seen=projected.input_rpcs.contains(&rpc);
    // The display page may start inside the completed turn. Probe a bounded, owner-authorized
    // earlier history range for this exact transport RPC; never treat another message as ours.
    if !seen&&projected.cursor>cursor&&self.history_limit<200{
     let b=&self.binding;
     if let Ok(proof)=self.client.rpc_inner("session/events",json!({"request":{"address":{"kind":"session","sessionId":b.session()},"maxMessages":200}}),false,Some(&||b.valid())).and_then(|v|project(&v,b,None)){seen=proof.input_rpcs.contains(&rpc);}
    }
    self.check_owner()?;if seen{self.pending=None;self.draft_image=None;}
   }
  }
  if let Some(route)=projected.model.clone(){self.selected_model=Some(route);}else if !projected.more&&self.selected_model.is_none(){self.selected_model=self.initial_model.clone();}
  self.live.discard_if_settled(projected.active_turn);self.history=staged;self.projection=Some(projected.clone());self.connected=true;Ok(projected)
 }
 pub fn refresh(&mut self)->Result<Projection>{
  self.check_owner()?;let b=&self.binding;
  let page=self.client.rpc_inner("session/events",json!({"request":{"address":{"kind":"session","sessionId":b.session()},"maxMessages":self.history_limit}}),false,Some(&||b.valid()));
  match page.and_then(|page|self.adopt_tail(&page)){Ok(p)=>Ok(p),Err(e)=>{self.connected=false;self.reset_follow();self.check_owner()?;Err(e)}}
 }
 pub fn load_history(&mut self,scope:u64)->Result<()>{
  self.check_owner()?;if scope!=self.generation||!self.connected||!self.history.more{return Err(bad("VI_HISTORY_SCOPE"))}
  let first=self.history.first().filter(|s|*s>0).ok_or_else(||bad("VI_HISTORY_CURSOR"))?;
  let cut=first.saturating_sub(1);let b=&self.binding;
  let page=self.client.rpc_inner("session/events",json!({"request":{"address":{"kind":"session","sessionId":b.session()},"throughSeq":cut,"maxMessages":self.history_limit}}),false,Some(&||b.valid()))?;
  let older=project(&page,b,Some(cut))?;let mut staged=self.history.clone();staged.insert(&page)?;
  if !staged.first().is_some_and(|s|s<first){return Err(bad("VI_HISTORY_NO_PROGRESS"))}
  staged.more=older.more;staged.paged=true;
  let mut p=project(&staged.combined(),b,None)?;
  self.hydrate_media(&mut p)?;
  self.check_owner()?;self.history=staged;self.projection=Some(p);Ok(())
 }
 fn hydrate_media(&mut self,p:&mut Projection)->Result<()>{
  let mut used=0usize;let mut next=BTreeMap::new();let b=&self.binding;
  for (seq,a) in &p.media_refs{
   let key=hash(serde_json::to_string(a).unwrap_or_default().as_bytes());
   let Some(n)=a["bytes"].as_u64().filter(|n|*n<=8*1024*1024)else{continue};let cost=(n as usize).saturating_mul(4)/3+128;
   if used.saturating_add(cost)>24*1024*1024{continue}
   let pic=if let Some(v)=self.pictures.get(&key){Some(v.clone())}else{
    (||->Option<Value>{
      if !b.valid(){return None}let reply=self.client.rpc_inner("session/attachment",json!({"request":{"sessionId":b.session(),"attachment":a}}),false,Some(&||b.valid())).ok()?;
      if !b.valid()||reply["attachment"]!=*a{return None}
      let data=reply["data"].as_str()?;if data.len()>cost{return None}let bytes=STANDARD.decode(data).ok()?;
      if bytes.len() as u64!=n{return None}let id=a["attachmentId"].as_str()?;let digest=id.strip_prefix("sha256:")?;
      let picture=Picture::reference(b.session(),&b.stamp[2],id,digest,"image/png","图片附件",u32::try_from(a["width"].as_u64()?).ok()?,u32::try_from(a["height"].as_u64()?).ok()?).ok()?;
      let mut store=PictureSession::new();store.switch_session(Some(b.session()),Some(&b.stamp[2]));let req=store.register(picture.clone()).ok()?;
      store.accept_delivery(&PictureDelivery::for_request(&req,"image/png",digest,bytes)).ok()?;
      let view=store.view(&picture)?;Some(json!({"url":view.data_url(),"alt":view.alt(),"caption":null}))
    })()
   };
   if let Some(pic)=pic{if let Some(row)=p.rows.iter_mut().find(|r|r["id"]==seq.to_string()){
    row["picture"]=pic.clone();if row["text"]=="图片暂不可用"{row["text"]=json!("");row["markdown"]=json!(null);row["q17"]=json!(null);}
    used+=cost;next.insert(key,pic);
   }}
  }
  self.check_owner()?;self.pictures=next;Ok(())
 }
 fn reset_follow(&mut self){if let Some(mut socket)=self.follow.take(){socket.close();}self.live.clear();self.next_follow=Instant::now()+Duration::from_secs(1);}
 pub fn reconnect(&mut self)->Result<()> {self.check_owner()?;self.reset_follow();self.next_follow=Instant::now();self.refresh().map(|_|())}
 pub fn poll_follow(&mut self)->Result<()>{
  self.check_owner()?;
  let outcome=self.poll_follow_inner();
  if outcome.is_err(){self.reset_follow();}
  self.check_owner()?;outcome
 }
 fn poll_follow_inner(&mut self)->Result<()>{
  if self.follow.is_none(){
   if Instant::now()<self.next_follow||self.client.cookie().is_empty(){return Ok(())}
   let port=self.client.origin().strip_prefix("http://127.0.0.1:").and_then(|s|s.parse::<u16>().ok()).ok_or_else(||bad("VI_FOLLOW_ORIGIN"))?;
   self.follow_id=format!("vi-fresh-{}",random_hex(16));
   self.follow=Some(FollowSocket::open("127.0.0.1",port,self.client.cookie(),&self.follow_id,self.binding.session(),self.history_limit)?);
  }
  for _ in 0..8{
   let Some(m)=self.follow.as_mut().ok_or_else(||bad("VI_FOLLOW_UNAVAILABLE"))?.poll_json()? else{break};
   self.check_owner()?;
   if m["streamId"]!=self.follow_id{return Err(bad("VI_FOLLOW_STREAM_SCOPE"))}
   if m["type"]!="item"{return Err(bad("VI_FOLLOW_TRANSPORT_CLOSED"))}
   let v=&m["value"];
   if v.get("sessionId").is_some_and(|x|x!=self.binding.session()){return Err(bad("VI_FOLLOW_SESSION_SCOPE"))}
   match v["type"].as_str(){
    Some("snapshot")=>{
     if v.pointer("/header/id").and_then(Value::as_str)!=Some(self.binding.session()){return Err(bad("VI_FOLLOW_HEADER_SCOPE"))}
     self.adopt_tail(v)?;
     self.live.snapshot(v)?;
    },
    Some("event")=>{
     let e=&v["event"];if e.get("sessionId").is_some_and(|x|x!=self.binding.session()){return Err(bad("VI_FOLLOW_EVENT_SCOPE"))}
     // Durable events are always reconciled through the same authorized page projector.
     if matches!(e["type"].as_str(),Some("user/message"|"turn/end"|"assistant/message")){self.refresh()?;}
    },
    Some("assistant-stream")=>{
     let f=&v["frame"];if f["type"]=="start"{self.refresh()?;}
     self.live.frame(f)?;
     if f["type"]=="end"{self.refresh()?;}
    },
    Some("error"|"end")=>return Err(bad("VI_FOLLOW_ENDED")),
    _=>{}
   }
  }
  Ok(())
 }
 pub fn configure_models(&mut self,initial:&Value,choices:&Value)->Result<()>{
  self.check_owner()?;if initial.is_null()&&choices.is_null(){return Ok(())}
  let i=model_route(initial).ok_or_else(||bad("VI_MODEL_CONFIG"))?;let mut rows=vec![i.clone()];
  if let Some(c)=choices.as_array(){if c.len()>16{return Err(bad("VI_MODEL_CONFIG"))}
   for v in c{let m=model_route(v).ok_or_else(||bad("VI_MODEL_CONFIG"))?;if !rows.contains(&m){rows.push(m);}}
  }else if !choices.is_null(){return Err(bad("VI_MODEL_CONFIG"))}
  self.initial_model=Some(i);self.model_choices=rows;Ok(())
 }
 pub fn choose_model(&mut self,scope:u64,index:usize,confirm:bool)->Result<()>{
  self.check_owner()?;if scope!=self.generation||!self.connected||self.pending.is_some()||self.draft_image.is_some(){return Err(bad("VI_MODEL_SCOPE"))}
  let p=self.refresh()?;if p.active_turn.is_some(){return Err(bad("VI_TURN_BUSY"))}
  let target=self.model_choices.get(index).cloned().ok_or_else(||bad("VI_MODEL_NOT_CONFIGURED"))?;
  if self.selected_model.as_ref()==Some(&target){self.model_proposal=None;return Ok(())}
  if !confirm{self.model_proposal=Some((p.cursor,target));return Ok(())}
  if self.model_proposal.take()!=Some((p.cursor,target.clone())){return Err(bad("VI_MODEL_CONFIRM_REQUIRED"))}
  let b=&self.binding;let mut request=target.clone();request["sessionId"]=json!(b.session());
  let reply=self.client.rpc_inner("session/selectModel",json!({"request":request}),false,Some(&||b.valid()))?;
  if model_route(&reply["selected"])!=Some(target.clone()){return Err(bad("VI_MODEL_UNCONFIRMED"))}
  self.check_owner()?;self.selected_model=Some(target);Ok(())
 }
 pub fn clear_model_proposal(&mut self){self.model_proposal=None;}
 pub fn attach_png(&mut self,scope:u64,name:&str,data:&str)->Result<()>{
  self.check_owner()?;if scope!=self.generation||!self.connected||self.pending.is_some()||self.projection.as_ref().is_none_or(|p|p.active_turn.is_some())||self.draft_image.is_some(){return Err(bad("VI_ATTACHMENT_SCOPE"))}
  if name.is_empty()||name.len()>240||name.trim()!=name||name.contains(['/', '\\', ':'])||name.chars().any(char::is_control)||!name.to_ascii_lowercase().ends_with(".png")||data.len()>12*1024*1024{return Err(bad("VI_ATTACHMENT_INVALID"))}
  let bytes=STANDARD.decode(data).map_err(|_|bad("VI_ATTACHMENT_INVALID"))?;
  if bytes.len()<33||bytes.len()>8*1024*1024||!bytes.starts_with(b"\x89PNG\r\n\x1a\n")||&bytes[12..16]!=b"IHDR"{return Err(bad("VI_ATTACHMENT_INVALID"))}
  let w=u32::from_be_bytes(bytes[16..20].try_into().unwrap());let h=u32::from_be_bytes(bytes[20..24].try_into().unwrap());
  if w==0||h==0||w>8192||h>8192||u64::from(w)*u64::from(h)>16777216{return Err(bad("VI_ATTACHMENT_DIMENSIONS"))}
  self.check_owner()?;self.draft_image=Some(json!({"id":random_hex(16),"name":name,"meta":format!("{} B",bytes.len()),"data":data,"mediaType":"image/png"}));Ok(())
 }
 pub fn cancel_attachment(&mut self,scope:u64,id:&str)->Result<()>{
  self.check_owner()?;if scope!=self.generation||self.draft_image.as_ref().is_none_or(|v|v["id"]!=id)||self.pending.is_some(){return Err(bad("VI_ATTACHMENT_SCOPE"))}self.draft_image=None;Ok(())
 }
 pub fn send(&mut self,scope:u64,draft:&str)->Result<()>{
  self.check_owner()?;if scope!=self.generation||(draft.trim().is_empty()&&self.draft_image.is_none())||draft.len()>8192{return Err(bad("VI_SEND_SCOPE"))}
  let p=self.refresh()?;if p.active_turn.is_some()||self.pending.is_some(){return Err(bad("VI_TURN_BUSY"))}
  let mut content=Vec::new();if !draft.trim().is_empty(){content.push(json!({"type":"text","text":draft}));}
  if let Some(a)=&self.draft_image{content.push(json!({"type":"image","mediaType":a["mediaType"],"data":a["data"],"name":a["name"]}));}
  let b=&self.binding;let request_id=random_hex(16);self.pending=Some((p.cursor,request_id.clone()));
  let r=self.client.rpc_inner("session/prompt",json!({"request":{"requestId":request_id,"sessionId":b.session(),"mode":"queue","content":content,"clientTimeZone":"UTC"}}),false,Some(&||b.valid()));
  match r{Ok(v) if v["accepted"]==true=>{self.draft_image=None;Ok(())},Ok(_)=>Err(bad("VI_PROMPT_UNCONFIRMED")),Err(e)=>{if matches!(&e,CoreError::Rejected(code) if code=="DSH_RPC_session/attachment-invalid"){self.pending=None;}Err(e)}}
 }
 pub fn stop(&mut self,scope:u64,token:&str)->Result<()>{
  self.check_owner()?;if scope!=self.generation{return Err(bad("VI_STOP_SCOPE"))}
  let p=self.refresh()?;let turn=p.active_turn.ok_or_else(||bad("VI_STOP_STALE"))?;
  if token!=format!("{}:{}",scope,turn){return Err(bad("VI_STOP_STALE"))}
  let b=&self.binding;
  let r=self.client.rpc_inner("viSeenFreshTurn/cancel",json!({"request":{"sessionId":b.session(),"expectedTurn":turn,"principalDigest":b.stamp[2],"bindingsDigest":b.stamp[3],"individualDigest":b.stamp[0]}}),true,Some(&||b.valid()))?;
  if r["accepted"]!=true||r["sessionId"]!=b.session()||r["expectedTurn"]!=turn{return Err(bad("VI_STOP_ACK"))}Ok(())
 }
 pub fn snapshot(&self,draft:&str,notice:Option<&str>)->Value{
  let valid=!self.revoked&&self.binding.valid();let p=if valid{self.projection.as_ref()}else{None};
  let busy=self.pending.is_some()||p.is_some_and(|p|p.active_turn.is_some());
  let mut rows=p.map(|p|p.rows.clone()).unwrap_or_default();
  if let Some((turn,txt,ended))=self.live.visible(p.and_then(|p|p.active_human)){
   // If durable final text is already projected, do not duplicate its partial row.
   let same=rows.last().is_some_and(|r|r["role"]=="theirs"&&r["text"].as_str()==Some(txt));
   if !same{let mut m=row(0,"theirs",txt);m["id"]=json!(format!("live-{turn}"));m["streaming"]=json!(true);m["q17"]=json!(q17_live_projection(txt,true));m["streamEnded"]=json!(ended);rows.push(m);}
  }
  let attachments=if valid{self.draft_image.as_ref().map(|a|vec![json!({"id":a["id"],"name":a["name"],"meta":a["meta"]})]).unwrap_or_default()}else{Vec::new()};
  let state=if p.is_none()||!self.connected{"offline"}else if busy{"thinking"}else if rows.is_empty(){"empty"}else{"chat"};
  json!({"scope":self.generation.to_string(),"state":state,"connection":if p.is_some()&&self.connected{"已连接"}else{"没连上"},"pinned":false,"draft":if valid{draft}else{""},"quote":null,"canSend":self.connected&&p.is_some()&&!busy&&(!draft.trim().is_empty()||!attachments.is_empty()),"normalEmptyReady":self.connected&&p.is_some()&&!busy&&draft.trim().is_empty(),"sendTitle":"发送","stopReady":self.connected&&p.is_some_and(|p|p.active_turn.is_some()),"stopTurn":p.and_then(|p|p.active_turn).map(|t|format!("{}:{}",self.generation,t)),"notice":notice,"q6":null,"announcement":"","work":null,"history":p.filter(|p|p.more).map(|_|json!({"text":"更多历史","load":self.connected})),"messages":rows,"models":if valid{self.model_choices.clone()}else{Vec::new()},"currentModel":if valid{self.selected_model.clone()}else{None},"modelProposal":if valid{self.model_proposal.as_ref().and_then(|(_,m)|self.model_choices.iter().position(|x|x==m))}else{None},"modelReady":valid&&self.connected&&!busy&&attachments.is_empty()&&draft.trim().is_empty(),"attachments":attachments,"attachmentIngress":valid&&self.connected&&p.is_some()&&!busy&&self.draft_image.is_none(),"attachmentCommand":valid&&self.connected&&!busy,"queuePresent":false,"queueMode":false,"queueCancelable":false})
 }
}
