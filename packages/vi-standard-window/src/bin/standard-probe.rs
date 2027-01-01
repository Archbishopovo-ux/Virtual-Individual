use std::io::{self,BufRead,Write};
use std::path::Path;
use serde_json::{Value,json};
use vi_standard_window::fresh_port::FreshPort;
fn main(){
 let stdin=io::stdin();let mut lines=stdin.lock().lines();
 let Some(Ok(first))=lines.next() else{return};
 let c:Value=serde_json::from_str(&first).expect("config");
 let mut port=FreshPort::open_with_limit(Path::new(c["root"].as_str().expect("root")),c["origin"].as_str().expect("origin"),c["token"].as_str().expect("token"),c["historyLimit"].as_u64().unwrap_or(200) as u32).expect("bound fresh");
 port.configure_models(&c["model"],&c["modelChoices"]).expect("model config");
 for line in lines{
  let Ok(line)=line else{break};let Ok(q)=serde_json::from_str::<Value>(&line)else{break};
  let r=match q["kind"].as_str(){Some("refresh")=>port.refresh().map(|_|()),Some("follow")=>port.poll_follow(),Some("reconnect")=>port.reconnect(),Some("history")=>port.load_history(q["scope"].as_u64().unwrap_or(0)),Some("modelChoose")=>port.choose_model(q["scope"].as_u64().unwrap_or(0),q["index"].as_u64().unwrap_or(u64::MAX) as usize,q["confirm"]==true),Some("modelCancel")=>{port.clear_model_proposal();Ok(())},Some("attachmentAdd")=>port.attach_png(q["scope"].as_u64().unwrap_or(0),q["name"].as_str().unwrap_or(""),q["data"].as_str().unwrap_or("")),Some("attachmentCancel")=>port.cancel_attachment(q["scope"].as_u64().unwrap_or(0),q["id"].as_str().unwrap_or("")),Some("send")=>port.send(q["scope"].as_u64().unwrap_or(0),q["text"].as_str().unwrap_or("")),Some("stop")=>port.stop(q["scope"].as_u64().unwrap_or(0),q["stop"].as_str().unwrap_or("")),Some("quit")=>break,_=>continue};
  let err=r.err().map(|e|format!("{e:?}"));let result=json!({"ok":err.is_none(),"error":err,"snapshot":port.snapshot(q["draft"].as_str().unwrap_or(""),None)});
  println!("{result}");io::stdout().flush().unwrap();
 }
}
