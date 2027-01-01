//! R2-only additions over the existing safe Markdown blocks. No HTML parsing,
//! external fetch, execution, or grammar changes to r41 / Sirius.
use serde_json::{json,Value};
use crate::markdown::{parse_inline,Inline};
/// Strict pipe-table row; escaped pipes and backtick-contained pipes stay literal.
fn cells(line:&str)->Option<Vec<String>> {
    let line=line.trim();if !line.contains('|'){return None;}
    let mut result=Vec::new();let mut cell=String::new();let mut chars=line.chars().peekable();let mut ticks=0usize;let mut separators=0;
    while let Some(c)=chars.next(){
        if c=='\\' {if ticks==0&&chars.peek()==Some(&'|'){chars.next();cell.push('|');}else{cell.push(c);}continue;}
        if c=='`'{let mut n=1;while chars.peek()==Some(&'`'){chars.next();n+=1;}if ticks==0{ticks=n;}else if ticks==n{ticks=0;}for _ in 0..n{cell.push('`');}continue;}
        if c=='|'&&ticks==0{result.push(std::mem::take(&mut cell));separators+=1;}else{cell.push(c);}
    }
    result.push(cell);if separators==0||ticks!=0{return None;}
    if line.starts_with('|')&&result.first().is_some_and(|x|x.trim().is_empty()){result.remove(0);}
    if line.ends_with('|')&&result.last().is_some_and(|x|x.trim().is_empty()){result.pop();}
    if result.len()<2||result.len()>32{return None;}Some(result.into_iter().map(|c|c.trim().to_string()).collect())
}
fn aligns(row:&[String])->Option<Vec<&'static str>> {
    row.iter().map(|s|{let core=s.trim_matches(':');if core.len()<3||!core.bytes().all(|c|c==b'-'){return None;}
        // exactly one optional colon at either side; malformed delimiters stay text.
        if s.trim_start_matches(':').len()+1<s.len()||s.trim_end_matches(':').len()+1<s.len(){return None;}
        Some(match(s.starts_with(':'),s.ends_with(':')){(true,true)=>"center",(false,true)=>"right",_=>"left"})}).collect()
}
pub(super) fn paragraph_projection(text:&str,inline:impl Fn(Vec<Inline>)->Vec<Value>)->Vec<Value>{
    let lines:Vec<_>=text.split('\n').collect();let mut out=Vec::new();let mut para=Vec::new();let mut i=0;
    let paragraph=|lines:&[&str]|json!({"kind":"p","children":inline(parse_inline(&lines.join("\n")))});
    while i<lines.len(){
        let table=if i+1<lines.len(){cells(lines[i]).zip(cells(lines[i+1])).and_then(|(header,delimiter)|{if header.len()!=delimiter.len()||header.iter().all(String::is_empty){return None;}Some((header,aligns(&delimiter)?))})}else{None};
        if let Some((header,align))=table {
            if !para.is_empty(){out.push(paragraph(&para));para.clear();}
            i+=2;let columns=header.len();let mut rows=Vec::new();
            while i<lines.len(){let Some(row)=cells(lines[i])else{break;};if row.len()!=columns{break;}rows.push(row.into_iter().map(|c|inline(parse_inline(&c))).collect::<Vec<_>>());i+=1;}
            out.push(json!({"kind":"table","headers":header.into_iter().map(|c|inline(parse_inline(&c))).collect::<Vec<_>>(),"align":align,"rows":rows}));
        }else{para.push(lines[i]);i+=1;}
    }
    if !para.is_empty(){out.push(paragraph(&para));}out
}
/// Conservative Rust lexical coloring for the source's original tok-* classes.
/// Unknown languages or unrecognized tokens remain literal text. No execution,
/// HTML, inferred code, or text loss; nested block comments and escaped strings.
fn is_ident_start(c:char)->bool{c=='_'||c.is_alphabetic()}
fn is_ident(c:char)->bool{is_ident_start(c)||c.is_alphanumeric()}
fn push_token(out:&mut Vec<(String,String)>,kind:&str,chars:&[char]){if chars.is_empty(){return;}if let Some((last,text))=out.last_mut(){if last==kind{text.extend(chars.iter());return;}}out.push((kind.to_string(),chars.iter().collect()));}
pub(super) fn code_tokens(lang:&str,text:&str)->Vec<Value>{
    if !matches!(lang.split_whitespace().next().unwrap_or(""),"rust"|"rs"){return vec![json!({"kind":"plain","text":text})];}
    let c:Vec<_>=text.chars().collect();let mut i=0;let mut out=Vec::new();let mut expect_fn=false;
    while i<c.len(){let start=i;let ch=c[i];
        if ch=='/'&&c.get(i+1)==Some(&'/'){i+=2;while i<c.len()&&c[i]!='\n'{i+=1;}push_token(&mut out,"cmt",&c[start..i]);continue;}
        if ch=='/'&&c.get(i+1)==Some(&'*'){i+=2;let mut depth=1;while i<c.len()&&depth>0{if c[i]=='/'&&c.get(i+1)==Some(&'*'){depth+=1;i+=2;}else if c[i]=='*'&&c.get(i+1)==Some(&'/'){depth-=1;i+=2;}else{i+=1;}}push_token(&mut out,"cmt",&c[start..i]);continue;}
        // Rust raw strings r"..." / r#"..."# and br#"..."#.
        let raw_start=if ch=='r'{Some(i+1)}else if ch=='b'&&c.get(i+1)==Some(&'r'){Some(i+2)}else{None};
        if let Some(mut j)=raw_start{let mut hashes=0;while c.get(j)==Some(&'#'){hashes+=1;j+=1;}if c.get(j)==Some(&'"'){i=j+1;while i<c.len(){if c[i]=='"'&&(0..hashes).all(|k|c.get(i+1+k)==Some(&'#')){i+=1+hashes;break;}i+=1;}push_token(&mut out,"str",&c[start..i]);continue;}}
        if ch=='"'||(ch=='b'&&c.get(i+1)==Some(&'"')){if ch=='b'{i+=1;}i+=1;while i<c.len(){if c[i]=='\\'{i=(i+2).min(c.len());}else if c[i]=='"'{i+=1;break;}else{i+=1;}}push_token(&mut out,"str",&c[start..i]);continue;}
        if is_ident_start(ch){i+=1;while i<c.len()&&is_ident(c[i]){i+=1;}let word:String=c[start..i].iter().collect();let keyword=matches!(word.as_str(),"as"|"async"|"await"|"break"|"const"|"continue"|"crate"|"dyn"|"else"|"enum"|"extern"|"false"|"fn"|"for"|"if"|"impl"|"in"|"let"|"loop"|"match"|"mod"|"move"|"mut"|"pub"|"ref"|"return"|"self"|"Self"|"static"|"struct"|"super"|"trait"|"true"|"type"|"unsafe"|"use"|"where"|"while");let kind=if keyword{"kw"}else if expect_fn{"fn"}else{"plain"};expect_fn=word=="fn";push_token(&mut out,kind,&c[start..i]);continue;}
        i+=1;if !ch.is_whitespace(){expect_fn=false;}push_token(&mut out,"plain",&c[start..i]);
    }
    out.into_iter().map(|(kind,text)|json!({"kind":kind,"text":text})).collect()
}
