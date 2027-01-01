// Synthetic process only. No UI assertion.
use std::io::{self,BufRead};
fn main(){
 let mut line=String::new();io::stdin().lock().read_line(&mut line).unwrap();
 if line.contains("\"vi-connect/1\""){
   assert!(!line.contains("VI_R24_KEEP"));
   println!("{}",r#"{"consent":true,"key":"dummy-only-R24"}"#);
 }else if line.contains("\"vi-first-use-window/1\""){
   if line.contains("\"blocked\""){assert!(line.contains("VI_R24_KEEP"));return;}
   println!("{}",r#"{"schema":"vi-first-use-choice/1","index":0,"draft":"VI_R24_KEEP"}"#);
 }else{
   assert!(line.contains("\"initialDraft\":\"VI_R24_KEEP\""));
   assert!(!line.contains("dummy-only-R24"));eprintln!("VI_DESKTOP_READY");
 }
}
