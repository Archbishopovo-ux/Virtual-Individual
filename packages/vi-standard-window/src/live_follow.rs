// Transport-independent attempt state, derived from original R27 follow logic.
// Never infer a visible human turn from a stream frame; caller must prove source in durable owner events.
use serde_json::Value;
use crate::transport::CoreError;
fn bad(s:&str)->CoreError{CoreError::Rejected(s.into())}
#[derive(Clone,Debug)]
struct Attempt{turn:u64,id:String,next_index:u64,text:String,ended:bool}
#[derive(Default,Debug)]
pub(crate) struct LiveFollow{revision:Option<u64>,active:Option<Attempt>,proven:bool}
impl LiveFollow{
 pub(crate) fn clear(&mut self){*self=Self::default()}
 pub(crate) fn snapshot(&mut self,value:&Value)->Result<(),CoreError>{
  self.clear();self.proven=true;
  let base=&value["assistantStream"];if base.is_null(){return Ok(())}
  self.revision=base["revision"].as_u64();
  if let Some(a)=base.get("activeAttempt").filter(|v|v.is_object()){
   let turn=a["turn"].as_u64().filter(|x|*x>0).ok_or_else(||bad("VI_STREAM_BASELINE"))?;
   let id=a["attemptId"].as_str().filter(|v|!v.is_empty()&&v.len()<=128).ok_or_else(||bad("VI_STREAM_BASELINE"))?;
   let index=a["nextIndex"].as_u64().ok_or_else(||bad("VI_STREAM_BASELINE"))?;
   if self.revision.is_none(){return Err(bad("VI_STREAM_BASELINE"))}
   let mut text=String::new();
   if let Some(stream)=a["stream"].as_array(){for r in stream{match r["type"].as_str(){Some("text-chunks")=>{if let Some(xs)=r["texts"].as_array(){for s in xs.iter().filter_map(Value::as_str){Self::append(&mut text,s)?}}},Some("chunk") if r.pointer("/chunk/type").and_then(Value::as_str)==Some("text-delta")=>{if let Some(s)=r.pointer("/chunk/text").and_then(Value::as_str){Self::append(&mut text,s)?}},_=>{}}}}
   self.active=Some(Attempt{turn,id:id.into(),next_index:index,text,ended:false});
  }
  Ok(())
 }
 fn append(text:&mut String,part:&str)->Result<(),CoreError>{if text.len().saturating_add(part.len())>262144{return Err(bad("VI_STREAM_TOO_LONG"))}text.push_str(part);Ok(())}
 pub(crate) fn frame(&mut self,f:&Value)->Result<(),CoreError>{
  if !self.proven{return Err(bad("VI_STREAM_UNPROVEN"))}
  let rev=f["revision"].as_u64().ok_or_else(||bad("VI_STREAM_REVISION"))?;
  let kind=f["type"].as_str().unwrap_or("");
  let reset=kind=="start"&&rev==1;
  if !reset&&self.revision.is_some_and(|r|r.checked_add(1)!=Some(rev)){return Err(bad("VI_STREAM_REVISION_GAP"))}
  match kind{
   "start"=>{let turn=f["turn"].as_u64().filter(|x|*x>0).ok_or_else(||bad("VI_STREAM_TURN"))?;let id=f["attemptId"].as_str().filter(|s|!s.is_empty()&&s.len()<=128).ok_or_else(||bad("VI_STREAM_ATTEMPT"))?;self.active=Some(Attempt{turn,id:id.into(),next_index:0,text:String::new(),ended:false});},
   "chunk"=>{let a=self.active.as_mut().ok_or_else(||bad("VI_STREAM_INACTIVE"))?;if a.ended||f["attemptId"].as_str()!=Some(a.id.as_str())||f["index"].as_u64()!=Some(a.next_index){return Err(bad("VI_STREAM_CHUNK_GAP"))}if f.pointer("/chunk/type").and_then(Value::as_str)==Some("text-delta"){let text=f.pointer("/chunk/text").and_then(Value::as_str).ok_or_else(||bad("VI_STREAM_TEXT"))?;Self::append(&mut a.text,text)?;}a.next_index=a.next_index.checked_add(1).ok_or_else(||bad("VI_STREAM_INDEX"))?;},
   "end"=>{let a=self.active.as_mut().ok_or_else(||bad("VI_STREAM_INACTIVE"))?;if f["attemptId"].as_str()!=Some(&a.id)||f["index"].as_u64()!=Some(a.next_index)||f.get("turn").is_some_and(|v|v.as_u64()!=Some(a.turn)){return Err(bad("VI_STREAM_END_GAP"))}a.ended=true;},
   _=>return Err(bad("VI_STREAM_KIND"))
  };self.revision=Some(rev);Ok(())
 }
 pub(crate) fn visible(&self,confirmed_human:Option<u64>)->Option<(u64,&str,bool)>{let a=self.active.as_ref()?;if !self.proven||Some(a.turn)!=confirmed_human||a.text.is_empty(){return None}Some((a.turn,&a.text,a.ended))}
 pub(crate) fn discard_if_settled(&mut self,active_turn:Option<u64>){if self.active.as_ref().is_some_and(|a|Some(a.turn)!=active_turn){self.active=None}}
}
#[cfg(test)]mod tests{use super::*;use serde_json::json;
#[test]fn stale_replayed_attempt_is_never_visible_after_durable_turn_ends(){
 let mut f=LiveFollow::default();
 f.snapshot(&json!({"assistantStream":{"revision":12,"activeAttempt":{"turn":7,"attemptId":"stale","nextIndex":1,"stream":[{"type":"text-chunks","texts":["already settled partial"]}]}}})).unwrap();
 assert!(f.visible(None).is_none(),"settled durable projection admits no stale text");
 f.frame(&json!({"type":"chunk","attemptId":"stale","index":1,"revision":13,"chunk":{"type":"text-delta","text":"replay"}})).unwrap();
 assert!(f.visible(None).is_none());
 assert!(f.visible(Some(8)).is_none(),"other confirmed human turn cannot receive stale text");
 f.discard_if_settled(None);assert!(f.visible(None).is_none());
}
#[test]fn exact_chunks_and_no_reasoning_or_unqualified_text(){
 let mut f=LiveFollow::default();f.snapshot(&json!({"assistantStream":null})).unwrap();
 f.frame(&json!({"type":"start","turn":1,"attemptId":"a","revision":1})).unwrap();
 f.frame(&json!({"type":"chunk","attemptId":"a","index":0,"revision":2,"chunk":{"type":"reasoning-delta","text":"hidden"}})).unwrap();assert!(f.visible(Some(1)).is_none());
 f.frame(&json!({"type":"chunk","attemptId":"a","index":1,"revision":3,"chunk":{"type":"text-delta","text":"hi"}})).unwrap();assert_eq!(f.visible(Some(1)),Some((1,"hi",false)));assert!(f.visible(None).is_none());assert!(f.visible(Some(2)).is_none());
 assert!(f.frame(&json!({"type":"chunk","attemptId":"b","index":2,"revision":4,"chunk":{"type":"text-delta","text":"wrong"}})).is_err());
 f.frame(&json!({"type":"end","attemptId":"a","index":2,"revision":4,"turn":1})).unwrap();assert_eq!(f.visible(Some(1)),Some((1,"hi",true)));f.discard_if_settled(None);assert!(f.visible(Some(1)).is_none());
}
}

