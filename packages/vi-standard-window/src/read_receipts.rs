use serde_json::Value;
use std::collections::{BTreeMap,BTreeSet};
// Read receipts prove the user's input reached a successful model stream;
// persistence alone, an arbitrary assistant row or a tool result does not count.
fn event(r:&Value)->&Value{&r["event"]}
fn seq(r:&Value)->Option<u64>{event(r)["seq"].as_u64()}
fn kind(r:&Value)->&str{event(r)["type"].as_str().unwrap_or("")}
fn d(r:&Value)->&Value{&event(r)["data"]}
fn route(v:&Value)->Option<(&str,&str)>{v["provider"].as_str().zip(v["model"].as_str()).filter(|(p,m)|!p.is_empty()&&!m.is_empty())}
pub(crate) fn proven_reads(records:&[Value])->BTreeSet<u64>{
 let ordered:BTreeMap<u64,&Value>=records.iter().filter_map(|r|seq(r).map(|s|(s,r))).collect();let mut out=BTreeSet::new();
 let mut rpc_counts=BTreeMap::<String,usize>::new();
 for r in records{if kind(r)=="user/message"&&d(r).pointer("/source/kind").and_then(Value::as_str)==Some("user"){if let Some(x)=d(r).pointer("/source/rpcId").and_then(Value::as_str).filter(|x|!x.is_empty()){*rpc_counts.entry(x.into()).or_default()+=1;}}}
 for (&start,r) in &ordered{
  if kind(r)!="turn/start"{continue}let Some(turn)=d(r)["turn"].as_u64()else{continue};
  let Some((&end,tail))=ordered.range((start+1)..).find(|(_,x)|matches!(kind(x),"turn/start"|"turn/end"))else{continue};
  if kind(tail)!="turn/end"||d(tail)["turn"].as_u64()!=Some(turn)||d(tail).pointer("/reason/kind").and_then(Value::as_str)!=Some("completed")||ordered.range(start..=end).count() as u64!=end-start+1{continue}
  let inputs:Vec<_>=ordered.range(start..=end).filter(|(_,r)|kind(r)=="user/message"&&matches!(d(r).pointer("/source/kind").and_then(Value::as_str),Some("user"|"user-rpc"|"vi-initiative"))).collect();
  if inputs.len()!=1{continue}let (&input,ir)=inputs[0];let input_data=d(ir);
  if input_data.pointer("/source/kind").and_then(Value::as_str)!=Some("user")||input_data["role"]!="user"||input_data["id"].as_str().is_none_or(str::is_empty){continue}
  let Some(rpc)=input_data.pointer("/source/rpcId").and_then(Value::as_str)else{continue};if rpc_counts.get(rpc)!=Some(&1){continue}
  for (&m,r) in ordered.range((input+1)..end){
   let v=d(r);if kind(r)!="assistant/message"||event(r)["surfaceOp"]!="append"||v["turn"].as_u64()!=Some(turn)||v.pointer("/message/source/kind").and_then(Value::as_str)!=Some("model")||v.pointer("/message/role").and_then(Value::as_str)!=Some("assistant")||v.pointer("/message/id").and_then(Value::as_str).is_none_or(str::is_empty)||["hidden","visibility","preset","presetId","worker","private"].iter().any(|k|event(r).get(*k).is_some())||!successful_read_stream(v){continue}
   let Some(step)=v["step"].as_u64().filter(|x|*x>0)else{continue};let Some((provider,model))=route(&v["message"]["source"])else{continue};
   let step_started=ordered.range((start+1)..input).any(|(_,x)|kind(x)=="step/start"&&d(x)["turn"].as_u64()==Some(turn)&&d(x)["step"].as_u64()==Some(step));
   let step_ended=ordered.range((m+1)..end).any(|(_,x)|kind(x)=="step/end"&&d(x)["turn"].as_u64()==Some(turn)&&d(x)["step"].as_u64()==Some(step));
   if !step_started||!step_ended{continue}
   let latest=ordered.range(..m).rev().find(|(_,x)|matches!(kind(x),"request/header"|"model/selection"));
   let route_ok=latest.is_none_or(|(&q,x)|{if q>=start||ordered.range(q..=m).count()as u64==m-q+1{let config=if kind(x)=="request/header"{&d(x)["header"]["config"]}else{d(x)};route(config)==Some((provider,model))}else{true}});
   if route_ok{out.insert(input);break}
  }
 }
 out
}


fn successful_read_stream(data:&Value)->bool {
    if data.get("interrupted").is_some_and(|v|v!=&Value::Bool(false)) {return false;}
    let Some(records)=data["stream"].as_array() else{return false;};
    let Some(content)=data.pointer("/message/content").and_then(Value::as_array) else{return false;};
    let visible:Vec<&str>=content.iter().filter(|b|b["type"]=="text")
        .filter_map(|b|b["text"].as_str()).filter(|t|!t.trim().is_empty()).collect();
    if visible.is_empty() {return false;}
    let mut started=BTreeMap::<u64,String>::new();
    let mut ended=BTreeMap::<u64,String>::new();
    let mut stopped=false;
    for r in records {
        if stopped {return false;}
        if r["type"]=="text-chunks" {
            let Some((i,ts))=r["index"].as_u64().zip(r["texts"].as_array()) else{return false;};
            let Some(text)=started.get_mut(&i) else{return false;};
            for t in ts {let Some(t)=t.as_str() else{return false;};text.push_str(t);}
        } else if r["type"]=="chunk" {
            let c=&r["chunk"];
            if c["type"]=="block-start" && c["blockType"]=="text" {
                let Some(i)=c["index"].as_u64() else{return false;};
                if ended.contains_key(&i)||started.insert(i,String::new()).is_some() {return false;}
            } else if c["type"]=="block-end" && c["block"]["type"]=="text" {
                let Some(i)=c["index"].as_u64() else{return false;};
                let Some(text)=started.remove(&i) else{return false;};
                if c["block"]["text"].as_str()!=Some(text.as_str())||ended.insert(i,text).is_some(){return false;}
            } else if c["type"]=="finish" {
                if c["reason"]["kind"]!="stop" {return false;}
                stopped=true;
            }
        }
    }
    stopped && started.is_empty() && ended.values().filter(|t|!t.trim().is_empty()).map(String::as_str).eq(visible)
}

