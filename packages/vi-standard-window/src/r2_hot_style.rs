//! Local R2 visual override only. No dynamic JavaScript, HTML or per-page path selection.
use serde_json::json;
use std::{env, fs, io::{Read, ErrorKind}, path::{Path, PathBuf}};
const MAX_CSS: usize=128*1024;
const DIR:&str="seen-hot";
const FILE:&str="standard-r2.css";
#[derive(Debug,PartialEq,Eq)]
enum Override { Missing, Valid(String), Rejected }

fn validate_css(text:&str)->bool{
    if text.len()>MAX_CSS || text.chars().any(|c|c=='\\'||c=='\0'||(c.is_control()&&!matches!(c,'\n'|'\r'|'\t'))) {return false}
    // Strip comments for token-level checks, but keep quoted text and reject escapes.
    let bytes=text.as_bytes();let mut clean=Vec::with_capacity(bytes.len());
    let mut i=0;let mut q=0u8;let mut depth=0i32;let mut seen_rule=false;
    while i<bytes.len(){
        let c=bytes[i];
        if q!=0 {
            if c==q {q=0;}
            clean.push(c);i+=1;continue;
        }
        if c==b'/' && i+1<bytes.len() && bytes[i+1]==b'*' {
            i+=2;let mut end=false;
            while i+1<bytes.len(){if bytes[i]==b'*'&&bytes[i+1]==b'/'{i+=2;end=true;break}i+=1;}
            if !end{return false}continue
        }
        if c==b'\''||c==b'"'{q=c;clean.push(c);i+=1;continue}
        if c==b'{'{depth+=1;seen_rule=true;}
        else if c==b'}'{depth-=1;if depth<0{return false}}
        clean.push(c);i+=1;
    }
    if q!=0||depth!=0{return false}
    let Ok(clean)=String::from_utf8(clean) else{return false};
    if clean.trim().is_empty(){return true}
    if !seen_rule{return false}
    let lower=clean.to_ascii_lowercase();
    // Permit the ordinary style/motion grammar. Reject import/remote fetch constructs,
    // font loading, legacy executable CSS and escaped token obfuscation.
    let compact:String=lower.chars().filter(|c|!c.is_whitespace()).collect();
    if ["url(","src(","image(","image-set(","cross-fade(","element(","paint(","expression(","behavior:","-moz-binding","http:","https:","ftp:","file:","data:","blob:","//","</style"].iter().any(|x|compact.contains(x)){return false}
    let mut scan=lower.as_str();
    while let Some(i)=scan.find('@'){
        let tail=&scan[i+1..];let end=tail.find(|c:char|!(c.is_ascii_alphabetic()||c=='-')).unwrap_or(tail.len());
        if !matches!(&tail[..end],"media"|"supports"|"keyframes"|"-webkit-keyframes"|"layer"|"container"){return false}
        scan=&tail[end..];
    }
    true
}
fn read_local(base:&Path)->Override{
    let dir=base.join(DIR);
    let dm=match fs::symlink_metadata(&dir){Ok(x)=>x,Err(e) if e.kind()==ErrorKind::NotFound=>return Override::Missing,Err(_)=>return Override::Rejected};
    if !dm.is_dir()||dm.file_type().is_symlink()||fs::canonicalize(&dir).ok().as_ref()!=Some(&dir){return Override::Rejected}
    let file=dir.join(FILE);
    let fm=match fs::symlink_metadata(&file){Ok(x)=>x,Err(e) if e.kind()==ErrorKind::NotFound=>return Override::Missing,Err(_)=>return Override::Rejected};
    if !fm.is_file()||fm.file_type().is_symlink()||fm.len()>MAX_CSS as u64||fs::canonicalize(&file).ok().as_ref()!=Some(&file){return Override::Rejected}
    let mut opts=fs::OpenOptions::new();opts.read(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;opts.custom_flags(0x00200000);}
    let Ok(f)=opts.open(&file)else{return Override::Rejected};
    let Ok(meta)=f.metadata()else{return Override::Rejected};
    if !meta.is_file()||meta.file_type().is_symlink()||meta.len()>MAX_CSS as u64||fs::canonicalize(&dir).ok().as_ref()!=Some(&dir)||fs::canonicalize(&file).ok().as_ref()!=Some(&file){return Override::Rejected}
    let mut b=Vec::with_capacity(meta.len() as usize);
    if f.take(MAX_CSS as u64+1).read_to_end(&mut b).is_err()||b.len()>MAX_CSS{return Override::Rejected}
    let Ok(text)=String::from_utf8(b)else{return Override::Rejected};
    if validate_css(&text){Override::Valid(text)}else{Override::Rejected}
}
fn base_path()->Option<PathBuf>{
    let exe=fs::canonicalize(env::current_exe().ok()?).ok()?;
    Some(exe.parent()?.to_path_buf())
}
/// Per-bridge state: only local validated CSS can travel on the native visual channel.
pub(super) struct HotStyleSession { base:Option<PathBuf>, last:String, reported:&'static str }
impl HotStyleSession {
    pub(super) fn new()->Self{Self{base:base_path(),last:String::new(),reported:""}}
    pub(super) fn poll(&mut self)->serde_json::Value{
        let next=self.base.as_deref().map(read_local).unwrap_or(Override::Rejected);
        let (status,updated)=match next{
            Override::Missing=>("embedded",Some(String::new())),
            Override::Valid(v)=>("applied",Some(v)),
            Override::Rejected=>("rejected",None),
        };
        let css=updated.filter(|v|v!=&self.last);
        if let Some(v)=css.as_ref(){self.last.clone_from(v);}
        let status_change=(self.reported!=status).then_some(status);self.reported=status;
        json!({"kind":"__r2_hot_result","css":css,"status":status_change})
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn css_safe_style_and_motion(){
        assert!(validate_css("/* user edit */ #win { color:#141416; --r2-pulse:1.2s } @media (prefers-reduced-motion: reduce){.x{animation:none}} @keyframes pulse{from{opacity:.8}to{opacity:1}}"));
        assert!(validate_css(""));assert!(validate_css("/* empty */"));assert!(validate_css(".x{content:'静态文字'}"));
    }
    #[test]fn css_external_or_malformed_rejected(){
        for t in ["@IMPORT 'https://example.invalid/x.css';",".x{background:u/**/rl(https://example.invalid)}",".x{background:URL (remote)}",".x{background:image-set('external' 1x)}",".x{background:u\\72l(x)}","@font-face{font-family:x;src:local(x)}",".x{color:red","x without braces",".x{content:'</style>'}","@namespace x 'x'; .x{}"]{assert!(!validate_css(t),"{t}");}
    }
    #[test]fn read_local_missing_valid_invalid_and_clear(){
        let root=std::env::temp_dir().join(format!("vi-r2-hot-test-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&root).unwrap();let base=fs::canonicalize(&root).unwrap();
        assert_eq!(read_local(&base),Override::Missing);fs::create_dir(base.join(DIR)).unwrap();
        let file=base.join(DIR).join(FILE);fs::write(&file,"#win{color:red}").unwrap();assert_eq!(read_local(&base),Override::Valid("#win{color:red}".into()));
        fs::write(&file,"@import 'x';").unwrap();assert_eq!(read_local(&base),Override::Rejected);
        fs::remove_file(&file).unwrap();assert_eq!(read_local(&base),Override::Missing);
        fs::remove_dir(base.join(DIR)).unwrap();fs::remove_dir(&base).unwrap();
    }
}