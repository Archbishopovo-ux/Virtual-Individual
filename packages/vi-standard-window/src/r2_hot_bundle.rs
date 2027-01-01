//! Trusted-local frontend asset generations. Manifest commit is atomic, payload paths
//! are fixed and content is hash checked. JavaScript is trusted local executable code;
//! this mechanism is deliberately not an untrusted-content sandbox.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, env, fs, io::{ErrorKind, Read}, path::{Path, PathBuf}};

const MAX_FILE:usize=256*1024;
const MAX_MANIFEST:usize=16*1024;
const MAX_TOTAL:usize=1024*1024;
const NAMES:[&str;6]=["window.html","visual.js","drawer.js","q6.js","q17.js","bridge.js"];
const MANIFEST:&str="frontend.json";
#[derive(Clone,Debug,PartialEq,Eq)]
pub(super) struct Bundle { pub id:String, pub files:BTreeMap<String,String> }
impl Bundle {
    pub fn embedded()->Self{Self{id:"embedded".into(),files:BTreeMap::new()}}
    pub fn get<'a>(&'a self,name:&str,default:&'a str)->&'a str{self.files.get(name).map(String::as_str).unwrap_or(default)}
}
#[derive(Debug,PartialEq,Eq)]
pub(super) enum ReadBundle{Missing,Rejected,Valid(Bundle)}
fn hash(bytes:&[u8])->String{format!("{:x}",Sha256::digest(bytes))}
fn regular(path:&Path,limit:usize)->Option<Vec<u8>>{
    let before=fs::symlink_metadata(path).ok()?;
    if !before.is_file()||before.file_type().is_symlink()||before.len()>limit as u64||fs::canonicalize(path).ok().as_deref()!=Some(path){return None}
    let mut opts=fs::OpenOptions::new();opts.read(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;opts.custom_flags(0x00200000);}
    let f=opts.open(path).ok()?;
    let meta=f.metadata().ok()?;
    if !meta.is_file()||meta.len()>limit as u64||fs::canonicalize(path).ok().as_deref()!=Some(path){return None}
    let mut bytes=Vec::with_capacity(meta.len() as usize);
    f.take(limit as u64+1).read_to_end(&mut bytes).ok()?;
    (bytes.len()<=limit).then_some(bytes)
}
fn load(base:&Path)->ReadBundle{
    let dir=base.join("seen-hot");
    let dm=match fs::symlink_metadata(&dir){Ok(x)=>x,Err(e) if e.kind()==ErrorKind::NotFound=>return ReadBundle::Missing,Err(_)=>return ReadBundle::Rejected};
    if !dm.is_dir()||dm.file_type().is_symlink()||fs::canonicalize(&dir).ok().as_ref()!=Some(&dir){return ReadBundle::Rejected}
    let file=dir.join(MANIFEST);
    match fs::symlink_metadata(&file){Err(e) if e.kind()==ErrorKind::NotFound=>return ReadBundle::Missing,Err(_)=>return ReadBundle::Rejected,_=>{}}
    let Some(bytes)=regular(&file,MAX_MANIFEST)else{return ReadBundle::Rejected};
    let Ok(v)=serde_json::from_slice::<Value>(&bytes)else{return ReadBundle::Rejected};
    let Some(obj)=v.as_object()else{return ReadBundle::Rejected};
    if obj.len()!=3||v.get("schema").and_then(Value::as_str)!=Some("vi-r2-local-frontend/1")||v.get("trust").and_then(Value::as_str)!=Some("trusted-local-executable"){return ReadBundle::Rejected}
    let Some(files)=v.get("files").and_then(Value::as_object)else{return ReadBundle::Rejected};
    if files.is_empty()||files.len()>NAMES.len(){return ReadBundle::Rejected}
    let mut result=BTreeMap::new();let mut total=0;
    for (name,pin) in files{
        if !NAMES.contains(&name.as_str()){return ReadBundle::Rejected}
        let Some(pin)=pin.as_str().filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()))else{return ReadBundle::Rejected};
        let Some(payload)=regular(&dir.join(name),MAX_FILE)else{return ReadBundle::Rejected};
        if hash(&payload)!=pin{return ReadBundle::Rejected}
        total+=payload.len();if total>MAX_TOTAL{return ReadBundle::Rejected}
        let Ok(text)=String::from_utf8(payload)else{return ReadBundle::Rejected};
        if text.trim().is_empty()||text.contains('\0'){return ReadBundle::Rejected}
        result.insert(name.clone(),text);
    }
    // Reject a manifest replaced mid-read, without ever applying a partial generation.
    if regular(&file,MAX_MANIFEST).as_deref()!=Some(&bytes){return ReadBundle::Rejected}
    ReadBundle::Valid(Bundle{id:hash(&bytes),files:result})
}
pub(super) struct Reader{base:Option<PathBuf>}
impl Reader{
    pub fn new()->Self{Self{base:env::current_exe().ok().and_then(|x|fs::canonicalize(x).ok()).and_then(|p|p.parent().map(Path::to_path_buf))}}
    pub fn poll(&self)->ReadBundle{self.base.as_deref().map(load).unwrap_or(ReadBundle::Rejected)}
}
pub(super) fn candidate(b:&Bundle,code:&str,html:&str)->Value{
    json!({"id":b.id,"code":code,"html":html})
}
#[cfg(test)]
mod tests{
 use super::*;
 fn manifest(dir:&Path,bytes:&[u8]){
    fs::write(dir.join("bridge.js"),bytes).unwrap();
    fs::write(dir.join(MANIFEST),json!({"schema":"vi-r2-local-frontend/1","trust":"trusted-local-executable","files":{"bridge.js":hash(bytes)}}).to_string()).unwrap();
 }
 #[test]fn complete_hash_pinned_generations_fail_closed(){
  let raw=env::temp_dir().join(format!("vi-hot-bundle-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
  fs::create_dir(&raw).unwrap();let base=fs::canonicalize(&raw).unwrap();let dir=base.join("seen-hot");fs::create_dir(&dir).unwrap();
  assert_eq!(load(&base),ReadBundle::Missing);
  manifest(&dir,b"const a=1;");let ReadBundle::Valid(a)=load(&base)else{panic!("valid bundle")};
  assert_eq!(a.get("bridge.js",""),"const a=1;");
  fs::write(dir.join("bridge.js"),b"const a=2;").unwrap();assert_eq!(load(&base),ReadBundle::Rejected);
  manifest(&dir,b"const a=2;");let ReadBundle::Valid(b)=load(&base)else{panic!("valid replacement")};assert_ne!(a.id,b.id);
  fs::write(dir.join(MANIFEST),json!({"schema":"vi-r2-local-frontend/1","trust":"trusted-local-executable","files":{"../outside.js":hash(b"bad")}}).to_string()).unwrap();assert_eq!(load(&base),ReadBundle::Rejected);
  fs::remove_file(dir.join(MANIFEST)).unwrap();assert_eq!(load(&base),ReadBundle::Missing);
  fs::remove_file(dir.join("bridge.js")).unwrap();fs::remove_dir(dir).unwrap();fs::remove_dir(base).unwrap();
 }
}

