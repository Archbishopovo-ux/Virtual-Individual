// Adapted from S-FB single.rs: create_new + loopback reopen, no stale-lock deletion.
// This lock belongs to one verified fresh individual, not the application brand.
use std::{fs::{self,OpenOptions},io::{self,BufRead,BufReader,Read,Write},net::{TcpListener,TcpStream},path::{Path,PathBuf},sync::{Arc,atomic::{AtomicBool,Ordering}},thread::{self,JoinHandle},time::Duration};
use serde_json::{json,Value};
use crate::fresh_port::OwnerBinding;
const LOCK:&str="seen-instance.lock";
fn err(s:&str)->io::Error{io::Error::new(io::ErrorKind::Other,s)}
fn nonce()->io::Result<String>{let mut raw=[0u8;32];getrandom::getrandom(&mut raw).map_err(|_|err("VI_INSTANCE_RANDOM"))?;Ok(raw.iter().map(|x|format!("{x:02x}")).collect())}
fn decode(p:&Path)->io::Result<Value>{
 let st=fs::symlink_metadata(p)?;if !st.is_file()||st.file_type().is_symlink()||st.len()>2048{return Err(err("VI_INSTANCE_LOCK_INVALID"))}
 let raw=fs::read(p)?;if raw.len()>2048{return Err(err("VI_INSTANCE_LOCK_INVALID"))}serde_json::from_slice(&raw).map_err(|_|err("VI_INSTANCE_LOCK_INVALID"))
}
pub enum InstanceRole{Primary(InstanceGuard),Secondary}
pub struct InstanceGuard{path:PathBuf,bytes:Vec<u8>,stop:Arc<AtomicBool>,reopen:Arc<AtomicBool>,thread:Option<JoinHandle<()>>}
impl InstanceGuard{pub fn reopen_signal(&self)->Arc<AtomicBool>{self.reopen.clone()}}
impl Drop for InstanceGuard{fn drop(&mut self){self.stop.store(true,Ordering::SeqCst);if let Some(t)=self.thread.take(){let _=t.join();}if fs::read(&self.path).ok().as_deref()==Some(&self.bytes){let _=fs::remove_file(&self.path);}}}
pub fn acquire(root:&Path)->io::Result<InstanceRole>{
 let bound=OwnerBinding::open(root).map_err(|_|err("VI_INSTANCE_BINDING"))?;
 let root=fs::canonicalize(root)?;let path=root.join(LOCK);
 let listener=TcpListener::bind(("127.0.0.1",0))?;let port=listener.local_addr()?.port();
 match OpenOptions::new().write(true).create_new(true).open(&path){
  Ok(mut file)=>{
   let secret=nonce()?;let bytes=serde_json::to_vec(&json!({"schema":"vi-seen-instance/1","session":bound.session(),"port":port,"pid":std::process::id(),"nonce":secret})).map_err(|_|err("VI_INSTANCE_METADATA"))?;
   file.write_all(&bytes)?;file.sync_all()?;drop(file);listener.set_nonblocking(true)?;
   let stop=Arc::new(AtomicBool::new(false));let reopen=Arc::new(AtomicBool::new(false));let a=stop.clone();let b=reopen.clone();
   let thread=thread::spawn(move||{
    let mut revoked=false;
    while !a.load(Ordering::SeqCst){
     if !bound.valid(){revoked=true;}
     match listener.accept(){
      Ok((mut s,_))=>{
       let _=s.set_read_timeout(Some(Duration::from_millis(200)));let _=s.set_write_timeout(Some(Duration::from_millis(200)));
       let mut line=String::new();
       if !revoked&&bound.valid()&&BufReader::new((&mut s).take(200)).read_line(&mut line).is_ok()&&line==format!("reopen {secret}\n"){
        b.store(true,Ordering::SeqCst);let _=s.write_all(b"ACK\n");
       }else{let _=s.write_all(b"DENIED\n");}
      },
      Err(e) if e.kind()==io::ErrorKind::WouldBlock=>thread::sleep(Duration::from_millis(30)),
      Err(_)=>break,
     }
    }
   });
   Ok(InstanceRole::Primary(InstanceGuard{path,bytes,stop,reopen,thread:Some(thread)}))
  },
  Err(e) if e.kind()==io::ErrorKind::AlreadyExists=>{
   // A concurrent creator can take a few ms to write its own metadata, but
   // never delete an existing lock or pretend a stale instance was accepted.
   let mut record=None;
   for _ in 0..8{if let Ok(v)=decode(&path){record=Some(v);break}thread::sleep(Duration::from_millis(25));}
   let v=record.ok_or_else(||err("VI_INSTANCE_UNVERIFIED_LOCK"))?;
   let p=v["port"].as_u64().filter(|n|*n>0&&*n<=65535).ok_or_else(||err("VI_INSTANCE_LOCK_INVALID"))? as u16;
   let n=v["nonce"].as_str().filter(|n|n.len()==64&&n.bytes().all(|x|x.is_ascii_hexdigit())).ok_or_else(||err("VI_INSTANCE_LOCK_INVALID"))?;
   if v["schema"]!="vi-seen-instance/1"||v["session"]!=bound.session()||!bound.valid(){return Err(err("VI_INSTANCE_FOREIGN_LOCK"))}
   let addr=std::net::SocketAddr::from(([127,0,0,1],p));
   let mut s=TcpStream::connect_timeout(&addr,Duration::from_millis(500)).map_err(|_|err("VI_INSTANCE_STALE_LOCK"))?;
   s.set_read_timeout(Some(Duration::from_millis(700)))?;s.set_write_timeout(Some(Duration::from_millis(500)))?;
   s.write_all(format!("reopen {n}\n").as_bytes())?;let mut resp=String::new();BufReader::new(s.take(32)).read_line(&mut resp)?;
   if resp!="ACK\n"{return Err(err("VI_INSTANCE_REOPEN_DENIED"))}Ok(InstanceRole::Secondary)
  },
  Err(e)=>Err(e)
 }
}
#[cfg(test)]
mod tests{
 use super::*;
 fn root(base:&Path,id:&str,sid:&str)->PathBuf{
  let r=base.join(id);fs::create_dir_all(&r).unwrap();
  for (n,v) in [("individual.json",json!({"schema":"vi-individual/1","id":id,"sessionId":sid})),("creation.complete",json!({"schema":"vi-individual-created/1","id":id,"sessionId":sid})),("principal.json",json!({"schema":"vi-principal/v2","version":2,"identityId":"owner","role":"owner"})),("identity-sessions.json",json!({"schema":"vi-identity-sessions/v1","sessions":{"owner":sid}}))]{fs::write(r.join(n),serde_json::to_vec(&v).unwrap()).unwrap()}r
 }
 #[test]fn independent_instances_reopen_and_stale_refusal(){
  let base=std::env::temp_dir().join(format!("vi-seen-instance-test-{}",nonce().unwrap()));
  let a=root(&base,"vi-00000000-0000-0000-0000-000000000001","session-00000000-0000-0000-0000-000000000001");
  let b=root(&base,"vi-00000000-0000-0000-0000-000000000002","session-00000000-0000-0000-0000-000000000002");
  let InstanceRole::Primary(x)=acquire(&a).unwrap() else{panic!()};
  let InstanceRole::Primary(y)=acquire(&b).unwrap() else{panic!()};
  assert!(matches!(acquire(&a).unwrap(),InstanceRole::Secondary));assert!(x.reopen_signal().swap(false,Ordering::SeqCst));assert!(!y.reopen_signal().load(Ordering::SeqCst));
  // Wrong token does not open a window.
  let v=decode(&a.join(LOCK)).unwrap();let mut c=TcpStream::connect(("127.0.0.1",v["port"].as_u64().unwrap() as u16)).unwrap();c.write_all(b"reopen wrong\n").unwrap();let mut out=String::new();BufReader::new(c).read_line(&mut out).unwrap();assert_eq!(out,"DENIED\n");assert!(!x.reopen_signal().load(Ordering::SeqCst));
  let old=fs::read(a.join(LOCK)).unwrap();drop(x);assert!(!a.join(LOCK).exists());fs::write(a.join(LOCK),&old).unwrap();assert!(acquire(&a).is_err());assert_eq!(fs::read(a.join(LOCK)).unwrap(),old);drop(y);
 }
}

